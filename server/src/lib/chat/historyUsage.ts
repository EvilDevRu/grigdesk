import { randomUUID } from 'node:crypto';

import { MemoryBuffer } from '../memoryBuffer.ts';
import type { ChatHistoryStore } from './historyStore.ts';
import type { UsagePacket } from './storage/contract.ts';
import type { UsageSnapshot } from './historyWriter.ts';

/**
 * Сумма числовых полей usage: аддитивный merge тиков и барьерных снимков.
 * Поля контекста не суммируются, а замещаются свежим замером, если он есть.
 */
export function addUsage(prev: UsageSnapshot | null | undefined, delta: UsageSnapshot): UsageSnapshot {
  const sum = (first: unknown, second: unknown) => Number(first || 0) + Number(second || 0);

  const merged: UsageSnapshot = {
    inputTokens: sum(prev?.inputTokens, delta.inputTokens),
    outputTokens: sum(prev?.outputTokens, delta.outputTokens),
    cacheReadTokens: sum(prev?.cacheReadTokens, delta.cacheReadTokens),
    cost: sum(prev?.cost, delta.cost),
    lastAt: Number(delta.lastAt || delta.at || 0),
  };

  if (delta.contextTokens !== undefined) {
    merged.contextTokens = Number(delta.contextTokens);
  }
  if (delta.contextWindow !== undefined) {
    merged.contextWindow = Number(delta.contextWindow);
  }

  return merged;
}

interface UsageState {
  pending?: { generation: Promise<number>; value: UsageSnapshot };
  retry?: UsagePacket;
}

interface Options {
  store: ChatHistoryStore;
  now: () => number;
  intervalMs: number;
  onLoss: (ids: string[]) => void;
  save: (id: string, packet: UsagePacket) => Promise<unknown>;
}

const MAX_CHATS = 4096;

/**
 * Общий MemoryBuffer отвечает за таймер, порядок и повтор сигнала о сбросе.
 * Неподтверждённая сумма хранится отдельно от новых тиков того же чата.
 */
export class ChatUsage {
  private readonly writer = randomUUID();
  private sequence = 0;
  private readonly states = new Map<string, UsageState>();
  private readonly queue: MemoryBuffer<string, boolean>;
  private readonly options: Options;
  private disposed = false;

  constructor(options: Options) {
    this.options = options;
    this.queue = new MemoryBuffer({
      merge: () => true,
      persist: (id) => this.persist(id),
      intervalMs: options.intervalMs,
      maxKeys: MAX_CHATS,
      onCrashLoss: options.onLoss,
    });
  }

  /**
   * Только первый тик порции запрашивает поколение. Фиксируем очередь
   * чтения немедленно, чтобы последующий clear не присвоил старые тики.
   */
  add(id: string, tick: UsageSnapshot) {
    if (this.disposed || (this.states.size >= MAX_CHATS && !this.states.has(id))) {
      this.options.onLoss([id]);

      return;
    }

    const state = this.states.get(id) ?? {};
    const delta = { ...tick, lastAt: Number(tick.at || this.options.now()) };

    if (state.pending) {
      state.pending.value = addUsage(state.pending.value, delta);
    } else {
      const generation = this.options.store.withChatLock(id, async () => {
        return (await this.options.store.readEntry(id))?.tape ?? 0;
      }).catch(() => 0);

      state.pending = { generation, value: addUsage(null, delta) };
    }

    this.states.set(id, state);
    this.queue.add(id, true);
  }

  /**
   * За одним автором и чатом не больше одной неизвестной записи.
   * Команда нового сброса не обгоняет потерянное подтверждение.
   */
  private async persist(id: string) {
    const state = this.states.get(id);

    if (!state) {
      return;
    }
    if (state.retry) {
      await this.options.save(id, state.retry);
      state.retry = undefined;
    }
    if (state.pending) {
      const { generation, value } = state.pending;
      const token = String(++this.sequence);

      state.pending = undefined;

      const tape = await generation;

      if (tape) {
        state.retry = {
          token,
          writer: this.writer,
          tape,
          delta: value,
        };
        await this.options.save(id, state.retry);
        state.retry = undefined;
      } else {
        this.options.onLoss([id]);
      }
    }
    if (!state.pending && this.states.get(id) === state) {
      this.states.delete(id);
    }
  }

  forget(id: string) {
    this.states.delete(id);
  }

  flush(id: string) {
    return this.queue.flush(id);
  }

  async drain() {
    await this.queue.drain();

    if (this.states.size) {
      await this.queue.drain();
    }
  }

  dispose() {
    this.disposed = true;
    this.queue.dispose();
  }
}
