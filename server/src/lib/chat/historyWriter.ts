// Автор серверных событий. Одна команда пишет сообщение и его проекцию
// в транзакции рабочего потока. Подписчики наблюдают только подтверждённые версии.
// Высокочастотные тики расхода сбрасываются отдельно, с квитанцией порции.
import type { ChatContextUsage } from '../../../../shared/chat/chatContextUsage.ts';
import type { WebChatHead } from '../../../../shared/chat/chatListProjection.ts';
import type { InTurnAssistantBlock, InTurnAttachment } from '../../../../shared/chat/chatInTurnContracts.ts';

import type { ContextCache } from './contextCache.ts';
import type { StepTicket } from './liveSteps.ts';
import { ChatHistoryError } from './historyError.ts';
import { addUsage, ChatUsage } from './historyUsage.ts';
import type { ModelRef } from './modelRef.ts';
import type { TurnWorkspace } from './workdirMemory.ts';
import { isChatId } from './storage/identity.ts';
import type { ChatHistoryStore, ChatMessage, StoredChat } from './historyStore.ts';
import type { Mutation, WriteResult } from './storage/contract.ts';
import type { StepBatch, StepBoundary } from './storage/steps.ts';
import type { ChatStep } from './streamSteps.ts';

export type ChatId = string;
export type RunId = string;
export type TurnId = string;

/** Реплика человека. Ключ идемпотентности — turnId; для уточнения дополнительно проверяется messageId. */
export interface UserMessage {
  role: 'user';
  confirmPending?: boolean;
  nameChat?: boolean;
  provisionalTitle?: string;
  turnId: TurnId;
  text: string;
  sentAt: number;
  attachments?: InTurnAttachment[];
  inTurn?: {
    runId: RunId;
    messageId: string;
    sequence?: number;
    acceptedAt?: number;
  };
}

/** Законченный видимый блок ответа. Ключ — assistantMessageId в пределах запуска. */
export interface AssistantBlock extends Partial<Pick<InTurnAssistantBlock,
  'sequence' | 'revision' | 'completedAt' | 'truncated'>> {
  role: 'assistant';
  generation?: string;
  runId: RunId;
  modelRef?: ModelRef;
  assistantMessageId: string;
  text: string;
  startedAt: number;
  // Брошенный черновик (обрыв/стоп) остаётся в ленте закрытым, но не полным:
  // проекция для модели исключает его, окно показывает как есть.
  complete?: boolean;
  abandoned?: boolean;
}

/** Снимок авторитетных метрик: тик счётчика, итог хода, накопленный usage ленты. */
export interface UsageSnapshot {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cost?: number | null;
  contextTokens?: number;
  contextWindow?: number;
  [field: string]: unknown;
}

/**
 * Итог хода: ответ, ошибка, остановка или заметка. Ключ — runId+turnId: автопродолжение
 * цепочки и повтор финала обновляют ту же запись ленты, не добавляя вторую.
 */
export interface TurnFinal {
  generation?: string;
  replay?: boolean;
  // Номер конца окна после сбоя записи. Назначается только журналом живого хода.
  liveStepEnd?: number;
  // При восстановлении старого запуска нельзя изменить текущую сессию.
  // В остальном это состояние публикуется вместе с ответом.
  workdir?: TurnWorkspace;
  card?: ChatContextUsage & {
    contextCache?: ContextCache | null;
    sessionId?: string | null;
    executionRunId?: string;
  };
  generatedTitle?: { text: string; provisional: string };
  role: 'assistant' | 'error' | 'note';
  runId: RunId;
  turnId: TurnId;
  text: string;
  steps?: ChatStep[];
  usage?: UsageSnapshot;
  sessionId?: string | null;
  stopped?: boolean;
  interruptedBy?: string;
  autoContinued?: number;
  deliveryFailure?: boolean;
  at: number;
  modelRef?: ModelRef;
  model?: string | null;
  actualModel?: string | null;
  effort?: string | null;
  // Финал часто бывает уже показанным блоком того же запуска: переданный id сливает
  // итог в запись блока (один assistantMessageId — одна реплика ленты).
  assistantMessageId?: string;
}

/** Server-owned мутация метаданных (не сообщений). usage суммируется, остальное замещается. */
export interface MetaPatch {
  sessionId?: string | null;
  workdirState?: unknown;
  context?: Record<string, unknown> | null;
  pendingSeed?: string;
  title?: string;
  unread?: boolean;
  archived?: boolean;
  draft?: string | null;
  usage?: UsageSnapshot;
  executionRunId?: string | null;
  modelRef?: unknown;
  model?: string;
  effort?: string;
  mode?: string;
  modeSelection?: unknown;
  speed?: string | null;
}

/** Высокочастотный тик использования; накапливается в памяти, сливается суммой. */
export interface UsageTick {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cost?: number;
  at: number;
}

// Непрозрачный отпечаток версии и отдельный счётчик подтверждённых изменений.
export interface AppendReceipt {
  provisionalTitle?: string;
  revision: number;
  version: string;
  at: number;
}

/** Факт реальной записи: по нему модуль раздаёт SSE `chat-store`. */
export interface ChangeEvent {
  id: ChatId;
  head: WebChatHead;
  version: string;
  at: number;
}

export interface WindowOpts {
  before?: string;
  limit?: number;
}

export interface Disposable {
  dispose(): void;
}

// Минимальная форма создания записи сервером: поля задаёт вызывающий код маршрута,
// писатель их не выдумывает и не меняет у уже существующего чата.
export interface ChatSeed {
  id: ChatId;
  title?: string;
  createdAt?: number;
  [field: string]: unknown;
}

// Поля кольца контекста в записи чата: patchMeta пропускает их как есть (null — сброс).
const CONTEXT_FIELDS = new Set([
  'contextTokens',
  'contextWindow',
  'contextMetric',
  'contextIsEstimate',
  'totalInputTokens',
  'cachedInputTokens',
  'contextCache',
  'compactedAt',
]);

type ChangeListener = (event: ChangeEvent) => void;

export class ChatHistoryWriter {
  private readonly store: ChatHistoryStore;

  private readonly now: () => number;

  private readonly log: { warn?: (fields: Record<string, unknown>, message: string) => void } | null;

  private readonly listeners = new Set<ChangeListener>();

  // Тики расхода: память + периодический сброс в поле usage ленты (контракт §4, «связка»).
  private readonly usageBuffer: ChatUsage;

  constructor({ store, log = null, now = () => Date.now(), usageIntervalMs = 30_000 }: {
    store: ChatHistoryStore;
    log?: ChatHistoryWriter['log'];
    now?: () => number;
    usageIntervalMs?: number;
  }) {
    this.store = store;
    this.log = log;
    this.now = now;
    this.usageBuffer = new ChatUsage({
      store,
      now,
      intervalMs: usageIntervalMs,
      save: (id, packet) => this.record(id, { type: 'usage', packet }),
      onLoss: (keys) => {
        this.log?.warn?.(
          { chats: keys.slice(0, 8).join(','), count: keys.length },
          'чат: тики расхода не слиты — риск потери значений при crash',
        );
      },
    });
  }

  async create(seed: ChatSeed): Promise<AppendReceipt> {
    return this.record(seed.id, { type: 'create', seed });
  }

  appendUser(id: ChatId, message: UserMessage, generation?: string) {
    return this.record(id, {
      type: 'user',
      message,
      generation,
    });
  }

  /**
   * Очередь резервируется синхронно с получением блока. Пока он ждёт
   * свой пакет шагов, уточнение или другой блок не может пройти вперёд.
   */
  async appendBlock(id: ChatId, block: AssistantBlock, ticket?: StepTicket) {
    this.validate(id);

    return this.store.withChatLock(id, async () => {
      const span = ticket && await ticket.ready ? ticket.span : ticket?.recoverBlock();
      const at = this.now();
      const save = () => this.store.commit(id, {
        type: 'block',
        block,
        span,
      }, at);

      // При потере подтверждения номер, граница, время и место в очереди
      // остаются прежними. Повтор завершённой операции не меняет ревизию.
      const result = await save().catch((error) => {
        if (error instanceof ChatHistoryError && error.statusCode < 500) {
          throw error;
        }

        return save();
      });

      return this.confirm(id, result);
    });
  }

  appendSteps(id: ChatId, runId: RunId, steps: ChatStep[]) {
    return this.record(id, {
      type: 'steps',
      runId,
      steps,
    });
  }

  appendFinal(id: ChatId, final: TurnFinal, span?: StepBoundary) {
    const message = span ? { ...final, steps: undefined } : final;

    return this.record(id, {
      type: 'final',
      final: message,
      span,
    });
  }

  appendEvents(id: ChatId, generation: string, batch: StepBatch) {
    return this.store.request('events', {
      id,
      generation,
      batch,
    });
  }

  recover(id: ChatId, turnId: string, runId: string, generation: string | undefined, rows: ChatMessage[]) {
    return this.record(id, {
      type: 'recover',
      turnId,
      runId,
      generation,
      rows,
    });
  }

  /**
   * Callback работает только с метаданными и карточкой той же версии.
   * Удаление ленты и служебная заметка доступны отдельными явными командами.
   */
  async mutateChat(
    chatId: ChatId,
    update: (current: StoredChat, exists: boolean, head: WebChatHead | null) => Partial<StoredChat> | null,
    options: {
      keepOrder?: boolean;
      metadataOnly?: boolean;
      clear?: boolean;
      note?: ChatMessage;
    } = {},
  ): Promise<AppendReceipt> {
    this.validate(chatId);

    return this.store.withChatLock(chatId, async () => {
      const entry = await this.store.readEntry(chatId);

      if (!entry && await this.store.isDeletedChat(chatId)) {
        throw new ChatHistoryError('chat_deleted', 'Чат удалён.');
      }

      const patch = update(entry?.chat || { id: chatId }, !!entry, entry?.head || null);

      if (!patch) {
        return {
          revision: Number(entry?.chat.revision || 0),
          version: entry?.version || '',
          at: Number(entry?.chat.updatedAt || this.now()),
        };
      }

      const { keepOrder, clear, note } = options;
      const result = await this.store.commit(chatId, {
        type: 'edit',
        base: entry?.version || '',
        patch,
        keepOrder,
        clear,
        note,
      }, this.now());

      if (clear) {
        this.usageBuffer.forget(chatId);
      }

      return this.confirm(chatId, result);
    });
  }

  /**
   * Server-owned метаданные: сессия, папка, контекст, семя, заголовок, view-поля.
   * `usage` суммируется (сюда сливает буфер), остальные поля замещаются.
   */
  patchMeta(chatId: ChatId, patch: MetaPatch): Promise<AppendReceipt> {
    return this.mutateChat(chatId, (current) => {
      const next: Record<string, unknown> = {};

      if (patch.usage) {
        next.usage = addUsage(current.usage as UsageSnapshot | undefined, patch.usage);
      }

      for (const key of [
        'sessionId', 'workdirState', 'pendingSeed', 'title', 'unread', 'archived', 'draft',
        'executionRunId', 'modelRef', 'model', 'effort', 'mode', 'modeSelection', 'speed',
      ] as const) {
        if (patch[key] !== undefined) {
          next[key] = patch[key];
        }
      }

      if (patch.context) {
        // Поля контекста пишутся как есть, включая null: сброс памяти обязан очищать
        // старые замеры, а не оставлять их «неизменёнными».
        for (const [key, value] of Object.entries(patch.context)) {
          if (CONTEXT_FIELDS.has(key)) {
            next[key] = value;
          }
        }
      }

      return next as StoredChat;
    });
  }

  /** Счётчики расхода: память, fire-and-forget — add не блокирует поток хода. */
  readonly usage = {
    add: (chatId: ChatId, tick: UsageTick): void => {
      this.usageBuffer.add(chatId, { ...tick });
    },
    flush: (chatId: ChatId): Promise<void> => this.usageBuffer.flush(chatId),
  };

  /**
   * Барьер авторитетных метрик: резолвится, когда все тики чата (или всех чатов)
   * легли на диск. Вызывается перед финалом хода и на остановке сервера.
   */
  async flush(chatId?: ChatId): Promise<void> {
    if (chatId) {
      await this.usageBuffer.flush(chatId);

      return;
    }

    await this.usageBuffer.drain();
  }

  /** Graceful shutdown: буферы на диск; дальнейшее накопление запрещено (buffer disposed). */
  async drain(): Promise<void> {
    await this.usageBuffer.drain();
    this.usageBuffer.dispose();
  }

  /** Окно ленты: последние `limit` сообщений и курсор `before` за ними. */
  async readWindow(chatId: ChatId, opts: WindowOpts = {}) {
    const page = await this.store.readWindow(chatId, opts.before || '', opts.limit || 40);

    if (!page) {
      throw new ChatHistoryError('unknown_chat', 'Чат не найден.', { statusCode: 404 });
    }

    return page;
  }

  /** Шапка чата для строки списка — без сообщений и без ожидания очереди записи. */
  async readHead(chatId: ChatId): Promise<WebChatHead | null> {
    return this.store.webHead(chatId);
  }

  /** Каталог шапок: список страниц собирает вызывающий слой (listProtocol/cursor). */
  async list() {
    const heads = await this.store.webCatalog();
    const meta = await this.store.readMetaRaw();

    return {
      heads,
      meta: { ...meta, activeId: meta.activeId ?? null },
    };
  }

  publishedBlock(id: string, runId: string, assistantMessageId: string, text?: string) {
    return this.store.request('block', {
      id,
      runId,
      assistantMessageId,
      text,
    });
  }

  blockSlice(id: string, runId: string, after: number, lastReceipt: number, limit: number) {
    return this.store.request('blocks', {
      id,
      runId,
      after,
      lastReceipt,
      limit,
    });
  }

  /** Свежий снимок записи целиком — проекции хода и служебным читателям. */
  async read(chatId: ChatId): Promise<StoredChat | null> {
    return this.store.peek(chatId);
  }

  /**
   * Подписка на факт реальной записи (SSE chat-store). No-op события не порождают;
   * returned Disposable снимает слушателя.
   */
  on(event: 'changed', listener: ChangeListener): Disposable {
    if (event !== 'changed') {
      throw new Error(`history_writer_unsupported_event:${event}`);
    }

    this.listeners.add(listener);

    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  }

  private validate(id: string) {
    if (!isChatId(id)) {
      throw new ChatHistoryError('bad_chat_id', 'Недопустимый идентификатор чата.', { statusCode: 400 });
    }
  }

  /**
   * У каждой записи одна позиция в очереди сервера и одна транзакция БД.
   * Подготовка других чатов свободна до отправки их команды в worker.
   */
  private async record(id: string, change: Mutation) {
    this.validate(id);

    return this.store.withChatLock(id, async () => {
      const result = await this.store.commit(id, change, this.now());

      return this.confirm(id, result);
    });
  }

  /**
   * При совпадении события с текущей записью достаточно квитанции.
   * Только реальная правка содержит новую публичную карточку для рассылки.
   */
  private confirm(id: string, { head, receipt }: WriteResult) {
    if (head) {
      this.emit({
        id,
        head,
        version: receipt.version,
        at: receipt.at,
      });
    }

    return receipt;
  }

  /** Слушатели извещаются асинхронно и изолированно: падение подписчика не ломает запись. */
  private emit(event: ChangeEvent): void {
    queueMicrotask(() => {
      for (const listener of [...this.listeners]) {
        try {
          listener(event);
        } catch (error) {
          this.log?.warn?.(
            { err: (error as Error)?.message, chat: event.id },
            'чат: подписчик changed упал на записи ленты',
          );
        }
      }
    });
  }
}

/**
 * Единая точка создания писателя для модуля: один экземпляр на процесс,
 * нижний слой — общий ChatHistoryStore.
 */
export function createHistoryWriter(options: ConstructorParameters<typeof ChatHistoryWriter>[0]) {
  return new ChatHistoryWriter(options);
}
