import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import deepseek from '../../server/src/lib/executors/deepseek.ts';
import { createGlmAdapter } from '../../server/src/lib/executors/glm.ts';
import qwen from '../../server/src/lib/executors/qwen.ts';
import providersModule from '../../server/src/modules/providers/index.ts';
import { PrefsStore } from '../../server/src/lib/prefsStore.ts';
import { androidDistribution } from '../../server/src/lib/providerInstall/androidDistribution.ts';
import { writeDeepSeekBinaryStub } from '../helpers/deepseekBinaryStub.mts';
import { runtimeInfoFixture } from '../helpers/deepseekMetadataFixture.mts';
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
async function fixture(t, refreshDistribution, prepareDistribution, android) {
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
  const env = {};

  if (android) {
    env.HOME = root;
    env.GRIGDESK_ANDROID_INSTALL_SOCKET = 'grigdesk-test';

    for (const adapter of [...managed, ...other]) {
      if (['deepseek', 'glm', 'codex'].includes(adapter.id)) {
        Object.assign(adapter, android(root, adapter.id));
      }
    }
  }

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
    env,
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

test('кнопка Android проходит общий preview и start для DSH и отдельного Codex', async (t) => {
  const calls = [];
  const release = {
    version: '1.2.3',
    sha256: 'a'.repeat(64),
    size: 10,
  };
  const android = (home, provider) => ({
    ...androidDistribution(provider === 'codex' ? 'codex' : 'dsh', {
      home,
      arch: 'arm64',
      latest: async () => release,
      stage: async () => {},
      check: async () => release.version,
      async request(_socket, id) {
        calls.push(id);
      },
    }),
    probe: async () => ({ ok: false, version: null }),
  });
  const { app } = await fixture(t, undefined, undefined, android);
  const catalog = (await app.inject('/api/providers')).json().providers;
  const base = '/api/providers/installations/v2';

  for (const id of ['deepseek', 'codex']) {
    const card = catalog.find((item) => item.id === id);
    const route = base + '/' + id + '/install';
    const prepare = await app.inject({
      method: 'POST',
      url: route + '/prepare',
      payload: {},
    });

    assert.equal(card.installation.lifecycleProtocol, 2);
    assert.equal(card.installation.canInstall, true);
    assert.equal(prepare.statusCode, 200, prepare.body);

    const preview = prepare.json();
    const shared = id === 'deepseek';
    const expected = shared ? ['deepseek', 'glm', 'qwen'] : ['codex'];
    const codes = preview.warnings.map((notice) => notice.code);

    assert.equal(preview.method, 'distribution');
    assert.equal(preview.targetVersion, release.version);
    assert.deepEqual(preview.affectedProviderIds, expected);
    assert.equal(codes.includes('distribution_shared'), shared);
    assert.ok(codes.includes('android_confirmation'));
    assert.deepEqual(calls, shared ? [] : ['dsh']);

    const payload = { preparationToken: preview.token };
    const start = await app.inject({
      method: 'POST',
      url: route + '/start',
      payload,
    });

    assert.equal(start.statusCode, 202, start.body);

    const result = await waitDistribution(app);

    for (const provider of expected) {
      assert.equal(result?.recent[provider]?.status, 'succeeded');
      assert.equal(result?.recent[provider]?.after, release.version);
    }
  }

  assert.deepEqual(calls, ['dsh', 'codex']);
});

/**
 * HTTP возвращает подтверждение до окончания установки. Читаем опубликованный
 * снимок после финализации, чтобы проверить тот же результат, что видит окно.
 */
async function waitDistribution(app) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const snapshot = (await app.inject('/api/providers/installations/v2/current')).json();

    if (!snapshot.active) {
      return snapshot;
    }

    await delay(30);
  }

  assert.fail('Установка не завершена');
}

test('кнопка GLM запускает общую установку при явном выборе внешнего файла', async (t) => {
  const downloading = Promise.withResolvers();
  const resume = Promise.withResolvers();

  t.after(() => resume.resolve());

  const prepare = async (_config, request) => {
    assert.equal(request.action, 'install');

    return {
      target: packageRoot,
      external: true,
      fromVersion: info.binaryVersion,
      targetVersion: '1.2.3',
      command: 'npm i -g @grigdesk/dsh@1.2.3',
      prefix: root,
      warnings: [],
      /**
       * Удерживает job в терминальной фазе до проверки снимка HTTP и диска.
       * Финал отдаёт то же предупреждение всем карточкам Harness.
       */
      async run(_signal, progress) {
        await progress('terminal');
        downloading.resolve();
        await resume.promise;

        return {
          version: '1.2.3',
          warnings: [{ code: 'terminal_command_conflict', message: 'Конфликт qwen' }],
          terminal: {
            status: 'conflict',
            shell: 'bash',
            reason: 'terminal_command_conflict',
            binDirectory: root,
          },
          commands: [{ name: 'dsh', file: path.join(root, 'bin/dsh') }],
        };
      },
    };
  };
  const { app, root, config, info } = await fixture(t, undefined, prepare);
  const packageRoot = path.join(root, 'lib/node_modules/@grigdesk/dsh');
  const before = (await app.inject('/api/providers')).json().providers.find(({ id }) => id === 'glm');

  assert.equal(before.distribution.external, true);
  assert.equal(before.installation.canInstall, true);
  assert.equal(before.installation.lifecycleProtocol, 2);

  const route = '/api/providers/installations/v2/glm/install';
  const previewResponse = await app.inject({ method: 'POST', url: `${route}/prepare`, payload: {} });

  assert.equal(previewResponse.statusCode, 200, previewResponse.body);
  const preview = previewResponse.json();

  assert.equal(preview.method, 'distribution');
  assert.equal(preview.targetVersion, '1.2.3');
  assert.deepEqual(preview.affectedProviderIds, ['deepseek', 'glm', 'qwen']);
  assert.equal(preview.footprint[0].path, packageRoot);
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

    assert.equal(snapshot.active.stage, 'terminal');
    assert.deepEqual(snapshot.active.affectedProviderIds, preview.affectedProviderIds);
    assert.equal(saved.revision, snapshot.revision);
    assert.equal(saved.lifecycle.active.stage, snapshot.active.stage);
  } finally {
    resume.resolve();
  }

  const final = await waitDistribution(app);

  for (const id of preview.affectedProviderIds) {
    assert.equal(final?.recent[id]?.status, 'succeeded');
    assert.equal(final?.recent[id]?.after, '1.2.3');
    assert.equal(final?.recent[id]?.warnings[0]?.message, 'Конфликт qwen');
    assert.equal(final?.recent[id]?.terminal?.status, 'conflict');
    assert.equal(final?.recent[id]?.commands[0]?.name, 'dsh');
  }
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
      assert.equal(card.distribution.installGroup, deepseek.distributionInstallGroup);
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

test('внешний Harness показывает новый выпуск без разрешения обновить файл на месте', async (t) => {
  const distribution = deepseek.distribution;
  let latest;

  t.mock.method(deepseek, 'distribution', (config, probe) => ({
    ...distribution(config, probe),
    ...(probe && latest ? { availableVersion: latest } : {}),
  }));

  const { app, binary, info } = await fixture(t, async () => {
    latest = '0.2.8';
  });
  const read = async () => {
    const response = await app.inject('/api/providers?wait=1');

    return response.json().providers.find(({ id }) => id === 'deepseek');
  };

  assert.equal((await read()).updateAvailable, false);

  const check = await app.inject({ method: 'POST', url: '/api/providers/check-updates' });
  const update = check.json().updates.find(({ id }) => id === 'deepseek');
  const card = await read();

  assert.equal(update.outdated, true);
  assert.equal(card.distribution.external, true);
  assert.equal(card.distribution.installedVersion, info.binaryVersion);
  assert.equal(card.latest, '0.2.8');
  assert.equal(card.updateAvailable, true);
  assert.equal(card.installation.canUpdate, false);
  assert.equal(card.installation.canInstall, true);

  await fsp.rename(binary, `${binary}.saved`);
  await app.inject({ method: 'POST', url: '/api/providers/check-updates' });

  const missing = await read();

  assert.equal(missing.installed, false);
  assert.equal(missing.latest, '0.2.8');
  assert.equal(missing.updateAvailable, false);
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

test('общий lifecycle передаёт npm-тег отката и публикует его для трёх карточек', async (t) => {
  const prepare = async (_config, request) => {
    assert.deepEqual(request, { action: 'rollback', tag: 'v1.0.0' });

    return {
      target: root,
      external: false,
      fromVersion: '1.1.0',
      targetVersion: '1.0.0',
      command: 'npm i -g @grigdesk/dsh@1.0.0',
      prefix: root,
      warnings: [],
      async run() {
        return { version: '1.0.0', warnings: [] };
      },
    };
  };
  const { app, root } = await fixture(t, undefined, prepare);
  const route = '/api/providers/installations/v2/qwen/rollback';
  const preview = await app.inject({
    method: 'POST',
    url: `${route}/prepare`,
    payload: { tag: 'v1.0.0' },
  });

  assert.equal(preview.statusCode, 200, preview.body);

  const started = await app.inject({
    method: 'POST',
    url: `${route}/start`,
    payload: { preparationToken: preview.json().token },
  });

  assert.equal(started.statusCode, 202, started.body);

  for (let attempt = 0; attempt < 50; attempt += 1) {
    const snapshot = (await app.inject('/api/providers/installations/v2/current')).json();

    if (!snapshot.active) {
      assert.equal(snapshot.recent.deepseek.outcome, 'rolled_back');
      assert.equal(snapshot.recent.glm.after, '1.0.0');
      assert.equal(snapshot.recent.qwen.after, '1.0.0');

      return;
    }

    await delay(30);
  }

  assert.fail('Откат не завершился');
});

test('карточки сохраняют операции восстановления при исчезновении npm-пакета DSH', async (t) => {
  const { app, root, binary, config } = await fixture(t);

  config.deepseekNpmBinding = { binary, packageRoot: path.join(root, 'lib/node_modules/@grigdesk/dsh') };

  const response = await app.inject('/api/providers?wait=1');

  assert.equal(response.statusCode, 200, response.body);

  for (const id of ['deepseek', 'glm', 'qwen']) {
    const card = response.json().providers.find((provider) => provider.id === id);

    assert.equal(card.distribution.packageUnavailable, true);
    assert.equal(card.distribution.canRollback, false);
    assert.equal(card.installation.canInstall, true);
    assert.equal(card.installation.canReinstall, true);
    assert.equal(card.installation.canUninstall, true);
  }
});

test('на Windows карточка с требованием Linux не предлагает установку общего Harness', async (t) => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');

  Object.defineProperty(process, 'platform', { ...descriptor, value: 'win32' });
  t.after(() => Object.defineProperty(process, 'platform', descriptor));

  const absent = await qwen.probe({ deepseekBin: 'missing' });

  assert.equal(absent.requirement, 'linux-bwrap');
  assert.equal(absent.ok, false);
  await assert.rejects(qwen.prepareDistribution({}, { action: 'install' }, {}), {
    code: 'platform_capability_unsupported',
  });

  // Остальные адаптеры работают с настоящей файловой системой стенда.
  Object.defineProperty(process, 'platform', descriptor);
  t.mock.method(qwen, 'probe', async () => absent);

  const { app } = await fixture(t);
  const response = await app.inject('/api/providers');

  assert.equal(response.statusCode, 200);

  const providers = response.json().providers;
  const card = providers.find((item) => item.id === 'qwen');

  assert.equal(card.requirement, 'linux-bwrap');
  assert.equal(card.distribution.canInstall, false);
  assert.equal(card.latest, null);
  assert.equal(card.available, false);
  assert.equal(card.installation, undefined);
  assert.equal(card.updateAvailable, false);
  assert.equal(providers.find((item) => item.id === 'deepseek').installation.canInstall, true);
});
