import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { stageWindowsServerSources } from '../../tools/ci/windowsNative.mts';

const execute = promisify(execFile);
const probe = path.resolve(import.meta.dirname, '../../tools/android/probe-apk/build-server-bundle.mts');

/**
 * Проверяем обе точки входа из поставки за пределами исходного дерева.
 * Тяжёлая часть CLI обязана выполниться в упакованном worker-е.
 */
async function checkArchive(runtime: string, root: string) {
  const cli = path.join(runtime, 'server/scripts/chatStorage.mts');
  const folder = path.join(root, 'синтетические данные', 'chats');
  const out = path.join(root, 'возврат');
  const relative = path.join('2026-09', 'portable.json');
  const input = {
    id: 'portable',
    createdAt: Date.UTC(2026, 8, 1),
    revision: 42,
    messages: [{ role: 'user', text: 'Пример переноса' }],
  };

  await fs.mkdir(path.join(folder, '2026-09'), { recursive: true });
  await fs.writeFile(path.join(folder, relative), JSON.stringify(input));

  for (const command of ['dry-run', 'migrate', 'verify', 'export']) {
    const args = [cli, command, '--chats-dir', folder];

    if (command === 'export') {
      args.push('--out', out);
    }

    const { stdout } = await execute(process.execPath, args, {
      cwd: root,
      timeout: 30000,
      env: { ...process.env, GRIGDESK_HOME: root },
    });
    const data = JSON.parse(stdout);

    assert.deepEqual(data.report.errors, []);
    assert.equal(data.report.messages, 1);

    if (command !== 'dry-run') {
      assert.deepEqual(data.verified, { chats: 1, messages: 1 });
    }
  }

  assert.deepEqual(JSON.parse(await fs.readFile(path.join(out, relative), 'utf8')), input);
}

test('Windows ZIP содержит вход переноса и рабочий поток с зависимостями', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'history zip '));
  const runtime = path.join(root, 'server root');

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await stageWindowsServerSources(runtime);
  await checkArchive(runtime, root);
});

test('Android с локальным сервером переносит историю из своего JS-комплекта', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'history probe '));
  const runtime = path.join(root, 'runtime');

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await execute(process.execPath, [probe, runtime], { cwd: root, timeout: 30000 });
  await checkArchive(runtime, root);
});
