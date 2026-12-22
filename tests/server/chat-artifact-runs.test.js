import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import {
  CHAT_ARTIFACT_RETENTION_MS, ChatArtifactRuns,
} from '../../server/src/lib/chat/artifactRuns.ts';
import { DocumentReader } from '../../server/src/lib/documents/reader.ts';
import { StorageBudgetError } from '../../server/src/lib/storageBudget.ts';
import { cleanupArtifacts } from '../../shared/node/artifactsCleanup.ts';
import { acquireDirectoryLock } from '../../shared/node/directoryLock.ts';
import { CHAT_IMAGE_FIXTURES } from '../fixtures/chatImages.mjs';
import {
  chatAppFixture,
  controlledExecutor,
  saveChat,
  seedChatFile,
  TEST_MODEL_REF,
  turnBody,
  waitFor,
} from './helpers/chat-turns.js';

const linux = { skip: process.platform !== 'linux' };
const runId = () => `run-${randomUUID()}`;

test('ограничения резервируют место только один раз и переживают перезапуск', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-limits-'));
  const index = path.join(root, 'index');
  const artifacts = path.join(root, 'artifacts');
  const runs = new ChatArtifactRuns(index, artifacts);
  const limits = {
    reserveGiB: 10,
    projectGiB: 12,
    runGiB: 5,
    revision: 0,
  };
  let free = 17;

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  t.mock.method(fs, 'statfs', async () => ({
    blocks: 40,
    bavail: free,
    bsize: 1024 ** 3,
  }));

  const saved = await runs.budget.save('project', 'Проект', limits);

  assert.equal(saved.limits.revision, 1);
  await assert.rejects(runs.budget.save('project', 'Проект', {
    ...limits,
    revision: 1,
    runGiB: 13,
  }), { code: 'invalid-limits' });
  await assert.rejects(runs.budget.save('project', 'Проект', limits), { code: 'stale-limits' });

  const restarted = new ChatArtifactRuns(index, artifacts);

  assert.deepEqual((await restarted.budget.settings('project', 'Проект')).limits, saved.limits);
  assert.equal((await runs.budget.settings('other', 'Другой')).limits.projectGiB, 0);

  const [first, second] = await Promise.allSettled([
    runs.begin('first', runId(), 'project'), runs.begin('second', runId(), 'project'),
  ]);
  const completed = [first, second].find((item) => item.status === 'fulfilled');
  const refused = [first, second].find((item) => item.status === 'rejected');

  assert.equal(refused.reason.code, 'disk-reserve');
  assert.equal((await runs.budget.settings('project', 'Проект')).reservedBytes, 5 * 1024 ** 3);
  free = 40;

  const next = await runs.begin('next', runId(), 'project');

  await assert.rejects(runs.begin('excess', runId(), 'project'), { code: 'project-limit' });
  await next.finish();
  await completed.value.finish();
  assert.equal((await runs.budget.settings('project', 'Проект')).reservedBytes, 0);
  free = 10;
  await assert.rejects(runs.begin('without-project', runId(), null), { code: 'disk-reserve' });
});

test('ошибка создания папки сохраняет EACCES и освобождает резерв запуска', {
  skip: linux.skip || (process.getuid?.() === 0 && 'Для EACCES нужны права обычного пользователя'),
}, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-mkdir-'));
  const artifacts = path.join(root, 'artifacts');
  const runs = new ChatArtifactRuns(path.join(root, 'index'), artifacts);
  const project = 'alpha';
  const projectRoot = path.join(artifacts, 'chat-runs', 'projects', project);

  await fs.mkdir(projectRoot, { recursive: true });
  t.after(async () => {
    await fs.chmod(projectRoot, 0o700);
    await fs.rm(root, { recursive: true, force: true });
  });

  const stat = await fs.statfs(root);

  t.mock.method(fs, 'statfs', async () => ({
    ...stat,
    blocks: 40,
    bavail: 30,
    bsize: 1024 ** 3,
  }));
  await fs.chmod(projectRoot, 0o500);

  // Ненулевой лимит запуска позволяет обнаружить утечку резерва в настройках.
  for (const [revision, runGiB] of [0, 1].entries()) {
    await runs.budget.save(project, 'Проект', {
      reserveGiB: 10,
      projectGiB: 0,
      runGiB,
      revision,
    });

    await assert.rejects(runs.begin('chat', runId(), project), (error) => {
      assert.equal(error.code, 'EACCES');
      assert.ok(!(error instanceof StorageBudgetError));

      return true;
    });
    assert.equal((await runs.budget.settings(project, 'Проект')).reservedBytes, 0);
  }
});

test('опрос диска во время хода действует только при положительном резерве', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-zero-reserve-'));
  const artifacts = path.join(root, 'artifacts');
  const runs = new ChatArtifactRuns(path.join(root, 'index'), artifacts);
  const active = [];

  t.after(async () => {
    try {
      await Promise.all(active.map((run) => run.finish()));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  const stat = await fs.statfs(root);
  let free = 30;

  t.mock.method(fs, 'statfs', async () => ({
    ...stat,
    blocks: 40,
    bavail: free,
    bsize: 1024 ** 3,
  }));
  await runs.budget.save('alpha', 'Альфа', {
    reserveGiB: 0,
    projectGiB: 0,
    runGiB: 1,
    revision: 0,
  });

  const a = await runs.begin('one', runId(), 'alpha');

  active.push(a);

  const b = await runs.begin('two', runId(), 'beta');
  let problem;

  active.push(b);
  b.watch((error) => {
    problem = error;
  });
  free = 0;
  await delay(1200);
  assert.equal(problem, undefined);

  free = 30;
  await runs.budget.save('gamma', 'Гамма', {
    reserveGiB: 10,
    projectGiB: 0,
    runGiB: 0,
    revision: 1,
  });

  const c = await runs.begin('three', runId(), 'gamma');

  active.push(c);
  c.watch((error) => {
    problem = error;
  });
  free = 9;
  await waitFor(() => problem);
  assert.equal(problem.code, 'disk-reserve');
});

test('повреждённые настройки бюджета не отключают ограничения', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-invalid-limits-'));
  const state = path.join(root, 'state');
  const limits = path.join(state, 'storage-cleanup');
  const runs = new ChatArtifactRuns(path.join(state, 'chat-artifact-runs'), path.join(root, 'artifacts'));

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(limits, { recursive: true });
  await fs.writeFile(path.join(limits, 'limits.json'), '{');
  await assert.rejects(runs.budget.settings('alpha', 'Альфа'), {
    name: 'Error',
    code: 'budget-unavailable',
  });
});

test('исчерпание места во время записи останавливает ход и сохраняет файлы', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-stop-'));
  const state = path.join(root, 'state');
  const artifacts = path.join(root, 'artifacts');
  const runs = new ChatArtifactRuns(path.join(state, 'chat-artifact-runs'), artifacts);
  const control = controlledExecutor();
  let free = 20;

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  t.mock.method(fs, 'statfs', async () => ({
    blocks: 40,
    bavail: free,
    bsize: 1024 ** 3,
  }));
  await runs.budget.save('alpha', 'Проект', {
    revision: 0,
    reserveGiB: 10,
    projectGiB: 0,
    runGiB: 0,
  });
  control.executor.workdir = { switch: 'resume', roots: 'multi' };

  const { app, events } = await chatAppFixture(t, {
    root,
    executor: control.executor,
    configOverrides: { dataStateDir: state },
    syntheticPorts: { artifactRuns: runs },
  });
  const id = 'disk-stop-chat';
  const firstTurn = 'storage-first-0001';

  await saveChat(app, id);
  await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(id, firstTurn),
  });

  const [run] = await control.waitForRuns(1);
  const active = (await app.inject('/api/chat/active')).json().active[0];
  const output = path.join(artifacts, 'chat-runs', active.runId, 'data.txt');

  await fs.writeFile(output, 'результат');
  free = 9;
  await waitFor(() => run.options.signal.aborted);
  await waitFor(async () => !(await app.inject('/api/chat/active')).json().active.length);
  assert.equal(await fs.readFile(output, 'utf8'), 'результат');
  assert.equal((await runs.budget.settings('alpha', 'Проект')).reservedBytes, 0);

  const turn = 'storage-second-0002';
  const response = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(id, turn),
  });

  assert.equal(response.statusCode, 202);
  await waitFor(() => events.some((item) => item.event === 'chat-done' && item.data.turnId === turn));

  const history = await app.inject(`/api/chat/store/chat/${id}`);

  assert.equal(history.statusCode, 200);

  const { messages } = history.json().chat;
  const stopped = messages.find((item) => item.turnId === firstTurn && item.role === 'assistant');
  const refused = messages.find((item) => item.turnId === turn && item.role === 'error');

  assert.equal(stopped?.stopped, true);
  assert.equal(stopped.text, new StorageBudgetError('disk-reserve').message);
  assert.equal(refused?.text, new StorageBudgetError('disk-reserve').message);
  assert.equal(control.runs.length, 1);
  assert.deepEqual(await fs.readdir(path.dirname(path.dirname(output))), [active.runId]);
});

test('граница запуска и проекта проверяется по блокам на диске без удаления файлов', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-blocks-'));
  const artifacts = path.join(root, 'artifacts');
  const runs = new ChatArtifactRuns(path.join(root, 'index'), artifacts);
  const lstat = fs.lstat;
  const large = 1024 ** 3 / 512;

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  t.mock.method(fs, 'statfs', async () => ({
    blocks: 40,
    bavail: 30,
    bsize: 1024 ** 3,
  }));
  t.mock.method(fs, 'lstat', async (file, options) => {
    const stat = await lstat(file, options);

    if (String(file).endsWith('/large.mp4')) {
      stat.blocks = large;
    }

    return stat;
  });

  for (const [revision, reason] of ['run-limit', 'project-limit'].entries()) {
    const project = 'demo-' + revision;

    await runs.budget.save(project, 'Проект', {
      reserveGiB: 0,
      runGiB: revision ? 0 : 1,
      projectGiB: revision ? 1 : 0,
      revision,
    });

    const run = await runs.begin('chat', runId(), project);
    const result = path.join(run.directory, 'large.mp4');
    let problem;

    await fs.writeFile(result, 'результат');
    run.watch((error) => {
      problem = error;
    });
    await waitFor(() => !!problem);
    assert.equal(problem.code, reason);
    await run.finish();
    await fs.access(result);

    if (revision) {
      await assert.rejects(runs.begin('next', runId(), project), { code: 'project-limit' });
    }
  }
});

test('ARTIFACT-RUN: срок от конца хода, занятость, закрепление и старые темы', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-artifact-runs-'));
  const shared = path.join(root, 'shared');
  const index = path.join(root, 'index');
  const runs = new ChatArtifactRuns(index, shared);

  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const completed = await runs.begin('chat', runId(), null);
  const running = await runs.begin('chat', runId(), null);
  const saved = await runs.begin('chat', runId(), null);
  const now = Date.now();
  const expires = now + CHAT_ARTIFACT_RETENTION_MS;

  await fs.writeFile(path.join(saved.directory, '.keep'), '');
  await completed.finish(now);
  await saved.finish(now);
  await fs.mkdir(path.join(shared, 'old-theme'));

  const manual = await cleanupArtifacts({
    root: shared,
    scope: 'artifacts',
    now: expires + CHAT_ARTIFACT_RETENTION_MS,
    dryRun: true,
  });

  assert.equal(manual.entries.find((entry) => entry.path === 'chat-runs').status, 'skipped');
  assert.equal(await new ChatArtifactRuns(index, shared).sweep(expires - 1), 0);
  await fs.access(completed.directory);

  const lock = await acquireDirectoryLock(completed.directory + '.lock', { waitMs: 0 });

  try {
    assert.equal(await runs.sweep(expires), 0);
    await fs.access(completed.directory);
  } finally {
    await lock.release();
  }

  assert.equal(await runs.sweep(expires), 0);
  await assert.rejects(fs.access(completed.directory), { code: 'ENOENT' });
  await fs.access(running.directory);
  await fs.access(saved.directory);
  await fs.access(path.join(shared, 'old-theme'));
  assert.deepEqual(await runs.roots('another-chat'), []);
});

test('ARTIFACT-RUN: замена зарегистрированной папки ссылкой сохраняет цель', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-artifact-link-'));
  const runs = new ChatArtifactRuns(path.join(root, 'index'), path.join(root, 'shared'));
  const outside = path.join(root, 'outside');

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(outside);

  await assert.rejects(runs.begin('chat', runId(), '../outside'), /формат идентификатора проекта/u);

  const output = await runs.begin('chat', runId(), 'project');
  const now = Date.now();

  await output.finish(now);
  await fs.rename(output.directory, output.directory + '-moved');
  await fs.symlink(outside, output.directory);
  await fs.writeFile(path.join(outside, 'important.txt'), 'Сохранить');

  assert.deepEqual(await runs.roots('chat'), []);
  assert.equal(await runs.sweep(now + CHAT_ARTIFACT_RETENTION_MS), 0);
  assert.equal(await fs.readFile(path.join(outside, 'important.txt'), 'utf8'), 'Сохранить');
});

test('ARTIFACT-RUN: общее хранилище проекта и чтение после удаления рабочей копии', linux, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-project-artifact-'));
  const project = path.join(root, 'project');
  const worktree = path.join(root, 'worktree');
  const state = path.join(root, 'state');
  const artifacts = path.join(root, 'artifacts');
  const runs = new ChatArtifactRuns(path.join(state, 'chat-artifact-runs'), artifacts);
  const control = controlledExecutor();
  const reader = new DocumentReader();

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(project);
  await fs.mkdir(worktree);
  control.executor.workdir = { switch: 'resume', roots: 'multi' };

  const expired = await runs.begin('artifact-old-chat', runId(), null);

  await expired.finish(Date.now() - CHAT_ARTIFACT_RETENTION_MS - 1000);

  const { app } = await chatAppFixture(t, {
    root,
    executor: control.executor,
    configOverrides: { dataStateDir: state },
    syntheticPorts: { documentReader: reader },
    prefs: {
      projects: {
        'artifact-project': {
          defaultRepoKey: 'main',
          repos: [
            { key: 'main', dir: project },
            { key: 'worktree', dir: worktree },
          ],
        },
      },
    },
  });
  const id = 'artifact-chat';
  const saved = await seedChatFile(app, {
        id,
        modelRef: TEST_MODEL_REF,
        workdir: {
          kind: 'project',
          projectId: 'artifact-project',
          repoKey: 'worktree',
        },
        messages: [],
        createdAt: Date.now(),
      });

  assert.equal(saved.statusCode, 200, saved.body);
  await waitFor(() => fs.access(expired.directory).then(() => false, (error) => error.code === 'ENOENT'));

  const accepted = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(id, 'artifact-turn-0001', 'Сохрани отчёт'),
  });

  assert.equal(accepted.statusCode, 202, accepted.body);

  const [run] = await control.waitForRuns(1);
  const active = (await app.inject('/api/chat/active')).json().active[0];
  const base = path.join(artifacts, 'chat-runs', 'projects', 'artifact-project');
  const directory = path.join(base, active.runId);
  const frame = path.join(directory, 'frame.png');
  const report = path.join(directory, 'report.md');

  assert.equal(run.options.cwd, worktree);
  assert.ok(run.options.extraDirs.includes(artifacts));
  assert.ok(run.message.includes(directory + '/.'));
  assert.deepEqual(await fs.readdir(project), []);
  assert.deepEqual(await fs.readdir(worktree), []);
  await fs.writeFile(frame, CHAT_IMAGE_FIXTURES.png);
  await fs.writeFile(report, '# Отчёт\n');
  run.release('Готово');
  await waitFor(async () => (await app.inject('/api/chat/active')).json().active.length === 0);

  await fs.rmdir(worktree);

  const response = await app.inject(`/api/chat/${id}/image?path=${encodeURIComponent(frame)}`);

  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.rawPayload, CHAT_IMAGE_FIXTURES.png);

  const resolved = await reader.resolveAbsolute(report, `chat:${id}`);

  assert.equal(resolved.ref.source, `chat:${id}:${active.runId}`);
  assert.equal((await reader.read(resolved.ref)).content, '# Отчёт\n');
});
