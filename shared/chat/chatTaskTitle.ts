/**
 * Ранние клиенты сохраняли номер вместо отсутствующего названия задачи.
 * Сравниваем только с номером привязанной задачи, чтобы сохранять имена остальных чатов.
 */
export function isChatTaskTitlePlaceholder(title: unknown, taskId: unknown): boolean {
  return !!taskId && typeof title === 'string' && title.trim() === `#${taskId}`;
}

/**
 * Тема первого сообщения остаётся под именем задачи и ручной подписью.
 * Привязка или её снятие меняет только автоматически выбранную подпись.
 */
export function taskTitleChange(
  chat: {
    title?: string;
    autoTitle?: string;
    taskId?: unknown;
    manualTitle?: unknown;
  },
  taskId: unknown,
): { title?: string } {
  if (String(chat.taskId || '') === String(taskId || '') || chat.manualTitle) {
    return {};
  }

  if (chat.title && chat.title !== chat.autoTitle && !isChatTaskTitlePlaceholder(chat.title, chat.taskId)) {
    return {};
  }

  const title = taskId ? '' : chat.autoTitle || '';

  return title === (chat.title || '') ? {} : { title };
}
