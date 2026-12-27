import { createHash } from 'node:crypto';

import type { ChatWindowBase } from '../../../../shared/chat/chatPaging.ts';
import type { StoredChat } from './historyStore.ts';
import { ChatHistoryError } from './historyError.ts';

export const WINDOW_BYTES = 256 * 1024;

interface HistorySource {
  total: number;
  size: (index: number) => number;
  prefix: (end: number) => string;
}

/**
 * Полный digest связывает границу с содержимым, включая сохранённые steps.
 * Метаданные разговора не инвалидируют курсор истории.
 */
export function historyPrefixHash(messages: unknown[], end: number): string {
  return createHash('sha256').update(JSON.stringify(messages.slice(0, end))).digest('hex');
}

/**
 * Курсор использует тот же отпечаток, который уже проверен при чтении страницы.
 * Повторная сериализация всей истории на этой границе не нужна.
 */
export function historyWindowCursor(
  chat: StoredChat,
  end: number,
  baseEnd = chat.messages?.length || 0,
  baseHash?: string,
) {
  return end > 0 ? Buffer.from(JSON.stringify({
    id: chat.id,
    end,
    baseEnd,
    hash: baseHash ?? historyPrefixHash(chat.messages || [], baseEnd),
    epoch: Number(chat.mobileHistoryEpoch || 0),
  })).toString('base64url') : null;
}

/**
 * Одна проверка курсора для полной ленты и файлового индекса. Добавление
 * сообщений после верхней границы допустимо, правка в префиксе сбрасывает окно.
 */
export function historyRange(chat: StoredChat, source: HistorySource, before: string, limit: number) {
  const epoch = Number(chat.mobileHistoryEpoch || 0);
  let end = source.total;
  let baseEnd = end;
  let baseHash: string;

  if (before) {
    let cursor;

    try {
      if (before.length > 768) {
        throw new Error('cursor');
      }

      cursor = JSON.parse(Buffer.from(before, 'base64url').toString('utf8'));

      if (cursor.id !== chat.id || !Number.isSafeInteger(cursor.end) || cursor.end < 0
        || !Number.isSafeInteger(cursor.baseEnd) || cursor.baseEnd < cursor.end
        || typeof cursor.hash !== 'string' || !/^[a-f0-9]{64}$/.test(cursor.hash)) {
        throw new Error('cursor');
      }
    } catch {
      throw new ChatHistoryError('bad_chat_cursor', 'Некорректный курсор истории.', { statusCode: 400 });
    }

    if (cursor.baseEnd > source.total || cursor.epoch !== epoch
      || source.prefix(cursor.baseEnd) !== cursor.hash) {
      throw new ChatHistoryError('chat_window_changed', 'История изменилась. Обновите её.');
    }

    end = cursor.end;
    baseEnd = cursor.baseEnd;
    baseHash = cursor.hash;
  } else {
    baseHash = source.prefix(baseEnd);
  }

  let offset = end;
  let bytes = 0;

  while (offset > 0 && end - offset < limit) {
    const size = source.size(offset - 1);

    if (offset < end && bytes + size > WINDOW_BYTES) {
      break;
    }

    bytes += size;
    offset -= 1;
  }

  return {
    offset,
    end,
    total: source.total,
    baseEnd,
    baseHash,
    historyEpoch: epoch,
    prefixHash: offset === baseEnd ? baseHash : source.prefix(offset),
    hasOlder: offset > 0,
    before: historyWindowCursor(chat, offset, baseEnd, baseHash),
  };
}

/**
 * Небольшие записи и ещё не опубликованные снимки уже есть в памяти.
 * Границы у них те же, что при чтении части файла по индексу.
 */
export function historyWindow(chat: StoredChat, before = '', limit = 40) {
  const messages = chat.messages || [];
  const window = historyRange(chat, {
    total: messages.length,
    size: (index) => Buffer.byteLength(JSON.stringify(messages[index])),
    prefix: (end) => historyPrefixHash(messages, end),
  }, before, limit);

  return {
    chat: {
      ...chat,
      messages: messages.slice(window.offset, window.end),
    },
    window,
  };
}

/**
 * Проверяется только форма DTO, до входа под общую блокировку записи.
 * Содержимое префикса проверяется заново по свежему файлу внутри saveOne.
 */
export function decodeWindowBase(value: unknown): ChatWindowBase | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const base = value as Record<string, unknown>;

  if (!Number.isSafeInteger(base.offset) || Number(base.offset) < 0
    || typeof base.prefixHash !== 'string' || !/^[a-f0-9]{64}$/.test(base.prefixHash)
    || (base.historyEpoch !== undefined && (!Number.isSafeInteger(base.historyEpoch)
      || Number(base.historyEpoch) < 0))
    || (base.baseEnd !== undefined && (!Number.isSafeInteger(base.baseEnd)
      || Number(base.baseEnd) < Number(base.offset)))
    || (base.baseHash !== undefined && (typeof base.baseHash !== 'string'
      || !/^[a-f0-9]{64}$/.test(base.baseHash)))
    || (base.baseEnd === undefined) !== (base.baseHash === undefined)) {
    return null;
  }

  return base as unknown as ChatWindowBase;
}
