import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import deepseek from '../../server/src/lib/executors/deepseek.ts';
import { createGlmAdapter } from '../../server/src/lib/executors/glm.ts';
import qwen from '../../server/src/lib/executors/qwen.ts';
import providersModule from '../../server/src/modules/providers/index.ts';
import { PrefsStore } from '../../server/src/lib/prefsStore.ts';
import { sha256File } from '../../shared/node/hash.ts';
import { writeDeepSeekBinaryStub } from '../helpers/deepseekBinaryStub.mts';
import { runtimeInfoFixture } from '../helpers/deepseekMetadataFixture.mts';
import { installBinary } from '../../server/src/lib/deepseek/installer.ts';
import { glmCompatibilityIdentity } from '../../server/src/lib/glm/contract.ts';
import { GLM_FIXTURE_PLUGIN, writeGlmArtifactFixture } from '../helpers/glmArtifactFixture.mts';

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = require('fastify');

test('distribution без probe — синхронный delivery object без filesystem IO', () => {
  const methods = ['readFileSync', 'statSync', 'lstatSync', 'realpathSync', 'existsSync', 'accessSync'];
  const previous = new Map(methods.map((name) => [name, fs[name]]));
  const glm = createGlmAdapter({ env: {}, admission: [] });
  const config = {
    deepseekRuntimeMode: 'embedded',
    deepseekArtifactDir: '/not-a-real-generation',
    deepseekBin: '/not-a-real-binary',
  };
  const values = [];
  let reads = 0;

  try {
    for (const name of methods) {
      fs[name] = () => {
        reads += 1;

        throw new Error('distribution не должна читать файловую систему');
      };
    }

    for (const provider of [deepseek, glm, qwen]) {
      values.push(provider.distribution(config));
      provider.bin(config);
    }
  } finally {
    for (const [name, value] of previous) {
      fs[name] = value;
    }
  }

  assert.equal(reads, 0);

  for (const value of values) {
    assert.equal(value.managed, true);
    assert.equal(value.kind, 'binary');
    assert.equal(typeof value.then, 'undefined');
    assert.equal('buildId' in value, false, 'Без probe нет проверенного buildId');
    assert.equal('problem' in value, false, 'Без probe нет результата проверки');
  }
});

/**
 * Настоящий providers HTTP handler получает metadata-only executable и offline adapters.
 * Подменены только внешние источники моделей/usage/latest, сеть и модель не вызываются.
 */
async function fixture(t, refreshDistribution, prepareDistribution) {
  const info = runtimeInfoFixture();
  const { root, binary } = await writeDeepSeekBinaryStub(t,
    'if (process.argv[2] !== "--runtime-info") {\n'
    + '  require("node:fs").writeFileSync(__filename + ".unexpected-spawn", process.argv.join(" "));\n'
    + '  process.exit(97);\n'
    + '}\n'
    + `process.stdout.write(${JSON.stringify(JSON.stringify(info))});`);
  const latestCalls = [];
  const offline = (provider) => ({
    ...provider,
    auth: () => ({
      mode: 'env',
      label: 'fixture',
      available: true,
    }),
    usage: undefined,
    statusPage: null,
    credentials: [],
    catalog: async () => null,
    refreshDistribution: provider.distributionInstallGroup ? refreshDistribution : undefined,
    prepareDistribution: provider.prepareDistribution && (prepareDistribution ?? provider.prepareDistribution),
    updateCmd: ['--update-fixture'],
    latestVersion: async () => {
      latestCalls.push(provider.id);

      return '99.0.0';
    },
  });
  const managed = [deepseek, createGlmAdapter({ env: {}, admission: [] }), qwen].map(offline);
  const other = ['claude', 'kimi', 'codex'].map((id) => offline({
    id,
    name: id,
    bin: () => binary,
    probe: async () => ({ ok: true, version: '1.0.0' }),
  }));
  const config = {
    rootDir: root,
    modelsPath: path.join(root, 'models.json'),
    providerInstallStatePath: path.join(root, 'provider-install.json'),
    providerUsageSeenPath: path.join(root, 'usage-seen.json'),
    deepseekRuntimeMode: 'binary',
    deepseekBin: binary,
    deepseekCacheDir: path.join(root, 'cache'),
    deepseekGenerationRoot: path.join(root, 'legacy'),
  };
  const app = Fastify({ logger: false });

  t.after(() => app.close());
  await app.register(providersModule, {
    config,
    env: {},
    prefs: new PrefsStore({ prefsPath: path.join(root, 'prefs.json') }),
    getProviderAdapters: async () => new Map(
      [...managed, ...other].map((provider) => [provider.id, provider]),
    ),
    getModelsRegistry: async () => ({}),
  });

  return {
    app,
    root,
    binary,
    info,
    config,
    latestCalls,
  };
}

test('кнопка GLM запускает общую установку при явном выборе внешнего файла', async (t) => {
  const downloading = Promise.withResolvers();
  const resume = Promise.withResolvers();

  t.after(() => resume.resolve());

  const prepare = async (config, operation) => {
    assert.equal(operation, 'install');

    return {
      target: config.deepseekManagedBin,
      external: true,
      fromVersion: null,
      targetVersion: info.binaryVersion,
      /**
       * Удерживаем скачивание до чтения общего снимка.
       * Затем установщик завершает операцию штатным путём.
       */
      async run(signal, progress) {
        await progress('download-install', { receivedBytes: 64, totalBytes: 128 });
        downloading.resolve();
        await resume.promise;
        await progress('version');

        return installBinary({
          binary: candidate,
          target: config.deepseekManagedBin,
          releasesDir: path.join(root, 'releases'),
          hostContract: fileURLToPath(new URL('../../server/deepseek-host-contract.json', import.meta.url)),
          activateOverride: binary,
          signal,
        });
      },
    };
  };
  const { app, binary, root, config, info } = await fixture(t, undefined, prepare);
  const externalSha = await sha256File(binary);
  const candidate = path.join(root, 'candidate');
  const { llmPiAi } = info.glm.inputs;

  info.glm.admission[0].compatibility = glmCompatibilityIdentity({ ...info.glm.inputs, llmPiAi }, 'api');
  await fsp.writeFile(candidate, `#!${process.execPath}
const info = ${JSON.stringify(info)};
console.log(JSON.stringify(process.argv.includes('--verify')
  ? { verified: true, glmPlugin: true, packageId: info.packageId } : info));
`, { mode: 0o700 });

  config.deepseekManagedBin = path.join(root, 'managed');
  config.deepseekBinOverride = binary;
  const before = (await app.inject('/api/providers')).json().providers.find(({ id }) => id === 'glm');

  assert.equal(before.distribution.external, true);
  assert.equal(before.installation.canInstall, true);
  assert.equal(before.installation.lifecycleProtocol, 2);

  const route = '/api/providers/installations/v2/glm/install';
  const previewResponse = await app.inject({ method: 'POST', url: `${route}/prepare`, payload: {} });

  assert.equal(previewResponse.statusCode, 200, previewResponse.body);
  const preview = previewResponse.json();

  assert.equal(preview.method, 'distribution');
  assert.equal(preview.targetVersion, info.binaryVersion);
  assert.deepEqual(preview.affectedProviderIds, ['deepseek', 'glm', 'qwen']);
  assert.equal(preview.footprint[0].path, config.deepseekManagedBin);
  assert.equal(preview.warnings[0].code, 'distribution_switch_managed');
  const payload = { preparationToken: preview.token };
  const started = await app.inject({ method: 'POST', url: `${route}/start`, payload });

  assert.equal(started.statusCode, 202, started.body);
  assert.equal(started.json().active.stage, 'download-install');
  assert.equal((await app.inject({ method: 'POST', url: `${route}/start`, payload })).statusCode, 409);

  try {
    await downloading.promise;

    const snapshot = (await app.inject('/api/providers/installations/v2/current')).json();
    const saved = JSON.parse(await fsp.readFile(config.providerInstallStatePath, 'utf8'));

    assert.deepEqual(snapshot.active.downloadProgress, { receivedBytes: 64, totalBytes: 128 });
    assert.deepEqual(snapshot.active.affectedProviderIds, preview.affectedProviderIds);
    assert.equal(saved.revision, snapshot.revision);
    assert.deepEqual(saved.lifecycle.active.downloadProgress, snapshot.active.downloadProgress);
  } finally {
    resume.resolve();
  }

  let final;

  for (let attempt = 0; attempt < 50; attempt++) {
    const snapshot = (await app.inject('/api/providers/installations/v2/current')).json();

    if (!snapshot.active) {
      final = snapshot;

      break;
    }

    await delay(30);
  }

  for (const id of preview.affectedProviderIds) {
    assert.equal(final?.recent[id]?.status, 'succeeded');
    assert.equal(final?.recent[id]?.after, info.binaryVersion);
    assert.equal(final?.recent[id]?.downloadProgress, undefined);
  }

  assert.equal(await sha256File(binary), externalSha);
  assert.equal(await sha256File(config.deepseekManagedBin), await sha256File(candidate));
  const after = (await app.inject('/api/providers?refresh=1')).json().providers.find(({ id }) => id === 'glm');

  assert.equal(after.distribution.external, false);
  assert.equal(after.distribution.installedVersion, info.binaryVersion);
  assert.equal(after.installation.canUpdate, true);
  assert.equal(after.installation.canReinstall, true);
  assert.equal(after.installation.canUninstall, true);
});

test('настоящий /api/providers возвращает managed binary distribution без Promise и автообновления',
  async (t) => {
    const { app } = await fixture(t);
    const response = await app.inject('/api/providers');

    assert.equal(response.statusCode, 200, response.body);

    const providers = response.json().providers;

    for (const id of ['deepseek', 'glm', 'qwen']) {
      const card = providers.find((provider) => provider.id === id);

      assert.ok(card.distribution, `У ${id} должен быть объект distribution`);
      assert.equal(card.distribution.kind, 'binary');
      assert.equal(card.distribution.managed, true);
      assert.ok(card.distribution.label);
      assert.equal(card.install, null);
      assert.equal(card.setupCommand, null);
      assert.equal(card.canUpdate, false);
      assert.equal(card.latest, null);
      assert.equal(card.updateAvailable, false);
    }

    const deepseekCard = providers.find((provider) => provider.id === 'deepseek');

    assert.equal(deepseekCard.installed, true);
  });

test('managed update-route отказывает до spawn; остальные провайдеры проверяют latest', async (t) => {
  const { app, binary, latestCalls } = await fixture(t);

  for (const id of ['deepseek', 'glm']) {
    const response = await app.inject({ method: 'POST', url: `/api/providers/${id}/update` });

    assert.equal(response.statusCode, 400, response.body);
    assert.equal(response.json().error, 'no_update');
  }

  const updates = await app.inject({ method: 'POST', url: '/api/providers/check-updates' });

  assert.equal(updates.statusCode, 200, updates.body);
  assert.deepEqual(latestCalls, ['claude', 'kimi', 'codex']);
  assert.deepEqual(updates.json().updates.map((entry) => entry.id), ['claude', 'kimi', 'codex']);
  await assert.rejects(fsp.access(`${binary}.unexpected-spawn`), { code: 'ENOENT' });

  const cards = (await app.inject('/api/providers')).json().providers;

  for (const id of latestCalls) {
    const card = cards.find((provider) => provider.id === id);

    assert.equal(card.canUpdate, true);
    assert.equal(card.latest, '99.0.0');
    assert.equal(card.updateAvailable, true);
  }
});

test('карточка обнаруживает пропавший ELF и новую metadata по прежнему пути', async (t) => {
  const { app, binary, info } = await fixture(t);
  const read = async () => {
    const response = await app.inject('/api/providers?refresh=1');

    assert.equal(response.statusCode, 200, response.body);

    return response.json().providers.find((provider) => provider.id === 'deepseek');
  };
  const initial = await read();

  assert.equal(initial.distribution.packageId, info.packageId);
  await fsp.rename(binary, `${binary}.saved`);

  const missing = await read();

  assert.equal(missing.installed, false);
  assert.equal(missing.distribution.error, 'deepseek_binary_missing');
  assert.equal('packageId' in missing.distribution, false);
  assert.match(missing.distribution.problem.command, /grigdesk-ctl deepseek install/u);

  const next = {
    ...info,
    binaryVersion: '0.0.2',
    packageId: 'f'.repeat(64),
  };

  await fsp.writeFile(binary,
    `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(JSON.stringify(next))});\n`,
    { mode: 0o755 });

  const replaced = await read();

  assert.equal(replaced.installed, true);
  assert.equal(replaced.distribution.packageId, next.packageId);
  assert.equal(replaced.distribution.binaryVersion, next.binaryVersion);
  assert.equal('problem' in replaced.distribution, false);
});

test('каждая ручная проверка читает каталог заново, один раз для трёх карточек', async (t) => {
  const forces = [];
  const { app } = await fixture(t, async (_config, _signal, force) => {
    forces.push(force);
  });

  for (let index = 0; index < 2; index += 1) {
    const response = await app.inject({ method: 'POST', url: '/api/providers/check-updates' });

    assert.equal(response.statusCode, 200, response.body);
  }

  assert.deepEqual(forces, [true, true]);
});

test('публичные GLM callers проверяют generation без синхронного чтения файлов', async (t) => {
  const { root } = await writeDeepSeekBinaryStub(t, 'process.exit(97);');
  const generation = path.join(root, 'generation');

  const metadata = await writeGlmArtifactFixture(generation, { llmPiAi: GLM_FIXTURE_PLUGIN });

  const adapter = createGlmAdapter({
    env: { GRIGDESK_GLM_API_MODE: 'api' },
    admission: [{ mode: 'api', compatibility: glmCompatibilityIdentity(metadata, 'api') }],
  });
  const config = { deepseekBin: path.join(generation, 'deepseek'), deepseekRuntimeMode: 'binary' };
  const previous = new Map(['readFileSync', 'statSync', 'realpathSync'].map((name) => [name, fs[name]]));
  let reads = 0;

  try {
    for (const [name, original] of previous) {
      fs[name] = (...args) => {
        reads += 1;

        return original(...args);
      };
    }

    await adapter.sessionBinding.securityProfile(config);
    await adapter.catalogCacheKey(config);
    await adapter.probe(config);
  } finally {
    for (const [name, original] of previous) {
      fs[name] = original;
    }
  }

  assert.equal(reads, 0);
});

test('карточка передаёт действие, тег и память, различает отсутствие допуска и конфликт', async (t) => {
  const { installDistribution } = deepseek;
  const app = Fastify({ logger: false });
  const { root } = await writeDeepSeekBinaryStub(t, 'process.exit(9);');
  const calls = [];
  let entered;
  let finish;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const waiting = new Promise((resolve) => {
    finish = resolve;
  });
  const adapter = {
    ...deepseek,
    async installDistribution(_config, signal, request) {
      if (request.action === 'install') {
        throw Object.assign(new Error('Выпуск без допуска GLM'), { code: 'deepseek_glm_unadmitted' });
      }

      calls.push({ request, signal });
      entered();
      await waiting;

      return { memory: 'resets' };
    },
  };
  const qwenAdapter = { ...adapter, id: 'qwen' };

  assert.equal(typeof installDistribution, 'function');
  t.after(() => app.close());
  await app.register(providersModule, {
    config: {
      modelsPath: path.join(root, 'models.json'),
      providerUsageSeenPath: path.join(root, 'usage-seen.json'),
    },
    getProviderAdapters: async () => new Map([['deepseek', adapter], ['qwen', qwenAdapter]]),
    getModelsRegistry: async () => ({}),
  });

  const post = (id, payload) => app.inject({
    method: 'POST',
    url: `/api/providers/${id}/install-distribution`,
    payload,
  });

  assert.equal((await post('deepseek', { action: 'delete' })).statusCode, 400);
  assert.equal((await post('deepseek', { action: 'rollback', tag: 'v1.0.0' })).statusCode, 400);
  assert.equal((await post('deepseek', { action: 'uninstall', tag: 'v1.0.0' })).statusCode, 400);

  const unadmitted = await post('deepseek', { action: 'install' });

  assert.equal(unadmitted.statusCode, 422);
  assert.deepEqual(unadmitted.json(), { error: 'deepseek_glm_unadmitted' });

  const update = post('deepseek', { action: 'update', tag: 'v1.0.0' });

  try {
    await started;
    const conflict = await post('qwen', { action: 'uninstall' });

    assert.equal(conflict.statusCode, 409);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].request, { action: 'update', tag: 'v1.0.0' });
    assert.ok(calls[0].signal instanceof AbortSignal);
  } finally {
    finish();
  }

  assert.deepEqual((await update).json(), { ok: true, memory: 'resets' });
});

test('удаление из Qwen убирает управляемый файл и отключает прежний fallback для всех карточек', async (t) => {
  const { app, config, root, binary, info } = await fixture(t);
  const target = path.join(await fsp.realpath(root), 'deepseek');
  const ids = ['deepseek', 'glm', 'qwen'];

  config.deepseekManagedBin = target;
  config.deepseekBinOverride = target;
  await fsp.copyFile(binary, target);
  const receipt = { format: 1, target, approved: [await sha256File(target)] };

  await fsp.writeFile(`${target}.grigdesk-deepseek.json`, JSON.stringify(receipt), { mode: 0o600 });
  const before = (await app.inject('/api/providers?refresh=1')).json().providers;

  for (const id of ids) {
    const card = before.find((provider) => provider.id === id);

    assert.equal(card.distribution.canInstall, true, id);
    assert.equal(card.distribution.canUninstall, true, id);
    assert.equal(card.distribution.installedVersion, info.binaryVersion, id);
  }

  const removed = await app.inject({
    method: 'POST',
    url: '/api/providers/qwen/install-distribution',
    payload: { action: 'uninstall' },
  });

  assert.equal(removed.statusCode, 200, removed.body);
  await assert.rejects(fsp.access(target), { code: 'ENOENT' });
  await fsp.access(binary);
  delete config.deepseekBinOverride;
  const after = (await app.inject('/api/providers?wait=1')).json().providers;

  for (const id of ids) {
    const card = after.find((provider) => provider.id === id);

    assert.equal(card.installed, false, id);
    assert.equal(card.distribution.canInstall, true, id);
    assert.equal(card.distribution.canUninstall, false, id);
    assert.equal(card.distribution.canRollback, false, id);
  }
});

test('явно выбранный сторонний ELF нельзя удалить через карточки', async (t) => {
  const { app, config, binary } = await fixture(t);

  config.deepseekBinOverride = binary;
  const response = await app.inject({
    method: 'POST',
    url: '/api/providers/qwen/install-distribution',
    payload: { action: 'uninstall' },
  });

  assert.equal(response.statusCode, 404, response.body);
  await fsp.access(binary);
});
