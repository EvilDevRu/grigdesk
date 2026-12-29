import { createHash } from 'node:crypto';
import { readSync } from 'node:fs';

const SPACE = /^[ \r\n\t]$/;
const DEPTH = 128;
const MAX_FIELD = 32 * 1024 * 1024;
const MAX_TOKENS = 512 * 1024;

export class InvalidHistory extends Error {
  constructor(code = 'invalid_json') {
    super(code);
    this.name = 'InvalidHistory';
  }
}

/**
 * Нормализуем десятичную запись без повторного округления мантиссы.
 * Разница только в нулях и положении точки не меняет значение числа.
 */
function decimal(source: string) {
  const [whole = '', power = '0'] = source.toLowerCase().split('e');
  const negative = whole.startsWith('-');
  const [integer = '', fraction = ''] = whole.slice(Number(negative)).split('.');
  const digits = (integer + fraction).replace(/^0+/, '');
  let end = digits.length;

  if (!end) {
    return '0';
  }

  while (digits[end - 1] === '0') {
    end--;
  }

  const exponent = Number(power) - fraction.length + digits.length - end;

  return (negative ? '-' : '') + digits.slice(0, end) + 'e' + exponent;
}

/**
 * У целых идентификаторов и малых дробей JSON.parse может потерять знаки
 * ещё до вычисления отпечатков. Сверяем запись из исходного JSON с тем,
 * что реально вернём через API и запишем при обратном экспорте.
 */
function exactNumber(_key: string, value: unknown, context?: { source?: string }) {
  if (typeof value === 'number') {
    const source = context?.source;

    if (!source || !Number.isFinite(value)
      || (source !== String(value) && decimal(source) !== decimal(String(value)))) {
      throw new InvalidHistory('invalid_number');
    }
  }

  return value;
}

/**
 * JSON.parse сообщает кусок входной строки при ошибке. Вместо него
 * миграционный отчёт получит постоянный код без фрагмента переписки.
 */
function parsed(value: string, field = false) {
  try {
    // Только длинная мантисса или большой порядок могут потерять
    // значащие цифры при переходе в Number и обратно. Текст читается отдельно.
    const risky = field && /[0-9.]{16}|[0-9][eE][+-]?[0-9]{3}/.test(value);

    return risky ? JSON.parse(value, exactNumber) : JSON.parse(value);
  } catch (error) {
    if (error instanceof InvalidHistory) {
      throw error;
    }

    throw new InvalidHistory();
  }
}

/**
 * Каждому двоеточию вне строк соответствует ключ объекта. Если JSON.parse
 * объединил повторные или одинаково декодируемые имена, ключей окажется
 * меньше. Заодно исключаем числа, которые JSON.stringify превратит в null.
 */
function checkValue(value: unknown, depth = 0): number {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new InvalidHistory('invalid_number');
  }
  if (!value || typeof value !== 'object') {
    return 0;
  }
  if (depth >= DEPTH) {
    throw new InvalidHistory('too_deep');
  }

  const children = Array.isArray(value) ? value : Object.values(value);
  let keys = Array.isArray(value) ? 0 : children.length;

  for (const child of children) {
    keys += checkValue(child, depth + 1);
  }

  return keys;
}

export class JsonInput {
  readonly hash = createHash('sha256');
  readonly fd: number;

  private readonly buffer: Buffer;
  private readonly decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  private source = '';
  private offset = 0;
  private ended = false;
  bytes = 0;
  tokens = 0;

  constructor(fd: number, size = 128 * 1024) {
    this.fd = fd;
    this.buffer = Buffer.allocUnsafe(size);
  }

  /**
   * Декодер переносит неполные символы через границу буферов. Хэш файла
   * считается до декодирования по тем же байтам, которые проходят разбор.
   */
  private current(): string {
    while (this.offset >= this.source.length && !this.ended) {
      const size = readSync(this.fd, this.buffer);
      const bytes = this.buffer.subarray(0, size);

      this.ended = size === 0;
      this.bytes += size;
      this.hash.update(bytes);
      this.offset = 0;

      try {
        this.source = this.decoder.decode(bytes, { stream: !this.ended });
      } catch {
        throw new InvalidHistory('invalid_utf8');
      }
    }

    return this.source[this.offset] || '';
  }

  peek(): string {
    while (SPACE.test(this.current())) {
      this.offset++;
    }

    return this.current();
  }

  expect(symbol: string) {
    if (this.peek() !== symbol) {
      throw new InvalidHistory();
    }

    this.offset++;
  }

  /**
   * Текст одной реплики бывает крупнее доступной кучи. Отдельно
   * декодируем только законченные escape-последовательности. Пару UTF-16
   * не делим между выдачами, чтобы сохранить байты JSON.stringify.
   */
  *stringParts(): Generator<string> {
    this.expect('"');

    const special = /["\\]/g;
    let carry = '';

    while (this.current()) {
      const begin = this.offset;
      let raw = '';
      let done = false;

      special.lastIndex = begin;

      for (;;) {
        const match = special.exec(this.source);

        if (!match) {
          this.offset = this.source.length;
          raw = this.source.slice(begin);
          break;
        }

        if (match[0] === '"') {
          raw = this.source.slice(begin, match.index);
          this.offset = special.lastIndex;
          done = true;
          break;
        }

        const end = match.index + (this.source[match.index + 1] === 'u' ? 6 : 2);

        if (end <= this.source.length) {
          special.lastIndex = end;
          continue;
        }

        raw = this.source.slice(begin);
        this.offset = this.source.length;

        const position = match.index - begin;

        while (raw.length < position + (raw[position + 1] === 'u' ? 6 : 2)) {
          const char = this.current();

          if (!char) {
            throw new InvalidHistory();
          }

          raw += char;
          this.offset++;
        }

        break;
      }

      let text = carry + parsed('"' + raw + '"');

      carry = '';

      if (!done && /[\ud800-\udbff]$/.test(text)) {
        carry = text.slice(-1);
        text = text.slice(0, -1);
      }

      if (text) {
        yield text;
      }

      if (done) {
        return;
      }
    }

    throw new InvalidHistory();
  }

  /**
   * Вложенные данные обычного поля передаются штатному JSON.parse.
   * Здесь достаточно найти разделитель верхнего уровня вне строк.
   */
  field(): unknown {
    const pattern = /[\[\]{}",:\\]/g;
    let result = '';
    let depth = 0;
    let keys = 0;
    let quoted = false;
    let escape = false;

    while (this.current()) {
      const begin = this.offset;

      pattern.lastIndex = begin + Number(escape);
      escape = false;

      for (let match = pattern.exec(this.source); match; match = pattern.exec(this.source)) {
        const char = match[0];

        // Даже короткое поле из миллионов пустых объектов может исчерпать
        // кучу уже при JSON.parse. Пунктуацию внутри строк не считаем.
        if (!quoted && ++this.tokens > MAX_TOKENS) {
          throw new InvalidHistory('field_too_wide');
        }
        if (char === '"') {
          quoted = !quoted;
        } else if (quoted) {
          if (char === '\\') {
            escape = pattern.lastIndex === this.source.length;
            pattern.lastIndex++;
          }
        } else if (char === ':') {
          keys++;
        } else if (char === '[' || char === '{') {
          if (++depth > DEPTH) {
            throw new InvalidHistory('too_deep');
          }
        } else if (!depth && (char === ',' || char === '}' || char === ']')) {
          this.offset = match.index;

          const value = parsed(result + this.source.slice(begin, this.offset), true);

          if (keys !== checkValue(value)) {
            throw new InvalidHistory('invalid_key');
          }

          return value;
        } else if (char === '}' || char === ']') {
          depth--;
        }
      }

      result += this.source.slice(begin);

      if (result.length > MAX_FIELD) {
        throw new InvalidHistory('field_too_large');
      }

      this.offset = this.source.length;
    }

    throw new InvalidHistory();
  }

  /**
   * Строгий объект сохраняет порядок полей и не допускает повторных
   * ключей верхнего уровня. Специализированный читатель сам потребляет значение.
   */
  object(consume: (key: string) => void) {
    this.expect('{');

    const keys = new Set<string>();

    while (this.peek() !== '}') {
      if (keys.size) {
        this.expect(',');
      }

      let name = '';

      for (const part of this.stringParts()) {
        name += part;

        if (name.length > 65536) {
          throw new InvalidHistory('field_name_too_large');
        }
      }

      if (keys.has(name) || keys.size >= 65536) {
        throw new InvalidHistory('invalid_key');
      }

      keys.add(name);
      this.expect(':');
      consume(name);
    }

    this.expect('}');
  }
}
