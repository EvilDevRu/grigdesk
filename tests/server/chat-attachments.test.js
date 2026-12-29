import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { CHAT_IMAGE_FIXTURES } from '../fixtures/chatImages.mjs';
import { chatAppFixture, controlledExecutor, saveChat, turnBody } from './helpers/chat-turns.js';

const requireFromServer = createRequire(new URL('../../server/package.json', import.meta.url));
const multipart = requireFromServer('@fastify/multipart');

/**
 * Отправляет файл по тому же multipart-маршруту, что и окно чата.
 * PNG остаётся бинарным, чтобы можно было сравнить байты после загрузки.
 */
function upload(app, bytes) {
  return app.inject({
    method: 'POST',
    url: '/api/chat/upload',
    headers: { 'content-type': 'multipart/form-data; boundary=fixture' },
    payload: Buffer.concat([
      Buffer.from('--fixture\r\nContent-Disposition: form-data; name="file"; filename="shot.png"\r\n'
        + 'Content-Type: image/png\r\n\r\n'),
      bytes,
      Buffer.from('\r\n--fixture--\r\n'),
    ]),
  });
}

test('новый UTC-месяц меняет папку загрузки, а ссылки и файлы прежних месяцев открываются', async (t) => {
  const { executor, waitForRuns } = controlledExecutor();
  const { app, config, root: workspace } = await chatAppFixture(t, {
    executor,
    beforeChat: (server) => server.register(multipart),
  });
  const root = path.join(config.chatsDir, 'attachments');
  const bytes = CHAT_IMAGE_FIXTURES.png;
  const legacy = { file: '1700000000000-shot.png', url: '/api/chat/attachment/1700000000000-shot.png' };
  const legacyPath = path.join(root, legacy.file);

  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(legacyPath, bytes);

  let now = Date.UTC(2026, 10, 30, 23, 59, 59);
  const clock = t.mock.method(Date, 'now', () => now);
  const november = await upload(app, bytes);

  now = Date.UTC(2026, 11, 1);

  const simultaneous = await Promise.all([upload(app, bytes), upload(app, bytes)]);

  clock.mock.restore();

  for (const response of [november, ...simultaneous]) {
    assert.equal(response.statusCode, 200, response.body);
  }

  const oldMonth = november.json();
  const [newMonth, otherUpload] = simultaneous.map((response) => response.json());

  assert.equal(path.dirname(oldMonth.path), path.join(root, '2026-11'));
  assert.equal(path.dirname(newMonth.path), path.join(root, '2026-12'));
  assert.equal(path.dirname(otherUpload.path), path.join(root, '2026-12'));
  assert.notEqual(newMonth.file, otherUpload.file);
  assert.deepEqual((await fs.readdir(root)).sort(), [legacy.file, '2026-11', '2026-12']);

  for (const { url } of [legacy, oldMonth, newMonth, otherUpload]) {
    const response = await app.inject({ url });

    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.headers['content-type'], 'image/png');
    assert.deepEqual(response.rawPayload, bytes);
  }

  await saveChat(app, 'chat-fixture');

  const preview = await app.inject({
    url: '/api/chat/chat-fixture/image',
    query: { path: newMonth.path },
  });

  assert.equal(preview.statusCode, 200, preview.body);
  assert.deepEqual(preview.rawPayload, bytes);

  const turn = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody('chat-fixture', 'turn-fixture-0001', 'Сравни снимки', {
      attachments: [{ file: legacy.file }, { file: oldMonth.file }, { file: newMonth.file }],
    }),
  });

  assert.equal(turn.statusCode, 202, turn.body);

  const [run] = await waitForRuns(1);

  run.release();
  assert.deepEqual(run.options.attachmentPaths, [legacyPath, oldMonth.path, newMonth.path]);

  await fs.rename(path.join(root, '2026-12'), path.join(workspace, 'outside'));
  await fs.symlink(path.join(workspace, 'outside'), path.join(root, '2026-12'), 'dir');

  const redirected = await app.inject({ url: newMonth.url });

  assert.equal(redirected.statusCode, 400);
});

test('прерванная лимитом загрузка не оставляет файл в папке месяца', async (t) => {
  const { app, config } = await chatAppFixture(t, {
    beforeChat: (server) => server.register(multipart, { limits: { fileSize: 8 } }),
  });
  const month = new Date(Date.now()).toISOString().slice(0, 7);
  const response = await upload(app, CHAT_IMAGE_FIXTURES.png);

  assert.equal(response.statusCode, 413, response.body);
  assert.deepEqual(await fs.readdir(path.join(config.chatsDir, 'attachments', month)), []);
});

test('содержимое закрытого вложения уходит потоком и доступно после удаления ссылки', async (t) => {
  const { app, config } = await chatAppFixture(t, {
    beforeChat: (server) => server.register(multipart),
  });
  const bytes = CHAT_IMAGE_FIXTURES.png;
  const response = await upload(app, bytes);
  const { path: file, url, ...link } = response.json();

  assert.equal(response.statusCode, 200);
  await saveChat(app, 'attachments-chat', { messages: [{ role: 'user', attachments: [link] }] });
  await saveChat(app, 'share-chat', { extra: { draftAttachments: [link] } });

  const removed = await app.inject({ method: 'DELETE', url: '/api/chat/store/chat/attachments-chat' });

  assert.equal(removed.statusCode, 200, removed.body);

  const readFile = fs.readFile;
  const reads = [];

  t.mock.method(fs, 'readFile', (target, ...args) => {
    if (String(target).startsWith(path.join(config.chatsDir, 'attachments'))) {
      reads.push(target);
    }

    return readFile(target, ...args);
  });

  const downloaded = await app.inject({ url });

  assert.equal(downloaded.statusCode, 200);
  assert.deepEqual(downloaded.rawPayload, bytes);
  assert.equal(Number(downloaded.headers['content-length']), bytes.length);
  assert.deepEqual(reads, []);

  if (process.platform !== 'win32') {
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    assert.equal((await fs.stat(path.dirname(file))).mode & 0o777, 0o700);
  }
});
