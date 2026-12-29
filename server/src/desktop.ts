import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { configureDarwinProcessHelper } from '../../shared/node/processIdentity.ts';
import { bindDesktopPipe } from './lib/desktopParent.ts';

/**
 * Обычная команда запуска сервера работает самостоятельно. В локальной паре
 * до первого чтения настроек подключаем канал жизни окна и штатную проверку PID.
 */
async function startDesktopServer() {
  const args = process.argv.slice(2);

  if (args.length === 1 && args[0] === '--desktop-child' && !process.stdin.isTTY) {
    bindDesktopPipe(process.stdin);
  } else if (args.length !== 0) {
    throw new Error('Для отдельного сервера запустите GrigDesk Server без аргументов.');
  }

  if (process.platform === 'darwin') {
    const helper = path.join(__dirname, 'runtime/darwin-tools/process-identity');

    await configureDarwinProcessHelper(helper, await readFile(helper + '.sha256', 'utf8'));
    delete process.env.XDG_RUNTIME_DIR;
  }

  process.env.GRIGDESK_PORT ||= '8140';
  await import('./app.ts');
}

void startDesktopServer().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
