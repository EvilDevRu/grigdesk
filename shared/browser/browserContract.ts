/**
 * Серверный браузер и внешние ссылки принимают абсолютные адреса HTTP(S).
 * Credentials, управляющие символы и альтернативные схемы отклоняются до эффекта.
 */
export function browserUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 8192 || /[\u0000-\u0020]/u.test(value)) {
    throw new Error('invalid_browser_url');
  }

  const url = URL.parse(value);

  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('invalid_browser_url');
  }

  return url.href;
}
