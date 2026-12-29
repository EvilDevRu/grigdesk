import { isDeepStrictEqual } from 'node:util';

import { ChatHistoryError } from '../historyError.ts';
import type { ChatMessage, StoredChat } from '../historyStore.ts';
import { addUsage } from '../historyUsage.ts';
import type { UsageSnapshot } from '../historyWriter.ts';
import { CHAT_SCHEMA } from '../modelRef.ts';
import type { Mutation, Request, UsagePacket, WriteRequest, WriteResult } from './contract.ts';
import type { HistoryDatabase } from './database.ts';
import { isChatId } from './identity.ts';
import { insertMessage } from './messages.ts';
import { materialize } from './payload.ts';
import type { MessageRow } from './payload.ts';
import { assertPresentable, newTape, publish, retire, snapshot } from './repository.ts';
import type { RecordSnapshot } from './repository.ts';
import { appendEvents } from './steps.ts';
import { appendBlock, appendFinal, appendSteps, appendUser, recoverRows } from './turns.ts';
import type { Recorded, TurnTarget } from './turns.ts';

/**
 * Повтор не меняет отметку времени или версию. Без поля head писатель
 * не посылает подписчикам повторное событие об уже принятой записи.
 */
export function unchanged(entry: RecordSnapshot | null, now: number): WriteResult {
  return {
    receipt: {
      revision: Number(entry?.chat.revision || 0),
      version: entry?.version || '',
      at: Number(entry?.chat.updatedAt || now),
    },
  };
}

/**
 * Удалённая лента не принимает шаги от запоздавшего источника.
 * Смена поколения между приёмом вопроса и событием тоже запрещает запись.
 */
function saveEvents(db: HistoryDatabase, { id, generation, batch }: EventRequest['input']) {
  const row = db.get(`SELECT tape,json_extract(metadata,'$.historyClearId') AS epoch
    FROM chats WHERE id=?`, id);

  if (!row || (row.epoch || '') !== generation) {
    throw new ChatHistoryError('chat_changed', 'Лента запуска больше недоступна.');
  }

  appendEvents(db, Number(row.tape), batch);
}

/**
 * Порядок handoff один на писателя. Квитанция относится к конкретному
 * чату и ленте, соседний поток не может вытеснить её своим подтверждением.
 */
function applyUsage(target: TurnTarget, packet: UsagePacket): Recorded | null {
  const { db, chat, tape, now } = target;
  const { token, writer, delta } = packet;

  if (tape !== packet.tape) {
    return null;
  }

  const previous = db.get('SELECT token,tape FROM usage_receipts WHERE writer=? AND chat=?',
    writer, chat.id!);

  if (previous?.tape === tape && Number(previous.token) >= Number(token)) {
    return null;
  }

  db.run('INSERT OR REPLACE INTO usage_receipts(writer,chat,tape,token) VALUES(?,?,?,?)',
    writer, chat.id!, tape, token);
  chat.usage = addUsage(chat.usage as UsageSnapshot | undefined, delta);

  return { at: now };
}

/**
 * Только служебная загрузка полной ленты передаёт массив сообщений.
 * Обычная запись никогда не использует этот путь, даже для большой заметки.
 */
function hasMessagePrefix(target: TurnTarget, messages: ChatMessage[]) {
  const { db, tape, total } = target;

  if (total > messages.length) {
    return false;
  }

  const rows = db.rows<MessageRow>('SELECT * FROM messages WHERE tape=? ORDER BY pos', tape);

  for (const row of rows) {
    if (row.large || JSON.stringify(materialize(db, row)) !== JSON.stringify(messages[row.pos])) {
      return false;
    }
  }

  return true;
}

/**
 * Новое поколение становится видимым лишь при публикации карточки.
 * При ошибке вставки остаются и старая лента, и её номер ревизии.
 */
function replaceTape(target: TurnTarget, messages: ChatMessage[]) {
  const { db } = target;

  retire(db, target.tape);
  target.tape = newTape(db);
  target.total = 0;

  for (const message of messages) {
    insertMessage(db, target.tape, target.total++, message);
  }
}

/**
 * Callback метаданных подготовил изменения по ранее прочитанной версии.
 * Явные clear и note не дают ему случайно заменить невидимые сообщения.
 */
function editMetadata(
  target: TurnTarget, change: Extract<Mutation, { type: 'edit' }>, exists: boolean,
): Recorded | null {
  const { chat, db, now } = target;
  const { messages, ...patch } = change.patch;

  if (messages !== undefined) {
    throw new ChatHistoryError('history_messages', 'Обновление метаданных не может заменить сообщения.');
  }

  const next = { ...chat, ...patch };
  const at = change.keepOrder && chat.updatedAt ? chat.updatedAt : now;

  if (!change.preserveDate) {
    next.updatedAt = at;
  }

  if (change.clear) {
    replaceTape(target, []);
  } else if (change.note) {
    insertMessage(db, target.tape, target.total++, change.note);
  } else if (exists && !change.force && isDeepStrictEqual(chat, JSON.parse(JSON.stringify(next)))) {
    return null;
  }

  target.chat = next;

  return { at: next.updatedAt || now };
}

/**
 * Проверки разрешений, вида папки и идентичности выполнены фасадом.
 * CAS не даёт сохранить такую служебную правку поверх новой версии.
 */
function replaceRecord(target: TurnTarget, incoming: StoredChat, exists: boolean): Recorded | null {
  const { messages, ...metadata } = incoming;
  const sameEpoch = target.chat.historyClearId === incoming.historyClearId;
  const append = messages && sameEpoch && hasMessagePrefix(target, messages);
  const same = !messages || (append && target.total === messages.length);

  if (exists && same && isDeepStrictEqual(target.chat, JSON.parse(JSON.stringify(metadata)))) {
    return null;
  }

  if (messages && !append) {
    replaceTape(target, messages);
  } else if (messages) {
    // Полный служебный снимок мог лишь дополнить импортированную ленту.
    // Сохраняем старые курсоры и скрытые за окнами действия исполнителя.
    while (target.total < messages.length) {
      insertMessage(target.db, target.tape, target.total, messages[target.total]!);
      target.total++;
    }
  }

  target.chat = metadata;

  return { at: metadata.updatedAt || target.now };
}

/**
 * Одна команда соответствует одной логической правке. В том числе
 * имя, признак прочтения и результат хода коммитятся одновременно.
 */
function apply(target: TurnTarget, change: Mutation, exists: boolean): Recorded | null {
  const { chat, now } = target;
  const generation = change.type === 'final' ? change.final.generation
    : change.type === 'block' ? change.block.generation
    : change.type === 'user' ? change.generation : undefined;

  if (generation !== undefined && generation !== (chat.historyClearId || '')) {
    throw new ChatHistoryError('chat_changed', 'Поколение ленты изменилось.');
  }

  switch (change.type) {
    case 'create':
      if (exists) {
        return null;
      }

      Object.assign(chat, change.seed);
      delete chat.messages;
      chat.createdAt ||= now;

      return { at: now };
    case 'user':
      return appendUser(target, change.message);
    case 'block':
      return appendBlock(target, change.block, change.span);
    case 'final':
      return appendFinal(target, change.final, change.span);
    case 'steps':
      return appendSteps(target, change.runId, change.steps);
    case 'usage':
      return applyUsage(target, change.packet);
    case 'recover':
      return recoverRows(target, change);
    case 'edit':
      return editMetadata(target, change, exists);
    case 'replace':
      return replaceRecord(target, change.chat, exists);
  }
}

/**
 * CAS проверяется до первой записи внутри BEGIN IMMEDIATE. Идентификатор
 * и ревизия назначаются только здесь, независимо от полей входного объекта.
 */
function commit(db: HistoryDatabase, request: WriteRequest): WriteResult {
  const { id, change, now, surface } = request;

  if (!isChatId(id)) {
    throw new ChatHistoryError('bad_chat_id', 'Недопустимый идентификатор чата.', { statusCode: 400 });
  }

  const entry = snapshot(db, id);

  if ('base' in change && change.base !== (entry?.version || '')) {
    throw new ChatHistoryError('chat_changed', 'Чат изменился.');
  }
  if (!entry && change.type === 'user' && change.message.inTurn) {
    throw new ChatHistoryError('chat_changed', 'Чат для уточнения больше недоступен.');
  }
  if (!entry && ['usage', 'recover', 'steps'].includes(change.type)) {
    return unchanged(null, now);
  }
  if (!entry) {
    assertPresentable(db, id);
  }

  const target: TurnTarget = {
    db,
    chat: entry?.chat ?? { id },
    tape: entry?.tape ?? newTape(db),
    total: entry?.total || 0,
    now,
  };
  const revision = Number(target.chat.revision || 0) + 1;
  const result = apply(target, change, !!entry);

  if (!result) {
    if (!entry) {
      retire(db, target.tape);
    }

    return unchanged(entry, now);
  }

  const { chat, tape } = target;
  const { at, provisionalTitle } = result;

  chat.id = id;
  chat.revision = revision;

  if (change.type !== 'replace' && !(change.type === 'edit' && change.preserveDate)) {
    chat.updatedAt = at;
  }
  if (!entry) {
    chat.createdAt ||= at;
    chat.schema = CHAT_SCHEMA;
    chat.surface = surface;
  }

  const reuse = change.type === 'usage' || (change.type === 'edit' && !change.note && !change.clear);
  const head = publish(db, tape, chat, reuse ? entry?.hints : undefined);

  return {
    head,
    receipt: {
      revision,
      version: head.version,
      at,
      ...(provisionalTitle !== undefined ? { provisionalTitle } : {}),
    },
  };
}

/**
 * Писатель и служебные операции используют одинаковую проверку id.
 * Слушатели получают результат лишь после успешного COMMIT.
 */
export function write(db: HistoryDatabase, request: WriteRequest) {
  return db.transaction(() => commit(db, request));
}

type EventRequest = Extract<Request, { op: 'events' }>;
export type MutationRequest = Extract<Request, { op: 'write' | 'events' }>;

/**
 * Общий COMMIT ускоряет одновременные ходы. Ошибка данных касается одной
 * команды, при отказе диска или COMMIT не подтверждается вся порция.
 */
export function writeGroup(db: HistoryDatabase, requests: MutationRequest[]) {
  return db.transaction(() => requests.map((request) => {
    const applyOne = () => request.op === 'events'
      ? saveEvents(db, request.input) : commit(db, request.input);

    if (requests.length === 1) {
      return applyOne();
    }

    try {
      return db.savepoint(applyOne);
    } catch (error) {
      if (!(error instanceof ChatHistoryError)) {
        throw error;
      }

      return error;
    }
  }));
}
