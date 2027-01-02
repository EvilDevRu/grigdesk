import assert from 'node:assert/strict';
import { chmod, link, lstat, readFile, symlink, truncate, unlink } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { parseCodeGit } from '../../shared/plugins/code/codeContracts.ts';
import { git, mergeConflict, reviewFixture, success } from './code-review-fixture.js';

/**
 * Повторяем явный выбор рабочей копии и подтверждение редактора.
 * Фикстура с управлением ветками даёт запросу оконную сессию.
 */
async function editorFixture(t, options = {}) {
  const fixture = await reviewFixture(t, { ...options, branchRuntime: true });

  return {
    ...fixture,
    request: (action, payload, query) => fixture.request(
      action,
      ['action-execute', 'action-restore'].includes(action) ? { confirmed: true, ...payload } : payload,
      { root: fixture.root, ...query },
    ),
  };
}

/**
 * Редактор передаёт точную группу и получает список восстановления из следующего
 * статуса. Даже потеря ответа после изменения не должна потерять копию.
 */
async function run(fixture, action, scope, section = 'work') {
  const payload = {
    action,
    group: 'work',
    section,
    ...scope,
  };
  const preview = success(await fixture.request('action-preview', payload), 'состав');

  assert.equal(preview.section, section);
  assert.equal(preview.excluded.length, 0);

  const result = success(await fixture.request('action-execute', {
    ...payload,
    token: preview.token,
  }), 'действие');

  assert.equal(result.ok, true);

  const status = success(await fixture.request('git', undefined, { edit: 1 }), 'статус');

  return parseCodeGit(status).recovery;
}

test('Qt: откат двоичного и удалённого файлов сохраняет индекс и обратим один раз', async (t) => {
  const fixture = await editorFixture(t, { files: { 'app.txt': 'base', 'gone': 'file' } });
  const { root, write, request } = fixture;
  const bytes = Buffer.from([1, 0, 7, 255]);
  const name = path.join(root, 'app.txt');

  await write('app.txt', 'staged');
  await git(root, ['add', 'app.txt']);
  await write('app.txt', bytes);
  await chmod(name, 0o750);
  await unlink(path.join(root, 'gone'));

  const recovery = await run(fixture, 'discard', { paths: ['app.txt', 'gone'] });

  assert.deepEqual(recovery.paths, ['app.txt', 'gone']);
  assert.equal(await readFile(name, 'utf8'), 'staged');
  assert.equal(await readFile(path.join(root, 'gone'), 'utf8'), 'file');
  assert.equal((await request('action-restore', { ...recovery, paths: ['gone'] })).statusCode, 409);
  success(await request('action-restore', recovery), 'восстановление');
  assert.deepEqual(await readFile(name), bytes);
  assert.equal((await lstat(name)).mode & 0o777, 0o750);
  await assert.rejects(lstat(path.join(root, 'gone')), { code: 'ENOENT' });
  assert.equal(await git(root, ['show', ':app.txt']), 'staged');
  assert.equal((await request('action-restore', recovery)).statusCode, 409);
  assert.equal(success(await request('git', undefined, { edit: 1 }), 'статус').recovery, undefined);
});

test('Qt: изменение во время подтверждения и поздняя правка блокируют всю операцию', async (t) => {
  const fixture = await editorFixture(t, { files: { a: 'a', b: 'b' } });
  const { root, request, write } = fixture;
  const payload = {
    group: 'work',
    section: 'work',
    action: 'discard',
    paths: ['a', 'b'],
  };

  await write('a', 'change');
  await write('b', 'change');

  const { token } = success(await request('action-preview', payload), 'состав');

  await write('b', 'agent');
  assert.equal((await request('action-execute', { ...payload, token })).statusCode, 409);
  assert.equal(await readFile(path.join(root, 'a'), 'utf8'), 'change');

  const recovery = await run(fixture, 'discard', { paths: payload.paths });

  await write('b', 'later');
  assert.equal((await request('action-restore', recovery)).statusCode, 409);
  assert.equal(await readFile(path.join(root, 'a'), 'utf8'), 'a');
  assert.equal(await readFile(path.join(root, 'b'), 'utf8'), 'later');
});

test('Qt: восстановление удалённой папки не идёт по ссылке и не заменяет новый файл', async (t) => {
  const fixture = await editorFixture(t);
  const { root, request, write, temp } = fixture;

  await write('new/a', 'first');
  await write('new/sub/b', 'second');

  const recovery = await run(fixture, 'delete-new-dir', { directory: 'new' }, 'untracked');

  await assert.rejects(lstat(path.join(root, 'new')), { code: 'ENOENT' });
  await symlink(temp, path.join(root, 'new'));
  assert.notEqual((await request('action-restore', recovery)).statusCode, 200);
  await assert.rejects(lstat(path.join(temp, 'a')), { code: 'ENOENT' });
  await unlink(path.join(root, 'new'));
  await write('new/sub/b', 'occupied');
  assert.equal((await request('action-restore', recovery)).statusCode, 409);
  await assert.rejects(lstat(path.join(root, 'new/a')), { code: 'ENOENT' });
  await unlink(path.join(root, 'new/sub/b'));
  success(await request('action-restore', recovery), 'возврат папки');
  assert.equal(await readFile(path.join(root, 'new/a'), 'utf8'), 'first');
  assert.equal(await readFile(path.join(root, 'new/sub/b'), 'utf8'), 'second');
});

test('Qt: папка с новыми и отслеживаемыми файлами, общий diff только указанных путей', async (t) => {
  const fixture = await editorFixture(t, { files: { 'src/a': 'one\n' } });
  const { root, request, write } = fixture;

  await write('src/a', 'changed\n');
  await write('src/new', 'new\n');
  await write('src-other/b', 'keep\n');

  const response = await request('patch', { group: 'work', paths: ['src/a', 'src/new'] });
  const patch = success(response, 'общий diff').patch;

  assert.match(patch, /\+changed/u);
  assert.match(patch, /\+new/u);
  assert.doesNotMatch(patch, /src-other/u);

  const preview = success(await request('action-preview', {
    group: 'work',
    section: 'work',
    action: 'stage',
    paths: ['src/a', 'src/new'],
  }), 'группа');

  assert.deepEqual(preview.eligible.map((row) => row.path), ['src/a']);
  assert.equal(preview.excluded[0].path, 'src/new');

  const recovery = await run(fixture, 'clean-new', { paths: ['src/new'] }, 'untracked');

  assert.equal(await readFile(path.join(root, 'src/a'), 'utf8'), 'changed\n');
  assert.equal(await readFile(path.join(root, 'src-other/b'), 'utf8'), 'keep\n');
  success(await request('action-restore', recovery), 'возврат файла');
  assert.equal(await readFile(path.join(root, 'src/new'), 'utf8'), 'new\n');
});

test('Qt: подтверждение и отмена учитывают ветку, HEAD и записи выбранных путей', async (t) => {
  const fixture = await editorFixture(t, { files: { a: 'base', b: 'base' } });
  const { root, request, write } = fixture;
  const scope = {
    action: 'discard',
    section: 'work',
    group: 'work',
    paths: ['a'],
  };

  await write('a', 'draft');

  const { token } = success(await request('action-preview', scope), 'состав');

  await git(root, ['switch', '-qc', 'same-head']);
  assert.equal((await request('action-execute', { ...scope, token })).statusCode, 409);
  assert.equal(await readFile(path.join(root, 'a'), 'utf8'), 'draft');

  const copy = await run(fixture, 'discard', { paths: ['a'] });

  await git(root, ['switch', '-q', 'main']);
  assert.equal(success(await request('git', undefined, { edit: 1 }), 'другая ветка').recovery, undefined);
  assert.equal((await request('action-restore', copy)).statusCode, 409);
  await git(root, ['switch', '-q', 'same-head']);
  assert.deepEqual(success(await request('git', undefined, { edit: 1 }), 'исходная ветка').recovery, copy);
  await write('b', 'independent');
  await git(root, ['add', 'b']);
  success(await request('action-restore', copy), 'вне группы');
  assert.equal(await git(root, ['show', ':b']), 'independent');

  const next = await run(fixture, 'discard', { paths: ['a'] });

  await git(root, ['commit', '-qm', 'Новая версия']);
  assert.equal((await request('action-restore', next)).statusCode, 409);
  assert.equal(await readFile(path.join(root, 'a'), 'utf8'), 'base');
});

test('Qt: проверка размера и типа выполняется до удаления и сохраняет прежнюю копию', async (t) => {
  const fixture = await editorFixture(t, { files: { a: 'base' } });
  const { root, request, write } = fixture;

  await write('a', 'draft');

  const copy = await run(fixture, 'discard', { paths: ['a'] });
  const scope = {
    action: 'clean-new',
    section: 'untracked',
    group: 'work',
    paths: ['large'],
  };

  await write('large', '');
  await truncate(path.join(root, 'large'), 32 * 1024 * 1024 + 1);
  assert.equal((await request('action-preview', scope)).statusCode, 413);
  await truncate(path.join(root, 'large'), 10);
  await link(path.join(root, 'large'), path.join(root, 'alias'));
  assert.equal((await request('action-preview', scope)).statusCode, 403);
  assert.equal((await lstat(path.join(root, 'large'))).nlink, 2);
  await symlink('a', path.join(root, 'pointer'));
  await git(root, ['add', 'pointer']);
  await unlink(path.join(root, 'pointer'));
  await write('pointer', 'regular');

  const invalid = await request('action-preview', {
    action: 'discard',
    group: 'work',
    section: 'work',
    paths: ['pointer'],
  });

  assert.notEqual(invalid.statusCode, 200);
  assert.equal(await readFile(path.join(root, 'pointer'), 'utf8'), 'regular');
  success(await request('action-restore', copy), 'предыдущая копия');
  assert.equal(await readFile(path.join(root, 'a'), 'utf8'), 'draft');
});

test('Qt: выбор больше одной порции не затрагивает соседей и недопустимые секции', async (t) => {
  const { root, request, write } = await editorFixture(t);
  const paths = Array.from({ length: 501 }, (_, i) => 'src/' + i + '.txt');
  const scope = {
    action: 'stage',
    group: 'work',
    section: 'untracked',
    paths,
  };

  for (const file of paths) {
    await write(file, 'new\n');
  }

  await write('src/keep.txt', 'outside\n');
  assert.equal((await request('action-preview', { ...scope, action: 'discard' })).statusCode, 400);
  assert.equal((await request('action-preview', {
    ...scope,
    action: 'delete-new-dir',
    paths: undefined,
    directory: 'src',
    section: 'work',
  })).statusCode, 400);

  const preview = success(await request('action-preview', scope), 'состав');
  const result = success(await request('action-execute', {
    ...scope,
    token: preview.token,
  }), 'добавление 501 файла');

  assert.equal(result.ok, true);
  assert.deepEqual(result.completed.map((file) => file.path), paths);
  assert.equal(await git(root, ['ls-files', '-o', '--exclude-standard']), 'src/keep.txt\n');
});

test('Qt: для возврата обязательны сессия человека, корень и подтверждение', async (t) => {
  const fixture = await editorFixture(t);
  const { root, request, write, app } = fixture;

  await write('new.txt', 'draft');

  const copy = await run(fixture, 'clean-new', { paths: ['new.txt'] }, 'untracked');
  const query = new URLSearchParams({
    repo: 'main',
    root,
    edit: '1',
  });
  const result = await app.inject({
    method: 'GET',
    url: '/api/code/demo/git?' + query,
    headers: { 'x-test-auth': 'agent' },
  });
  const denied = await app.inject({
    method: 'POST',
    url: '/api/code/demo/action-restore?' + query,
    headers: { 'x-test-auth': 'agent' },
    payload: { ...copy, confirmed: true },
  });

  assert.equal(success(result, 'просмотр').recovery, undefined);
  assert.equal(denied.statusCode, 403);
  assert.equal((await request('action-restore', copy, { root: '' })).statusCode, 400);
  assert.equal((await request('action-restore', { ...copy, confirmed: false })).statusCode, 400);
  await assert.rejects(lstat(path.join(root, 'new.txt')), { code: 'ENOENT' });
  success(await request('action-restore', copy), 'подтверждённое действие');
});

test('Qt: новый файл, намерение добавить в индекс и конфликт разделены', async (t) => {
  const fixture = await editorFixture(t);
  const { root, request, write } = fixture;
  const conflict = await mergeConflict(fixture);

  await write('intent', 'future\n');
  await git(root, ['add', '-N', 'intent']);
  await write('untracked', 'new\n');

  const status = success(await request('git', undefined, { edit: 1 }), 'статус');
  const byPath = new Map(status.files.map((file) => [file.path, file]));

  assert.equal(byPath.get('intent').untracked, false);
  assert.equal(byPath.get('untracked').untracked, true);
  assert.equal(byPath.get(conflict).status, 'U');

  const scope = {
    action: 'clean-new',
    section: 'untracked',
    group: 'work',
    paths: ['intent', 'untracked', conflict],
  };
  const preview = success(await request('action-preview', scope), 'предпросмотр удаления');

  assert.deepEqual(preview.eligible.map((file) => file.path), ['untracked']);
  assert.equal(preview.excluded.length, 2);
  assert.equal((await request('action-execute', { ...scope, token: preview.token })).statusCode, 409);
  assert.equal(await readFile(path.join(root, 'untracked'), 'utf8'), 'new\n');
  await write(conflict, 'merged\n');
  await run(fixture, 'stage', { paths: [conflict] }, 'conflicts');
  assert.equal(await git(root, ['ls-files', '-u']), '');
  assert.equal(await git(root, ['show', ':' + conflict]), 'merged\n');
  assert.equal(await readFile(path.join(root, 'intent'), 'utf8'), 'future\n');
});

test('Qt: новая операция заменяет копию, смена индекса защищает исходный файл', async (t) => {
  const fixture = await editorFixture(t);
  const { root, write, request } = fixture;

  await write('a', 'one');
  await write('b', 'two');

  const first = await run(fixture, 'clean-new', { paths: ['a'] }, 'untracked');
  const second = await run(fixture, 'clean-new', { paths: ['b'] }, 'untracked');

  assert.notEqual(first.token, second.token);
  assert.equal((await request('action-restore', first)).statusCode, 409);
  await write('b', 'someone else');
  await git(root, ['add', 'b']);
  await unlink(path.join(root, 'b'));
  assert.equal((await request('action-restore', second)).statusCode, 409);
  assert.equal(await git(root, ['show', ':b']), 'someone else');
  await assert.rejects(lstat(path.join(root, 'b')), { code: 'ENOENT' });
});

test('Qt: при частичном отказе Git можно вернуть уже удалённый файл', {
  skip: process.platform !== 'linux' || process.getuid() === 0,
}, async (t) => {
  const { root, request, write } = await editorFixture(t);
  const scope = {
    action: 'clean-new',
    section: 'untracked',
    group: 'work',
    paths: ['a.txt', 'locked/b.txt'],
  };
  const directory = path.join(root, 'locked');

  await write('a.txt', 'first');
  await write('locked/b.txt', 'protected');
  await chmod(directory, 0o500);

  try {
    const preview = success(await request('action-preview', scope), 'состав');
    const result = success(await request('action-execute', {
      ...scope,
      token: preview.token,
    }), 'частичное удаление');

    await assert.rejects(lstat(path.join(root, 'a.txt')), { code: 'ENOENT' });
    assert.equal(await readFile(path.join(directory, 'b.txt'), 'utf8'), 'protected');
    assert.equal(result.ok, false);
    assert.deepEqual(result.completed, [{ path: 'a.txt' }]);
    assert.equal(result.failed[0].path, 'locked/b.txt');

    const status = success(await request('git', undefined, { edit: 1 }), 'статус');

    assert.deepEqual(status.recovery.paths, ['a.txt']);
    success(await request('action-restore', status.recovery), 'возврат выполненной части');
    assert.equal(await readFile(path.join(root, 'a.txt'), 'utf8'), 'first');
  } finally {
    await chmod(directory, 0o700);
  }
});
