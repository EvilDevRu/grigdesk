import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';

import { openQwenModelGateway } from '../../server/src/lib/qwen/modelGateway.ts';
import { qwenModelProvider } from '../../server/src/lib/qwen/modelProvider.ts';

test('Шлюз Qwen пропускает закреплённое действие и закрывает редирект', async (t) => {
  const envKey = 'GRIGDESK_TEST_QWEN_MODEL_GATEWAY_KEY';
  const key = 'synthetic-upstream-key';
  const seen = [];
  const target = createServer(async (request, response) => {
    let raw = '';

    for await (const chunk of request) {
      raw += chunk;
    }

    seen.push({
      url: request.url,
      auth: request.headers.authorization,
      body: JSON.parse(raw),
    });

    if (seen.length === 1) {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end('data: [DONE]\n\n');
    } else {
      response.writeHead(307, { location: '/unapproved-destination' }).end();
    }
  });

  target.listen(0, '127.0.0.1');
  await once(target, 'listening');
  t.after(() => new Promise((resolve) => target.close(resolve)));

  const previous = process.env[envKey];

  process.env[envKey] = key;
  t.after(() => {
    if (previous === undefined) {
      delete process.env[envKey];
    } else {
      process.env[envKey] = previous;
    }
  });

  const model = {
    id: 'fixture(openai)',
    authType: 'openai',
    entry: {
      id: 'fixture',
      baseUrl: `http://127.0.0.1:${target.address().port}/v1`,
      envKey,
    },
  };
  const gateway = await openQwenModelGateway({ models: [model] });

  t.after(() => gateway.close());

  const baseUrl = gateway.origin + '/' + qwenModelProvider(model).id;
  const route = baseUrl + '/chat/completions';
  const headers = { authorization: `Bearer ${gateway.token}` };

  assert.equal((await fetch(route, { method: 'POST' })).status, 403);
  assert.equal((await fetch(baseUrl + '/models', { method: 'POST', headers })).status, 403);
  assert.equal((await fetch(route, {
    method: 'POST',
    headers,
    body: '{"model":"foreign"}',
  })).status, 403);
  assert.deepEqual(seen, []);

  process.env[envKey] = 'rotated-after-preparation';

  const init = {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: 'fixture',
      tools: ['workflow', 'read', 'list_subagent_models'].map((name) => ({
        type: 'function',
        function: { name },
      })),
    }),
  };
  const completed = await fetch(route, init);

  assert.equal(completed.status, 200);
  assert.equal(await completed.text(), 'data: [DONE]\n\n');
  assert.equal((await fetch(route, init)).status, 502);
  assert.deepEqual(seen.map((request) => request.url), ['/v1/chat/completions', '/v1/chat/completions']);
  assert.ok(seen.every((request) => request.auth === `Bearer ${key}`));
  assert.deepEqual(seen[0].body.tools.map((tool) => tool.function.name), ['read']);
});

test('Шлюз Qwen пишет причины отказа и решает допуск MCP только по запросу с инструментами', async (t) => {
  const envKey = 'GRIGDESK_TEST_QWEN_MODEL_GATEWAY_AUX_KEY';
  const key = 'synthetic-upstream-key-aux';
  const seen = [];
  const target = createServer((request, response) => {
    let raw = '';

    request.on('data', (chunk) => {
      raw += chunk;
    });
    request.on('end', () => {
      seen.push(JSON.parse(raw));
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{}');
    });
  });

  target.listen(0, '127.0.0.1');
  await once(target, 'listening');
  t.after(() => new Promise((resolve) => target.close(resolve)));

  const previous = process.env[envKey];

  process.env[envKey] = key;
  t.after(() => {
    if (previous === undefined) {
      delete process.env[envKey];
    } else {
      process.env[envKey] = previous;
    }
  });

  const model = {
    id: 'fixture(openai)',
    authType: 'openai',
    entry: {
      id: 'fixture',
      baseUrl: `http://127.0.0.1:${target.address().port}/v1`,
      envKey,
    },
  };
  const warnings = [];
  const gateway = await openQwenModelGateway({ models: [model] }, true, {
    warn: (fields, message) => warnings.push({ fields, message }),
  });

  t.after(() => gateway.close());

  const route = gateway.origin + '/' + qwenModelProvider(model).id + '/chat/completions';
  const headers = { authorization: `Bearer ${gateway.token}`, 'content-type': 'application/json' };
  const post = (body) => fetch(route, {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

  // Служебный запрос без объявлений инструментов не решает защёлку и проходит.
  const auxiliary = await post({ model: 'fixture', messages: [] });

  assert.equal(auxiliary.status, 200);
  assert.equal(gateway.workMcpUnavailable(), false);

  // Инструменты объявлены, но рабочего MCP среди них нет: ход закрывается до сервиса.
  const tools = (name) => ({ model: 'fixture', tools: [{ type: 'function', function: { name } }] });
  const refused = await post(tools('bash'));

  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).error.code, 'grigdesk_work_mcp_unavailable');
  assert.equal(gateway.workMcpUnavailable(), true);
  assert.equal((await post(tools('mcp__grigdesk-work__act'))).status, 400);
  assert.equal(seen.length, 1, 'после отказа запросы не доходят до сервиса');

  // Битое тело — ошибка клиента, а не шлюза; чужой токен и тело без JSON тоже видны в журнале.
  assert.equal((await post('{not json')).status, 400);
  assert.equal((await fetch(route, {
    method: 'POST',
    headers: { authorization: 'Bearer wrong' },
    body: '{}',
  })).status, 403);

  assert.ok(warnings.some((entry) => /рабочий MCP/u.test(entry.message)));
  assert.ok(warnings.some((entry) => /без JSON/u.test(entry.message)));
  assert.ok(warnings.some((entry) => entry.fields.reason === 'token'));
  assert.doesNotMatch(JSON.stringify(warnings), new RegExp(`${gateway.token}|${key}`, 'u'));
});

test('Шлюз Qwen при таймауте загрузки изображения пишет число и размер кадров один раз', async (t) => {
  const envKey = 'GRIGDESK_TEST_QWEN_MODEL_GATEWAY_IMAGES_KEY';
  const key = 'synthetic-upstream-key-images';
  const seen = [];
  // Кадры: два из истории и один из read_image; байты Base64: 3 + 2 + 4.
  const historyFrame = 'data:image/png;base64,AAEC';
  const secondFrame = 'data:image/jpeg;base64,AAE=';
  const readFrame = 'data:image/png;base64,AAECAw==';
  const responses = [
    {
      status: 400,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        error: { code: 'InvalidParameter', message: 'Download multimodal file timed out' },
      }),
    },
    {
      status: 400,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        error: { code: 'InvalidApiKey', message: 'Invalid API key provided' },
      }),
    },
    {
      status: 400,
      headers: { 'content-type': 'application/json' },
      // Маркер за пределом чтения: остаётся только общая запись ответа.
      body: `{"error":{"code":"InvalidParameter","message":"${' '.repeat(80 * 1024)}`
        + 'Download multimodal file timed out"}}',
    },
    {
      status: 502,
      headers: {
        'x-request-id': 'upstream-fixture-502',
        'set-cookie': 'fixture-private-cookie=1',
      },
      body: '',
    },
    {
      status: 200,
      headers: { 'x-request-id': 'upstream-fixture-200' },
      body: 'ответ тестового сервиса',
    },
  ];
  const target = createServer((request, response) => {
    let raw = '';

    request.on('data', (chunk) => {
      raw += chunk;
    });
    request.on('end', () => {
      seen.push(JSON.parse(raw));

      const prepared = responses[seen.length - 1] ?? responses[responses.length - 1];

      response.writeHead(prepared.status, prepared.headers);
      response.end(prepared.body);
    });
  });

  target.listen(0, '127.0.0.1');
  await once(target, 'listening');
  t.after(() => new Promise((resolve) => target.close(resolve)));

  const previous = process.env[envKey];

  process.env[envKey] = key;
  t.after(() => {
    if (previous === undefined) {
      delete process.env[envKey];
    } else {
      process.env[envKey] = previous;
    }
  });

  const model = {
    id: 'fixture(openai)',
    authType: 'openai',
    entry: {
      id: 'fixture',
      baseUrl: `http://127.0.0.1:${target.address().port}/v1`,
      envKey,
    },
  };
  const warnings = [];
  const debug = [];
  const gateway = await openQwenModelGateway({ models: [model] }, false, {
    warn: (fields, message) => {
      warnings.push({ fields, message });
    },
    debug: (fields, message) => {
      debug.push({ fields, message });
    },
  });

  t.after(() => gateway.close());

  const route = gateway.origin + '/' + qwenModelProvider(model).id + '/chat/completions';
  const headers = { authorization: `Bearer ${gateway.token}`, 'content-type': 'application/json' };
  const body = JSON.stringify({
    model: 'fixture',
    messages: [
      { role: 'user', content: 'текстовая реплика после кадров' },
      { role: 'user', content: [
        { type: 'text', text: 'кадры из истории' },
        { type: 'image_url', image_url: { url: historyFrame } },
        { type: 'image_url', image_url: { url: secondFrame } },
      ] },
      { role: 'user', content: [
        { type: 'text', text: 'кадр read_image' },
        { type: 'image_url', image_url: { url: readFrame } },
      ] },
    ],
  });
  const post = () => fetch(route, {
    method: 'POST',
    headers,
    body,
  });
  const timeoutEntries = () => warnings
    .filter((entry) => /таймауте загрузки изображения/u.test(entry.message));

  // Клиент получает исходный 400, журнал — общую запись и диагностику маркера.
  const timedOut = await post();

  assert.equal(timedOut.status, 400);
  assert.equal(timedOut.headers.get('content-type'), 'application/json');
  assert.equal(await timedOut.text(), responses[0].body);
  assert.equal(seen.length, 1);
  assert.equal(warnings.length, 2);

  const entries = timeoutEntries();

  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0].fields, { images: 3, imageBytes: 9 });
  assert.equal(entries[0].message, 'Qwen: сервис моделей сообщил о таймауте загрузки изображения.');

  // Другой 400 оставляет общую запись и доходит до клиента целиком.
  const rejected = await post();

  assert.equal(rejected.status, 400);
  assert.equal(await rejected.text(), responses[1].body);
  assert.equal(timeoutEntries().length, 1);

  // Тело длиннее диагностического предела доходит до клиента целиком.
  const oversized = await post();

  assert.equal(oversized.status, 400);
  assert.equal(await oversized.text(), responses[2].body);
  assert.equal(seen.length, 3);
  assert.equal(timeoutEntries().length, 1);

  const fieldValues = {
    api: '/chat/completions',
    requestBytes: Buffer.byteLength(body),
    images: 3,
    imageBytes: 9,
  };
  const rejectedEntries = warnings.filter((entry) => entry.fields.status === 400);

  assert.equal(rejectedEntries.length, 3);

  for (const entry of rejectedEntries) {
    const { ms, ...fields } = entry.fields;

    assert.ok(Number.isFinite(ms) && ms >= 0);
    assert.deepEqual(fields, { ...fieldValues, status: 400 });
    assert.equal(entry.message, 'Qwen: сервис моделей вернул ошибку.');
  }

  const warningsBefore502 = warnings.length;
  const badGateway = await post();

  assert.equal(badGateway.status, 502);
  assert.equal(await badGateway.text(), '');
  assert.equal(warnings.length, warningsBefore502 + 1);

  const { ms: errorMs, ...errorFields } = warnings.at(-1).fields;

  assert.ok(Number.isFinite(errorMs) && errorMs >= 0);
  assert.deepEqual(errorFields, {
    ...fieldValues,
    status: 502,
    requestId: 'upstream-fixture-502',
  });
  assert.equal(warnings.at(-1).message, 'Qwen: сервис моделей вернул ошибку.');

  const ok = await post();

  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), responses[4].body);
  assert.equal(warnings.length, warningsBefore502 + 1);
  assert.equal(debug.length, 1);
  assert.equal(seen.length, 5, 'шлюз пересылает каждый запрос один раз');

  const { ms: successMs, ...successFields } = debug[0].fields;

  assert.ok(Number.isFinite(successMs) && successMs >= 0);
  assert.deepEqual(successFields, { ...fieldValues, status: 200 });
  assert.equal(debug[0].message, 'Qwen: ответ сервиса моделей.');

  const logs = JSON.stringify({ warnings, debug });

  for (const secret of [
    key, gateway.token, historyFrame, responses[4].body, 'текстовая реплика после кадров',
    'Invalid API key provided', 'authorization', 'fixture-private-cookie',
  ]) {
    assert.equal(logs.includes(secret), false);
  }
});
