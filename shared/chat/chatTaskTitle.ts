/**
 * Ранние клиенты сохраняли номер вместо отсутствующего названия задачи.
 * Сравниваем только с номером привязанной задачи, чтобы сохранять имена остальных чатов.
 */
export function isChatTaskTitlePlaceholder(title: unknown, taskId: unknown): boolean {
  return !!taskId && typeof title === 'string' && title.trim() === `#${taskId}`;
}
