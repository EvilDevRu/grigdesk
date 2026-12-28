import { setImmediate as yieldToLoop } from 'node:timers/promises';
import { LARGE_HISTORY_BYTES } from './catalogHistory.ts';
import type { StoredChat } from './historyStore.ts';

/**
 * На больших историях кодируем фрагменты прямо в итоговый буфер. Одна кириллическая
 * строка иначе заставляет V8 выделить двухбайтовую строку размером со весь файл.
 */
async function encodeParts(parts: string[]): Promise<string | Buffer> {
  const size = parts.reduce((total, part) => total + Buffer.byteLength(part), 0);

  if (size < LARGE_HISTORY_BYTES) {
    return parts.join('');
  }

  const bytes = Buffer.allocUnsafe(size);
  let offset = 0;
  let started = performance.now();

  for (const part of parts) {
    offset += bytes.write(part, offset);

    if (performance.now() - started >= 8) {
      await yieldToLoop();
      started = performance.now();
    }
  }

  if (offset !== size) {
    throw new Error('Неполная запись истории в буфер');
  }

  return bytes;
}

/**
 * Кодируем поля и сообщения порциями до восьми мс. До выбора ревизии храним
 * фрагменты, чтобы не создавать несколько строк размером со всю историю.
 */
export async function serializeHistoryChat(chat: StoredChat, rawMessages?: string) {
  const parts: string[] = ['{'];
  let revisionIndex = -1;
  let started = performance.now();

  for (const key of Object.keys(chat)) {
    const value = chat[key];
    const separator = parts.length === 1 ? '' : ',';

    if (key === 'messages' && rawMessages !== undefined) {
      parts.push(separator, '"messages":', rawMessages);
    } else if (key === 'messages' && Array.isArray(value)) {
      parts.push(separator, '"messages":[');

      for (let index = 0; index < value.length; index += 1) {
        const messageKey = JSON.stringify(String(index));
        const field = JSON.stringify({ [index]: value[index] });

        if (index) {
          parts.push(',');
        }

        parts.push(field === '{}' ? 'null' : field.slice(messageKey.length + 2, -1));

        if (performance.now() - started >= 8) {
          await yieldToLoop();
          started = performance.now();
        }
      }

      parts.push(']');
    } else {
      const field = JSON.stringify({ [key]: value });

      if (field !== '{}') {
        parts.push(separator);

        if (key === 'revision') {
          revisionIndex = parts.length;
        }

        parts.push(field.slice(1, -1));
      }
    }

    if (performance.now() - started >= 8) {
      await yieldToLoop();
      started = performance.now();
    }
  }

  parts.push('}');

  /**
   * Меняем только поле ревизии в копии массива. Фрагменты сообщений общие
   * для сравнения, строковой выдачи и записи в UTF-8.
   */
  function revised(revision: number) {
    const next = [...parts];
    const field = '"revision":' + JSON.stringify(revision);

    if (revisionIndex < 0) {
      next.splice(-1, 0, parts.length === 2 ? '' : ',', field);
    } else {
      next[revisionIndex] = field;
    }

    return next;
  }

  return {
    get json(): string {
      return parts.join('');
    },
    /**
     * Сравнение без склейки всего файла. Совпадение префикса недостаточно,
     * поэтому проверяем и конечную длину исходной строки.
     */
    matches(previous: string): boolean {
      let offset = 0;

      for (const part of parts) {
        if (!previous.startsWith(part, offset)) {
          return false;
        }

        offset += part.length;
      }

      return offset === previous.length;
    },
    /**
     * Собираем только выбранную ревизию. Исходные фрагменты остаются неизменными,
     * включая порядок полей и результат единственного вызова toJSON.
     */
    withRevision(revision: number): string {
      return revised(revision).join('');
    },
    forWrite(revision?: number) {
      return encodeParts(revision === undefined ? parts : revised(revision));
    },
  };
}
