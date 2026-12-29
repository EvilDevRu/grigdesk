import { promises as fs } from 'node:fs';
import path from 'node:path';

import { readContainedText } from '../../../../shared/node/readContainedText.ts';

// Файл учётных данных самого mcode после `mcode login`; содержимое GrigDesk не читает.
export const MINIMAX_CREDENTIAL_FILE = 'auth.json';
const AUTH_DIRECTORY = 'auth';
const STATE_FILE = 'auth-state.json';
const STATE_LIMIT = 16_384;
const MAX_DEPTH = 4;
const MAX_ENTRIES = 64;

/**
 * После выхода mcode оставляет auth.json на месте. В соседнем файле состояния
 * смотрим только статус, не передаём данные профиля и ошибки разбора в журнал.
 */
async function hasActiveStatus(home: string, directory: string): Promise<boolean> {
  const relative = path.relative(home, path.join(directory, STATE_FILE)).split(path.sep).join('/');

  try {
    const text = await readContainedText(home, relative, STATE_LIMIT);

    if (!text || text.length > STATE_LIMIT) {
      return false;
    }

    const state = JSON.parse(text) as { status?: unknown } | null;

    return state?.status === 'authenticated' || state?.status === 'refreshing';
  } catch {
    return false;
  }
}

/**
 * Находит профиль входа mcode под `<home>/auth`. В старом профиле без файла состояния
 * сохраняем проверку наличия auth.json. Вложенные ссылки не разыменовываются.
 */
export async function findMinimaxCredentialFile(home: unknown): Promise<string | null> {
  if (typeof home !== 'string' || !home) {
    return null;
  }

  const root = path.join(home, AUTH_DIRECTORY);

  if (!(await fs.lstat(root).catch(() => null))?.isDirectory()) {
    return null;
  }

  let level = [root];

  for (let depth = 0; depth < MAX_DEPTH && level.length; depth += 1) {
    const next: string[] = [];

    for (const directory of level) {
      const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
      const sorted = [...entries].sort((left, right) => left.name.localeCompare(right.name));

      for (const entry of sorted.slice(0, MAX_ENTRIES)) {
        const candidate = path.join(directory, entry.name);

        if (entry.isFile() && entry.name === MINIMAX_CREDENTIAL_FILE) {
          const state = entries.find((item) => item.name === STATE_FILE);

          if (!state || (state.isFile() && await hasActiveStatus(home, directory))) {
            return candidate;
          }
        }
        if (entry.isDirectory()) {
          next.push(candidate);
        }
      }
    }

    level = next;
  }

  return null;
}
