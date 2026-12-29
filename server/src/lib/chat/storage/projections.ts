import path from 'node:path';

import { chatReplyKey, projectWebChatHead } from '../../../../../shared/chat/chatListProjection.ts';
import type { WebChatHead } from '../../../../../shared/chat/chatListProjection.ts';
import { normalizeChatWorkdir } from '../../../../../shared/chat/chatWorkdir.ts';
import { FACTORY_TASK_ID } from '../../../../../shared/runtime/factoryOwnership.ts';
import { sha256 } from '../../../../../shared/node/hash.ts';
import { chatPreview } from '../chatPreview.ts';
import type { ChatHead, ChatMessage, StoredChat } from '../historyStore.ts';
import { isNewChatLabel, requestTopic } from '../historyTitle.ts';
import { normalizeModelRef } from '../modelRef.ts';
import type { HistoryDatabase } from './database.ts';

interface Fragment {
  attached: number;
  content: string;
  pos: number;
  text_json: string | null;
  legacy_reply: number | null;
  large: number;
  preview: string;
}

export interface TapeHints {
  preview: string;
  lastText: string;
  topic: string;
  lastReply: WebChatHead['lastReply'];
  pending: boolean;
  conversation: boolean;
  interrupted: boolean;
}

/**
 * Загружаем только выбранную позицию, без массивов шагов и вложений.
 * Для вложения без текста достаточно существования первой ссылки.
 */
function fragment(db: HistoryDatabase, tape: number, where: string, direction = 'DESC') {
  const row = db.get<Fragment>(`
    SELECT id,pos,content,text_json,legacy_reply,large,preview,
      EXISTS(SELECT 1 FROM attachments WHERE message=messages.id) AS attached
    FROM messages WHERE tape=? AND ${where} ORDER BY pos ${direction} LIMIT 1`, tape);

  if (!row) {
    return;
  }

  const message: ChatMessage = JSON.parse(row.content);

  if (row.text_json !== null) {
    message.text = JSON.parse(row.text_json);
  }
  if (row.attached) {
    message.attachments = [{}];
  }

  return { message, row };
}

/**
 * Индексы по роли, финалу, превью и доставке не позволяют прятать
 * проход истории за вычислением одного поля карточки.
 */
export function tapeHints(db: HistoryDatabase, tape: number, id: string): TapeHints {
  const first = fragment(db, tape, "role='user' AND kind<>'in-turn'", 'ASC');
  const last = fragment(db, tape, '1');
  const reply = fragment(db, tape, 'reply=1');
  const visible = fragment(db, tape, "preview<>''");
  const pending = db.get('SELECT 1 FROM messages WHERE tape=? AND sending=1 LIMIT 1', tape);
  const conversation = db.get(`SELECT 1 FROM messages
    WHERE tape=? AND role IN ('user','assistant') LIMIT 1`, tape);
  const web = projectWebChatHead({ id, messages: last ? [last.message] : [] }, '');
  let lastReply: WebChatHead['lastReply'] = null;

  if (reply) {
    const { message, row } = reply;
    let key = chatReplyKey(id, message, row.pos);

    if (row.legacy_reply !== null && key.startsWith(id + ':legacy:')) {
      key = `${id}:legacy:${row.pos}:${row.legacy_reply}`;
    }

    lastReply = { key, text: String(message.text || '').slice(0, 120) };
  }

  if (visible?.row.large) {
    visible.message.text = JSON.parse(visible.row.preview);
  }

  return {
    preview: chatPreview({ messages: visible ? [visible.message] : [] }),
    lastText: web.previewSource,
    topic: first ? requestTopic(first.message) : '',
    lastReply,
    pending: !!pending,
    conversation: !!conversation,
    interrupted: web.interrupted === true,
  };
}

/**
 * Заглушка старого окна меняется только при чтении. Самостоятельная
 * проекция не повышает ревизию и не записывает историю повторно.
 */
export function displayMetadata(chat: StoredChat, hints: TapeHints) {
  if (chat.manualTitle || chat.autoTitle || !isNewChatLabel(chat.title)) {
    return chat;
  }

  return {
    ...chat,
    title: chat.taskId ? '' : hints.topic,
    ...(hints.topic ? { autoTitle: hints.topic } : {}),
  };
}

/**
 * У черновика есть приоритет перед текстом сообщения. Для Qt с его
 * локальным черновиком передаём также короткое превью сохранённой реплики.
 */
export function webProjection(chat: StoredChat, hints: TapeHints, version: string, total: number) {
  const head = projectWebChatHead(displayMetadata(chat, hints), version);

  head.lastReply = hints.lastReply;
  head.pendingDelivery = hints.pending;
  head.hasContent ||= total > 0;

  if (head.hasDraft) {
    head.messagePreview = hints.preview;
  } else {
    head.previewSource = hints.lastText;
  }

  if (hints.interrupted) {
    head.interrupted = true;
  }

  return head;
}

/**
 * Лёгкая строка старого списка и владельца браузера содержит только явно
 * разрешённые поля, в том числе при появлении новой настройки в метаданных.
 */
export function shortHead(head: WebChatHead, preview: string): ChatHead {
  const row: ChatHead = {
    id: head.id,
    unread: head.unread,
    preview,
  };

  for (const key of ['title', 'purpose', 'taskId', 'boardTask', 'logicalIdentity', 'model', 'modelRef',
    'unread', 'archived', 'createdAt', 'updatedAt']) {
    if (head[key] !== undefined) {
      Object.assign(row, { [key]: head[key] });
    }
  }

  return row;
}

/**
 * Восстановление после перезапуска касается только незавершённых фаз.
 * Серверная принадлежность проекту задачи проверяется отдельно при запросе.
 */
export function needsChatWorkdirRecovery(chat: StoredChat): boolean {
  const state = chat.workdirState;
  const phase = state?.transition?.phase;

  return !!state?.seedClaim || !!phase && !['done', 'failed'].includes(phase);
}

/**
 * В индекс попадают только данные выбора и сортировки. Эффективный проект
 * задачи не фиксируем, полномочия могут измениться без записи разговора.
 */
export function catalogFields(chat: StoredChat) {
  const choice = normalizeChatWorkdir(chat.workdir);
  const root = choice?.kind === 'project' ? choice.worktreePath : choice?.kind === 'path' && choice.path;
  const stamp = Number(chat.archived ? chat.closedAt || chat.updatedAt || 0 : chat.updatedAt || 0);

  return [
    String(chat.purpose || ''),
    String(chat.logicalIdentity || ''),
    String(chat.taskId ?? '').trim(),
    Number(FACTORY_TASK_ID.test(String(chat.taskId ?? ''))),
    choice?.kind === 'project' ? choice.projectId : '',
    normalizeModelRef(chat.modelRef)?.provider ?? '',
    root ? sha256(path.resolve(root)) : '',
    Number(needsChatWorkdirRecovery(chat)),
    Number(!!chat.archived),
    Number(chat.pinned === true),
    Number(!!chat.unread),
    Number.isFinite(stamp) ? stamp : 0,
    Number.isFinite(Number(chat.createdAt)) ? Number(chat.createdAt) : 0,
  ];
}
