import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import type { Stats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { setImmediate as yieldToLoop } from 'node:timers/promises';

import { sha256 } from '../../../../shared/node/hash.ts';
import { sameFileStat } from './catalogCache.ts';
import type { ChatMessage, StoredChat } from './historyStore.ts';
import { restoreLegacyTitle } from './historyTitle.ts';
import { historyRange, historyWindow, WINDOW_BYTES } from './historyWindow.ts';

const CACHE_BYTES = 8 * 1024 * 1024;
const MAX_FILES = 32;
const DIGEST_BYTES = 32;

interface MessageIndex {
  offsets: Uint32Array;
  hashes: Buffer;
}

interface FileIndex extends MessageIndex {
  start: number;
  stat: Stats;
  version: string;
  metadata: Buffer;
  weight: number;
}

/**
 * Один проход даёт точные длины в UTF-8 и SHA-256 всех границ массива.
 * Закрывающая скобка идёт только в копию хеша, как при JSON.stringify(slice).
 */
async function indexMessages(rows: ChatMessage[]): Promise<MessageIndex> {
  const offsets = new Uint32Array(rows.length + 1);
  const hashes = Buffer.alloc((rows.length + 1) * DIGEST_BYTES);
  const hash = createHash('sha256').update('[');
  let started = performance.now();

  hash.copy().update(']').digest().copy(hashes);

  for (let i = 0; i < rows.length; i += 1) {
    const bytes = Buffer.from(JSON.stringify(rows[i]));

    if (i > 0) {
      hash.update(',');
    }

    offsets[i + 1] = offsets[i]! + bytes.length + 1;
    hash.update(bytes).copy().update(']').digest().copy(hashes, (i + 1) * DIGEST_BYTES);

    if (performance.now() - started >= 8) {
      await yieldToLoop();
      started = performance.now();
    }
  }

  return {
    offsets,
    hashes,
  };
}

function prefix(index: MessageIndex, end: number) {
  return index.hashes.toString('hex', end * DIGEST_BYTES, (end + 1) * DIGEST_BYTES);
}

/**
 * Длина заголовка в памяти может отличаться от исходной после восстановления темы.
 * Маркер даёт только кандидата. Сверяем все байты массива с хешем разобранных
 * сообщений, чтобы вложенное поле messages или отступы не сдвинули границы.
 */
function messageStart(source: Buffer, index: MessageIndex) {
  const marker = '"messages":[';
  const total = index.offsets.length - 1;
  const length = index.offsets[total]!;
  const field = source.subarray(0, source.length - length).indexOf(marker);

  if (field < 0) {
    return -1;
  }

  const start = field + marker.length;
  const array = source.subarray(start - 1, start + length);

  return sha256(array) === prefix(index, total) ? start : -1;
}

/**
 * Смещение следующего сообщения учитывает запятую. В мягкий бюджет окна
 * входят только тела сообщений, без запятых и скобок.
 */
function indexedRange(chat: StoredChat, index: MessageIndex, before: string, limit: number) {
  const { offsets } = index;

  return historyRange(chat, {
    total: offsets.length - 1,
    size: (i) => offsets[i + 1]! - offsets[i]! - 1,
    prefix: (end) => prefix(index, end),
  }, before, limit);
}

/**
 * Читаем ровно один диапазон из того же дескриптора, который прошёл проверку stat.
 * При коротком чтении или внешней правке во время чтения отбрасываем весь срез.
 */
async function readSlice(file: FileHandle, index: FileIndex, offset: number, end: number) {
  if (offset === end) {
    return [];
  }

  const position = index.start + index.offsets[offset]!;
  const size = index.offsets[end]! - index.offsets[offset]! - 1;
  const bytes = Buffer.allocUnsafe(size);
  const { bytesRead } = await file.read(bytes, 0, size, position);

  if (bytesRead !== size || !sameFileStat(index.stat, await file.stat())) {
    return null;
  }

  return JSON.parse('[' + bytes.toString('utf8') + ']') as ChatMessage[];
}

/**
 * Кэш одного хранилища. Даже для очень длинной ленты между запросами
 * остаются только смещения, хеши и метаданные без массива сообщений.
 */
export class HistoryFileWindows {
  private readonly files = new Map<string, FileIndex>();
  private bytes = 0;

  forget(path: string) {
    const old = this.files.get(path);

    if (old) {
      this.bytes -= old.weight;
      this.files.delete(path);
    }
  }

  /**
   * Прочтение и переименование меняют файл. При сверке шапки пробуем
   * перенести уже готовый индекс, только если все сообщения совпадают.
   */
  refresh(path: string, stat: Stats, version: string, chat: StoredChat, source: Buffer,
    index: MessageIndex | undefined = this.files.get(path)) {
    if (!index) {
      return;
    }

    const cached = this.files.get(path);

    if (cached && sameFileStat(cached.stat, stat) && cached.version === version) {
      return;
    }

    this.forget(path);

    if (index.offsets.length !== (chat.messages?.length || 0) + 1) {
      return;
    }

    const metadata = Buffer.from(JSON.stringify({
      ...chat,
      messages: [],
    }));
    const weight = index.offsets.byteLength + index.hashes.length + metadata.length;
    const start = messageStart(source, index);

    if (start < 0 || weight > CACHE_BYTES) {
      return;
    }

    this.files.set(path, {
      offsets: index.offsets,
      hashes: index.hashes,
      start,
      stat,
      version,
      metadata,
      weight,
    });
    this.bytes += weight;

    for (const key of this.files.keys()) {
      if (this.files.size <= MAX_FILES && this.bytes <= CACHE_BYTES) {
        break;
      }

      this.forget(key);
    }
  }

  /**
   * Удерживаем порядок недавних чтений, но не возвращаем старую версию
   * в кэш, если сверка каталога за время чтения уже обновила метаданные.
   */
  private async fromIndex(file: FileHandle, path: string, id: string, stat: Stats,
    before: string, limit: number) {
    const cached = this.files.get(path);

    if (!cached || !sameFileStat(cached.stat, stat)) {
      return null;
    }

    const chat: StoredChat = JSON.parse(cached.metadata.toString('utf8'));

    if (chat.id !== id) {
      return null;
    }

    this.files.delete(path);
    this.files.set(path, cached);

    const window = indexedRange(chat, cached, before, limit);
    const messages = await readSlice(file, cached, window.offset, window.end);

    if (!messages) {
      return null;
    }

    chat.messages = messages;

    return {
      chat,
      window,
      version: cached.version,
    };
  }

  /**
   * Проверка и чтение идут по одному снимку при атомарной замене файла.
   * Полный разбор нужен только при первом запросе или изменении файла.
   */
  async read(path: string, id: string, before: string, limit: number, versionOf: (data: Buffer) => string) {
    const file = await fs.open(path, 'r');

    try {
      const stat = await file.stat();
      const cached = await this.fromIndex(file, path, id, stat, before, limit);

      if (cached) {
        return cached;
      }

      const source = await file.readFile();
      const chat: StoredChat = JSON.parse(source.toString('utf8'));

      if (chat?.id !== id) {
        return null;
      }

      restoreLegacyTitle(chat);

      const version = versionOf(source);
      const rows = chat.messages || [];

      if (source.length < WINDOW_BYTES || !rows.length
        || (rows.length + 1) * (DIGEST_BYTES + Uint32Array.BYTES_PER_ELEMENT) > CACHE_BYTES) {
        return {
          ...historyWindow(chat, before, limit),
          version,
        };
      }

      const index = await indexMessages(rows);

      if (sameFileStat(stat, await file.stat())) {
        this.refresh(path, stat, version, chat, source, index);
      }

      const window = indexedRange(chat, index, before, limit);

      chat.messages = rows.slice(window.offset, window.end);

      return {
        chat,
        window,
        version,
      };
    } finally {
      await file.close();
    }
  }
}
