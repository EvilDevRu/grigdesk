import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ChatArtifactRuns } from '../../server/src/lib/chat/artifactRuns.ts';
import authPlugin from '../../server/src/plugins/auth.ts';
import { CHAT_IMAGE_FIXTURES } from '../fixtures/chatImages.mjs';
import { chatAppFixture, saveChat } from './helpers/chat-turns.js';

const linux = { skip: process.platform !== 'linux' };
const runId = () => `run-${randomUUID()}`;
const authHeaders = {
  cookie: 'grigdesk_sid=test',
  origin: 'http://127.0.0.1:18140',
};

/**
 * Изолированное приложение с настоящим auth-плагином, реестром запусков в
 * временном каталоге и двумя чатами: «first» владеет файлами, «second» — чужой.
 */
async function resultsFixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-results-'));
  const state = path.join(root, 'state');
  const artifacts = path.join(root, 'artifacts');
  const runs = new ChatArtifactRuns(path.join(state, 'chat-artifact-runs'), artifacts);

  t.after(() => fs.rm(root, { force: true, recursive: true }));

  const { app } = await chatAppFixture(t, {
    root,
    executor: {
      id: 'test-provider',
      workdir: { switch: 'resume', roots: 'multi' },
      async run() {
        assert.fail('Чтение результата не запускает исполнителя');
      },
    },
    configOverrides: { dataStateDir: state, artifactsDir: artifacts },
    beforeChat: async (server) => {
      await server.register(authPlugin, {
        authStore: {
          isConfigured: () => true,
          isValidSession: (id) => id === 'test',
        },
      });
    },
  });

  await saveChat(app, 'first', { workdir: { kind: 'grigdesk' } });
  await saveChat(app, 'second', { workdir: { kind: 'grigdesk' } });

  return {
    app,
    root,
    runs,
  };
}

function meta(app, id, paths, headers = authHeaders) {
  return app.inject({
    method: 'POST',
    url: `/api/chat/${id}/results/meta`,
    headers,
    payload: { paths },
  });
}

function file(app, id, value, headers = authHeaders) {
  return app.inject({
    method: 'POST',
    url: `/api/chat/${id}/results/file`,
    headers,
    payload: { path: value },
  });
}

test('Метаданные и файл подготовленного результата доступны только своему чату', linux, async (t) => {
  const { app, root, runs } = await resultsFixture(t);
  const own = await runs.begin('first', runId(), null);
  const other = await runs.begin('second', runId(), null);
  const pdf = path.join(own.directory, 'отчёт (1).pdf');
  const xlsx = path.join(own.directory, 'данные.xlsx');
  const zip = path.join(own.directory, 'архив.zip');
  const png = path.join(own.directory, 'снимок.png');
  const md = path.join(own.directory, 'prompt.md');
  const fake = path.join(own.directory, 'fake.pdf');
  const foreign = path.join(other.directory, 'чужой.pdf');
  const outside = path.join(root, 'снаружи.pdf');

  for (const [filePath, content] of [
    [pdf, Buffer.from('%PDF-1.7\nbody')],
    [xlsx, Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])],
    [zip, Buffer.from([0x50, 0x4b, 0x05, 0x06, 0, 0])],
    [png, CHAT_IMAGE_FIXTURES.png],
    [md, '# Заголовок\n'],
    [fake, '<html>not a pdf</html>'],
    [foreign, Buffer.from('%PDF-1.7\nbody')],
    [outside, Buffer.from('%PDF-1.7\nbody')],
  ]) {
    await fs.writeFile(filePath, content);
  }

  await fs.symlink(outside, path.join(own.directory, 'link.pdf'));
  await own.finish();
  await other.finish();

  assert.equal((await meta(app, 'first', [pdf], {})).statusCode, 401);

  const reply = await meta(app, 'first', [
    pdf, xlsx, zip, png, md, fake, foreign, outside,
    path.join(own.directory, 'link.pdf'), path.join(own.directory, 'нет.pdf'),
  ]);

  assert.equal(reply.statusCode, 200, reply.body);
  assert.equal(reply.headers['cache-control'], 'private, no-store');
  assert.equal(reply.headers['x-content-type-options'], 'nosniff');

  const files = reply.json().files;

  assert.equal(files.length, 10);
  assert.deepEqual(
    files.slice(0, 4).map(item => [item.available, item.kind, item.size]),
    [
      [true, 'pdf', Buffer.byteLength('%PDF-1.7\nbody')],
      [true, 'xlsx', 7],
      [true, 'zip', 6],
      [true, 'image', CHAT_IMAGE_FIXTURES.png.length],
    ],
  );

  for (const item of files.slice(4)) {
    assert.equal(item.available, false, item.path);
    assert.ok(item.error, item.path);
  }

  const streamed = await file(app, 'first', pdf);

  assert.equal(streamed.statusCode, 200, streamed.body);
  assert.equal(streamed.headers['content-type'], 'application/pdf');
  assert.equal(streamed.headers['content-disposition'], 'attachment');
  assert.equal(Number(streamed.headers['content-length']),
    Buffer.byteLength('%PDF-1.7\nbody'));
  assert.equal(streamed.headers['x-content-type-options'], 'nosniff');
  assert.equal(streamed.headers['cross-origin-resource-policy'], 'same-origin');
  assert.match(streamed.headers['cache-control'], /no-store/u);
  assert.ok(streamed.rawPayload.equals(Buffer.from('%PDF-1.7\nbody')));

  for (const value of [fake, foreign, outside, md,
    path.join(own.directory, 'link.pdf'), path.join(own.directory, 'нет.pdf')]) {
    assert.equal((await file(app, 'first', value)).statusCode, 404, value);
  }

  assert.equal((await meta(app, 'second', [pdf])).json().files[0].available, false);
  assert.equal((await file(app, 'second', pdf)).statusCode, 404);
  assert.equal((await file(app, 'first', pdf, {})).statusCode, 401);
});

test('Аудио результата ограничено 256 МиБ, а не текстовыми 128 МиБ', linux, async (t) => {
  const { app, runs } = await resultsFixture(t);
  const own = await runs.begin('first', runId(), null);
  const mib = 1024 * 1024;
  const clip = path.join(own.directory, 'запись.wav');
  const large = path.join(own.directory, 'большая.wav');

  // Разреженные файлы не занимают диск: сервер читает только заголовок и размер.
  for (const [filePath, size] of [[clip, 129 * mib], [large, 257 * mib]]) {
    await fs.writeFile(filePath, 'RIFF\x00\x00\x00\x00WAVE');
    await fs.truncate(filePath, size);
  }

  await own.finish();

  const files = (await meta(app, 'first', [clip, large])).json().files;

  assert.equal(files.length, 2);
  assert.deepEqual([files[0].available, files[0].kind, files[0].size], [true, 'audio', 129 * mib]);
  assert.deepEqual([files[1].available, files[1].error], [false, 'too_large']);
  assert.equal((await file(app, 'first', large)).statusCode, 413);
});
