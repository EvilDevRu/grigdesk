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
