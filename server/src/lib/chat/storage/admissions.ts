import { isDeepStrictEqual } from 'node:util';

import { ChatHistoryError } from '../historyError.ts';
import type { UserMessage } from '../historyWriter.ts';
import { messageIdentity, rehashSuffix } from './prefix.ts';
import type { TurnEntry } from '../turnLedger.ts';
import type { HistoryDatabase } from './database.ts';
import { materialize, sameText, splitMessage } from './payload.ts';
import type { MessageRow } from './payload.ts';
import { indexKey } from './steps.ts';

export type AdmissionState = 'absent' | 'committed' | 'obsolete' | 'conflict';

export interface QuestionOwner {
  chatKey: string;
  turnId: string;
  sentAt: number;
  pending: boolean;
}

interface OwnerRow {
  id: string;
  role: string;
  pos: number;
  content: string;
}

/**
 * Завершённая пара из старой ленты тоже блокирует повтор. Исключение
 * для единственного неотправленного сообщения со старой меткой sending.
 * Пустой chatKey при конфликте не совпадает ни с одним допустимым id.
 */
export function questionOwner(db: HistoryDatabase, turn: string): QuestionOwner | null {
  const rows = db.all<OwnerRow>(`SELECT c.id,m.role,m.pos,m.content
    FROM messages m JOIN chats c ON c.tape=m.tape
    WHERE m.turn=? AND m.turn<>'' AND m.kind NOT IN ('in-turn','assistant-block')
      AND m.role IN ('user','assistant','error','note') LIMIT 3`, indexKey(turn));

  if (!rows.length) {
    return null;
  }

  const user = rows.find((row) => row.role === 'user');
  const final = rows.find((row) => row.role !== 'user');
  const question = user && JSON.parse(user.content);
  const pending = rows.length === 1 && question?.delivery === 'sending'
    && question.serverCanonical !== true && Number.isSafeInteger(question.sentAt) && question.sentAt > 0;
  const known = user && (rows.length === 1 ? pending || question.serverCanonical === true
    : rows.length === 2 && final?.id === user.id && final.pos > user.pos);

  return {
    chatKey: known ? user.id : '',
    turnId: turn,
    sentAt: Number(question?.sentAt || 0),
    pending,
  };
}

/**
 * До серверного авторства старые клиенты сохраняли исходящую реплику.
 * Подтверждаем только её саму в той же позиции. Имена и ключи вложений
 * сверяем с результатом штатной проверки файлов перед запуском.
 */
export function confirmPending(db: HistoryDatabase, tape: number, id: string, input: UserMessage) {
  const owner = questionOwner(db, input.turnId);
  const conflict = new ChatHistoryError('turn_conflict', 'Не совпадает прежняя отправка. Проверьте историю.');

  if (!owner?.pending || owner.chatKey !== id || owner.sentAt !== input.sentAt) {
    throw conflict;
  }

  const row = db.get<MessageRow>(`SELECT * FROM messages WHERE tape=? AND turn=?
    AND role='user' AND kind<>'in-turn' AND sending=1`, tape, indexKey(input.turnId));

  if (!row) {
    throw conflict;
  }

  const previous = materialize(db, row);
  const files = previous.attachments ?? [];
  const checked = input.attachments ?? [];

  if (!sameText(db, row, previous, input.text) || !Array.isArray(files) || files.length !== checked.length
    || checked.some(({ file, name }, index) => files[index]?.file !== file || files[index].name !== name)) {
    throw conflict;
  }

  previous.serverCanonical = true;
  delete previous.outbox;
  delete previous.delivery;
  delete previous.queued;

  if (checked.length) {
    previous.attachments = checked;
  }

  // Подтверждение меняет признаки доставки и проверенные ссылки. Текст,
  // индексы поиска, идентификаторы и позиции сохраняются в тех же строках.
  const { content, attachments } = splitMessage(previous);
  const identity = messageIdentity(db, tape, row.pos, previous, {
    largeId: row.large ? row.id : undefined,
  });

  db.run(`UPDATE messages SET content=?,sending=0,size=?,digest=?,prefix=? WHERE id=?`,
    content, identity.size, identity.digest, identity.prefix, row.id);
  db.run('UPDATE tapes SET bytes=bytes+? WHERE id=?', identity.size - row.size, tape);

  for (const [pos, item] of attachments.entries()) {
    const result = db.run('UPDATE attachments SET data=? WHERE message=? AND pos=?',
      JSON.stringify(item), row.id, pos);

    if (result.changes !== 1) {
      throw conflict;
    }
  }

  rehashSuffix(db, tape, row.pos + 1);
}

/**
 * Одинаковая проверка после обрыва RPC, при перезапуске и перед откатом.
 * Не подтверждаем лишь по совпадению имени файла или по прежней эпохе.
 */
export function admissionState(db: HistoryDatabase, entry: TurnEntry): AdmissionState {
  const { chatKey, turnId, historyClearId, userText, attachments } = entry;
  const chat = db.get<{ tape: number; epoch: string | null }>(`SELECT tape,
    json_extract(metadata,'$.historyClearId') AS epoch FROM chats WHERE id=?`, chatKey);
  const owner = questionOwner(db, turnId);

  if (owner && owner.chatKey !== chatKey) {
    return 'conflict';
  }
  if (!chat) {
    if (db.get('SELECT 1 FROM tombstones WHERE id=?', chatKey)) {
      return 'obsolete';
    }

    return historyClearId ? 'conflict' : 'absent';
  }
  if ((chat.epoch || '') !== (historyClearId || '')) {
    // Без нового поколения в базе нет доказательства последующей
    // очистки. Противоречие с сохранившимся вопросом тоже требует разбора.
    return chat.epoch && !owner ? 'obsolete' : 'conflict';
  }
  if (!owner || owner.pending) {
    return 'absent';
  }

  const row = db.get<MessageRow>(`SELECT * FROM messages
    WHERE tape=? AND turn=? AND role='user' AND kind<>'in-turn'
      AND json_type(content,'$.serverCanonical')='true' LIMIT 1`, chat.tape, indexKey(turnId));

  if (!row) {
    return 'conflict';
  }

  const question = materialize(db, row, true);

  return sameText(db, row, question, userText) && question.sentAt === entry.userSentAt
    && isDeepStrictEqual(question.attachments ?? [], attachments ?? []) ? 'committed' : 'conflict';
}
