import { isRecord } from '../lib/objects.ts';

export interface BrowserCredentialKey {
  id: string;
  preview: string;
  current?: boolean;
}

export type BrowserCredentialInput =
  | { action: 'start' }
  | { action: 'poll' | 'cancel'; attemptId: string }
  | {
    action: 'save';
    attemptId: string;
    keyId?: string;
    key?: string;
  };

export type BrowserCredentialResult =
  | {
    state: 'open';
    attemptId: string;
    url: string;
    retryMs: number;
  }
  | { state: 'waiting'; retryMs: number }
  | { state: 'ready'; keys: BrowserCredentialKey[] }
  | { state: 'saved' | 'cancelled' };

/**
 * Проверяем состояния мастера на границе транспорта. Поля ключей
 * содержат только маски и идентификаторы, которые можно показать на экране.
 */
export function decodeBrowserCredentialResult(raw: unknown): BrowserCredentialResult {
  if (isRecord(raw)) {
    if (raw.state === 'saved' || raw.state === 'cancelled') {
      return { state: raw.state };
    }

    if (raw.state === 'ready' && Array.isArray(raw.keys) && raw.keys.every((key) =>
      isRecord(key) && typeof key.id === 'string' && typeof key.preview === 'string'
      && (key.current === undefined || typeof key.current === 'boolean'))) {
      const keys = (raw.keys as BrowserCredentialKey[]).map(({ id, preview, current }) => ({
        id,
        preview,
        current,
      }));

      return { state: 'ready', keys };
    }

    if (typeof raw.retryMs === 'number' && Number.isFinite(raw.retryMs) && raw.retryMs > 0) {
      if (raw.state === 'waiting') {
        return { state: 'waiting', retryMs: raw.retryMs };
      }

      if (raw.state === 'open' && typeof raw.url === 'string' && typeof raw.attemptId === 'string') {
        return {
          state: 'open',
          url: raw.url,
          attemptId: raw.attemptId,
          retryMs: raw.retryMs,
        };
      }
    }
  }

  throw new TypeError('Некорректный ответ мастера подключения');
}
