/**
 * Пишет одну служебную запись в штатный журнал процесса независимо от уровня диагностики.
 * Вызывающий передаёт технические поля из своего контракта, без пользовательских данных.
 */
export function writeOperationalEvent(
  event: string,
  level: 30 | 40 | 50,
  fields: Record<string, string | number | boolean>,
): void {
  const line = JSON.stringify({
    level,
    time: Date.now(),
    event,
    ...fields,
  });

  process.stderr.write(`${line}\n`);
}
