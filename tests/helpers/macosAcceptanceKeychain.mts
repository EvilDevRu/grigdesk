import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';

import { execute } from './platformReleaseAcceptance.mts';

/**
 * Даёт двум ad-hoc поколениям один синтетический ключ Keychain на одноразовом runner.
 * Список и default восстанавливаются после завершения всех установленных окон.
 */
export async function configureMacAcceptanceKeychain(t: TestContext, env = process.env): Promise<void> {
  if (process.platform !== 'darwin' || process.env.GRIGDESK_ACCEPTANCE_DISPOSABLE_MAC !== '1') {
    return;
  }

  /**
   * Даёт каждой команде конечный срок и сохраняет только имя операции в ошибке.
   * Сгенерированный пароль связки остаётся внутри фикстуры.
   */
  const security = async (args: string[], allowMissingDefault = false) => {
    try {
      return (await execute('/usr/bin/security', args, { env, timeout: 15_000 })).stdout;
    } catch (error) {
      const failure = error as { code?: number; stderr?: string };

      if (allowMissingDefault && failure.code === 1
        && /(?:a default|the specified) keychain could not be found/iu.test(failure.stderr ?? '')) {
        return '';
      }

      if (args[0] === 'default-keychain' && !args.includes('-s')) {
        console.error('Диагностика чтения default keychain', failure.code, failure.stderr?.trim());
      }

      throw new Error(`candidate_keychain_${args[0]}_failed`);
    }
  };
  await fs.mkdir(path.join(env.HOME!, 'Library', 'Keychains'), { recursive: true, mode: 0o700 });
  await fs.mkdir(path.join(env.HOME!, 'Library', 'Preferences'), { recursive: true, mode: 0o700 });
  const listed = await security(['list-keychains', '-d', 'user']);
  const current = await security(['default-keychain', '-d', 'user'], true);
  const searchList = Array.from(listed.matchAll(/^\s*"([^"\n]+)"\s*$/gmu), (match) => match[1]!);
  const defaultKeychain = current.trim().match(/^"([^"\n]+)"$/u)?.[1];

  if ((current.trim() && !defaultKeychain) || searchList.length !== listed.trim().split('\n').filter(Boolean).length) {
    throw new Error('candidate_keychain_restore_state_invalid');
  }

  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'gd-keychain-')));
  const file = path.join(directory, 'candidate.keychain-db');
  const password = randomBytes(24).toString('hex');
  let created = false;

  t.after(async () => {
    try {
      if (created) {
        await security(['default-keychain', '-d', 'user', '-s', ...(defaultKeychain ? [defaultKeychain] : [])]);
        await security(['list-keychains', '-d', 'user', '-s', ...searchList]);
        await security(['delete-keychain', file]);
      }
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  await security(['create-keychain', '-p', password, file]);
  created = true;
  await security(['unlock-keychain', '-p', password, file]);
  await security(['set-keychain-settings', file]);
  await security(['list-keychains', '-d', 'user', '-s', file]);
  await security(['default-keychain', '-d', 'user', '-s', file]);

  if ((await security(['default-keychain', '-d', 'user'])).trim() !== JSON.stringify(file)) {
    throw new Error('candidate_keychain_wrong_fixture_home');
  }

  // Открытый ACL действует лишь для сгенерированных данных теста на одноразовой ВМ.
  const token = randomBytes(32).toString('base64');

  for (const name of ['GrigDesk', 'grigdesk-desktop', 'Chromium', 'Electron']) {
    for (const account of [name, name + ' Key']) {
      await security([
        'add-generic-password', '-a', account, '-s', name + ' Safe Storage', '-w', token, '-A', file,
      ]);
    }
  }
}
