import { chatTitleFromMessage } from '../../../../shared/chat/chatTitle.ts';
import { messages } from '../../../../shared/i18n/catalogs.ts';
import type { ChatMessage, StoredChat } from './historyStore.ts';

const placeholders = new Set<string>(Object.values(messages).map(({ core }) => core.chatNovyyChat));

/**
 * Старый Qt передавал локализованную подпись кнопки при создании.
 * Явное переименование уже созданной карточки сохраняем даже при совпадении.
 */
export function isNewChatLabel(title: unknown): boolean {
  return typeof title === 'string' && placeholders.has(title.trim());
}

/**
 * Используем исходный текст человека до добавления контекста и подсказок.
 * Вложение без текста не должно раскрывать в списке путь к файлу.
 */
export function requestTopic(message: ChatMessage): string {
  const title = chatTitleFromMessage(message.text);

  if (title || !Array.isArray(message.attachments) || !message.attachments.length) {
    return title;
  }

  return messages.ru.core.chatTitleChatWithAnAttachment;
}

/**
 * Восстанавливаем тему из полной ленты до разбиения на страницы. Чтение
 * не меняет байты истории, дату, порядок чатов или ревизию записи.
 */
export function restoreLegacyTitle(chat: StoredChat): void {
  if (!chat || chat.manualTitle || chat.autoTitle || !isNewChatLabel(chat.title)) {
    return;
  }

  const first = chat.messages?.find((item) => item.role === 'user' && item.kind !== 'in-turn');
  const topic = first ? requestTopic(first) : '';

  if (topic) {
    chat.autoTitle = topic;
  }

  chat.title = chat.taskId ? '' : topic;
}
