import type { Stats } from 'node:fs';

import {
  DIRECTORY_LOCK_SUFFIXES, directoryLockOwnedBy, directoryLockState, type DirectoryLockReference as HeldLock,
} from './directoryLock.ts';

export type LockReason = 'locked' | 'lock-unknown' | 'current' | null;

/**
 * После освобождения блокировки некоторое время может жить её служебная копия.
 * Эта запись больше не даёт прав на использование исходного каталога.
 */
export function lockSidecar(name: string): boolean {
  return /\.(?:release|stale)-[0-9a-f]{32}$/u.test(name)
    || /\.(?:lock|install-lock)\.(?:release|stale)-/u.test(name);
}

/**
 * Проверки у корня и внутри дерева используют общий набор суффиксов.
 * Для вложенных обычных файлов дополнительные исключения задаёт nestedGuard.
 */
export function lockName(name: string): boolean {
  return DIRECTORY_LOCK_SUFFIXES.some((suffix) => name.endsWith(suffix)) || name === 'lock';
}

/**
 * Файл .git может указывать на подключённую рабочую копию. Сохраняем её,
 * даже если единственный *.lock внутри — список зависимостей вроде yarn.lock.
 * У самого кандидата, его предков и в .locks неизвестная запись закрывает доступ.
 */
export function nestedGuard(name: string, regular: boolean, packageLocks: boolean) {
  if (regular && name === '.git' && !packageLocks) {
    return 'worktree';
  }

  return packageLocks || lockName(name) && !(regular && name.endsWith('.lock')) ? 'lock' : null;
}

/**
 * Только точный собственный token позволяет не считать lock чужой активной работой.
 * Возраст lock никогда не служит доказательством смерти процесса.
 */
export async function lockReason(directory: string, held: readonly HeldLock[]): Promise<LockReason> {
  for (const own of held) {
    if (directory === own.path && await directoryLockOwnedBy(directory, own.owner)) {
      return null;
    }
  }

  const state = await directoryLockState(directory);

  return state === 'alive' ? 'locked' : state === 'unknown' ? 'lock-unknown' : null;
}

/**
 * В поточном просмотре вложенные блокировки проверяются прямо при обходе.
 * Каталоги и ссылки неизвестного владельца закрывают доступ так же, как при обычной уборке.
 */
export function storageEntryLock(
  parent: string, parentName: string, name: string, info: Stats,
): Promise<LockReason> | LockReason {
  if (name === 'owner.json') {
    return lockReason(parent + '/.', []);
  }

  if (name === '.locks' && !info.isDirectory()) {
    return 'lock-unknown';
  }

  const guard = nestedGuard(name, info.isFile(), parentName === '.locks');

  if (guard === 'worktree') {
    return 'current';
  }

  if (!lockSidecar(name) && guard === 'lock') {
    return lockReason(parent + '/' + name, []);
  }

  return null;
}
