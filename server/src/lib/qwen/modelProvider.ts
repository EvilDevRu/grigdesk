import { createHash } from 'node:crypto';

import type { QwenModel } from './settings.ts';

const defaultEndpoints = new Map([
  ['openai', 'https://api.openai.com/v1'],
  ['anthropic', 'https://api.anthropic.com'],
  ['gemini', 'https://generativelanguage.googleapis.com'],
]);

const authTypes = new Map([
  ['anthropic', 'api-key'],
  ['gemini', 'google-api-key'],
]);

/**
 * Провайдер остаётся тем же при перестановке каталога. Ключ хранится у шлюза.
 * Публичные id GrigDesk остаются стабильными для сохранённых чатов и маршрутов.
 */
export function qwenModelProvider(model: QwenModel) {
  const protocol = model.authType;
  const baseUrl = String(model.entry.baseUrl || defaultEndpoints.get(protocol) || '');
  const envKey = model.entry.envKey;

  if (!defaultEndpoints.has(protocol) || !baseUrl || typeof envKey !== 'string') {
    return null;
  }

  const digest = createHash('sha256').update(JSON.stringify([protocol, baseUrl, envKey]));

  return {
    id: `grigdesk-${digest.digest('hex').slice(0, 24)}`,
    protocol,
    baseUrl,
    envKey,
    authType: authTypes.get(protocol) || 'bearer',
  };
}
