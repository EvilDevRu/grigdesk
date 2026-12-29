// Сериализация ходов одновременно по chatKey и provider/sessionId. Два разных чата,
// ошибочно связанных с одной provider-сессией, не могут продолжить её параллельно.

import { trimmedText } from '../../../../shared/lib/text.ts';

// Что сериализуем: чат и, если известна, provider-сессия того же хода.
export interface TurnScope {
  chatKey?: unknown;
  provider?: unknown;
  sessionId?: unknown;
}

export function turnLockKeys({ chatKey, provider, sessionId }: TurnScope = {}): string[] {
  const keys: string[] = [];
  const chat = trimmedText(chatKey);
  const prov = trimmedText(provider);
  const session = trimmedText(sessionId);
  if (chat) keys.push(`chat:${chat}`);
  if (prov && session) keys.push(`session:${prov}:${session}`);
  return [...new Set(keys)].sort();
}

export class ChatTurnLocks {
  private closed = false;
  private tails: Map<string, Promise<void>>;

  constructor() {
    this.tails = new Map();
  }

  isBusy(scope: TurnScope): boolean {
    return turnLockKeys(scope).some((key) => this.tails.has(key));
  }

  /**
   * Одно задание занимает очередь чата и его сессии до завершения.
   * Отказ предыдущего задания не должен заблокировать следующее.
   */
  async run<Value>(scope: TurnScope, job: () => Promise<Value>): Promise<Value> {
    if (this.closed) {
      throw new Error('Владелец очереди записей уже закрыт.');
    }

    const keys = turnLockKeys(scope);

    if (!keys.length) {
      return job();
    }

    const waits = keys.map((key) => this.tails.get(key) ?? Promise.resolve());
    const next = Promise.all(waits).then(job, job);
    const settled = next.then(() => {}, () => {});

    for (const key of keys) {
      this.tails.set(key, settled);
    }

    settled.then(() => {
      for (const key of keys) {
        if (this.tails.get(key) === settled) {
          this.tails.delete(key);
        }
      }
    });

    return next;
  }

  /**
   * Закрываем вход синхронно. В журналах каждый писатель использует
   * непустой ключ, поэтому завершения последних операций достаточно.
   */
  async close() {
    this.closed = true;
    await Promise.all(this.tails.values());
  }
}
