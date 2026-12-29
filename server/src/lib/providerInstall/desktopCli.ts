import { constants, promises as fs } from 'node:fs';
import path from 'node:path';

import type { BashCommandState } from './bashEnvironment.ts';
import type { UserCliEnvironment } from './userCliEnvironment.ts';

type DesktopPlatform = 'win32' | 'darwin';

/**
 * Приложение Windows и окно macOS могут стартовать без Bash. Сначала пробуем
 * сохранённый PATH пользователя, затем его prefix npm и штатные пути установки.
 */
export function desktopCliDirectories(env: NodeJS.ProcessEnv, original: string, platform: DesktopPlatform) {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const prefix = env.npm_config_prefix;
  const entries = original.split(paths.delimiter);

  if (prefix && paths.isAbsolute(prefix)) {
    entries.push(windows ? prefix : paths.join(prefix, 'bin'));
  }
  if (windows) {
    if (env.APPDATA) {
      entries.push(paths.join(env.APPDATA, 'npm'));
    }
  } else {
    entries.push('/opt/homebrew/bin', '/usr/local/bin');
  }

  return [...new Set(entries.filter((entry) => windows ? /^[a-z]:[\\/]/iu.test(entry)
    : paths.isAbsolute(entry)).map((entry) => paths.normalize(entry)))];
}

/**
 * npm на Windows создаёт рядом с node_modules сценарии cmd и PowerShell.
 * Ищем сам entry, имя пакета и объявление bin затем проверяет опись.
 */
export function desktopCliEntry(directory: string, command: string, platform: NodeJS.Platform) {
  if (platform === 'win32' && command === 'mcode') {
    return path.win32.join(directory, 'node_modules', '@minimax-ai', 'code', 'cli.js');
  }
  if (platform === 'win32' && command === 'node') {
    return path.win32.join(directory, 'node.exe');
  }

  return (platform === 'win32' ? path.win32 : path.posix).join(directory, command);
}

/**
 * Готовая копия доступна в чате, проверке и конвейере без выполнения rc и
 * сценариев npm. Для изменения установок сохраняется отдельная проверка Bash.
 */
export async function desktopCliEnvironment(
  env: Record<string, string>, original: string, platform: DesktopPlatform,
): Promise<UserCliEnvironment> {
  const directories = desktopCliDirectories(env, original, platform);
  const missing = { kind: 'missing', path: '' } as const;

  /**
   * Проверка не запускает код из PATH. Внешний Node и вход npm могут быть
   * в разных папках, поэтому порядок для каждой команды проверяем отдельно.
   */
  const find = async (command: string): Promise<BashCommandState> => {
    for (const dir of directories) {
      const file = desktopCliEntry(dir, command, platform);

      if (await fs.stat(file).then((stat) => stat.isFile(), () => false)
        && await fs.access(file, constants.X_OK).then(() => true, () => false)) {
        return { kind: 'file', path: file };
      }
    }

    return missing;
  };

  const [node, cli] = await Promise.all([find('node'), find('mcode')]);
  const selected = { ...env, PATH: directories.join(path.delimiter) };

  return {
    env: selected,
    loginEnv: selected,
    node,
    cli,
    npm: missing,
  };
}
