import { createHash } from 'node:crypto';
import type { Hash } from 'node:crypto';

import { chatSearchTitle, isIntermediateReply } from '../../../../../shared/chat/chatListProjection.ts';
import { stableMessageKey } from '../../../../../shared/chat/chatMessageIdentity.ts';
import { canonicalJson } from '../../../../../shared/lib/canonicalJson.ts';
import { sha256 } from '../../../../../shared/node/hash.ts';
import { ChatHistoryError } from '../historyError.ts';
import { TextIndex } from './textIndex.ts';
import { verifyDeletions } from './tombstones.ts';
import type { ChatMessage } from '../historyStore.ts';
import type { HistoryDatabase } from './database.ts';
import { addToDigest, textSummary } from './legacyReader.ts';
import { materialize } from './payload.ts';
import type { MessageRow } from './payload.ts';
import { messageIdentity, prefixAt } from './prefix.ts';
import { catalogFields, tapeHints, webProjection } from './projections.ts';
import { snapshot } from './repository.ts';
import type { RecordSnapshot } from './repository.ts';
import { verifySearchRow } from './searchTerms.ts';
import { indexKey, verifyEvents } from './steps.ts';
import { stepReference } from './stepWindows.ts';

export interface Receipt {
  chat: string;
  hash: string;
  file: string;
  bytes: number;
  messages: number;
  digest: string;
  metadata: string;
}

/**
 * Сообщение ошибки намеренно не содержит данных чата или полного пути.
 * Один и тот же отказ останавливает активацию и публикацию копии.
 */
export function mismatch() {
  return new ChatHistoryError('history_inconsistent', 'Проверка целостности истории не пройдена.');
}

/**
 * Квитанции не меняются после перехода к sealing, даже если исходный чат
 * затем удалён. Сверяем также состав каталогов и контрольные суммы настроек.
 * Явный порядок столбцов и строк не зависит от физической раскладки SQLite.
 */
export function manifestHash(db: HistoryDatabase) {
  const hash = createHash('sha256');
  const names = db.setting('source_names');
  const settings = db.setting('source_settings');

  if (!names || !settings) {
    throw mismatch();
  }

  hash.update(JSON.stringify([names, settings]));

  for (const row of db.rows(`SELECT file,hash,chat,bytes,messages,digest,metadata
    FROM migrations ORDER BY file`)) {
    hash.update('\n' + JSON.stringify(row));
  }

  return hash.digest('hex');
}

/**
 * Восстанавливаем длину и отпечаток, проверяем ключи и обе допустимые
 * формы курсора. После первой правки префикса возможна только цепочка.
 */
function verifyRow(
  db: HistoryDatabase, row: MessageRow, message: ChatMessage, legacy?: Hash, original?: Hash,
) {
  const summary = row.large ? textSummary() : undefined;
  const index = summary && new TextIndex();
  const live = row.linked ? stepReference(db, row) : undefined;
  const identity = messageIdentity(db, row.tape, row.pos, live ? { ...message, steps: [] } : message, {
    legacy,
    largeId: row.large ? row.id : undefined,
    observeText: (chunk) => {
      if (!summary || !index?.matches(db, row.id, summary.read(chunk))) {
        throw mismatch();
      }
    },
    live,
  });
  const reply = message.role === 'assistant' && !isIntermediateReply(message);
  const block = message.role === 'assistant' && !!indexKey(message.assistantMessageId);
  const sequence = typeof message.sequence === 'number' ? message.sequence : null;
  const reconstructed = summary?.finish();
  const large = reconstructed?.large;
  const preview = (large ? large.preview : typeof message.text === 'string' && message.text.trim())
    || (Array.isArray(message.attachments) && message.attachments.length);
  const expected = preview ? large ? JSON.stringify(large.preview) : '1' : '';
  const searchable = row.large ? '' : String(message.text || '');

  if (identity.size !== row.size || identity.digest !== row.digest || row.reply !== Number(reply)
    || row.seq !== sequence || row.block !== Number(block)
    || row.abandoned !== Number(message.abandoned === true)
    || row.sending !== Number(message.delivery === 'sending')
    || row.preview !== expected || row.legacy_reply !== (large?.replyHash ?? null)
    || (reconstructed && reconstructed.text !== message.text)
    || !verifySearchRow(db, row.id, searchable, !original)
    || row.role !== String(message.role || '') || row.kind !== String(message.kind || '')
    || row.turn !== indexKey(message.turnId) || row.run !== indexKey(message.runId)
    || row.replica !== indexKey(message.messageId) || row.stable !== indexKey(stableMessageKey(message))) {
    throw mismatch();
  }

  if (original) {
    addToDigest(original, message, large?.hash);
  }
  if (row.prefix === identity.prefix) {
    return legacy;
  }
  if (!legacy || row.prefix !== sha256(prefixAt(db, row.tape, row.pos) + row.digest)) {
    throw mismatch();
  }

  return undefined;
}

/**
 * Текущая версия — отпечаток настроек, черновика и верхней границы.
 * У неизменённого оригинала вместо неё остаётся файловый SHA из квитанции.
 */
function verifyMetadata(db: HistoryDatabase, record: RecordSnapshot, receipt?: Receipt) {
  const { chat, tape, total, version } = record;
  const { draft, draftAttachments, ...metadata } = chat;
  const actual = sha256(JSON.stringify(metadata) + JSON.stringify({ draft, draftAttachments })
    + prefixAt(db, tape, total));

  if (actual !== version) {
    const source = receipt ?? db.get<Receipt>('SELECT * FROM migrations WHERE chat=?', chat.id!);

    if (source?.hash !== version || source.metadata !== sha256(canonicalJson(chat))
      || source.messages !== total) {
      throw mismatch();
    }
  }

  const hints = tapeHints(db, tape, chat.id!);
  const head = webProjection(chat, hints, version, total);

  const revision = Number.isSafeInteger(chat.revision) ? Number(chat.revision) : 0;
  const catalog = db.get(`SELECT 1 FROM chats WHERE id=? AND revision=? AND title_search=?
    AND purpose=? AND identity_key=? AND task=? AND task_exact=? AND project=? AND provider=? AND worktree=?
    AND recovery=? AND archived=? AND pinned=? AND unread=? AND stamp=? AND created=?`,
  chat.id!, revision, Buffer.from(chatSearchTitle(head), 'utf16le'), ...catalogFields(chat));

  if (!catalog || JSON.stringify(hints) !== JSON.stringify(record.hints)
    || JSON.stringify(head) !== JSON.stringify(record.head)) {
    throw mismatch();
  }
}

/**
 * Контрольное чтение выполняется именно из нормализованных таблиц.
 * При проверке перед активацией сравниваем со второй, исходной последовательностью.
 */
export function verifyTape(db: HistoryDatabase, id: string, receipt?: Receipt) {
  const record = snapshot(db, id, true);

  if (!record || record.chat.id !== id || record.head.id !== id || record.head.version !== record.version) {
    throw mismatch();
  }

  const rows = db.rows<MessageRow>('SELECT * FROM messages WHERE tape=? ORDER BY pos', record.tape);
  const digest = createHash('sha256');
  let legacy: Hash | undefined = createHash('sha256').update('[');
  let count = 0;
  let bytes = 0;

  for (const row of rows) {
    if (row.pos !== count++ || !/^[a-f0-9]{64}$/.test(row.prefix)) {
      throw mismatch();
    }

    const message = materialize(db, row);

    legacy = verifyRow(db, row, message, legacy, receipt ? digest : undefined);
    bytes += row.size;
  }

  if (count !== record.total || bytes !== record.bytes) {
    throw mismatch();
  }
  if (receipt && (receipt.messages !== count || receipt.digest !== digest.digest('hex')
    || receipt.metadata !== sha256(canonicalJson(record.chat)))) {
    throw mismatch();
  }

  verifyMetadata(db, record, receipt);

  return count;
}

/**
 * Проверки SQLite дополняют логическое чтение. В активной базе
 * импортированные данные могли измениться, старый digest к ним неприменим.
 */
export function verifyDatabase(db: HistoryDatabase, deep = true) {
  verifyDeletions(db);

  if (db.get('PRAGMA integrity_check')?.integrity_check !== 'ok' || db.get('PRAGMA foreign_key_check')
    || db.get(`SELECT 1 FROM turns WHERE NOT (
      (origin='snapshot' AND state='saved') OR
      (origin='live' AND state IN ('running','done') AND run<>'')
    ) LIMIT 1`)
    || db.get('SELECT 1 FROM chats JOIN tombstones USING(id) LIMIT 1')
    || db.get(`SELECT 1 FROM tapes t LEFT JOIN chats c ON c.tape=t.id
      WHERE t.retired<>CASE WHEN c.id IS NULL THEN 1 ELSE 0 END LIMIT 1`)
    || db.get(`SELECT 1 FROM migrations m LEFT JOIN chats c ON c.id=m.chat
      LEFT JOIN tombstones d ON d.id=m.chat WHERE c.id IS NULL AND d.id IS NULL LIMIT 1`)
    || (db.setting('state') !== 'importing' && db.setting('source_hash') !== manifestHash(db))
    || db.setting('meta_hash') !== sha256(db.setting('meta') ?? '')) {
    throw mismatch();
  }

  if (db.searchable) {
    db.run("INSERT INTO search_terms(search_terms) VALUES('integrity-check')");
  }

  const chats = Number(db.get('SELECT count(*) AS n FROM chats')!.n);
  let messages = 0;

  if (deep) {
    const settings = JSON.parse(db.setting('meta')!);

    if (!settings || typeof settings !== 'object' || Array.isArray(settings)
      || db.get(`SELECT 1 FROM text_chunks ch JOIN messages m
        ON m.id=ch.message WHERE m.large<>1 LIMIT 1`)
      || db.get(`SELECT 1 FROM messages m JOIN turns t ON t.id=m.segment
        WHERE m.tape<>t.tape OR m.run<>t.run OR m.step_end>t.high
          OR m.step_from<0 OR m.step_from>m.step_end LIMIT 1`)
      || db.get(`SELECT 1 FROM attempt_windows w JOIN messages m ON m.id=w.message
        LEFT JOIN turns t ON t.id=m.segment
        WHERE m.linked<2 OR t.id IS NULL OR t.origin<>'live'
          OR w.step_from<=m.step_end OR w.step_end>t.high LIMIT 1`)
      || (db.searchable && db.get(`SELECT 1 FROM search_terms f LEFT JOIN messages m
        ON m.id=f.rowid WHERE m.id IS NULL LIMIT 1`))) {
      throw mismatch();
    }

    verifyEvents(db);

    for (const row of db.rows<{ id: string }>('SELECT id FROM chats')) {
      messages += verifyTape(db, row.id);
    }
  }

  return { chats, messages };
}
