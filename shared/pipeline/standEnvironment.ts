import { isRecord } from '../lib/objects.ts';

const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/u;
const RESERVED_PREFIX = /^(?:FACTORY_|STATE_|PROFILE_|GRIGDESK_|BASH_FUNC_|LD_|DYLD_)/u;
const RESERVED_NAMES = new Set(['PATH', 'HOME', 'BASH_ENV', 'ENV', 'BASHOPTS', 'SHELLOPTS', 'CDPATH', 'IFS']);
const INVALID_VALUE = /[\x00\r\n\v\f\u0085\u2028\u2029]/u;

/**
 * Одна проверка для черновиков и опубликованных маршрутов.
 * Суммарный размер считается по UTF-8 байтам имён и значений.
 */
export function standEnvironmentIssue(value: unknown): string | null {
  if (!isRecord(value) || Object.keys(value).length > 16) {
    return 'нужен объект с максимум 16 переменными';
  }

  const encoder = new TextEncoder();
  let size = 0;

  for (const key of Object.keys(value).sort()) {
    const text = value[key];

    if (!ENV_NAME.test(key)) {
      return `недопустимое имя переменной ${JSON.stringify(key)}`;
    }
    if (RESERVED_PREFIX.test(key) || RESERVED_NAMES.has(key)) {
      return `${key}: зарезервированное имя переменной`;
    }
    if (typeof text !== 'string' || Array.from(text).length > 200 || INVALID_VALUE.test(text)) {
      return `${key}: нужна строка до 200 символов без переносов и NUL`;
    }

    size += key.length + encoder.encode(text).length;
  }

  return size > 2048 ? 'суммарный размер имён и значений превышает 2 КиБ' : null;
}
