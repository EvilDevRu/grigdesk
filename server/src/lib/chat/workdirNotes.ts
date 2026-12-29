import type { ChatMessage, StoredChat } from './historyStore.ts';

/**
 * Служебный значок старой версии убирается только из видимой строки.
 * Отпечаток префикса и экспорт используют оригинал.
 */
export function visibleNote(message: ChatMessage) {
  if (message.role === 'note' && message.operationId
    && typeof message.text === 'string' && message.text.startsWith('📁 Папка: ')) {
    return { ...message, text: message.text.slice('📁 '.length) };
  }

  return message;
}

/**
 * Прежние версии записывали значок папки прямо в служебную строку перехода.
 * Меняем только представление этой строки, сохраняя исходные объекты истории.
 */
export function displayWorkdirNotes(chat: StoredChat): StoredChat {
  if (!chat.messages) {
    return chat;
  }

  return { ...chat, messages: chat.messages.map(visibleNote) };
}
