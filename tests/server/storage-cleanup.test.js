import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { closeSync, linkSync, openSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import fastify from '../../server/node_modules/fastify/fastify.js';

import { ChatArtifactRuns, CHAT_ARTIFACT_RETENTION_MS } from '../../server/src/lib/chat/artifactRuns.ts';
import { readChatImage } from '../../server/src/lib/chat/chatImages.ts';
import { ProjectStorageReview } from '../../server/src/lib/projectStorage.ts';
import { StorageCleanupService } from '../../server/src/lib/storageCleanup.ts';
import { registerStorageRoutes, STORAGE_API } from '../../server/src/modules/system/storageRoutes.ts';
import { acquireDirectoryLock } from '../../shared/node/directoryLock.ts';
import { sha256 } from '../../shared/node/hash.ts';
import { eraseStorageFolder, scanStorageFolder } from '../../shared/node/storageFolders.ts';
import { storageMount } from '../../shared/node/storageTree.ts';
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
  const repo = path.join(home, '..', path.basename(home) + '-repo');
  const project = {
    id: 'alpha',
    title: 'Первый проект',
    revision: 1,
    repos: [{
      key: 'main',
      dir: repo,
      exists: true,
    }],
  };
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
    projects: async () => [project],
    project: async (id) => {
      if (id !== project.id) {
        throw new Error('Проект не найден');
      }

      return project;
    },
  };
  const service = new StorageCleanupService(options);

  await fs.mkdir(artifacts);
  await fs.mkdir(repo);
  t.after(async () => {
    await service.close();
    await fs.rm(repo, { recursive: true, force: true });
    await fs.rm(home, { recursive: true, force: true });
  });

  return {
    artifacts,
    runs,
    service,
    options,
    speech,
    repo,
    project,
  };
}

/**
 * Фиксирует единственный результат операции через тот же интерфейс, которым
 * пользуется окно. Истечение срока теста означает, что слот не освободился.
 */
async function finished(service, id, owner = 'owner', attempts = 250) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const result = await service.page(id, 0, owner);

    if (result.operation.status !== 'working') {
      return result;
    }

    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  assert.fail('Операция не завершилась');
}

const review = async (service) => finished(service,
  await service.previewJob({ runDays: null }, 'owner', 'alpha'));

const approve = (service, page, choice) => service.confirm(page.operation.id, 'owner', {
  projectId: 'alpha',
  choice,
});

test('другая сессия видит занятость до конца расчёта, без доступа к снимку', linux, async (t) => {
  const { service, options } = await fixture(t);
  const projects = options.projects;
  const gate = Promise.withResolvers();
  const input = {
    scope: 'runs',
    olderThanMs: 86400000,
  };

  options.projects = async () => {
    await gate.promise;

    return projects();
  };

  const id = await service.previewFolders(input, 'owner');

  try {
    assert.equal((await service.summary('owner')).active.id, id);
    await assert.rejects(service.page(id, 0, 'another'), { code: 'not-found' });
    await assert.rejects(service.releaseFolders(id, 'another'), { code: 'stale-preview' });

    const summary = await service.summary('another');

    assert.equal(summary.active, null);
    assert.equal(summary.previewBusy, true);
    assert.equal(JSON.stringify(summary).includes(id), false);
    await assert.rejects(service.previewFolders(input, 'another'), { code: 'busy' });
  } finally {
    gate.resolve();
  }

  await finished(service, id);
  assert.equal((await service.summary('another')).previewBusy, false);
  await assert.rejects(service.categoryPlan(id, 'another', 'temporary'), { code: 'stale-preview' });

  const next = await service.previewFolders(input, 'another');

  assert.equal((await finished(service, next, 'another')).operation.status, 'done');
});

test('проектная очистка проверяет байты и выбирает только независимые копии', linux, async (t) => {
  const { runs, service, repo, artifacts } = await fixture(t);
  const root = await runs.begin('chat', runId(), 'alpha');
  const elsewhere = await runs.begin('chat', runId(), 'alpha-other');
  const active = await runs.begin('chat', runId(), 'alpha');
  const pinned = await runs.begin('chat', runId(), 'alpha');
  const orphan = path.join(path.dirname(root.directory), runId());
  const frame = path.join(root.directory, 'frame.png');
  const scene = path.join(root.directory, 'scene.blend');
  const shortcut = path.join(root.directory, 'shortcut.txt');
  const linked = path.join(root.directory, 'linked.txt');
  const temp = path.join(artifacts, 'deepseek-binary/test-builds/cache');

  await fs.mkdir(temp, { recursive: true });
  await fs.mkdir(orphan);
  await fs.writeFile(frame, 'кадр');
  await fs.writeFile(scene, 'оригинал');
  await fs.writeFile(shortcut, 'файл без копии');
  await fs.writeFile(linked, 'два имени');
  await fs.mkdir(path.join(repo, 'nested'));
  await fs.writeFile(path.join(repo, 'nested', 'renamed.png'), 'кадр');
  await fs.writeFile(path.join(repo, 'scene.blend'), 'подменён');
  await fs.symlink(shortcut, path.join(repo, 'shortcut.txt'));
  await fs.link(linked, path.join(repo, 'linked.txt'));
  await fs.writeFile(path.join(pinned.directory, '.keep'), '');
  await root.finish();
  await elsewhere.finish();
  await pinned.finish();

  const preview = await review(service);
  const stats = preview.operation.project;
  const candidates = preview.rows.filter((row) => row.file);

  assert.equal(stats.id, 'alpha');
  assert.equal(stats.folders, 4);
  assert.ok(stats.types.models > 0);
  assert.ok(stats.types.images > 0);
  assert.equal(stats.copiedFiles, 1);
  assert.equal(preview.operation.candidates, 4);
  assert.equal(candidates.find((row) => row.file.copy).file.copy.name, 'nested/renamed.png');
  assert.deepEqual(preview.rows.flatMap((row) => row.reason || []).sort(),
    ['active', 'pinned', 'unregistered']);
  await assert.rejects(service.page(preview.operation.id, 0, 'foreign'), { code: 'not-found' });
  await assert.rejects(service.confirm(preview.operation.id, 'owner'), { code: 'stale-preview' });
  await assert.rejects(service.confirm(preview.operation.id, 'owner', {
    projectId: 'alpha-other', choice: { mode: 'full', acceptLoss: true },
  }), { code: 'stale-preview' });
  await assert.rejects(approve(service, preview, { mode: 'full' }), { code: 'confirm-loss' });

  const result = await finished(service, await approve(service, preview, { mode: 'safe' }));

  assert.equal(result.operation.bytes, stats.copiedBytes);
  assert.equal(result.operation.remaining.folders, 4);
  assert.equal(result.operation.remaining.types.images, 0);
  assert.equal(result.operation.candidates, 1);
  assert.equal(result.rows[0].retain, true);
  await assert.rejects(fs.access(frame), { code: 'ENOENT' });
  await runs.sweep(Date.now() + CHAT_ARTIFACT_RETENTION_MS + 100);
  await fs.access(scene);
  await fs.access(shortcut);
  await fs.access(linked);
  await fs.access(pinned.directory);
  await fs.access(active.directory);
  await fs.access(orphan);
  await fs.access(temp);
  await fs.access(path.join(repo, 'nested', 'renamed.png'));

  const remaining = await review(service);

  assert.equal(remaining.operation.candidates, 3);
  assert.equal(remaining.operation.project.copiedFiles, 0);
  await assert.rejects(approve(service, remaining, { mode: 'safe' }), { code: 'invalid-selection' });
});

test('выбор отдельных файлов и полная очистка по снимку не выходят за границы проекта', linux,
  async (t) => {
    const { runs, service, repo } = await fixture(t);
    const run = await runs.begin('one', runId(), 'alpha');
    const other = await runs.begin('two', runId(), 'other');
    const shared = await runs.begin('one', runId(), null);
    const one = path.join(run.directory, '1.mp4');
    const two = path.join(run.directory, '2.png');

    await fs.writeFile(one, 'уникальное видео');
    await fs.writeFile(two, 'уникальный кадр');
    await fs.symlink(repo, path.join(run.directory, 'link'));
    await run.finish();
    await other.finish();
    await shared.finish();

    const preview = await review(service);
    const id = preview.rows.find((row) => row.file.name === '1.mp4').file.id;

    for (const fileIds of [[], [id, 9999], [id, id]]) {
      await assert.rejects(approve(service, preview, {
        mode: 'selective',
        acceptLoss: true,
        fileIds,
      }), { code: 'invalid-selection' });
    }

    const selection = { mode: 'selective', fileIds: [id] };

    await assert.rejects(approve(service, preview, selection), { code: 'confirm-loss' });

    const selected = { ...selection, acceptLoss: true };
    const job = await approve(service, preview, selected);

    await finished(service, job);
    assert.equal(await approve(service, preview, selected), job);
    await assert.rejects(fs.access(one), { code: 'ENOENT' });
    await fs.access(two);

    const next = await review(service);
    const madeLater = await runs.begin('one', runId(), 'alpha');

    await madeLater.finish();
    await finished(service, await approve(service, next, { mode: 'full', acceptLoss: true }));
    await assert.rejects(fs.access(run.directory), { code: 'ENOENT' });
    await fs.access(repo);
    await fs.access(other.directory);
    await fs.access(shared.directory);
    await fs.access(madeLater.directory);
  });

test('срочный разбор не читает содержимое рабочих копий и требует подтверждения риска', linux, async (t) => {
  const { runs, service, repo, options } = await fixture(t);
  const run = await runs.begin('chat', runId(), 'alpha');
  const source = path.join(run.directory, 'video.mp4');
  const copy = path.join(repo, 'renamed.mp4');

  await fs.writeFile(source, 'фильм');
  await fs.copyFile(source, copy);
  await run.finish();

  const original = fs.open;
  const calls = [];

  t.mock.method(fs, 'open', (target, ...args) => {
    calls.push(target);

    return original(target, ...args);
  });

  const id = await service.previewJob({ runDays: null }, 'owner', 'alpha', false);
  const page = await finished(service, id);

  assert.equal(page.operation.project.compared, false);
  assert.equal(page.operation.project.indexedFiles, 0);
  assert.equal(calls.includes(repo), false);
  assert.equal(page.rows[0].file.copy, undefined);
  await assert.rejects(approve(service, page, { mode: 'safe' }), { code: 'invalid-selection' });
  await assert.rejects(approve(service, page, { mode: 'full' }), { code: 'confirm-loss' });

  const full = { mode: 'full', acceptLoss: true };
  const result = await finished(service, await approve(service, page, full));

  assert.equal(result.operation.remaining.folders, 0);
  await fs.access(copy);

  const restarted = new StorageCleanupService(options);

  t.after(() => restarted.close());
  assert.equal((await restarted.summary('owner')).latestCleanup.remaining.folders, 0);
});

test('изменение или исчезновение копии после просмотра защищает весь запуск', linux, async (t) => {
  const { runs, service, repo } = await fixture(t);
  const run = await runs.begin('chat', runId(), 'alpha');
  const scene = path.join(run.directory, 'input.blend');
  const output = path.join(repo, 'output.blend');

  await fs.writeFile(scene, '123');
  await run.finish();

  for (const mutation of ['changed', 'deleted', 'symlink']) {
    await fs.writeFile(output, '123');

    const preview = await review(service);

    assert.equal(preview.operation.project.copiedFiles, 1);

    if (mutation === 'changed') {
      await fs.writeFile(output, '321');
    } else {
      await fs.unlink(output);

      if (mutation === 'symlink') {
        await fs.symlink(scene, output);
      }
    }

    const result = await finished(service, await approve(service, preview, { mode: 'safe' }));

    assert.equal(result.operation.bytes, 0);
    assert.equal(result.rows[0].reason, 'changed');
    await fs.access(scene);
  }
});

test('если первая копия исчезла при чтении второй, файлы запуска остаются на месте', linux, async (t) => {
  const { runs, service, repo } = await fixture(t);
  const run = await runs.begin('chat', runId(), 'alpha');
  const names = ['clip.mp4', 'scene.blend'];

  for (const name of names) {
    const file = path.join(run.directory, name);

    await fs.writeFile(file, name);
    await fs.copyFile(file, path.join(repo, name));
  }

  await run.finish();

  const preview = await review(service);
  const open = fs.open;
  const first = preview.rows.find((row) => row.file.id === 1).file.copy.name;
  let visits = 0;

  assert.equal(preview.operation.project.copiedFiles, 2);
  t.mock.method(fs, 'open', async (file, ...args) => {
    if (file === repo && ++visits === 2) {
      await fs.unlink(path.join(repo, first));
    }

    return open(file, ...args);
  });

  const result = await finished(service, await approve(service, preview, { mode: 'safe' }));

  assert.equal(visits, 2);
  assert.equal(result.rows[0].reason, 'changed');
  assert.deepEqual((await fs.readdir(run.directory)).sort(), names);
});

test('закрепление вложенной папки во время повторной сверки сохраняет весь запуск', linux, async (t) => {
  const { runs, service, repo } = await fixture(t);
  const run = await runs.begin('chat', runId(), 'alpha');
  const nested = path.join(run.directory, 'nested');
  const original = path.join(run.directory, 'clip.mp4');
  const marker = path.join(nested, '.keep');

  await fs.mkdir(nested);
  await fs.writeFile(original, 'video');
  await fs.copyFile(original, path.join(repo, 'copy.mp4'));
  await fs.utimes(nested, old, old);
  await run.finish();

  const preview = await review(service);
  const open = fs.open;

  t.mock.method(fs, 'open', async (file, ...args) => {
    if (file === repo) {
      await fs.writeFile(marker, '');
    }

    return open(file, ...args);
  });

  const result = await finished(service, await approve(service, preview, { mode: 'safe' }));

  assert.equal(result.operation.bytes, 0);
  assert.equal(result.rows[0].reason, 'pinned');
  await fs.access(original);
  await fs.access(marker);
});

test('при превышении лимита снимка запуск целиком остаётся вне списка удаления', linux, async (t) => {
  const { runs, project, artifacts } = await fixture(t);
  const run = await runs.begin('chat', runId(), 'alpha');
  const file = path.join(run.directory, 'clip.mp4');
  const signal = new AbortController().signal;
  const scope = new ProjectStorageReview(project, artifacts, signal, false);
  const entries = [];

  await fs.writeFile(file, 'video');
  await run.finish();
  await scope.prepare([artifacts]);
  // Для теста в снимок помещается только сам каталог, без файла.
  scope.snapshotLimit = 1;
  await runs.previewStorage({
    project: scope,
    root: artifacts,
    rootStat: await fs.lstat(artifacts),
    signal,
    now: Date.now(),
    cutoff: Date.now(),
    protected: () => false,
  }, (entry) => entries.push(entry));

  assert.equal(entries.length, 1);
  assert.equal(entries[0].reason, 'review-limit');
  assert.equal(entries[0].plan, undefined);
  assert.equal(scope.summary.partial, true);
  await fs.access(file);
});

test('проектная очистка учитывает новый паспорт, вложенную рабочую копию и поздний .keep', linux,
  async (t) => {
    const { runs, service, project } = await fixture(t);
    const first = await runs.begin('chat', runId(), 'alpha');
    const second = await runs.begin('chat', runId(), 'alpha');
    const nested = path.join(second.directory, 'project');
    const choice = { mode: 'full', acceptLoss: true };

    await fs.mkdir(nested);
    await fs.writeFile(path.join(nested, 'index.js'), 'content');
    await first.finish();
    await second.finish();

    const previous = await review(service);

    assert.equal(previous.operation.candidates, 2);
    project.revision++;
    project.repos[0].dir = nested;
    await assert.rejects(approve(service, previous, choice), { code: 'changed' });

    const current = await review(service);

    assert.equal(current.operation.candidates, 1);
    assert.equal(current.rows[1].reason, 'current');
    assert.equal(current.operation.project.partial, true);
    await fs.writeFile(path.join(first.directory, '.keep'), '');

    const result = await finished(service, await approve(service, current, choice));

    assert.equal(result.operation.candidates, 0);
    assert.equal(result.rows[0].reason, 'pinned');
    await fs.access(path.join(nested, 'index.js'));
    await fs.access(path.join(first.directory, '.keep'));
  });

test('сводка ранжирует проекты, фильтр находит файлы за пределами первой страницы', linux, async (t) => {
  const { runs, service, repo } = await fixture(t);
  const run = await runs.begin('chat', runId(), 'alpha');
  const small = await runs.begin('other', runId(), 'other');
  const file = path.join(run.directory, 'copy.png');

  await fs.writeFile(file, 'кадр');
  await fs.copyFile(file, path.join(repo, 'renamed.png'));

  for (let index = 0; index < 105; index++) {
    await fs.writeFile(path.join(run.directory, index + '.mp4'), Buffer.alloc(8192, 1));
  }

  await run.finish();
  await small.finish();
  await finished(service, await service.inventoryJob('owner'));

  const { inventory } = await service.summary('owner');
  const first = await review(service);
  const id = first.operation.id;

  assert.deepEqual(inventory.projects.map((item) => item.id), ['alpha', 'other']);
  assert.equal(inventory.projects[0].title, 'Первый проект');
  assert.equal(inventory.projects[1].unregistered, true);
  assert.equal(first.operation.project.bytes, inventory.projects[0].bytes);
  assert.equal(first.operation.candidates, 106);
  assert.equal(first.next, 100);
  assert.ok(first.rows.every((row) => row.file.name.endsWith('.mp4')));
  assert.equal((await service.summary('owner')).projectPreview.id, id);
  assert.equal((await service.summary('another')).projectPreview, undefined);

  const copies = await service.page(id, 0, 'owner', 'copies');
  const other = await service.page(id, first.next, 'owner', 'other');

  assert.equal(copies.next, null);
  assert.equal(copies.rows.length, 1);
  assert.equal(copies.rows[0].file.name, 'copy.png');
  assert.equal(other.rows.length, 5);
  assert.equal(other.next, null);
  assert.ok(other.rows.every((row) => !row.file.copy));
  await finished(service, await approve(service, first, { mode: 'safe' }));
  assert.equal((await service.summary('owner')).inventory.stale, true);
  await assert.rejects(fs.access(file), { code: 'ENOENT' });
  assert.equal((await fs.readdir(run.directory)).length, 105);

  const global = await finished(service, await service.previewJob({ runDays: null }, 'owner'));

  assert.equal(global.rows.find((row) => row.path.endsWith(path.basename(run.directory))).reason,
    'preserved');
});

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

test('HTTP проекта требует сессию и точный выбор, явно подтверждает потерю оригиналов', linux, async (t) => {
  const { service, runs } = await fixture(t);
  const app = fastify();
  const root = STORAGE_API + '/projects/alpha';
  const headers = { cookie: 'grigdesk_sid=owner' };
  const post = (url, payload, custom = headers) => app.inject({
    method: 'POST',
    headers: custom,
    url,
    payload,
  });

  app.addHook('onRequest', async (request) => {
    request.authKind = request.headers.cookie ? 'session' : 'cli';
  });
  registerStorageRoutes(app, service);
  t.after(() => app.close());

  const run = await runs.begin('chat', runId(), 'alpha');

  await fs.writeFile(path.join(run.directory, 'video.mp4'), 'clip');
  await run.finish();
  assert.equal((await app.inject(root)).statusCode, 403);
  assert.equal((await app.inject({ url: root + '-other', headers })).statusCode, 404);

  const limits = (await app.inject({ url: root, headers })).json().limits;
  const edited = { ...limits, runGiB: 1 };
  const url = root + '/limits';

  assert.equal((await post(url, edited, { ...headers, 'sec-fetch-site': 'cross-site' })).statusCode, 403);
  assert.equal((await post(url, { ...edited, reserveGiB: null })).statusCode, 400);
  assert.equal((await post(url, edited)).json().limits.revision, 1);
  assert.equal((await post(url, edited)).statusCode, 409);

  const generic = await post(STORAGE_API + '/previews', { runDays: null, projectId: 'alpha' });

  assert.equal(generic.statusCode, 400);
  assert.equal((await post(root + '/previews', { path: '/' })).statusCode, 400);
  assert.equal((await post(root + '/previews', { compare: 'true' })).statusCode, 400);
  assert.equal((await post(root + '/previews', { interrupted: true })).statusCode, 400);
  assert.equal((await post(root + '/previews', { grouped: true, interrupted: 'true' })).statusCode, 400);

  const preview = await post(root + '/previews', { compare: false });

  assert.equal(preview.statusCode, 202, preview.body);

  const previewId = preview.json().operationId;
  const owner = sha256('session:owner');
  const { operation } = await finished(service, previewId, owner);
  const full = {
    previewId,
    mode: 'full',
    acceptLoss: true,
  };
  const invalidFiles = {
    ...full,
    mode: 'selective',
    fileIds: ['1'],
  };
  const target = root + '/cleanups';
  const foreign = { cookie: 'grigdesk_sid=other' };

  assert.equal(operation.project.id, 'alpha');
  assert.equal(operation.project.compared, false);
  assert.equal((await post(STORAGE_API + '/cleanups', { previewId })).statusCode, 409);
  assert.equal((await post(target, full, {})).statusCode, 403);
  assert.equal((await post(target, full, foreign)).statusCode, 409);
  assert.equal((await post(target, { previewId, mode: 'full' })).statusCode, 409);
  assert.equal((await post(target, { ...full, acceptLoss: 'true' })).statusCode, 400);
  assert.equal((await post(target, invalidFiles)).statusCode, 400);
  assert.equal((await post(target, { ...full, path: '/' })).statusCode, 400);
  await fs.access(run.directory);

  const confirm = await post(target, full);

  assert.equal(confirm.statusCode, 202, confirm.body);

  const result = await finished(service, confirm.json().operationId, owner);

  assert.equal(result.operation.candidates, 1);
  await assert.rejects(fs.access(run.directory), { code: 'ENOENT' });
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

const grouped = async (service) => finished(service,
  await service.previewJob({ runDays: null }, 'owner', 'alpha', false, true));

const folderChoice = (page, action, list = page.rows.filter((row) => row.run)) => ({
  mode: 'runs',
  action,
  runIds: list.map((row) => row.run.id),
  acceptLoss: true,
});

test('выбор папок объединяет жёсткие ссылки и не вызывает пофайловый снимок', linux, async (t) => {
  const { runs, service, repo } = await fixture(t);
  const a = await runs.begin('first', runId(), 'alpha');
  const b = await runs.begin('first', runId(), 'alpha');
  const external = path.join(repo, 'outside');
  const file = path.join(a.directory, 'item');

  await fs.writeFile(external, 'снаружи');
  await fs.link(external, path.join(b.directory, 'second-name'));
  await fs.writeFile(file, Buffer.alloc(32768, 1));
  await fs.link(file, path.join(a.directory, 'duplicate'));
  await fs.link(file, path.join(b.directory, 'duplicate'));
  await fs.link(file, path.join(b.directory, 'duplicate2'));
  await fs.writeFile(path.join(a.directory, 'Cargo.lock'), 'список');
  await fs.symlink(repo, path.join(a.directory, 'symlink'));
  await a.finish();
  await b.finish();
  t.mock.method(ProjectStorageReview.prototype, 'inspect', () => assert.fail('вызван список файлов'));

  const preview = await grouped(service);
  const id = preview.operation.id;
  const choice = folderChoice(preview, 'remove');
  const estimate = (value) => service.estimate(id, 'owner', { projectId: 'alpha', choice: value });
  const expected = (await fs.lstat(file)).blocks * 512;

  assert.equal(preview.operation.candidates, 2);
  assert.equal(preview.rows[0].run.chat, preview.rows[1].run.chat);
  assert.equal(preview.operation.project.grouped, true);
  assert.ok(preview.rows.every((row) => row.run.occupied > row.run.reclaimable));
  await assert.rejects(approve(service, preview, { mode: 'full', acceptLoss: true }),
    { code: 'invalid-selection' });
  await assert.rejects(approve(service, preview, { ...choice, acceptLoss: false }), { code: 'confirm-loss' });
  await assert.rejects(estimate({ ...choice, runIds: [1, 1] }), { code: 'invalid-selection' });
  await assert.rejects(estimate({ ...choice, runIds: [12345] }), { code: 'invalid-selection' });
  await assert.rejects(estimate({ ...choice, action: 'cache' }), { code: 'invalid-selection' });

  const total = await estimate(choice);
  const separate = preview.rows.reduce((sum, row) => sum + row.run.reclaimable, 0);

  assert.equal(total.reclaimable, separate + expected);
  assert.equal(total.occupied - total.reclaimable, (await fs.lstat(external)).blocks * 512);

  const result = await finished(service, await approve(service, preview, choice));

  assert.equal(result.operation.status, 'done', JSON.stringify(result.rows));
  assert.equal(preview.operation.scannedFiles, 7);
  assert.equal(result.operation.scannedFiles, preview.operation.scannedFiles);
  assert.equal(result.operation.bytes, total.reclaimable);
  await assert.rejects(fs.access(a.directory), { code: 'ENOENT' });
  await assert.rejects(fs.access(b.directory), { code: 'ENOENT' });
  assert.equal(await fs.readFile(external, 'utf8'), 'снаружи');
});

test('два запуска по 250 100 общих файлов проходят просмотр и удаление без пофайлового лимита', {
  skip: linux.skip || process.env.GRIGDESK_TEST_LARGE_STORAGE !== '1',
}, async (t) => {
  const { runs, service } = await fixture(t);
  const a = await runs.begin('large', runId(), 'alpha');
  const b = await runs.begin('large', runId(), 'alpha');
  const wait = (id) => finished(service, id, 'owner', 15_000);

  for (let group = 0; group < 100; group++) {
    const first = path.join(a.directory, String(group));
    const second = path.join(b.directory, String(group));

    await fs.mkdir(first);
    await fs.mkdir(second);

    for (let index = 0; index < 2501; index++) {
      const file = path.join(first, String(index));

      closeSync(openSync(file, 'wx'));
      linkSync(file, path.join(second, String(index)));
    }
  }

  await fs.writeFile(path.join(a.directory, '0', '0'), Buffer.alloc(65536, 1));
  await fs.writeFile(path.join(a.directory, 'yarn.lock'), 'зависимости');
  await a.finish();
  await b.finish();

  const start = Date.now();
  const page = await wait(await service.previewJob({ runDays: null }, 'owner', 'alpha', false, true));
  const checked = Date.now();

  assert.equal(page.operation.candidates, 2);
  assert.equal(page.rows.length, 2);
  assert.equal(page.rows[0].run.files + page.rows[1].run.files, 500201);
  assert.ok(page.rows.every(({ run }) => run.occupied > run.reclaimable));

  const choice = folderChoice(page, 'remove');
  const estimate = await service.estimate(page.operation.id, 'owner', { projectId: 'alpha', choice });

  assert.equal(estimate.occupied, estimate.reclaimable);

  const result = await wait(await approve(service, page, choice));

  assert.equal(result.operation.status, 'done');
  assert.equal(result.operation.candidates, 2);
  await assert.rejects(fs.access(a.directory), { code: 'ENOENT' });
  await assert.rejects(fs.access(b.directory), { code: 'ENOENT' });
  t.diagnostic(JSON.stringify({
    previewMs: checked - start,
    selectionAndCleanupMs: Date.now() - checked,
    peakRSSKiB: process.resourceUsage().maxRSS,
  }));
});

test('папки открываются только внутри запуска своего снимка, без перехода по ссылке', linux, async (t) => {
  const { runs, service, repo } = await fixture(t);
  const item = await runs.begin('chat', runId(), 'alpha');

  await fs.mkdir(path.join(item.directory, 'sub'));
  await fs.writeFile(path.join(item.directory, 'sub', 'example.txt'), 'test');
  await fs.symlink(repo, path.join(item.directory, 'alias'));
  await item.finish();

  const preview = await grouped(service);
  const id = preview.operation.id;
  const run = preview.rows[0].run.id;
  const browse = (relative, owner = 'owner') => service.browse(id, owner, 'alpha', run, relative, 0);
  const entries = await browse('sub');

  assert.equal(entries.entries[0].name, 'example.txt');
  assert.equal(entries.entries[0].directory, false);
  await assert.rejects(browse('', 'foreign'), { code: 'stale-preview' });

  for (const relative of ['..', '/absolute', 'alias', 'sub/../alias', '.git', '.state']) {
    await assert.rejects(browse(relative), { code: 'changed' });
  }

  await fs.writeFile(path.join(item.directory, 'sub', 'example.txt'), 'changed');

  const result = await finished(service, await approve(service, preview, folderChoice(preview, 'remove')));

  assert.equal(result.rows[0].reason, 'changed');
  await fs.access(item.directory);
  await assert.rejects(browse('sub'), { code: 'stale-preview' });
});

test('закрепление, явное снятие и новая метка между просмотром и уборкой', linux, async (t) => {
  const { runs, service } = await fixture(t);
  const run = await runs.begin('chat', runId(), 'alpha');
  const marker = path.join(run.directory, '.keep');

  await run.finish();

  const before = await grouped(service);
  const pin = { ...folderChoice(before, 'pin'), acceptLoss: false };

  await finished(service, await approve(service, before, pin));
  await fs.access(marker);

  const pinned = await grouped(service);
  const unpin = folderChoice(pinned, 'unpin');

  assert.equal(pinned.rows[0].run.pinned, true);
  await assert.rejects(approve(service, pinned, folderChoice(pinned, 'remove')),
    { code: 'invalid-selection' });
  await finished(service, await approve(service, pinned, unpin));
  await assert.rejects(fs.access(marker), { code: 'ENOENT' });

  const clean = await grouped(service);

  await fs.writeFile(marker, '');

  const job = await approve(service, clean, folderChoice(clean, 'remove'));

  assert.equal((await finished(service, job)).rows[0].reason, 'pinned');
  await fs.access(marker);
});

test('метка, появившаяся после снимка при закреплении, даёт причину pinned без ошибки', linux,
  async (t) => {
    const { runs, service } = await fixture(t);
    const run = await runs.begin('chat', runId(), 'alpha');

    await run.finish();

    const preview = await grouped(service);
    const open = fs.open;

    // Внешний процесс создаёт метку между повторным снимком и эффектом закрепления.
    t.mock.method(fs, 'open', async (file, flags, mode) => {
      if (flags === 'wx' && String(file).endsWith('/.keep')) {
        await fs.writeFile(path.join(run.directory, '.keep'), '');

        throw Object.assign(new Error('метка уже существует'), { code: 'EEXIST' });
      }

      return open(file, flags, mode);
    });

    const choice = { ...folderChoice(preview, 'pin'), acceptLoss: false };
    const result = await finished(service, await approve(service, preview, choice));

    assert.equal(result.rows[0].reason, 'pinned');
    assert.equal(result.rows[0].status, 'skipped');
    assert.equal(result.operation.errors, 0);
    assert.equal(result.operation.skipped, 1);
    await fs.access(path.join(run.directory, '.keep'));
    await fs.access(run.directory);
  });

test('поточный просмотр сохраняет вложенные блокировки и ручные метки', linux, async (t) => {
  const { runs, service } = await fixture(t);
  const item = await runs.begin('chat', runId(), 'alpha');
  const nested = path.join(item.directory, 'nested');

  await fs.mkdir(nested);
  await item.finish();

  const lock = await acquireDirectoryLock(path.join(nested, 'active.lock'), { waitMs: 0 });

  try {
    assert.equal((await grouped(service)).rows[0].reason, 'locked');
  } finally {
    await lock.release();
  }

  await fs.mkdir(path.join(nested, 'uncertain.lock'));
  assert.equal((await grouped(service)).rows[0].reason, 'lock-unknown');
  await fs.writeFile(path.join(nested, '.keep'), '');
  assert.equal((await grouped(service)).rows[0].reason, 'pinned');
  await fs.access(nested);
});

const managed = { environment: 'linux-test' };
const day = 86_400_000;

test('файл связанного ворктри защищает запуск и от ручной, и от автоматической уборки', linux, async (t) => {
  const { runs, service } = await fixture(t);
  const run = await runs.begin('worktree', runId(), 'alpha', managed);
  const checkout = path.join(run.directory, 'tmp', 'checkout');
  const marker = path.join(checkout, '.git');
  const now = Date.now();

  await fs.mkdir(checkout);
  await fs.writeFile(marker, 'gitdir: ../../repository/.git/worktrees/checkout\n');
  await fs.writeFile(path.join(checkout, 'yarn.lock'), 'зависимости');
  await run.finish(now - 100 * day);
  await setPolicy(service, {});
  assert.equal(await runs.sweep(now), 0);
  await fs.access(marker);

  const page = await grouped(service);

  assert.equal(page.rows.find((row) => row.path.endsWith(path.basename(run.directory))).reason, 'current');
  assert.equal((await review(service)).operation.candidates, 0);
  await fs.access(marker);
});

/**
 * Все пороги теста заданы явно. Свободное место на разделе разработчика
 * не должно менять результат проверки срока хранения.
 */
async function setPolicy(service, fields) {
  const { limits } = await service.projectSettings('alpha');

  return service.projectSettings('alpha', {
    ...limits,
    policy: {
      ...limits.policy,
      freeGiB: 0,
      ...fields,
    },
  });
}

test('повторное использование кэша требует совместимости и эксклюзивного доступа', linux, async (t) => {
  const { runs, service } = await fixture(t);
  const a = await runs.begin('A', runId(), 'alpha', managed);
  const b = await runs.begin('B', runId(), 'alpha', managed);
  const file = path.join(a.cache, 'shared');

  assert.notEqual(a.cache, path.join(a.directory, 'cache'));
  assert.equal(b.cache, path.join(b.directory, 'cache'));
  await fs.writeFile(file, 'кэш');
  await a.finish();
  await b.finish();

  const c = await runs.begin('C', runId(), 'alpha', managed);
  const d = await runs.begin('D', runId(), 'alpha', { environment: 'other' });
  const e = await runs.begin('E', runId(), 'beta', managed);

  assert.equal(c.cache, a.cache);
  assert.notEqual(d.cache, c.cache);
  assert.notEqual(e.cache, c.cache);
  assert.equal(await fs.readFile(file, 'utf8'), 'кэш');
  assert.equal((await runs.roots('C')).some((item) => item.path === a.cache), false);
  assert.equal((await grouped(service)).rows.some((item) => item.run?.sharedCache), false);
  await c.finish();
  await d.finish();
  await e.finish();

  const before = await grouped(service);
  const caches = before.rows.filter((item) => item.run?.sharedCache);

  assert.equal(caches.length, 2);
  await assert.rejects(approve(service, before, folderChoice(before, 'remove', caches)), {
    code: 'invalid-selection',
  });

  const live = await runs.begin('F', runId(), 'alpha', managed);
  const choice = folderChoice(before, 'cache', caches);
  const cleanup = await finished(service, await approve(service, before, choice));

  assert.equal(cleanup.operation.skipped, 1);
  await fs.access(file);
  await live.finish();
});

test('выбор tmp и cache не захватывает соседей и старые папки с тем же именем', linux, async (t) => {
  const { runs, service } = await fixture(t);
  const run = await runs.begin('chat', runId(), 'alpha', managed);
  const old = await runs.begin('chat', runId(), 'alpha');
  const result = path.join(run.directory, 'results', 'data');
  const tmp = path.join(run.directory, 'tmp');
  const legacy = path.join(old.directory, 'tmp');

  await fs.mkdir(legacy);
  await fs.writeFile(path.join(legacy, 'document'), 'вручную');
  await fs.writeFile(result, 'результат');
  await fs.link(result, path.join(tmp, 'shared'));
  await fs.writeFile(path.join(tmp, 'work'), 'удалить');
  await fs.writeFile(path.join(run.cache, 'module'), 'пересоздать');
  await run.finish();
  await old.finish();
  runs.chatCatalog = async () => [{ id: 'chat', title: 'Пробный чат' }];

  const before = await grouped(service);
  const active = before.rows.find((row) => row.run.managed);

  assert.equal(active.run.title, 'Пробный чат');
  assert.equal(before.rows.find((row) => !row.run.managed && !row.run.sharedCache).run.title, 'Пробный чат');
  assert.equal(active.run.parts.temporary.files, 2);
  assert.ok(active.run.parts.temporary.reclaimable < active.run.parts.temporary.occupied);
  await assert.rejects(approve(service, before, folderChoice(before, 'temporary')), {
    code: 'invalid-selection',
  });

  const temporary = folderChoice(before, 'temporary', [active]);
  const first = await finished(service, await approve(service, before, temporary));

  assert.equal(first.operation.bytes, active.run.parts.temporary.reclaimable);
  await assert.rejects(fs.access(tmp), { code: 'ENOENT' });
  await fs.access(path.join(run.cache, 'module'));

  const after = await grouped(service);
  const caches = after.rows.filter((row) => row.run.sharedCache);

  await finished(service, await approve(service, after, folderChoice(after, 'cache', caches)));
  await assert.rejects(fs.access(run.cache), { code: 'ENOENT' });
  await fs.access(legacy);
  assert.equal(await fs.readFile(result, 'utf8'), 'результат');
});

test('ротация по срокам разделяет готовые, временные и неразмеченные файлы', linux, async (t) => {
  const { runs, service } = await fixture(t);
  const now = Date.now();
  const run = await runs.begin('chat', runId(), 'alpha', managed);
  const result = path.join(run.directory, 'results', 'data');
  const tmp = path.join(run.directory, 'tmp', 'tmp');
  const legacy = await runs.begin('chat', runId(), 'alpha');
  const other = await runs.begin('chat', runId(), 'alpha', managed);
  const oldFile = path.join(legacy.directory, 'tmp');
  const loose = path.join(other.directory, 'unclassified');

  await setPolicy(service, { enabled: true });
  await fs.writeFile(result, 'сохранить');
  await fs.writeFile(tmp, 'удалить');
  await fs.writeFile(oldFile, 'старый');
  await fs.writeFile(loose, 'вне категорий');
  await fs.writeFile(path.join(run.cache, 'reusable'), 'кэш');
  await run.finish(now);
  await other.finish(now);
  await legacy.finish(now);
  assert.equal(await runs.sweep(now + day - 1), 0);
  await fs.access(tmp);
  assert.equal(await runs.sweep(now + day), 0);
  await assert.rejects(fs.access(tmp), { code: 'ENOENT' });
  await assert.rejects(fs.access(path.join(run.directory, 'cache')), { code: 'ENOENT' });
  await fs.access(result);
  await fs.access(path.join(run.cache, 'reusable'));
  assert.equal((await service.summary('owner')).maintenance.cleaned, 2);
  await setPolicy(service, { enabled: false });
  await runs.sweep(now + 90 * day);
  await fs.access(result);
  await setPolicy(service, { enabled: true, resultDays: 0 });
  await runs.sweep(now + 91 * day);
  await fs.access(result);
  await setPolicy(service, { resultDays: 90 });
  assert.equal(await runs.sweep(now + 91 * day), 0);
  await assert.rejects(fs.access(run.directory), { code: 'ENOENT' });
  await fs.access(oldFile);
  await fs.access(loose);
});

test('нехватка места удаляет старый кэш и останавливается после достижения порога', linux, async (t) => {
  const { runs, service } = await fixture(t);
  const now = Date.now();
  const a = await runs.begin('chat', runId(), 'alpha', managed);
  const b = await runs.begin('chat', runId(), 'alpha', { environment: 'newer' });
  const live = await runs.begin('chat', runId(), 'alpha', { environment: 'live' });
  const result = path.join(a.directory, 'results', 'saved');

  await fs.writeFile(result, 'готовый');
  await fs.writeFile(path.join(a.cache, 'first'), 'давний');
  await fs.writeFile(path.join(b.cache, 'second'), 'свежий');
  await a.finish(now - 3 * day);
  await b.finish(now - 2 * day);
  await setPolicy(service, { freeGiB: 50 });

  const disk = await fs.statfs(a.directory);

  t.mock.method(fs, 'statfs', async () => ({
    ...disk,
    bavail: await fs.access(a.cache).then(() => 0, () => 99 * 1024 ** 3 / disk.bsize),
  }));
  assert.equal(await runs.sweep(now), 0);
  assert.equal(runs.maintenance.pressure, true);
  await assert.rejects(fs.access(a.cache), { code: 'ENOENT' });
  await fs.access(result);
  await fs.access(b.cache);
  await fs.access(live.cache);
  await fs.access(path.join(live.directory, 'tmp'));
  await live.finish(now);
});

test('метка, опубликованная ссылка, работающий процесс и подмена не допускают автоочистку', linux,
  async (t) => {
    const { runs, service } = await fixture(t);
    const now = Date.now();
    const pinned = await runs.begin('chat', runId(), 'alpha', managed);
    const linked = await runs.begin('chat', runId(), 'alpha', managed);
    const busy = await runs.begin('chat', runId(), 'alpha', managed);
    const moved = await runs.begin('chat', runId(), 'alpha', managed);

    await setPolicy(service, { freeGiB: 0 });
    await fs.writeFile(path.join(pinned.directory, '.keep'), '');
    linked.protectLinks(`[отчёт](${linked.directory}/tmp/download)`);
    await fs.rename(path.join(moved.directory, 'tmp'), path.join(moved.directory, 'old'));
    await fs.mkdir(path.join(moved.directory, 'tmp'));

    const lock = await acquireDirectoryLock(path.join(busy.directory, 'tmp', 'held.lock'), { waitMs: 0 });

    t.after(() => lock.release());

    for (const item of [pinned, linked, busy, moved]) {
      await fs.writeFile(path.join(item.directory, 'tmp', 'download'), 'файл');
      await item.finish(now);
    }

    assert.equal(await runs.sweep(now + 100 * day), 0);

    for (const item of [pinned, linked, busy, moved]) {
      await fs.access(path.join(item.directory, 'tmp', 'download'));
    }
  });

test('HTTP привязывает оценку, просмотр и удаление папок к сессии, проекту и версии', linux, async (t) => {
  const { service, runs } = await fixture(t);
  const app = fastify();
  const url = STORAGE_API + '/projects/alpha';
  const session = { cookie: 'grigdesk_sid=owner' };
  const foreign = { cookie: 'grigdesk_sid=foreign' };
  const owner = sha256('session:owner');
  const post = (name, payload, headers = session) => app.inject({
    method: 'POST',
    url: url + '/' + name,
    headers,
    payload,
  });

  app.addHook('onRequest', async (request) => {
    request.authKind = request.headers.cookie ? 'session' : 'cli';
  });
  registerStorageRoutes(app, service);
  t.after(() => app.close());

  const run = await runs.begin('chat', runId(), 'alpha', managed);

  await fs.writeFile(path.join(run.directory, 'tmp', 'list.txt'), 'текст');
  await run.finish();

  const { limits } = await service.projectSettings('alpha');
  const policy = limits.policy;

  assert.equal(policy.temporaryHours, 24);
  assert.equal(policy.resultDays, 90);
  assert.equal(policy.warnGiB, 10);

  for (const fields of [
    { enabled: 'true' }, { highGiB: 60 }, { resultDays: 2.5 }, { unknown: 9 }, { freeGiB: -1 },
  ]) {
    const invalid = await post('limits', { ...limits, policy: { ...policy, ...fields } });

    assert.equal(invalid.statusCode, 400, invalid.body);
  }

  const saved = await post('limits', { ...limits, policy: { ...policy, resultDays: 60 } });

  assert.equal(saved.json().limits.policy.resultDays, 60);
  assert.equal((await post('previews', { grouped: 'true' })).statusCode, 400);
  assert.equal((await post('previews', { compare: true, grouped: true })).statusCode, 400);

  const preview = await post('previews', { grouped: true });
  const page = await finished(service, preview.json().operationId, owner);
  const item = page.rows.find((row) => row.run.managed);
  const selection = {
    previewId: page.operation.id,
    mode: 'runs',
    action: 'temporary',
    runIds: [item.run.id],
  };
  const folderUrl = url + '/folder?previewId=' + selection.previewId
    + '&run=' + item.run.id + '&relative=tmp';

  assert.equal((await app.inject(folderUrl)).statusCode, 403);
  assert.equal((await app.inject({ url: folderUrl, headers: foreign })).statusCode, 409);
  assert.equal((await app.inject({ url: folderUrl, headers: session })).json().entries[0].name, 'list.txt');
  assert.equal((await post('estimate', selection, foreign)).statusCode, 409);
  assert.equal((await post('estimate', selection)).json().files, 1);
  assert.equal((await post('estimate', { ...selection, runIds: ['1'] })).statusCode, 400);
  assert.equal((await post('cleanups', selection)).statusCode, 409);
  assert.equal((await post('cleanups', { ...selection, fileIds: [1] })).statusCode, 400);
  assert.equal((await post('cleanups', { ...selection, acceptLoss: 'true' })).statusCode, 400);

  const confirmed = await post('cleanups', { ...selection, acceptLoss: true });
  const result = await finished(service, confirmed.json().operationId, owner);

  assert.equal(result.operation.action, 'temporary');
  assert.equal(result.operation.status, 'done');
  assert.equal((await post('estimate', selection)).statusCode, 409);
  assert.equal((await app.inject({ url: folderUrl, headers: session })).statusCode, 409);
});

test('оценка и удаление общих временных файлов не зависят от отложенного выделения блоков', linux,
  async (t) => {
    const { runs, service } = await fixture(t);
    const first = await runs.begin('same', runId(), 'alpha', managed);
    const other = await runs.begin('same', runId(), 'alpha', managed);
    const source = path.join(first.directory, 'tmp', 'first');
    const linked = path.join(other.directory, 'tmp', 'second');

    await fs.writeFile(source, Buffer.alloc(2 * 1024 ** 2, 1));
    await fs.link(source, linked);
    await first.finish();
    await other.finish();

    const page = await grouped(service);
    const entries = page.rows.filter((row) => row.run.managed);
    const choice = folderChoice(page, 'temporary', entries);
    const total = await service.estimate(page.operation.id, 'owner', { projectId: 'alpha', choice });
    const handle = await fs.open(source);

    await handle.sync();
    await handle.close();
    assert.equal(total.occupied, total.reclaimable);
    // На tmpfs у каталогов нулевые блоки, поэтому сравнение не строгое.
    assert.ok(total.occupied >= 2 * 1024 ** 2);
    assert.ok(total.occupied < 4 * 1024 ** 2);
    assert.equal(entries[0].run.chatBytes, entries[1].run.chatBytes);
    assert.equal(entries[0].run.chatRuns, 2);

    const result = await finished(service, await approve(service, page, choice));

    assert.equal(result.operation.status, 'done');
    assert.equal(result.operation.candidates, 2);
    await assert.rejects(fs.access(source), { code: 'ENOENT' });
    await assert.rejects(fs.access(linked), { code: 'ENOENT' });
  });

test('ротация уступает открытому предпросмотру и не присваивает заново созданную папку', linux, async (t) => {
  const { runs, service } = await fixture(t);
  const now = Date.now();
  const run = await runs.begin('chat', runId(), 'alpha', managed);
  const temporary = path.join(run.directory, 'tmp');

  await setPolicy(service, {});
  await fs.writeFile(path.join(temporary, 'generated'), 'файл');
  await run.finish(now);

  const first = await grouped(service);

  assert.equal(await runs.sweep(now + 2 * day), 0);
  await fs.access(path.join(temporary, 'generated'));

  const item = first.rows.find((row) => row.run.managed);
  const choice = folderChoice(first, 'temporary', [item]);

  await finished(service, await approve(service, first, choice));
  await fs.mkdir(temporary);
  await fs.writeFile(path.join(temporary, 'my.txt'), 'пользовательский файл');
  assert.equal(await runs.sweep(now + 100 * day), 0);
  await fs.access(path.join(temporary, 'my.txt'));

  const next = await grouped(service);
  const inspected = next.rows.find((row) => row.run.managed);

  assert.equal(inspected.run.parts.other.files, 1);
  assert.equal(inspected.run.actions.includes('temporary'), false);
  assert.equal(inspected.run.actions.includes('remove'), true);
});

test('порог 80 ГиБ чистит самые старые общие кэши до 60 ГиБ и сохраняет результаты', linux, async (t) => {
  const { runs, service } = await fixture(t);
  const now = Date.now();
  const records = [];
  const gib = 1024 ** 3;

  await setPolicy(service, { temporaryHours: 0 });

  for (const index of [2, 0, 1]) {
    const run = await runs.begin('chat', runId(), 'alpha', { environment: String(index) });

    await fs.writeFile(path.join(run.cache, 'generated'), String(index));
    await fs.writeFile(path.join(run.directory, 'results', 'important'), 'защищён');
    await run.finish(now - index * day);
    records[index] = run;
  }

  // Увеличиваем только численную оценку занятого места. Реальное удаление
  // проходит по полному пути со сверкой, блокировкой и карантином в фикстуре.
  const preview = runs.previewStorage.bind(runs);
  const apply = runs.applyStorage.bind(runs);

  t.mock.method(runs, 'previewStorage', (input, publish) => preview(input, (row) => {
    if (row.run?.sharedCache) {
      row.plan.folder.snapshot.parts.cache.bytes = 29 * gib;
    }

    publish(row);
  }));
  t.mock.method(runs, 'applyStorage', async (...args) => {
    const result = await apply(...args);

    if (args[1].folder.row.sharedCache && !result.reason) {
      result.bytes = 29 * gib;
    }

    return result;
  });

  assert.equal(await runs.sweep(now), 0);
  assert.equal(runs.maintenance.pressure, true);
  assert.ok(runs.maintenance.eligibleBytes >= 87 * gib);
  assert.ok(runs.maintenance.removedBytes >= 29 * gib);
  assert.ok(runs.maintenance.remainingBytes >= 58 * gib && runs.maintenance.remainingBytes <= 60 * gib);
  assert.equal(runs.maintenance.shortfall, false);
  await assert.rejects(fs.access(records[2].cache), { code: 'ENOENT' });
  await fs.access(records[1].cache);
  await fs.access(records[0].cache);

  for (const run of records) {
    await fs.access(path.join(run.directory, 'results', 'important'));
  }
});

test('рабочая копия другого проекта блокирует просмотр и удаление даже при поздней регистрации',
  linux, async (t) => {
    const { runs, service, options, project, repo } = await fixture(t);
    const run = await runs.begin('chat', runId(), 'alpha');
    const actual = path.join(run.directory, 'nested');
    const alias = path.join(repo, 'alias');

    await fs.mkdir(actual);
    await fs.writeFile(path.join(actual, 'work'), 'сохранить');
    await fs.symlink(actual, alias);
    await run.finish();

    const before = await grouped(service);
    const selected = folderChoice(before, 'remove');
    const id = before.operation.id;

    options.projects = async () => [project, { id: 'another', repos: [{ dir: alias }] }];
    await assert.rejects(service.browse(id, 'owner', 'alpha', selected.runIds[0], '', 0),
      { code: 'changed' });
    await assert.rejects(approve(service, before, selected), { code: 'changed' });

    const after = await grouped(service);

    assert.equal(after.rows[0].reason, 'current');
    assert.equal(after.operation.candidates, 0);
    assert.equal((await review(service)).operation.candidates, 0);
    assert.equal(await fs.readFile(path.join(actual, 'work'), 'utf8'), 'сохранить');
  });

test('запись рабочей копии после подтверждения сохраняет файлы при повторной сверке', linux, async (t) => {
  const { runs, options, project, service } = await fixture(t);
  const run = await runs.begin('chat', runId(), 'alpha');
  const work = path.join(run.directory, 'working');

  await fs.writeFile(work, 'проект');
  await run.finish();

  const page = await grouped(service);
  const original = runs.applyStorage.bind(runs);

  t.mock.method(runs, 'applyStorage', async (...args) => {
    options.projects = async () => [project, { id: 'later', repos: [{ dir: run.directory }] }];

    return original(...args);
  });

  const result = await finished(service, await approve(service, page, folderChoice(page, 'remove')));

  assert.equal(result.rows[0].reason, 'changed');
  assert.equal(await fs.readFile(work, 'utf8'), 'проект');
});

test('защита рабочей копии другого проекта и остановка при смене политики', linux, async (t) => {
  const { runs, service, options } = await fixture(t);
  const now = Date.now();
  const run = await runs.begin('chat', runId(), 'alpha', managed);
  const file = path.join(run.directory, 'tmp', 'working');

  await setPolicy(service, {});
  await fs.writeFile(file, 'сохранить');
  await run.finish(now);
  options.projects = async () => [{ id: 'another', repos: [{ dir: path.dirname(file) }] }];
  assert.equal(await runs.sweep(now + day), 0);
  await fs.access(file);

  const original = runs.applyStorage.bind(runs);

  options.projects = async () => [];
  t.mock.method(runs, 'applyStorage', async (...args) => {
    await setPolicy(service, { enabled: false });

    return original(...args);
  });
  assert.equal(await runs.sweep(now + day), 0);
  await fs.access(file);
});

/**
 * Новый потребитель того же сервиса входит с обычной локальной сессией.
 * Фикстура проверяет HTTP без реального каталога, окна и запущенной службы.
 */
async function folderApi(t, create = fixture, route = '/folders') {
  const box = await create(t);
  const { service } = box;
  const app = fastify();
  const base = STORAGE_API + route;
  const owner = sha256('session:terminal');

  app.addHook('onRequest', async (request) => {
    request.authKind = request.headers.cookie ? 'session' : 'cli';
  });
  registerStorageRoutes(app, service);
  t.after(() => app.close());

  const request = (name, payload, session = 'terminal') => app.inject({
    method: payload ? 'POST' : 'GET',
    url: base + name,
    headers: session ? { cookie: 'grigdesk_sid=' + session } : {},
    payload,
  });

  /**
   * После приёма идентификатора опрашиваем общую операцию, не полагаясь
   * на мгновенное завершение сканирования или на порядок элементов на диске.
   */
  async function job(name, payload) {
    const response = await request(name, payload);

    assert.equal(response.statusCode, 202, response.body);

    return finished(service, response.json().operationId, owner);
  }

  return {
    ...box,
    app,
    owner,
    request,
    job,
  };
}

test('сервис папок проверяет параметры до создания снимка и копирует список имён',
  linux, async (t) => {
    const { runs, service } = await fixture(t);
    const first = await runs.begin('work', runId(), 'alpha');
    const second = await runs.begin('work', runId(), 'alpha');

    await first.finish();
    await second.finish();

    const original = path.basename(first.directory);
    const runNames = [original];
    const request = {
      scope: 'runs',
      projectId: 'alpha',
      runNames,
    };
    const started = service.previewFolders(request, 'owner');

    runNames[0] = path.basename(second.directory);
    request.projectId = null;

    const id = await started;
    const page = await finished(service, id);

    assert.deepEqual(page.rows.map((item) => item.path), ['chat-runs/projects/alpha/' + original]);

    for (const bad of [
      { scope: 'topics', olderThanMs: 0 },
      { scope: 'topics', keepGenerations: -1 },
      { scope: 'runs', olderThanMs: Number.NaN },
      { scope: 'topics', action: 'temporary' },
      { scope: 'runs', action: 'results' },
      {
        scope: 'runs',
        action: 'cache',
        interrupted: true,
      },
      { scope: 'runs', runNames: null },
      { scope: 'runs', runNames: [original, original] },
    ]) {
      await assert.rejects(service.previewFolders(bad, 'other'), { code: 'invalid-selection' });
    }

    await service.releaseFolders(id, 'owner');
    await fs.access(first.directory);
    await fs.access(second.directory);
  });

test('CTL хранит на сервере выбор запусков с проектом и без проекта, сверяет код и владельца',
  linux, async (t) => {
    const { runs, job, request, owner, service, artifacts } = await folderApi(t);

    assert.equal((await request('', undefined, '')).statusCode, 403);

    const info = (await request('')).json();

    assert.equal(info.artifacts, artifacts);
    assert.deepEqual(info.projects, [{ id: 'alpha', title: 'Первый проект' }]);
    assert.equal(info.format, 1);

    const a = await runs.begin('work', runId(), 'alpha', managed);
    const b = await runs.begin('work', runId(), null, managed);
    const temp = path.join(a.directory, 'tmp', 'test');

    runs.chatCatalog = async () => [{ id: 'work', title: 'Сборка' }];
    await fs.writeFile(temp, Buffer.alloc(8192, 1));
    await fs.link(temp, path.join(b.directory, 'tmp', 'other'));
    await a.finish();
    await b.finish();

    const view = await job('/previews', { scope: 'runs' });
    const previewId = view.operation.id;
    const entries = view.rows.filter((row) => row.run?.managed);

    assert.equal(entries.length, 2);
    assert.equal(view.operation.scope, 'runs');
    assert.ok(entries.every((item) => item.run.title === 'Сборка'));
    assert.equal(new Set(entries.map((item) => item.run.chat)).size, 2);
    assert.equal(new Set(entries.map((item) => item.run.id)).size, 2);
    assert.equal(entries.filter((item) => item.run.projectId === 'alpha').length, 1);
    await assert.rejects(service.confirm(previewId, owner), { code: 'stale-preview' });

    const ids = entries.map((item) => item.run.id);
    const choice = {
      previewId,
      action: 'temporary',
      ids,
    };
    const plan = (await request('/estimate', choice)).json();

    assert.equal(plan.occupied, plan.reclaimable);
    assert.ok(plan.reclaimable >= 8192);
    assert.match(plan.confirmation, /^[a-f0-9]{64}$/u);
    assert.equal((await request('/estimate', choice, 'foreign')).statusCode, 409);

    const approval = {
      ...choice,
      confirmation: plan.confirmation,
      acceptLoss: true,
    };

    for (const change of [{ action: 'remove' }, { ids: [ids[0]] }, { acceptLoss: false }]) {
      assert.equal((await request('/cleanups', { ...approval, ...change })).statusCode, 409);
    }

    await fs.access(temp);

    const result = await job('/cleanups', approval);

    assert.equal(result.operation.status, 'done');
    assert.equal(result.operation.bytes, plan.reclaimable);
    assert.equal((await request('/cleanups', approval)).json().operationId, result.operation.id);
    await assert.rejects(fs.access(temp), { code: 'ENOENT' });
    await fs.access(path.join(a.directory, 'results'));
    await fs.access(path.join(b.directory, 'results'));
  });

test('CTL ограничивает запуск паспортом, сроком или областью без проекта и отвергает лишние поля',
  linux, async (t) => {
    const { runs, job, request, project, owner, service } = await folderApi(t);
    const first = await runs.begin('x', runId(), 'alpha');
    const second = await runs.begin('x', runId(), null);

    await first.finish(Date.now() - 3 * day);
    await second.finish();

    for (const payload of [
      {}, { scope: 'all' }, { scope: 'topics', projectId: 'alpha' },
      { scope: 'runs', projectId: '../../alpha' }, { scope: 'runs', keepGenerations: 2 },
      { scope: 'runs', olderThanMs: '1' }, { scope: 'runs', olderThanMs: null },
      { scope: 'runs', interrupted: false }, { scope: 'runs', interrupted: 'true' },
      { scope: 'runs', action: ['temporary'] }, { scope: 'runs', action: 'unpin' },
      { scope: 'topics', action: 'cache' },
      { scope: 'topics', interrupted: true },
      { scope: 'runs', runNames: [] }, { scope: 'runs', runNames: [1] },
      { scope: 'runs', runNames: ['../victim'] }, { scope: 'runs', runNames: runId() },
      { scope: 'runs', runNames: Array(2).fill(runId()) }, { scope: 'topics', runNames: [runId()] },
      { scope: 'topics', keepGenerations: -1 }, { scope: 'topics', extra: 'x' },
    ]) {
      assert.equal((await request('/previews', payload)).statusCode, 400, JSON.stringify(payload));
    }

    const alone = await job('/previews', { scope: 'runs', projectId: null });

    assert.equal(alone.rows.length, 1);
    assert.equal(alone.rows[0].path, 'chat-runs/' + path.basename(second.directory));

    const aged = await job('/previews', { scope: 'runs', olderThanMs: day });

    assert.equal(aged.operation.candidates, 1);
    assert.equal(aged.rows[1].reason, 'young');

    await fs.writeFile(path.join(first.directory, 'unrelated'), 'test');

    const runNames = [path.basename(second.directory)];
    const exact = await job('/previews', { scope: 'runs', runNames });

    assert.equal(exact.rows.length, 1);
    assert.equal(exact.rows[0].path, alone.rows[0].path);
    assert.equal(exact.operation.scannedFiles, 0);

    const page = await job('/previews', { scope: 'runs', projectId: 'alpha' });

    assert.equal(page.rows.length, 1);

    const previewId = page.operation.id;
    const ids = [page.rows[0].run.id];
    const choice = {
      previewId,
      action: 'pin',
      ids,
    };
    const plan = (await request('/estimate', choice)).json();

    for (const fields of [
      { ids: ['1'] }, { ids: [] }, { ids: [0] }, { ids: [1, 1] }, { ids: [999] },
      { ids: ids[0] }, { path: 'victim' }, { action: 'typo' }, { action: 'temporary' },
    ]) {
      assert.equal((await request('/estimate', { ...choice, ...fields })).statusCode, 400);
    }

    await assert.rejects(service.confirm(previewId, owner, {
      projectId: 'alpha',
      choice: {
        mode: 'runs',
        action: 'pin',
        runIds: ids,
      },
    }), { code: 'stale-preview' });
    project.revision++;

    const response = await request('/cleanups', { ...choice, confirmation: plan.confirmation });

    assert.equal(response.statusCode, 409);
    await assert.rejects(fs.access(path.join(first.directory, '.keep')), { code: 'ENOENT' });
  });

test('CTL старые темы проходят общую проверку и удаляются только по выбору из свежего снимка',
  linux, async (t) => {
    const { artifacts, job, request, service, owner, project } = await folderApi(t);
    const a = await oldTree(artifacts, 'build-one', 'yarn.lock');
    const b = await oldTree(artifacts, 'build-two');
    const keep = await oldTree(artifacts, 'saved', '.keep');
    const busy = await oldTree(artifacts, 'working', '.git');
    const projectRoot = await oldTree(artifacts, 'repository');
    const chat = await oldTree(artifacts, 'chat-runs');

    project.repos.push({
      key: 'other',
      dir: projectRoot,
      exists: true,
    });

    /**
     * Повторный запуск получает новый идентификатор просмотра. Код выбранной
     * папки можно сравнивать между запусками независимо от порядка строк.
     */
    const review = async () => {
      const view = await job('/previews', {
        scope: 'topics',
        olderThanMs: day,
        keepGenerations: 3,
      });

      assert.equal(view.operation.scope, 'topics');
      assert.equal(view.operation.candidates, 2);

      for (const dir of [keep, busy, projectRoot, chat]) {
        assert.equal(view.rows.find((row) => row.path === path.basename(dir))?.status, 'skipped');
      }

      const first = view.rows.find((row) => row.path === 'build-one');
      const choice = {
        previewId: view.operation.id,
        action: 'remove',
        ids: [first.topicId],
      };

      await assert.rejects(service.confirm(view.operation.id, owner), { code: 'stale-preview' });
      assert.equal((await request('/estimate', { ...choice, action: 'cache' })).statusCode, 400);

      const estimate = (await request('/estimate', choice)).json();

      assert.match(estimate.confirmation, /^[0-9a-f]{64}$/u);

      return {
        ...choice,
        confirmation: estimate.confirmation,
        acceptLoss: true,
      };
    };
    const initial = await review();
    const stable = await review();

    assert.equal(initial.confirmation, stable.confirmation);
    await fs.writeFile(path.join(a, 'yarn.lock'), 'новый файл');
    await fs.utimes(path.join(a, 'yarn.lock'), old, old);

    const changed = await review();

    assert.notEqual(changed.confirmation, initial.confirmation);
    assert.equal((await request('/cleanups', {
      ...changed, confirmation: initial.confirmation,
    })).statusCode, 409);

    const result = await job('/cleanups', changed);

    assert.equal(result.operation.status, 'done');
    assert.equal(result.operation.candidates, 1);
    await assert.rejects(fs.access(a), { code: 'ENOENT' });

    for (const dir of [b, keep, busy, projectRoot, chat]) {
      await fs.access(dir);
    }
  });

test('CTL освобождает свой просмотр при отмене и возобновляет обслуживание', linux, async (t) => {
  const { job, runs, request, artifacts, service, owner } = await folderApi(t);
  const target = await oldTree(artifacts, 'preserve');
  const view = await job('/previews', { scope: 'topics' });
  const previewId = view.operation.id;

  assert.equal((await runs.maintenanceGuard())(target), true);
  assert.equal((await request('/release', { previewId }, 'foreign')).statusCode, 409);
  assert.equal((await request('/release', { previewId })).statusCode, 200);
  assert.equal((await runs.maintenanceGuard())(target), false);
  await assert.rejects(service.page(previewId, 0, owner), { code: 'not-found' });
  await fs.access(target);

  const web = await service.previewJob({ cacheDays: 7 }, owner);

  await finished(service, web, owner);
  assert.equal((await request('/release', { previewId: web })).statusCode, 409);
  assert.equal((await runs.maintenanceGuard())(target), true);
});

test('CTL считает общие блоки старых сборок один раз и сохраняет внешнюю жёсткую ссылку',
  linux, async (t) => {
    const { artifacts, job, request, repo } = await folderApi(t);
    const a = await oldTree(artifacts, 'build-a');
    const b = await oldTree(artifacts, 'build-b');
    const duplicate = path.join(a, 'payload');
    const external = path.join(repo, 'outside');

    await fs.writeFile(duplicate, Buffer.alloc(65536, 1));
    await fs.link(duplicate, path.join(b, 'duplicate'));
    await fs.link(duplicate, path.join(a, 'duplicate'));
    await fs.link(path.join(b, 'payload'), external);
    await fs.utimes(duplicate, old, old);
    await fs.utimes(a, old, old);
    await fs.utimes(b, old, old);
    await oldTree(artifacts, 'saved', 'output.png');

    const view = await job('/previews', { scope: 'topics' });
    const previewId = view.operation.id;
    const ids = view.rows.filter((row) => row.topicId).map((row) => row.topicId);
    const choice = {
      previewId,
      action: 'remove',
      ids,
    };
    const plan = (await request('/estimate', choice)).json();
    const single = (await request('/estimate', { ...choice, ids: ids.slice(0, 1) })).json();

    assert.equal(view.rows.find((row) => row.path === 'saved').reason, 'protected-media');
    assert.equal(ids.length, 2);
    assert.ok(plan.reclaimable >= single.reclaimable + 65536);
    assert.equal(view.operation.bytes, plan.reclaimable);

    const result = await job('/cleanups', {
      ...choice,
      confirmation: plan.confirmation,
      acceptLoss: true,
    });

    assert.equal(result.operation.status, 'done');
    assert.equal(result.operation.bytes, plan.reclaimable);
    assert.equal(await fs.readFile(external, 'utf8'), 'payload');
    await assert.rejects(fs.access(a), { code: 'ENOENT' });
    await assert.rejects(fs.access(b), { code: 'ENOENT' });
  });

/**
 * Новый экземпляр читает запись с finishedAt=null, оставшуюся от прошлого
 * процесса. Только связанный итог хода даёт право на отдельный ручной расчёт.
 */
async function interruptedFixture(t) {
  const box = await fixture(t);
  const previous = new ChatArtifactRuns(path.join(box.options.dataStateDir, 'chat-artifact-runs'),
    box.artifacts);
  const key = 'interrupted-chat';
  const outcomes = new Map();

  box.runs.chatCatalog = async () => [{ id: key, title: 'Разговор' }];
  box.runs.runOutcome = async (chat, id) => chat === key ? outcomes.get(id) : null;

  /**
   * Прежний экземпляр сервиса не вызвал finish(). Новый знает только
   * исходный реестр и переданный через порт итог, как после перезапуска.
   */
  const stale = async (chat = key, layout) => {
    const id = runId();
    const run = await previous.begin(chat, id, 'alpha', layout);
    const data = layout ? path.join(run.directory, 'results', 'item') : path.join(run.directory, 'item');

    await fs.writeFile(data, 'незавершённый ход');
    await fs.utimes(data, old, old);

    if (layout) {
      for (const name of ['tmp', 'cache', 'results']) {
        await fs.utimes(path.join(run.directory, name), old, old);
      }
    }

    await fs.utimes(run.directory, old, old);
    outcomes.set(id, { at: old.getTime(), stamp: 'terminal' });

    return {
      ...run,
      id,
      data,
    };
  };

  const preview = async (overrides = {}) => finished(box.service, await box.service.previewFolders({
    scope: 'runs',
    interrupted: true,
    ...overrides,
  }, 'owner'));

  return {
    ...box,
    stale,
    outcomes,
    key,
    preview,
  };
}

test('оборванные запуски требуют явного режима, итога своего чата и остывшего дерева', linux, async (t) => {
  const { stale, outcomes, runs, service, key, preview } = await interruptedFixture(t);
  const wanted = await stale();
  const unknown = await stale();
  const fresh = await stale();
  const recent = await stale();
  const pinned = await stale();
  const wrongOwner = await stale('different');
  const current = await runs.begin(key, runId(), 'alpha');
  const completed = await runs.begin(key, runId(), 'alpha');

  outcomes.delete(unknown.id);
  outcomes.set(recent.id, { at: Date.now(), stamp: 'recent' });
  outcomes.set(path.basename(current.directory), { at: old.getTime(), stamp: 'premature' });
  await fs.utimes(current.directory, old, old);
  await fs.writeFile(fresh.data, 'свежее изменение');
  await fs.writeFile(path.join(pinned.directory, '.keep'), '');
  await completed.finish(old.getTime());

  const ordinary = await grouped(service);

  assert.equal(ordinary.rows.find((row) => row.path.endsWith(wanted.id)).reason, 'unfinished');
  assert.equal(ordinary.rows.filter((row) => row.run).length, 1);

  const page = await preview();
  const find = (item) => page.rows.find((row) => row.path.endsWith(path.basename(item.directory)));

  assert.equal(page.operation.status, 'done');
  assert.equal(page.operation.interrupted, true);
  assert.equal(page.rows.filter((row) => row.run).length, 1);
  assert.equal(find(completed), undefined);
  assert.equal(find(current).reason, 'active');
  assert.equal(find(unknown).reason, 'unfinished');
  assert.equal(find(wrongOwner).reason, 'unfinished');
  assert.equal(find(fresh).reason, 'young');
  assert.equal(find(recent).reason, 'young');
  assert.equal(find(pinned).reason, 'pinned');
  assert.equal(find(wanted).run.finishedAt, null);
  assert.equal(find(wanted).run.outcomeAt, old.getTime());
  assert.deepEqual(find(wanted).run.actions, ['remove']);
  await fs.access(wanted.data);

  const choice = {
    previewId: page.operation.id,
    ids: [find(wanted).run.id],
    action: 'remove',
  };


  await assert.rejects(service.estimateSelection({ ...choice, action: 'pin' }, 'owner'));

  const { confirmation } = await service.estimateSelection(choice, 'owner');
  const submit = (acceptLoss) => service.confirm(choice.previewId, 'owner', undefined, {
    ...choice,
    acceptLoss,
    confirmation,
  });

  await assert.rejects(submit(false), { code: 'confirm-loss' });

  const result = await finished(service, await submit(true));

  assert.equal(result.operation.interrupted, true);
  assert.equal(result.rows[0].status, 'deleted');
  await assert.rejects(fs.access(wanted.directory), { code: 'ENOENT' });

  for (const item of [current, completed, fresh, recent, unknown, pinned, wrongOwner]) {
    await fs.access(item.directory);
  }

  await current.finish();
});

test('прерванный запуск повторно сверяется с историей и реестром при подтверждении', linux, async (t) => {
  const { stale, outcomes, service, runs } = await interruptedFixture(t);
  const replaced = await stale();
  const forgotten = await stale();
  const completed = await stale();
  const changed = await stale();

  const page = await finished(service, await service.previewJob(
    { runDays: null }, 'owner', 'alpha', false, true, true,
  ));

  assert.equal(page.operation.interrupted, true);
  assert.equal(page.rows.filter((row) => row.run).length, 4);
  outcomes.set(replaced.id, { at: old.getTime(), stamp: 'replaced' });
  outcomes.delete(forgotten.id);
  await completed.finish(old.getTime());
  await fs.writeFile(changed.data, 'новый результат');

  const result = await finished(service, await approve(service, page, folderChoice(page, 'remove')));

  assert.equal(result.operation.skipped, 4);

  for (const item of [replaced, forgotten, completed, changed]) {
    await fs.access(item.data);
  }

  runs.runOutcome = undefined;

  const again = await finished(service, await service.previewFolders({
    scope: 'runs', interrupted: true,
  }, 'owner'));

  assert.equal(again.operation.candidates, 0);
});

test('режим прерванных ходов не допускает обычные темы, общий кэш и пофайловое удаление', linux,
  async (t) => {
    const { service } = await fixture(t);

    for (const rules of [
      { scope: 'topics' }, { scope: 'runs', olderThanMs: 1000 },
      { scope: 'runs', runNames: ['cache-' + 'b'.repeat(64)] },
      { scope: 'runs', runNames: 'bad' },
    ]) {
      await assert.rejects(service.previewFolders({ ...rules, interrupted: true }, 'owner'),
        { code: 'invalid-selection' });
    }

    await assert.rejects(service.previewJob({ runDays: null }, 'owner', 'alpha', false, false, true),
      { code: 'invalid-selection' });
  });

test('ручное удаление снимает 0555 в карантине только с каталогов владельца', linux, async (t) => {
  const { stale, request, job, repo } = await folderApi(t, interruptedFixture, '/projects/alpha');
  const run = await stale();
  const mod = path.join(run.directory, 'pkg', 'mod');
  const dep = path.join(mod, 'dependency@v1.0.0');
  const outside = path.join(repo, 'outside');

  await fs.mkdir(dep, { recursive: true });
  await fs.writeFile(outside, 'вне артефактов');
  await fs.chmod(outside, 0o444);
  await fs.link(outside, path.join(dep, 'file'));
  await fs.symlink(repo, path.join(dep, 'link'));
  await fs.utimes(outside, old, old);
  await fs.lutimes(path.join(dep, 'link'), old, old);

  for (const dir of [dep, mod, path.dirname(mod), run.directory]) {
    await fs.utimes(dir, old, old);
  }

  await fs.chmod(dep, 0o555);
  await fs.chmod(mod, 0o555);

  try {
    const settings = (await request('')).json();
    const page = await job('/previews', { grouped: true, interrupted: true });

    assert.equal(settings.interruptedRuns, true);
    assert.equal(page.operation.interrupted, true);
    assert.equal(page.operation.candidates, 1);
    assert.equal((await fs.stat(mod)).mode & 0o777, 0o555);
    assert.equal((await fs.stat(dep)).mode & 0o777, 0o555);

    const choice = { previewId: page.operation.id, ...folderChoice(page, 'remove') };
    const estimate = await request('/estimate', choice);

    assert.equal(estimate.statusCode, 200);
    assert.equal((await request('/cleanups', { ...choice, acceptLoss: false })).statusCode, 409);

    const result = await job('/cleanups', choice);

    assert.equal(result.operation.interrupted, true);
    assert.equal(result.rows[0].status, 'deleted');
    await assert.rejects(fs.access(run.directory), { code: 'ENOENT' });
    assert.equal(await fs.readFile(outside, 'utf8'), 'вне артефактов');
    assert.equal((await fs.stat(outside)).mode & 0o777, 0o444);
  } finally {
    await fs.chmod(mod, 0o755).catch(() => {});
    await fs.chmod(dep, 0o755).catch(() => {});
  }
});

test('при отказе на вложенном каталоге права 0555 у родителя восстанавливаются', linux, async (t) => {
  const { artifacts } = await fixture(t);
  const root = path.join(artifacts, 'quarantine');
  const dep = path.join(root, 'pkg');

  await fs.mkdir(dep, { recursive: true });
  await fs.writeFile(path.join(dep, 'file'), 'data');
  await fs.chmod(root, 0o555);

  const fd = await fs.open(root, 'r');

  try {
    const mount = await storageMount(fd);
    const proof = new Map();
    const snapshot = await scanStorageFolder(root, {
      mount,
      proof,
      signal: new AbortController().signal,
      managed: false,
      sharedCache: false,
    });

    proof.delete((await fs.stat(dep)).ino);
    await assert.rejects(eraseStorageFolder(root, snapshot.root, mount, proof, new Map(), {
      allowOwnerWrite: true,
    }), { reason: 'changed' });
    assert.equal((await fd.stat()).mode & 0o777, 0o555);
    await fs.access(path.join(dep, 'file'));
  } finally {
    await fd.chmod(0o755);
    await fd.close();
  }
});

test('конфликт владельцев и позднее завершение сохраняют прерванные папки', linux, async (t) => {
  const { stale, outcomes, runs, service, key, options } = await interruptedFixture(t);
  const duplicate = await stale();
  const late = await stale();
  const index = path.join(options.dataStateDir, 'chat-artifact-runs');
  const name = duplicate.id + '.json';
  const record = JSON.parse(await fs.readFile(path.join(index, sha256(key), name), 'utf8'));
  const other = path.join(index, sha256('other'));

  await fs.mkdir(other);
  await fs.writeFile(path.join(other, name), JSON.stringify({ ...record, finishedAt: old.getTime() }));

  const settings = await service.projectSettings('alpha');
  const page = await finished(service, await service.previewJob(
    { runDays: null }, 'owner', 'alpha', false, true, true,
  ));

  assert.ok(settings.interruptedRuns);
  assert.equal(page.operation.candidates, 1);
  assert.equal(page.rows.find((row) => row.path.endsWith(duplicate.id)).reason, 'unregistered');
  runs.runOutcome = async (_chat, id) => {
    await late.finish();

    return outcomes.get(id);
  };

  const result = await finished(service, await approve(service, page, folderChoice(page, 'remove')));

  assert.equal(result.rows[0].reason, 'changed');
  assert.equal(result.operation.bytes, 0);
  await fs.access(duplicate.data);
  await fs.access(late.data);
});

test('настройки машины сохраняют политику, резерв и выбранные квоты одной ревизией', linux, async (t) => {
  const { request, runs, options, service, artifacts } = await folderApi(t, fixture, '/settings');
  const get = await request('');

  assert.equal(get.statusCode, 200);
  assert.equal((await request('', null, '')).statusCode, 403);

  const first = get.json();

  assert.equal(first.policy.interruptedEnabled, false);
  assert.equal(first.policy.interruptedDays, 7);
  assert.equal(first.maxRunGiB, 0);
  assert.equal(first.projects[0].title, 'Первый проект');
  assert.equal(first.projects[0].runGiB, 0);

  const update = {
    revision: first.revision,
    reserveGiB: 0,
    maxRunGiB: 2,
    policy: {
      ...first.policy,
      freeGiB: 0,
      interruptedEnabled: true,
    },
    projects: [{
      id: 'alpha',
      projectGiB: 8,
      runGiB: 1,
    }],
  };

  for (const patch of [
    { maxRunGiB: '2' }, { danger: true }, { revision: -1 }, { reserveGiB: 1.2 },
    { policy: { ...update.policy, interruptedDays: 0 } },
    { policy: { ...update.policy, interruptedEnabled: 'true' } },
    { policy: { ...update.policy, lowGiB: 81 } },
    { projects: [{ ...update.projects[0], id: 'unknown' }] },
    { projects: [{ ...update.projects[0], title: 'подмена' }] },
    { projects: [{ ...update.projects[0], runGiB: 9 }] },
    { projects: [{ ...update.projects[0], projectGiB: '10' }] },
    { projects: [...update.projects, ...update.projects] },
  ]) {
    const bad = await request('', { ...update, ...patch });

    assert.equal(bad.statusCode, 400, bad.body);
  }

  assert.equal((await request('', update, '')).statusCode, 403);

  const saved = await request('', update);

  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(saved.json().revision, first.revision + 1);
  assert.equal((await request('', update)).statusCode, 409);

  const reloaded = new ChatArtifactRuns(path.join(options.dataStateDir, 'chat-artifact-runs'), artifacts);

  assert.deepEqual(await reloaded.budget.policy(), update.policy);
  assert.equal((await reloaded.budget.settings('alpha', '')).limits.projectGiB, 8);

  const current = await service.projectSettings('alpha');
  const { interruptedEnabled, interruptedDays, ...legacy } = current.limits.policy;

  await service.projectSettings('alpha', { ...current.limits, policy: { ...legacy, resultDays: 60 } });
  assert.equal((await runs.budget.policy()).interruptedEnabled, true);
  assert.equal((await request('')).json().maxRunGiB, 2);
  assert.equal((await request('', { ...update, revision: saved.json().revision })).statusCode, 409);
});

test('выбор прерванных по сроку отключён до подтверждения и проверяет итог второй раз',
  linux, async (t) => {
    const { runs, stale, service, outcomes } = await interruptedFixture(t);
    const wanted = await stale();
    const unknown = await stale();
    const young = await stale();
    const freshFile = await stale();
    const pinned = await stale();
    const changed = await stale();

    outcomes.delete(unknown.id);
    outcomes.get(young.id).at = Date.now() - 3 * 86400000;
    await fs.writeFile(freshFile.data, 'добавлено недавно');
    await fs.writeFile(path.join(pinned.directory, '.keep'), '');

    await runs.sweep(Date.now() + 200 * 86400000);
    await fs.access(wanted.data);
    await setPolicy(service, {
      interruptedEnabled: true,
      interruptedDays: 7,
      enabled: false,
    });
    await runs.sweep();
    await fs.access(wanted.data);
    await setPolicy(service, { enabled: true, freeGiB: 1000000 });

    const verify = runs.runOutcome;
    let checks = 0;

    runs.runOutcome = async (chat, id) => {
      if (id === changed.id && ++checks > 1) {
        return null;
      }

      return verify(chat, id);
    };
    await runs.sweep();

    assert.equal(checks, 2);
    assert.equal(runs.maintenance.interruptedCleaned, 1);
    await assert.rejects(fs.access(wanted.data), { code: 'ENOENT' });

    for (const run of [unknown, young, freshFile, pinned, changed]) {
      await fs.access(run.data);
    }
  });

test('отключение уборки прерванных во время обхода оставляет результат на месте',
  linux, async (t) => {
    const { runs, stale, service, key } = await interruptedFixture(t);
    const run = await stale(key, managed);
    const verify = runs.runOutcome;
    let checks = 0;

    await setPolicy(service, { interruptedEnabled: true });
    runs.runOutcome = async (chat, id) => {
      if (id === run.id && ++checks === 2) {
        await setPolicy(service, { interruptedEnabled: false });
      }

      return verify(chat, id);
    };

    await runs.sweep();
    assert.equal(checks, 2);
    assert.equal(runs.maintenance.interruptedCleaned, 0);
    await fs.access(run.data);

    await setPolicy(service, { interruptedEnabled: true, interruptedDays: 30 });
    await runs.sweep();
    await fs.access(run.data);

    await setPolicy(service, { interruptedDays: 7 });
    await runs.sweep();
    assert.equal(runs.maintenance.interruptedCleaned, 1);
    await assert.rejects(fs.access(run.data), { code: 'ENOENT' });
  });

test('замер категорий учитывает общий кэш, папки без проекта и неизвестные имена один раз',
  linux, async (t) => {
    const { runs, service } = await fixture(t);
    const first = await runs.begin('first', runId(), null, managed);
    const second = await runs.begin('second', runId(), 'alpha', managed);
    const third = await runs.begin('legacy', runId(), 'alpha');
    const local = path.join(first.directory, 'tmp', 'value');
    const result = path.join(second.directory, 'results', 'value');

    await fs.mkdir(path.join(third.directory, 'tmp'));
    await fs.writeFile(path.join(third.directory, 'tmp', 'old'), Buffer.alloc(65536));
    await fs.writeFile(local, Buffer.alloc(8192));
    await fs.writeFile(result, Buffer.alloc(16384));
    await fs.link(result, path.join(second.directory, 'results', 'copy'));
    await fs.writeFile(path.join(second.cache, 'file'), Buffer.alloc(32768));
    await Promise.all([first.finish(), second.finish(), third.finish()]);

    await finished(service, await service.inventoryJob('owner'));

    const { inventory } = await service.summary('owner');
    const { parts } = inventory;
    const total = inventory.areas.find(area => area.kind === 'artifacts').bytes;

    assert.equal(Object.values(parts).reduce((a, b) => a + b), total);
    assert.ok(parts.results >= 16384 && parts.results < 32768);
    assert.ok(parts.temporary >= 8192 && parts.temporary < 65536);
    assert.ok(parts.cache >= 32768);
    assert.ok(parts.other >= 65536);
  });

test('расчёт категории пропускает закреплённый запуск до чтения недоступной копии',
  { skip: process.platform !== 'linux' || process.getuid() === 0 }, async (t) => {
    const { runs, service, job, request } = await folderApi(t);
    const run = await runs.begin('backup', runId(), null, managed);
    const marker = path.join(run.directory, '.keep');
    const backup = path.join(run.directory, 'results', 'backup');
    const tmp = path.join(run.directory, 'tmp');

    await fs.mkdir(backup, { mode: 0 });
    await fs.writeFile(marker, '');
    await fs.writeFile(path.join(tmp, 'work'), 'сохранить');
    await run.finish(Date.now() - 2 * day);

    try {
      await setPolicy(service, { resultDays: 1 });
      assert.equal(await runs.sweep(), 0);
      assert.equal(runs.maintenance.skipped, 1);

      for (const action of ['temporary', 'cache', 'remove']) {
        const page = await job('/previews', {
          scope: 'runs',
          action,
          olderThanMs: day,
        });
        const category = action === 'remove' ? 'completed' : action;
        const response = await request('/plan', { previewId: page.operation.id, category });

        assert.equal(page.operation.status, 'done');
        assert.equal(page.operation.scannedFiles ?? 0, 0);
        assert.equal(page.rows[0].reason, 'pinned');
        assert.deepEqual(response.json().ids, []);
      }

      await fs.access(marker);
      await fs.unlink(marker);

      const temporary = await job('/previews', { scope: 'runs', action: 'temporary' });

      assert.equal(temporary.operation.status, 'done');
      assert.equal(temporary.rows[0].run.files, 1);

      const full = await job('/previews', { scope: 'runs', action: 'remove' });

      assert.equal(full.operation.status, 'partial');
      assert.equal(full.rows[0].reason, 'io-error');

      await fs.chmod(tmp, 0);

      const partial = await job('/previews', { scope: 'runs', action: 'temporary' });

      assert.equal(partial.operation.status, 'partial');
      assert.equal(partial.rows[0].reason, 'io-error');
    } finally {
      await fs.chmod(tmp, 0o700);
      await fs.chmod(backup, 0o700);
    }
  });

test('снимок одной категории ограничивает обход, оценку и повторную проверку под блокировкой',
  linux, async (t) => {
    const { runs, job, request } = await folderApi(t);

    for (const action of ['temporary', 'cache']) {
      const run = await runs.begin('split', runId(), null, managed);
      const target = path.join(run.directory, action === 'temporary' ? 'tmp' : 'cache');
      const sibling = path.join(run.directory, action === 'temporary' ? 'cache' : 'tmp');
      const result = path.join(run.directory, 'results', 'data');
      const name = path.basename(run.directory);

      await fs.writeFile(result, 'результат');
      await fs.writeFile(path.join(sibling, 'data'), 'соседняя категория');
      await fs.link(result, path.join(target, 'link'));
      await fs.writeFile(path.join(target, 'work'), 'удалить');
      await run.finish(Date.now() - 2 * day);

      const filter = {
        scope: 'runs',
        action,
        olderThanMs: day,
        runNames: [name],
      };
      const page = await job('/previews', filter);
      const previewId = page.operation.id;
      const plan = (await request('/plan', { previewId, category: action })).json();

      assert.equal(page.operation.action, action);
      assert.deepEqual(page.rows[0].run.actions, [action]);
      assert.equal(page.rows[0].run.files, 2);
      assert.equal(plan.files, 2);
      assert.ok(plan.reclaimable < plan.occupied);
      assert.equal((await request('/plan', { previewId, category: 'completed' })).statusCode, 400);

      const choice = {
        previewId,
        ids: plan.ids,
        action: 'remove',
      };
      const wrong = {
        ...choice,
        confirmation: plan.confirmation,
        acceptLoss: true,
      };

      assert.equal((await request('/estimate', choice)).statusCode, 400);
      assert.equal((await request('/cleanups', wrong)).statusCode, 400);
      await fs.writeFile(path.join(sibling, 'added'), 'добавлено после расчёта');

      const cleaned = await job('/cleanups', { ...wrong, action });

      assert.equal(cleaned.operation.status, 'done');
      await assert.rejects(fs.access(target), { code: 'ENOENT' });
      assert.equal(await fs.readFile(result, 'utf8'), 'результат');
      await fs.access(path.join(sibling, 'added'));
    }
  });

test('снимок tmp учитывает блокировки и повторно проверяет закрепление перед удалением',
  linux, async (t) => {
    const { runs, job, request } = await folderApi(t);
    const run = await runs.begin('guard', runId(), null, managed);
    const tmp = path.join(run.directory, 'tmp');
    const work = path.join(tmp, 'work');
    const marker = path.join(run.directory, '.keep');
    const filter = { scope: 'runs', action: 'temporary' };

    await fs.writeFile(work, 'временный файл');
    await run.finish();

    for (const lock of ['.locks/package', 'tmp/task.lock']) {
      const directory = path.join(run.directory, lock);

      await fs.mkdir(directory, { recursive: true });
      assert.equal((await job('/previews', filter)).rows[0].reason, 'lock-unknown');
      await fs.rmdir(directory);
    }

    const page = await job('/previews', filter);
    const selection = { previewId: page.operation.id, category: 'temporary' };
    const { ids, confirmation } = (await request('/plan', selection)).json();

    await fs.writeFile(marker, '');

    const result = await job('/cleanups', {
      previewId: selection.previewId,
      action: 'temporary',
      ids,
      confirmation,
      acceptLoss: true,
    });

    assert.equal(result.rows[0].reason, 'pinned');
    await fs.access(work);
    await fs.access(marker);
  });

test('план окна учитывает только выбранную категорию, проверяет владельца и код как ctl',
  linux, async (t) => {
    const { runs, job, request, stale } = await folderApi(t, interruptedFixture);
    const run = await runs.begin('work', runId(), null, managed);
    const pinned = await runs.begin('work', runId(), 'alpha', managed);
    const linked = await runs.begin('shared', runId(), 'alpha', managed);
    const oldRun = await stale();

    for (const entry of [run, pinned, linked]) {
      await fs.writeFile(path.join(entry.directory, 'tmp', 'value'), 'временный файл');
      await fs.writeFile(path.join(entry.directory, 'results', 'value'), 'готовый файл');
    }

    await fs.writeFile(path.join(pinned.directory, '.keep'), '');
    await run.finish();
    await pinned.finish();
    linked.protectLinks(path.join(linked.directory, 'tmp', 'value'));
    await linked.finish();

    const preview = await job('/previews', { scope: 'runs' });
    const previewId = preview.operation.id;
    const selection = { previewId, category: 'temporary' };
    const plan = (await request('/plan', selection)).json();

    assert.equal((await request('/plan', selection, 'foreign')).statusCode, 409);
    assert.equal((await request('/plan', { ...selection, category: 'interrupted' })).statusCode, 400);
    assert.equal((await request('/plan', { ...selection, category: 'remove' })).statusCode, 400);
    assert.equal((await request('/plan', { ...selection, category: ['temporary'] })).statusCode, 400);
    assert.deepEqual((await request('/plan', { ...selection, category: 'cache' })).json().ids, []);
    assert.equal(plan.ids.length, 1);
    assert.equal(plan.files, 1);

    const choice = {
      previewId,
      action: plan.action,
      ids: plan.ids,
    };
    const estimate = (await request('/estimate', choice)).json();

    assert.equal(plan.confirmation, estimate.confirmation);
    assert.equal(plan.reclaimable, estimate.reclaimable);

    const confirmed = { ...choice, confirmation: plan.confirmation };

    assert.equal((await request('/cleanups', confirmed)).statusCode, 409);

    await job('/cleanups', { ...confirmed, acceptLoss: true });
    await assert.rejects(fs.access(path.join(run.directory, 'tmp')), { code: 'ENOENT' });
    await fs.access(path.join(run.directory, 'results', 'value'));
    await fs.access(path.join(pinned.directory, 'tmp', 'value'));
    await fs.access(path.join(linked.directory, 'tmp', 'value'));
    await fs.access(oldRun.data);

    const next = await job('/previews', { scope: 'runs', interrupted: true });
    const interrupted = { previewId: next.operation.id, category: 'interrupted' };
    const second = (await request('/plan', interrupted)).json();

    assert.equal(second.ids.length, 1);
    assert.equal(second.action, 'remove');
    assert.equal((await request('/plan', { ...interrupted, category: 'cache' })).statusCode, 400);
    await request('/release', { previewId: interrupted.previewId });
    assert.equal((await request('/plan', interrupted)).statusCode, 409);
    await fs.access(oldRun.data);
  });

test('окно удаляет с результатами только незакреплённые завершённые запуски старше срока',
  linux, async (t) => {
    const { runs, job, request } = await folderApi(t);
    const target = await runs.begin('work', runId(), null, managed);
    const pinned = await runs.begin('work', runId(), 'alpha', managed);
    const recent = await runs.begin('work', runId(), 'alpha', managed);
    const active = await runs.begin('active', runId(), null, managed);
    const result = path.join(target.directory, 'results', 'value');

    await fs.writeFile(result, 'результат');
    await fs.writeFile(path.join(pinned.directory, '.keep'), '');
    await target.finish(Date.now() - 31 * day);
    await pinned.finish(Date.now() - 31 * day);
    await recent.finish(Date.now() - 29 * day);

    for (const olderThanMs of [undefined, day - 1, 3651 * day]) {
      const { operation } = await job('/previews', { scope: 'runs', olderThanMs });
      const invalid = await request('/plan', { previewId: operation.id, category: 'completed' });

      assert.equal(invalid.statusCode, 400);
    }

    const preview = await job('/previews', { scope: 'runs', olderThanMs: 30 * day });
    const previewId = preview.operation.id;
    const plan = (await request('/plan', { previewId, category: 'completed' })).json();
    const expected = preview.rows.find(row => row.path.endsWith(path.basename(target.directory)));

    assert.equal(plan.action, 'remove');
    assert.deepEqual(plan.ids, [expected.run.id]);

    const choice = {
      previewId,
      action: plan.action,
      ids: plan.ids,
      confirmation: plan.confirmation,
    };

    assert.equal((await request('/cleanups', choice)).statusCode, 409);
    await fs.access(result);

    const cleaned = await job('/cleanups', { ...choice, acceptLoss: true });

    assert.equal(cleaned.operation.olderThanMs, 30 * day);
    await assert.rejects(fs.access(target.directory), { code: 'ENOENT' });
    await fs.access(pinned.directory);
    await fs.access(recent.directory);
    await fs.access(active.directory);
    await active.finish();
  });

test('общий лимит резервирует место для хода без проекта и учитывает более строгую квоту',
  linux, async (t) => {
    const { runs, service } = await fixture(t);
    const gib = 1024 ** 3;

    t.mock.method(fs, 'statfs', async () => ({
      blocks: 40,
      bavail: 12,
      bsize: gib,
    }));

    const current = await service.machineSettings();

    await service.machineSettings({
      revision: current.revision,
      reserveGiB: 5,
      maxRunGiB: 4,
      policy: current.policy,
      projects: [{
        id: 'alpha',
        projectGiB: 3,
        runGiB: 2,
      }],
    });

    const free = await runs.begin('no-project', runId(), null, managed);

    assert.equal((await service.projectSettings('alpha')).reservedBytes, 4 * gib);
    await assert.rejects(runs.begin('other', runId(), null, managed), { code: 'disk-reserve' });

    const limited = await runs.begin('lower-limit', runId(), 'alpha', managed);

    assert.equal(limited.cache, path.join(limited.directory, 'cache'));
    assert.equal((await service.projectSettings('alpha')).reservedBytes, 6 * gib);
    await free.finish();
    await limited.finish();

    const project = await service.projectSettings('alpha');

    await service.projectSettings('alpha', { ...project.limits, runGiB: 0 });

    const full = await runs.begin('lower-quota', runId(), 'alpha', managed);

    const remaining = (await service.projectSettings('alpha')).reservedBytes;

    assert.ok(remaining > 2 * gib && remaining <= 3 * gib);
    await assert.rejects(runs.begin('concurrent', runId(), 'alpha'), { code: 'project-limit' });
    await full.finish();

    await service.projectSettings('alpha', {
      ...project.limits,
      revision: project.limits.revision + 1,
      projectGiB: 12,
      runGiB: 6,
    });

    const upper = await runs.begin('machine-limit', runId(), 'alpha', managed);

    assert.equal((await service.projectSettings('alpha')).reservedBytes, 4 * gib);
    await upper.finish();
    assert.equal((await service.projectSettings('alpha')).reservedBytes, 0);
  });

test('старый файл квот читается без перезаписи, сохранение машины оставляет архивные проекты',
  linux, async (t) => {
    const { options, service, runs } = await fixture(t);
    const directory = path.join(options.dataStateDir, 'storage-cleanup');
    const file = path.join(directory, 'limits.json');
    const previous = {
      revision: 12,
      reserveGiB: 1,
      policy: {
        enabled: true,
        temporaryHours: 9,
        resultDays: 33,
        highGiB: 40,
        lowGiB: 23,
        freeGiB: 0,
        warnGiB: 8,
      },
      projects: { archived: { projectGiB: 6, runGiB: 2 } },
    };

    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(file, JSON.stringify(previous));

    const before = await service.machineSettings();

    assert.equal(before.maxRunGiB, 0);
    assert.equal(before.policy.interruptedEnabled, false);
    assert.equal(before.policy.interruptedDays, 7);
    assert.equal(before.policy.temporaryHours, 9);
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), previous);

    await service.machineSettings({
      revision: before.revision,
      reserveGiB: 2,
      maxRunGiB: 1,
      policy: before.policy,
      projects: [],
    });
    assert.equal((await runs.budget.settings('archived', '')).limits.projectGiB, 6);
    assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')).projects, previous.projects);
  });

test('замер без доступа к реестру сохраняет общий объём и отмечает неполную разбивку', linux, async (t) => {
  const { runs, service } = await fixture(t);
  const a = await runs.begin('work', runId(), 'alpha', managed);

  await fs.writeFile(path.join(a.directory, 'tmp', 'data'), Buffer.alloc(8192, 1));
  await a.finish();
  t.mock.method(runs, 'inventoryParts', async () => {
    throw new Error('закрыт реестр');
  });
  await finished(service, await service.inventoryJob('owner'));

  const { inventory } = await service.summary('owner');
  const area = inventory.areas.find((entry) => entry.kind === 'artifacts');

  assert.ok(area.partial);
  assert.ok(area.bytes >= 8192);
  assert.equal(area.bytes, inventory.parts.other);
  assert.ok(inventory.projects.some((project) => project.id === 'alpha' && project.bytes >= 8192));
});
