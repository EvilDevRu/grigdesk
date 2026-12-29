import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

import { PROFILE_RE } from '../profiles.ts';
import type { ProjectRepoRef } from '../projects.ts';

export interface ProjectPathsConfig {
  factoryHome?: string;
  profilesDir: string;
}

const execute = promisify(execFile);
const script = [
  'source "$1" >/dev/null 2>&1 || exit 1',
  'printf "%s\\036" "${PROFILE_TRIAGE_REPOS-}"',
].join('\n');

/**
 * Чат, паспорт проекта и обновление Git используют одни исходные репозитории.
 * Старое имя переменной остаётся частью профиля. Путь передаём отдельным аргументом.
 */
export async function loadProfileRepos(
  { factoryHome, profilesDir }: ProjectPathsConfig,
  name: string,
  { strict = false } = {},
): Promise<ProjectRepoRef[]> {
  if (!factoryHome || !profilesDir || !PROFILE_RE.test(name)) {
    if (strict) {
      throw new Error('Не заданы пути чтения профиля проекта.');
    }

    return [];
  }

  const file = path.join(profilesDir, name, 'profile.sh');
  const options = {
    env: {
      ...process.env,
      FACTORY_HOME: factoryHome,
      FACTORY_PROFILES_DIR: profilesDir,
    },
    timeout: 10_000,
  };

  try {
    const { stdout } = await execute('bash', ['-c', script, 'profile-repos', file], options);
    const end = stdout.indexOf('\x1e');

    // Даже exit 0 внутри профиля прерывает чтение до вывода списка корней.
    if (end < 0 || end !== stdout.length - 1) {
      throw new Error('Профиль не вернул список репозиториев.');
    }

    const repos: ProjectRepoRef[] = [];

    for (const pair of stdout.slice(0, end).split(/\s+/)) {
      const separator = pair.indexOf(':');

      if (separator > 0 && separator < pair.length - 1) {
        repos.push({
          key: pair.slice(0, separator),
          dir: pair.slice(separator + 1),
        });
      }
    }

    return repos;
  } catch {
    // Снимок перед удалением проекта требует подтверждённых путей.
    // Для обычного списка при отказе чтения остаются пути из паспорта.
    if (strict) {
      throw new Error('Не удалось прочитать корни профиля проекта.');
    }

    return [];
  }
}
