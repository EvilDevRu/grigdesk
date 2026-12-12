import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { runQwenUntrusted } from '../../server/src/lib/qwen/modelOnly.ts';
import type { QwenSnapshot } from '../../server/src/lib/qwen/settings.ts';

// Снимок каталога фиксирует адрес сервиса и имя ключа; сам ключ передаётся
// только через env теста и не попадает в snapshot или результат. Зрение объявлено
// тем же полем каталога, по которому его переносит projectQwenModels.
// Внутренний id содержит маршрут `(openai)`, а исходный id записи — поле entry.id.
const snapshot: QwenSnapshot = {
  models: [{
    id: 'qwen3.8-vl(openai)',
    authType: 'openai',
    entry: {
      id: 'qwen3.8-vl',
      baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      envKey: 'QWEN_TEST_KEY',
      name: 'Qwen3.8 VL',
      generationConfig: { modalities: { image: true } },
    },
  }, {
    id: 'qwen3.8-text(openai)',
    authType: 'openai',
    entry: {
      id: 'qwen3.8-text',
      baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      envKey: 'QWEN_TEST_KEY',
      name: 'Qwen3.8 Text',
    },
  }],
  fingerprint: 'fixture',
  envKeys: ['QWEN_TEST_KEY'],
  automatic: false,
};

const IMAGE = {
  mediaType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAF'
    + 'AQH/ifTlBQAAAABJRU5ErkJggg==',
};

function fakeFetch(calls: Array<{ url: string; init: RequestInit | undefined }>) {
  return async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });

    return new Response(JSON.stringify({
      choices: [{
        message: { content: 'На схеме красный круг.' },
      }],
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
}

test('QWEN-VISION-T1: картинка уходит в выбранный сервис тем же ключом', async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const result = await runQwenUntrusted({
    config: {},
    message: 'Опиши изображение.',
    model: 'qwen3.8-vl(openai)',
    effort: 'low',
    images: [IMAGE],
    providerSettings: {},
  }, {
    snapshot,
    env: { QWEN_TEST_KEY: 'synthetic-key' },
    fetchImpl: fakeFetch(calls) as typeof fetch,
  });

  assert.equal(result.reply, 'На схеме красный круг.');
  assert.equal(result.sessionId, null);
  assert.equal(calls.length, 1);

  const call = calls[0]!;
  const headers = call.init?.headers as Record<string, string>;

  assert.equal(call.url, 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions');
  assert.equal(call.init?.redirect, 'error');
  assert.deepEqual(headers.authorization, 'Bearer synthetic-key');

  const body = JSON.parse(String(call.init?.body));

  assert.equal(body.model, 'qwen3.8-vl');
  assert.equal(body.stream, false);
  assert.equal(body.reasoning_effort, 'low');
  assert.deepEqual(body.messages[0].content[1], {
    type: 'image_url',
    image_url: { url: `data:image/png;base64,${IMAGE.data}` },
  });
  assert.equal('tools' in body, false);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-key/u);
});

test('QWEN-VISION-T2: нет ключа или модели — отказ до сети', async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const base = {
    config: {},
    message: 'Опиши изображение.',
    model: 'qwen3.8-vl(openai)',
    images: [IMAGE],
  };

  await assert.rejects(runQwenUntrusted(base, {
    snapshot,
    env: {},
    fetchImpl: fakeFetch(calls) as typeof fetch,
  }), { code: 'qwen_key_missing' });
  await assert.rejects(runQwenUntrusted({
    ...base,
    model: 'missing-model',
  }, {
    snapshot,
    env: { QWEN_TEST_KEY: 'synthetic-key' },
    fetchImpl: fakeFetch(calls) as typeof fetch,
  }), { code: 'no_vision_model' });
  assert.equal(calls.length, 0);
});

test('QWEN-VISION-T3: повреждённая картинка отклоняется без запроса', async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];

  await assert.rejects(runQwenUntrusted({
    config: {},
    message: 'Опиши изображение.',
    model: 'qwen3.8-vl(openai)',
    images: [{
      mediaType: 'image/svg+xml',
      data: 'not-an-image',
    }],
  }, {
    snapshot,
    env: { QWEN_TEST_KEY: 'synthetic-key' },
    fetchImpl: fakeFetch(calls) as typeof fetch,
  }), { code: 'unsupported_media' });
  assert.equal(calls.length, 0);
});

test('QWEN-VISION-T4: текстовая модель с картинкой отклоняется без сети', async () => {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];

  await assert.rejects(runQwenUntrusted({
    config: {},
    message: 'Опиши изображение.',
    model: 'qwen3.8-text(openai)',
    images: [IMAGE],
  }, {
    snapshot,
    env: { QWEN_TEST_KEY: 'synthetic-key' },
    fetchImpl: fakeFetch(calls) as typeof fetch,
  }), { code: 'unsupported_media' });
  assert.equal(calls.length, 0);
});

test('QWEN-VISION-T5: зависший сервис отменяется по сроку', async () => {
  const fetchImpl = async (_url: string | URL | Request, init?: RequestInit) => (
    new Promise<Response>((_resolve, reject) => {
      const abort = () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      };

      if (init?.signal?.aborted) {
        abort();

        return;
      }

      init?.signal?.addEventListener('abort', abort, { once: true });
    })
  );

  await assert.rejects(runQwenUntrusted({
    config: {},
    message: 'Опиши изображение.',
    model: 'qwen3.8-vl(openai)',
    images: [IMAGE],
    timeoutMs: 20,
  }, {
    snapshot,
    env: { QWEN_TEST_KEY: 'synthetic-key' },
    fetchImpl: fetchImpl as typeof fetch,
  }), { code: 'model_timeout' });
});

test('QWEN-VISION-T6: ответ сверх предела отклоняется до JSON.parse', async () => {
  const fetchImpl = async () => new Response('x'.repeat(2 * 1024 * 1024 + 1), { status: 200 });

  await assert.rejects(runQwenUntrusted({
    config: {},
    message: 'Опиши изображение.',
    model: 'qwen3.8-vl(openai)',
    images: [IMAGE],
  }, {
    snapshot,
    env: { QWEN_TEST_KEY: 'synthetic-key' },
    fetchImpl: fetchImpl as typeof fetch,
  }), (error: Error & { code?: string }) => {
    assert.equal(error.code, 'vision_failed');
    assert.match(error.message, /слишком большой/u);

    return true;
  });
});

type HttpCall = { url: string; init: RequestInit | undefined };

function jsonResponse(value: unknown) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

// Ручной каталог читается из временного settings.json; системные файлы Qwen
// уводятся на несуществующие пути, чтобы проверка не зависела от машины.
async function qwenSettingsHome(t: test.TestContext, settings: Record<string, unknown>) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'qwen-model-only-'));
  const saved = new Map<string, string | undefined>();

  await fs.writeFile(path.join(home, 'settings.json'), JSON.stringify(settings));
  t.after(() => fs.rm(home, { recursive: true, force: true }));

  for (const key of ['QWEN_CODE_SYSTEM_DEFAULTS_PATH', 'QWEN_CODE_SYSTEM_SETTINGS_PATH']) {
    saved.set(key, process.env[key]);
    process.env[key] = path.join(home, `missing-${key}.json`);
  }

  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  return home;
}

function manualRouteFetch(calls: HttpCall[], reply = 'На схеме красный круг.') {
  return async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);

    calls.push({ url: target, init });

    if (target.includes('/v1/messages')) {
      return jsonResponse({ content: [{ type: 'text', text: reply }] });
    }

    if (target.includes(':generateContent')) {
      return jsonResponse({ candidates: [{ content: { parts: [{ text: reply }] } }] });
    }

    return jsonResponse({ choices: [{ message: { content: reply } }] });
  };
}

test('QWEN-VISION-T7: ручной каталог — исходный id в теле и выбранный маршрут', async (t) => {
  const home = await qwenSettingsHome(t, {
    modelProviders: {
      openai: [{
        id: 'qwen3.8-vl',
        name: 'Qwen3.8 VL',
        envKey: 'QWEN_TEST_KEY',
        baseUrl: 'https://manual-openai.invalid/v1',
        generationConfig: { modalities: { image: true } },
      }],
      anthropic: [{
        id: 'qwen3.8-vl-anthropic',
        name: 'Qwen3.8 VL Anthropic',
        envKey: 'QWEN_ANTHROPIC_KEY',
        baseUrl: 'https://manual-anthropic.invalid',
        generationConfig: { modalities: { image: true } },
      }],
      gemini: [{
        id: 'qwen3.8-vl-gemini',
        name: 'Qwen3.8 VL Gemini',
        envKey: 'QWEN_GEMINI_KEY',
        baseUrl: 'https://manual-gemini.invalid',
        generationConfig: { modalities: { image: true } },
      }],
    },
  });
  const calls: HttpCall[] = [];
  const env = {
    QWEN_TEST_KEY: 'synthetic-openai-key',
    QWEN_ANTHROPIC_KEY: 'synthetic-anthropic-key',
    QWEN_GEMINI_KEY: 'synthetic-gemini-key',
  };
  const fetchImpl = manualRouteFetch(calls) as typeof fetch;
  const base = {
    config: { qwenHome: home },
    message: 'Опиши изображение.',
    images: [IMAGE],
  };

  await runQwenUntrusted({ ...base, model: 'qwen3.8-vl(openai)' }, {
    env,
    fetchImpl,
  });
  await runQwenUntrusted({ ...base, model: 'qwen3.8-vl-anthropic(anthropic)' }, {
    env,
    fetchImpl,
  });
  await runQwenUntrusted({ ...base, model: 'qwen3.8-vl-gemini(gemini)' }, {
    env,
    fetchImpl,
  });

  assert.equal(calls.length, 3);
  assert.equal(calls[0]!.url, 'https://manual-openai.invalid/v1/chat/completions');
  assert.equal(calls[1]!.url, 'https://manual-anthropic.invalid/v1/messages');
  assert.equal(calls[2]!.url,
    'https://manual-gemini.invalid/v1beta/models/qwen3.8-vl-gemini:generateContent');

  const openaiHeaders = calls[0]!.init?.headers as Record<string, string>;
  const anthropicHeaders = calls[1]!.init?.headers as Record<string, string>;
  const geminiHeaders = calls[2]!.init?.headers as Record<string, string>;

  assert.equal(openaiHeaders.authorization, 'Bearer synthetic-openai-key');
  assert.equal(anthropicHeaders['x-api-key'], 'synthetic-anthropic-key');
  assert.equal(geminiHeaders['x-goog-api-key'], 'synthetic-gemini-key');

  const openaiBody = JSON.parse(String(calls[0]!.init?.body));
  const anthropicBody = JSON.parse(String(calls[1]!.init?.body));
  const geminiBody = JSON.parse(String(calls[2]!.init?.body));

  assert.equal(openaiBody.model, 'qwen3.8-vl');
  assert.equal(anthropicBody.model, 'qwen3.8-vl-anthropic');
  assert.equal('model' in geminiBody, false);
  assert.equal(openaiBody.messages[0].content[1].image_url.url,
    `data:image/png;base64,${IMAGE.data}`);
});

test('QWEN-VISION-T8: автоматический каталог разрешается тем же загрузчиком', async (t) => {
  const home = await qwenSettingsHome(t, {});
  const previousKey = process.env.DASHSCOPE_API_KEY;
  const calls: HttpCall[] = [];

  process.env.DASHSCOPE_API_KEY = 'synthetic-catalog-key';
  t.after(() => {
    if (previousKey === undefined) {
      delete process.env.DASHSCOPE_API_KEY;
    } else {
      process.env.DASHSCOPE_API_KEY = previousKey;
    }
  });

  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);

    calls.push({ url: target, init });

    if (target.endsWith('/models')) {
      return jsonResponse({
        data: [{
          id: 'qwen3.8-vl',
          name: 'Qwen3.8 VL',
          created: 1_700_000_000,
          architecture: {
            input_modalities: ['text', 'image'],
            output_modalities: ['text'],
          },
        }],
      });
    }

    return jsonResponse({ choices: [{ message: { content: 'На схеме красный круг.' } }] });
  }) as typeof fetch;
  const result = await runQwenUntrusted({
    config: { qwenHome: home },
    message: 'Опиши изображение.',
    model: 'qwen3.8-vl(openai)',
    images: [IMAGE],
  }, {
    env: { DASHSCOPE_API_KEY: 'synthetic-catalog-key' },
    fetchImpl,
    discovery: {
      fetch: fetchImpl,
      service: { label: 'Test', baseUrl: 'https://catalog.invalid/compatible-mode/v1' },
      refresh: true,
    },
  });

  assert.equal(result.reply, 'На схеме красный круг.');
  assert.equal(result.actualModel, 'qwen3.8-vl(openai)');
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.url, 'https://catalog.invalid/compatible-mode/v1/models');
  assert.deepEqual(calls[0]!.init?.headers, {
    Authorization: 'Bearer synthetic-catalog-key',
  });

  const body = JSON.parse(String(calls[1]!.init?.body));

  assert.equal(calls[1]!.url, 'https://catalog.invalid/compatible-mode/v1/chat/completions');
  assert.equal(body.model, 'qwen3.8-vl');
  assert.equal((calls[1]!.init?.headers as Record<string, string>).authorization,
    'Bearer synthetic-catalog-key');
});

test('QWEN-VISION-T9: зависший каталог отменяется тем же сроком', async (t) => {
  const home = await qwenSettingsHome(t, {});
  const previousKey = process.env.DASHSCOPE_API_KEY;

  process.env.DASHSCOPE_API_KEY = 'synthetic-catalog-key';
  t.after(() => {
    if (previousKey === undefined) {
      delete process.env.DASHSCOPE_API_KEY;
    } else {
      process.env.DASHSCOPE_API_KEY = previousKey;
    }
  });

  const fetchImpl = async (_url: string | URL | Request, init?: RequestInit) => (
    new Promise<Response>((_resolve, reject) => {
      const abort = () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      };

      if (init?.signal?.aborted) {
        abort();

        return;
      }

      init?.signal?.addEventListener('abort', abort, { once: true });
    })
  );

  await assert.rejects(runQwenUntrusted({
    config: { qwenHome: home },
    message: 'Опиши изображение.',
    model: 'qwen3.8-vl(openai)',
    images: [IMAGE],
    timeoutMs: 20,
  }, {
    env: { DASHSCOPE_API_KEY: 'synthetic-catalog-key' },
    fetchImpl: fetchImpl as typeof fetch,
    discovery: {
      fetch: fetchImpl as typeof fetch,
      service: { label: 'Test', baseUrl: 'https://catalog.invalid/compatible-mode/v1' },
      refresh: true,
    },
  }), { code: 'model_timeout' });
});

test('QWEN-VISION-T10: молчание автоматического листинга подтверждает справочник models.dev', async () => {
  const route = 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1';
  const calls: HttpCall[] = [];
  const marketplaceUrls: string[] = [];
  const automaticSnapshot: QwenSnapshot = {
    models: [{
      id: 'qwen-bare(openai)',
      authType: 'openai',
      entry: {
        id: 'qwen-bare',
        baseUrl: route,
        envKey: 'QWEN_TEST_KEY',
        name: 'Qwen Bare',
      },
    }],
    fingerprint: 'fixture',
    envKeys: ['QWEN_TEST_KEY'],
    automatic: true,
  };
  const marketplaceFetch = (async (url: string | URL | Request) => {
    marketplaceUrls.push(String(url));

    return jsonResponse({
      id: 'alibaba-token-plan',
      models: {
        'qwen-bare': {
          id: 'qwen-bare',
          api: { 'chat-completions': { base_url: route } },
          modalities: { input: ['text', 'image/png'] },
          capabilities: { reasoning: { supported: false } },
        },
      },
    });
  }) as typeof fetch;
  const result = await runQwenUntrusted({
    config: {},
    message: 'Опиши изображение.',
    model: 'qwen-bare(openai)',
    images: [IMAGE],
  }, {
    snapshot: automaticSnapshot,
    marketplaceFetch,
    env: { QWEN_TEST_KEY: 'synthetic-key' },
    fetchImpl: fakeFetch(calls) as typeof fetch,
  });

  assert.equal(result.reply, 'На схеме красный круг.');
  assert.deepEqual(marketplaceUrls,
    ['https://models.dev/experimental/v2.0/providers/alibaba-token-plan.json']);
  assert.equal(calls.length, 1);

  const body = JSON.parse(String(calls[0]!.init?.body));

  assert.equal(body.model, 'qwen-bare');
  assert.deepEqual(body.messages[0].content[1], {
    type: 'image_url',
    image_url: { url: `data:image/png;base64,${IMAGE.data}` },
  });
});

test('QWEN-VISION-T11: явный текст сервиса и молчание ручного каталога не перекрывает справочник',
  async () => {
    const route = 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1';
    const calls: HttpCall[] = [];
    const marketplaceFetch = async () => {
      throw new Error('справочник не должен читаться при явном отказе');
    };
    const automaticSnapshot: QwenSnapshot = {
      models: [{
        id: 'qwen-text(openai)',
        authType: 'openai',
        entry: {
          id: 'qwen-text',
          baseUrl: route,
          envKey: 'QWEN_TEST_KEY',
          generationConfig: { modalities: { image: false } },
        },
      }],
      fingerprint: 'fixture',
      envKeys: ['QWEN_TEST_KEY'],
      automatic: true,
    };

    await assert.rejects(runQwenUntrusted({
      config: {},
      message: 'Опиши изображение.',
      model: 'qwen-text(openai)',
      images: [IMAGE],
    }, {
      snapshot: automaticSnapshot,
      marketplaceFetch: marketplaceFetch as typeof fetch,
      env: { QWEN_TEST_KEY: 'synthetic-key' },
      fetchImpl: fakeFetch(calls) as typeof fetch,
    }), { code: 'unsupported_media' });
    assert.equal(calls.length, 0);

    await assert.rejects(runQwenUntrusted({
      config: {},
      message: 'Опиши изображение.',
      model: 'qwen3.8-text(openai)',
      images: [IMAGE],
    }, {
      snapshot,
      marketplaceFetch: marketplaceFetch as typeof fetch,
      env: { QWEN_TEST_KEY: 'synthetic-key' },
      fetchImpl: fakeFetch(calls) as typeof fetch,
    }), { code: 'unsupported_media' });
    assert.equal(calls.length, 0);
  });
