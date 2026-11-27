const PREFIX = 'qwencloud-opaque:v1:';
// В хранилище .env кодированное значение вместе с префиксом должно занять до 8192 символов.
const MAX_ENCODED_LENGTH = 8192;
const HEADER_TOKEN = /^[!-~]{1,8192}$/u;

/**
 * QwenCloud выдаёт непрозрачный токен с символами, которые env-файл
 * не принимает. Кодируем только значение для хранения, сохраняя байты HTTP-токена.
 */
export function encodeQwenCloudQuotaToken(value: unknown): string | null {
  if (typeof value !== 'string' || !HEADER_TOKEN.test(value)) {
    return null;
  }

  const stored = PREFIX + Buffer.from(value, 'ascii').toString('base64url');

  return stored.length <= MAX_ENCODED_LENGTH ? stored : null;
}

/**
 * Восстанавливаем исходный токен только для запроса к QwenCloud. Прежние
 * вручную сохранённые значения остаются рабочими, повреждённый формат отклоняем.
 */
export function decodeQwenCloudQuotaToken(stored: string | undefined): string | null {
  if (!stored) {
    return null;
  }

  if (!stored.startsWith(PREFIX)) {
    return HEADER_TOKEN.test(stored) ? stored : null;
  }

  if (stored.length > MAX_ENCODED_LENGTH) {
    return null;
  }

  const token = Buffer.from(stored.slice(PREFIX.length), 'base64url').toString('latin1');

  return encodeQwenCloudQuotaToken(token) === stored ? token : null;
}
