import { ChatHistoryError } from '../historyError.ts';
import { historyRange } from '../historyWindow.ts';
import { visibleNote } from '../workdirNotes.ts';
import type { HistoryPage, PageRequest } from './contract.ts';
import type { HistoryDatabase } from './database.ts';
import { materialize, messageParts } from './payload.ts';
import type { MessageRow } from './payload.ts';
import { prefixAt } from './prefix.ts';
import { snapshot } from './repository.ts';
import { saveResponse } from './responses.ts';

const INLINE_BYTES = 512 * 1024;
const INTERNAL_LIMIT = 32 * 1024 * 1024;

/**
 * Одна реплика живёт до передачи последнего её фрагмента. Большой text
 * отдаём из дочерних строк, не собирая общую строку даже внутри worker.
 */
function* messageArray(db: HistoryDatabase, rows: Iterable<MessageRow>) {
  let separator = '';

  yield '[';

  for (const row of rows) {
    const message = materialize(db, row);
    const visible = visibleNote(message);

    yield separator;
    yield* messageParts(db, visible, row.large ? row.id : undefined, visible === message ? 0 : '📁 '.length);
    separator = ',';
  }

  yield ']';
}

/**
 * Первый запрос и последующие используют готовые размеры и отпечатки.
 * Лимит в байтах мягкий только для одной неделимой реплики.
 */
export function page(db: HistoryDatabase, request: PageRequest): HistoryPage | null {
  const { id, before = '', limit, web } = request;
  const entry = snapshot(db, id);

  if (!entry) {
    return null;
  }

  const { chat, tape, version, total } = entry;
  const window = limit ? historyRange(chat, {
    total,
    size: (pos) => Number(db.get('SELECT size FROM messages WHERE tape=? AND pos=?', tape, pos)!.size),
    prefix: (end) => prefixAt(db, tape, end),
  }, before, limit) : undefined;
  const start = window?.offset ?? 0;
  const end = window?.end ?? total;
  const bytes = window ? Number(db.get(`SELECT sum(size) AS bytes FROM messages
    WHERE tape=? AND pos>=? AND pos<?`, tape, start, end)?.bytes || 0) : entry.bytes;
  const large = db.get(`SELECT 1 FROM messages WHERE tape=? AND large=1 AND pos>=? AND pos<? LIMIT 1`,
    tape, start, end);
  const result: HistoryPage = {
    chat,
    version,
    ...(window ? { window } : {}),
  };
  const rows = db.rows<MessageRow>(`SELECT * FROM messages
    WHERE tape=? AND pos>=? AND pos<? ORDER BY pos`, tape, start, end);

  if (web && (large || bytes > INLINE_BYTES)) {
    result.spool = saveResponse(db.root, bytes + end - start + 2, messageArray(db, rows));

    return result;
  }

  if (large || bytes > INTERNAL_LIMIT) {
    throw new ChatHistoryError('history_stream_required', 'Для длинной истории нужна потоковая выдача.');
  }

  chat.messages = [];

  for (const row of rows) {
    const message = materialize(db, row);

    // Старое уточнение может пережить квитанцию. Проверяем короткий
    // индекс до обращения к журналу, только для видимой страницы.
    if (web && window && message.kind === 'in-turn' && message.role === 'user'
      && typeof message.runId === 'string' && typeof message.messageId === 'string'
      && db.get('SELECT 1 FROM receipt_refs WHERE chat=? AND message=? AND run=?',
        id, message.messageId, message.runId)) {
      (result.receiptIndices ??= []).push(chat.messages.length);
    }

    chat.messages.push(web ? visibleNote(message) : message);
  }

  return result;
}
