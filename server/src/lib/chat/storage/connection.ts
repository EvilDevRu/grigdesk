import { ChatHistoryError } from '../historyError.ts';
import { HistoryClient } from './client.ts';
import { historyRoot } from './ownership.ts';

interface Shared {
  client: Promise<HistoryClient>;
  locks: Map<string, Promise<void>>;
  users: number;
  service: boolean;
  closing?: Promise<void>;
}

const connections = new Map<string, Shared>();

/**
 * Блокировки общие для всех фасадов одного физического каталога.
 * Ошибка операции не отравляет очередь, удаляется только текущий хвост.
 */
function ordered<Value>(locks: Shared['locks'], key: string, operation: () => Promise<Value>) {
  const prior = locks.get(key) || Promise.resolve();
  const result = prior.then(operation, operation);
  const done = result.then(() => undefined, () => undefined);

  locks.set(key, done);
  void done.then(() => {
    if (locks.get(key) === done) {
      locks.delete(key);
    }
  });

  return result;
}

/**
 * Внутренние потребители разделяют очередь. Две регистрации модуля
 * с независимыми журналами доставки для одной папки запрещены.
 */
export async function connect(directory: string, service: boolean) {
  const root = await historyRoot(directory);
  const previous = connections.get(root);

  if (previous?.closing) {
    await previous.closing;

    return connect(root, service);
  }
  if (service && previous?.service) {
    throw new ChatHistoryError('history_busy', 'Папка истории занята другим сервером.', { statusCode: 503 });
  }

  const shared: Shared = previous ?? {
    client: HistoryClient.open(root),
    locks: new Map(),
    users: 0,
    service: false,
  };

  connections.set(root, shared);
  shared.users++;
  shared.service ||= service;

  const client = await shared.client.catch((error) => {
    if (connections.get(root) === shared) {
      connections.delete(root);
    }

    throw error;
  });
  let released = false;

  return {
    client,
    ordered: <T>(key: string, fn: () => Promise<T>) => ordered(shared.locks, key, fn),
    /**
     * Каждая аренда снимается один раз. Последний пользователь
     * освобождает папку только после завершения потока и checkpoint.
     */
    async release() {
      if (released) {
        return;
      }

      released = true;
      shared.users--;

      if (service) {
        shared.service = false;
      }
      if (shared.users === 0) {
        shared.closing = client.close().finally(() => connections.delete(root));
        await shared.closing;
      }
    },
  };
}
