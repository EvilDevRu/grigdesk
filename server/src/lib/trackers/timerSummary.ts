import { isRecord } from '../../../../shared/lib/objects.ts';
import { isTaskSourceId, parseTaskReference } from '../../../../shared/tasks/taskReference.ts';
import type { TrackerDescriptor } from '../../../../shared/trackers/contracts.ts';
import { DASHBOARD_ROLES, type TrackerReadOptions } from './contract.ts';
import type { TrackerRuntime } from './runtime.ts';

interface Timer {
  driver: string;
  name: string;
  source: string;
  generation: number;
  id: string;
  key: string;
  title: string;
  started: number;
  elapsed: number;
}

interface Branch {
  timers: Timer[];
  incomplete: boolean;
}

/**
 * Внешний пакет может передавать Unix-время строкой или числом.
 * Нулевое значение означает, что точная отметка начала неизвестна.
 */
function seconds(value: unknown): number {
  const number = typeof value === 'string' || typeof value === 'number' ? Number(value) : 0;

  return number > 0 && number <= Number.MAX_SAFE_INTEGER ? Math.floor(number) : 0;
}

/**
 * Внутри одного подтверждённого источника побеждает первая роль задачи.
 * Отсутствие сведений об учёте нельзя выдать за подтверждённую остановку.
 */
function project(driver: TrackerDescriptor, data: Record<string, unknown>): Branch {
  const { id, generation, name } = driver;
  const { source } = data;

  if (generation == null || data.generation !== generation || data.trackerId !== id
    || !isTaskSourceId(source) || !source.startsWith(id + '@') || !Array.isArray(data.tasks)) {
    return { timers: [], incomplete: true };
  }

  const seen = new Set<string>();
  const timers: Timer[] = [];
  let incomplete = false;

  for (const role of DASHBOARD_ROLES) {
    const rows = data[role];

    if (!Array.isArray(rows)) {
      if (rows != null) {
        incomplete = true;
      }

      continue;
    }

    for (const row of rows) {
      const ref = isRecord(row) && parseTaskReference(row.id);

      if (!ref || ref.source || ref.unavailable || row.source !== source) {
        incomplete = true;
        continue;
      }

      if (seen.has(ref.id)) {
        continue;
      }

      seen.add(ref.id);

      if ((row.timerKnown != null && row.timerKnown !== true)
        || (row.timerRunning != null && typeof row.timerRunning !== 'boolean')) {
        incomplete = true;
        continue;
      }

      if (row.timerRunning !== true) {
        continue;
      }

      if (typeof row.title !== 'string' || !row.title.trim()) {
        incomplete = true;
        continue;
      }

      timers.push({
        driver: id,
        name,
        source,
        generation,
        id: ref.id,
        key: typeof row.key === 'string' ? row.key.trim() : '',
        title: row.title.trim(),
        started: seconds(row.timerStartedAt),
        elapsed: seconds(row.timerElapsed),
      });
    }
  }

  return { timers, incomplete };
}

/**
 * Две ветки одновременно, как при загрузке доски. Для обычного опроса фасад
 * делит уже идущее фоновое чтение с другими окнами, после записи читаем заново.
 * За время ожидания соседа исходный драйвер мог сменить учётную запись.
 */
export async function readTimerSummary(
  runtime: TrackerRuntime,
  options: TrackerReadOptions & { background: boolean },
) {
  const initial = runtime.catalog();
  const drivers = initial.enabledIds
    .map((id) => initial.drivers.find((entry) => entry.id === id))
    .filter((entry) => entry?.capabilities.timer === true);
  const results = new Map<string, Branch>();
  const queue = [...drivers];

  /**
   * Первый свободный обработчик забирает следующий источник. Ошибка одной
   * ветки не отменяет другие, отключение HTTP-клиента прекращает всю очередь.
   */
  const worker = async () => {
    while (queue.length) {
      const driver = queue.shift();

      options.signal?.throwIfAborted();

      if (!driver || !initial.activeIds.includes(driver.id)) {
        continue;
      }

      try {
        const data = await runtime.tracker.forDriver(driver.id).getDashboard(options);

        results.set(driver.id, project(driver, data));
      } catch {
        options.signal?.throwIfAborted();
      }
    }
  };

  await Promise.all([worker(), worker()]);
  options.signal?.throwIfAborted();

  const current = runtime.catalog();
  const timers: Timer[] = [];
  const unavailable: string[] = [];

  for (const id of current.enabledIds) {
    const driver = current.drivers.find((entry) => entry.id === id);

    if (!driver?.capabilities.timer) {
      continue;
    }

    const previous = drivers.find((entry) => entry?.id === id);
    const branch = results.get(id);

    if (!branch || !current.activeIds.includes(id) || previous?.generation !== driver.generation) {
      unavailable.push(id);
      continue;
    }

    timers.push(...branch.timers);

    if (branch.incomplete) {
      unavailable.push(id);
    }
  }

  return { timers, unavailable };
}
