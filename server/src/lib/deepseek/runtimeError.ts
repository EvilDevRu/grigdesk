/**
 * Ошибки DeepSeek несут стабильный код для карточки и маршрута запуска.
 * Сообщение описывает причину в терминах выбранной поставки.
 */
export function deepSeekRuntimeError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}
