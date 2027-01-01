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
  const results: Result[] = [];
  const length = Math.min(3, values.length);
  const workers = await Promise.allSettled(Array.from({ length }, async () => {
    // Нажатие «Новый чат» часто приходит уже после начала загрузки. Уточняем
    // приоритет при освобождении каждого места, не вытесняя текущие проверки.
    while (queue.length) {
      const priority = first ? queue.findIndex(([, item]) => first(item)) : -1;
      const [index, item] = queue.splice(Math.max(0, priority), 1)[0]!;

      results[index] = await check(item);
    }
  }));

  const failure = workers.find((worker) => worker.status === 'rejected');

  if (failure) {
    throw failure.reason;
  }

  return results;
}
