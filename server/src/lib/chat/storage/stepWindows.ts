import { MAX_CHAT_STEPS } from '../streamSteps.ts';
import type { ChatStep } from '../streamSteps.ts';
import type { HistoryDatabase } from './database.ts';
import type { MessageRow } from './payload.ts';
import type { StepRange } from './steps.ts';

export interface StepWindow {
  step_from: number;
  step_end: number;
  marker: string | null;
}

/**
 * Пропуск в последовательности доказывает только штатная метка окна.
 * Чужое поле truncated не меняет номер события, оно хранится как часть шага.
 */
export function droppedSteps(marker?: ChatStep) {
  const dropped = typeof marker?.dropped === 'number' ? marker.dropped : 0;

  if (marker?.k === 'note' && marker.level === 'warn' && marker.truncated === true
    && Number.isSafeInteger(dropped) && dropped >= 2 && dropped < Number.MAX_SAFE_INTEGER - MAX_CHAT_STEPS
    && marker.text === `… ранние шаги хода скрыты: ${dropped}` && Number.isFinite(marker.at)) {
    return dropped;
  }

  return 0;
}

/**
 * Исполнитель может вернуть окна нескольких попыток вместе с отметками
 * автопродолжения. Каждая обрезка измерена от начала своей попытки.
 * На этом этапе получаем только кандидатов, их содержимое сверяет вызывающий.
 */
export function attemptWindows(steps: ChatStep[]) {
  const windows: StepWindow[] = [];
  let current: StepWindow | undefined;
  let position = 0;

  for (const [index, item] of steps.entries()) {
    const gap = droppedSteps(item);

    if (gap) {
      if (steps.length - index < MAX_CHAT_STEPS
        || (current?.marker && position - current.step_from < MAX_CHAT_STEPS - 1)) {
        return;
      }

      position += gap;
      current = {
        step_from: position,
        step_end: position,
        marker: JSON.stringify(item),
      };
      windows.push(current);

      continue;
    }

    if (!current) {
      current = {
        step_from: 0,
        step_end: 0,
        marker: null,
      };
      windows.push(current);
    }

    current.step_end = ++position;
  }

  return windows;
}

/**
 * Обычная ссылка целиком внутри сообщения. Только у составного финала
 * дочитываем последующие части в порядке событий и сверяем их количество.
 */
export function stepReference(db: HistoryDatabase, row: MessageRow): StepRange {
  const { segment, step_from, step_end, marker } = row;
  const result: StepRange = {
    segment,
    step_from,
    step_end,
    marker,
  };

  if (row.linked > 1) {
    const more = db.all<StepWindow>(`SELECT step_from,step_end,marker FROM attempt_windows
      WHERE message=? ORDER BY step_from`, row.id);

    if (row.linked !== more.length + 1 || !segment) {
      throw new Error('В истории потеряна часть составного ответа.');
    }

    result.more = more;
  }

  return result;
}

/**
 * Первая часть и ссылка на запуск уже сохраняются в строке сообщения.
 * Остальные интервалы всегда начинаются после доказанного пропуска.
 */
export function storeWindows(db: HistoryDatabase, message: number, more: StepWindow[]) {
  for (const { step_from, step_end, marker } of more) {
    db.run(`INSERT INTO attempt_windows(message,step_from,step_end,marker) VALUES(?,?,?,?)`,
      message, step_from, step_end, marker);
  }
}
