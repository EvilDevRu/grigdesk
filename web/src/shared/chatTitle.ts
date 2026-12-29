import { chatTitleFromMessage } from '../../../shared/chat/chatTitle.ts';
import { localeTranslator } from '../../../shared/i18n/catalogs.ts';
import { uiLocalePort } from './uiLocalePort.ts';

const translateUi = localeTranslator(uiLocalePort);

interface TitleSession {
  title?: string;
  taskId?: string | number | null;
  messages?: Array<{ role?: string }>;
}

export { chatTitleFromMessage };

/**
 * Разрешает временное название только для первого хода безымянного свободного чата.
 * У привязанного чата уже есть источник имени по умолчанию — задача.
 */
export function shouldRequestChatTitle(session: TitleSession | null | undefined): boolean {
  if (!session || session.taskId || String(session.title || '').trim()) {
    return false;
  }

  return !(session.messages || []).some((message) => message?.role === 'user');
}

/**
 * Даёт мгновенный заголовок до ответа фонового запроса.
 * Вложения без текста получают прежнюю нейтральную подпись.
 */
export function provisionalChatTitle(
  text: unknown,
  { hasAttachments = false }: { hasAttachments?: boolean } = {},
): string {
  const source = String(text || '').trim();

  if (source) {
    return chatTitleFromMessage(source);
  }

  return hasAttachments ? translateUi('core.chatTitleChatWithAnAttachment') : '';
}

/**
 * Автоимя допустимо только до первого сообщения пользователя и только пока чат
 * действительно безымянный: ручное имя или заголовок задачи не перетираем.
 */
export function firstMessageTitle(
  session: TitleSession | null | undefined,
  text: unknown,
  attachments: unknown[] = [],
): string {
  if (!shouldRequestChatTitle(session)) {
    return '';
  }

  return provisionalChatTitle(text, { hasAttachments: attachments.length > 0 });
}

/**
 * Семантический ответ сервера заменяет только наше временное имя. Если человек
 * успел переименовать чат, его выбор всегда сильнее автоматики.
 */
export function applyGeneratedChatTitle(
  session: TitleSession | null | undefined,
  generated: unknown,
  provisional = '',
): boolean {
  if (!session || !String(generated || '').trim()) {
    return false;
  }

  const current = String(session.title || '').trim();

  if (current && current !== provisional) {
    return false;
  }

  session.title = String(generated).trim();

  return true;
}
