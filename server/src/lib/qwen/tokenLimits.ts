import { recordOrEmpty } from '../../../../shared/lib/objects.ts';

import { resolveModelTokenLimits, type ModelTokenLimits } from '../modelTokenLimits.ts';
import type { CatalogModel } from '../modelsRegistry.ts';

const DEFAULT_CONTEXT = 32_768;
const DEFAULT_MAX_OUTPUT = 8_192;
const FACTORY_MAX_OUTPUT = 8_192;

interface QwenTokenLimits extends ModelTokenLimits {
  withoutThinking?: number;
}

// Совместимость с прежними маршрутами без метаданных, включая ручные рабочие
// области Model Studio. Данные API или справочника всегда имеют приоритет.
const OFFLINE_LIMITS = new Map<string, QwenTokenLimits>([
  ...['qwen4-max', 'qwen4-35b-a3b'].map((id) => [id, {
    context: 1_000_000,
    maxOutput: 262_144,
    withoutThinking: 131_072,
  }] as const),
  ['qwen3.8-flash', {
    context: 1_000_000,
    maxOutput: 131_072,
  }],
]);

/**
 * Старые settings.json допускали десятичную строку для размера окна.
 * Приведение ограничено ручными настройками и не затрагивает ответы API.
 */
function setting(value: unknown): unknown {
  return typeof value === 'string' && /^\d+$/u.test(value.trim()) ? Number(value) : value;
}

/**
 * Доверенный маршрут даёт запасные значения только для прежних моделей.
 * Автоматическая запись хранит очищенные поля сервиса, ручная — параметры
 * Qwen Code. Лимиты не зависят от наличия настроек зрения или рассуждений.
 */
export function resolveQwenTokenLimits(entry: Record<string, unknown>, options: {
  automatic: boolean;
  official: boolean;
  published?: ModelTokenLimits;
}): QwenTokenLimits {
  const generation = recordOrEmpty(entry.generationConfig);
  const sampling = recordOrEmpty(generation.samplingParams);
  const manual = options.automatic ? undefined : resolveModelTokenLimits({
    context: setting(generation.contextWindowSize),
    maxOutput: setting(sampling.max_tokens),
  });
  const service = options.automatic ? recordOrEmpty(entry.tokenLimits) : undefined;
  const offline = options.official ? OFFLINE_LIMITS.get(String(entry.id)) : undefined;
  // Паспортный бюджет полного окна не действует при ручном уменьшении окна.
  const reduced = manual?.context && offline?.context && manual.context < offline.context;
  const limits = resolveModelTokenLimits(manual, service, options.published, reduced ? undefined : offline);

  return offline?.withoutThinking ? { ...limits, withoutThinking: offline.withoutThinking } : limits;
}

/**
 * Harness заранее резервирует ответ целиком. Даже если сервис позволяет потратить
 * на ответ всё окно, оставляем не менее половины под вход, историю и инструменты.
 * Потолки режима и конвейера могут только уменьшать доступный бюджет.
 */
export function qwenRequestBudget(limits: QwenTokenLimits, options: {
  factory?: boolean;
  effort?: string;
} = {}) {
  const context = limits.context ?? DEFAULT_CONTEXT;
  const ceiling = limits.context ? Math.floor(context / 2) : DEFAULT_MAX_OUTPUT;
  let maxTokens = Math.min(limits.maxOutput ?? DEFAULT_MAX_OUTPUT, ceiling);

  if (options.factory) {
    maxTokens = Math.min(maxTokens, FACTORY_MAX_OUTPUT);
  }
  if (options.effort === 'none' && limits.withoutThinking) {
    maxTokens = Math.min(maxTokens, limits.withoutThinking);
  }

  return { context, maxTokens };
}

/**
 * В карточку попадают только известные паспортные лимиты модели.
 * При неизвестном окне ждём замера Harness, чтобы реестр не перенёс в карточку
 * окно одноимённой модели предыдущего подключения.
 */
export function qwenCatalogLimits(limits: QwenTokenLimits): Pick<CatalogModel,
  'context' | 'contextUnverified' | 'contextRuntimeOnly' | 'maxOutput'> {
  const { context, maxOutput } = limits;

  return {
    ...(context ? { context } : { contextUnverified: true, contextRuntimeOnly: true }),
    ...(maxOutput ? { maxOutput } : {}),
  };
}
