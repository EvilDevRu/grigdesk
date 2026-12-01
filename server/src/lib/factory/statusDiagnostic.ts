const messages = {
  status_arguments: 'core.factoryStatusArguments',
  status_context: 'core.factoryStatusContext',
  status_progress_own_stage: 'core.factoryStatusProgressOwnStage',
  status_progress_key: 'core.factoryStatusProgressKey',
  status_progress_value: 'core.factoryStatusProgressValue',
  status_verdict: 'core.factoryStatusVerdict',
  status_boundary: 'core.factoryStatusBoundary',
  status_rejected: 'core.factoryStatusRejected',
} as const;

type StatusFailureCode = keyof typeof messages;

/**
 * Преобразует штатные ответы status MCP в закрытый набор причин.
 * Произвольный вывод, пути и поля вердикта остаются в исходном ответе инструмента.
 */
export function factoryStatusFailureCode(value: unknown): StatusFailureCode {
  const message = typeof value === 'string'
    ? value.trim().replace(/^(?:stage-(?:progress|result): )+/u, '')
    : '';

  if (message.startsWith('Граница этапа ') || message.startsWith('Граница следующей стадии ')) {
    return 'status_boundary';
  }

  switch (message) {
    case 'статус текущего узла требует stage-result':
      return 'status_progress_own_stage';
    case 'ключ не поддерживается':
      return 'status_progress_key';
    case 'SIZE принимает S, M или L':
    case 'недопустимый статус прогресса':
      return 'status_progress_value';
    case 'factory status context invalid':
    case 'factory status request directory mismatch':
    case 'factory status engine descriptor invalid':
    case 'контекст активного запуска не совпадает':
    case 'каталог или identity статусного запроса не совпадают':
    case 'запуск уже завершён':
      return 'status_context';
    case 'замечание требует id=краткое замечание':
    case 'stage: неверный typed verdict':
    case 'stage: неверное число findings':
    case 'stage: неверная или повторная находка':
    case 'результат failed требует блокирующие находки':
      return 'status_verdict';
    case 'Граница стадии повреждена':
    case 'stage: неверный вердикт о границе этапа':
      return 'status_boundary';
    default:
      return /^(?:[\w.[\]]+|stage_(?:progress|result) arguments) invalid$/u.test(message)
        || message === 'нужно от 1 до 64 пар'
        ? 'status_arguments'
        : 'status_rejected';
  }
}

/**
 * Проверяет код журнала перед показом в ленте.
 * Неподдерживаемое значение и произвольный текст отбрасываются.
 */
export function factoryStatusFailureMessageKey(code: unknown): string | undefined {
  return typeof code === 'string' && Object.hasOwn(messages, code)
    ? messages[code as StatusFailureCode]
    : undefined;
}
