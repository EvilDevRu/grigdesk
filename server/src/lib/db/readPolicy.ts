type Analysis = Record<string, unknown>;

/**
 * Оценку плана нельзя запускать для конструкций, которые сами обращаются
 * к внешним источникам или имеют побочные эффекты при разборе.
 */
export function hasUnsafeConstructs(analysis: Analysis) {
  return Boolean((analysis.tableFunctions as unknown[] | undefined)?.length
    || (analysis.forbidden as unknown[] | undefined)?.length);
}

/**
 * В профиле чтения учитываем классификацию именно открытого движка.
 * Для Redis обязательный флаг readonly дополнительно проверяет сам драйвер.
 */
export function isSingleRead(analysis: Analysis | null) {
  return analysis?.single === true && analysis.queryClass === 'read'
    && !hasUnsafeConstructs(analysis) && analysis.unsafeRead !== true;
}
