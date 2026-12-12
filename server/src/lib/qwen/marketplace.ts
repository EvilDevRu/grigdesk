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
  default?: string;
}

// Справочник публикует рассуждение и входные модальности отдельно: модель без
// reasoning всё равно может принимать изображения, поэтому запись хранит оба признака.
export interface MarketModel {
  reasoning?: MarketReasoning;
  image?: boolean;
}

export type MarketModels = ReadonlyMap<string, MarketModel>;

const cache = new Map<string, { until: number; models: Promise<MarketModels> }>();
const noModels: MarketModels = new Map();
const fetchMetadata: typeof fetch = (url, init) => isolatedFetchWithLimits(url, init, {
  timeoutMs: 2000,
  maxBytes: 1024 * 1024,
  successJsonOnly: true,
});

/**
 * В документе v2.0 входы перечислены MIME-типами (`image/png`) у части провайдеров
 * и простым именем `image` у других. Отсутствие списка — молчание справочника,
 * а не объявление «только текст».
 */
function marketImageInput(model: Record<string, unknown>): boolean | undefined {
  const input = recordOrEmpty(model.modalities).input;

  if (!Array.isArray(input)) {
    return undefined;
  }

  return input.some((item) => item === 'image'
    || (typeof item === 'string' && item.startsWith('image/')));
}

/**
 * Точное совпадение держит подпись справочника за своим провайдером и адресом:
 * сторонняя модель того же подключения получает объявленные уровни наравне с qwen,
 * а запись с чужим id или base_url не попадает в каталог вовсе. Префикс имени
 * больше не решает, потому что подключение Qwen обслуживает и сторонние модели.
 */
function publishedEntry(id: string, model: Record<string, unknown>, chat: Record<string, unknown>,
  baseUrl: string): MarketModel | undefined {
  if (model.id !== id || chat.base_url !== baseUrl) {
    return undefined;
  }

  const entry: MarketModel = {};
  const image = marketImageInput(model);

  if (image !== undefined) {
    entry.image = image;
  }

  const reasoning = recordOrEmpty(recordOrEmpty(chat.capabilities).reasoning
    ?? recordOrEmpty(model.capabilities).reasoning);

  if (reasoning.supported === true && Array.isArray(reasoning.effort)) {
    const preset = recordOrEmpty(reasoning.default);
    const fallback = preset.type === 'effort' && typeof preset.value === 'string'
      ? preset.value : undefined;

    entry.reasoning = {
      effort: reasoning.effort,
      toggle: reasoning.toggle === true,
      ...(fallback ? { default: fallback } : {}),
    };
  }

  return entry.reasoning || entry.image !== undefined ? entry : undefined;
}

/**
 * Загружает публичный справочник одного провайдера без ключа, редиректа и списка моделей аккаунта.
 * Используются объявленные уровни модели и входные модальности на совпадающем адресе Chat Completions.
 */
async function readModels(provider: string, baseUrl: string, fetcher: typeof fetch): Promise<MarketModels> {
  const url = `https://models.dev/experimental/v2.0/providers/${provider}.json`;
  const response = await fetcher(url, { redirect: 'error' });
  const document: unknown = response.ok ? await response.json() : null;

  if (!isRecord(document) || document.id !== provider || !isRecord(document.models)) {
    throw new Error('Неверный каталог уровней Qwen.');
  }

  const models = new Map<string, MarketModel>();

  for (const [id, item] of Object.entries(document.models)) {
    const model = recordOrEmpty(item);
    const chat = recordOrEmpty(recordOrEmpty(model.api)['chat-completions']);
    const entry = publishedEntry(id, model, chat, baseUrl);

    if (entry) {
      models.set(id, entry);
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
