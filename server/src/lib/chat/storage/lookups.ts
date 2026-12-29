import { sha256 } from '../../../../../shared/node/hash.ts';
import { stableMessageKey } from '../../../../../shared/chat/chatMessageIdentity.ts';
import type { InTurnAssistantBlock } from '../../../../../shared/chat/chatInTurnContracts.ts';
import type { ChatMessage } from '../historyStore.ts';
import { isStoppedAssistant, stoppedTurnBrief, USER_RESET_NOTE } from '../stoppedBrief.ts';
import type { HistoryDatabase } from './database.ts';
import { materialize, textParts } from './payload.ts';
import type { MessageRow } from './payload.ts';
import { snapshot } from './repository.ts';
import { indexKey } from './steps.ts';
import { questionPosition } from './turns.ts';

export interface BlockLookup {
  id: string;
  runId: string;
  assistantMessageId: string;
  text?: string;
}

export interface BlockQuery {
  id: string;
  runId: string;
  after: number;
  lastReceipt: number;
  limit: number;
}

export interface BlockSlice {
  messages: InTurnAssistantBlock[];
  last: number;
}

/**
 * Для сверки журнала достаточно признака вопроса и терминальных полей
 * соответствующего итога. Текст ответа и его шаги через RPC не передаются.
 */
export function turnEvidence(db: HistoryDatabase, id: string, turnId: string) {
  const entry = snapshot(db, id);

  if (!entry) {
    return null;
  }

  const { chat, tape } = entry;
  const question = questionPosition(db, tape, turnId);
  const final = db.get<{ content: string }>(`SELECT content FROM messages
    WHERE tape=? AND turn=? AND role IN ('assistant','error','note')
    AND kind NOT IN ('in-turn','assistant-block') ORDER BY pos DESC LIMIT 1`, tape, indexKey(turnId));
  const messages: ChatMessage[] = [];

  if (question !== undefined) {
    messages.push({ role: 'user', turnId });
  }
  if (final) {
    const { role, at, runId, stopped, interruptedBy } = JSON.parse(final.content);

    messages.push({
      role,
      at,
      runId,
      turnId,
      stopped,
      interruptedBy,
    });
  }

  return { ...chat, messages };
}

/**
 * Незакрытый реестр можно связать только с одним итогом и его вопросом
 * в действующей ленте. В основной поток не возвращаются тексты и шаги.
 */
export function artifactOutcome(db: HistoryDatabase, id: string, runId: string) {
  const finals = db.all<{
    tape: number;
    pos: number;
    turn: string;
    sending: number;
    digest: string;
    at: number;
  }>(`SELECT m.tape, m.pos, m.turn, m.sending, m.digest, json_extract(m.content,'$.at') AS at
    FROM chats c JOIN messages m ON m.tape=c.tape
    WHERE c.id=? AND m.run=? AND m.role IN ('assistant','error','note')
    AND m.kind NOT IN ('in-turn','assistant-block') LIMIT 2`, id, indexKey(runId));
  const final = finals[0];

  if (finals.length !== 1 || !final?.turn || final.sending || !final.digest
    || !Number.isSafeInteger(final.at) || final.at <= 0) {
    return null;
  }

  const pair = db.all<Pick<MessageRow, 'pos' | 'role' | 'digest'>>(`SELECT pos,role,digest FROM messages
    WHERE tape=? AND turn=? AND role IN ('user','assistant','error','note')
    AND kind NOT IN ('in-turn','assistant-block') ORDER BY pos LIMIT 3`, final.tape, final.turn);

  if (pair.length !== 2 || pair[0]?.role !== 'user' || pair[1]?.pos !== final.pos) {
    return null;
  }

  const turnId: string = JSON.parse(final.turn);
  const stamp = sha256(JSON.stringify([id, runId, final.tape, pair[0].digest, final.digest]));

  return {
    turnId,
    at: final.at,
    stamp,
  };
}

/**
 * Проверяем только служебные строки после остановки. Очень длинная
 * старая заметка может содержать маркер вне начального фрагмента.
 */
function resetAfter(db: HistoryDatabase, tape: number, pos: number) {
  const notes = db.rows<MessageRow>(`SELECT id,text_json,large FROM messages
    WHERE tape=? AND role='note' AND pos>?`, tape, pos);

  for (const note of notes) {
    if (String(JSON.parse(note.text_json || 'null') || '').includes(USER_RESET_NOTE)) {
      return true;
    }
    if (note.large) {
      let tail = '';

      for (const part of textParts(db, note.id)) {
        const text = tail + JSON.parse(`"${part}"`);

        if (text.includes(USER_RESET_NOTE)) {
          return true;
        }

        tail = text.slice(1 - USER_RESET_NOTE.length);
      }
    }
  }

  return false;
}

/**
 * Выжимка остановленного хода нужна только при потере resume.
 * Читаем шаги лишь подтверждённой остановки и возвращаем готовую выжимку.
 */
export function stoppedBrief(db: HistoryDatabase, id: string) {
  const row = db.get<MessageRow>(`SELECT m.* FROM chats c JOIN messages m ON m.tape=c.tape
    WHERE c.id=? AND m.role='assistant' ORDER BY m.pos DESC LIMIT 1`, id);

  if (!row || !isStoppedAssistant(materialize(db, row, true)) || resetAfter(db, row.tape, row.pos)) {
    return '';
  }

  return stoppedTurnBrief([materialize(db, row)]);
}

/**
 * Проекция закрытой реплики не включает шаги или контекст хода.
 * Вынесена отдельно, чтобы адресное чтение и страницы отдавали одинаковые поля.
 */
function storedBlock(
  db: HistoryDatabase, row: MessageRow, chatKey: string, runId: string,
): InTurnAssistantBlock {
  const message = materialize(db, row, true);

  return {
    chatKey,
    runId,
    assistantMessageId: String(message.assistantMessageId),
    text: String(message.text ?? ''),
    sequence: Number(message.sequence),
    revision: Number(message.revision) || 1,
    complete: message.complete !== false,
    startedAt: Number(message.startedAt || message.at || 0),
    ...(typeof message.completedAt === 'number' ? { completedAt: message.completedAt } : {}),
    ...(message.truncated === true || row.large ? { truncated: true } : {}),
    ...(message.abandoned === true ? { abandoned: true } : {}),
  };
}

/**
 * Вытесненный блок снова находим по ключу запуска. Исполнитель без id
 * финала может завершить последний закрытый блок с точно таким же текстом.
 */
export function publishedBlock(db: HistoryDatabase, query: BlockLookup) {
  const { id, runId, assistantMessageId, text } = query;
  const tape = db.get('SELECT tape FROM chats WHERE id=?', id)?.tape;

  if (!tape) {
    return null;
  }

  const stable = stableMessageKey({
    role: 'assistant',
    runId,
    assistantMessageId,
  });
  const row = assistantMessageId
    ? db.get<MessageRow>(`SELECT * FROM messages WHERE tape=? AND stable<>'' AND stable=?
      AND run=? AND block=1 ORDER BY pos DESC LIMIT 1`, tape, indexKey(stable), indexKey(runId))
    : db.get<MessageRow>(`SELECT * FROM messages WHERE tape=? AND run=? AND block=1 AND abandoned=0
      AND large=0 AND text_json=? ORDER BY seq DESC,pos DESC LIMIT 1`,
    tape, indexKey(runId), JSON.stringify(text));

  return row ? storedBlock(db, row, id, runId) : null;
}

/**
 * Для страницы уточнений выбираются только тексты текущего запуска.
 * Ненумерованные старые блоки получают номера после нумерованных и журнала.
 */
export function blockSlice(db: HistoryDatabase, query: BlockQuery): BlockSlice {
  const { id, runId, lastReceipt, after, limit } = query;
  const tape = db.get('SELECT tape FROM chats WHERE id=?', id)?.tape;
  const messages: InTurnAssistantBlock[] = [];

  if (!tape) {
    return { messages, last: 0 };
  }

  const run = indexKey(runId);
  const last = Number(db.get(`SELECT max(seq) AS n FROM messages
    WHERE tape=? AND run=? AND block=1`, tape, run)!.n || 0);
  const unnamed = Number(db.get(`SELECT count(*) AS n FROM messages
    WHERE tape=? AND run=? AND block=1 AND (seq IS NULL OR seq=0)`, tape, run)!.n);
  const rows = db.rows<MessageRow>(`SELECT * FROM messages WHERE tape=? AND run=?
    AND block=1 AND seq>? ORDER BY seq,pos LIMIT ?`, tape, run, after, limit);
  const start = Math.max(last, lastReceipt);
  const skip = Math.max(0, after - start);

  for (const row of rows) {
    messages.push(storedBlock(db, row, id, runId));
  }

  if (unnamed > skip && messages.length < limit) {
    const legacy = db.rows<MessageRow>(`SELECT * FROM messages
      WHERE tape=? AND run=? AND block=1 AND (seq IS NULL OR seq=0)
      ORDER BY pos LIMIT ? OFFSET ?`, tape, run, limit - messages.length, skip);

    let next = start + skip;

    for (const row of legacy) {
      const message = storedBlock(db, row, id, runId);

      message.sequence = ++next;
      messages.push(message);
    }
  }

  return { messages, last: unnamed ? start + unnamed : last };
}
