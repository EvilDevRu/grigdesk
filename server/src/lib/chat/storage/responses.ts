import { randomUUID } from 'node:crypto';
import {
  closeSync, lstatSync, mkdirSync, openSync, readdirSync, statfsSync, unlinkSync, writeSync,
} from 'node:fs';
import path from 'node:path';

import { ChatHistoryError } from '../historyError.ts';
import { storagePaths } from './paths.ts';

const CAPACITY = 4 * 1024 ** 3;
const LIMIT = 8;
const RESPONSE_NAME = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}\.json$/u;
const RESERVE = 64 * 1024 ** 2;

/**
 * Закрытый каталог одноразовых выдач принадлежит текущему процессу.
 * После перезапуска допускается уборка только файлов с известным именем.
 */
function inspect(root: string, clean: boolean) {
  const { spool } = storagePaths(root);

  mkdirSync(spool, {
    recursive: true,
    mode: 0o700,
  });

  if (!lstatSync(spool).isDirectory()) {
    throw new ChatHistoryError('history_path', 'Небезопасный путь к временной выдаче.');
  }

  let bytes = 0;
  let count = 0;

  for (const name of readdirSync(spool)) {
    const file = path.join(spool, name);
    let stat;

    try {
      stat = lstatSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        continue;
      }

      throw error;
    }

    if (!stat.isFile() || stat.nlink !== 1 || !RESPONSE_NAME.test(name)) {
      throw new ChatHistoryError('history_path', 'Посторонние данные в каталоге временных выдач.');
    }
    if (clean) {
      unlinkSync(file);
    }

    count++;
    bytes += stat.size;
  }

  return {
    spool,
    count,
    bytes,
  };
}

/**
 * В начале работы процесса у старых снимков уже нет читателей.
 * Перезапуск только рабочего потока не даёт такого права.
 */
export function cleanResponses(root: string) {
  inspect(root, true);
}

/**
 * Для старого полного GET и одной особо длинной реплики готовим снимок
 * одной версии до HTTP 200. Медленный получатель не удерживает WAL и writer.
 */
export function saveResponse(root: string, estimate: number, parts: Iterable<string>) {
  const { spool, count, bytes } = inspect(root, false);
  const stat = statfsSync(spool);

  if (count >= LIMIT || bytes + estimate > CAPACITY) {
    throw new ChatHistoryError('history_capacity', 'Откройте историю по страницам.', { statusCode: 503 });
  }
  if (stat.bavail * stat.bsize < estimate + RESERVE) {
    throw new ChatHistoryError('ENOSPC', 'Недостаточно места для выдачи истории.', { statusCode: 507 });
  }

  const file = path.join(spool, randomUUID() + '.json');
  const fd = openSync(file, 'wx', 0o600);
  let size = 0;

  try {
    try {
      for (const part of parts) {
        const data = Buffer.from(part);
        let offset = 0;

        while (offset < data.length) {
          const written = writeSync(fd, data, offset, data.length - offset);

          if (!written) {
            throw new Error('Временная выдача записана не полностью.');
          }

          offset += written;
        }

        size += data.length;
      }
    } finally {
      closeSync(fd);
    }

    return { file, size };
  } catch (error) {
    unlinkSync(file);

    throw error;
  }
}
