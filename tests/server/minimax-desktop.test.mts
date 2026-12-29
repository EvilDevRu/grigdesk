import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  desktopCliDirectories, desktopCliEntry,
} from '../../server/src/lib/providerInstall/desktopCli.ts';

test('MiniMax проходит обнаружение, вход, ACP, MCP и освобождение lease на текущей ОС',
  { timeout: 60000 }, async () => {
    const script = fileURLToPath(new URL('./fixtures/minimax-desktop.mts', import.meta.url));
    const { stdout } = await promisify(execFile)(process.execPath, [script], { timeout: 50000 });

    assert.equal(stdout.trim(), 'minimax-desktop-ok');
  });

test('Windows выбирает физический npm entry рядом с mcode.cmd без вызова оболочки', () => {
  const prefix = 'C:\\Users\\Пётр Иванов\\AppData\\Roaming\\npm';
  const env = {
    APPDATA: path.win32.dirname(prefix),
    npm_config_prefix: 'C:\\My Node',
  };
  const directories = desktopCliDirectories(env, 'C:\\bin;.;relative;C:\\My Node;;C:\\bin', 'win32');

  assert.deepEqual(directories, ['C:\\bin', 'C:\\My Node', prefix]);
  assert.equal(desktopCliEntry(prefix, 'mcode', 'win32'),
    prefix + '\\node_modules\\@minimax-ai\\code\\cli.js');
  assert.equal(desktopCliEntry(prefix, 'node', 'win32'), prefix + '\\node.exe');
});

test('macOS сохраняет исходный PATH, добавляет внешний npm и штатные пути Homebrew', () => {
  const list = desktopCliDirectories({ npm_config_prefix: '/Users/user/my npm' },
    '/opt/selected/bin:/usr/bin::bin:/bin', 'darwin');

  assert.deepEqual(list, ['/opt/selected/bin', '/usr/bin', '/bin', '/Users/user/my npm/bin',
    '/opt/homebrew/bin', '/usr/local/bin']);
  assert.equal(desktopCliEntry(list[0]!, 'mcode', 'darwin'), '/opt/selected/bin/mcode');
});
