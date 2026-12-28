// Публикация видимых ответов агента внутри идущего запуска.
//
// Незавершённый блок живёт только в памяти и SSE: дельты не пишутся на диск, иначе
// каждый токен становился бы записью файла. По завершении блок становится durable —
// ленту чата ведёт HistoryWriter.appendBlock, отдельного журнала блоков больше нет
// (контракт серверной истории, §5–§6). Брошенный черновик (обрыв, стоп, пауза
// автопродолжения) закрывается тем же appendBlock с complete:false: текст, который
// человек уже видел, не обязан исчезать, но и полным не объявляется.
//
// Падение процесса стирает незакрытые черновики вместе с памятью — по контракту это
// допустимая потеря «незавершённого стриминг-блока», закрытые блоки уже в ленте.
import type {
  InTurnAssistantBlock,
  InTurnAssistantEvent,
} from '../../../../shared/chat/chatInTurnContracts.ts';
import { cutInTurnText, IN_TURN_BLOCK_TEXT_LIMIT } from '../../../../shared/chat/chatInTurnContracts.ts';

import type { ChatHistoryWriter } from './historyWriter.ts';
import type { ModelRef } from './modelRef.ts';

type Publication = InTurnAssistantEvent & { modelRef?: ModelRef };

// Блок идущего запуска: тот же облик, что отдавал durable-журнал, плюс отметки
// незакрытости. Черновики (draft) ещё не имели права попасть в ленту.
export interface StreamBlock extends InTurnAssistantBlock {
  draft?: string;
}

// Автор нужен и при обрыве черновика без нового события. Держим его у запуска,
// чтобы служебные поля истории не попали в страницы уточнений из памяти.
interface PublishedRun {
  modelRef?: ModelRef;
  blocks: Map<string, StreamBlock>;
}

interface PublisherOptions {
  writer: ChatHistoryWriter;
  nextSequence: (runId: string) => number;
  onMessage: (block: StreamBlock) => void;
  log?: { warn?: (fields: Record<string, unknown>, message: string) => void } | null;
}

export class ChatAssistantPublisher {
  private readonly writer: ChatHistoryWriter;

  private readonly nextSequence: PublisherOptions['nextSequence'];

  private readonly onMessage: PublisherOptions['onMessage'];

  private readonly log: PublisherOptions['log'];

  // Запуск → блок → состояние; снимается по закрытии запуска (settleRun).
  private readonly runs = new Map<string, PublishedRun>();

  // Запуски, чей конец уже начался: поздний черновик не заводит новый открытый блок.
  private readonly closed = new Set<string>();

  // Записи одного блока сериализуются: completion не может обогнать свой draft.
  private readonly writes = new Map<string, Promise<void>>();

  constructor({ writer, nextSequence, onMessage, log = null }: PublisherOptions) {
    this.writer = writer;
    this.nextSequence = nextSequence;
    this.onMessage = onMessage;
    this.log = log;
  }

  /**
   * Каждый callback идущего запуска регистрируется до возврата адаптеру, даже если тот
   * его не ждёт; запуск после settle принимает только готовый закрытый текст.
   */
  publish(runId: string, chatKey: string, event: Publication): Promise<void> {
    if (this.closed.has(runId) && !event.complete && !event.abandoned) {
      return Promise.resolve();
    }

    const job = this.writeMessage(runId, chatKey, event);

    this.chain(runId, event.assistantMessageId, job);

    return job;
  }

  /** Блоки запуска в порядке sequence — общий источник для ленты, страниц и финала. */
  byRun(runId: string): StreamBlock[] {
    const blocks = this.runs.get(runId)?.blocks;

    return [...(blocks?.values() ?? [])].sort((left, right) => left.sequence - right.sequence);
  }

  get(runId: string, assistantMessageId: string): StreamBlock | null {
    return this.runs.get(runId)?.blocks.get(assistantMessageId) ?? null;
  }

  /** Незакрытые блоки: их черновик ещё не стал записью ленты. */
  live(runId: string): StreamBlock[] {
    return this.byRun(runId).filter((block) => !block.complete && !block.abandoned);
  }

  /**
   * Барьер финализации: ждёт все начатые публикации запуска. Ошибку durable-аппенда
   * логируем и не поднимаем — итог хода обязан быть записан даже при отказе блока.
   */
  async flush(runId: string): Promise<void> {
    const pending: Array<Promise<void>> = [];

    this.writes.forEach((job, key) => {
      if (key.startsWith(`${runId}\u0000`)) {
        pending.push(job);
      }
    });
    await Promise.allSettled(pending);
  }

  /**
   * Закрывает недописанные блоки запуска как брошенные, не снимая очередь записей:
   * их читает барьер финала. Блок, которому принадлежит итог, закроется полным текстом.
   */
  async abandonOpen(runId: string, exceptId?: string): Promise<void> {
    await this.flush(runId);

    for (const block of this.live(runId)) {
      if (block.assistantMessageId === exceptId) {
        continue;
      }

      await this.publish(runId, block.chatKey, {
        assistantMessageId: block.assistantMessageId,
        text: block.draft ?? block.text,
        sourceRevision: block.revision,
        complete: false,
        abandoned: true,
      });
    }
  }

  /**
   * Запуск окончен: после его конца адаптер ничего не допишет. Открытые черновики
   * закрываются обрывом, память освобождается, окнам больше нечего догонять.
   */
  async settleRun(runId: string): Promise<void> {
    this.closed.add(runId);

    if (this.closed.size > 500) {
      const oldest = this.closed.values().next().value;

      if (oldest !== undefined) {
        this.closed.delete(oldest);
      }
    }

    await this.abandonOpen(runId);
    this.runs.delete(runId);
  }

  /**
   * Очередь публикаций одного блока: следующая ждёт предыдущую, даже упавшую, —
   * поздний draft не переставит завершение. Хвост снимается сам.
   */
  private chain(runId: string, assistantMessageId: string, job: Promise<void>): void {
    if (!assistantMessageId) {
      return;
    }

    const key = `${runId}\u0000${assistantMessageId}`;
    const previous = this.writes.get(key) || Promise.resolve();
    const tail = previous.then(() => job, () => job).then(() => {}, () => {});

    this.writes.set(key, tail);
    void tail.then(() => {
      if (this.writes.get(key) === tail) {
        this.writes.delete(key);
      }
    });
  }

  /**
   * Один шаг публикации: память блока обновляется сразу, durable-аппенд в ленту
   * идёт только при закрытии (complete или abandoned). SSE публикуется после
   * устойчивой записи закрытого блока, черновик — сразу.
   */
  private async writeMessage(runId: string, chatKey: string, event: Publication): Promise<void> {
    if (!chatKey || !event?.assistantMessageId) {
      return;
    }

    let run = this.runs.get(runId);

    if (!run) {
      run = { modelRef: event.modelRef, blocks: new Map() };
      this.runs.set(runId, run);
    }

    const existing = run.blocks.get(event.assistantMessageId);

    // Поздняя дельта или обрыв не заменяют готовый текст. Подтверждённое
    // завершение, наоборот, может прийти уже после сообщения об обрыве.
    if (!event.complete && (existing?.complete || existing?.abandoned)) {
      return;
    }

    const base: StreamBlock = existing ?? {
      runId,
      chatKey,
      assistantMessageId: event.assistantMessageId,
      sequence: this.nextSequence(runId),
      revision: 0,
      text: '',
      complete: false,
      startedAt: Date.now(),
    };

    const closing = event.complete === true || event.abandoned === true;
    const raw = String(event.text ?? base.draft ?? base.text ?? '');
    // Лимит обрезаёт только закрываемый блок: черновик живёт в памяти как есть,
    // окно показывает живой текст, а durable получает отметку усечения.
    const cut = closing ? cutInTurnText(raw, IN_TURN_BLOCK_TEXT_LIMIT) : { text: raw, truncated: false };

    const updated: StreamBlock = {
      ...base,
      // Незакрытый блок несёт показанный текст в text (как в прежнем журнале):
      // страницы и проекция читают только это поле.
      text: cut.text,
      ...(event.complete ? { complete: true } : {}),
      ...(event.abandoned ? { abandoned: true, complete: false } : {}),
    };

    if (event.complete) {
      delete updated.abandoned;
    }
    if (cut.truncated) {
      updated.truncated = true;
    } else {
      delete updated.truncated;
    }

    const unchanged = !!existing && updated.text === existing.text && updated.complete === existing.complete
      && updated.abandoned === existing.abandoned && updated.truncated === existing.truncated;
    const next = unchanged ? existing : {
      ...updated,
      revision: base.revision + 1,
      completedAt: closing ? Date.now() : base.completedAt,
    };

    run.blocks.set(event.assistantMessageId, next);

    if (!closing) {
      if (!unchanged) {
        this.onMessage(next);
      }

      return;
    }

    try {
      await this.writer.appendBlock(chatKey, {
        ...next,
        role: 'assistant',
        ...(run.modelRef ? { modelRef: run.modelRef } : {}),
      });
    } catch (error) {
      this.log?.warn?.(
        {
          err: (error as Error)?.message,
          chatKey,
          runId,
        },
        'чат: блок ответа не лёг в ленту',
      );
    }

    if (!unchanged) {
      this.onMessage(next);
    }
  }
}
