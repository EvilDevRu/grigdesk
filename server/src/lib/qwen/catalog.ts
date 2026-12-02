import { recordOrEmpty } from '../../../../shared/lib/objects.ts';

import { resolveQwenSnapshot } from './discovery.ts';
import { classifyQwenModel } from './modelClassification.ts';
import { qwenModelProvider } from './modelProvider.ts';
import { QWEN_SERVICES } from './services.ts';
import type { QwenSnapshot } from './settings.ts';

const QWEN4_MAX_URLS = new Set<string>(QWEN_SERVICES
  .filter((service) => service.value === 'qwencloud-token'
    || ('group' in service && ['qwencloud-api', 'model-studio'].includes(service.group)))
  .map((service) => service.baseUrl));

const MODEL_STUDIO_WORKSPACE_HOST = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.([a-z\d-]+)\.maas\.aliyuncs\.com$/u;
const MODEL_STUDIO_WORKSPACE_REGIONS = new Set([
  'ap-southeast-1', 'cn-beijing', 'cn-hongkong', 'eu-central-1', 'ap-northeast-1', 'us-east-1',
]);

export const QWEN4_MAX_CONTEXT_WINDOW = 1_000_000;
export const QWEN4_MAX_REASONING_EFFORTS = {
  off: 'none',
  low: 'low',
  high: 'high',
  xhigh: 'xhigh',
};

/**
 * Подтверждает маршрут, для которого известны возможности qwen4-max.
 * Рабочая область Model Studio должна использовать официальный региональный API.
 */
export function isQwen4MaxRoute(model: unknown, protocol: string, baseUrl: string): boolean {
  if (model !== 'qwen4-max' || protocol !== 'openai') {
    return false;
  }

  const url = URL.parse(baseUrl);

  if (!url || url.protocol !== 'https:' || url.username || url.password
    || url.port || url.search || url.hash) {
    return false;
  }

  const pathname = url.pathname.replace(/\/$/u, '');

  if (QWEN4_MAX_URLS.has(`${url.origin}${pathname}`)) {
    return true;
  }

  const region = MODEL_STUDIO_WORKSPACE_HOST.exec(url.hostname)?.[1];

  return pathname === '/compatible-mode/v1' && region !== undefined
    && MODEL_STUDIO_WORKSPACE_REGIONS.has(region);
}

/**
 * Сохранённые id продолжают адресовать точные маршруты. Публичный каталог
 * дополняет метаданные маршрута паспортным окном и уровнями qwen4-max.
 */
export function projectQwenModels(snapshot: QwenSnapshot) {
  return snapshot.models.flatMap((model) => {
    const provider = qwenModelProvider(model);

    if (!provider) {
      return [];
    }

    const generation = recordOrEmpty(model.entry.generationConfig);
    const declaredContext = Number(generation.contextWindowSize);
    const classification = classifyQwenModel(model.entry.id);
    const nonChat = model.nonChat === true || classification !== null;
    const qwen4Max = !nonChat && isQwen4MaxRoute(model.entry.id, provider.protocol, provider.baseUrl);
    const context = Number.isSafeInteger(declaredContext) && declaredContext > 0
      ? declaredContext : qwen4Max ? QWEN4_MAX_CONTEXT_WINDOW : 0;

    return [{
      id: model.id,
      name: String(model.entry.name || model.entry.id),
      ...(context > 0 ? { context } : { contextUnverified: true }),
      efforts: qwen4Max ? Object.values(QWEN4_MAX_REASONING_EFFORTS) : [],
      ...(recordOrEmpty(generation.modalities).image === true ? { imageInput: true } : {}),
      ...(model.createdAt ? { createdAt: model.createdAt } : {}),
      ...(nonChat ? {
        nonChat: true,
        nonChatReason: model.nonChatReason || classification || '',
      } : {}),
    }];
  });
}

/**
 * Модели читаются из API или сохранённой конфигурации. Для каталога
 * не требуется запуск процесса Harness с правами агента.
 */
export async function qwenCatalog(
  config: unknown,
  discovery: Parameters<typeof resolveQwenSnapshot>[1] = {},
) {
  return projectQwenModels(await resolveQwenSnapshot(config, { ...discovery, refresh: true }));
}
