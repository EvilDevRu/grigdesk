import { stableMessageKey, turnJournalMessageKey } from '../../../../../shared/chat/chatMessageIdentity.ts';
import { isChatTaskTitlePlaceholder } from '../../../../../shared/chat/chatTaskTitle.ts';
import { ChatHistoryError } from '../historyError.ts';
import type { ChatMessage, StoredChat } from '../historyStore.ts';
import { requestTopic } from '../historyTitle.ts';
import { finishWorkspace } from '../workdirMemory.ts';
import type { AssistantBlock, TurnFinal, UserMessage } from '../historyWriter.ts';
import type { ChatStep } from '../streamSteps.ts';
import { confirmPending } from './admissions.ts';
import type { Mutation } from './contract.ts';
import type { HistoryDatabase } from './database.ts';
import { changeMessage, insertMessage, moveTail } from './messages.ts';
import { materialize } from './payload.ts';
import type { MessageRow } from './payload.ts';
import { rehashSuffix } from './prefix.ts';
import { blockRange, indexKey, liveRange, recoveredBoundary, replayRange } from './steps.ts';
import type { BlockBoundary, StepBoundary } from './steps.ts';
import { stepReference } from './stepWindows.ts';

export interface TurnTarget {
  db: HistoryDatabase;
  tape: number;
  chat: StoredChat;
  total: number;
  now: number;
}

export interface Recorded {
  at: number;
  provisionalTitle?: string;
}

/**
 * Вопрос и уточнение имеют разные ключи доставки, хотя у них один turnId.
 * Позиция исходного вопроса нужна и при восстановлении старого журнала.
 */
export function questionPosition(db: HistoryDatabase, tape: number, turnId: string) {
  return db.get<{ pos: number }>(`SELECT pos FROM messages
    WHERE tape=? AND turn=? AND role='user' AND kind<>'in-turn' ORDER BY pos LIMIT 1`,
  tape, indexKey(turnId))?.pos;
}

/**
 * Уточнение адресуется идентификатором в своём запуске. Совпадающий id
 * соседнего запуска никак не подтверждает приём этого сообщения.
 */
function replicaExists(db: HistoryDatabase, tape: number, runId: unknown, messageId: unknown) {
  return !!db.get(`SELECT 1 FROM messages WHERE tape=? AND run=? AND replica=?
    AND role='user' LIMIT 1`, tape, indexKey(runId), indexKey(messageId));
}

/**
 * Только первый принятый вопрос получает право задать тему разговора.
 * Ручное имя старого клиента может совпадать с этой темой.
 */
function nameChat(chat: StoredChat, message: UserMessage, row: ChatMessage) {
  const topic = requestTopic(row);

  if (topic) {
    chat.autoTitle = topic;
  }
  if (chat.title && chat.title !== message.provisionalTitle
    && !isChatTaskTitlePlaceholder(chat.title, chat.taskId)) {
    chat.manualTitle = true;
  }
  if (!chat.taskId && !chat.manualTitle) {
    chat.title = topic;

    return topic;
  }
}

/**
 * Наличие вопроса проверяется и фиксируется в одной транзакции.
 * Повтор после обрыва приёма не создаёт ещё одну строку и новый заголовок.
 */
export function appendUser(target: TurnTarget, message: UserMessage): Recorded | null {
  const { db, tape, chat, total, now } = target;
  const { inTurn, turnId } = message;

  if (message.confirmPending) {
    confirmPending(db, tape, chat.id!, message);

    return { at: chat.updatedAt || now };
  }
  if (inTurn && turnId && questionPosition(db, tape, turnId) === undefined) {
    throw new ChatHistoryError('history_parent', 'Исходный вопрос уточнения уже недоступен.');
  }

  const duplicate = inTurn ? replicaExists(db, tape, inTurn.runId, inTurn.messageId)
    : turnId && questionPosition(db, tape, turnId) !== undefined;

  if (duplicate) {
    return null;
  }

  const at = Number.isSafeInteger(message.sentAt) && message.sentAt > 0 ? message.sentAt : now;
  const row: ChatMessage = {
    role: 'user',
    text: message.text,
    turnId,
    sentAt: at,
    serverCanonical: true,
    ...(message.attachments?.length ? { attachments: message.attachments } : {}),
    ...(inTurn ? {
      kind: 'in-turn',
      messageId: inTurn.messageId,
      ...(inTurn.acceptedAt ? { receipt: { acceptedAt: inTurn.acceptedAt } } : {}),
      ...(inTurn.sequence ? { sequence: inTurn.sequence } : {}),
      runId: inTurn.runId,
      parentTurnId: turnId,
    } : {}),
  };
  const first = message.nameChat && !chat.autoTitle
    && !db.get("SELECT 1 FROM messages WHERE tape=? AND role='user' LIMIT 1", tape);
  const provisionalTitle = first ? nameChat(chat, message, row) : undefined;

  // Приём уточнения ждёт fsync его квитанции. За это время более поздний
  // блок может попасть в ленту. Выбираем его по общему sequence запуска.
  const next = inTurn?.sequence ? db.get<{ pos: number }>(`SELECT min(pos) AS pos FROM messages
    WHERE tape=? AND run=? AND block=1 AND seq>?`, tape, indexKey(inTurn.runId), inTurn.sequence) : null;
  const position = next?.pos ?? total;

  if (position < total) {
    moveTail(db, tape, position, 1);
  }

  insertMessage(db, tape, position, row);

  if (position < total) {
    rehashSuffix(db, tape, position + 1);
  }

  return { at: position < total ? chat.updatedAt || now : at, provisionalTitle };
}

/**
 * Поиск сначала по ключу запуска и блока. После слияния в финал этот же
 * ключ блокирует опоздавшие изменения промежуточного текста.
 */
function findBlock(db: HistoryDatabase, tape: number, key: string, last = false) {
  if (!key) {
    return;
  }

  return db.get<MessageRow>(`SELECT * FROM messages WHERE tape=? AND stable=? AND stable<>''
    ORDER BY pos ${last ? 'DESC' : 'ASC'} LIMIT 1`, tape, indexKey(key));
}

/**
 * Закрытие черновика не меняет его место в ленте. Sequence допускается
 * только на той же позиции, признак обрыва снимает подтверждённое завершение.
 */
function blockRecord(block: AssistantBlock, previous: ChatMessage | undefined, now: number) {
  const row: ChatMessage = previous ? { ...previous } : {
    role: 'assistant',
    kind: 'assistant-block',
    text: block.text,
    runId: block.runId,
    assistantMessageId: block.assistantMessageId,
    startedAt: block.startedAt || now,
    serverCanonical: true,
  };

  row.text = block.text;
  row.serverCanonical = true;

  if (block.modelRef) {
    row.modelRef = block.modelRef;
  }
  if (block.sequence !== undefined && (previous?.sequence ?? block.sequence) === block.sequence) {
    Object.assign(row, {
      sequence: block.sequence,
      revision: block.revision,
      completedAt: block.completedAt,
      truncated: block.truncated,
    });
  }
  if (block.abandoned || block.complete === false) {
    row.complete = false;

    if (block.abandoned) {
      row.abandoned = true;
    }
  } else {
    delete row.complete;
    delete row.abandoned;
  }

  return row;
}

/**
 * Снимок привязывается к конкретному assistantMessageId в той же транзакции.
 * У нулевого снимка оставляем отсутствие steps, как в старом протоколе Qt.
 */
export function appendBlock(
  target: TurnTarget, block: AssistantBlock, span?: BlockBoundary,
): Recorded | null {
  const { db, tape, now, total } = target;
  const old = findBlock(db, tape, stableMessageKey({ ...block, role: 'assistant' }));
  const previous = old && materialize(db, old, true);

  if (previous && previous.kind !== 'assistant-block') {
    return null;
  }
  if (previous && Number(previous.revision || 0) > Number(block.revision ?? previous.revision)) {
    return null;
  }

  const row = blockRecord(block, previous, now);
  const range = (span?.end ? blockRange(db, tape, block.runId, span) : undefined)
    ?? (old && Array.isArray(previous?.steps) ? stepReference(db, old) : undefined);

  if (old && JSON.stringify(row) === JSON.stringify(previous)
    && (!range || JSON.stringify(stepReference(db, old)) === JSON.stringify(range))) {
    return null;
  }

  changeMessage(db, tape, old?.pos ?? total, row, { retained: range });

  return { at: old ? now : block.startedAt || now };
}

/**
 * Совместимость с автором, приславшим весь накопленный массив. В рабочем
 * потоке нумерованные события попадают в базу до публикации каждого блока.
 */
export function appendSteps(target: TurnTarget, runId: string, steps: ChatStep[]): Recorded | null {
  const { db, tape, now } = target;
  const old = db.get<MessageRow>(`SELECT * FROM messages
    WHERE tape=? AND run=? AND role<>'user' AND kind<>'in-turn' ORDER BY pos DESC LIMIT 1`,
  tape, indexKey(runId));

  if (!old) {
    return null;
  }

  const message = materialize(db, old);

  if (JSON.stringify(message.steps || []) === JSON.stringify(steps)) {
    return null;
  }

  changeMessage(db, tape, old.pos, { ...message, steps });

  return { at: now };
}

/**
 * Старые итоги без turnId распознаются по запуску. Отдельные запросы
 * используют индексы обоих ключей без прохода всех чужих ответов.
 */
function findFinal(db: HistoryDatabase, tape: number, final: TurnFinal) {
  const byTurn = final.turnId ? db.get<MessageRow>(`SELECT * FROM messages
    WHERE tape=? AND turn=? AND role IN ('assistant','error','note','')
      AND kind NOT IN ('assistant-block','in-turn') ORDER BY pos DESC LIMIT 1`,
  tape, indexKey(final.turnId)) : undefined;

  if (byTurn || !final.runId) {
    return byTurn;
  }

  return db.get<MessageRow>(`SELECT * FROM messages
    WHERE tape=? AND run=? AND kind NOT IN ('assistant-block','in-turn')
    AND role IN ('assistant','error','note','') ORDER BY pos DESC LIMIT 1`,
  tape, indexKey(final.runId));
}

/**
 * В старой ленте один ключ мог отсутствовать. Дополняем его только
 * при однозначном совпадении другого. Диапазон чужого запуска нельзя
 * переименовать вместе с сообщением даже при повторе из резерва.
 */
function finalSources(db: HistoryDatabase, tape: number, input: TurnFinal) {
  const settled = findFinal(db, tape, input);
  const final = { ...input };

  if (!final.runId && settled?.run) {
    final.runId = JSON.parse(settled.run);
  }

  let block = final.assistantMessageId
    ? findBlock(db, tape, stableMessageKey({ ...final, role: 'assistant' }), true) : undefined;

  for (const row of [settled, block]) {
    if (!row) {
      continue;
    }
    if (!final.turnId && row.turn) {
      final.turnId = JSON.parse(row.turn);
    }
    if ((row.turn && row.turn !== indexKey(final.turnId)) || (row.run && row.run !== indexKey(final.runId))) {
      throw new ChatHistoryError('turn_conflict', 'Итог уже принадлежит другому ходу или запуску.');
    }
  }

  // Уведомление об ошибке не подменяет уже показанный текст работы.
  // В этом случае id остаётся за блоком, итог адресуется парой turnId и runId.
  if (final.role === 'error' && block?.kind === 'assistant-block'
    && (block.large || block.text_json !== JSON.stringify(final.text))) {
    block = undefined;
    delete final.assistantMessageId;
  }

  return {
    settled,
    block,
    final,
  };
}

/**
 * Перенос в конец разрешён, только если все следующие сообщения — обрывы
 * более ранних черновиков этого запуска. Через уточнение не переносим.
 */
function shouldMove(target: TurnTarget, old: MessageRow, previous: ChatMessage) {
  const { db, tape, total } = target;
  const sequence = previous.sequence;

  if (old.pos === total - 1 || typeof sequence !== 'number' || !previous.runId) {
    return false;
  }

  return !db.get(`SELECT 1 FROM messages WHERE tape=? AND pos>? AND
    (run<>? OR kind<>'assistant-block' OR abandoned<>1 OR seq IS NULL OR seq>=?) LIMIT 1`,
  tape, old.pos, indexKey(previous.runId), sequence);
}

/**
 * Из запроса финала в историю проходят только публичные поля реплики.
 * Подсказка названия и другие управляющие поля в сообщения не записываются.
 */
function finalRecord(final: TurnFinal, at: number): ChatMessage {
  return {
    role: final.role,
    text: final.text,
    runId: final.runId,
    turnId: final.turnId,
    at,
    serverCanonical: true,
    ...(final.assistantMessageId ? { assistantMessageId: final.assistantMessageId } : {}),
    ...(final.steps ? { steps: final.steps } : {}),
    ...(final.autoContinued !== undefined ? { autoContinued: final.autoContinued } : {}),
    ...(final.deliveryFailure !== undefined ? { deliveryFailure: final.deliveryFailure } : {}),
    ...(final.usage ? { usage: final.usage } : {}),
    ...(final.sessionId !== undefined ? { sessionId: final.sessionId } : {}),
    ...(final.stopped ? { stopped: true } : {}),
    ...(final.interruptedBy ? { interruptedBy: final.interruptedBy } : {}),
    ...(final.modelRef ? { modelRef: final.modelRef } : {}),
    ...(final.model !== undefined ? { model: final.model } : {}),
    ...(final.actualModel !== undefined ? { actualModel: final.actualModel } : {}),
    ...(final.effort !== undefined ? { effort: final.effort } : {}),
  };
}

/**
 * Успешное продолжение снимает признаки прежнего обрыва. Отсутствие
 * строки шага в новом финале не стирает действия уже опубликованного блока.
 */
function settleFields(record: ChatMessage, final: TurnFinal, completed: boolean) {
  if (!final.stopped) {
    delete record.stopped;
  }
  if (!final.interruptedBy) {
    delete record.interruptedBy;
  }
  if (final.deliveryFailure === undefined) {
    delete record.deliveryFailure;
  }
  if (record.kind === 'assistant-block') {
    delete record.kind;
  }
  if (completed) {
    delete record.complete;
    delete record.abandoned;
    delete record.truncated;
  }
}

/**
 * При повторе подтверждённый ответ защищён от поздней ошибки. Слияние
 * затрагивает максимум две реплики, сохраняет автора и исходный порядок.
 */
export function appendFinal(
  target: TurnTarget, input: TurnFinal, span?: StepBoundary,
): Recorded | null {
  const { db, tape, chat, total, now } = target;
  const { settled, block, final } = finalSources(db, tape, input);
  const old = settled ?? block;
  const other = block && block.pos !== old?.pos ? block : undefined;
  const at = Number.isSafeInteger(final.at) && final.at > 0 ? final.at : now;
  const recover = final.interruptedBy === 'server_shutdown' || final.replay;
  const boundary = span ?? (recover && !final.steps?.length
    ? recoveredBoundary(db, tape, final.runId, at) : undefined);
  const replayed = !boundary && final.steps?.length
    ? replayRange(db, tape, final.runId, final.steps, settled ? undefined : final.liveStepEnd)
    : undefined;
  // Уточняя неизвестный ранее runId, материализуем старый снимок лишь
  // для этой реплики. Его прежний сегмент принадлежит исходному ключу.
  const reuseSteps = !final.steps && old?.run === indexKey(final.runId);
  const skipSteps = !!boundary || !!replayed || reuseSteps;
  const previous = old && materialize(db, old, skipSteps);

  if (settled && previous?.role === 'assistant' && !previous.stopped && !previous.interruptedBy
    && (final.role === 'error' || final.stopped || final.interruptedBy)) {
    return null;
  }

  const completed = final.role === 'assistant' && !final.stopped && !final.interruptedBy;
  const record = {
    ...(other && materialize(db, other, skipSteps)),
    ...previous,
    ...finalRecord(final, at),
  };
  const source = Array.isArray(previous?.steps) ? old : other;
  const range = boundary ? liveRange(db, tape, final.runId, boundary, true)
    : replayed ?? (reuseSteps && source && Array.isArray(record.steps)
      ? stepReference(db, source) : undefined);

  if (!boundary && final.runId) {
    db.run(`INSERT INTO turns(tape,run,origin,state,high) VALUES (?,?,'live','done',0)
      ON CONFLICT(tape,run) WHERE origin='live' DO UPDATE SET state='done' WHERE state<>'done'`,
    tape, indexKey(final.runId));
  }

  settleFields(record, final, completed);

  if (range) {
    record.steps = [];
  }
  if (old && !other && JSON.stringify(record) === JSON.stringify(previous)
    && (!range || JSON.stringify(stepReference(db, old)) === JSON.stringify(range))) {
    return null;
  }

  if (!settled && completed && old && previous && shouldMove(target, old, previous)) {
    insertMessage(db, tape, total, record, { retained: range });
    changeMessage(db, tape, old.pos, null);
  } else {
    changeMessage(db, tape, old?.pos ?? total, record, { retained: range });

    if (other) {
      changeMessage(db, tape, other.pos, null);
    }
  }

  if (final.card) {
    Object.assign(chat, final.card);
  }
  if (final.workdir) {
    finishWorkspace(chat, final.turnId, final.runId, final.workdir);
  }

  const title = final.generatedTitle;

  if (title && !chat.manualTitle && !chat.taskId && (!chat.title || chat.title === title.provisional)) {
    chat.title = title.text;
    chat.autoTitle = title.text;
  }
  if (completed) {
    chat.unread = true;
  }

  return { at };
}

/**
 * Ранее отдельный журнал мог подтвердить блок без истории. Вставляем
 * лишь недостающие записи своего родителя, в порядке принятой sequence.
 */
export function recoverRows(
  target: TurnTarget, input: Extract<Mutation, { type: 'recover' }>,
): Recorded | null {
  const { db, tape, chat } = target;
  const { turnId, generation, runId, rows } = input;
  const question = questionPosition(db, tape, turnId);

  if (question === undefined || chat.historyClearId !== generation) {
    return null;
  }

  let cursor = question + 1;
  let changed = false;

  for (const row of rows.sort((a, b) => Number(a.sequence) - Number(b.sequence))) {
    const key = turnJournalMessageKey(row);

    if (row.runId !== runId || !key || row.parentTurnId !== turnId) {
      throw new ChatHistoryError('history_parent', 'У записи истории другой родитель.');
    }
    if (row.role === 'user' ? replicaExists(db, tape, runId, row.messageId) : findBlock(db, tape, key)) {
      continue;
    }

    const next = db.get(`SELECT pos FROM messages WHERE tape=? AND pos>=? AND
      (run<>? OR kind NOT IN ('in-turn','assistant-block') OR seq>?) ORDER BY pos LIMIT 1`,
    tape, cursor, indexKey(runId), Number(row.sequence));

    cursor = next ? Number(next.pos) : target.total;
    moveTail(db, tape, cursor, 1);
    insertMessage(db, tape, cursor++, row);
    target.total++;
    changed = true;
  }

  if (!changed) {
    return null;
  }

  rehashSuffix(db, tape, question + 1);

  return { at: chat.updatedAt || target.now };
}
