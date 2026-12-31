/**
 * Независимые проверки карточек и моделей запускают внешние программы. Ограничиваем
 * число одновременных проверок, возвращаем результаты в порядке регистрации и даже
 * при отказе ждём остальных, чтобы следующая сборка не пересеклась с предыдущей.
 */
export async function catalogChecks<Input, Result>(
  inputs: Iterable<Input>,
  check: (item: Input) => Promise<Result>,
  first?: (item: Input) => boolean,
): Promise<Result[]> {
  const values = [...inputs];
  const queue = [...values.entries()];
  const priority = first ? values.findIndex(first) : -1;

  // Переставляем только задания. Индексы готовых карточек остаются исходными.
  if (priority > 0) {
    queue.unshift(...queue.splice(priority, 1));
  }

  const pending = queue.values();
  const results: Result[] = [];
  const length = Math.min(3, values.length);
  const workers = await Promise.allSettled(Array.from({ length }, async () => {
    for (const [index, item] of pending) {
      results[index] = await check(item);
    }
  }));

  const failure = workers.find((worker) => worker.status === 'rejected');

  if (failure) {
    throw failure.reason;
  }

  return results;
}
