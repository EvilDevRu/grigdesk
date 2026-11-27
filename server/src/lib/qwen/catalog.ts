import { recordOrEmpty } from '../../../../shared/lib/objects.ts';

import { resolveQwenSnapshot } from './discovery.ts';
import { classifyQwenModel } from './modelClassification.ts';
import { qwenModelProvider } from './modelProvider.ts';
import type { QwenSnapshot } from './settings.ts';

/**
 * Сохранённые id продолжают адресовать точные маршруты. Публичный каталог
 * содержит только метаданные, которые объявил сервис или источник настроек.
 */
export function projectQwenModels(snapshot: QwenSnapshot) {
  return snapshot.models.filter(qwenModelProvider).map((model) => {
    const generation = recordOrEmpty(model.entry.generationConfig);
    const context = Number(generation.contextWindowSize);
    const classification = classifyQwenModel(model.entry.id);
    const nonChat = model.nonChat === true || classification !== null;

    return {
      id: model.id,
      name: String(model.entry.name || model.entry.id),
      ...(Number.isSafeInteger(context) && context > 0 ? { context } : { contextUnverified: true }),
      efforts: [],
      ...(recordOrEmpty(generation.modalities).image === true ? { imageInput: true } : {}),
      ...(model.createdAt ? { createdAt: model.createdAt } : {}),
      ...(nonChat ? {
        nonChat: true,
        nonChatReason: model.nonChatReason || classification || '',
      } : {}),
    };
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
