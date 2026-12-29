import { randomUUID } from 'node:crypto';

import type { HistoryDatabase } from './database.ts';

const TABLES = `
  CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
  CREATE TABLE migrations(
    file TEXT PRIMARY KEY, hash TEXT NOT NULL, chat TEXT NOT NULL UNIQUE,
    bytes INTEGER NOT NULL, messages INTEGER NOT NULL, digest TEXT NOT NULL, metadata TEXT NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE tombstones(
    id TEXT PRIMARY KEY, deleted_at INTEGER NOT NULL, digest TEXT NOT NULL
  ) WITHOUT ROWID;

  CREATE TABLE tapes(
    id INTEGER PRIMARY KEY AUTOINCREMENT, retired INTEGER NOT NULL DEFAULT 0,
    total INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX garbage ON tapes(retired) WHERE retired=1;
  CREATE TABLE chats(
    id TEXT PRIMARY KEY, tape INTEGER NOT NULL UNIQUE REFERENCES tapes,
    normalized INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL, version TEXT NOT NULL, metadata TEXT NOT NULL,
    hints TEXT NOT NULL, web TEXT NOT NULL, title_search BLOB NOT NULL,
    purpose TEXT NOT NULL, identity_key TEXT NOT NULL, task TEXT NOT NULL, task_exact INTEGER NOT NULL,
    project TEXT NOT NULL, provider TEXT NOT NULL, worktree TEXT NOT NULL,
    recovery INTEGER NOT NULL, archived INTEGER NOT NULL, pinned INTEGER NOT NULL,
    unread INTEGER NOT NULL, stamp INTEGER NOT NULL, created INTEGER NOT NULL
  );
  CREATE INDEX unprepared ON chats(id) WHERE normalized=0;
  CREATE INDEX by_scope ON chats(purpose,task);
  CREATE INDEX by_identity ON chats(purpose,identity_key);
  CREATE INDEX by_folder ON chats(worktree,archived) WHERE worktree<>'';
  CREATE INDEX recovering ON chats(recovery) WHERE recovery=1;
  CREATE INDEX catalog ON chats(archived,pinned DESC,stamp DESC,id) WHERE purpose<>'route-editor';
  CREATE INDEX recent_creations ON chats(created,id) WHERE archived=0;
  CREATE INDEX titles ON chats(archived,title_search,id) WHERE purpose<>'route-editor';
  CREATE INDEX counts ON chats(archived,unread) WHERE purpose<>'route-editor';
  CREATE TABLE drafts(chat TEXT PRIMARY KEY REFERENCES chats ON DELETE CASCADE, data TEXT NOT NULL);
  CREATE TABLE usage_receipts(
    writer TEXT NOT NULL, chat TEXT NOT NULL REFERENCES chats ON DELETE CASCADE,
    tape INTEGER NOT NULL, token TEXT NOT NULL, PRIMARY KEY(writer,chat)
  ) WITHOUT ROWID;

  CREATE TABLE receipt_refs(
    chat TEXT NOT NULL, message TEXT NOT NULL, run TEXT NOT NULL, seq INTEGER NOT NULL,
    PRIMARY KEY(chat,message)
  ) WITHOUT ROWID;
  CREATE INDEX receipt_page ON receipt_refs(chat,run,seq);

  CREATE TABLE turns(
    id INTEGER PRIMARY KEY, tape INTEGER NOT NULL REFERENCES tapes,
    run TEXT NOT NULL, origin TEXT NOT NULL, state TEXT NOT NULL, high INTEGER NOT NULL
  );
  CREATE INDEX runs ON turns(tape,run,id);
  CREATE UNIQUE INDEX live_run ON turns(tape,run) WHERE origin='live';
  CREATE TABLE steps(
    segment INTEGER NOT NULL REFERENCES turns, pos INTEGER NOT NULL, data BLOB NOT NULL,
    size INTEGER NOT NULL, digest BLOB NOT NULL, PRIMARY KEY(segment,pos)
  ) WITHOUT ROWID;

  CREATE INDEX by_size ON steps(segment,pos,size);
  CREATE TABLE messages(
    id INTEGER PRIMARY KEY, tape INTEGER NOT NULL REFERENCES tapes,
    pos INTEGER NOT NULL, role TEXT NOT NULL, kind TEXT NOT NULL,
    turn TEXT NOT NULL, run TEXT NOT NULL, replica TEXT NOT NULL, stable TEXT NOT NULL,
    block INTEGER NOT NULL, seq INTEGER, abandoned INTEGER NOT NULL,
    sending INTEGER NOT NULL, reply INTEGER NOT NULL,
    preview TEXT NOT NULL, content TEXT NOT NULL, text_json TEXT, large INTEGER NOT NULL,
    segment INTEGER REFERENCES turns, step_from INTEGER, step_end INTEGER, marker TEXT,
    legacy_reply INTEGER, linked INTEGER NOT NULL, size INTEGER NOT NULL,
    digest TEXT NOT NULL, prefix TEXT NOT NULL, UNIQUE(tape,pos)
  );
  CREATE INDEX message_key ON messages(tape,stable,pos) WHERE stable<>'';
  CREATE INDEX question_owner ON messages(turn,tape)
    WHERE turn<>'' AND kind NOT IN ('in-turn','assistant-block');
  CREATE INDEX by_turn ON messages(tape,turn,pos);
  CREATE INDEX by_run ON messages(tape,run,pos);
  CREATE INDEX completed_runs ON messages(tape,run,pos)
    WHERE role='assistant' AND kind<>'assistant-block';
  CREATE INDEX by_sequence ON messages(tape,run,seq,pos) WHERE block=1;
  CREATE INDEX by_replica ON messages(tape,run,replica);
  CREATE INDEX by_role ON messages(tape,role,pos);
  CREATE INDEX by_reply ON messages(tape,pos) WHERE reply=1;
  CREATE INDEX by_preview ON messages(tape,pos) WHERE preview<>'';
  CREATE INDEX by_pending ON messages(tape) WHERE sending=1;
  CREATE INDEX by_segment ON messages(segment);
  CREATE INDEX by_large ON messages(tape,pos) WHERE large=1;
  CREATE TABLE attempt_windows(
    message INTEGER NOT NULL REFERENCES messages ON DELETE CASCADE,
    step_from INTEGER NOT NULL, step_end INTEGER NOT NULL, marker TEXT NOT NULL,
    PRIMARY KEY(message,step_from), CHECK(step_from>=0 AND step_end>step_from)
  ) WITHOUT ROWID;
  CREATE TABLE attachments(
    message INTEGER NOT NULL REFERENCES messages ON DELETE CASCADE,
    pos INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(message,pos)
  ) WITHOUT ROWID;
  CREATE TABLE text_chunks(
    message INTEGER NOT NULL REFERENCES messages ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    pos INTEGER NOT NULL, part TEXT NOT NULL, PRIMARY KEY(message,pos)
  ) WITHOUT ROWID;
  CREATE TABLE text_lookup(
    message INTEGER NOT NULL, pos INTEGER NOT NULL,
    raw_offset INTEGER NOT NULL, folded_offset INTEGER NOT NULL,
    cased INTEGER NOT NULL, mask BLOB NOT NULL, PRIMARY KEY(message,pos),
    FOREIGN KEY(message,pos) REFERENCES text_chunks(message,pos) ON DELETE CASCADE
  ) WITHOUT ROWID;
  CREATE INDEX text_raw ON text_lookup(message,raw_offset);
`;

const SEARCH_INDEX = `CREATE VIRTUAL TABLE search_terms USING fts5(
  text, content='', contentless_delete=1, detail=none, tokenize='trigram case_sensitive 1'
)`;

/**
 * Исходный формат SQLite. Новая установка проходит тот же путь, что
 * и существующий архив. Изданные шаги не меняем задним числом.
 */
function initialize(db: HistoryDatabase): undefined {
  db.raw.exec(TABLES);
  db.set('state', 'importing');
  db.set('id', randomUUID());
  db.set('generation', '0');
  db.set('deleted_count', '0');
  db.setMeta('{}');

  try {
    db.raw.exec(SEARCH_INDEX);
    db.set('fts', 'pairs');
  } catch (error) {
    if (!/no such (module|tokenizer)|unrecognized option/i.test((error as Error).message)) {
      throw error;
    }

    db.set('fts', '0');
  }
}

interface SchemaVersion {
  version: number;
  apply: (db: HistoryDatabase) => undefined;
}

// Только синхронные изменения внутри одной транзакции. Следующий выпуск
// добавляет сюда шаг со следующим номером и статическим импортом из пакета.
export const schemaVersions: readonly SchemaVersion[] = [
  { version: 1, apply: initialize },
];
