// Общие для сервера и окна обозначения в ленте хода агента.
// Байты картинки из результата инструмента в ленту не попадают: итог несёт только эту
// строку, а окно по ней узнаёт заглушку и прячет её рядом с самой миниатюрой.
export const STEP_IMAGE_TEXT = '[изображение]';

/**
 * Harness сообщает о передаче Bash в фон отдельной строкой с идентификатором задания.
 * Вызывающий сверяет этот идентификатор с записью реестра того же вызова.
 */
export function bashBackgroundJobId(text: string): string | undefined {
  return /^started background job (bash-[a-f0-9]{16})$/u.exec(text)?.[1]
    ?? /(?:^|\n)\[still running after \d+ms; moved to background job (bash-[a-f0-9]{16})\]$/u.exec(text)?.[1];
}
