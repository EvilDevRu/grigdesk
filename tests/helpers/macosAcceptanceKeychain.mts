import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

/**
 * Даёт двум ad-hoc поколениям один синтетический ключ Keychain на одноразовом runner.
 * Список и default восстанавливаются после завершения всех установленных окон.
 */
export async function prepareMacAcceptanceKeychain(env: NodeJS.ProcessEnv, executable: string) {
  const home = env.HOME;

  if (process.platform !== 'darwin' || process.env.GRIGDESK_ACCEPTANCE_DISPOSABLE_MAC !== '1'
    || !home || home === process.env.HOME || await fs.realpath(home) !== home) {
    throw new Error('candidate_keychain_private_home_required');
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

      throw new Error(`candidate_keychain_${args[0]}_failed`);
    }
  };
  const keychains = path.join(home, 'Library', 'Keychains');

  await fs.mkdir(keychains, { recursive: true, mode: 0o700 });
  await fs.mkdir(path.join(home, 'Library', 'Preferences'), { recursive: true, mode: 0o700 });
  const listed = await security(['list-keychains', '-d', 'user']);
  const current = await security(['default-keychain', '-d', 'user'], true);
  const searchList = Array.from(listed.matchAll(/^\s*"([^"\n]+)"\s*$/gmu), (match) => match[1]!);
  const defaultKeychain = current.trim().match(/^"([^"\n]+)"$/u)?.[1];

  if ((current.trim() && !defaultKeychain) || searchList.length !== listed.trim().split('\n').filter(Boolean).length) {
    throw new Error('candidate_keychain_restore_state_invalid');
  }

  const directory = await fs.mkdtemp(path.join(keychains, 'candidate-'));
  const file = path.join(directory, 'candidate.keychain-db');
  const password = randomBytes(24).toString('hex');
  const partitions = new Set<string>();
  const entries = ['GrigDesk', 'grigdesk-desktop', 'Electron', 'Chromium'].flatMap((name) =>
    [name, name + ' Key'].map((account) => ({ account, service: name + ' Safe Storage' })));
  let created = false;

  const cleanup = async () => {
    try {
      if (created) {
        await security(['default-keychain', '-d', 'user', '-s', ...(defaultKeychain ? [defaultKeychain] : [])]);
        await security(['list-keychains', '-d', 'user', '-s', ...searchList]);
        await security(['delete-keychain', file]);
      }
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  };

  /** Доступ получает только код того поколения, которое проверяет фикстура. */
  async function authorize(executable: string) {
    if (await fs.realpath(executable) !== executable) {
      throw new Error('candidate_keychain_executable_not_physical');
    }
    const { stderr } = await execute('/usr/bin/codesign', ['-d', '--verbose=4', executable], { timeout: 15_000 });
    const hash = stderr.match(/^CDHash=([a-f0-9]{40})$/mu)?.[1];

    if (!hash) {
      throw new Error('candidate_keychain_executable_hash_missing');
    }
    const partition = 'cdhash:' + hash;

    if (partitions.has(partition)) {
      return;
    }
    partitions.add(partition);
    for (const { account, service } of entries) {
      await security(['set-generic-password-partition-list', '-a', account, '-s', service,
        '-S', Array.from(partitions).join(','), '-k', password, file]);
    }
  }

  try {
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
    for (const { account, service } of entries) {
      await security(['add-generic-password', '-a', account, '-s', service, '-w', token, '-A', file]);
    }

    await authorize(executable);

    return { authorize, cleanup };
  } catch (error) {
    await cleanup().catch((cleanupError: unknown) => {
      throw new AggregateError([error, cleanupError], 'candidate_keychain_setup_cleanup_failed');
    });
    throw error;
  }
}
