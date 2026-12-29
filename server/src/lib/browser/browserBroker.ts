import type { BrowserAction } from '../../../../shared/browser/browserActions.ts';
import { browserErrorCode } from './browserResult.ts';

const TIMEOUT_MS = 15_000;
const LIMIT = 32;

export type BrowserHandler = (
  owner: string,
  input: BrowserAction,
  grantEpoch: number,
  check: () => Promise<void>,
) => Promise<unknown>;

export interface BrowserPermit {
  grantEpoch: number;
  authorize(): Promise<boolean>;
  signal?: AbortSignal;
}

interface Pending {
  owner: string;
  input: BrowserAction;
  grantEpoch: number;
  deadline: number;
  dispatched: boolean;
  cleanup(): void;
  authorize(): Promise<boolean>;
  resolve(value: unknown): void;
  reject(error: Error): void;
}

/**
 * Вкладка принимает одну команду за раз. Независимые вкладки работают параллельно.
 * Отмена ожидания не повторяет уже переданный ввод и не снимает блокировку до его завершения.
 */
export function createBrowserBroker(run: BrowserHandler) {
  const requests = new Set<Pending>();
  const running = new Set<string>();
  let closed = false;

  /**
   * Только первый результат, отмена или таймер завершают ожидание агента.
   * Остальные исходы той же команды не меняют очередь.
   */
  function finish(request: Pending, value: unknown, error?: string) {
    if (!requests.delete(request)) {
      return;
    }

    request.cleanup();

    if (error) {
      request.reject(new Error(error));
    } else {
      request.resolve(value);
    }
  }

  /**
   * Перед каждым действием и перед выдачей ответа повторяем проверку владельца.
   * Команда, отменённая во время ожидания, теряет доступ к вкладке.
   */
  async function execute(request: Pending) {
    const { owner, input, grantEpoch } = request;
    const check = async () => {
      if (!await request.authorize() || !requests.has(request) || Date.now() >= request.deadline) {
        throw new Error('browser_access_denied');
      }
    };

    try {
      await check();

      const value = await run(owner, input, grantEpoch, check);

      await check();
      finish(request, value);
    } catch (error) {
      finish(request, null, browserErrorCode(error, 'browser_execution_failed'));
    } finally {
      if (input.tabId) {
        running.delete(input.tabId);
      }

      dispatch();
    }
  }

  /**
   * Необходимость сериализации определяется вкладкой, включая команды разных агентов.
   * У list и open ещё нет вкладки, поэтому они могут начаться сразу.
   */
  function dispatch() {
    for (const request of requests) {
      const { tabId } = request.input;

      if (request.dispatched || tabId && running.has(tabId)) {
        continue;
      }

      if (tabId) {
        running.add(tabId);
      }

      request.dispatched = true;
      void execute(request);
    }
  }

  return {
    /**
     * Слой доступа уже разобрал команду и проверил владельца перед постановкой.
     * Перед исполнением проверяем то же разрешение заново, даже после ожидания в очереди.
     */
    async invoke(owner: string, input: BrowserAction, permit: BrowserPermit) {
      const { authorize, grantEpoch, signal } = permit;

      if (closed || signal?.aborted) {
        throw new Error('browser_unavailable');
      }

      if (requests.size >= LIMIT) {
        throw new Error('browser_queue_full');
      }

      return new Promise<unknown>((resolve, reject) => {
        const cancel = (reason: string) =>
          finish(request, null, request.dispatched ? 'outcome_unknown' : reason);
        const onAbort = () => cancel('browser_cancelled');
        const timer = setTimeout(() => cancel('browser_timeout'), TIMEOUT_MS);
        const request: Pending = {
          owner,
          input,
          grantEpoch,
          deadline: Date.now() + TIMEOUT_MS,
          resolve,
          reject,
          dispatched: false,
          authorize,
          cleanup() {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
          },
        };

        timer.unref?.();
        requests.add(request);
        signal?.addEventListener('abort', onAbort, { once: true });
        dispatch();
      });
    },
    /**
     * Остановка завершает ожидание всей очереди. Переданный движку
     * ввод мог выполниться, поэтому его нельзя автоматически повторять.
     */
    close() {
      closed = true;

      for (const request of requests) {
        finish(request, null, request.dispatched ? 'outcome_unknown' : 'browser_unavailable');
      }
    },
  };
}
