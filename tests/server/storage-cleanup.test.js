import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
async function finished(service, id, owner = 'owner') {
  for (let attempt = 0; attempt < 250; attempt++) {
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
