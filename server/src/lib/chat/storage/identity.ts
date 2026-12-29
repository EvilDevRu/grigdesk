/**
 * Идентификатор одинаков для адресного чтения и записи истории.
 * В имя файла экспорта попадают только строки из этого набора символов.
 */
export function isChatId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}


/**
 * Старые чаты могли не иметь счётчика. Следующее увеличение должно
 * сохранять целое значение и быть различимо клиентом без округления.
 */
export function isHistoryCounter(value: unknown) {
  if (value === undefined || value === null) {
    return true;
  }
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^[0-9]+$/.test(value))) {
    return false;
  }

  const number = Number(value);

  return Number.isSafeInteger(number) && number >= 0 && number < Number.MAX_SAFE_INTEGER;
}
