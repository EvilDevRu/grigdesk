// Выключение рассуждения — отдельная возможность модели, а не ещё одна ступень
// глубины. Ядро и Vue читают один контракт: каталог называет уровень выключения,
// шапка показывает тумблер, а слой запуска получает ровно этот уровень.

const OFF_EFFORT_NAMES = new Set(['off', 'none']);

export interface ReasoningEffortModel {
  efforts?: readonly string[] | null;
  reasoningOff?: string | null;
  reasoningAlways?: boolean;
  defaultEffort?: string | null;
}

/**
 * Уровень, которым конкретная модель выключает рассуждение, или undefined.
 * Явное поле каталога сильнее соглашения об именах: GLM и Kimi объявляют
 * глубину без выключения, даже если живой список однажды принесёт none.
 */
export function reasoningOffEffort(model: ReasoningEffortModel | null | undefined): string | undefined {
  if (!model || model.reasoningAlways === true) {
    return undefined;
  }

  const levels = Array.isArray(model.efforts) ? model.efforts : [];
  const declared = typeof model.reasoningOff === 'string' ? model.reasoningOff.trim() : '';

  if (declared) {
    return levels.includes(declared) ? declared : undefined;
  }

  return levels.find((level) => OFF_EFFORT_NAMES.has(String(level).toLowerCase()));
}

/**
 * Только ступени глубины: выключение живёт в тумблере и в слайдер не попадает.
 * Порядок каталога сохраняется, поэтому новая ступень вендора появится сама.
 */
export function reasoningDepthEfforts(model: ReasoningEffortModel | null | undefined): string[] {
  const off = reasoningOffEffort(model);

  return (Array.isArray(model?.efforts) ? model.efforts : []).filter((level) => level !== off);
}

/**
 * Текущий выбор означает выключенное рассуждение: пустой effort — это ещё
 * «по умолчанию», а не off, поэтому сравнивать с первой ступенью нельзя.
 */
export function isReasoningOff(
  effort: string | null | undefined, model: ReasoningEffortModel | null | undefined,
): boolean {
  const off = reasoningOffEffort(model);

  return Boolean(off) && effort === off;
}

/**
 * Что отправить при включении рассуждения: последнее допустимое усилие, затем
 * сервисное умолчание, затем пустая строка — «по умолчанию исполнителя».
 */
export function reasoningResumeEffort(
  model: ReasoningEffortModel | null | undefined, lastEffort?: string | null,
): string {
  const levels = reasoningDepthEfforts(model);
  const remembered = typeof lastEffort === 'string' ? lastEffort : '';

  if (remembered && levels.includes(remembered)) {
    return remembered;
  }

  const preset = typeof model?.defaultEffort === 'string' ? model.defaultEffort : '';

  return preset && levels.includes(preset) ? preset : '';
}
