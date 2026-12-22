import assert from 'node:assert/strict';
import { lstat, mkdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { git, reviewFixture } from './code-review-fixture.js';

/**
 * Тесты выбирают версии и коммиты из того же каталога, что Qt.
 * Запрашиваем состояние только явно перечисленных папок.
 */
async function overview(fixture, paths = []) {
  const request = { refs: '1', paths: JSON.stringify(paths) };
  const response = await fixture.request('worktrees', undefined, request);

  assert.equal(response.statusCode, 200, response.body);

  return response.json();
}

/**
 * Запрос проходит через проверку репозитория и корня так же, как из окна Qt.
 * Ссылку и ожидаемый коммит выбираем из последнего снимка, без догадки по имени.
 */
async function sample(t, options = {}) {
  const fixture = await reviewFixture(t, { branchRuntime: true, ...options });
  const { root, request, temp } = fixture;
  const target = path.join(temp, 'второе дерево');
  const current = (await overview(fixture)).branches.find((row) => row.current);
  const input = {
    confirmed: true,
    ref: current.ref,
    expectedCommit: current.commit,
    branch: 'feat/поиск',
    path: target,
  };

  return {
    ...fixture,
    target,
    input,
    add: (values = {}) => request('worktree-add', { ...input, ...values }, { root }),
    remove: (version, folder = target) =>
      request('worktree-remove', { expectedVersion: version, confirmed: true }, { root: folder }),
    read: async () => (await overview(fixture, [target])).trees.find((item) => item.path === target),
  };
}

test('Ворктри из коммита, удаление чистой папки и повторное открытие сохранённой ветки', async (t) => {
  const f = await sample(t);
  const before = await git(f.root, ['rev-parse', 'HEAD']);

  await f.write('app.txt', 'Локальная правка\n');

  const result = await f.add();

  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().tree.path, f.target);
  assert.equal(result.json().tree.branch, f.input.branch);
  assert.equal(await readFile(path.join(f.target, 'app.txt'), 'utf8'), 'a\nb\nc\nd\n');
  assert.equal(await git(f.root, ['branch', '--show-current']), 'main\n');
  assert.equal(await git(f.root, ['rev-parse', 'HEAD']), before);
  assert.equal(await readFile(path.join(f.root, 'app.txt'), 'utf8'), 'Локальная правка\n');

  const tree = await f.read();

  assert.equal(tree.changes, 0);
  assert.match(tree.version, /^[a-f0-9]{64}$/u);
  assert.equal(tree.blocked, '');
  assert.equal((await f.remove(tree.version)).statusCode, 200);
  await assert.rejects(lstat(f.target), { code: 'ENOENT' });

  const ref = 'refs/heads/' + f.input.branch;
  const reuse = { ref, branch: '' };

  assert.equal(await git(f.root, ['rev-parse', ref]), before);
  assert.equal((await f.add(reuse)).statusCode, 200);
  assert.equal(await git(f.target, ['branch', '--show-current']), f.input.branch + '\n');

  const other = await f.add({ ...reuse, path: f.target + '-other' });

  assert.equal(other.json().error, 'worktree_occupied');
  await assert.rejects(lstat(f.target + '-other'), { code: 'ENOENT' });
});

test('Запросы ограничены сессией, проектом, снимком ветки и новым соседним каталогом', async (t) => {
  const f = await sample(t);

  await symlink(f.temp, path.join(f.temp, 'link'));
  await mkdir(path.join(f.temp, 'exists'));

  for (const value of [
    { confirmed: false },
    { expectedCommit: 'c'.repeat(40) },
    { branch: '-B' },
    { branch: 'main' },
    { branch: '@{-1}' },
    { ref: 'HEAD~1' },
    { path: path.join(f.root, 'nested') },
    { path: path.join(f.temp, 'link') },
    { path: path.join(f.temp, 'exists') },
    { path: path.join(f.temp, 'link', 'child') },
    { path: path.join(f.temp, '.git') },
    { path: '../escape' },
  ]) {
    const reply = await f.add(value);

    assert.ok([400, 409].includes(reply.statusCode), JSON.stringify(value) + reply.body);
  }

  assert.equal((await f.request('worktree-add', f.input)).statusCode, 400);
  assert.equal((await f.remove('e'.repeat(64), f.root)).json().error, 'worktree_main');

  const foreign = await f.request('worktree-remove', f.input, { root: f.temp });

  assert.equal(foreign.statusCode, 400);

  for (const action of ['worktree-add', 'worktree-remove']) {
    const reply = await f.app.inject({
      method: 'POST',
      url: '/api/code/demo/' + action + '?repo=main&root=' + encodeURIComponent(f.root),
      headers: { 'x-test-auth': 'cli' },
      payload: f.input,
    });

    assert.equal(reply.statusCode, 403);
  }

  f.disable();
  assert.equal((await f.add()).statusCode, 403);
  assert.equal((await f.request('worktrees')).statusCode, 403);
  assert.equal(await git(f.root, ['branch', '--list', f.input.branch]), '');
  await assert.rejects(lstat(f.target), { code: 'ENOENT' });
});

test('Устаревшее подтверждение не затрагивает новые, индексированные и игнорируемые файлы', async (t) => {
  const f = await sample(t);

  assert.equal((await f.add()).statusCode, 200);

  const clean = await f.read();
  const file = path.join(f.target, 'правки.txt');

  await writeFile(file, 'Сохранить');
  assert.equal((await f.read()).changes, 1);
  assert.equal((await f.remove(clean.version)).json().error, 'worktree_dirty');
  await git(f.target, ['add', '--', 'правки.txt']);
  await writeFile(file, 'Вторая версия');
  assert.equal((await f.read()).changes, 1);
  assert.equal((await f.remove(clean.version)).json().error, 'worktree_dirty');
  await git(f.target, ['add', '--', 'правки.txt']);
  await git(f.target, ['commit', '-qm', 'Изменение']);
  assert.equal((await f.remove(clean.version)).json().error, 'worktree_stale');

  const updated = await f.read();

  await writeFile(path.join(f.root, '.git/info/exclude'), '/local.data\n');
  await writeFile(path.join(f.target, 'local.data'), 'Остаться на диске');
  assert.equal((await f.remove(updated.version)).json().error, 'worktree_ignored');
  assert.equal(await readFile(file, 'utf8'), 'Вторая версия');
});

test('Перед удалением проверяем агента, чат, блокировку Git и конвейер', async (t) => {
  let active = false;
  const chats = new Map();
  const f = await sample(t, {
    agentsBusy: async () => active,
    worktreeChats: async () => chats,
  });

  assert.equal((await f.add()).statusCode, 200);

  const { version } = await f.read();

  active = true;
  assert.equal((await f.read()).blocked, 'agent');
  assert.equal((await f.remove(version)).json().error, 'worktree_agent');
  active = false;
  chats.set(f.target, 2);
  assert.equal((await f.read()).chats, 2);
  assert.equal((await f.remove(version)).json().error, 'worktree_chat');
  chats.clear();
  await git(f.root, ['worktree', 'lock', '--reason', 'занят', f.target]);
  assert.equal((await f.remove(version)).json().error, 'worktree_locked');
  await git(f.root, ['worktree', 'unlock', f.target]);

  const env = [
    'TASK=82', 'WORKSPACE_MODE=isolated', 'REPO_COUNT=1', 'REPO_0_NAME=main',
    'REPO_0_SOURCE=' + f.root, 'REPO_0_WT=' + f.target, 'REPO_0_BRANCH=dev',
  ];

  await writeFile(path.join(f.temp, 'state/t82.env'), env.join('\n') + '\n');
  await writeFile(path.join(f.temp, 'state/t82.pipeline'), 'PROFILE=demo\n');

  const protectedTree = await f.read();

  assert.equal(protectedTree.task, '82');
  assert.equal(protectedTree.pipeline, true);
  assert.equal((await f.remove(version)).json().error, 'worktree_stand');
  assert.equal(await git(f.target, ['branch', '--show-current']), f.input.branch + '\n');
});

test('При неполном реестре стендов список и ветки остаются доступны без права удаления', async (t) => {
  const f = await sample(t, { stateDir: 'factory-state' });
  const state = path.join(f.temp, 'factory-state');

  await mkdir(state);
  assert.equal((await f.add()).statusCode, 200);

  const { version } = await f.read();
  const file = path.join(state, 't82.env');

  await writeFile(file, 'TASK=82\nREPO_COUNT=1\n');

  const invalid = await f.read();

  assert.equal(invalid.blocked, 'registry');
  assert.equal(invalid.version, '');
  assert.equal(invalid.changes, 0);
  assert.equal((await f.remove(version)).json().error, 'worktree_registry');
  await rename(state, state + '-offline');
  await writeFile(state, 'Вместо каталога реестра');
  assert.equal((await f.remove(version)).json().error, 'worktree_registry');
  assert.equal(await git(f.target, ['branch', '--show-current']), f.input.branch + '\n');
});

test('При отсутствии каталога реестра чистый ворктри можно удалить', async (t) => {
  const f = await sample(t, { stateDir: 'factory-state' });

  await assert.rejects(lstat(path.join(f.temp, 'factory-state')), { code: 'ENOENT' });
  assert.equal((await f.add()).statusCode, 200);

  const tree = await f.read();

  assert.equal(tree.blocked, '');
  assert.match(tree.version, /^[a-f0-9]{64}$/u);

  const result = await f.remove(tree.version);

  assert.equal(result.statusCode, 200, result.body);
  await assert.rejects(lstat(f.target), { code: 'ENOENT' });
});

test('Подтверждение теряет силу после пересоздания дерева с теми же веткой и HEAD', async (t) => {
  const f = await sample(t);

  assert.equal((await f.add()).statusCode, 200);

  const old = await f.read();

  await git(f.root, ['worktree', 'remove', '--', f.target]);
  await git(f.root, ['worktree', 'add', '--', f.target, old.branch]);

  const current = await f.read();

  assert.notEqual(current.version, old.version);
  assert.equal((await f.remove(old.version)).json().error, 'worktree_stale');
  await git(f.target, ['switch', '--detach']);
  assert.equal((await f.remove(current.version)).json().error, 'worktree_detached');
  assert.equal(await readFile(path.join(f.target, 'app.txt'), 'utf8'), 'a\nb\nc\nd\n');
});

test('Git может скрыть локальные изменения через assume-unchanged и skip-worktree', async (t) => {
  for (const flag of ['--assume-unchanged', '--skip-worktree']) {
    await t.test(flag, async (t) => {
      const f = await sample(t);

      assert.equal((await f.add()).statusCode, 200);

      const old = await f.read();
      const file = path.join(f.target, 'app.txt');

      await git(f.target, ['update-index', flag, 'app.txt']);
      await writeFile(file, 'Сохранить локально\n');
      assert.equal(await git(f.target, ['status', '--porcelain']), '');
      assert.equal((await f.read()).version, '');
      assert.equal((await f.remove(old.version)).json().error, 'worktree_masked');
      assert.equal(await readFile(file, 'utf8'), 'Сохранить локально\n');
    });
  }
});

test('Второй паспорт по символической ссылке и подмена каталога защищают папку', async (t) => {
  const additionalRepos = [];
  const f = await sample(t, { additionalRepos });

  assert.equal((await f.add()).statusCode, 200);

  const old = await f.read();
  const link = path.join(f.temp, 'alias');

  await symlink(f.target, link);
  additionalRepos.push({ key: 'alias', dir: link });

  const alias = (await f.request('repos')).json().repos.find((repo) => repo.key === 'alias');

  assert.equal(alias.dir, link);
  assert.deepEqual(alias.trees.filter((row) => row.registered).map((row) => row.path), [f.target]);
  assert.equal((await f.remove(old.version)).json().error, 'worktree_registered');
  additionalRepos.pop();

  const other = path.join(f.temp, 'other');

  await rename(f.target, other);
  await symlink(other, f.target);
  assert.equal((await f.read()).blocked, 'unavailable');
  assert.equal((await f.remove(old.version)).json().error, 'worktree_unavailable');
  assert.equal(await readFile(path.join(other, 'app.txt'), 'utf8'), 'a\nb\nc\nd\n');
});

test('Проверки ограничены видимым списком, в других строках нет версии для удаления', async (t) => {
  const f = await sample(t);

  assert.equal((await f.add()).statusCode, 200);

  const data = await overview(f, [f.root]);

  assert.equal(data.trees[0].changes, 0);
  assert.equal(data.trees[1].changes, -1);
  assert.equal(data.trees[1].version, '');
  assert.equal((await f.remove('')).statusCode, 400);

  for (const paths of ['{}', '[null]', '[".."]', JSON.stringify(Array(7).fill(f.root))]) {
    const reply = await f.request('worktrees', undefined, { paths });

    assert.equal(reply.statusCode, 400);
    assert.equal(reply.json().error, 'worktree_invalid');
  }
});

test('Старт от локального снимка remote не вызывает checkout-хук и сетевой запрос', async (t) => {
  const f = await sample(t);
  const marker = path.join(f.temp, 'hook');
  const hook = path.join(f.root, '.git/hooks/post-checkout');
  const ref = 'refs/remotes/origin/release';

  await git(f.root, ['update-ref', ref, 'HEAD']);
  await writeFile(hook, '#!/bin/sh\ntouch "' + marker + '"\n', { mode: 0o755 });
  assert.equal((await f.add({ ref, branch: '' })).json().error, 'worktree_occupied');
  assert.equal((await f.add({ ref })).statusCode, 200);
  assert.equal(await git(f.target, ['branch', '--show-current']), f.input.branch + '\n');
  await assert.rejects(lstat(marker), { code: 'ENOENT' });
});

test('Проверка удаления блокирует повторную запись и старт агента в этой папке', async (t) => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let hold = false;
  const f = await sample(t, {
    worktreeChats: async () => {
      if (hold) {
        started.resolve();
        await release.promise;
      }

      return new Map();
    },
  });

  assert.equal((await f.add()).statusCode, 200);

  const { version } = await f.read();

  hold = true;

  const first = f.remove(version);

  await started.promise;

  try {
    assert.equal(await f.app.codeBranchBusy(path.join(f.target, 'src')), true);
    assert.equal(await f.app.codeBranchBusy(f.root), false);
    assert.equal((await f.remove(version)).json().error, 'git_busy');
  } finally {
    release.resolve();
  }

  assert.equal((await first).statusCode, 200);
  assert.equal(await f.app.codeBranchBusy(f.target), false);
});
