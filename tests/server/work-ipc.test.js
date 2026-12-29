import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import path from 'node:path';
import test from 'node:test';

import { createWorkIpc } from '../../server/src/lib/executors/workIpc.ts';

const descriptors = [{ name: 'echo', inputSchema: { type: 'object' } }];

test('закрытие work IPC освобождает канал с недописанным запросом', { timeout: 5000 }, async () => {
  const ipc = await createWorkIpc({ workTools: { descriptors, invoke: async () => assert.fail() } });
  const socket = createConnection(ipc.socketPath);

  await once(socket, 'connect');

  const closed = new Promise((resolve) => socket.once('close', resolve));

  socket.on('error', (error) => assert.match(error.code, /^(ECONNRESET|EPIPE)$/u));
  socket.write('{');
  await ipc.close();
  await closed;
  assert.equal(socket.destroyed, true);
});

test('work IPC отвечает по границе строки без half-close и не повторяет запрос при EOF',
  { timeout: 5000 }, async (t) => {
    let calls = 0;
    const ipc = await createWorkIpc({
      workTools: {
        descriptors,
        async invoke() {
          calls += 1;

          return 'ответ';
        },
      },
    });
    const socket = createConnection(ipc.socketPath);

    t.after(async () => {
      socket.destroy();
      await ipc.close();
    });

    if (process.platform === 'win32') {
      assert.ok(ipc.socketPath.startsWith('\\\\.\\pipe\\'));
    } else {
      assert.ok(path.isAbsolute(ipc.socketPath));
      assert.ok(Buffer.byteLength(ipc.socketPath) < 104);
    }

    const response = once(socket, 'data');
    const closed = once(socket, 'close');

    socket.write(JSON.stringify({ nonce: ipc.nonce, name: 'echo' }));
    socket.write('\n');
    assert.deepEqual(JSON.parse(String((await response)[0])), { result: 'ответ' });
    await closed;
    assert.equal(calls, 1);
  });

/**
 * Unix-клиент сохраняет прежний half-close, Windows ожидает ответ после LF.
 * Ответ разбирается после закрытия, как в helper-е work-mcp.
 */
function request(ipc, input) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(ipc.socketPath);
    let output = '';

    socket.setEncoding('utf8');
    socket.once('connect', () => {
      const request = JSON.stringify({ nonce: ipc.nonce, ...input });

      if (process.platform === 'win32') {
        socket.write(request + '\n');
      } else {
        socket.end(request);
      }
    });
    socket.on('data', (chunk) => {
      output += chunk;
    });
    socket.once('error', reject);
    socket.once('close', () => {
      try {
        resolve(JSON.parse(output));
      } catch (error) {
        reject(error);
      }
    });
  });
}

test('work IPC сохраняет ответы, ошибки инструмента и проверку nonce', { timeout: 5000 }, async (t) => {
  const calls = [];
  const ipc = await createWorkIpc({
    workTools: {
      descriptors,
      async invoke(name, input) {
        calls.push({ name, input });

        if (input.fail) {
          throw new Error('инструмент недоступен');
        }

        return input;
      },
    },
  });

  t.after(() => ipc.close());

  assert.deepEqual(await request(ipc, { type: 'descriptors' }), { result: descriptors });
  assert.deepEqual(await request(ipc, { name: 'echo', input: { text: 'ответ' } }), {
    result: { text: 'ответ' },
  });
  assert.deepEqual(await request(ipc, { name: 'echo', input: { fail: true } }), {
    error: 'инструмент недоступен',
  });
  assert.deepEqual(await request(ipc, { nonce: 'wrong', name: 'echo' }), {
    error: 'work IPC nonce не совпал',
  });
  assert.equal(calls.length, 2);
});

for (const fail of [false, true]) {
  const outcome = fail ? 'ошибкой' : 'результатом';

  test(`work IPC переживает отключение клиента перед ${outcome}`, { timeout: 5000 }, async (t) => {
    const entered = Promise.withResolvers();
    const result = Promise.withResolvers();
    const completed = Promise.withResolvers();
    let calls = 0;
    const ipc = await createWorkIpc({
      workTools: {
        descriptors,
        async invoke(name, input) {
          calls += 1;
          entered.resolve({ name, input });

          try {
            return await result.promise;
          } finally {
            completed.resolve();
          }
        },
      },
    });
    const socket = createConnection(ipc.socketPath);

    t.after(async () => {
      result.resolve({});
      socket.destroy();
      await ipc.close();
    });

    await once(socket, 'connect');
    socket.write(JSON.stringify({
      nonce: ipc.nonce,
      name: 'echo',
      input: { text: 'запрос' },
    }) + '\n');

    assert.deepEqual(await entered.promise, { name: 'echo', input: { text: 'запрос' } });

    const closed = once(socket, 'close');

    socket.destroy();
    await closed;

    if (fail) {
      result.reject(new Error('поздняя ошибка инструмента'));
    } else {
      result.resolve({ text: 'поздний ответ' });
    }

    await completed.promise;

    assert.deepEqual(await request(ipc, { type: 'descriptors' }), { result: descriptors });
    assert.equal(calls, 1, 'обрыв не должен повторять уже начатую операцию');
  });
}

test('work IPC переживает обрыв во время передачи большого ответа', { timeout: 5000 }, async (t) => {
  const ipc = await createWorkIpc({
    workTools: {
      descriptors,
      invoke: async () => 'x'.repeat(4 * 1024 * 1024),
    },
  });
  const socket = createConnection(ipc.socketPath);

  t.after(async () => {
    socket.destroy();
    await ipc.close();
  });

  socket.once('data', () => socket.destroy());

  await once(socket, 'connect');
  socket.write(JSON.stringify({ nonce: ipc.nonce, name: 'echo' }) + '\n');
  await once(socket, 'close');

  assert.deepEqual(await request(ipc, { type: 'descriptors' }), { result: descriptors });
});
