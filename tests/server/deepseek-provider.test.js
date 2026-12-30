import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { resolveLegacyModel, resolveModelRef } from '../../server/src/lib/chat/modelRef.ts';
import {
  deepSeekAuth,
  deepSeekCatalogCacheKey,
  deepSeekSeedModels,
  parseDeepSeekConfigOptions,
  readDeepSeekCatalog,
} from '../../server/src/lib/deepseek/catalog.ts';
import { writeDeepSeekBinaryStub, writeDeepSeekMetadataStub } from '../helpers/deepseekBinaryStub.mts';
import { runtimeInfoFixture } from '../helpers/deepseekMetadataFixture.mts';

import deepseek from '../../server/src/lib/executors/deepseek.ts';
import {
  deepSeekAuthProfileId,
  deepSeekSecurityProfile,
} from '../../server/src/lib/executors/deepseek.ts';
import { getExecutor, getProviderAdapters } from '../../server/src/lib/executors/index.ts';
import { mergeCatalog } from '../../server/src/lib/modelsRegistry.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');
const FAKE_ACP = path.join(REPO_ROOT, 'tests/fixtures/deepseek-harness/fakeAcp.mts');
const METADATA = path.join(REPO_ROOT, 'tests/fixtures/deepseek-harness/metadata/probe-no-key.json');

test('новый профиль получает стартовую Flash при сбое ACP без моделей старого аккаунта', async () => {
  const file = { deepseek: [{ id: 'previous-account' }] };
  const adapter = {
    ...deepseek,
    probe: async () => ({ ok: true, version: 'test' }),
    catalogAccessScope: () => 'new/default/1',
    catalogCacheKey: () => 'new',
    catalog: async () => {
      throw new Error('ACP недоступен');
    },
  };

  await mergeCatalog(file, 'deepseek', adapter, {});
  assert.deepEqual(file.deepseek, deepSeekSeedModels());
  file.deepseek = [];
  assert.equal(await mergeCatalog(file, 'deepseek', adapter, {}), true);
  assert.deepEqual(file.deepseek, deepSeekSeedModels());
  await mergeCatalog(file, 'deepseek', {
    ...adapter,
    catalog: async () => [{ id: 'live' }],
  }, {});
  await mergeCatalog(file, 'deepseek', adapter, {});
  assert.deepEqual(file.deepseek.map((model) => model.id), ['live']);
});

test('стартовые модели требуют установленный Harness, выбранный профиль и явную метку', async () => {
  const adapter = {
    ...deepseek,
    probe: async () => ({ ok: true }),
    catalogAccessScope: () => 'new/default/1',
    catalogCacheKey: () => 'new',
    catalog: async () => [],
  };

  for (const change of [
    { probe: async () => ({ ok: false }) },
    { catalogAccessScope: () => '' },
    { seedModels: () => [{ id: 'previous-account' }] },
  ]) {
    const file = { deepseek: [{ id: 'old' }] };

    await mergeCatalog(file, 'deepseek', { ...adapter, ...change }, {});
    assert.deepEqual(file.deepseek, []);
  }
});

test('каталог сводит старые Flash к доступной V4.1 и берёт усилия из configOptions', async () => {
  const fixture = JSON.parse(await fs.readFile(METADATA, 'utf8'));
  const parsed = parseDeepSeekConfigOptions(fixture.configOptions);

  assert.equal(parsed.currentModel, '["deepseek-official","deepseek-flash"]');
  assert.equal(parsed.currentEffort, 'high');
  assert.deepEqual(parsed.efforts, ['off', 'low', 'high', 'max']);
  assert.deepEqual(parsed.models.map((model) => [model.id, model.name, model.family]), [
    ['["deepseek-official","deepseek-flash"]', 'DeepSeek-V41-Flash', undefined],
    ['["deepseek-official","deepseek-v4-pro"]', 'DeepSeek-V4-Pro', undefined],
  ]);
  // Общее семейство на все модели краткий список прочёл бы как версии одной модели.
  assert.equal(deepSeekSeedModels().some((model) => 'family' in model), false);
  assert.equal(String(deepseek.modelFamily?.({ id: 'deepseek-v4-pro' }) ?? ''), '');
  assert.deepEqual(parsed.models.map((model) => model.efforts), [
    parsed.efforts, parsed.efforts,
  ]);
  assert.deepEqual(parsed.models.map((model) => model.inputModalities), [
    ['text', 'image'], ['text'],
  ]);
});

test('старые ссылки чата разрешаются в Flash, включая первый запуск и ответ нового ACP', () => {
  const flash = '["deepseek-official","deepseek-flash"]';
  const seed = deepSeekSeedModels();
  const catalog = parseDeepSeekConfigOptions([{
    id: 'model',
    options: [{ value: flash, name: 'DeepSeek-V4.1-Flash' }],
  }]);

  assert.equal(seed[0].name, 'DeepSeek-V4.1-Flash');
  assert.deepEqual(seed[0].inputModalities, ['text', 'image']);

  for (const models of [seed, catalog.models]) {
    const registry = { deepseek: models };

    for (const id of ['deepseek-v4-flash', 'deepseek-v4-flash-vision-exp']) {
      const model = JSON.stringify(['deepseek-official', id]);
      const saved = resolveModelRef({ provider: 'deepseek', model }, registry);

      assert.equal(saved.ok, true);
      assert.equal(saved.modelRef.model, flash);
      assert.deepEqual(resolveLegacyModel(model, registry), saved);
    }
  }
});

test('без актуальной Flash сохраняются точные ID старого ACP и чужого поставщика', () => {
  const old = '["deepseek-official","deepseek-v4-flash"]';
  const other = '["other","deepseek-flash"]';
  const parsed = parseDeepSeekConfigOptions([{
    id: 'model',
    currentValue: old,
    options: [{ value: old }, { value: other }],
  }]);

  assert.equal(parsed.currentModel, old);
  assert.deepEqual(parsed.models.map((model) => model.id), [old, other]);
  assert.ok(parsed.models.every((model) => !model.modelRefAliases));
});

test('этап получает единственную Flash и прежние ссылки от старого и нового Harness', async (t) => {
  const flash = '["deepseek-official","deepseek-flash"]';
  const pro = '["deepseek-official","deepseek-v4-pro"]';
  const aliases = [
    '["deepseek-official","deepseek-v4-flash"]',
    '["deepseek-official","deepseek-v4-flash-vision-exp"]',
  ];
  const { root, binary } = await writeDeepSeekBinaryStub(t, [
    'if (process.argv.includes("--runtime-info")) {',
    `  console.log(JSON.stringify(${JSON.stringify(runtimeInfoFixture())}));`,
    '  process.exit(0);',
    '}',
    'process.argv.push("--scenario", process.argv[1] + ".json", "--log", process.argv[1] + ".ndjson");',
    `await import(${JSON.stringify(pathToFileURL(FAKE_ACP).href)});`,
  ].join('\n'));
  const scenario = `${binary}.json`;
  const helper = path.join(REPO_ROOT, 'server/scripts/factoryRunnerModels.mts');

  for (const available of [aliases, [flash], [...aliases, flash]]) {
    const options = [...available, pro].map((value) => ({ value }));
    const configOptions = [
      { id: 'model', options },
      { id: 'reasoning_effort', options: [{ value: 'high' }] },
    ];

    await fs.writeFile(scenario, JSON.stringify({ configOptions }));

    const { stdout } = await promisify(execFile)(process.execPath, [
      helper, 'deepseek', [flash, pro].join('\n'), binary,
    ], {
      cwd: root,
      env: {
        HOME: root,
        TMPDIR: root,
        PATH: process.env.PATH,
        GRIGDESK_DEEPSEEK_BIN: binary,
        DEEPSEEK_API_KEY: 'synthetic-key',
      },
    });
    const { models } = JSON.parse(stdout);

    assert.deepEqual(models.map((model) => model.id), [flash, pro]);
    assert.deepEqual(models[0].aliases, aliases);
    assert.deepEqual(models[1].aliases, []);
  }
});

test('auth и cache key зависят от наличия ключа, но не раскрывают его', async (t) => {
  const secret = 'synthetic-deepseek-key-never-print';
  assert.deepEqual(deepSeekAuth({}), {
    mode: 'env',
    label: 'нужен DEEPSEEK_API_KEY в окружении службы',
    available: false,
  });
  assert.deepEqual(deepSeekAuth({ DEEPSEEK_API_KEY: secret }), {
    mode: 'env',
    label: 'ключ в окружении службы',
    available: true,
  });

  const { binary, root } = await writeDeepSeekMetadataStub(t);
  const config = { deepseekBin: binary, deepseekRuntimeHome: root };
  const first = await deepSeekCatalogCacheKey(config, { DEEPSEEK_API_KEY: secret });
  const second = await deepSeekCatalogCacheKey(config, { DEEPSEEK_API_KEY: `${secret}-other` });
  assert.notEqual(first, second);
  assert.equal(first.includes(secret), false);
  assert.match(first, /9\.2\.0/u);
});

test('metadata probe делает initialize/new/close без prompt и возвращает каталог', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-deepseek-catalog-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const metadata = JSON.parse(await fs.readFile(METADATA, 'utf8'));
  const { binary } = await writeDeepSeekMetadataStub(t);
  const scenarioFile = path.join(root, 'scenario.json');
  const logFile = path.join(root, 'fake.ndjson');
  await fs.writeFile(scenarioFile, JSON.stringify({ configOptions: metadata.configOptions }));

  const result = await readDeepSeekCatalog({
    config: { deepseekRuntimeHome: root, deepseekBin: binary },
    env: { ...process.env, DEEPSEEK_API_KEY: 'synthetic-catalog-key' },
  }, {
    spawnProcess: (_command, _args, options) => spawn(process.execPath, [
      FAKE_ACP, '--scenario', scenarioFile, '--log', logFile,
    ], { detached: options.detached, stdio: ['pipe', 'pipe', 'pipe'] }),
  });

  assert.equal(result.models.length, 2);

  const methods = (await fs.readFile(logFile, 'utf8')).trim().split('\n').map(JSON.parse)
    .filter((entry) => entry.kind === 'request')
    .map((entry) => entry.message.method);
  assert.deepEqual(methods, ['initialize', 'session/new', 'session/close']);

  // Повторный probe в том же runtime home: синтетический project с `.git` уже существует,
  // и это не должно ронять каталог обратно в seed или оставлять launch-каталоги.
  const again = await readDeepSeekCatalog({
    config: { deepseekRuntimeHome: root, deepseekBin: binary },
    env: { ...process.env, DEEPSEEK_API_KEY: 'synthetic-catalog-key' },
  }, {
    spawnProcess: (_command, _args, options) => spawn(process.execPath, [
      FAKE_ACP, '--scenario', scenarioFile, '--log', logFile,
    ], { detached: options.detached, stdio: ['pipe', 'pipe', 'pipe'] }),
  });

  assert.deepEqual(again.models, result.models);

  const generations = await fs.readdir(path.join(root, 'catalog'));

  assert.equal(generations.length, 1);
  assert.deepEqual(await fs.readdir(path.join(root, 'catalog', generations[0], 'launch')), []);
});

test('адаптер объявляет полный честный контракт и виден обоим реестрам', async () => {
  // Реестры отдают access-декоратор поверх исходного адаптера: карточка и чат
  // получают профильный контекст, а контракт копируется полями декоратора.
  const registered = (await getProviderAdapters()).get('deepseek');

  assert.notEqual(registered, deepseek);
  assert.equal(await getExecutor('deepseek'), registered);
  assert.deepEqual([
    registered.id, registered.name, registered.vendor, registered.color, registered.order,
  ], ['deepseek', 'DeepSeek', 'DeepSeek', '#4D6BFE', 4]);
  assert.equal(registered.workToolsTransport, 'mcp');
  assert.equal(typeof registered.sessionBinding.authProfileId, 'function');
  assert.equal(registered.retryContract, 'pre_prompt_only');
  assert.deepEqual(registered.compaction, { kind: 'summary' });
  assert.equal(typeof registered.run, 'function');
  assert.equal(registered.session, undefined);
  assert.deepEqual(registered.untrustedInput, {
    text: true,
    images: true,
    maxImages: 20,
    mediaTypes: ['image/gif', 'image/jpeg', 'image/png', 'image/webp'],
  });
  assert.equal(typeof registered.scopedWorkspace, 'function');
  assert.deepEqual(registered.workdir, { switch: 'reseed', roots: 'multi' });
  assert.equal(registered.settings.find((entry) => entry.id === 'writeAdditionalFolders')?.value, false);
  assert.equal(registered.writeAdditionalFolders({}), false);
  assert.equal(registered.writeAdditionalFolders({ writeAdditionalFolders: true }), true);

  const modes = await registered.modes();
  assert.deepEqual(modes.map((mode) => mode.id), ['default', 'auto', 'read-only']);
  assert.equal(modes[0].label, 'Спрашивать');
  assert.match(modes[0].hint, /требуют разрешения/iu);
  assert.match(modes[1].hint, /песочнице.*расширение доступа/iu);
  assert.doesNotMatch(modes[0].hint, /перед кажд/iu);
  assert.equal(deepSeekSeedModels().length, 1);
});

test('DeepSeek session identity пинит ключ и профиль без раскрытия ключа', () => {
  const secret = 'synthetic-binding-key';
  const auth = deepSeekAuthProfileId({ DEEPSEEK_API_KEY: secret });
  const secure = deepSeekSecurityProfile({ blockDirectSsh: true, blockDirectDb: false });
  const changed = deepSeekSecurityProfile({ blockDirectSsh: false, blockDirectDb: false });
  assert.match(auth, /^deepseek-env-key:[a-f0-9]{16}$/u);
  assert.equal(auth.includes(secret), false);
  assert.match(secure, /^deepseek-host-sandbox-v6:[a-f0-9]{64}$/u);
  assert.notEqual(secure, changed);
});
