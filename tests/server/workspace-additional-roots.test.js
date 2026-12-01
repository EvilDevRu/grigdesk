import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  protectedWorkspaceRoots,
  resolveAdditionalWritableRoots,
} from '../../server/src/lib/chat/workspaceWrite.ts';

/**
 * Каждый сценарий собирает физическую раскладку папки данных в отдельном каталоге.
 * Симлинк эмулирует типичное расположение ~/.grigdesk внутри домашней папки.
 */
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workspace-write-'));
  const dataHome = path.join(root, 'home', '.grigdesk');
  const state = path.join(dataHome, 'state');
  const chats = path.join(dataHome, 'chats');
  const artifacts = path.join(dataHome, 'artifacts');
  const dshHome = path.join(dataHome, 'factory', 'state', 'grigdesk-deepseek');
  const cwd = path.join(root, 'project');

  for (const dir of [state, chats, artifacts, dshHome, cwd]) {
    await fs.mkdir(dir, { recursive: true });
  }

  t.after(() => fs.rm(root, { recursive: true, force: true }));

  return {
    root,
    dataHome,
    state,
    chats,
    artifacts,
    dshHome,
    cwd,
  };
}

test('критичные корни считаются от папки данных и home DSH', () => {
  const guards = protectedWorkspaceRoots({
    dataHome: '/data/grigdesk',
    deepseekRuntimeHome: '/data/grigdesk/dsh',
  });

  assert.deepEqual(guards, [
    '/data/grigdesk',
    path.join('/data/grigdesk', 'state'),
    path.join('/data/grigdesk', 'chats'),
    '/data/grigdesk/dsh',
  ]);
  assert.deepEqual(protectedWorkspaceRoots({}), [], 'без папки данных запрет не объявляется');
});

test('корень-данные, его предок и критичные потомки исключаются из writable', async (t) => {
  const f = await fixture(t);
  const guards = protectedWorkspaceRoots({
    dataHome: f.dataHome,
    deepseekRuntimeHome: f.dshHome,
  });
  const roots = await resolveAdditionalWritableRoots(f.cwd, [
    f.dataHome,
    path.dirname(f.dataHome),
    f.state,
    f.chats,
    f.dshHome,
    path.dirname(f.dshHome),
    f.artifacts,
  ], undefined, guards);

  assert.deepEqual(roots, [f.artifacts],
    'остаётся только потомок-артефакт: он не содержит критичных каталогов');
});

test('симлинк не обходит границу: корень и запрет сверяются по физическим путям', async (t) => {
  const f = await fixture(t);
  const alias = path.join(f.root, 'data-link');

  await fs.symlink(f.dataHome, alias);

  const roots = await resolveAdditionalWritableRoots(f.cwd, [alias, f.artifacts],
    undefined, protectedWorkspaceRoots({ dataHome: alias }));

  assert.deepEqual(roots, [f.artifacts],
    'симлинк-корень и симлинк-запорт сходятся к одному физическому каталогу');
});

test('прочие границы сохраняются: cwd, вложения и повтор корня не попадают в writable', async (t) => {
  const f = await fixture(t);
  const attachments = path.join(f.root, 'attachments');
  const elsewhere = path.join(f.root, 'elsewhere');

  await fs.mkdir(attachments);
  await fs.mkdir(elsewhere);

  const roots = await resolveAdditionalWritableRoots(f.cwd, [f.cwd, f.artifacts, elsewhere],
    attachments, protectedWorkspaceRoots({ dataHome: f.dataHome }));

  assert.deepEqual(roots, [f.artifacts, elsewhere],
    'cwd и вложения исключены, артефакты и несвязанный каталог оставлены');
});
