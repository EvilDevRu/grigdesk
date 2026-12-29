import { createHash } from 'node:crypto';
import type { Hash } from 'node:crypto';

import { sha256 } from '../../../../../shared/node/hash.ts';
import type { ChatMessage } from '../historyStore.ts';
import type { HistoryDatabase } from './database.ts';
import { messageParts } from './payload.ts';
import type { StepRange } from './steps.ts';

const EMPTY = sha256('[]');

/**
 * Верхняя граница курсора ссылается на последнее сообщение префикса.
 * Добавление после неё не требует менять уже выданные значения.
 */
export function prefixAt(db: HistoryDatabase, tape: number, end: number) {
  if (!end) {
    return EMPTY;
  }

  return db.get<{ prefix: string }>(
    'SELECT prefix FROM messages WHERE tape=? AND pos=?', tape, end - 1,
  )!.prefix;
}

/**
 * Для событий с серверной нумерацией достаточно ссылки на неизменяемые
 * позиции. Размер ответа учитывает запятые, метку и исходные размеры до сжатия.
 */
function extraBytes(db: HistoryDatabase, range: StepRange) {
  let total = 0;

  for (const item of [range, ...(range.more ?? [])]) {
    const count = item.step_end - item.step_from + Number(!!item.marker);
    const bytes = db.get(`SELECT sum(size) AS bytes FROM steps
      WHERE segment=? AND pos>=? AND pos<?`, range.segment, item.step_from, item.step_end);

    total += Number(bytes?.bytes || 0) + Buffer.byteLength(item.marker || '') + count;
  }

  return Math.max(total - 1, 0);
}

/**
 * При переносе копия состояния SHA-256 даёт прежний отпечаток каждого
 * префикса за один проход. Для новых сообщений сохраняем цепочку хэшей,
 * чтобы не перечитывать предыдущие сообщения после перезапуска.
 */
export function messageIdentity(
  db: HistoryDatabase, tape: number, pos: number, row: ChatMessage,
  options: {
    legacy?: Hash;
    largeId?: number;
    live?: StepRange;
    observeText?: (chunk: string) => void;
  },
) {
  const hash = createHash('sha256');
  let size = 0;

  if (pos > 0) {
    options.legacy?.update(',');
  }

  for (const piece of messageParts(db, row, options.largeId, 0, options.observeText)) {
    hash.update(piece);
    options.legacy?.update(piece);
    size += Buffer.byteLength(piece);
  }

  if (options.live) {
    hash.update(JSON.stringify(options.live));
    size += extraBytes(db, options.live);
  }

  const digest = hash.digest('hex');
  const prefix = options.legacy
    ? options.legacy.copy().update(']').digest('hex') : sha256(prefixAt(db, tape, pos) + digest);

  return {
    size,
    digest,
    prefix,
  };
}

/**
 * Редкая правка раннего блока инвалидирует курсоры над ним. Из суффикса
 * читаем только короткие отпечатки, порядок обходим небольшими группами.
 */
export function rehashSuffix(db: HistoryDatabase, tape: number, start: number) {
  let pos = start;
  let previous = prefixAt(db, tape, pos);

  for (;;) {
    const rows = db.all<{ digest: string; pos: number }>(`SELECT digest,pos FROM messages
      WHERE tape=? AND pos>=? ORDER BY pos LIMIT 256`, tape, pos);

    if (!rows.length) {
      return;
    }

    for (const row of rows) {
      if (row.pos !== pos) {
        throw new Error('В ленте пропущена позиция.');
      }

      previous = sha256(previous + row.digest);
      db.run('UPDATE messages SET prefix=? WHERE tape=? AND pos=?', previous, tape, pos++);
    }
  }
}
