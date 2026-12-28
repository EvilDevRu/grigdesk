import { visit } from 'jsonc-parser';

import type { ChatMessage, StoredChat } from './historyStore.ts';

export const LARGE_HISTORY_BYTES = 8 * 1024 * 1024;

const MESSAGE_FIELDS = new Set([
  'role', 'kind', 'text', 'delivery', 'interruptedBy', 'serverCanonical',
  'finalAssistantMessageId', 'assistantMessageId', 'runId', 'pid', 'messageId', 'turnId',
]);

/**
 * Для каталога и поиска нужны только поля реплик, наличие шагов и вложений.
 * Обходим токены большого файла без создания дерева шагов. Остальные поля чата
 * разбираем штатным JSON.parse, сохраняя порядок полей и вложенные messages.
 * Этот снимок нельзя записывать обратно в историю.
 */
export function catalogSnapshot(source: string): { chat: StoredChat; rawMessages?: string } {
  const messages: ChatMessage[] = [];
  let start = -1;
  let end = -1;
  let arrays = 0;

  visit(source, {
    /**
     * Запоминаем границы корневого массива. Вложенные массивы с тем же
     * именем относятся к данным шага и не меняют границы ленты.
     */
    onArrayBegin(offset, _length, _line, _column, path) {
      const keys = path();

      if (keys.length === 1 && keys[0] === 'messages') {
        if (start >= 0) {
          throw new SyntaxError('Повтор массива сообщений в истории');
        }

        start = offset;
        messages.length = 0;
        arrays = 1;
      } else if (arrays) {
        arrays += 1;

        if (keys.length === 3 && keys[2] === 'steps') {
          messages[Number(keys[1])]!.steps = [];
        }
      }
    },
    onArrayEnd(offset) {
      if (arrays && --arrays === 0) {
        end = offset;
      }
    },
    /**
     * Позиции нужны для прежних ответов без id. Для превью достаточно
     * признака первого вложения, содержимое файлов в карточку не попадает.
     */
    onObjectBegin(_offset, _length, _line, _column, path) {
      if (!arrays) {
        return;
      }

      const keys = path();

      if (keys.length === 2) {
        messages.push({});
      } else if (keys.length === 4 && keys[2] === 'attachments' && keys[3] === 0) {
        messages[Number(keys[1])]!.attachments = [{}];
      }
    },
    /**
     * Оставляем только скалярные поля самой реплики. Текст вложенного шага
     * не должен подменять текст сообщения в поиске или в превью.
     */
    onLiteralValue(value, _offset, _length, _line, _column, path) {
      if (!arrays) {
        return;
      }

      const keys = path();
      const key = keys[2];

      if (keys.length === 2) {
        throw new SyntaxError('Некорректная реплика в истории');
      }

      if (keys.length === 3 && typeof key === 'string' && MESSAGE_FIELDS.has(key)) {
        messages[Number(keys[1])]![key] = value;
      } else if (keys.length === 4 && key === 'attachments' && keys[3] === 0) {
        messages[Number(keys[1])]!.attachments = [{}];
      }
    },
    onError(_code, offset) {
      throw new SyntaxError(`Ошибка JSON в истории на позиции ${offset}`);
    },
  }, { disallowComments: true });

  if (start < 0) {
    return { chat: JSON.parse(source) };
  }

  const metadata = JSON.parse(source.slice(0, start + 1) + source.slice(end));

  return {
    chat: { ...metadata, messages },
    rawMessages: source.slice(start, end + 1),
  };
}

/**
 * Поиск и каталог получают только поля для чтения. Срез исходного массива
 * нужен исключительно писателю при переносе неизменённых сообщений.
 */
export function catalogHistory(source: string): StoredChat {
  return catalogSnapshot(source).chat;
}
