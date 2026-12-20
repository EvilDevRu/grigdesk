import assert from 'node:assert/strict';
import { chmod, link, readFile, readdir, rename, stat, symlink } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { editorTarget, readEditorFile, saveEditorFile } from '../../server/src/lib/codeEditor.ts';
import { git, indexBytes, reviewFixture, success } from './code-review-fixture.js';

/**
 * Проверяем обе стороны контракта обычной сессии, в том числе явный выбор worktree.
 * Локальные файлы и git-индекс принадлежат только этому тесту.
 */
async function editor(t) {
  const fixture = await reviewFixture(t, { branchRuntime: true });
  const call = (file, payload, kind = 'session', root = fixture.root) => fixture.app.inject({
    method: payload === undefined ? 'GET' : 'PUT',
    url: '/api/code/demo/file?' + new URLSearchParams({
      repo: 'main',
      root,
      path: file,
      edit: '1',
    }),
    headers: { 'x-test-auth': kind },
    payload,
  });

  return { ...fixture, call };
}

test('Редактор сохраняет UTF-8 по версии, оставляет режим и индекс без изменений', async (t) => {
  const { root, write, request, call } = await editor(t);
  const name = 'src/файл #1.php';
  const file = path.join(root, name);
  const initial = '\ufeff<?php\r\nreturn 1;\r\n';

  await write(name, initial);
  await chmod(file, 0o751);

  const before = await indexBytes(root);
  const original = success(await call(name), 'read');

  assert.equal(original.content, initial);
  assert.equal(original.readOnly, false);
  assert.match(original.version, /^[a-f0-9]{64}$/u);

  const content = initial.replace('1', '2');
  const saved = success(await call(name, { content, version: original.version }), 'save');

  assert.equal(saved.ok, true);
  assert.notEqual(saved.version, original.version);
  assert.equal(success(await call(name), 'read').version, saved.version);
  assert.equal((await stat(file)).mode & 0o777, 0o751);
  assert.equal(await readFile(file, 'utf8'), content);
  assert.deepEqual(await indexBytes(root), before);

  const web = success(await request('file', undefined, { path: name }), 'web');

  assert.deepEqual(Object.keys(web).sort(), ['binary', 'content', 'size', 'tooBig']);
});

test('Одновременная правка и создание с совпавшим именем не стирают чужие данные', async (t) => {
  const { root, call, write } = await editor(t);
  const original = success(await call('app.txt'), 'read');

  await write('app.txt', 'другая редакция');

  const payload = { version: original.version, content: 'мой текст' };

  assert.equal((await call('app.txt', payload)).statusCode, 409);
  assert.equal((await call('app.txt', { content: '' })).statusCode, 400);
  assert.equal((await call('app.txt', { content: '', create: true })).statusCode, 409);
  assert.equal(await readFile(path.join(root, 'app.txt'), 'utf8'), 'другая редакция');

  const saved = success(await call('new.ts', { create: true, content: '' }), 'create');

  assert.equal(saved.version, success(await call('new.ts'), 'read').version);

  const concurrent = await Promise.all(['one', 'two'].map((content) =>
    call('new.ts', { version: saved.version, content })));

  assert.deepEqual(concurrent.map((r) => r.statusCode).sort(), [200, 409]);
  assert.ok(['one', 'two'].includes(await readFile(path.join(root, 'new.ts'), 'utf8')));
  assert.deepEqual((await readdir(root)).sort(), ['.git', 'app.txt', 'new.ts']);
});

test('Перенос родительской папки прерывает сохранение и создание без следов', async (t) => {
  const { root, temp, write } = await editor(t);

  for (const create of [false, true]) {
    const dir = create ? 'new' : 'old';
    const moved = path.join(temp, dir);
    const name = dir + '/a.txt';
    const targetFile = create ? dir + '/b.txt' : name;

    await write(name, 'исходный');

    const save = editorTarget(root, 'main', targetFile, 1024, async (target) => {
      const expected = create ? { create } : { version: (await readEditorFile(target, '')).version };

      await rename(path.join(root, dir), moved);
      await write(name, 'замена');

      return saveEditorFile(target, { ...expected, content: 'мой' });
    });

    await assert.rejects(save, { code: 'editor_stale' });
    assert.deepEqual(await readdir(moved), ['a.txt']);
    assert.deepEqual(await readdir(path.join(root, dir)), ['a.txt']);
    assert.equal(await readFile(path.join(moved, 'a.txt'), 'utf8'), 'исходный');
    assert.equal(await readFile(path.join(root, name), 'utf8'), 'замена');
  }
});

test('Подтверждение коммита относится к показанному индексу, включая содержимое файлов', async (t) => {
  const { root, request, write } = await editor(t);
  const status = async () => success(await request('git', undefined, { root, edit: '1' }), 'git');

  await write('app.txt', 'первая\n');
  await git(root, ['add', '--', 'app.txt']);

  const first = await status();
  const legacy = success(await request('git', undefined, { root }), 'git web');

  assert.match(first.indexVersion, /^[a-f0-9]{64}$/u);
  assert.equal(legacy.indexVersion, undefined);
  await write('app.txt', 'вторая\n');
  assert.equal((await status()).indexVersion, first.indexVersion);
  await git(root, ['add', '--', 'app.txt']);

  const second = await status();
  const payload = { message: 'редактор', expectedIndex: first.indexVersion };

  assert.deepEqual(first.staged, second.staged);
  assert.notEqual(second.indexVersion, first.indexVersion);

  for (const kind of ['commit', 'commit-message']) {
    const result = await request(kind, payload, { root });

    assert.equal(result.statusCode, 409);
    assert.equal(result.json().error, 'editor_index_changed');
  }

  assert.equal((await git(root, ['rev-list', '--count', 'HEAD'])).trim(), '1');
  assert.equal((await status()).indexVersion, second.indexVersion);

  const noModel = await request('commit-message', { expectedIndex: second.indexVersion }, { root });

  assert.equal(noModel.statusCode, 409);
  assert.equal(noModel.json().error, 'no_model');
  await write('app.txt', 'третья\n');
  success(await request('commit', { ...payload, expectedIndex: second.indexVersion }, { root }), 'commit');
  assert.equal(await git(root, ['show', 'HEAD:app.txt']), 'вторая\n');
  assert.equal(await readFile(path.join(root, 'app.txt'), 'utf8'), 'третья\n');
});

test('Запись документа ограничена сессией, деревом, типом файла и версией', async (t) => {
  const { root, temp, call, disable, write } = await editor(t);
  const version = success(await call('app.txt'), 'read').version;
  const create = { content: 'hello', create: true };

  assert.equal((await call('abc', create, 'cli')).statusCode, 403);
  assert.equal((await call('abc', create, 'internal')).statusCode, 403);
  assert.equal((await call('abc', create, 'session', temp)).statusCode, 400);
  assert.equal((await call('abc', create, 'session', '')).statusCode, 400);
  await symlink('app.txt', path.join(root, 'target'));
  await symlink(temp, path.join(root, 'external'));
  await write('chats/sample', 'hidden');
  await write('bin', Buffer.from([1, 0, 2]));
  await write('bad', Buffer.from([255, 254, 253]));
  await write('large', 'a'.repeat(1_500_001));
  await write('locked', 'data');
  await link(path.join(root, 'locked'), path.join(root, 'other'));

  for (const name of ['../file', 'chats/sample', '.git/config', '.state/file', 'target',
    'external/outside', 'locked', 'bin', 'bad', 'large']) {
    assert.ok((await call(name, { version, content: 'x' })).statusCode >= 400, name);
    assert.ok((await call(name, create)).statusCode >= 400, name);
  }

  for (const name of ['target', 'external/outside', 'chats/sample', '.git/config']) {
    assert.ok((await call(name)).statusCode >= 400);
  }

  assert.equal(success(await call('bin'), 'binary').binary, true);
  assert.equal(success(await call('bad'), 'invalid encoding').binary, true);
  assert.equal(success(await call('large'), 'large').tooBig, true);
  await write('readonly', 'text');
  await chmod(path.join(root, 'readonly'), 0o400);

  const readonly = success(await call('readonly'), 'readonly');

  assert.equal(readonly.readOnly, true);
  assert.equal(readonly.content, 'text');
  assert.equal(readonly.version, '');
  assert.equal((await call('readonly', { version, content: 'edit' })).statusCode, 403);
  assert.equal((await call('app.txt', { version, content: 'a\0b' })).statusCode, 400);
  assert.equal((await call('app.txt', { version, content: 'a'.repeat(1_500_001) })).statusCode, 413);
  disable();
  assert.equal((await call('app.txt', { version, content: 'x' })).statusCode, 403);
  assert.equal(await readFile(path.join(root, 'app.txt'), 'utf8'), 'a\nb\nc\nd\n');
});

test('Снятие права записи после открытия файла даёт editor_unavailable и сохраняет текст', async (t) => {
  const { root, call } = await editor(t);
  const original = success(await call('app.txt'), 'read');
  const file = path.join(root, 'app.txt');

  assert.equal(original.readOnly, false);
  assert.match(original.version, /^[a-f0-9]{64}$/u);
  await chmod(file, 0o400);

  const response = await call('app.txt', { version: original.version, content: 'новая редакция' });

  assert.equal(response.statusCode, 403, response.body);
  assert.equal(response.json().error, 'editor_unavailable');
  assert.equal(await readFile(file, 'utf8'), original.content);
  assert.equal(success(await call('app.txt'), 'read').readOnly, true);
});
