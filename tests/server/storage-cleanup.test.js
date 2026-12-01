import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import fastify from '../../server/node_modules/fastify/fastify.js';

import { ChatArtifactRuns, CHAT_ARTIFACT_RETENTION_MS } from '../../server/src/lib/chat/artifactRuns.ts';
import { readChatImage } from '../../server/src/lib/chat/chatImages.ts';
import { StorageCleanupService } from '../../server/src/lib/storageCleanup.ts';
import { registerStorageRoutes, STORAGE_API } from '../../server/src/modules/system/storageRoutes.ts';
import { acquireDirectoryLock } from '../../shared/node/directoryLock.ts';
import { CHAT_IMAGE_FIXTURES } from '../fixtures/chatImages.mjs';

const linux = { skip: process.platform !== 'linux' };
const runId = () => `run-${randomUUID()}`;
const old = new Date(Date.now() - 20 * 86400000);

/**
 * Сервер и реестр получают только временные каталоги. Другие пути приложения
 * исключены теми же настройками, которые передаются на штатном старте.
 */
async function fixture(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-storage-'));
  const state = path.join(home, 'state');
  const artifacts = path.join(home, 'artifacts');
  const speech = path.join(artifacts, 'deepseek-binary', 'test-builds', 'speech');
  const runs = new ChatArtifactRuns(path.join(state, 'chat-artifact-runs'), artifacts);
  const options = {
    machine: 'fixture',
    dataHome: home,
    dataStateDir: state,
    artifacts,
    runs,
    areas: {
      artifacts: [artifacts],
      factory: [],
      runtimes: [],
      speech: [speech],
    },
    protectedPaths: [state, speech],
  };
  const service = new StorageCleanupService(options);

  await fs.mkdir(artifacts);
  t.after(async () => {
    await service.close();
    await fs.rm(home, { recursive: true, force: true });
  });

  return {
    artifacts,
    runs,
    service,
    options,
    speech,
  };
}

/**
 * Фиксирует единственный результат операции через тот же интерфейс, которым
 * пользуется окно. Истечение срока теста означает, что слот не освободился.
 */
async function finished(service, id) {
  for (let attempt = 0; attempt < 250; attempt++) {
    const result = await service.page(id, 0, 'owner');

    if (result.operation.status !== 'working') {
      return result;
    }

    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  assert.fail('Операция не завершилась');
}

test('уборка по реестру сохраняет прежний inode и путь изображений', linux, async (t) => {
  const { artifacts, runs, service, options } = await fixture(t);
  const saved = await runs.begin('chat', runId(), 'project');
  const plain = await runs.begin('chat', runId(), null);
  const replacing = await runs.begin('chat', runId(), null);
  const pinned = await runs.begin('chat', runId(), null);
  const active = await runs.begin('chat', runId(), null);
  const locked = await runs.begin('chat', runId(), null);
  const unknown = path.join(artifacts, 'chat-runs', runId());

  await fs.mkdir(unknown);
  await fs.mkdir(path.join(saved.directory, 'nested'));
  await fs.writeFile(path.join(saved.directory, 'nested', 'view.PNG'), CHAT_IMAGE_FIXTURES.png);
  await fs.writeFile(path.join(saved.directory, 'nested', 'extensionless'), CHAT_IMAGE_FIXTURES.png);
  await fs.symlink('nested/extensionless', path.join(saved.directory, 'alias.png'));
  await fs.writeFile(path.join(saved.directory, 'nested', 'cache.bin'), Buffer.alloc(8192, 1));
  await fs.writeFile(path.join(plain.directory, 'intermediate.bin'), 'temp');
  await fs.writeFile(path.join(pinned.directory, '.keep'), '');
  await fs.writeFile(path.join(replacing.directory, 'scratch.txt'), 'initial');

  for (const item of [saved, plain, replacing, pinned, locked]) {
    await item.finish(old.getTime());
  }

  const lock = await acquireDirectoryLock(`${locked.directory}.lock`, { waitMs: 0 });

  t.after(() => lock.release());

  const inode = (await fs.lstat(saved.directory)).ino;
  const approval = await service.previewJob({ runDays: null }, 'owner');
  const preview = await finished(service, approval);

  assert.equal(preview.operation.candidates, 3);
  assert.equal(preview.operation.images, 2);
  assert.deepEqual(new Set(preview.rows.filter((row) => row.reason).map((row) => row.reason)),
    new Set(['pinned', 'active', 'locked', 'unregistered']));
  await assert.rejects(fs.access(path.join(saved.directory, '.keep')), { code: 'ENOENT' });
  await assert.rejects(service.confirm(approval, 'other'), { code: 'stale-preview' });

  await fs.writeFile(path.join(replacing.directory, 'new.txt'), 'newer');

  const [job, sameJob] = await Promise.all([
    service.confirm(approval, 'owner'), service.confirm(approval, 'owner'),
  ]);

  assert.equal(job, sameJob);

  const result = await finished(service, job);

  assert.equal(await service.confirm(approval, 'owner'), job);
  assert.equal(result.operation.candidates, 2);
  assert.equal(result.operation.skipped, 1);
  assert.equal(result.operation.images, 2);
  assert.ok(result.operation.freeAfter?.measuredAt);
  assert.equal(result.rows.find((row) => row.status === 'skipped')?.reason, 'changed');
  assert.equal((await fs.lstat(saved.directory)).ino, inode);

  const savedImage = await fs.readFile(path.join(saved.directory, 'nested', 'view.PNG'));

  assert.deepEqual(savedImage, CHAT_IMAGE_FIXTURES.png);

  const image = await readChatImage({
    cwd: null,
    fixedImageRoots: [saved.directory],
    requested: path.join(saved.directory, 'alias.png'),
  });

  assert.deepEqual(image, { type: 'image/png', bytes: CHAT_IMAGE_FIXTURES.png });
  await fs.access(path.join(saved.directory, '.keep'));
  await assert.rejects(fs.access(path.join(saved.directory, 'nested', 'cache.bin')), { code: 'ENOENT' });
  await assert.rejects(fs.access(plain.directory), { code: 'ENOENT' });
  await fs.access(active.directory);
  await fs.access(replacing.directory);
  await fs.access(unknown);
  assert.equal(await runs.sweep(Date.now() + CHAT_ARTIFACT_RETENTION_MS), 0);
  await fs.access(path.join(saved.directory, 'nested', 'view.PNG'));

  const restarted = new StorageCleanupService(options);

  assert.equal((await restarted.summary('owner')).latestCleanup?.id, job);
  assert.equal((await restarted.page(job, 0, 'owner')).rows.length, 3);
  assert.equal(await restarted.confirm(approval, 'owner'), job);
  await restarted.close();
});

test('уборка закрепляет запуск с одними изображениями и сохраняет его при ротации', linux, async (t) => {
  const { runs, service } = await fixture(t);
  const run = await runs.begin('chat', runId(), null);
  const image = path.join(run.directory, 'screen.png');
  const marker = path.join(run.directory, '.keep');

  await fs.writeFile(image, CHAT_IMAGE_FIXTURES.png);
  await run.finish(Date.now() - 60_000);

  const approval = await service.previewJob({ runDays: null }, 'owner');
  const preview = await finished(service, approval);

  assert.equal(preview.operation.candidates, 1);
  assert.equal(preview.operation.bytes, 0);
  assert.equal(preview.rows[0].pinOnly, true);
  await assert.rejects(fs.access(marker), { code: 'ENOENT' });

  const result = await finished(service, await service.confirm(approval, 'owner'));

  assert.equal(result.rows[0].status, 'pinned');
  await fs.access(marker);
  assert.equal(await runs.sweep(Date.now() + CHAT_ARTIFACT_RETENTION_MS), 0);

  const saved = await fs.readFile(image);

  assert.deepEqual(saved, CHAT_IMAGE_FIXTURES.png);
});

test('закрепление перед переносом в карантин сохраняет весь запуск', linux, async (t) => {
  const { runs, service } = await fixture(t);
  const id = runId();
  const run = await runs.begin('chat', id, null);
  const file = path.join(run.directory, 'notes.txt');
  const marker = path.join(run.directory, '.keep');

  await fs.writeFile(file, 'заметки');
  await run.finish(Date.now() - 60_000);

  const approval = await service.previewJob({ runDays: null }, 'owner');

  assert.equal((await finished(service, approval)).operation.candidates, 1);

  const rename = fs.rename;
  let pinnedBeforeMove = false;

  t.mock.method(fs, 'rename', async (source, target) => {
    if (path.basename(source) === id && path.basename(target).startsWith(`${id}.cleanup-`)) {
      await fs.writeFile(marker, '', { flag: 'wx' });
      pinnedBeforeMove = true;
    }

    return rename(source, target);
  });

  const result = await finished(service, await service.confirm(approval, 'owner'));

  assert.equal(pinnedBeforeMove, true);
  assert.equal(result.rows[0].reason, 'pinned');
  assert.equal(result.rows[0].status, 'skipped');
  assert.equal(await fs.readFile(file, 'utf8'), 'заметки');
  await fs.access(marker);
});

test('после сбоя записи журнала путь с неизвестным исходом остаётся в отчёте', linux, async (t) => {
  const { runs, service, options } = await fixture(t);
  const run = await runs.begin('chat', runId(), null);
  const directory = path.relative(options.artifacts, run.directory);

  await fs.writeFile(path.join(run.directory, 'scratch.txt'), 'временный файл');
  await run.finish(Date.now() - 60_000);

  const approval = await service.previewJob({ runDays: null }, 'owner');

  assert.equal((await finished(service, approval)).operation.candidates, 1);

  const append = service.append;
  const journal = path.join(options.dataStateDir, 'storage-cleanup', 'latest.jsonl');

  t.mock.method(service, 'append', async (event) => {
    if (event.row?.status === 'deleted') {
      await assert.rejects(fs.access(run.directory), { code: 'ENOENT' });
      await fs.appendFile(journal, '{"row":');

      throw Object.assign(new Error('Сбой записи результата папки'), { code: 'EIO' });
    }

    return append.call(service, event);
  });

  const id = await service.confirm(approval, 'owner');
  const result = await finished(service, id);
  const restarted = new StorageCleanupService(options);
  const restored = await finished(restarted, id);

  assert.deepEqual(result.rows, restored.rows);
  assert.equal(restored.operation.errors, 1);
  assert.deepEqual(restored.rows, [{
    path: directory,
    bytes: null,
    status: 'error',
    reason: 'unknown-outcome',
  }]);
  await restarted.close();
});

/**
 * Создаёт старую пересоздаваемую папку с одним файлом. Оба mtime задаются
 * явно, поэтому проверка свежести всего дерева не зависит от времени теста.
 */
async function oldTree(root, relative, file = 'payload') {
  const directory = path.join(root, relative);

  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, file), 'payload');
  await fs.utimes(path.join(directory, file), old, old);
  await fs.utimes(directory, old, old);

  return directory;
}

test('уборка кэшей привязана к показанному списку и сохраняет защищённые ветки', linux, async (t) => {
  const { artifacts, service, speech } = await fixture(t);
  const deletable = await oldTree(artifacts, 'deepseek-binary/test-builds/old');
  const screenshot = await oldTree(artifacts, 'deepseek-binary/test-builds/screens', 'shot.png');
  const patch = await oldTree(artifacts, 'worktree-backups/saved', 'work.patch');

  await oldTree(speech, 'recordings', 'voice.wav');

  for (const name of ['a', 'b', 'c', 'd']) {
    await oldTree(artifacts, `deepseek-binary/node-cache/generations/${name}`);
  }

  const inventory = await service.inventoryJob('owner');

  await finished(service, inventory);
  assert.ok((await service.summary('owner')).inventory?.areas.find((area) => area.kind === 'speech')?.bytes);

  const id = await service.previewJob({ cacheDays: 7 }, 'owner');
  const preview = await finished(service, id);

  assert.equal(preview.operation.candidates, 2);
  assert.equal(preview.rows.filter((row) => row.reason === 'keep-latest').length, 3);
  assert.equal(preview.rows.find((row) => row.path.endsWith('/screens'))?.reason, 'protected-media');

  const extra = await oldTree(artifacts, 'deepseek-binary/test-builds/appeared-after-preview');
  const result = await finished(service, await service.confirm(id, 'owner'));

  assert.equal(result.operation.candidates, 2);
  await assert.rejects(fs.access(deletable), { code: 'ENOENT' });
  await fs.access(extra);
  await fs.access(screenshot);
  await fs.access(patch);
  await fs.access(speech);
});

test('HTTP проверяет сессию и принимает все завершённые как отдельный фильтр', linux, async (t) => {
  const { service, runs } = await fixture(t);
  const app = fastify();

  app.addHook('onRequest', async (request) => {
    request.authKind = request.headers.cookie ? 'session' : 'cli';
  });
  registerStorageRoutes(app, service);
  t.after(() => app.close());

  const run = await runs.begin('chat', runId(), null);

  await fs.writeFile(path.join(run.directory, 'intermediate.bin'), 'test');
  await run.finish(Date.now() - 10);

  const url = `${STORAGE_API}/previews`;
  const denied = await app.inject({
    url,
    method: 'POST',
    payload: { runDays: null },
  });

  assert.equal(denied.statusCode, 403);

  const headers = { cookie: 'grigdesk_sid=owner' };
  const crossSite = await app.inject({
    url,
    method: 'POST',
    payload: { runDays: null },
    headers: { ...headers, 'sec-fetch-site': 'cross-site' },
  });

  assert.equal(crossSite.statusCode, 403);

  const preview = await app.inject({
    url,
    method: 'POST',
    payload: { runDays: null },
    headers,
  });

  assert.equal(preview.statusCode, 202, preview.body);

  const id = preview.json().operationId;
  const status = `${STORAGE_API}/operations/${id}`;

  for (let attempt = 0; attempt < 100; attempt++) {
    const response = await app.inject({ url: status, headers });
    const { operation } = response.json();

    if (operation.status !== 'working') {
      assert.equal(operation.candidates, 1);

      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  assert.fail('Предпросмотр не завершился');
});
