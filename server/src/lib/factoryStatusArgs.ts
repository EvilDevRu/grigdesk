const boundaryFields = ['nextStage', 'stageClosed', 'stageSummary'] as const;

/**
 * Называет присланные поля границы при отказе по роли.
 * Ведущему перечисляет только недостающие части перехода на следующую стадию.
 */
export function requireFactoryStatusBoundary(value: Record<string, unknown>, loopRole: string): boolean {
  const present = boundaryFields.filter((key) => Object.hasOwn(value, key));

  if (present.length === 0) {
    return false;
  }

  if (loopRole !== 'lead') {
    throw new TypeError(`Граница этапа недоступна: поля ${present.join(', ')} может передавать `
      + 'только роль lead. Убери их и сдай {"result":"done"} или {"result":"failed", …}.');
  }

  const required = [];

  if (value.nextStage !== true) {
    required.push('nextStage: true');
  }
  if (value.result !== 'failed') {
    required.push('result: "failed"');
  }
  if (!Array.isArray(value.stageClosed) || value.stageClosed.length === 0) {
    required.push('непустой stageClosed');
  }
  if (typeof value.stageSummary !== 'string' || value.stageSummary.length === 0) {
    required.push('непустой stageSummary');
  }

  if (required.length > 0) {
    throw new TypeError(`Граница следующей стадии требует ${required.join(', ')}.`);
  }

  return true;
}

/**
 * Дополнительные флаги границы стадии допускаются только вместе у ведущего цикла.
 * Обычные result без этих полей сохраняют прежний пустой набор аргументов.
 */
export function factoryStatusBoundaryArgs(value: Record<string, unknown>, loopRole: string): string[] {
  if (loopRole !== 'lead') {
    requireFactoryStatusBoundary(value, loopRole);
  }

  if (value.nextStage !== undefined && typeof value.nextStage !== 'boolean') {
    throw new TypeError('nextStage должен быть boolean');
  }

  const closed = value.stageClosed === undefined ? [] : value.stageClosed;
  const summary = value.stageSummary === undefined ? '' : value.stageSummary;

  if (!Array.isArray(closed) || closed.length > 128
    || closed.some((id) => typeof id !== 'string' || !/^[A-Za-z0-9_.:-]{1,200}$/u.test(id))
    || typeof summary !== 'string' || summary.length > 2000 || /[\r\n\0]/u.test(summary)) {
    throw new TypeError('Граница стадии повреждена');
  }

  const boundary = value.nextStage === true || closed.length > 0 || summary.length > 0;

  if (!boundary) {
    return [];
  }

  requireFactoryStatusBoundary(value, loopRole);

  return ['--next-stage', ...closed.flatMap((id) => ['--stage-closed', String(id)]),
    '--stage-summary', summary];
}
