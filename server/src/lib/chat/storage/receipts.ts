import { isDeepStrictEqual } from 'node:util';

import { IN_TURN_PAGE_LIMIT } from '../../../../../shared/chat/chatInTurnContracts.ts';
import type { InTurnRecord } from '../inTurnLedger.ts';
import type { HistoryDatabase } from './database.ts';
import { indexKey } from './steps.ts';
import { materialize, sameText } from './payload.ts';
import type { MessageRow } from './payload.ts';

export type ReceiptRef = Pick<InTurnRecord, 'chatKey' | 'messageId' | 'runId' | 'sequence'>;
export interface ReceiptChanges {
  scan?: 'start' | 'batch' | 'finish';
  add?: ReceiptRef[];
  remove?: ReceiptRef[];
}

export interface ReceiptPage {
  chatKey: string;
  runId: string;
  after: number;
}

/**
 * Индекс хранит только порядок и ключи адресного чтения. Содержание
 * и текущий исход доставки находятся в единственном файле квитанции.
 */
export function syncReceipts(db: HistoryDatabase, changes: ReceiptChanges) {
  db.transaction(() => {
    if (changes.scan === 'start') {
      db.raw.exec(`CREATE TEMP TABLE found_receipts(
        chat TEXT, message TEXT, PRIMARY KEY(chat,message)
      ) WITHOUT ROWID`);
    }

    for (const row of changes.add ?? []) {
      if (changes.scan) {
        db.run('INSERT OR IGNORE INTO found_receipts VALUES(?,?)', row.chatKey, row.messageId);
      }

      db.run(`INSERT INTO receipt_refs(chat,message,run,seq) VALUES(?,?,?,?)
        ON CONFLICT(chat,message) DO UPDATE SET run=excluded.run,seq=excluded.seq
        WHERE run<>excluded.run OR seq<>excluded.seq`, row.chatKey, row.messageId, row.runId, row.sequence);
    }

    if (changes.scan === 'finish') {
      // При обрыве повторяем сверку целиком до допуска страниц API.
      // Удаляем исключительно производные ссылки, никогда не журналы.
      db.raw.exec(`DELETE FROM receipt_refs AS r WHERE NOT EXISTS(
        SELECT 1 FROM found_receipts AS f WHERE f.chat=r.chat AND f.message=r.message
      );
      DROP TABLE found_receipts`);
    }

    for (const row of changes.remove ?? []) {
      db.run('DELETE FROM receipt_refs WHERE chat=? AND message=? AND run=? AND seq=?',
        row.chatKey, row.messageId, row.runId, row.sequence);
    }
  });
}

/**
 * Для определения продолжения достаточно одной позиции сверх порции.
 * Принадлежность проверяется по двум ключам как здесь, так и в файле.
 */
export function receiptPage(db: HistoryDatabase, { chatKey, runId, after }: ReceiptPage) {
  const last = Number(db.get(`SELECT max(seq) AS n FROM receipt_refs
    WHERE chat=? AND run=?`, chatKey, runId)!.n || 0);
  const items = db.all<{ message: string; seq: number }>(`SELECT message,seq FROM receipt_refs
    WHERE chat=? AND run=? AND seq>? ORDER BY seq LIMIT ?`, chatKey, runId, after, IN_TURN_PAGE_LIMIT + 1);

  return { last, items };
}

/**
 * Отметка о переносе позволяет убрать единственную копию уточнения по TTL.
 * Для старой записи без поколения проверяем родителя и содержимое, включая вложения.
 */
export function storedReceipt(db: HistoryDatabase, entry: InTurnRecord) {
  const { chatKey, messageId, runId, parentTurnId, historyClearId } = entry;
  const row = db.get<MessageRow & { epoch: string | null }>(`SELECT m.*,
    json_extract(c.metadata,'$.historyClearId') AS epoch FROM chats c JOIN messages m ON m.tape=c.tape
    WHERE c.id=? AND m.run=? AND m.replica=? AND m.role='user' AND m.kind='in-turn' LIMIT 1`,
  chatKey, indexKey(runId), indexKey(messageId));

  if (!row || (historyClearId !== undefined && (row.epoch || '') !== historyClearId)) {
    return false;
  }

  const item = materialize(db, row, true);

  return (item.parentTurnId || item.turnId || '') === (parentTurnId || '')
    && sameText(db, row, item, entry.text)
    && isDeepStrictEqual(item.attachments || [], entry.attachments || []);
}
