import { getModelsRegistry } from '../modelsRegistry.ts';
import type { CatalogModel, ModelsRegistry } from '../modelsRegistry.ts';
import type { VisionModelChoice } from '../executors/work-tools/vision.ts';

interface VisionModelConfig {
  modelsPath?: unknown;
}

type RegistryLoader = (config: { modelsPath: string }) => Promise<ModelsRegistry>;

interface ResolveVisionModelOptions {
  registryLoader?: RegistryLoader;
}

/**
 * Vision-модель выбирается из живого каталога того же провайдера, что у чата.
 * Первая чат-пригодная запись с image во входах становится моделью разбора;
 * настройки в интерфейсе пока нет, поэтому порт остаётся точкой будущего выбора.
 */
export async function resolveCatalogVisionModel(
  provider: string,
  config: VisionModelConfig,
  { registryLoader = getModelsRegistry }: ResolveVisionModelOptions = {},
): Promise<VisionModelChoice | null> {
  if (!provider || typeof config?.modelsPath !== 'string' || !config.modelsPath) {
    return null;
  }

  const registry = await registryLoader({ modelsPath: config.modelsPath });
  const rows = registry?.[provider];

  if (!Array.isArray(rows)) {
    return null;
  }

  const model: CatalogModel | undefined = rows.find((entry) => (
    entry.nonChat !== true
      && Array.isArray(entry.inputModalities)
      && entry.inputModalities.includes('image')
  ));

  if (!model || typeof model.id !== 'string' || !model.id) {
    return null;
  }

  const efforts = Array.isArray(model.efforts)
    ? model.efforts.filter((effort): effort is string => typeof effort === 'string' && Boolean(effort))
    : undefined;

  return {
    provider,
    model: model.id,
    ...(efforts?.length ? { efforts } : {}),
  };
}
