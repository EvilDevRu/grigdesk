import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtemp, lstat, realpath, writeFile, symlink, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { prepareBrowserSocket } from '../../server/src/lib/browser/browserSocketDirectory.ts';
import { browserRelaySocket } from '../../server/src/lib/browser/factoryBrowserRuntime.ts';

test('SD01: private physical path; regular/symlink/live listener не удаляются', async (t) => {
  const root = await mkdtemp(path.join(await realpath('/tmp'), 'browser-socket-guard-'));
  const file = path.join(root, 'browser/relay.sock');

  t.after(() => rm(root, { recursive: true, force: true }));
  await prepareBrowserSocket(file);
  assert.equal((await lstat(path.dirname(file))).mode & 0o777, 0o700);
  await writeFile(file, 'foreign');
  await assert.rejects(() => prepareBrowserSocket(file), /browser_socket_busy/u);
  assert.equal((await lstat(file)).isFile(), true);
  await rm(file);
  await symlink(path.join(root, 'target'), file);
  await assert.rejects(() => prepareBrowserSocket(file), /browser_socket_busy/u);
  await rm(file);

  const server = net.createServer((socket) => socket.destroy());

  await new Promise<void>((resolve) => server.listen(file, resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  await assert.rejects(() => prepareBrowserSocket(file), /browser_socket_busy/u);
  assert.equal((await lstat(file)).isSocket(), true);
});

test('SD02: длинный путь данных использует физический каталог короткого сокета', async (t) => {
  const temporary = await realpath('/tmp');
  const root = await mkdtemp(path.join(temporary, 'gd-long-relay-'));
  const socket = browserRelaySocket(path.join(root, 'profile'.repeat(16)));
  const directory = path.dirname(socket);

  t.after(async () => {
    await Promise.all([root, directory].map((folder) => rm(folder, { recursive: true, force: true })));
  });

  assert.equal(path.dirname(directory), temporary);
  assert.ok(Buffer.byteLength(socket) <= 100);
  await prepareBrowserSocket(socket);
  assert.equal(await realpath(directory), directory);
});
