import type { HistoryDatabase } from './database.ts';
import { mayContain, queryBits } from './textIndex.ts';
import type { TextIndexRow } from './textIndex.ts';

const CASED = /\p{Cased}/u;
const IGNORABLE = /\p{Case_Ignorable}/u;

/**
 * В JS форма последней греческой сигмы зависит от соседнего символа
 * с регистром. Граница части внутри слова не является концом слова.
 */
function caseOnRight(db: HistoryDatabase, id: number, pos: number) {
  const following = db.rows<{ part: string }>(
    'SELECT part FROM text_chunks WHERE message=? AND pos>? ORDER BY pos', id, pos,
  );

  for (const { part } of following) {
    db.reads.bytes += Buffer.byteLength(part);

    for (const char of JSON.parse(`"${part}"`)) {
      if (!IGNORABLE.test(char)) {
        return CASED.test(char);
      }
    }
  }

  return false;
}

interface Part {
  part: string;
  pos: number;
  cased: number;
}

/**
 * Приведение к нижнему регистру повторяет контекст обычного JS-поиска.
 * Состояние слева известно из индекса. Вправо смотрим только при сигме
 * в конце фрагмента, за которой ещё возможен конец слова.
 */
function lowerPart(db: HistoryDatabase, id: number, row: Part) {
  const text: string = JSON.parse(`"${row.part}"`);
  const right = text.includes('Σ') && /Σ\p{Case_Ignorable}*$/u.test(text) && caseOnRight(db, id, row.pos);

  db.reads.bytes += Buffer.byteLength(row.part);

  return ((row.cased ? 'A' : '.') + text + (right ? 'A' : '.')).toLowerCase().slice(1, -1);
}

/**
 * После пропуска нескольких частей берём лишь окончание соседнего
 * текста, необходимое для совпадения поперёк границы. Даже при очень
 * мелких частях достаточно длины запроса без последнего символа.
 */
function overlap(db: HistoryDatabase, id: number, pos: number, length: number) {
  let tail = '';
  const rows = db.rows<Part>(`SELECT c.part,c.pos,l.cased FROM text_lookup l
    JOIN text_chunks c USING(message,pos)
    WHERE l.message=? AND l.pos<? ORDER BY l.pos DESC`, id, pos);

  for (const row of rows) {
    tail = lowerPart(db, id, row).slice(tail.length - length) + tail;

    if (tail.length >= length) {
      break;
    }
  }

  return tail;
}

/**
 * Битовая карта указывает на возможное окончание совпадения в части.
 * Окончательный ответ даёт indexOf. При последовательных попаданиях
 * граница переиспользуется без повторного чтения соседнего фрагмента.
 */
function largeMatch(db: HistoryDatabase, id: number, query: string) {
  const bits = queryBits(query);
  const indexes = db.rows<TextIndexRow>('SELECT * FROM text_lookup WHERE message=? ORDER BY pos', id);
  const length = query.length - 1;
  let previous = -1;
  let tail = '';

  for (const row of indexes) {
    db.reads.bytes += row.mask.byteLength;

    if (bits.length && !mayContain(row.mask, bits)) {
      continue;
    }
    if (length && row.pos !== previous + 1) {
      tail = overlap(db, id, row.pos, length);
    }

    const { part } = db.get<{ part: string }>(
      'SELECT part FROM text_chunks WHERE message=? AND pos=?', id, row.pos,
    )!;
    const full = tail + lowerPart(db, id, { ...row, part });
    const index = full.indexOf(query);

    if (index >= 0) {
      return row.folded_offset - tail.length + index;
    }

    previous = row.pos;
    tail = length ? full.slice(-length) : '';
  }

  return -1;
}

/**
 * Позиция относится к нижнему регистру, а срез делаем в исходном тексте.
 * Это прежнее поведение клиента при расширении букв. Индекс смещений
 * находит начало среза без повторного прохода по ранним частям.
 */
export function largeSnippet(db: HistoryDatabase, id: number, query: string) {
  const index = largeMatch(db, id, query);

  if (index < 0) {
    return null;
  }

  const start = Math.max(0, index - 24);
  const end = index + 72;
  const rows = db.rows<{ part: string; raw_offset: number }>(`SELECT c.part,l.raw_offset
    FROM text_lookup l INDEXED BY text_raw JOIN text_chunks c USING(message,pos)
    WHERE l.message=? AND l.raw_offset>=(SELECT max(raw_offset) FROM text_lookup
      WHERE message=? AND raw_offset<=?) AND l.raw_offset<? ORDER BY l.raw_offset`, id, id, start, end);
  let snippet = index > 24 ? '…' : '';

  for (const { part, raw_offset } of rows) {
    const text: string = JSON.parse(`"${part}"`);

    db.reads.bytes += Buffer.byteLength(part);
    snippet += text.slice(Math.max(0, start - raw_offset), end - raw_offset);
  }

  return snippet;
}
