import { createHash } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

import { stableMessageKey } from '../../../../../shared/chat/chatMessageIdentity.ts';
import { ChatHistoryError } from '../historyError.ts';
import type { ChatMessage } from '../historyStore.ts';
import { hiddenStepsMarker, MAX_CHAT_STEPS } from '../streamSteps.ts';
import type { ChatStep } from '../streamSteps.ts';
import type { HistoryDatabase } from './database.ts';
import { attemptWindows, droppedSteps } from './stepWindows.ts';
import type { StepWindow } from './stepWindows.ts';

export interface StepRange extends StepWindow {
  segment: number | null;
  more?: StepWindow[];
}

export interface StepBoundary {
  from: number;
  end: number;
  marker?: ChatStep;
}

export interface StepBatch {
  runId: string;
  from: number;
  events: ChatStep[];
}

export interface BlockBoundary extends StepBoundary {
  pending?: StepBatch;
}

interface StepRow {
  data: Uint8Array;
  digest: Uint8Array;
  size: number;
  pos: number;
}

interface Segment {
  id: number;
  high: number;
  state: string;
}

interface PreviousBlock extends StepRange {
  content: string;
  pos: number;
  run: string;
}

export const EMPTY_RANGE: StepRange = {
  segment: null,
  step_from: 0,
  step_end: 0,
  marker: null,
};

/**
 * node:sqlite в ранних поддерживаемых версиях Node обрывает TEXT на NUL.
 * Индексируем JSON-строку, в том числе для составного stableMessageKey.
 */
export function indexKey(value: unknown): string {
  return typeof value === 'string' && value ? JSON.stringify(value) : '';
}

/**
 * У маркера скользящего окна строгая форма. Другие заметки, даже с
 * truncated=true, считаются обычными событиями в исходной позиции.
 */
export function snapshotBoundary(steps: ChatStep[]): StepBoundary {
  const marker = steps[0];
  const dropped = droppedSteps(marker);

  if (steps.length === MAX_CHAT_STEPS && dropped) {
    return {
      from: dropped,
      end: dropped + steps.length - 1,
      marker,
    };
  }

  return { from: 0, end: steps.length };
}

/**
 * Большой результат инструмента сжимается отдельно. Не связываем вызовы
 * по содержимому, даже два совершенно одинаковых шага получают разные номера.
 */
function addEvents(db: HistoryDatabase, segment: number, from: number, events: ChatStep[]) {
  for (const [offset, step] of events.entries()) {
    const raw = Buffer.from(JSON.stringify(step));
    const compressed = raw.length >= 1024 ? deflateRawSync(raw, { level: 1 }) : raw;
    const body = compressed.length < raw.length ? compressed : raw;

    const digest = createHash('sha256').update(raw).digest();

    db.run('INSERT INTO steps(segment,pos,data,size,digest) VALUES(?,?,?,?,?)',
      segment, from + offset, body, raw.length, digest);
  }

  db.run('UPDATE turns SET high=? WHERE id=?', from + events.length, segment);
}

/**
 * Распаковку ограничивает исходный размер единственного шага.
 * Нарушение порядка или пропуск события никогда не превращается в короткую ленту.
 */
function* eventStrings(db: HistoryDatabase, id: number, from: number, end: number, verify = false) {
  let next = from;
  const rows = db.rows<StepRow>(`
    SELECT data,size,pos,digest FROM steps
    WHERE segment=? AND pos>=? AND pos<? ORDER BY pos`, id, from, end);

  for (const row of rows) {
    const data = row.data.byteLength === row.size
      ? Buffer.from(row.data) : inflateRawSync(row.data, { maxOutputLength: row.size });

    if (row.pos !== next++ || data.byteLength !== row.size
      || (verify && !createHash('sha256').update(data).digest().equals(row.digest))) {
      throw new Error('Нарушена последовательность шагов.');
    }

    db.reads.steps++;
    db.reads.bytes += row.size;

    yield data.toString('utf8');
  }

  if (next !== end) {
    throw new Error('Потерян конец ленты шагов.');
  }
}

/**
 * Проверяем также ещё не опубликованные шаги и уже вытесненное начало.
 * Начало импорта может быть сдвинуто к первой сохранённой позиции.
 */
export function verifyEvents(db: HistoryDatabase) {
  const segments = db.rows<Segment & { first: number }>(`SELECT t.id,t.high,t.state,
    CASE WHEN t.origin='live' THEN 0 ELSE
      (SELECT min(pos) FROM steps WHERE segment=t.id) END AS first
    FROM turns t JOIN chats c ON c.tape=t.tape`);

  for (const { id, first, high } of segments) {
    if (!Number.isSafeInteger(first) || first < 0 || first > high
      || db.get('SELECT 1 FROM steps WHERE segment=? AND (pos<0 OR pos>=?)', id, high)) {
      throw new Error('Недопустимый диапазон шагов.');
    }

    for (const step of eventStrings(db, id, first, high, true)) {
      JSON.parse(step);
    }
  }
}

/**
 * Восстанавливаем массив ровно для данной позиции ответа. Пустой массив
 * и отсутствие поля различаются в старых клиентах и в отпечатках курсоров.
 */
export function readSteps(db: HistoryDatabase, range: StepRange): ChatStep[] {
  const events: ChatStep[] = [];

  for (const window of [range, ...(range.more ?? [])]) {
    if (window.marker) {
      events.push(JSON.parse(window.marker));
    }
    if (range.segment !== null) {
      for (const raw of eventStrings(db, range.segment, window.step_from, window.step_end)) {
        events.push(JSON.parse(raw));
      }
    }
  }

  return events;
}

/**
 * Сверяем каждый элемент на том же месте. Равный суффикс команды
 * без подтверждения абсолютных позиций не доказывает тождество снимков.
 */
function equalEvents(db: HistoryDatabase, id: number, from: number, end: number, events: ChatStep[]) {
  let i = 0;

  for (const raw of eventStrings(db, id, from, end)) {
    if (raw !== JSON.stringify(events[i++])) {
      return false;
    }
  }

  return true;
}

/**
 * Смежность в файле сама по себе не подтверждает продолжение снимка.
 * Не используем оборванный блок, нецелый номер и идентификаторы чужого типа.
 */
function completeSnapshot(row: ChatMessage) {
  return row.serverCanonical === true && row.role === 'assistant'
    && (row.kind === 'assistant-block' || (row.kind === undefined && !!indexKey(row.turnId)))
    && !!indexKey(row.assistantMessageId) && !!indexKey(row.runId)
    && Number.isSafeInteger(row.sequence) && Number(row.sequence) > 0
    && (row.parentTurnId === undefined || !!indexKey(row.parentTurnId))
    && (row.turnId === undefined || !!indexKey(row.turnId))
    && !row.abandoned && row.complete !== false && !row.stopped && !row.interruptedBy;
}

/**
 * При переносе использовать можно только непосредственно предшествующий
 * канонический блок с другим id и возрастающим номером этого же запуска.
 * У старых блоков часто нет идентификатора вопроса. Если он известен у
 * одного из соседей, требуем подтверждение и у второго.
 */
function previousSegment(db: HistoryDatabase, tape: number, pos: number, row: ChatMessage) {
  if (!completeSnapshot(row)) {
    return;
  }

  const previous = db.get<PreviousBlock>(`
    SELECT content,segment,step_from,step_end,marker,run,pos FROM messages
    WHERE tape=? AND pos=? AND kind='assistant-block' AND role='assistant'`, tape, pos - 1);

  if (!previous?.segment || previous.run !== indexKey(row.runId)) {
    return;
  }

  const block: ChatMessage = JSON.parse(previous.content);

  if (completeSnapshot(block) && block.assistantMessageId !== row.assistantMessageId
    && Number(block.sequence) < Number(row.sequence) && block.parentTurnId === row.parentTurnId
    && block.turnId === row.turnId) {
    const duplicate = db.get(`SELECT 1 FROM messages
      WHERE tape=? AND stable<>'' AND stable IN (?,?) AND pos<? LIMIT 1`,
    tape, indexKey(stableMessageKey(block)), indexKey(stableMessageKey(row)), previous.pos);
    const reordered = db.get(`SELECT 1 FROM messages
      WHERE tape=? AND run=? AND block=1 AND seq>=? AND pos<? LIMIT 1`,
    tape, previous.run, Number(block.sequence), previous.pos);
    const completed = db.get(`SELECT 1 FROM messages WHERE tape=? AND run=?
      AND role='assistant' AND kind<>'assistant-block' AND pos<? LIMIT 1`,
    tape, previous.run, previous.pos);

    if (!duplicate && !reordered && !completed) {
      return previous;
    }
  }
}

/**
 * Старые неоднозначные снимки получают отдельный сегмент. У записи
 * совместимости appendSteps источник и runId известны непосредственно автору.
 */
export function saveSnapshot(
  db: HistoryDatabase,
  tape: number,
  pos: number,
  row: ChatMessage,
  importing: boolean,
): StepRange {
  const steps = row.steps as ChatStep[];

  if (!steps.length) {
    return EMPTY_RANGE;
  }

  const { from, end, marker } = snapshotBoundary(steps);
  const events = marker ? steps.slice(1) : steps;
  const run = indexKey(row.runId);
  const previous = importing ? previousSegment(db, tape, pos, row) : run && db.get<StepRange>(`
    SELECT m.segment,m.step_from,m.step_end,m.marker FROM messages m
    JOIN turns t ON t.id=m.segment
    WHERE m.tape=? AND m.run=? AND t.origin='snapshot' AND m.pos<=? ORDER BY m.pos DESC LIMIT 1`,
  tape, run, pos);
  const overlap = previous ? previous.step_end - from : 0;
  let segment: number;

  // Старый писатель клал в каждый блок копию одного накопительного массива
  // без сброса. Равный снимок соседнего блока — те же события с теми же
  // временами, а не повторные действия: для них хватает той же сверки,
  // что и для прироста. Проекция обоих блоков читается обратно без потерь.
  if (previous && previous.segment && overlap > 0 && from >= previous.step_from
    && end >= previous.step_end
    && (!importing || events.slice(0, overlap).every((step) => Number.isFinite(step?.at)))
    && (events.length === overlap || db.get('SELECT high FROM turns WHERE id=?', previous.segment)?.high
      === previous.step_end)
    && equalEvents(db, previous.segment, from, previous.step_end, events)) {
    segment = previous.segment;

    if (overlap < events.length) {
      addEvents(db, segment, previous.step_end, events.slice(overlap));
    }
  } else {
    segment = Number(db.run(`INSERT INTO turns(tape,run,origin,state,high)
      VALUES(?,?,'snapshot','saved',?)`, tape, run, from).lastInsertRowid);
    addEvents(db, segment, from, events);
  }

  return {
    segment,
    step_from: from,
    step_end: end,
    marker: marker ? JSON.stringify(marker) : null,
  };
}

/**
 * Повтор порции после потерянного ACK подтверждается по тем же позициям.
 * При пропуске или смене данных продолжать последовательность запрещено.
 */
export function appendEvents(db: HistoryDatabase, tape: number, batch: StepBatch) {
  const run = indexKey(batch.runId);

  db.run(`INSERT OR IGNORE INTO turns(tape,run,origin,state,high) VALUES (?,?,'live','running',0)`,
    tape, run);

  const segment = db.get<Segment>(`
    SELECT id,high,state FROM turns WHERE tape=? AND run=? AND origin='live'`, tape, run)!;
  const end = batch.from + batch.events.length;
  const shared = Math.min(end, segment.high);

  if (!run || !Number.isSafeInteger(batch.from) || !Number.isSafeInteger(end)
    || batch.from < 0 || batch.from > segment.high || (segment.state !== 'running' && end > segment.high)
    || !equalEvents(db, segment.id, batch.from, shared, batch.events)) {
    throw new ChatHistoryError('history_step_conflict', 'Нарушен порядок шагов хода.');
  }

  if (end > segment.high) {
    addEvents(db, segment.id, shared, batch.events.slice(shared - batch.from));
  }
}

/**
 * После потери подтверждения блока сверяем остаток в транзакции самого
 * блока. При конфликте позиций сохраняем текст без спорной ссылки.
 * Ошибки диска откатывают и текст, и добавленные позиции.
 */
export function blockRange(db: HistoryDatabase, tape: number, runId: string, span: BlockBoundary) {
  const { pending } = span;

  if (pending) {
    if (pending.runId !== runId || pending.from + pending.events.length !== span.end) {
      return;
    }

    try {
      appendEvents(db, tape, pending);
    } catch (error) {
      if (error instanceof ChatHistoryError && error.code === 'history_step_conflict') {
        return;
      }

      throw error;
    }
  }

  return liveRange(db, tape, runId, span, false);
}

/**
 * Принятый итог или его резервный файл может содержать несколько окон
 * автопродолжения. Сверяем каждое поле на исходной позиции до конца запуска.
 * Служебная плашка смены сессии, если была, предшествует шагам исполнителя.
 */
export function replayRange(
  db: HistoryDatabase, tape: number, runId: string, steps: ChatStep[], liveStepEnd?: number,
) {
  const segment = db.get<Segment>(`SELECT id,high,state FROM turns
    WHERE tape=? AND run=? AND origin='live'`, tape, indexKey(runId));

  if (!segment?.high || !steps.length) {
    return;
  }

  const ranges = attemptWindows(steps);
  const end = ranges?.at(-1)?.step_end;

  if (!ranges || !end) {
    return;
  }

  const offset = segment.high - end;

  // Только собственное окно ещё открытого запуска может достроить хвост.
  // В одной транзакции с итогом сверяем каждую пересекающуюся позицию.
  if (offset < 0 && liveStepEnd === end && Number.isSafeInteger(end) && segment.state === 'running'
    && ranges.length === 1 && steps.length <= MAX_CHAT_STEPS) {
    const window = ranges[0]!;
    const start = window.step_from;
    const events = window.marker ? steps.slice(1) : steps;

    if (start >= segment.high || !equalEvents(db, segment.id, start, segment.high, events)) {
      return;
    }

    addEvents(db, segment.id, segment.high, events.slice(segment.high - start));

    return { segment: segment.id, ...window };
  }

  if (offset === 1) {
    const first = eventStrings(db, segment.id, 0, 1);

    for (const raw of first) {
      if (JSON.parse(raw)?.k !== 'note') {
        return;
      }
    }
  } else if (offset !== 0) {
    return;
  }

  let cursor = 0;

  for (const range of ranges) {
    range.step_from += offset;
    range.step_end += offset;
    cursor += Number(!!range.marker);

    const next = cursor + range.step_end - range.step_from;

    if (!equalEvents(db, segment.id, range.step_from, range.step_end, steps.slice(cursor, next))) {
      return;
    }

    cursor = next;
  }

  const [first, ...more] = ranges;

  return {
    segment: segment.id,
    ...first!,
    ...(more.length ? { more } : {}),
  };
}

/**
 * Упавший исполнитель не передал итоговый массив. Восстанавливаем окно
 * строго из уже зафиксированных порций своего запуска, включая обрезку.
 */
export function recoveredBoundary(
  db: HistoryDatabase, tape: number, runId: string, at: number,
): StepBoundary | undefined {
  const end = Number(db.get(`SELECT high FROM turns WHERE tape=? AND run=? AND origin='live'`,
    tape, indexKey(runId))?.high);

  if (end > MAX_CHAT_STEPS) {
    const from = end - MAX_CHAT_STEPS + 1;

    return {
      from,
      end,
      marker: hiddenStepsMarker(from, at),
    };
  }

  return end > 0 ? { from: 0, end } : undefined;
}

/**
 * Блок ссылается только на уже подтверждённые события. Завершение
 * запуска и его последняя видимая граница публикуются вместе с итогом.
 */
export function liveRange(
  db: HistoryDatabase, tape: number, runId: unknown, span: StepBoundary, done: boolean,
): StepRange {
  const segment = db.get<Segment>(`SELECT id,high,state FROM turns
    WHERE tape=? AND run=? AND origin='live'`, tape, indexKey(runId));

  if (!segment && !span.end) {
    return EMPTY_RANGE;
  }
  if (!segment || !Number.isSafeInteger(span.from) || !Number.isSafeInteger(span.end)
    || span.end > segment.high || span.from < 0 || span.end < span.from) {
    throw new ChatHistoryError('history_step_missing', 'Отсутствуют шаги закрытого блока.');
  }
  if (done) {
    db.run("UPDATE turns SET state='done' WHERE id=?", segment.id);
  }

  return {
    segment: segment.id,
    step_from: span.from,
    step_end: span.end,
    marker: span.marker ? JSON.stringify(span.marker) : null,
  };
}
