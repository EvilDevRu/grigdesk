import { stableMessageKey } from './chatMessageIdentity.ts';
import { normalizeChatWorkdir } from './chatWorkdir.ts';

type Message = Record<string, unknown>;

export interface WebChatHead extends Record<string, unknown> {
  id: string;
  version: string;
  pinned?: boolean;
  interrupted?: boolean;
  catalogProjectId?: string | null;
  previewSource: string;
  messagePreview?: string;
  hasDraft: boolean;
  hasContent: boolean;
  pendingDelivery: boolean;
  lastReply: { key: string; text: string } | null;
}

export interface ChatListOrder {
  id: string;
  pinned?: boolean;
  waiting: boolean;
  ts: number;
}

/**
 * Закрепление важнее ожидания и времени активности.
 * Каталог и окно используют этот порядок и при сравнении с границей страницы.
 */
export function compareChatListRows(a: ChatListOrder, b: ChatListOrder): number {
  return Number(b.pinned === true) - Number(a.pinned === true)
    || Number(b.waiting) - Number(a.waiting) || b.ts - a.ts || a.id.localeCompare(b.id);
}

/**
 * Короткий ключ сохраняет идентичность окончательного ответа во всех путях доставки.
 * Старые сообщения без id используют позицию и digest, не удерживающий текст истории.
 */
export function chatReplyKey(chatId: string, message: Message, index: number): string {
  const key = stableMessageKey(message);

  if (key) {
    return `${chatId}:${key}`;
  }

  let digest = 2166136261;

  for (const char of String(message.text || '')) {
    digest = Math.imul(digest ^ char.charCodeAt(0), 16777619);
  }

  return `${chatId}:legacy:${index}:${digest >>> 0}`;
}

/**
 * Сервер пишет шаги уже в промежуточные блоки и снимает kind при записи финала.
 * В старой ленте без serverCanonical массив шагов мог обозначать сам итог.
 */
export function isIntermediateReply(message: Message): boolean {
  return message.kind === 'assistant-block' && !message.finalAssistantMessageId
    && (message.serverCanonical === true || !Array.isArray(message.steps));
}

/**
 * Web-строка повторяет приоритет черновика, вложений и именно последней реплики.
 * Проекция отделена от mobile и никогда не содержит тела сообщений или вложений.
 */
export function projectWebChatHead(chat: Record<string, unknown>, version: string): WebChatHead {
  const messages = Array.isArray(chat.messages) ? chat.messages as Message[] : [];
  const attachments = Array.isArray(chat.draftAttachments) ? chat.draftAttachments as Message[] : [];
  const draft = String(chat.draft || '');
  const last = messages.at(-1);
  const preview = draft.trim() ? draft : attachments.length
    ? `📎 ${attachments.map((entry) => entry.name).join(', ')}`
    : last ? `${last.role === 'user' ? 'Ты: ' : last.role === 'error' ? '⚠ ' : ''}${last.text || ''}` : '';
  const workdir = normalizeChatWorkdir(chat.workdir);
  const head: WebChatHead = {
    catalogProjectId: workdir?.kind === 'project' ? workdir.projectId : null,
    id: String(chat.id),
    version,
    previewSource: preview.slice(0, 1024),
    hasDraft: !!draft.trim() || attachments.length > 0,
    hasContent: messages.length > 0 || !!draft.trim() || attachments.length > 0,
    pendingDelivery: messages.some((message) => message.delivery === 'sending'),
    lastReply: null,
  };

  if (last?.interruptedBy === 'server_shutdown' && (last.role === 'assistant' || last.role === 'error')) {
    head.interrupted = true;
  }

  if (chat.pinned === true) {
    head.pinned = true;
  }

  for (const key of ['title', 'autoTitle', 'manualTitle', 'purpose', 'taskId', 'boardTask', 'logicalIdentity',
    'model', 'modelRef', 'effort', 'speed', 'mode', 'modeSelection', 'unread', 'archived', 'createdAt',
    'updatedAt', 'closedAt', 'revision']) {
    if (chat[key] !== undefined) {
      head[key] = chat[key];
    }
  }

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;

    if (message.role !== 'assistant' || isIntermediateReply(message)) {
      continue;
    }

    head.lastReply = {
      key: chatReplyKey(head.id, message, index + Number(
        (chat.historyWindow as { offset?: number } | undefined)?.offset || 0,
      )),
      text: String(message.text || '').slice(0, 120),
    };
    break;
  }

  head.model ??= (chat.modelRef as Message | undefined)?.model || '';
  head.effort ??= '';
  head.mode ??= '';

  return head;
}

/**
 * Фрагмент одного сообщения одинаков на клиенте и при построчном
 * серверном поиске. Позиция задаётся строкой в нижнем регистре.
 */
export function chatMessageSnippet(text: string, query: string, lowercase?: string): string | null {
  const index = (lowercase ?? text.toLowerCase()).indexOf(query);

  return index < 0 ? null : (index > 24 ? '…' : '') + text.slice(Math.max(0, index - 24), index + 72);
}

/**
 * Заголовок для поиска совпадает в окне и в индексе. При пустом
 * названии остаётся привязка задачи или прежняя подпись нового разговора.
 */
export function chatSearchTitle(chat: Record<string, unknown>) {
  return String(chat.title || (chat.taskId ? `#${chat.taskId}` : 'Новый чат')).toLowerCase();
}

/**
 * Поиск проверяет полный текст, возвращая прежнее окно вокруг первого совпадения.
 * Пустой фрагмент означает совпадение только названия, null — отсутствие совпадений.
 */
export function chatSearchSnippet(
  chat: Record<string, unknown>,
  query: string,
  lowercase?: readonly string[],
): string | null {
  const messages = Array.isArray(chat.messages) ? chat.messages as Message[] : [];

  for (const [position, message] of messages.entries()) {
    const text = String(message.text || '');
    const snippet = chatMessageSnippet(text, query, lowercase?.[position]);

    if (snippet !== null) {
      return snippet;
    }
  }

  return chatSearchTitle(chat).includes(query) ? '' : null;
}
