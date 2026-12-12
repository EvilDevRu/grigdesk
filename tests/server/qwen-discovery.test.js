import assert from 'node:assert/strict';
import { access, readFile, rm } from 'node:fs/promises';
import test from 'node:test';

import { projectQwenModels, resolveQwenImageInput } from '../../server/src/lib/qwen/catalog.ts';
import { resolveQwenSnapshot } from '../../server/src/lib/qwen/discovery.ts';
import { readQwenSnapshot } from '../../server/src/lib/qwen/settings.ts';
import { QWEN_KEY, qwenAdapter, qwenFixture } from '../helpers/qwenFixture.mjs';

/**
 * Удаление исходного settings повторяет чистую установку, а не подготовленный конфиг.
 * Каждый запрос каталога подменён; реальные ключи и внешние сервисы не используются.
 */
async function cleanInstall(t) {
  const fixture = await qwenFixture(t, { settings: {} });

  await rm(fixture.file);
  delete process.env.GRIGDESK_QWEN_SERVICE;

  return fixture;
}

test('qwen-clean-install-discovers-and-refreshes-live-models-without-source-settings', async (t) => {
  const fixture = await cleanInstall(t);
  const adapter = await qwenAdapter();
  const requests = [];
  const data = [{
    id: 'new-coder',
    name: 'Новая модель',
    apiKey: 'ignored-inline-key',
  }];
  const fetch = async (url, init) => {
    requests.push({ url, init });

    return Response.json({ data });
  };
  const first = await adapter.catalog(fixture.config, { fetch });

  assert.deepEqual(first.map((entry) => entry.id), ['new-coder(openai)']);
  assert.equal(first[0].name, 'Новая модель');
  assert.equal(requests[0].url, 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models');
  assert.equal(requests[0].init.headers.Authorization, `Bearer ${QWEN_KEY}`);
  assert.equal(requests[0].init.redirect, 'error');
  await assert.rejects(access(fixture.file), { code: 'ENOENT' });

  const snapshot = await resolveQwenSnapshot(fixture.config, {
    fetch: async () => assert.fail('Ход использует уже полученный каталог'),
  });

  assert.equal(snapshot.models[0].entry.envKey, 'DASHSCOPE_API_KEY');
  assert.equal(JSON.stringify(snapshot).includes(QWEN_KEY), false);
  assert.equal(JSON.stringify(snapshot).includes('ignored-inline-key'), false);
  assert.equal(adapter.auth(fixture.config).available, true);

  data.push({ id: 'appeared-after-install' });

  const refreshed = await adapter.catalog(fixture.config, { fetch });

  assert.deepEqual(refreshed.map((entry) => entry.id),
    ['new-coder(openai)', 'appeared-after-install(openai)']);
  assert.equal(requests.length, 2, 'Обновление каталога не застревает в прежней копии');
  await assert.rejects(access(fixture.file), { code: 'ENOENT' });
  assert.equal(await readFile(fixture.config.modelsPath, 'utf8'), 'sentinel-owner-registry');
});

test('qwen-service-and-key-isolate-discovery-and-auth-requires-secret', async (t) => {
  const fixture = await cleanInstall(t);
  const adapter = await qwenAdapter();
  const urls = [];
  const fetch = async (url) => {
    urls.push(url);

    return Response.json({ data: [{ id: `model-${urls.length}` }] });
  };

  const before = await resolveQwenSnapshot(fixture.config, { fetch });

  process.env.GRIGDESK_QWEN_SERVICE = 'qwencloud-intl';

  const changed = await resolveQwenSnapshot(fixture.config, { fetch });

  assert.notEqual(changed.fingerprint, before.fingerprint);
  assert.match(urls[1], /^https:\/\/ap-southeast-1\.maas\.qwencloudapi\.com\//);
  assert.equal(changed.models[0].entry.id, 'model-2');
  process.env.DASHSCOPE_API_KEY = 'another-synthetic-account';

  const another = await resolveQwenSnapshot(fixture.config, { fetch });

  assert.notEqual(another.fingerprint, changed.fingerprint);
  assert.equal(another.models[0].entry.id, 'model-3');
  delete process.env.DASHSCOPE_API_KEY;
  assert.equal(adapter.auth(fixture.config).available, false, 'Сервис без ключа не даёт готовность');
  assert.equal((await resolveQwenSnapshot(fixture.config, { fetch })).models.length, 0);
  assert.equal(urls.length, 3, 'Отсутствующий ключ не отправляется в сеть');
});

test('каждый регион QwenCloud использует только адрес выпуска ключа', async (t) => {
  const fixture = await cleanInstall(t);
  const regions = {
    'qwencloud-intl': 'ap-southeast-1',
    'qwencloud-cn-beijing': 'cn-beijing',
    'qwencloud-eu-central-1': 'eu-central-1',
    'qwencloud-cn-hongkong': 'cn-hongkong',
    'qwencloud-ap-northeast-1': 'ap-northeast-1',
    'qwencloud-us-east-1': 'us-east-1',
  };

  for (const [service, region] of Object.entries(regions)) {
    process.env.GRIGDESK_QWEN_SERVICE = service;

    const baseUrl = `https://${region}.maas.qwencloudapi.com/compatible-mode/v1`;
    const urls = [];
    const snapshot = await resolveQwenSnapshot(fixture.config, {
      fetch: async (url, init) => {
        urls.push(url);
        assert.equal(init.headers.Authorization, `Bearer ${QWEN_KEY}`);
        assert.equal(init.redirect, 'error');

        return Response.json({ data: [{ id: 'fixture-model' }] });
      },
    });

    assert.deepEqual(urls, [`${baseUrl}/models`]);
    assert.equal(snapshot.models[0].entry.baseUrl, baseUrl);
  }
});

/**
 * Individual Plan QwenCloud использует собственный endpoint, а не Alibaba Coding Plan.
 * Полный ответ API проходит native-подтверждение без общего семейства для разных моделей.
 */
test('qwencloud-token-plan-preserves-qwen4-and-full-live-model-list', async (t) => {
  const fixture = await cleanInstall(t);
  const adapter = await qwenAdapter();
  const ids = ['qwen4-max', 'qwen4-max-preview', 'qwen3.8-max', 'qwen3.8-flash', 'qwen3.7-plus', 'auto'];
  const urls = [];

  process.env.GRIGDESK_QWEN_SERVICE = 'qwencloud-token';

  const models = await adapter.catalog(fixture.config, {
    fetch: async (url) => {
      urls.push(url);

      return Response.json({ data: ids.map((id) => ({ id })) });
    },
  });

  assert.deepEqual(urls, ['https://token-plan.maas.qwencloudapi.com/compatible-mode/v1/models']);
  assert.deepEqual(models.map((model) => model.id), ids.map((id) => `${id}(openai)`));
  assert.deepEqual(models.map(({ context }) => context), [
    1_000_000, undefined, undefined, 1_000_000, undefined, undefined,
  ]);
  assert.deepEqual(models.map(({ efforts }) => efforts), [
    ['none', 'low', 'high', 'xhigh'], [], ['none', 'low', 'medium', 'xhigh'],
    ['none', 'low', 'medium', 'xhigh'], [], [],
  ]);
  assert.ok(models.filter((model) => model.context === undefined).every((model) => model.contextUnverified));
  assert.ok(models.every((model) => !model.family));
  assert.equal(adapter.auth(fixture.config).available, true);
});

test('Qwen читает заявленные уровни новых моделей и применяет паспорт датированным версиям', async (t) => {
  const fixture = await cleanInstall(t);

  process.env.GRIGDESK_QWEN_SERVICE = 'qwencloud-token';

  const data = [
    {
      id: 'future-model',
      capabilities: { reasoning: {
        profile: 'dashscope-effort',
        efforts: ['low', 'max'],
        canDisable: false,
      } },
    },
    {
      id: 'qwen3.8-max',
      capabilities: { reasoning: { efforts: ['high'] } },
    },
    { id: 'qwen3.8-max-2026-12-15' },
    { id: 'qwen3.8-max-latest' },
    { id: 'qwen3.8-max-other' },
    {
      id: 'undeclared-model',
      capabilities: { reasoning: { profile: 'openai-effort', efforts: ['ultra'] } },
    },
  ];
  const models = await qwenAdapter().catalog(fixture.config, {
    fetch: async () => Response.json({ data }),
  });

  assert.deepEqual(models.map(({ efforts }) => efforts), [
    ['low', 'max'], ['none', 'high'],
    ['none', 'low', 'medium', 'xhigh'], ['none', 'low', 'medium', 'xhigh'], [], [],
  ]);
});

test('Справочник даёт Effort новой модели только на совпадающем подключении Qwen', async (t) => {
  const fixture = await cleanInstall(t);

  process.env.GRIGDESK_QWEN_SERVICE = 'qwencloud-token';

  const route = 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1';
  const available = ['qwen-future', 'qwen-other-route', 'qwen3.8-max'];
  const fetch = async () => Response.json({ data: available.map((id) => ({ id })) });
  const models = Object.fromEntries([...available, 'qwen-unavailable'].map((id) => [id, {
    id,
    api: { 'chat-completions': {
      base_url: id === 'qwen-other-route' ? 'https://elsewhere.test/v1' : route,
    } },
    capabilities: { reasoning: {
      supported: true,
      effort: ['max'],
      toggle: true,
    } },
  }]));
  const adapter = qwenAdapter();
  const enriched = await adapter.catalog(fixture.config, {
    fetch,
    marketplaceFetch: async (url, init) => {
      assert.equal(url, 'https://models.dev/experimental/v2.0/providers/alibaba-token-plan.json');
      assert.equal(init.headers, undefined);
      assert.equal(init.redirect, 'error');

      return Response.json({ id: 'alibaba-token-plan', models });
    },
  });

  assert.deepEqual(enriched.map(({ id }) => id), available.map((id) => `${id}(openai)`));
  assert.deepEqual(enriched.map(({ efforts }) => efforts), [['none', 'max'], [], ['none', 'max']]);

  const fallback = await adapter.catalog(fixture.config, {
    fetch,
    marketplaceFetch: async () => new Response(null, { status: 503 }),
  });

  assert.deepEqual(fallback.map(({ efforts }) => efforts), [[], [], ['none', 'low', 'medium', 'xhigh']]);
});

test('Сторонняя модель получает Effort по точному провайдеру, id и адресу Chat Completions', async (t) => {
  const fixture = await cleanInstall(t);

  process.env.GRIGDESK_QWEN_SERVICE = 'qwencloud-token';

  const route = 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1';
  const ids = ['deepseek-v4.1-flash-1017', 'deepseek-other-route', 'deepseek-id-mismatch'];
  const fetch = async () => Response.json({ data: ids.map((id) => ({ id })) });
  const published = {
    id: 'alibaba-token-plan',
    models: {
      'deepseek-v4.1-flash-1017': {
        id: 'deepseek-v4.1-flash-1017',
        api: { 'chat-completions': { base_url: route } },
        modalities: { input: ['text', 'image/png'] },
        capabilities: {
          reasoning: {
            supported: true,
            toggle: true,
            default: { type: 'effort', value: 'high' },
            effort: ['low', 'high', 'max'],
          },
        },
      },
      'deepseek-other-route': {
        id: 'deepseek-other-route',
        api: { 'chat-completions': { base_url: 'https://elsewhere.test/v1' } },
        capabilities: { reasoning: { supported: true, effort: ['low', 'high', 'max'] } },
      },
      'deepseek-id-mismatch': {
        id: 'another-model',
        api: { 'chat-completions': { base_url: route } },
        capabilities: { reasoning: { supported: true, effort: ['low', 'high', 'max'] } },
      },
    },
  };
  const models = await qwenAdapter().catalog(fixture.config, {
    fetch,
    marketplaceFetch: async () => Response.json(published),
  });
  const byId = new Map(models.map((model) => [model.id, model]));

  assert.deepEqual(byId.get('deepseek-v4.1-flash-1017(openai)').efforts,
    ['none', 'low', 'high', 'max']);
  assert.equal(byId.get('deepseek-v4.1-flash-1017(openai)').reasoningOff, 'none');
  assert.equal(byId.get('deepseek-v4.1-flash-1017(openai)').defaultEffort, 'high');
  assert.deepEqual(byId.get('deepseek-v4.1-flash-1017(openai)').inputModalities, ['text', 'image']);
  // Чужой адрес и чужой id не доказывают возможность, даже если имя провайдера совпало.
  assert.deepEqual(byId.get('deepseek-other-route(openai)').efforts, []);
  assert.deepEqual(byId.get('deepseek-id-mismatch(openai)').efforts, []);
});

test('Qwen различает явный image, явный текст и молчание живого листинга', async (t) => {
  const fixture = await cleanInstall(t);

  process.env.GRIGDESK_QWEN_SERVICE = 'qwencloud-token';

  const route = 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1';
  const data = [
    { id: 'qwen-explicit-image', architecture: { input_modalities: ['text', 'image'] } },
    { id: 'qwen-explicit-text', architecture: { input_modalities: ['text'] } },
    { id: 'qwen-silent' },
    { id: 'qwen-silent-plain' },
    { id: 'qwen-silent-text', architecture: {} },
  ];
  const fetch = async () => Response.json({ data });
  const published = {
    id: 'alibaba-token-plan',
    models: {
      // Справочник противоречит явной декларации — побеждает декларация сервиса.
      'qwen-explicit-image': {
        id: 'qwen-explicit-image',
        api: { 'chat-completions': { base_url: route } },
        modalities: { input: ['text'] },
      },
      'qwen-explicit-text': {
        id: 'qwen-explicit-text',
        api: { 'chat-completions': { base_url: route } },
        modalities: { input: ['text', 'image/png'] },
        capabilities: {
          reasoning: {
            supported: true,
            effort: ['max'],
            toggle: true,
          },
        },
      },
      // Модель без reasoning всё равно объявляет MIME-типы изображений.
      'qwen-silent': {
        id: 'qwen-silent',
        api: { 'chat-completions': { base_url: route } },
        modalities: { input: ['text', 'image/bmp', 'image/png'] },
      },
      'qwen-silent-plain': {
        id: 'qwen-silent-plain',
        api: { 'chat-completions': { base_url: route } },
        modalities: { input: ['text', 'image'] },
      },
      'qwen-silent-text': {
        id: 'qwen-silent-text',
        api: { 'chat-completions': { base_url: route } },
        modalities: { input: ['text'] },
      },
    },
  };
  const marketplaceFetch = async (url) => {
    assert.equal(url, 'https://models.dev/experimental/v2.0/providers/alibaba-token-plan.json');

    return Response.json(published);
  };
  const adapter = qwenAdapter();
  const models = await adapter.catalog(fixture.config, { fetch, marketplaceFetch });
  const byId = new Map(models.map((model) => [model.id, model]));
  const plain = (id) => {
    const model = byId.get(`${id}(openai)`);

    assert.ok(model, `Каталог не содержит ${id}`);

    return {
      inputModalities: model.inputModalities,
      imageInput: model.imageInput,
      efforts: model.efforts,
    };
  };

  assert.deepEqual(plain('qwen-explicit-image'), {
    inputModalities: ['text', 'image'],
    imageInput: true,
    efforts: [],
  });
  assert.deepEqual(plain('qwen-explicit-text'), {
    inputModalities: ['text'],
    imageInput: undefined,
    efforts: ['none', 'max'],
  });
  assert.deepEqual(plain('qwen-silent'), {
    inputModalities: ['text', 'image'],
    imageInput: true,
    efforts: [],
  });
  assert.deepEqual(plain('qwen-silent-plain'), {
    inputModalities: ['text', 'image'],
    imageInput: true,
    efforts: [],
  });
  assert.deepEqual(plain('qwen-silent-text'), {
    inputModalities: ['text'],
    imageInput: undefined,
    efforts: [],
  });

  // Недоступность справочника оставляет явные декларации и не обещает зрение молчащим.
  const failed = await adapter.catalog(fixture.config, {
    fetch,
    marketplaceFetch: async () => new Response(null, { status: 503 }),
  });
  const failedById = new Map(failed.map((model) => [model.id, model]));

  assert.deepEqual(failedById.get('qwen-silent(openai)').inputModalities, ['text']);
  assert.deepEqual(failedById.get('qwen-explicit-image(openai)').inputModalities, ['text', 'image']);
});

test('ручная запись generationConfig приоритетнее справочника, а молчание ручного каталога текстовое',
  async () => {
    const route = 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1';
    const entry = (id, generationConfig) => ({
      id: `${id}(openai)`,
      authType: 'openai',
      entry: {
        id,
        baseUrl: route,
        envKey: 'QWEN_TEST_KEY',
        ...(generationConfig ? { generationConfig } : {}),
      },
    });
    const snapshot = {
      automatic: false,
      fingerprint: 'fixture',
      envKeys: ['QWEN_TEST_KEY'],
      models: [
        entry('qwen-manual-image', { modalities: { image: true } }),
        entry('qwen-manual-text', { modalities: { image: false } }),
        entry('qwen-manual-silent'),
      ],
    };
    const published = new Map(snapshot.models.map((model) => [
      String(model.entry.id), { image: true },
    ]));
    const projected = projectQwenModels(snapshot, published);
    const byId = new Map(projected.map((model) => [model.id, model]));

    assert.deepEqual(byId.get('qwen-manual-image(openai)').inputModalities, ['text', 'image']);
    assert.deepEqual(byId.get('qwen-manual-text(openai)').inputModalities, ['text']);
    assert.deepEqual(byId.get('qwen-manual-silent(openai)').inputModalities, ['text']);

    // Явная запись ручного каталога сильнее справочника даже при автоматическом флаге.
    assert.equal(resolveQwenImageInput(snapshot.models[1].entry, {
      automatic: true,
      published: { image: true },
    }), false);
    assert.equal(resolveQwenImageInput(snapshot.models[2].entry, {
      automatic: true,
      published: { image: true },
    }), true);
    assert.equal(resolveQwenImageInput(snapshot.models[2].entry, {
      automatic: false,
      published: { image: true },
    }), false);
  });

test('qwen-discovery-refusal-is-visible-and-never-switches-service', async (t) => {
  const fixture = await cleanInstall(t);
  const adapter = await qwenAdapter();
  let calls = 0;

  process.env.GRIGDESK_QWEN_SERVICE = 'qwencloud-eu-central-1';

  await assert.rejects(resolveQwenSnapshot(fixture.config, {
    fetch: async (url) => {
      calls += 1;
      assert.match(url, /^https:\/\/eu-central-1\.maas\.qwencloudapi\.com\//u);

      return new Response(QWEN_KEY, { status: 401 });
    },
  }), /HTTP 401/);
  assert.equal(calls, 1);
  assert.equal(adapter.auth(fixture.config).available, false);
  assert.match(adapter.auth(fixture.config).label, /HTTP 401/);
  assert.equal(adapter.auth(fixture.config).label.includes(QWEN_KEY), false);

  await resolveQwenSnapshot(fixture.config, {
    refresh: true,
    fetch: async () => Response.json({ data: [{ id: 'recovered' }] }),
  });
  assert.equal(adapter.auth(fixture.config).available, true);
  process.env.GRIGDESK_QWEN_SERVICE = 'unknown-service';
  await assert.rejects(resolveQwenSnapshot(fixture.config, {
    fetch: async () => assert.fail('Неизвестный сервис не получает ключ'),
  }), /выберите сервис/);
});

test('временный отказ сохраняет каталог до восстановления или явного отказа доступа', async (t) => {
  const fixture = await cleanInstall(t);
  const adapter = await qwenAdapter();
  const fetch = async () => Response.json({ data: [{ id: 'confirmed-model' }] });
  const temporaryFailure = async () => new Response(null, { status: 503 });
  const initial = Date.now();

  process.env.GRIGDESK_QWEN_SERVICE = 'qwencloud-token';
  t.mock.timers.enable({ apis: ['Date'], now: initial });
  await adapter.catalog(fixture.config, { fetch });
  t.mock.timers.setTime(initial + 61_000);

  const retained = await adapter.catalog(fixture.config, { fetch: temporaryFailure });

  assert.deepEqual(retained.map((model) => model.id), ['confirmed-model(openai)']);
  assert.equal(adapter.auth(fixture.config).available, true);
  assert.match(adapter.auth(fixture.config).label, /HTTP 503.*последний подтверждённый каталог/);

  const snapshot = await resolveQwenSnapshot(fixture.config, {
    fetch: async () => assert.fail('Ход может использовать подтверждённую модель до следующего опроса'),
  });

  assert.equal(snapshot.models[0].id, 'confirmed-model(openai)');
  process.env.DASHSCOPE_API_KEY = 'different-synthetic-key';

  await assert.rejects(adapter.catalog(fixture.config, { fetch: temporaryFailure }), /HTTP 503/);
  assert.equal(adapter.auth(fixture.config).available, false);
  process.env.DASHSCOPE_API_KEY = QWEN_KEY;

  const recovered = await adapter.catalog(fixture.config, {
    fetch: async () => Response.json({ data: [{ id: 'updated-model' }] }),
  });

  assert.deepEqual(recovered.map((model) => model.id), ['updated-model(openai)']);
  assert.equal(adapter.auth(fixture.config).label, 'Ключ API настроен.');
  await assert.rejects(adapter.catalog(fixture.config, {
    fetch: async () => new Response(null, { status: 401 }),
  }), /HTTP 401/);
  assert.equal(adapter.auth(fixture.config).available, false);
  await assert.rejects(adapter.catalog(fixture.config, { fetch: temporaryFailure }), /HTTP 503/);
  assert.equal(adapter.auth(fixture.config).available, false);

  await adapter.catalog(fixture.config, { fetch });

  assert.equal(adapter.auth(fixture.config).available, true);
  assert.equal(adapter.auth(fixture.config).label, 'Ключ API настроен.');
});

test('обрыв тела HTTP 200 сохраняет каталог, ошибочный JSON отзывает его', async (t) => {
  const fixture = await cleanInstall(t);
  const adapter = await qwenAdapter();

  await adapter.catalog(fixture.config, {
    fetch: async () => Response.json({ data: [{ id: 'confirmed-model' }] }),
  });

  const kept = await adapter.catalog(fixture.config, {
    fetch: async () => new Response(new ReadableStream({
      start(controller) {
        controller.error(new TypeError('terminated', { cause: { code: 'UND_ERR_SOCKET' } }));
      },
    }), { status: 200 }),
  });

  assert.equal(kept[0].id, 'confirmed-model(openai)');
  assert.equal(adapter.auth(fixture.config).available, true);
  assert.match(adapter.auth(fixture.config).label, /UND_ERR_SOCKET/);
  await assert.rejects(adapter.catalog(fixture.config, {
    fetch: async () => new Response('{"data":', { status: 200 }),
  }), /неверный каталог/);
  assert.equal(adapter.auth(fixture.config).available, false);
});

test('отмена и временный отказ не продлевают срок подтверждения каталога', async (t) => {
  const fixture = await cleanInstall(t);
  const adapter = await qwenAdapter();
  const controller = new AbortController();
  const timeout = async () => {
    throw new DOMException('Нет ответа.', 'TimeoutError');
  };
  const initial = Date.now();

  t.mock.timers.enable({ apis: ['Date'], now: initial });
  await adapter.catalog(fixture.config, {
    fetch: async () => Response.json({ data: [{ id: 'confirmed-model' }] }),
  });
  t.mock.timers.setTime(initial + 61_000);

  await assert.rejects(resolveQwenSnapshot(fixture.config, {
    signal: controller.signal,
    fetch: async () => {
      controller.abort();
      controller.signal.throwIfAborted();
    },
  }), { name: 'AbortError' });
  assert.equal(adapter.auth(fixture.config).label, 'Ключ API настроен.');

  await adapter.catalog(fixture.config, { fetch: timeout });
  assert.equal(adapter.auth(fixture.config).available, true);
  assert.match(adapter.auth(fixture.config).label, /время ожидания/);

  t.mock.timers.setTime(initial + 300_001);
  assert.equal(adapter.auth(fixture.config).available, false);
  await assert.rejects(adapter.catalog(fixture.config, { fetch: timeout }), /время ожидания/);
});

test('qwen-discovery-validates-data-and-cancels-without-exposing-fetch-errors', async (t) => {
  const fixture = await cleanInstall(t);

  for (const body of [{}, { data: [] }, { data: [{ id: 'bad\nmodel' }] }]) {
    await assert.rejects(resolveQwenSnapshot(fixture.config, {
      refresh: true,
      fetch: async () => Response.json(body),
    }), /каталог|модели чата/);
  }

  await assert.rejects(resolveQwenSnapshot(fixture.config, {
    refresh: true,
    fetch: async () => {
      throw new Error(`untrusted HTTP diagnostic ${QWEN_KEY}`);
    },
  }), (error) => !error.message.includes(QWEN_KEY) && /проверьте сервис/.test(error.message));

  const controller = new AbortController();

  controller.abort();
  await assert.rejects(resolveQwenSnapshot(fixture.config, {
    signal: controller.signal,
    fetch: async () => assert.fail('Отменённое чтение не запускается'),
  }), { name: 'AbortError' });
});

test('qwen-discovery-preserves-existing-provider-config-and-does-not-commit-stale-account', async (t) => {
  const fixture = await qwenFixture(t);
  const original = await readFile(fixture.file, 'utf8');
  const configured = await resolveQwenSnapshot(fixture.config, {
    fetch: async () => assert.fail('Явная конфигурация имеет приоритет'),
  });

  assert.equal(configured.automatic, false);
  assert.equal(configured.models.length, 2);
  assert.equal(await readFile(fixture.file, 'utf8'), original);
  await fixture.writeSettings({ modelProviders: {} });
  assert.equal((await resolveQwenSnapshot(fixture.config)).models.length, 0);
  await rm(fixture.file);

  const initial = readQwenSnapshot(fixture.config).fingerprint;

  await assert.rejects(resolveQwenSnapshot(fixture.config, {
    fetch: async () => {
      process.env.DASHSCOPE_API_KEY = 'changed-during-discovery';

      return Response.json({ data: [{ id: 'previous-account-model' }] });
    },
  }), /настройки доступа изменились/);
  assert.notEqual(readQwenSnapshot(fixture.config).fingerprint, initial);
});

test('qwen-discovery-marks-nonchat-and-captures-created-without-leaking-into-cli-settings', async (t) => {
  const fixture = await cleanInstall(t);
  const adapter = await qwenAdapter();
  const data = [
    { id: 'qwen3.8-max', created: 1760000000 },
    { id: 'wan3.0-video', created: 1760000001 },
    { id: 'qwen-audio-3.0-tts-plus' },
    { id: 'image-route', architecture: { output_modalities: ['image'] } },
    { id: 'bad-date', created: -5 },
  ];
  const models = await adapter.catalog(fixture.config, {
    fetch: async () => Response.json({ data }),
  });
  const byId = new Map(models.map((model) => [model.id, model]));

  assert.equal(byId.get('qwen3.8-max(openai)').createdAt, new Date(1760000000 * 1000).toISOString());
  assert.equal(byId.get('qwen3.8-max(openai)').nonChat, undefined);
  assert.equal(byId.get('wan3.0-video(openai)').nonChat, true);
  assert.match(byId.get('wan3.0-video(openai)').nonChatReason.reason, /видео/u);
  assert.equal(byId.get('qwen-audio-3.0-tts-plus(openai)').nonChat, true);
  assert.equal(byId.get('image-route(openai)').nonChat, true);
  assert.match(byId.get('image-route(openai)').nonChatReason, /нетекстовый/u);
  assert.equal(byId.get('bad-date(openai)').createdAt, undefined);

  const snapshot = await resolveQwenSnapshot(fixture.config, {
    fetch: async () => assert.fail('Каталог уже получен и закэширован'),
  });
  const serialized = JSON.stringify(snapshot.models.map((entry) => entry.entry));

  assert.equal(serialized.includes('nonChat'), false);
  assert.equal(serialized.includes('createdAt'), false);
  assert.equal(serialized.includes(QWEN_KEY), false);
});
