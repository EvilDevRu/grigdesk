import type { Hash } from 'node:crypto';

import { isIntermediateReply } from '../../../../../shared/chat/chatListProjection.ts';
import { stableMessageKey } from '../../../../../shared/chat/chatMessageIdentity.ts';
import { ChatHistoryError } from '../historyError.ts';
import type { ChatMessage } from '../historyStore.ts';
import type { HistoryDatabase } from './database.ts';
import type { LargeText } from './legacyReader.ts';
import { splitMessage } from './payload.ts';
import { indexText } from './searchTerms.ts';
import { messageIdentity, rehashSuffix } from './prefix.ts';
import { EMPTY_RANGE, indexKey, liveRange, saveSnapshot } from './steps.ts';
import type { StepBoundary, StepRange } from './steps.ts';
import { storeWindows } from './stepWindows.ts';

interface WriteOptions {
  large?: LargeText;
  id?: number;
  legacy?: Hash;
  live?: StepBoundary;
  retained?: StepRange;
}

/**
 * Физическая вставка ровно одной строки в уже выделенную позицию.
 * Привязка шагов, вложения, текст, размеры и индексы входят в тот же commit.
 */
export function insertMessage(
  db: HistoryDatabase, tape: number, pos: number, input: ChatMessage, options: WriteOptions = {},
) {
  const { legacy, id, large, live, retained } = options;
  const row = live || retained ? { ...input, steps: [] } : input;
  const { content, text, attachments } = splitMessage(row);
  const reference = live ? liveRange(db, tape, row.runId, live, row.kind !== 'assistant-block') : retained;
  const range = reference ?? (Array.isArray(row.steps)
    ? saveSnapshot(db, tape, pos, row, !!legacy) : EMPTY_RANGE);
  const { size, digest, prefix } = messageIdentity(db, tape, pos, row, {
    legacy,
    largeId: id,
    live: reference,
  });
  const preview = (large ? large.preview : typeof row.text === 'string' && row.text.trim())
    || attachments.length;
  const value = preview ? large ? JSON.stringify(large.preview) : '1' : '';
  const reply = row.role === 'assistant' && !isIntermediateReply(row);
  const result = db.run(`
    INSERT INTO messages(
      id,tape,pos,role,kind,turn,run,replica,stable,block,seq,abandoned,sending,reply,preview,content,
      text_json,large,segment,step_from,step_end,marker,legacy_reply,linked,size,digest,prefix
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id ?? null, tape, pos, String(row.role || ''), String(row.kind || ''),
    indexKey(row.turnId), indexKey(row.runId), indexKey(row.messageId), indexKey(stableMessageKey(row)),
    Number(row.role === 'assistant' && !!indexKey(row.assistantMessageId)),
    typeof row.sequence === 'number' ? row.sequence : null, Number(row.abandoned === true),
    Number(row.delivery === 'sending'), Number(reply), value,
    content, text, Number(!!large), range.segment, range.step_from, range.step_end, range.marker,
    large?.replyHash ?? null, reference ? 1 + (reference.more?.length ?? 0) : 0, size, digest, prefix);
  const messageId = Number(result.lastInsertRowid);

  if (range.more) {
    storeWindows(db, messageId, range.more);
  }

  for (const [i, attachment] of attachments.entries()) {
    db.run('INSERT INTO attachments(message,pos,data) VALUES(?,?,?)',
      messageId, i, JSON.stringify(attachment));
  }

  indexText(db, messageId, row, !!large);
  db.run('UPDATE tapes SET total=total+1,bytes=bytes+? WHERE id=?', size, tape);
}

/**
 * Удаляем целый элемент вместе с производными индексами. Освобождение
 * сегмента следует после вставки замены, которая может ссылаться на него же.
 */
export function dropMessage(db: HistoryDatabase, id: number) {
  const row = db.get('SELECT tape,size,segment,large,text_json FROM messages WHERE id=?', id)!;

  if (db.searchable && !row.large && row.text_json && String(JSON.parse(String(row.text_json)) || '')) {
    db.run('DELETE FROM search_terms WHERE rowid=?', id);
  }

  db.run('DELETE FROM messages WHERE id=?', id);
  db.run('UPDATE tapes SET total=total-1,bytes=bytes-? WHERE id=?', row.size!, row.tape!);

  return Number(row.segment || 0);
}

/**
 * UNIQUE(tape,pos) не допускает промежуточного конфликта соседей.
 * Отрицательные позиции используются только внутри текущей транзакции.
 */
export function moveTail(db: HistoryDatabase, tape: number, start: number, by: number) {
  db.run('UPDATE messages SET pos=-pos-1 WHERE tape=? AND pos>=?', tape, start);
  db.run('UPDATE messages SET pos=-pos-1+? WHERE tape=? AND pos<0', by, tape);
}

/**
 * Замена и перемещение затрагивают только перечисленные позиции.
 * Перестроение хэшей суффикса не читает тела предыдущих сообщений.
 */
export function changeMessage(
  db: HistoryDatabase, tape: number, pos: number, message: ChatMessage | null,
  options: WriteOptions = {},
) {
  const previous = db.get('SELECT id,large FROM messages WHERE tape=? AND pos=?', tape, pos);
  let segment = 0;

  if (previous?.large) {
    throw new ChatHistoryError('history_large_edit', 'Замена длинного архивного сообщения запрещена.');
  }
  if (previous) {
    segment = dropMessage(db, Number(previous.id));
  }
  if (message) {
    insertMessage(db, tape, pos, message, options);
  } else if (previous) {
    moveTail(db, tape, pos + 1, -1);
  }

  if (segment && !db.get('SELECT 1 FROM messages WHERE segment=? LIMIT 1', segment)
    && db.get('SELECT origin FROM turns WHERE id=?', segment)?.origin === 'snapshot') {
    db.run('DELETE FROM steps WHERE segment=?', segment);
    db.run('DELETE FROM turns WHERE id=?', segment);
  }

  if (previous) {
    rehashSuffix(db, tape, pos + Number(!!message));
  }
}
