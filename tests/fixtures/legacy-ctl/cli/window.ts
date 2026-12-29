import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { Settings } from './commands.ts';
import { printable } from './status.ts';
import { executable, spawnDetached } from './system.ts';
import { plainOutput } from './output.ts';
import type { CliOutput } from './output.ts';

export type WindowStateName = 'open' | 'closed' | 'not_installed' | 'unknown';

/**
 * Прежний CLI выбирает переносимую раскладку по маркеру в каталоге комплекта.
 * В рабочей команде за это отвечает собственная проверка в Go.
 */
export function isPortableBundle(root: string): boolean {
  try {
    const marker = JSON.parse(readFileSync(path.join(root, 'bin/bundle.json'), 'utf8'));

    return marker.format === 1 && marker.kind === 'portable';
  } catch {
    return false;
  }
}

/**
 * Фикстура показывает состояние готового комплекта либо клиента в checkout.
 * Проверка настоящих процессов выполняется в тестах Go-команды.
 */
export function windowAppPath(root: string): string {
  if (isPortableBundle(root)) {
    return path.join(root, 'GrigDesk');
  }

  return path.join(root, 'bin/qt-client/grigdesk-qt');
}

/**
 * Фикстура проверяет доступность исполняемого файла для запуска из меню.
 * Собственное окно при этом не открывается и его процесса в системе нет.
 */
export async function readWindow(root: string, _env: NodeJS.ProcessEnv): Promise<WindowStateName> {
  return await executable(windowAppPath(root)) ? 'closed' : 'not_installed';
}

/**
 * Открывает установленное окно, не дожидаясь сети или состояния systemd.
 * Из .env передаётся только путь ключа; прочее окружение остаётся окружением CLI.
 */
export async function openWindow(
  root: string, settings: Settings, env: NodeJS.ProcessEnv, output: CliOutput = plainOutput,
): Promise<number> {
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) {
    output.error('Нет графического сеанса\n');

    return 1;
  }

  const app = windowAppPath(root);

  if (!await executable(app)) {
    output.error('Соберите Qt-клиент командой grigdesk-ctl build qt.\n');

    return 1;
  }

  const childEnv = { ...env };

  if (settings.windowKeyPath) {
    childEnv.GRIGDESK_WINDOW_KEY_PATH = settings.windowKeyPath;
  }

  try {
    const args = isPortableBundle(root) ? [] : ['--local', String(settings.port)];

    await spawnDetached(app, args, childEnv);
    output.write('Окно открывается\n');

    return 0;
  } catch (error) {
    output.error(printable(error instanceof Error ? error.message : String(error)) + '\n');

    return 1;
  }
}
