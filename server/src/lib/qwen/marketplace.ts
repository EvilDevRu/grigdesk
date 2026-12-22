import { recordOrEmpty } from '../../../../shared/lib/objects.ts';

import {
  createModelsDevCatalog, marketTokenLimits, readModelsDevCatalog, type MarketModels,
} from '../modelsDev.ts';
import { QWEN_SERVICES } from './services.ts';
import type { QwenSnapshot } from './settings.ts';

export type { MarketModel, MarketModels } from '../modelsDev.ts';

const noModels: MarketModels = new Map();

/**
 * У автоматического списка один адрес Chat Completions. Сопоставление берём
 * только из реестра сервисов. Для подключений без проверенных параметров
 * рассуждения и зрения запрашиваем только недостающие лимиты.
 */
export async function readQwenMarketplace(
  snapshot: QwenSnapshot, fetcher?: typeof fetch, purpose: 'catalog' | 'vision' = 'catalog',
): Promise<MarketModels> {
  const baseUrl = snapshot.models[0]?.entry.baseUrl;
  const service = QWEN_SERVICES.find((candidate) => candidate.baseUrl === baseUrl);

  if (!snapshot.automatic || !service || !('modelsDev' in service)) {
    return noModels;
  }

  const limitsOnly = 'limitsOnly' in service.modelsDev && service.modelsDev.limitsOnly;

  if (limitsOnly && (purpose === 'vision' || snapshot.models.every(({ entry }) => {
    const limits = recordOrEmpty(entry.tokenLimits);

    return limits.context && limits.maxOutput;
  }))) {
    return noModels;
  }

  const read = fetcher ? createModelsDevCatalog(fetcher) : readModelsDevCatalog;
  const models = await read(service.modelsDev.provider, service.baseUrl);

  return limitsOnly ? marketTokenLimits(models) : models;
}
