import { isDeepStrictEqual } from 'node:util';

import { MAX_CHAT_STEPS, pushChatStep } from './streamSteps.ts';
import type { ChatStep } from './streamSteps.ts';
import type { BlockBoundary, StepBatch, StepBoundary } from './storage/steps.ts';

const BATCH = 64;
const FLUSH_MS = 200;
const MAX_PENDING_BYTES = 16 * 1024 * 1024;

export interface StepTicket {
  span: StepBoundary;
  ready: Promise<boolean>;
  recoverBlock: () => BlockBoundary | undefined;
}

interface Options {
  runId: string;
  save: (batch: StepBatch) => Promise<void>;
  onFailure: (error: unknown) => void;
}

/**
 * Номера видимых событий назначаются до обрезки окна. Память активного
 * запуска ограничена окном и очередью ещё не подтверждённых пакетов.
 */
export class LiveSteps {
  readonly visible: ChatStep[] = [];
  private count = 0;
  private confirmed = 0;
  private pending: ChatStep[] = [];
  private bytes = 0;
  private waiting = 0;
  private timer?: NodeJS.Timeout;
  private failed = false;
  private tail = Promise.resolve(true);
  private readonly options: Options;

  constructor(options: Options) {
    this.options = options;
  }

  /**
   * Событие фиксируется до возврата в адаптер. Последующие изменения
   * объекта у поставщика не могут переписать действие с прежним номером.
   */
  push(step: ChatStep) {
    const event = structuredClone(step);

    pushChatStep(this.visible, event, MAX_CHAT_STEPS);
    this.count++;

    if (this.failed) {
      return;
    }

    this.bytes += Buffer.byteLength(JSON.stringify(event));
    this.pending.push(event);

    if (this.bytes + this.waiting > MAX_PENDING_BYTES) {
      this.fail(new Error('Переполнена очередь шагов истории.'));

      return;
    }
    if (this.pending.length >= BATCH || this.bytes >= 256 * 1024) {
      this.handoff();
    } else {
      this.timer ??= setTimeout(() => this.handoff(), FLUSH_MS).unref();
    }
  }

  /**
   * Фатальный сбой закрывает вход. Вызов инициирует остановку активного
   * исполнения, итог сможет сохранить явный хвост даже без подтверждения пакета.
   */
  private fail(error: unknown) {
    if (!this.failed) {
      clearTimeout(this.timer);
      this.failed = true;
      this.pending = [];
      this.bytes = 0;
      this.options.onFailure(error);
    }

    return false;
  }

  /**
   * Порции неизменны. Повтор при обрыве RPC идёт с исходным номером
   * позиции, а последующие действия не обгоняют неподтверждённое событие.
   */
  private handoff() {
    clearTimeout(this.timer);
    this.timer = undefined;

    if (!this.pending.length) {
      return;
    }

    const { save, runId } = this.options;
    const batch = {
      runId,
      from: this.count - this.pending.length,
      events: this.pending,
    };
    const bytes = this.bytes;

    this.waiting += bytes;
    this.pending = [];
    this.bytes = 0;
    this.tail = this.tail.then(async (ready) => {
      if (!ready) {
        return false;
      }

      try {
        await save(batch);
      } catch {
        await save(batch);
      }

      this.confirmed = batch.from + batch.events.length;

      return true;
    }).catch((error) => this.fail(error)).finally(() => {
      this.waiting -= bytes;
    });
  }

  /**
   * Граница берётся до первого await закрытия блока. Следующее событие
   * всегда получит номер за этой границей, даже если COMMIT ещё ожидается.
   */
  capture(): StepTicket | undefined {
    if (this.failed || !this.count) {
      return;
    }

    this.handoff();

    const marker = this.count > MAX_CHAT_STEPS ? this.visible[0] : undefined;
    const from = this.count - this.visible.length + Number(!!marker);

    const span = {
      from,
      end: this.count,
      marker,
    };

    return {
      span,
      ready: this.tail,
      recoverBlock: () => this.recoverBlock(span),
    };
  }

  /**
   * Только после отказа выбираем неподтверждённые позиции до исходного
   * конца блока. Окно могло сдвинуться, а вместо шага уже стоять метка.
   * Все границы используют одно окно хода, без копий на каждую публикацию.
   */
  private recoverBlock(span: StepBoundary): BlockBoundary | undefined {
    const offset = this.count - this.visible.length;
    const start = this.confirmed - offset;

    if (!this.failed || this.confirmed >= span.end || start < Number(this.count > MAX_CHAT_STEPS)) {
      return;
    }

    return {
      ...span,
      pending: {
        runId: this.options.runId,
        from: this.confirmed,
        events: this.visible.slice(start, span.end - offset),
      },
    };
  }

  /**
   * После автопродолжения итог может содержать самостоятельный снимок.
   * Даже при совпадении тела сохраняем исходное время метки вытеснения.
   */
  async final(events: ChatStep[] | undefined) {
    const ticket = this.capture();

    if (!ticket || !await ticket.ready) {
      return;
    }

    const { span } = ticket;

    if (this.matches(events, span.marker)) {
      return span.marker && events?.[0] ? { ...span, marker: events[0] } : span;
    }
  }

  /**
   * Только снимок своего окна имеет известные позиции. Метка исполнителя
   * может отличаться временем, но не числом вытесненных действий.
   */
  private matches(events?: ChatStep[], marker?: ChatStep) {
    return !events?.length || isDeepStrictEqual(events, this.visible)
      || (!!marker && !!events[0]?.truncated && marker.dropped === events[0].dropped
        && isDeepStrictEqual(events.slice(1), this.visible.slice(1)));
  }

  /**
   * После двух отказов подтверждённой границы нет. Передаём окно с номером
   * конца для сверки при записи финала. Другой снимок остаётся самостоятельным.
   */
  unconfirmed(events?: ChatStep[]) {
    const marker = this.count > MAX_CHAT_STEPS ? this.visible[0] : undefined;

    if (this.failed && this.count && this.matches(events, marker)) {
      return { steps: events?.length ? events : [...this.visible], liveStepEnd: this.count };
    }
  }

  async flush() {
    if (!this.failed) {
      this.handoff();
    }

    await this.tail;
  }
}
