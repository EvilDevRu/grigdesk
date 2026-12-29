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
import {
  cutInTurnText, IN_TURN_ACTIVE_LIMIT, IN_TURN_BLOCK_TEXT_LIMIT,
} from '../../../../shared/chat/chatInTurnContracts.ts';

import type { ChatHistoryWriter } from './historyWriter.ts';
import type { StepTicket } from './liveSteps.ts';
import type { ModelRef } from './modelRef.ts';

const RECENT_BLOCKS = 32;

type Publication = InTurnAssistantEvent & { modelRef?: ModelRef; generation?: string };

// Блок идущего запуска: тот же облик, что отдавал durable-журнал, плюс отметки
// незакрытости. Черновики (draft) ещё не имели права попасть в ленту.
export interface StreamBlock extends InTurnAssistantBlock {
  draft?: string;
}

// Автор нужен и при обрыве черновика без нового события. Держим его у запуска,
// чтобы служебные поля истории не попали в страницы уточнений из памяти.
interface PublishedRun {
  modelRef?: ModelRef;
  generation?: string;
  failed: Set<string>;
  blocks: Map<string, StreamBlock>;
  boundaries: Map<string, StepTicket | undefined>;
  recent: Set<string>;
  paged: boolean;
  loading: Map<string, { sequence: number; ready: Promise<StreamBlock | null | undefined> }>;
}

interface PublisherOptions {
  writer: ChatHistoryWriter;
  capture?: (chatKey: string, runId: string) => StepTicket | undefined;
  nextSequence: (runId: string) => number;
  onMessage: (block: StreamBlock) => void;
  onFailure?: (block: Pick<StreamBlock, 'runId' | 'chatKey' | 'assistantMessageId'>) => void;
  log?: { warn?: (fields: Record<string, unknown>, message: string) => void } | null;
}

export class ChatAssistantPublisher {
  private readonly writer: ChatHistoryWriter;
  private readonly capture: PublisherOptions['capture'];

  private readonly nextSequence: PublisherOptions['nextSequence'];

  private readonly onMessage: PublisherOptions['onMessage'];
  private readonly onFailure: PublisherOptions['onFailure'];

  private readonly log: PublisherOptions['log'];

  // Запуск → блок → состояние; снимается по закрытии запуска (settleRun).
  private readonly runs = new Map<string, PublishedRun>();

  // Запуски, чей конец уже начался: поздний черновик не заводит новый открытый блок.
  private readonly closed = new Set<string>();

  // Записи одного блока сериализуются: completion не может обогнать свой draft.
  private readonly writes = new Map<string, Promise<void>>();

  constructor({ writer, capture, nextSequence, onMessage, onFailure, log = null }: PublisherOptions) {
    this.writer = writer;
    this.capture = capture;
    this.nextSequence = nextSequence;
    this.onMessage = onMessage;
    this.onFailure = onFailure;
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

  /**
   * Держим черновики, начало первой страницы и короткий хвост.
   * Полную страницу дополняет лента, в том числе у ещё работающего запуска.
   */
  byRun(runId: string): StreamBlock[] {
    const blocks = this.runs.get(runId)?.blocks;

    return [...(blocks?.values() ?? [])].sort((left, right) => left.sequence - right.sequence);
  }

  get(runId: string, assistantMessageId: string): StreamBlock | null {
    return this.runs.get(runId)?.blocks.get(assistantMessageId) ?? null;
  }

  /**
   * Явный id сохраняет привязку к черновику. Для старого адаптера
   * проверяем и вытесненные блоки, когда финал определяется по тексту.
   */
  async finalBlock(chatKey: string, runId: string, id: string, text?: string) {
    const cached = id ? this.get(runId, id)
      : this.byRun(runId).findLast((block) => block.complete && block.text === text);

    if (!this.runs.get(runId)?.paged || (id && cached)
      || (!id && (text === undefined || text.length > IN_TURN_BLOCK_TEXT_LIMIT))) {
      return cached;
    }

    const saved = await this.writer.publishedBlock(chatKey, runId, id, text);

    return saved && (!cached || saved.sequence > cached.sequence) ? saved : cached;
  }

  /**
   * Только подтверждённая строка может покинуть память публикаций.
   * Блок с новой ревизией остаётся до её собственного подтверждения.
   */
  private written(run: PublishedRun, block: StreamBlock) {
    const id = block.assistantMessageId;

    if (run.blocks.get(id) !== block || (block.sequence && block.sequence <= IN_TURN_ACTIVE_LIMIT + 1)) {
      return;
    }

    run.recent.delete(id);
    run.recent.add(id);

    if (run.recent.size > RECENT_BLOCKS) {
      const first = run.recent.values().next().value!;

      run.recent.delete(first);
      run.boundaries.delete(first);
      run.blocks.delete(first);
      run.paged = true;
    }
  }

  /**
   * После вытеснения первый callback резервирует порядок до чтения БД.
   * Одновременные дельты одного блока разделяют чтение и этот номер.
   */
  private async restore(run: PublishedRun, runId: string, chatKey: string, id: string) {
    let pending = run.loading.get(id);

    if (!pending) {
      const sequence = this.nextSequence(runId);
      const load = () => this.writer.publishedBlock(chatKey, runId, id);
      const ready = load().catch(load).catch((error) => {
        this.log?.warn?.({
          err: (error as Error)?.message,
          chatKey,
          runId,
        }, 'чат: не удалось проверить вытесненный блок ответа');
        this.onFailure?.({
          assistantMessageId: id,
          chatKey,
          runId,
        });

        return undefined;
      });

      pending = { sequence, ready };
      run.loading.set(id, pending);
    }

    try {
      const saved = await pending.ready;

      return saved === undefined ? undefined : { saved, sequence: pending.sequence };
    } finally {
      if (run.loading.get(id) === pending) {
        run.loading.delete(id);
      }
    }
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

    const run = this.runs.get(runId);

    if (run) {
      // Закрытие перед финалом — последняя возможность записать блок
      // после временного отказа. Номер и граница принадлежат исходному событию.
      for (const id of [...run.failed]) {
        const block = run.blocks.get(id);

        if (block) {
          await this.persist(run, block, false);
        }
      }
    }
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
      run = {
        modelRef: event.modelRef,
        generation: event.generation,
        failed: new Set(),
        blocks: new Map(),
        boundaries: new Map(),
        recent: new Set(),
        paged: false,
        loading: new Map(),
      };
      this.runs.set(runId, run);
    }

    const id = event.assistantMessageId;
    const cached = run.blocks.get(id);
    const loading = !cached && run.paged;
    const ticket = loading && event.complete ? this.capture?.(chatKey, runId) : undefined;
    const restored = loading ? await this.restore(run, runId, chatKey, id) : undefined;

    if (loading && !restored) {
      return;
    }

    // Пока общий запрос возвращал управление, другой callback мог уже
    // закрыть этот же блок. Приоритет у состояния после последнего await.
    const existing = run.blocks.get(id) ?? cached ?? restored?.saved;

    // Поздняя дельта или обрыв не заменяют готовый текст. Подтверждённое
    // завершение, наоборот, может прийти уже после сообщения об обрыве.
    if (!event.complete && (existing?.complete || existing?.abandoned)) {
      return;
    }

    const base: StreamBlock = existing ?? {
      runId,
      chatKey,
      assistantMessageId: event.assistantMessageId,
      sequence: restored?.sequence ?? this.nextSequence(runId),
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

    if (unchanged && restored && !run.blocks.has(id)) {
      return;
    }

    run.recent.delete(id);
    run.blocks.set(id, next);

    if (!closing) {
      if (!unchanged) {
        this.onMessage(next);
      }

      return;
    }

    if (!unchanged || !run.boundaries.has(id)) {
      const boundary = loading ? ticket : event.complete ? this.capture?.(chatKey, runId) : undefined;

      run.boundaries.set(id, boundary);
    }

    await this.persist(run, next, unchanged);
  }

  /**
   * До подтверждения сервер не рассылает complete и не вытесняет текст
   * из памяти. Не подтверждаем устаревшие ревизии при обгоне новой публикацией.
   */
  private async persist(run: PublishedRun, next: StreamBlock, unchanged: boolean) {
    const { assistantMessageId: id, chatKey, runId } = next;

    try {
      await this.writer.appendBlock(chatKey, {
        ...next,
        role: 'assistant',
        generation: run.generation,
        ...(run.modelRef ? { modelRef: run.modelRef } : {}),
      }, run.boundaries.get(id));
    } catch (error) {
      if (run.blocks.get(id) === next && !run.failed.has(id)) {
        run.failed.add(id);
        this.onFailure?.(next);
      }

      this.log?.warn?.(
        {
          err: (error as Error)?.message,
          chatKey,
          runId,
        },
        'чат: блок ответа не лёг в ленту',
      );

      return;
    }

    const recovered = run.failed.delete(id);

    if (run.blocks.get(id) === next) {
      this.written(run, next);

      if (!unchanged || recovered) {
        this.onMessage(next);
      }
    }
  }
}
