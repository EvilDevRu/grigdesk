/**
 * Независимые проверки карточек и моделей запускают внешние программы. Ограничиваем
 * число одновременных проверок, возвращаем результаты в порядке регистрации и даже
 * при отказе ждём остальных, чтобы следующая сборка не пересеклась с предыдущей.
 */
export async function catalogChecks<Input, Result>(
  inputs: Iterable<Input>,
  check: (item: Input) => Promise<Result>,
): Promise<Result[]> {
  const values = [...inputs];
  const pending = values.entries();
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
