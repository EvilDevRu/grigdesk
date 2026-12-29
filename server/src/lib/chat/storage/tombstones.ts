import { sha256 } from '../../../../../shared/node/hash.ts';
import { ChatHistoryError } from '../historyError.ts';
import type { HistoryDatabase } from './database.ts';
import { isChatId } from './identity.ts';

interface Tombstone {
  id: string;
  deleted_at: number;
  digest: string;
}

function digest(id: string, at: number) {
  return sha256(JSON.stringify([id, at]));
}

/**
 * Удаления монотонны. Отпечаток и общий счётчик меняются вместе
 * с удаляемой карточкой или с активацией импортированного списка.
 */
export function rememberDeletion(db: HistoryDatabase, id: string, at: number) {
  db.run('INSERT INTO tombstones(id,deleted_at,digest) VALUES(?,?,?)', id, at, digest(id, at));
  db.run("UPDATE settings SET value=value+1 WHERE key='deleted_count'");
}

/**
 * Даже если структуры SQLite исправны, замена идентификатора памятки
 * разрешила бы восстановление чужого чата. Сверяем до допуска записей.
 */
export function verifyDeletions(db: HistoryDatabase) {
  const invalid = new ChatHistoryError('history_inconsistent', 'Повреждены сведения об удалении чатов.');
  let count = 0;

  for (const row of db.rows<Tombstone>('SELECT id,deleted_at,digest FROM tombstones')) {
    if (!isChatId(row.id) || !Number.isFinite(row.deleted_at)
      || row.digest !== digest(row.id, row.deleted_at)) {
      throw invalid;
    }

    count++;
  }

  if (String(count) !== db.setting('deleted_count')) {
    throw invalid;
  }
}
