import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { codexNativeSettings, codexSettingsSnapshot } from '../../server/src/lib/executorSettings/codex.ts';
import { ProviderSettingsCatalogCache } from '../../server/src/lib/executorSettings/catalog.ts';
import { prepareNativeSettings } from '../../server/src/lib/executorSettings/launch.ts';
import { flattenNativeSettings } from '../../server/src/lib/executorSettings/validation.ts';
import { nativeSettingsTomlArgs } from '../../server/src/lib/executorSettings/toml.ts';
import codex, { parseCodexModelList } from '../../server/src/lib/executors/codex.ts';
import { withSettingsStdioProbe } from '../../server/src/lib/executorSettings/probe.ts';

const context = {
  providerId: 'codex',
  binaryIdentity: 'fixture',
  profileFingerprint: 'fixture',
  transport: 'app-server',
  mode: 'default',
  cwdRealpath: '/fixture',
};
const schema = {
  definitions: {
    Config: {
      type: 'object',
      additionalProperties: true,
      properties: { future: { type: 'string' } },
    },
  },
};

test('Codex читает все страницы flags и сохраняет managed/removed/unknown stage как read-only', async () => {
  const cursors = [];
  /**
   * Fixture воспроизводит две страницы и независимые требования CLI.
   * Наблюдаемая очередь cursors показывает настоящий обход пагинации.
   */
  const rpc = async (method, params) => {
    if (method === 'config/read') {
      return { config: { future: '', unexplained: 7 } };
    }

    if (method === 'configRequirements/read') {
      return { requirements: { features: { managed: true } } };
    }

    cursors.push(params.cursor ?? null);

    const flags = params.cursor
      ? [
          { name: 'managed', stage: 'stable' },
          { name: 'retired', stage: 'removed' },
          { name: 'future-stage', stage: 'something-new' },
        ]
      : [{ name: 'new-flag', stage: 'beta' }];

    return {
      data: flags.map((flag) => ({
        ...flag,
        description: null,
        displayName: null,
        enabled: false,
        defaultEnabled: true,
      })),
      nextCursor: params.cursor ? null : 'next',
    };
  };
  const cache = new ProviderSettingsCatalogCache();
  const read = await cache.read({ discover: () => codexSettingsSnapshot(rpc, schema, context) }, context);
  const fields = flattenNativeSettings(read.fields);

  assert.deepEqual(cursors, [null, 'next']);
  assert.equal(read.state, 'partial');
  assert.equal(fields.find((field) => field.id === '["features","new-flag"]')?.writable, true);
  assert.equal(fields.find((field) => field.path.at(-1) === 'managed')?.writable, false);
  assert.equal(fields.find((field) => field.path.at(-1) === 'retired')?.writable, false);
  assert.equal(fields.find((field) => field.path.at(-1) === 'future-stage')?.writable, false);
  assert.equal(fields.find((field) => field.path.at(-1) === 'unexplained')?.kind, 'unknown');
});

test('Codex: service_tier без поддержки моделью получает предупреждение в описании поля', async () => {
  const tierSchema = {
    definitions: {
      Config: {
        type: 'object',
        properties: {
          model: { type: 'string' },
          service_tier: { type: ['string', 'null'], description: 'Тариф запросов.' },
        },
      },
    },
  };
  const catalog = [
    { id: 'gpt-6.3-astra', serviceTiers: [{ id: 'priority', name: 'Fast' }] },
    {
      id: 'gpt-6.2-sol',
      serviceTiers: [{ id: 'priority', name: 'Fast' }, { id: 'ultrafast', name: 'Ultrafast' }],
    },
  ];

  /**
   * Fixture отвечает чтением настроек, требований и каталога; остальные методы —
   * пустая страница флагов. Счётчик вызовов каталога показывает, когда он не нужен.
   */
  const rpcFor = (config, { failCatalog = false, calls = [] } = {}) => async (method) => {
    if (method === 'config/read') {
      return { config };
    }

    if (method === 'configRequirements/read') {
      return { requirements: {} };
    }

    if (method === 'model/list') {
      calls.push(method);

      if (failCatalog) {
        throw new Error('Codex отклонил чтение настроек');
      }

      return { data: catalog, nextCursor: null };
    }

    return { data: [], nextCursor: null };
  };

  /**
   * Получаем строку из нормализованного кэша, как при чтении карточки настроек.
   * Так проверяем и добавление предупреждения, и сохранение исходного описания.
   */
  const description = async (config, options) => {
    const cache = new ProviderSettingsCatalogCache();
    const read = await cache.read({
      discover: () => codexSettingsSnapshot(rpcFor(config, options), tierSchema, context),
    }, context);
    const fields = flattenNativeSettings(read.fields);

    return fields.find((field) => field.path.at(-1) === 'service_tier')?.description;
  };

  const astra = await description({ model: 'gpt-6.3-astra', service_tier: 'ultrafast' });

  assert.match(astra, /^Тариф запросов\.\n\n/);
  assert.match(astra, /«ultrafast» не поддерживается моделью «gpt-6.3-astra»/);
  assert.match(astra, /Модели доступны: Fast\.$/);

  // Поддерживаемый моделью тариф и обычная скорость не требуют чтения каталога.
  const supportedCalls = [];
  const sol = await description({ model: 'gpt-6.2-sol', service_tier: 'ultrafast' }, {
    calls: supportedCalls,
  });

  assert.equal(sol, 'Тариф запросов.');
  assert.deepEqual(supportedCalls, ['model/list']);

  const ordinaryCalls = [];

  assert.equal(await description({ service_tier: 'default' }, { calls: ordinaryCalls }), 'Тариф запросов.');
  assert.equal(await description({ model: 'gpt-6.2-sol' }, { calls: ordinaryCalls }), 'Тариф запросов.');
  assert.deepEqual(ordinaryCalls, []);

  const unknown = await description({ service_tier: 'warp' });

  assert.match(unknown, /«warp» не поддерживается ни одной моделью каталога Codex/);

  // Отказ каталога не снимает снимок: поле остаётся с описанием внешней схемы.
  const failed = await description({ model: 'gpt-6.3-astra', service_tier: 'ultrafast' }, {
    failCatalog: true,
  });

  assert.equal(failed, 'Тариф запросов.');
});

const tierProperties = {
  model: { type: 'string' },
  service_tier: { type: ['string', 'null'], description: 'Тариф запросов.' },
  hide_agent_reasoning: { type: 'boolean' },
};
const tierSchema = { definitions: { Config: { type: 'object', properties: tierProperties } } };
const configWithTier = {
  model: 'demo',
  service_tier: 'ultrafast',
  hide_agent_reasoning: false,
};
const demo = {
  id: 'demo',
  model: 'demo',
  serviceTiers: [{ id: 'priority', name: 'Fast' }],
};
const alias = {
  id: 'demo-alias',
  model: 'demo',
  serviceTiers: [{ id: 'ultrafast' }],
};
const page = (data, nextCursor = null) => ({ data, nextCursor });

/**
 * Настройки и флаги отвечают штатно, сценарии подменяют только чтение каталога.
 * Ошибку обязательного RPC проверяем отдельно через тот же cache и prepare.
 */
function tierRpc(listModels, config = configWithTier) {
  return async (method, params, signal) => {
    if (method === 'config/read') {
      return { config };
    }

    if (method === 'configRequirements/read') {
      return { requirements: {} };
    }

    if (method === 'model/list') {
      return listModels(params, signal);
    }

    assert.equal(method, 'experimentalFeature/list');

    return page([]);
  };
}

test('зависший model/list не мешает подготовить сохранённые настройки Codex', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-codex-tier-'));

  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const cache = new ProviderSettingsCatalogCache({ timeoutMs: 3500 });
  let completed = 0;
  const saved = {
    codex: {
      nativeSettings: {
        format: 1,
        revision: 1,
        overrides: { '["hide_agent_reasoning"]': { path: ['hide_agent_reasoning'], value: true } },
      },
    },
  };
  const nativeSettings = {
    ...codexNativeSettings,
    discover: (ctx, { signal }) => {
      const rpc = tierRpc((_params, diagnosticSignal) => new Promise((_resolve, reject) => {
        (diagnosticSignal ?? signal).addEventListener('abort', () => {
          completed++;
          reject(new Error('Каталог отменён'));
        }, { once: true });
      }));

      return codexSettingsSnapshot(rpc, tierSchema, ctx);
    },
  };
  const started = performance.now();
  const prepared = await prepareNativeSettings(
    { id: 'codex', nativeSettings }, { rootDir: root, codexBin: process.execPath }, root, saved, { cache },
  );
  const read = cache.peekProvider('codex');

  assert.deepEqual(prepared?.payload, { hide_agent_reasoning: true });
  assert.equal(read.state, 'partial');
  assert.ok(performance.now() - started < cache.timeoutMs);
  assert.equal(completed, 1);
  assert.equal(flattenNativeSettings(read.fields)
    .find((field) => field.path.at(-1) === 'service_tier')?.description, 'Тариф запросов.');

  nativeSettings.discover = (ctx) => codexSettingsSnapshot(async (method) => {
    assert.equal(method, 'config/read');

    throw new Error('Обязательный RPC не отвечает');
  }, tierSchema, ctx);

  await assert.rejects(prepareNativeSettings(
    { id: 'codex', nativeSettings }, { rootDir: root, codexBin: process.execPath }, root, saved, { cache },
  ), { statusCode: 503, code: 'settings_unavailable' });
});

test('точный id для service_tier совпадает с моделью пикера при любом порядке записей', async () => {
  for (const data of [[alias, demo], [demo, alias]]) {
    const snapshot = await codexSettingsSnapshot(tierRpc(() => page(data)), tierSchema, context);

    assert.deepEqual(parseCodexModelList(page(data))[0].chatSpeedModes, ['standard', 'fast']);
    assert.match(snapshot.areas[0].schema.properties.service_tier.description,
      /«ultrafast» не поддерживается моделью «demo»/u);
  }
});

for (const [name, nextPage, expectedCalls] of [
  ['повреждённая страница', () => ({}), 2],
  ['повреждённая запись', () => page([null]), 2],
  ['повреждённый курсор', () => page([], 123), 2],
  ['повтор курсора', () => page([], 'next'), 2],
  ['лимит страниц', (_cursor, count) => page([], String(count)), 10],
]) {
  test(`неполный каталог Codex: ${name}`, async () => {
    const cursors = [];
    const rpc = tierRpc(({ cursor }) => {
      cursors.push(cursor);

      return cursor ? nextPage(cursor, cursors.length) : page([demo], 'next');
    });
    const snapshot = await codexSettingsSnapshot(rpc, tierSchema, context);

    assert.equal(snapshot.areas[0].schema.properties.service_tier.description, 'Тариф запросов.');
    assert.equal(cursors.length, expectedCalls);
  });
}

test('service_tier проверяет полный многостраничный каталог и пропускает обычную скорость', async () => {
  const cursors = [];
  const listModels = ({ cursor }) => {
    cursors.push(cursor);

    return cursor ? page([demo]) : page([alias], 'next');
  };
  const snapshot = await codexSettingsSnapshot(tierRpc(listModels), tierSchema, context);

  assert.match(snapshot.areas[0].schema.properties.service_tier.description,
    /не поддерживается моделью «demo»/u);
  assert.deepEqual(cursors, [undefined, 'next']);

  const ordinary = await codexSettingsSnapshot(tierRpc(listModels, {
    ...configWithTier,
    service_tier: 'default',
  }), tierSchema, context);

  assert.equal(ordinary.areas[0].schema.properties.service_tier.description, 'Тариф запросов.');
  assert.equal(cursors.length, 2);

  const noBudget = await codexSettingsSnapshot(
    tierRpc(listModels), tierSchema, context, undefined, performance.now(),
  );

  assert.equal(noBudget.areas[0].schema.properties.service_tier.description, 'Тариф запросов.');
  assert.equal(cursors.length, 2);
});

test('отмена одного запроса освобождает probe; поздний ответ и выход процесса обработаны', async () => {
  const fakeAppServer = `
const input = require('node:readline').createInterface({ input: process.stdin });
input.on('line', (line) => {
  const { id } = JSON.parse(line);

  if (id === 2) {
    console.log(JSON.stringify({ id: 1 }));
    console.log(JSON.stringify({ id, pid: process.pid }));
  }
});`;
  const abort = new AbortController();
  const request = new AbortController();
  const pid = await withSettingsStdioProbe({
    bin: process.execPath,
    args: ['-e', fakeAppServer],
    cwd: process.cwd(),
    signal: abort.signal,
  }, async (probe) => {
    const pending = probe.request({ id: 1 }, (message) => message.id === 1, request.signal);

    request.abort();
    await assert.rejects(pending, /Запрос настроек отменён/);

    const reply = await probe.request({ id: 2 }, (message) => message.id === 2);

    return reply.pid;
  });

  assert.ok(Number.isInteger(pid));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('Codex передаёт native план в argv и thread; resume после reset снимает слой', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-codex-launch-'));

  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const bin = path.join(root, 'codex');

  await fs.copyFile(new URL('../fixtures/codex-app-server/rich-turn-0.149.0.mjs', import.meta.url), bin);
  await fs.chmod(bin, 0o755);

  const trace = path.join(root, 'trace.jsonl');
  const plan = {
    providerId: 'codex',
    contextFingerprint: 'fixture',
    schemaRevision: 'fixture',
    storageRevision: '1',
    fingerprint: 'false',
    accepted: [
      {
        fieldId: '["features","future_flag"]',
        path: ['features', 'future_flag'],
        value: false,
        channelId: 'app-server-config',
      },
    ],
    payload: { features: { future_flag: false } },
  };
  const options = {
    config: { codexBin: bin },
    cwd: root,
    message: 'fixture',
    providerSettings: { blockDirectSsh: false },
    tokenInfoReader: async () => null,
    env: {
      ...process.env,
      GRIGDESK_CODEX_FIXTURE_TRACE: trace,
      GRIGDESK_CODEX_FIXTURE_SCENARIO: 'native-settings',
      GRIGDESK_CODEX_FIXTURE_EXPECT_HOOK: '0',
    },
  };
  const first = await codex.run({ ...options, nativeSettings: plan });

  await codex.run({ ...options, sessionId: first.sessionId });

  const received = (await fs.readFile(trace, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const processes = received.filter((entry) => entry.direction === 'process');

  assert.equal(processes[0].argv.includes('features={ "future_flag" = false }'), true);
  assert.equal(processes[1].argv.includes('features={ "future_flag" = false }'), false);

  const thread = received.find((entry) => entry.message?.method === 'thread/start');

  assert.deepEqual(thread.message.params.config.features, { future_flag: false });
  assert.equal(thread.message.params.config.model_reasoning_summary, 'detailed');
  assert.equal(codex.session.restartOn.includes('nativeSettingsFingerprint'), true);
});

test('Codex argv сериализует typed значения, Unicode, кавычки и буквальную точку в TOML', () => {
  const payload = { future: { 'a.b': 'строка "quote" \\ путь\n', list: [false, 0, ''] } };

  assert.deepEqual(nativeSettingsTomlArgs({ payload, accepted: [{ path: ['future', 'a.b'] }] }), [
    '-c',
    'future={ "a.b" = "строка \\"quote\\" \\\\ путь\\n", "list" = [false, 0, ""] }',
  ]);
  assert.deepEqual(nativeSettingsTomlArgs(), []);
});
