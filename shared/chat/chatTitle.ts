const PREVIEW_LIMIT = 60;

/**
 * До получения названия сохраняем порядок слов и глагол исходной просьбы.
 * Общий для сервера и окна отрывок сохраняет пары UTF-16 и подписи Markdown-ссылок.
 */
export function chatTitleFromMessage(text: unknown): string {
  const line = String(text || '').trim().slice(0, 2048)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/^\s*(?:#{1,6}|>|[-+*])\s+/gmu, '')
    .replace(/\x60+|\*\*/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  const chars = Array.from(line);

  if (chars.length <= PREVIEW_LIMIT) {
    return line;
  }

  return chars.slice(0, PREVIEW_LIMIT - 1).join('').trimEnd() + '…';
}
