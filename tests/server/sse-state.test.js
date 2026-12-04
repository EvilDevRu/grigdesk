// Push-обновления читаются из единственного runtime-каталога движка.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import ssePlugin from '../../server/src/plugins/sse.ts';

const requireFromServer = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = requireFromServer('fastify');

/**
 * Читает поток не дольше окна и возвращает накопленный текст; необязательный предикат
 * останавливает чтение раньше. Тест сам решает, какие события искать в тексте.
 */
async function readStream(body, windowMs, stopWhen = () => false) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const deadline = Date.now() + windowMs;
  let buf = '';

  try {
    while (Date.now() < deadline) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise((resolve) => {
          setTimeout(() => resolve({ timeout: true }), deadline - Date.now());
        }),
      ]);

      if (chunk.timeout || chunk.done) {
        break;
      }

      buf += decoder.decode(chunk.value, { stream: true });

      if (stopWhen(buf)) {
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }

  return buf;
}

/**
 * Ждёт нужное событие в потоке, не дольше срока: отсутствие в окне читается как отказ.
 */
async function waitForEvent(body, name, timeoutMs) {
  const text = await readStream(body, timeoutMs, (buf) => buf.includes(`event: ${name}`));

  return text.includes(`event: ${name}`);
}

/**
 * Поднимает плагин на случайном порту с чистым каталогом состояния и возвращает адрес.
 * Период сердцебиения задаёт тест: штатные 25 секунд в проверке не ждут.
 */
async function startServer(t, heartbeatMs) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-sse.'));
  const stateDir = path.join(root, 'state');

  await mkdir(stateDir, { recursive: true });

  const app = Fastify({ logger: false });

  await app.register(ssePlugin, { stateDir, ...(heartbeatMs ? { heartbeatMs } : {}) });

  const url = await app.listen({ port: 0, host: '127.0.0.1' });

  t.after(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  return {
    app,
    stateDir,
    url,
  };
}

test('SSE watches the single factory state directory', async (t) => {
  const { stateDir, url } = await startServer(t);

  const res = await fetch(`${url}/api/events`);

  assert.equal(res.status, 200);
  assert.equal(await waitForEvent(res.body, 'hello', 2000), true, 'поток открыт');

  const second = await fetch(`${url}/api/events`);

  await writeFile(path.join(stateDir, 't41.pipeline'), 'BUILD=running\n');
  assert.equal(
    await waitForEvent(second.body, 'state-change', 5000),
    true,
    'запись в state рассылает state-change',
  );
});

test('SSE шлёт heartbeat каждому клиенту именованным событием, минуя внутренних слушателей', async (t) => {
  const { app, url } = await startServer(t, 40);
  const internal = [];

  app.sse.subscribe((name) => internal.push(name));

  // EventSource не показывает комментарии `: ping`: живость потока окно доказывает только
  // именованным событием, поэтому heartbeat обязан доходить до подписчика вкладки.
  const res = await fetch(`${url}/api/events`);
  const text = await readStream(res.body, 300);

  assert.ok(text.split('event: heartbeat').length - 1 >= 2, 'heartbeat периодичен');
  assert.equal(
    internal.includes('heartbeat'),
    false,
    'служебный сигнал не достаётся телеграм-пульту и другим слушателям процесса',
  );
});
