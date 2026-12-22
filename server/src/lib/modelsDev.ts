import { isRecord, recordOrEmpty } from '../../../shared/lib/objects.ts';

import { isolatedFetchWithLimits } from './isolatedFetch.ts';
import { resolveModelTokenLimits, type ModelTokenLimits } from './modelTokenLimits.ts';

const REFRESH_MS = 10 * 60_000;
const RETRY_MS = 60_000;
const LIMITS_GRACE_MS = 30 * 60_000;

export interface MarketReasoning {
  effort: unknown[];
  toggle: boolean;
  default?: string;
}

// Лимиты, рассуждение и входные модальности объявляются независимо.
export interface MarketModel {
  reasoning?: MarketReasoning;
  image?: boolean;
  limits?: ModelTokenLimits;
}

export type MarketModels = ReadonlyMap<string, MarketModel>;

interface CachedCatalog {
  until: number;
  models: Promise<MarketModels>;
  confirmed?: {
    at: number;
    models: MarketModels;
  };
}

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
 * Один провайдер может публиковать модели разных семейств и протоколов.
 * Параметры привязаны к точным ID и адресу Chat Completions.
 */
function publishedEntry(id: string, model: Record<string, unknown>, chat: Record<string, unknown>,
  baseUrl: string): MarketModel | undefined {
  if (model.id !== id || chat.base_url !== baseUrl) {
    return undefined;
  }

  const entry: MarketModel = {};
  const image = marketImageInput(model);
  const limit = recordOrEmpty(model.limit);
  const limits = resolveModelTokenLimits({ context: limit.context, maxOutput: limit.output });

  if (limits.context || limits.maxOutput) {
    entry.limits = limits;
  }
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

  return entry.limits || entry.reasoning || entry.image !== undefined ? entry : undefined;
}

/**
 * Загружает публичный справочник одного провайдера без ключа, редиректа и списка моделей аккаунта.
 * Временный отказ допускает короткое сохранение лимитов. Неверный документ или
 * окончательный отказ сразу отзывают старые данные именно этого маршрута.
 */
async function readModels(provider: string, baseUrl: string, fetcher: typeof fetch) {
  const url = `https://models.dev/experimental/v2.0/providers/${provider}.json`;
  const response = await fetcher(url, { redirect: 'error' });

  if (response.status === 408 || response.status === 429 || response.status >= 500) {
    throw new Error('Временный отказ models.dev');
  }

  const document: unknown = response.ok ? await response.json().catch(() => null) : null;

  if (!isRecord(document) || document.id !== provider || !isRecord(document.models)) {
    return undefined;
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
 * При перебоях можно сохранить числовые лимиты, но не разрешить отправку
 * изображений или новых параметров рассуждения по устаревшей декларации.
 */
export function marketTokenLimits(models: MarketModels): MarketModels {
  const result = new Map<string, MarketModel>();

  for (const [id, model] of models) {
    if (model.limits) {
      result.set(id, { limits: model.limits });
    }
  }

  return result;
}

/**
 * Один загрузчик разделяет запросы по точному провайдеру и адресу API.
 * Повторные ошибки не сдвигают время последнего успешного ответа. Адреса
 * провайдеров задаёт интеграция, пользовательские маршруты сюда не передаются.
 */
export function createModelsDevCatalog(fetcher: typeof fetch = fetchMetadata, now = Date.now) {
  const cache = new Map<string, CachedCatalog>();

  return async (provider: string, baseUrl: string): Promise<MarketModels> => {
    if (!/^[a-z0-9][a-z0-9-]*$/u.test(provider)) {
      return noModels;
    }

    const key = JSON.stringify([provider, baseUrl]);
    const previous = cache.get(key);

    if (previous && previous.until > now()) {
      return previous.models;
    }

    const entry: CachedCatalog = {
      until: now() + REFRESH_MS,
      models: readModels(provider, baseUrl, fetcher).then((models) => {
        if (!models) {
          entry.until = now() + RETRY_MS;

          return noModels;
        }

        entry.confirmed = { at: now(), models };

        return models;
      }, () => {
        const last = previous?.confirmed;

        entry.until = now() + RETRY_MS;

        if (!last || now() - last.at >= LIMITS_GRACE_MS) {
          return noModels;
        }

        entry.confirmed = last;
        entry.until = Math.min(entry.until, last.at + LIMITS_GRACE_MS);

        return marketTokenLimits(last.models);
      }),
    };

    cache.set(key, entry);

    return entry.models;
  };
}

export const readModelsDevCatalog = createModelsDevCatalog();
