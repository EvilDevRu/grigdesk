import { constants, promises as fs } from 'node:fs';
import path from 'node:path';

import type { ExternalCliDefinition } from './inventoryTypes.ts';
import { windowsNpmEntry, windowsCommandSuffixes } from './windowsNpmEntry.ts';
import type { BashCommandState } from './bashEnvironment.ts';
import type { UserCliEnvironment } from './userCliEnvironment.ts';

type DesktopPlatform = 'win32' | 'darwin' | 'android';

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
    if (env.HOME) {
      entries.push(paths.join(env.HOME, '.local/bin'));
    }

    if (platform === 'darwin') {
      entries.push('/opt/homebrew/bin', '/usr/local/bin');
    }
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
  cliName = 'mcode', definition?: ExternalCliDefinition,
): Promise<UserCliEnvironment> {
  const directories = desktopCliDirectories(env, original, platform);
  const missing = { kind: 'missing', path: '' } as const;

  /**
   * Проверка не запускает код из PATH. Внешний Node и вход npm могут быть
   * в разных папках, поэтому порядок для каждой команды проверяем отдельно.
   */
  const find = async (command: string): Promise<BashCommandState> => {
    for (const dir of directories) {
      const files = platform === 'win32' && command === cliName && definition
        ? await windowsCliCandidates(dir, definition) : [desktopCliEntry(dir, command, platform)];

      for (const file of files) {
        if (await fs.stat(file).then((stat) => stat.isFile(), () => false)
          && await fs.access(file, constants.X_OK).then(() => true, () => false)) {
          return { kind: 'file', path: file };
        }
      }
    }

    return missing;
  };

  const [node, cli] = await Promise.all([find('node'), find(cliName)]);
  const selected = { ...env, PATH: directories.join(platform === 'win32' ? ';' : ':') };

  return {
    env: selected,
    loginEnv: selected,
    node,
    cli,
    npm: missing,
  };
}

/**
 * Один каталог соответствует одному разрешению имени. Физический npm entry
 * распознаётся раньше обёрток; посторонняя команда в другом каталоге видна в описи.
 */
export async function windowsCliCandidates(directory: string, definition: ExternalCliDefinition) {
  const root = path.join(directory, 'node_modules', definition.packageId);
  const npm = await windowsNpmEntry(root, definition.packageId, definition.binName);

  return npm ? [npm] : windowsCommandSuffixes.map((suffix) =>
    path.join(directory, definition.binName + suffix));
}
