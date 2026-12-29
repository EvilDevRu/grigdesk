import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { ChatHistoryError } from '../historyError.ts';

export const OWNER_FILE = '.history-owner.sqlite';
const owners = new Set<string>();

/**
 * База и вспомогательные файлы живут в одном приватном каталоге.
 * Пропажа разрешена при создании, ссылка никогда не принимается за пустой файл.
 */
export async function regularFile(file: string) {
  const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error;
    }

    return null;
  });

  if (stat && (!stat.isFile() || stat.nlink !== 1)) {
    throw new ChatHistoryError('history_path', 'Небезопасный путь к файлу истории.');
  }

  return stat;
}

/**
 * Корень выбирается конфигурацией. Сопоставляем экземпляры по физическому
 * имени, до любых изменений журналов чата и до запуска фоновых операций.
 */
export async function historyRoot(directory: string) {
  await fs.mkdir(directory, {
    recursive: true,
    mode: 0o700,
  });

  if (!(await fs.lstat(directory)).isDirectory()) {
    throw new ChatHistoryError('history_path', 'Ожидалась папка истории без ссылки.');
  }

  return fs.realpath(directory);
}

/**
 * На главном потоке используется только блокировка ОС на пустом файле.
 * Она не зависит от рабочего потока и снимается ядром даже при SIGKILL.
 * Открывать второй дескриптор в этом процессе нельзя из-за правил POSIX.
 */
export async function claimHistory(root: string) {
  const file = path.join(root, OWNER_FILE);
  const busy = new ChatHistoryError('history_busy', 'Папку истории уже использует другой процесс.', {
    statusCode: 503,
  });

  if (owners.has(root)) {
    throw busy;
  }

  owners.add(root);

  let lock: DatabaseSync | undefined;

  try {
    const stat = await regularFile(file);

    if (stat && stat.size !== 0) {
      throw new ChatHistoryError('history_lock', 'Повреждён файл владения историей.');
    }

    for (const suffix of ['-journal', '-shm', '-wal']) {
      await regularFile(file + suffix);
    }

    lock = new DatabaseSync(file);
    // У файла может быть только один писатель. EXCLUSIVE также ждёт ухода
    // читающего конкурента, отчего при нулевом таймауте могут отказать обоим.
    lock.exec('PRAGMA busy_timeout=0; PRAGMA journal_mode=MEMORY; BEGIN IMMEDIATE');
    await fs.chmod(file, 0o600);
  } catch (error) {
    lock?.close();
    owners.delete(root);

    if ([5, 6].includes(Number((error as { errcode?: number }).errcode))) {
      throw busy;
    }

    throw error;
  }

  return () => {
    if (lock) {
      lock.close();
      lock = undefined;
      owners.delete(root);
    }
  };
}
