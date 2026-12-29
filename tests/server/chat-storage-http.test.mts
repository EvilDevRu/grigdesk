import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { promises as fs } from 'node:fs';
import { get } from 'node:http';
import test, { type TestContext } from 'node:test';
import type { IncomingMessage } from 'node:http';
import type { Readable } from 'node:stream';
import type { FastifyReply } from 'fastify';

import { sendHistory } from '../../server/src/lib/chat/clientHistory.ts';
import { storagePaths } from '../../server/src/lib/chat/storage/paths.ts';
import { jsonRequest, listFixture, sampleChat } from './helpers/chat-list.js';
import { waitFor } from './helpers/chat-turns.js';

const route = '/api/chat/store/chat/large';

/**
 * Размер больше TCP-буфера локального сокета. Пока тест не читает
 * тело, передача старой версии должна оставаться незаконченной.
 */
async function slow(t: TestContext) {
  const messages = Array.from({ length: 60 }, (_, i) => ({
    role: 'assistant',
    text: 'Часть ' + i,
    steps: [{ k: 'res', text: 'б'.repeat(90000) }],
  }));
  const chat = sampleChat('large', { messages });
  const { app, config } = await listFixture(t, [chat]);
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    get(url + route, { agent: false }, resolve).once('error', reject);
  });
  const dir = storagePaths(config.chatsDir).spool;

  t.after(() => {
    response.destroy();
  });

  assert.equal(response.statusCode, 200);
  assert.match(response.headers['content-type'] || '', /^application\/json/);
  assert.ok(Number(response.headers['content-length']) > 8 * 1024 ** 2);

  return {
    app,
    chat,
    dir,
    response,
  };
}

test('старый полный GET сохраняет версию при одновременной правке и удаляет временный снимок', async (t) => {
  const { app, chat, dir, response } = await slow(t);
  const old = await jsonRequest(app, 'GET', route + '?window=1');

  assert.equal(old.chat.messages.length, 1);
  assert.equal((await fs.readdir(dir)).length, 1);
  await jsonRequest(app, 'PATCH', route, { patch: { title: 'Второе окно' } });
  assert.equal(response.complete, false);

  const changed = await jsonRequest(app, 'GET', route + '?window=1');
  const chunks = [];

  for await (const chunk of response) {
    chunks.push(chunk);
  }

  const original = JSON.parse(Buffer.concat(chunks).toString());

  assert.equal(original.version, old.version);
  assert.equal(original.chat.title, chat.title);
  assert.deepEqual(original.chat.messages, chat.messages);
  assert.notEqual(changed.version, old.version);
  assert.equal(changed.chat.title, 'Второе окно');
  await waitFor(async () => !(await fs.readdir(dir)).length);
  assert.deepEqual(await fs.readdir(dir), []);
});

test('прерванная загрузка закрывает файл раньше остановки сервера', async (t) => {
  const { dir, response } = await slow(t);
  const closed = once(response, 'close');

  response.destroy();
  await closed;
  await waitFor(async () => !(await fs.readdir(dir)).length);
  assert.deepEqual(await fs.readdir(dir), []);
});

test('особо длинный text внутри страницы передаётся целиком со служебным полем window', async (t) => {
  const large = {
    role: 'note',
    operationId: 'old',
    text: '📁 Папка: ' + 'Длинная строка\n🪶"'.repeat(45000),
  };
  const chat = sampleChat('large', { messages: [{ role: 'user', text: 'До' }, large] });
  const { app } = await listFixture(t, [chat]);
  const first = await jsonRequest(app, 'GET', route + '?window=1');

  assert.equal(first.chat.messages.length, 1);
  assert.equal(first.chat.messages[0].text, large.text.slice('📁 '.length));
  assert.equal(first.window.offset, 1);

  const earlier = await jsonRequest(app, 'GET', route + '?window=1&before=' + first.window.before);

  assert.equal(earlier.chat.messages[0].text, 'До');
});

test('пульт получает сессию из метаданных спутника без тяжёлой реплики', async (t) => {
  const chat = sampleChat('large', {
    purpose: 'companion',
    logicalIdentity: 'companion:global',
    taskId: null,
    sessionId: 'session-one',
    messages: [{ role: 'user', text: 'д'.repeat(800000) }],
  });
  const { app } = await listFixture(t, [chat]);
  const ensured = await jsonRequest(app, 'POST', '/api/chat/store/ensure?metadata=1', {
    purpose: 'companion',
  });
  const fetched = await jsonRequest(app, 'GET', route + '?metadata=1');

  assert.equal(ensured.created, false);
  assert.equal(ensured.restored, false);
  assert.equal(typeof fetched.version, 'string');

  for (const result of [ensured, fetched]) {
    assert.equal('messages' in result.chat, false);
    assert.equal(result.chat.id, 'large');
    assert.equal(result.chat.sessionId, 'session-one');
    assert.ok(JSON.stringify(result).length < 10000);
  }
});

test('неудачное открытие выдачи до первого чтения остаётся ошибкой потока HTTP', async () => {
  let failure: Promise<Error> | undefined;
  const reply = {
    raw: new EventEmitter(),
    type: () => reply,
    header: () => reply,
    send(stream: Readable) {
      failure = new Promise((resolve) => {
        stream.on('error', resolve);
      });
    },
  };
  const page = {
    chat: { id: 'large' },
    version: 'v1',
    spool: { file: '', size: 900000 },
  };

  sendHistory(reply as unknown as FastifyReply, page);
  assert.match((await failure!).message, /ENOENT/u);
});
