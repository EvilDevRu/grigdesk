import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import test from 'node:test';
import { setImmediate, setTimeout as pause } from 'node:timers/promises';

import { streamDiagnostics } from '../../server/src/lib/chat/streamDiagnostics.ts';
import { openDeepSeekStream } from '../../server/src/lib/deepseek/serverEvents.ts';

const requireServer = createRequire(new URL('../../server/package.json', import.meta.url));
const { WebSocketServer } = requireServer('ws');

/**
 * Настоящий ws по loopback. Тест управляет первым кадром, Ping и закрытием сервера,
 * чтобы проверить также сбой между открытием сокета и готовностью подписки.
 */
async function subscription(t, endpoint, stream) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const errors = [];
  const items = [];
  const failure = Promise.withResolvers();

  t.after(() => {
    for (const socket of server.clients) {
      socket.terminate();
    }

    return new Promise((resolve) => server.close(resolve));
  });
  await once(server, 'listening');

  const connected = once(server, 'connection');
  const client = openDeepSeekStream({
    client: { baseUrl: `http://127.0.0.1:${server.address().port}`, cookie: 'secret-cookie' },
    endpoint,
    stream,
    args: {},
    onItem: (item) => items.push(item),
    onClose: (error) => {
      errors.push(error);
      failure.resolve(error);
    },
  });
  const [socket] = await connected;
  const [raw] = await once(socket, 'message');
  const { streamId } = JSON.parse(String(raw));
  const send = (frame) => socket.send(JSON.stringify({ streamId, ...frame }));

  return {
    client,
    socket,
    send,
    items,
    errors,
    failed: failure.promise,
  };
}

test('DSH: Pong уходит автоматически, аварийное закрытие $events не содержит данных Ping', {
  timeout: 5000,
}, async (t) => {
  const f = await subscription(t, '$events');

  f.send({ type: 'item', value: { type: 'ready' } });
  await f.client.ready;
  await pause(30);

  const pong = once(f.socket, 'pong');

  f.socket.ping('private-ping');
  assert.equal(String((await pong)[0]), 'private-ping');

  const second = once(f.socket, 'pong');

  f.socket.ping('second');
  await second;
  f.socket.terminate();

  const fields = streamDiagnostics(await f.failed);

  assert.ok(Number.isInteger(fields.lastPingAgoMs) && fields.lastPingAgoMs >= 0);
  assert.ok(Number.isInteger(fields.maxPingGapMs) && fields.maxPingGapMs >= 20);
  assert.deepEqual(fields, {
    stream: 'events',
    streamFailure: 'ws_close',
    wsCloseCode: 1006,
    lastPingAgoMs: fields.lastPingAgoMs,
    maxPingGapMs: fields.maxPingGapMs,
  });
  assert.equal(f.errors.length, 1);
});

for (const [type, reason] of [
  ['error', 'stream_error'],
  ['end', 'stream_end'],
  ['{', 'invalid_frame'],
  ['null', 'invalid_frame'],
]) {
  test(`DSH: отказ дочерней подписки до ready (${type}) сохраняет первую причину`, {
    timeout: 5000,
  }, async (t) => {
    const f = await subscription(t, 'session/follow', 'subagent');
    const closed = once(f.socket, 'close');
    const rejected = assert.rejects(f.client.ready, (error) => error === f.errors[0]);

    if (reason === 'invalid_frame') {
      f.socket.send(type);
    } else {
      f.send({ type, error: { message: 'private-error' } });
    }

    f.send({ type: 'item', value: { type: 'late' } });
    f.socket.close(1001, 'private-reason');
    await rejected;
    await closed;
    await setImmediate();

    assert.deepEqual(f.items, []);
    assert.equal(f.errors.length, 1);
    assert.deepEqual(streamDiagnostics(new Error('outer', { cause: await f.failed })), {
      stream: 'subagent', streamFailure: reason,
    });
  });
}

test('DSH: штатный close до ready снимает ожидание без вызова обработчика отказа', {
  timeout: 5000,
}, async (t) => {
  const f = await subscription(t, 'session/follow');
  const rejected = assert.rejects(f.client.ready, (error) => streamDiagnostics(error) === undefined);

  f.client.close();
  await rejected;
  assert.deepEqual(f.errors, []);
});

test('DSH: отказ при открытии сокета сообщает ws_error один раз до последующего close', {
  timeout: 5000,
}, async (t) => {
  const server = createServer((_request, reply) => reply.writeHead(503).end('private-response'));
  const errors = [];

  t.after(() => new Promise((resolve) => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const stream = openDeepSeekStream({
    client: { baseUrl: `http://127.0.0.1:${server.address().port}`, cookie: 'secret-cookie' },
    endpoint: 'session/follow',
    args: {},
    onItem: () => assert.fail('item'),
    onClose: (error) => errors.push(error),
  });

  await assert.rejects(stream.ready, (error) => error === errors[0]);
  await setImmediate();
  assert.equal(errors.length, 1);
  assert.deepEqual(streamDiagnostics(errors[0]), { stream: 'session', streamFailure: 'ws_error' });
});

test('Диагностика не доверяет полям чужой ошибки и не вызывает её getter', () => {
  const error = Object.assign(new Error('other'), { stream: 'session', wsCloseCode: 1006 });

  Object.defineProperty(error, 'cause', { get: () => assert.fail('getter') });
  assert.equal(streamDiagnostics(error), undefined);
  assert.equal(streamDiagnostics({ stream: 'events' }), undefined);
});
