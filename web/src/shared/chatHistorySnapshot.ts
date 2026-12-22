export interface ChatHistorySnapshot {
  id?: string;
  revision?: number;
  messages?: Record<string, unknown>[];
  [field: string]: unknown;
}

/**
 * Копируются JSON-метаданные, включая вложенные proxy receipt и attachments.
 * Тяжёлые steps исключает вызывающий код; здесь нет сериализации всей истории.
 */
function copyMetadata(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(copyMetadata);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyMetadata(item)]));
  }

  return value;
}

/**
 * Новая завершённая лента получает собственные массивы и элементы ровно на границе истории.
 * Поздние живые SSE и fallback незавершённого PUT не могут изменить её прежнее тело.
 */
export function ownHistorySteps(value: unknown): unknown[] {
  return Array.isArray(value) ? value.map(copyMetadata) : [];
}
