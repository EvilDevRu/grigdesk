// Общий накопитель в памяти вместо внешнего хранилища (контракт серверной истории, §4).
//
// Назначение: высокочастотные мелочи (тики расхода, счётчики квот) не должны порождать
// запись на диск на каждое событие. `add` — только память, O(1); сброс делает модуль сам:
// фоновым таймером, явным `flush` по ключу или `drain` на остановке. Потеря тиков с
// последнего сброса при crash допустима и обязана логироваться через `onCrashLoss`.
//
// Инварианты:
// - сброс одного ключа сериализован: два flush не переплетаются, очередь снимается сама;
// - снимок на момент handoff неизменяем: накопление продолжается новым объектом;
// - фоновый сброс порционный: между ключами уступаем event loop (урок history-serialization);
// - память ограничена: сверх `maxKeys` старейший ключ вытесняется через немедленный сброс.
//
// `persist` обязан быть идемпотентным по содержимому снимка (или аддитивным на стороне
// потребителя): при его отказе снимок возвращается в накопление и повторяется на следующем
// такте — вызывающий теряет только то, что не успел слить до аварии процесса.

export interface MemoryBufferOptions<K, V> {
  /** Куда сбрасывать накопленное; ошибка отказом снимка не отменяет повтор. */
  persist: (key: K, value: V) => Promise<void>;

  /** Как накапливать: чистая функция, обязана возвращать новый объект снимка. */
  merge: (acc: V | undefined, delta: V) => V;

  /** Интервал фонового сброса, мс; 0 — фоновый таймер не заводится. */
  intervalMs?: number;

  /** Предел одновременно накопленных ключей; при превышении старейший сливается. */
  maxKeys?: number;

  /** Лог потери: ключи, чей сброс не удался (переживут процесс только при следующем успехе). */
  onCrashLoss?: (keys: K[]) => void;
}

export class MemoryDisposedError extends Error {
  constructor() {
    super('memory_buffer_disposed');
    this.name = 'MemoryDisposedError';
  }
}

// Дефолт из контракта: сброс раз в минуту достаточно для счётчиков расхода.
const DEFAULT_INTERVAL_MS = 60_000;
const DEFAULT_MAX_KEYS = 4096;

export class MemoryBuffer<K, V> {
  private readonly persist: MemoryBufferOptions<K, V>['persist'];

  private readonly merge: MemoryBufferOptions<K, V>['merge'];

  private readonly onCrashLoss: ((keys: K[]) => void) | undefined;

  private readonly maxKeys: number;

  // Ключ → накопленный с прошлого handoff снимок; удаление при handoff даёт неизменяемость.
  private readonly pending = new Map<K, V>();

  // Ключ → хвост очереди сброса (см. chain): перенесённые снимки одного ключа не
  // переплетаются на диске, разные ключи сливаются параллельно.
  private readonly chains = new Map<K, Promise<void>>();

  private timer: ReturnType<typeof setInterval> | null = null;

  private disposed = false;

  constructor({
    persist,
    merge,
    intervalMs = DEFAULT_INTERVAL_MS,
    maxKeys = DEFAULT_MAX_KEYS,
    onCrashLoss,
  }: MemoryBufferOptions<K, V>) {
    this.persist = persist;
    this.merge = merge;
    this.onCrashLoss = onCrashLoss;
    this.maxKeys = Math.max(1, Number(maxKeys) || DEFAULT_MAX_KEYS);

    if (intervalMs > 0) {
      this.timer = setInterval(() => {
        void this.tick().catch(() => {});
      }, intervalMs);
      // Таймер не удерживает процесс: тесты и остановка сервера не ждут его.
      this.timer.unref?.();
    }
  }

  /**
   * О(1) накопление в памяти без await: событие не ждёт диск и не блокирует поток.
   * Сверх лимита ключей старейшие вытесняются немедленным handoff — память растёт
   * только числом активно пишущих чатов, а не их накопленной историей.
   */
  add(key: K, delta: V): void {
    if (this.disposed) {
      this.reportLost([key]);

      return;
    }

    this.pending.set(key, this.merge(this.pending.get(key), delta));

    while (this.pending.size > this.maxKeys) {
      this.handoff(this.pending.keys().next().value as K);
    }
  }

  /** Барьер по ключу: резолвится, когда всё накопленное на момент вызова легло на диск. */
  flush(key: K): Promise<void> {
    if (this.disposed) {
      return Promise.reject(new MemoryDisposedError());
    }

    this.handoff(key);

    return (this.chains.get(key) || Promise.resolve()).catch(() => {});
  }

  /**
   * Все ключи на диск (graceful shutdown); отказ одного не мешает остальным.
   * Снимки передаются в очереди ключей до ожидания, чтобы поздние add не зависели.
   */
  async drain(): Promise<void> {
    if (this.disposed) {
      return;
    }

    for (const key of [...this.pending.keys()]) {
      this.handoff(key);
    }

    await Promise.all([...this.chains.values()].map((job) => job.catch(() => {})));
  }

  /** Остановить таймер и дальнейшее накопление; уже переданные сбросы досчитаются сами. */
  dispose(): void {
    this.disposed = true;

    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Есть ли у ключа накопленное, ещё не переданное на сброс (для диагностик и тестов). */
  hasPending(key: K): boolean {
    return this.pending.has(key);
  }

  /**
   * Фоновый такт: снимаем снимки со всех ключей и уступаем цикл между ними, чтобы
   * большая сериализация не стопорила стриминг агента.
   */
  private async tick(): Promise<void> {
    if (this.disposed) {
      return;
    }

    for (const key of [...this.pending.keys()]) {
      this.handoff(key);
      await Promise.resolve();
    }
  }

  /**
   * Передать накопленное ключа в его очередь сброса. Снимок удаляется из карты до
   * записи: поздние add собираются в следующий снимок, а не мутируют пишущийся.
   */
  private handoff(key: K): Promise<void> | null {
    const value = this.pending.get(key);

    if (value === undefined) {
      return null;
    }

    this.pending.delete(key);

    return this.chain(key, value);
  }

  /**
   * Очередь сброса одного ключа: следующий ждёт предыдущего, даже упавшего. При
   * отказе persist снимок возвращается в накопление (повторит на следующем такте) и
   * вызывается onCrashLoss — с этих пор потеря снимка при crash реальна.
   */
  private chain(key: K, value: V): Promise<void> {
    const previous = this.chains.get(key) || Promise.resolve();
    const next = previous.then(async () => {
      try {
        await this.persist(key, value);
      } catch {
        if (!this.disposed) {
          this.pending.set(key, this.merge(this.pending.get(key), value));
        }

        this.reportLost([key]);
      }
    });
    const tail = next.then(() => {}, () => {});

    this.chains.set(key, tail);
    void tail.then(() => {
      if (this.chains.get(key) === tail) {
        this.chains.delete(key);
      }
    });

    return next;
  }

  /**
   * Сообщает наблюдателю о ключах, чьи снимки не легли на диск: логер не обязан
   * жить — его исключение не должно ронять накопитель или сброс.
   */
  private reportLost(keys: K[]): void {
    try {
      this.onCrashLoss?.(keys);
    } catch {
      // Логирование потери не должно ронять накопитель.
    }
  }
}
