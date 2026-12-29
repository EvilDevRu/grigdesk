import type { HistoryDatabase } from './database.ts';
import { dropMessage } from './messages.ts';

const LIMIT = 512 * 1024;

/**
 * Закрытая лента невидима читателям. Отдельно освобождаем фрагменты
 * огромного текста, чтобы каскад удаления не раздул журнал целиком.
 */
function clearMessages(db: HistoryDatabase, tape: number) {
  const oldest = db.all<{
    id: number;
    large: number;
    size: number;
  }>(`SELECT id,large,size
    FROM messages WHERE tape=? ORDER BY pos LIMIT 64`, tape);
  let bytes = 0;

  for (const { id, large, size } of oldest) {
    if (large) {
      const result = db.run(`DELETE FROM text_chunks WHERE message=?
        AND pos IN (SELECT pos FROM text_chunks WHERE message=? ORDER BY pos LIMIT 8)`, id, id);

      if (result.changes) {
        return true;
      }
    }

    dropMessage(db, id);
    bytes += size;

    if (bytes >= LIMIT) {
      break;
    }
  }

  return oldest.length > 0;
}

/**
 * Удаляем дочерние шаги лишь после сообщений. За одну транзакцию нельзя
 * убирать неограниченный сегмент даже при маленьком числе ответов.
 */
function clearSegments(db: HistoryDatabase, tape: number) {
  const segments = db.all<{ id: number }>('SELECT id FROM turns WHERE tape=? LIMIT 64', tape);
  let bytes = 0;
  let left = 512;

  for (const { id } of segments) {
    const sizes = db.all<{ pos: number; size: number }>(
      'SELECT pos,size FROM steps WHERE segment=? ORDER BY pos LIMIT ?', id, left,
    );
    let last = -1;

    for (const { pos, size } of sizes) {
      bytes += size;
      last = pos;
      left--;

      if (bytes >= LIMIT) {
        break;
      }
    }

    db.run('DELETE FROM steps WHERE segment=? AND pos<=?', id, last);

    if (bytes >= LIMIT || left === 0) {
      return true;
    }

    db.run('DELETE FROM turns WHERE id=?', id);
  }

  return segments.length > 0;
}

/**
 * Прерывание безопасно в любом месте. Следующий вызов или запуск сервера
 * продолжит с ещё не освобождённой строки, страницы повторно использует SQLite.
 */
export function collectBatch(db: HistoryDatabase) {
  const row = db.get(`SELECT id FROM tapes WHERE retired=1 AND
    NOT EXISTS (SELECT 1 FROM chats WHERE tape=tapes.id) LIMIT 1`);

  if (!row) {
    return false;
  }

  const tape = Number(row.id);

  db.transaction(() => {
    if (!clearMessages(db, tape) && !clearSegments(db, tape)) {
      db.run('DELETE FROM tapes WHERE id=?', tape);
    }
  });

  return true;
}

/**
 * Между транзакциями даём приоритет очереди интерактивных команд.
 * При ошибке диска отложим работу до следующего сигнала или старта.
 */
export function collector(db: HistoryDatabase) {
  let timer: NodeJS.Timeout | undefined;

  const schedule = () => {
    timer ??= setTimeout(() => {
      timer = undefined;

      try {
        if (collectBatch(db)) {
          schedule();
        }
      } catch {
        process.emitWarning('Не завершена фоновая уборка истории. Проверьте диск.');
      }
    }, 5);
  };

  return {
    schedule,
    stop: () => clearTimeout(timer),
  };
}
