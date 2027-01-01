import { isRecord } from '../../../../shared/lib/objects.ts';

// Сюда попадают только строки, уже превысившие лимит. Обычные события
// разбираются без потерь, в том числе короткие диффы из той же правки.
const PREVIEW_BYTES = 16 * 1024;
const MAX_DEPTH = 128;
const ITEM_PREVIEWS = new Set([
  'aggregatedOutput', 'arguments', 'command', 'commandActions', 'content', 'contentItems',
  'inputImages', 'output', 'prompt', 'result',
]);
const RPC_FIELDS = new Set(['id', 'result', 'error']);

export interface CodexPreviewNotification {
  method: string;
  params: Record<string, unknown>;
}

/**
 * Разрешены только данные для показа. Сохраняем адрес события, статус,
 * пути файлов, сообщения агента, модерацию и ошибки даже после длинного поля.
 */
function isPreview(path: string[], key: string): boolean {
  if (path[1] !== 'params') {
    return false;
  }

  const diff = key === 'diff' && path.at(-2) === 'changes' && path.at(-1) === '';
  const parentDepth = diff ? path.length - 2 : path.length;

  if (parentDepth === 2) {
    return key === 'diff' || key === 'delta';
  }

  const item = parentDepth === 3 && path[2] === 'item';
  const snapshot = parentDepth === 5 && path[2] === 'turn' && path[3] === 'items' && path[4] === '';

  return (item || snapshot) && (diff || ITEM_PREVIEWS.has(key));
}

/**
 * Восстанавливаем только известные уведомления. Сокращённый снимок без
 * адреса или статуса нельзя интерпретировать как успешное завершение хода.
 */
function acceptsPreview(method: string, params: Record<string, unknown>): boolean {
  switch (method) {
    case 'item/started':
    case 'item/completed':
      return isRecord(params.item) && typeof params.item.type === 'string'
        && params.item.type !== 'agentMessage';
    case 'item/fileChange/patchUpdated':
      return Array.isArray(params.changes);
    case 'item/commandExecution/outputDelta':
    case 'turn/diff/updated':
      return true;
    case 'turn/completed':
      return typeof params.threadId === 'string' && params.threadId.length > 0
        && isRecord(params.turn) && typeof params.turn.id === 'string' && params.turn.id.length > 0
        && Array.isArray(params.turn.items) && typeof params.turn.status === 'string'
        && ['completed', 'failed', 'interrupted'].includes(params.turn.status);
    default:
      return false;
  }
}

/**
 * Повторно используем буфер строки для её сокращённой копии. Запись всегда
 * позади чтения. Внутри большого поля учитываем только вложенность и кавычки,
 * поэтому следующий фрагмент может начинаться посреди UTF-8 или escape-пары.
 */
export function createCodexPreview(buffer: Buffer) {
  const path: string[] = [];
  let used = 0;
  let quoted = false;
  let escaped = false;
  let stringStart = 0;
  let stringEnd = 0;
  let key = '';
  let fieldDepth = 0;
  let fieldStart = 0;
  let skipping = false;
  let rpc = false;

  /**
   * Двоеточие вне кавычек завершает ключ. Имена протокола короткие ASCII,
   * длинные и экранированные ключи никогда не разрешают сокращать значение.
   */
  function startField() {
    key = stringEnd - stringStart <= 32 ? buffer.toString('utf8', stringStart, stringEnd) : '?';
    rpc = path.length === 1 && RPC_FIELDS.has(key);

    if (isPreview(path, key)) {
      fieldDepth = path.length;
      fieldStart = used + 1;
    }
  }

  /**
   * Отслеживаем границы значений по структурным байтам JSON. Разделитель
   * после пропущенного значения снова принадлежит сохраняемой части.
   */
  function structure(byte: number) {
    if (fieldDepth === path.length && (byte === 0x2c || byte === 0x7d)) {
      fieldDepth = 0;
      skipping = false;
    }

    if (byte === 0x22) {
      quoted = true;
      stringStart = used + 1;
    } else if (byte === 0x3a && !fieldDepth) {
      startField();
    } else if (byte === 0x7b || byte === 0x5b) {
      path.push(key);
      key = '';
    } else if (byte === 0x2c) {
      key = '';
    } else if (byte === 0x7d || byte === 0x5d) {
      path.pop();
    }
  }

  /**
   * Экранированный байт не может завершить строку. Если обратная косая черта
   * была последней в порции, пропускаем первый байт следующей порции.
   */
  function stringPart(bytes: Buffer, start: number) {
    const from = start + Number(escaped);
    const quote = bytes.indexOf(0x22, from);
    let index = quote < 0 ? bytes.length : quote;

    // У base64 и длинных строк без кавычек проверяем только хвост.
    while (index > from && bytes[index - 1] === 0x5c) {
      index -= 1;
    }

    escaped = false;

    for (; index < bytes.length; index += 1) {
      if (bytes[index] === 0x5c) {
        index += 1;
      } else if (bytes[index] === 0x22) {
        quoted = false;
        stringEnd = used + index - start;

        return index + 1;
      }
    }

    escaped = index > bytes.length;

    return bytes.length;
  }

  /**
   * Сокращаем целое значение, включая массив или объект результата MCP.
   * При переполнении самих метаданных исходная защита остаётся в силе.
   */
  function write(bytes: Buffer): boolean {
    let start = 0;

    while (start < bytes.length) {
      let end = start + 1;

      if (quoted) {
        end = stringPart(bytes, start);
      } else {
        structure(bytes[start]!);
      }

      if (rpc || path.length > MAX_DEPTH) {
        return false;
      }

      const size = used + (end - start);

      if (!skipping && fieldDepth && size - fieldStart > PREVIEW_BYTES) {
        used = fieldStart + buffer.write('null', fieldStart);
        skipping = true;
      }

      if (!skipping) {
        if (size > buffer.length) {
          return false;
        }

        bytes.copy(buffer, used, start, end);
        used = size;
      }

      start = end;
    }

    return true;
  }

  /**
   * Проверяем всю оболочку вплоть до конца строки. RPC с id, даже записанным
   * после params, нельзя выдавать за уведомление или исполнять с урезанными аргументами.
   */
  function finish(): CodexPreviewNotification | null {
    let event: unknown;

    try {
      event = JSON.parse(buffer.toString('utf8', 0, used));
    } catch {
      return null;
    }

    if (!isRecord(event) || Object.keys(event).some((name) => RPC_FIELDS.has(name))
      || typeof event.method !== 'string' || !isRecord(event.params)
      || !acceptsPreview(event.method, event.params)) {
      return null;
    }

    return { method: event.method, params: event.params };
  }

  return { write, finish };
}
