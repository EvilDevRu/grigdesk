import { chatSearchTitle } from '../../../../../shared/chat/chatListProjection.ts';
import type { WebChatHead } from '../../../../../shared/chat/chatListProjection.ts';
import { sha256 } from '../../../../../shared/node/hash.ts';
import { ChatHistoryError } from '../historyError.ts';
import type { StoredChat } from '../historyStore.ts';
import type { HistoryDatabase } from './database.ts';
import { isHistoryCounter } from './identity.ts';
import { rememberDeletion } from './tombstones.ts';
import { prefixAt } from './prefix.ts';
import { catalogFields, displayMetadata, tapeHints, webProjection } from './projections.ts';
import type { TapeHints } from './projections.ts';

interface ChatRow {
  id: string;
  metadata: string;
  draft: string | null;
  web: string;
  version: string;
  tape: number;
  hints: string;
  total: number;
  bytes: number;
}

export interface RecordSnapshot {
  chat: StoredChat;
  head: WebChatHead;
  version: string;
  tape: number;
  total: number;
  bytes: number;
  hints: TapeHints;
}

/**
 * Каждое поколение имеет отдельный идентификатор даже после очистки.
 * Это позволяет удалить старые сообщения порциями после смены карточки.
 */
export function newTape(db: HistoryDatabase) {
  return Number(db.run('INSERT INTO tapes DEFAULT VALUES').lastInsertRowid);
}

/**
 * Удалённый идентификатор не будет повторно использован даже через годы.
 * Проверка обязательна внутри каждой транзакции создания, включая replay.
 */
export function assertPresentable(db: HistoryDatabase, id: string) {
  if (db.get('SELECT 1 FROM tombstones WHERE id=?', id)) {
    throw new ChatHistoryError('chat_deleted', 'Чат удалён.');
  }
}

/**
 * Чтение настроек и производного состояния не затрагивает таблицу сообщений.
 * Сырой режим нужен проверке точного переноса исходных данных.
 */
export function snapshot(db: HistoryDatabase, id: string, raw = false): RecordSnapshot | null {
  const row = db.get<ChatRow>(`
    SELECT c.id,c.tape,c.metadata,c.web,c.version,c.hints,d.data AS draft,t.total,t.bytes
    FROM chats c JOIN tapes t ON t.id=c.tape LEFT JOIN drafts d ON d.chat=c.id
    WHERE c.id=?`, id);

  if (!row) {
    return null;
  }

  const metadata: StoredChat = JSON.parse(row.metadata);
  const hints: TapeHints = JSON.parse(row.hints);
  const chat = row.draft ? { ...metadata, ...JSON.parse(row.draft) } : metadata;

  return {
    chat: raw ? chat : displayMetadata(chat, hints),
    version: row.version,
    head: JSON.parse(row.web),
    tape: row.tape,
    total: row.total,
    bytes: row.bytes,
    hints,
  };
}

/**
 * Изменение метаданных использует прежние производные поля. При записи
 * сообщения обновляем их в той же транзакции, что и саму ленту.
 */
export function publish(
  db: HistoryDatabase, tape: number, chat: StoredChat, reuse?: TapeHints, importedVersion?: string,
) {
  const { messages, draft, draftAttachments, ...metadata } = chat;

  if (messages !== undefined || !chat.id) {
    throw new Error('В заголовок истории попали сообщения или отсутствует идентификатор.');
  }

  if (!isHistoryCounter(chat.revision) || !isHistoryCounter(chat.mobileHistoryEpoch)) {
    throw new ChatHistoryError('history_counter', 'Счётчик истории вышел за предел точного представления.');
  }

  const id = chat.id;
  const hints = reuse ?? tapeHints(db, tape, id);
  const total = Number(db.get('SELECT total FROM tapes WHERE id=?', tape)!.total);
  const body = JSON.stringify(metadata);
  const pending = JSON.stringify({ draft, draftAttachments });
  const version = importedVersion ?? sha256(body + pending + prefixAt(db, tape, total));
  const head = webProjection(chat, hints, version, total);

  db.run(`
    INSERT INTO chats(id,tape,revision,version,metadata,hints,web,title_search,purpose,identity_key,
      task,task_exact,project,provider,worktree,recovery,archived,pinned,unread,stamp,created)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET tape=excluded.tape,normalized=0,revision=excluded.revision,
      version=excluded.version,metadata=excluded.metadata,hints=excluded.hints,web=excluded.web,
      title_search=excluded.title_search,
      purpose=excluded.purpose,identity_key=excluded.identity_key,
      task=excluded.task,task_exact=excluded.task_exact,project=excluded.project,
      provider=excluded.provider,worktree=excluded.worktree,
      recovery=excluded.recovery,archived=excluded.archived,pinned=excluded.pinned,
      unread=excluded.unread,stamp=excluded.stamp,created=excluded.created`,
    id, tape, Number.isSafeInteger(chat.revision) ? Number(chat.revision) : 0, version, body,
    JSON.stringify(hints), JSON.stringify(head),
    Buffer.from(chatSearchTitle(head), 'utf16le'), ...catalogFields(chat));

  if (pending === '{}') {
    db.run('DELETE FROM drafts WHERE chat=?', id);
  } else {
    db.run(`INSERT INTO drafts(chat,data) VALUES(?,?) ON CONFLICT(chat)
      DO UPDATE SET data=excluded.data WHERE data<>excluded.data`, id, pending);
  }

  db.run("UPDATE settings SET value=value+1 WHERE key='generation'");

  return head;
}

/**
 * Отсоединение поколения атомарно скрывает все реплики и шаги. Медленная
 * уборка старых страниц отдельно от DELETE или сброса памяти исполнителя.
 */
export function retire(db: HistoryDatabase, tape: number) {
  db.run('UPDATE tapes SET retired=1 WHERE id=?', tape);
}

/**
 * Памятка и удаление карточки фиксируются вместе. Старое содержимое
 * невозможно увидеть через запросы активной ленты после COMMIT.
 */
export function removeChat(db: HistoryDatabase, id: string, at: number) {
  return db.transaction(() => {
    const row = db.get('SELECT tape FROM chats WHERE id=?', id);

    if (!row) {
      return false;
    }

    rememberDeletion(db, id, at);
    db.run('DELETE FROM chats WHERE id=?', id);
    retire(db, Number(row.tape));
    db.run("UPDATE settings SET value=value+1 WHERE key='generation'");

    return true;
  });
}
