import { recordOrEmpty } from '../../../shared/lib/objects.ts';

export interface ModelTokenLimits {
  context?: number;
  maxOutput?: number;
}

interface TokenLimitSource {
  context?: unknown;
  maxOutput?: unknown;
}

function validLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/**
 * Источники идут от более точного к запасному. Окно и потолок ответа независимы,
 * поэтому отсутствие или ошибка одного поля не обесценивает второе.
 * Числа извне принимаются без приведения строк и логических значений.
 */
export function resolveModelTokenLimits(...sources: (TokenLimitSource | undefined)[]): ModelTokenLimits {
  const limits: ModelTokenLimits = {};

  for (const source of sources) {
    if (!source) {
      continue;
    }

    if (limits.context === undefined && validLimit(source.context) && source.context > 1) {
      limits.context = source.context;
    }
    if (limits.maxOutput === undefined && validLimit(source.maxOutput)) {
      limits.maxOutput = source.maxOutput;
    }
  }

  return limits;
}

/**
 * В OpenAI-совместимых списках лимиты бывают у самой модели и у выбранного
 * провайдера OpenRouter. Длина входа, бюджет рассуждений и настройки генерации
 * не задают ни размер полного окна, ни общий предел ответа.
 */
export function openAiModelTokenLimits(entry: Record<string, unknown>): ModelTokenLimits {
  const provider = recordOrEmpty(entry.top_provider);
  const limit = recordOrEmpty(entry.limit);

  return resolveModelTokenLimits(
    { context: provider.context_length, maxOutput: provider.max_completion_tokens },
    { context: entry.context_length, maxOutput: entry.max_completion_tokens },
    { context: entry.context_window, maxOutput: entry.max_output_tokens },
    { context: entry.max_model_len },
    { context: limit.context, maxOutput: limit.output },
  );
}
