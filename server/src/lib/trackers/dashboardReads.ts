type Dashboard = Record<string, unknown>;

interface DashboardJob {
  controller: AbortController;
  work: Promise<Dashboard>;
  readers: number;
}

/**
 * Совмещает только одновременно идущие фоновые чтения одного поколения.
 * Отдельное отключение клиента снимает его ожидание, последнее отменяет транспорт.
 */
export class TrackerDashboardReads {
  private readonly jobs = new Map<string, DashboardJob>();

  /**
   * Работа удерживается реестром драйвера через start. После последней отмены новое
   * чтение получает свою работу, пока предыдущий транспорт завершает обработку abort.
   */
  async read(
    key: string,
    signal: AbortSignal | undefined,
    start: (signal: AbortSignal) => Promise<Dashboard>,
  ): Promise<Dashboard> {
    signal?.throwIfAborted();

    let job = this.jobs.get(key);

    if (!job) {
      const controller = new AbortController();
      const work = Promise.resolve().then(() => start(controller.signal)).finally(() => {
        if (this.jobs.get(key)?.work === work) {
          this.jobs.delete(key);
        }
      });

      job = {
        controller,
        work,
        readers: 0,
      };
      this.jobs.set(key, job);
    }

    job.readers += 1;

    try {
      return await this.wait(job.work, signal);
    } finally {
      job.readers -= 1;

      if (!job.readers && this.jobs.get(key) === job) {
        this.jobs.delete(key);
        job.controller.abort(signal?.reason);
      }
    }
  }

  /**
   * Отмена принадлежит одному ответу HTTP. Слушатель освобождается при любом
   * исходе, а общий promise остаётся доступен другим читателям.
   */
  private async wait(work: Promise<Dashboard>, signal?: AbortSignal): Promise<Dashboard> {
    if (!signal) {
      return work;
    }

    let abort: (() => void) | undefined;
    const stop = new Promise<never>((_resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    });

    try {
      return await Promise.race([work, stop]);
    } finally {
      if (abort) {
        signal.removeEventListener('abort', abort);
      }
    }
  }
}
