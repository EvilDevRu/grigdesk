import { isRecord, recordOrEmpty } from '../../../../shared/lib/objects.ts';

import { isolatedFetchWithLimits } from '../isolatedFetch.ts';
import { QWEN_SERVICES } from './services.ts';
import type { QwenSnapshot } from './settings.ts';

const PROVIDERS = new Map([
  ['qwencloud-token', 'alibaba-token-plan'],
  ['dashscope-intl', 'alibaba'],
  ['dashscope-china', 'alibaba-cn'],
]);

const REFRESH_MS = 10 * 60_000;
const RETRY_MS = 60_000;

export interface MarketReasoning {
  effort: unknown[];
  toggle: boolean;
}

export type MarketModels = ReadonlyMap<string, MarketReasoning>;

const cache = new Map<string, { until: number; models: Promise<MarketModels> }>();
const noModels: MarketModels = new Map();
const fetchMetadata: typeof fetch = (url, init) => isolatedFetchWithLimits(url, init, {
  timeoutMs: 2000,
  maxBytes: 1024 * 1024,
  successJsonOnly: true,
});

/**
 * Загружает публичный справочник одного провайдера без ключа, редиректа и списка моделей аккаунта.
 * Используются только уровни модели на совпадающем адресе Chat Completions.
 */
async function readModels(provider: string, baseUrl: string, fetcher: typeof fetch): Promise<MarketModels> {
  const url = `https://models.dev/experimental/v2.0/providers/${provider}.json`;
  const response = await fetcher(url, { redirect: 'error' });
  const document: unknown = response.ok ? await response.json() : null;

  if (!isRecord(document) || document.id !== provider || !isRecord(document.models)) {
    throw new Error('Неверный каталог уровней Qwen.');
  }

  const models = new Map<string, MarketReasoning>();

  for (const [id, item] of Object.entries(document.models)) {
    const model = recordOrEmpty(item);
    const chat = recordOrEmpty(recordOrEmpty(model.api)['chat-completions']);
    const reasoning = recordOrEmpty(recordOrEmpty(chat.capabilities).reasoning
      ?? recordOrEmpty(model.capabilities).reasoning);

    if (id.startsWith('qwen') && model.id === id && chat.base_url === baseUrl
      && reasoning.supported === true && Array.isArray(reasoning.effort)) {
      models.set(id, { effort: reasoning.effort, toggle: reasoning.toggle === true });
    }
  }

  return models;
}

/**
 * Вспомогательный каталог развивает только модели из живого списка подключения.
 * Сбой справочника оставляет основной каталог и локальные декларации доступными.
 */
export async function readQwenMarketplace(
  snapshot: QwenSnapshot, fetcher?: typeof fetch,
): Promise<MarketModels> {
  const baseUrl = snapshot.models[0]?.entry.baseUrl;
  const service = QWEN_SERVICES.find((candidate) => candidate.baseUrl === baseUrl);
  const provider = service && PROVIDERS.get(service.value);

  if (!snapshot.automatic || !provider || typeof baseUrl !== 'string') {
    return noModels;
  }

  if (fetcher) {
    return readModels(provider, baseUrl, fetcher).catch(() => noModels);
  }

  const previous = cache.get(provider);

  if (previous && previous.until > Date.now()) {
    return previous.models;
  }

  const entry = {
    until: Date.now() + REFRESH_MS,
    models: readModels(provider, baseUrl, fetchMetadata).catch(() => {
      entry.until = Date.now() + RETRY_MS;

      return noModels;
    }),
  };

  cache.set(provider, entry);

  return entry.models;
}
