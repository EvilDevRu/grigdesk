import { createHash } from 'node:crypto';
import type { Hash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync } from 'node:fs';

import type { ChatMessage, StoredChat } from '../historyStore.ts';
import { isHistoryCounter } from './identity.ts';
import { InvalidHistory, JsonInput } from './jsonInput.ts';

const LONG_TEXT = 256 * 1024;
const MAX_RECORD = 32 * 1024 * 1024;

export interface LargeText {
  hash: string;
  bytes: number;
  replyHash: number;
  preview: string;
}

export interface LegacyObserver {
  onMessage?: (message: ChatMessage, large?: LargeText) => void;
  onText?: (part: string, value: string) => void;
}

/**
 * Одинаковое вычисление короткого начала, превью и ключа ответа
 * при импорте и при обратной проверке по частям из SQLite.
 */
export function textSummary() {
  const hash = createHash('sha256');
  let replyHash = 2166136261;
  let bytes = 2;
  let text = '';
  let preview = '';

  /**
   * Поддерживаем прежнее JSON-экранирование при подсчёте длины и хэша.
   * В памяти остаётся только ограниченное начало для карточки.
   */
  const append = (part: string, encoded = JSON.stringify(part).slice(1, -1)) => {
    if (text.length < 2048) {
      text = (text + part).slice(0, 2048);
    }

    bytes += Buffer.byteLength(encoded);
    hash.update(encoded);

    if (preview.length < 600) {
      preview = (preview + part).trimStart().slice(0, 600);
    }

    for (let offset = 0; offset < part.length; offset++) {
      const code = part.charCodeAt(offset);

      replyHash = Math.imul(replyHash ^ code, 16777619);

      if (code >= 0xd800 && code <= 0xdbff && part.codePointAt(offset)! > 0xffff) {
        offset++;
      }
    }

    return encoded;
  };

  return {
    append,
    read(encoded: string) {
      const value: string = JSON.parse('"' + encoded + '"');

      append(value, encoded);

      return value;
    },
    finish() {
      return {
        text,
        large: {
          hash: hash.digest('hex'),
          bytes,
          replyHash: replyHash >>> 0,
          preview,
        },
      };
    },
  };
}

/**
 * Для очень длинного текста сохраняем только начало, идентичность ответа
 * старого формата и сырой размер. Значения хэшируются в кодировке JSON,
 * чтобы не потерять непарные суррогаты при преобразовании в UTF-8.
 */
function textField(input: JsonInput, output: LegacyObserver): { text: string; large?: LargeText } {
  const iterator = input.stringParts();
  let first = '';

  for (let next = iterator.next(); !next.done; next = iterator.next()) {
    first += next.value;

    if (first.length > LONG_TEXT) {
      break;
    }
  }

  if (first.length <= LONG_TEXT) {
    return { text: first };
  }

  const summary = textSummary();
  const encoded = summary.append(first);

  output.onText?.(encoded, first);

  for (const part of iterator) {
    const raw = summary.append(part);

    output.onText?.(raw, part);
  }

  return summary.finish();
}

/**
 * Независимая сверка логической последовательности учитывает и порядок,
 * и каждое поле, в том числе различие отсутствующего и пустого массива.
 */
export function addToDigest(hash: Hash, message: ChatMessage, largeHash = '') {
  hash.update(JSON.stringify(message));
  hash.update(largeHash);
  hash.update('\n');
}

/**
 * Индексируемые строки должны иметь однозначное представление в SQLite.
 * Текст, включая NUL и одиночные суррогаты, всегда хранится в JSON.
 */
function checkScalar(value: unknown, indexed = false) {
  if (value !== null && typeof value === 'object') {
    throw new InvalidHistory('invalid_field');
  }
  if (indexed && typeof value === 'string' && (value.includes('\0') || /[\ud800-\udfff]/u.test(value))) {
    throw new InvalidHistory('invalid_key');
  }
}

/**
 * Время в старом файле может быть строкой, но не объектом. Для счётчиков
 * нужна целая позиция с запасом на следующее увеличение. Иначе курсор
 * не воспроизводится, а очередная ревизия может повторить предыдущую.
 */
function checkPosition(value: unknown, counter = false) {
  checkScalar(value);

  if (counter ? !isHistoryCounter(value) : Math.abs(Number(value)) > Number.MAX_SAFE_INTEGER) {
    throw new InvalidHistory('invalid_number');
  }
}

/**
 * Проверяем поля, по которым строятся каталог и признаки карточки.
 * Незнакомые дополнительные поля не меняют форму при переносе.
 */
function checkCard(chat: StoredChat) {
  for (const key of ['title', 'draft', 'surface']) {
    checkScalar(chat[key]);
  }

  for (const key of ['purpose', 'logicalIdentity', 'taskId', 'historyClearId']) {
    checkScalar(chat[key], true);
  }

  for (const key of ['createdAt', 'updatedAt', 'closedAt']) {
    checkPosition(chat[key]);
  }

  checkPosition(chat.revision, true);
  checkPosition(chat.mobileHistoryEpoch, true);

  if (chat.modelRef && typeof chat.modelRef === 'object' && 'provider' in chat.modelRef) {
    checkScalar(chat.modelRef.provider, true);
  }

  if (Array.isArray(chat.draftAttachments)) {
    for (const item of chat.draftAttachments) {
      if (!item || typeof item !== 'object') {
        throw new InvalidHistory('invalid_attachment');
      }

      checkScalar(item.name);
    }
  }
}

/**
 * Корневой messages допускается в любом месте объекта. Вложенное поле
 * того же имени не меняет режим сканирования. Неполные объекты отвергаются.
 */
function readRows(input: JsonInput, output: LegacyObserver, hash: Hash) {
  input.expect('[');

  let count = 0;

  while (input.peek() !== ']') {
    if (count) {
      input.expect(',');
    }

    input.tokens = 0;

    const record: ChatMessage = Object.create(null);
    const start = input.bytes;
    let large: LargeText | undefined;
    let streamed = 0;

    input.object((key) => {
      if (key === 'text' && input.peek() === '"') {
        const before = input.bytes;
        const value = textField(input, output);

        record.text = value.text;
        large = value.large;
        streamed += input.bytes - before;
      } else {
        record[key] = input.field();
      }

      if (input.bytes - start - streamed > MAX_RECORD) {
        throw new InvalidHistory('message_too_large');
      }
    });
    checkScalar(record.text);
    checkScalar(record.runId);
    checkScalar(record.role, true);
    checkScalar(record.kind, true);

    for (const key of ['at', 'sentAt', 'startedAt', 'completedAt']) {
      checkPosition(record[key]);
    }

    checkPosition(record.revision, true);
    checkPosition(record.sequence, true);

    addToDigest(hash, record, large?.hash);
    output.onMessage?.(record, large);
    count++;
  }

  input.expect(']');

  return count;
}

/**
 * Один файловый дескриптор проходит от начала до EOF. Вся миграция
 * живёт в worker, поэтому блокирующее чтение здесь не останавливает HTTP.
 */
export function readLegacy(file: string, output: LegacyObserver = {}, bufferSize?: number) {
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));

  try {
    const input = new JsonInput(fd, bufferSize);
    const stat = fstatSync(fd);
    const metadata: StoredChat = Object.create(null);
    const hash = createHash('sha256');
    let bodyBytes = 0;
    let messages = 0;
    let present = false;

    if (!stat.isFile() || stat.nlink !== 1) {
      throw new InvalidHistory('unsafe_file');
    }

    input.object((key) => {
      if (key === 'messages') {
        const before = input.bytes;

        const tokens = input.tokens;

        messages = readRows(input, output, hash);
        input.tokens = tokens;
        bodyBytes = input.bytes - before;
        present = true;
      } else {
        metadata[key] = input.field();
      }

      if (input.bytes - bodyBytes > MAX_RECORD) {
        throw new InvalidHistory('metadata_too_large');
      }
    });

    checkCard(metadata);

    if (input.peek()) {
      throw new InvalidHistory();
    }

    const end = fstatSync(fd);

    if (stat.size !== input.bytes || stat.size !== end.size || stat.ctimeMs !== end.ctimeMs) {
      throw new InvalidHistory('file_changed');
    }

    return {
      metadata,
      messages,
      present,
      bytes: input.bytes,
      hash: input.hash.digest('hex'),
      digest: hash.digest('hex'),
    };
  } finally {
    closeSync(fd);
  }
}
