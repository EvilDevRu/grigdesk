// Единственный автор ленты чата (контракт серверной истории, §3).
//
// Все изменения разговора — реплики человека, завершённые блоки, шаги, финалы и
// server-owned метаданные — проходят только здесь. Сообщения durable сразу: метод
// резолвится после атомарной записи (tmp+rename) под per-chat lock нижнего слоя
// historyStore, поэтому переживает падение процесса. В памяти буферизуются только
// высокочастотные тики расхода (MemoryBuffer, §4): их потеря с последнего сброса
// при crash допустима и логируется через onCrashLoss.
//
// Инварианты:
// - одного писателя: конкурентные аппенды одного чата сериализованы очередью store
//   (`withChatLock`), разные чаты пишутся параллельно; слияния двух лент нет;
// - лента append-only: порядок событий = порядок записей; повтор события с тем же
//   ключом (turnId у реплики, runId+assistantMessageId у блока, runId+turnId у финала)
//   обновляет запись, но не создаёт дубль. При слиянии блока с итогом более
//   ранние обрывы того же запуска остаются перед итогом;
// - no-op (идентичный снимок) не повышает revision и не порождает `changed`;
// - чтение (readWindow/readHead/list) идёт по атомарному снимку файла и не ждёт
//   очереди записи.
import { projectWebChatHead } from '../../../../shared/chat/chatListProjection.ts';
import type { WebChatHead } from '../../../../shared/chat/chatListProjection.ts';
import { stableMessageKey } from '../../../../shared/chat/chatMessageIdentity.ts';
import type { InTurnAssistantBlock, InTurnAttachment } from '../../../../shared/chat/chatInTurnContracts.ts';

import { isChatTaskTitlePlaceholder } from '../../../../shared/chat/chatTaskTitle.ts';
import { requestTopic } from './historyTitle.ts';
import { ChatHistoryError } from './historyError.ts';
import { serializeHistoryChat } from './historySerialization.ts';
import { MemoryBuffer } from '../memoryBuffer.ts';
import { CHAT_SCHEMA, type ModelRef } from './modelRef.ts';

import { isChatId, type ChatHistoryStore, type StoredChat } from './historyStore.ts';
import type { ChatStep } from './streamSteps.ts';

export type ChatId = string;
export type RunId = string;
export type TurnId = string;

/** Реплика человека. Ключ идемпотентности — turnId; уточнение additionally — messageId. */
export interface UserMessage {
  role: 'user';
  nameChat?: boolean;
  provisionalTitle?: string;
  turnId: TurnId;
  text: string;
  sentAt: number;
  attachments?: InTurnAttachment[];
  inTurn?: {
    runId: RunId;
    messageId: string;
  };
}

/** Законченный видимый блок ответа. Ключ — assistantMessageId в пределах запуска. */
export interface AssistantBlock extends Partial<Pick<InTurnAssistantBlock,
  'sequence' | 'revision' | 'completedAt' | 'truncated'>> {
  role: 'assistant';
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

// Форма версии — SHA-256 байт файла (versionOf нижнего слоя), revision — счётчик записей.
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

type BuildResult = {
  provisionalTitle?: string;
  chat: StoredChat;
  at?: number;
} | null;

// Снимок файла чата под очередью: байты нужны сверке no-op и версии.
type EntrySnapshot = {
  chat: StoredChat;
  json: string;
  path: string;
  rawMessages?: string;
};

type ChangeListener = (event: ChangeEvent) => void;

/**
 * Принадлежит ли запись ленты этой реплике человека: обычный ход опознаётся по
 * turnId, уточнение в идущий ход — по messageId внутри своего запуска.
 */
function isSameUserReplica(stored: Record<string, unknown>, message: UserMessage): boolean {
  if (stored.role !== 'user') {
    return false;
  }
  if (message.inTurn) {
    return stored.messageId === message.inTurn.messageId && stored.runId === message.inTurn.runId;
  }

  return !!message.turnId && stored.turnId === message.turnId && stored.kind !== 'in-turn';
}

/**
 * Та же запись-итог: ключ финала runId+turnId. Промежуточные блоки (с их
 * assistantMessageId) и уточнения — не финалы, они под замену не попадают.
 */
function isSameFinal(stored: Record<string, unknown>, final: TurnFinal): boolean {
  if (stored.role === 'user' || stored.kind === 'in-turn') {
    return false;
  }
  if (final.turnId && stored.turnId) {
    return stored.turnId === final.turnId;
  }

  return stored.kind !== 'assistant-block' && !!final.runId && stored.runId === final.runId
    && ['assistant', 'error', 'note'].includes(String(stored.role || 'assistant'));
}

/**
 * Исполнитель мог закрыть блок ответа раньше, чем сервер узнал об обрыве
 * предыдущих реплик. Сливаем такой блок в новое событие итога в конце ленты.
 * Через чужой запуск, уточнение или более позднюю реплику итог не переносим.
 */
function hasEarlierDraftsAfter(messages: Record<string, unknown>[], index: number): boolean {
  const block = messages[index];
  const sequence = block?.sequence;

  if (index >= messages.length - 1 || typeof sequence !== 'number' || !block?.runId) {
    return false;
  }

  return messages.slice(index + 1).every((row) => row.runId === block.runId
    && row.kind === 'assistant-block' && row.abandoned === true
    && typeof row.sequence === 'number' && row.sequence < sequence);
}

/**
 * Сумма числовых полей usage: аддитивный merge тиков и барьерных снимков.
 * Поля контекста не суммируются, а замещаются свежим замером, если он есть.
 */
function addUsage(prev: UsageSnapshot | null | undefined, delta: UsageSnapshot): UsageSnapshot {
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

export class ChatHistoryWriter {
  private readonly store: ChatHistoryStore;

  private readonly now: () => number;

  private readonly log: { warn?: (fields: Record<string, unknown>, message: string) => void } | null;

  private readonly listeners = new Set<ChangeListener>();

  // Тики расхода: память + периодический сброс в поле usage ленты (контракт §4, «связка»).
  private readonly usageBuffer: MemoryBuffer<ChatId, UsageSnapshot>;

  constructor({ store, log = null, now = () => Date.now(), usageIntervalMs = 30_000 }: {
    store: ChatHistoryStore;
    log?: ChatHistoryWriter['log'];
    now?: () => number;
    usageIntervalMs?: number;
  }) {
    this.store = store;
    this.log = log;
    this.now = now;
    this.usageBuffer = new MemoryBuffer<ChatId, UsageSnapshot>({
      persist: async (chatId, accum) => {
        await this.patchMeta(chatId, { usage: accum });
      },
      merge: (acc, delta) => {
        const at = Number(delta.at || 0);

        return addUsage(acc || null, at ? { ...delta, lastAt: at } : { ...delta, lastAt: this.now() });
      },
      intervalMs: usageIntervalMs,
      maxKeys: 4096,
      onCrashLoss: (keys) => {
        this.log?.warn?.(
          { chats: keys.slice(0, 8).join(','), count: keys.length },
          'чат: тики расхода не слиты — риск потери значений при crash',
        );
      },
    });
  }

  /**
   * Создание записи чата сервером: новый разговор, служебные ленты companion/маршрутов.
   * Существующий чат не трогается — лента живёт аппендами, сиды применяются один раз.
   */
  async create(seed: ChatSeed): Promise<AppendReceipt> {
    return this.mutate(seed.id, (current, entry) => {
      if (entry) {
        return null;
      }

      const at = this.now();

      return {
        chat: {
          ...current,
          ...seed,
          id: seed.id,
          messages: [],
          createdAt: seed.createdAt || at,
          updatedAt: at,
        } as StoredChat,
        at,
      };
    });
  }

  /**
   * Реплика человека — durable до подтверждения приёма хода. Повтор того же ключа
   * (turnId или уточнение) ничего не пишет и не порождает событие.
   */
  appendUser(chatId: ChatId, message: UserMessage): Promise<AppendReceipt> {
    const at = Number.isSafeInteger(message.sentAt) && message.sentAt > 0 ? message.sentAt : this.now();

    return this.mutate(chatId, (current, entry) => {
      if ((entry?.chat.messages || []).some((stored) => isSameUserReplica(stored, message))) {
        return null;
      }

      const record: Record<string, unknown> = {
        role: 'user',
        text: message.text,
        turnId: message.turnId,
        sentAt: at,
        serverCanonical: true,
        ...(message.attachments?.length ? { attachments: message.attachments } : {}),
        ...(message.inTurn ? {
          kind: 'in-turn',
          messageId: message.inTurn.messageId,
          runId: message.inTurn.runId,
          parentTurnId: message.turnId,
        } : {}),
      };

      const messages = current.messages || [];
      const chat = { ...current, messages: [...messages, record] };

      // Только принятая первой реплика получает право на уточнение темы.
      // Проверка под блокировкой исключает второй хук из параллельного окна.
      if (message.nameChat && !current.autoTitle && !messages.some((item) => item.role === 'user')) {
        const topic = requestTopic(record);

        if (topic) {
          chat.autoTitle = topic;
        }

        // У старых карточек ещё нет метки ручного имени. Оно может дословно
        // совпасть с темой и всё равно должно пережить последующую привязку.
        if (current.title && current.title !== message.provisionalTitle
          && !isChatTaskTitlePlaceholder(current.title, current.taskId)) {
          chat.manualTitle = true;
        }

        if (!current.taskId && !chat.manualTitle) {
          chat.title = topic;

          return {
            chat,
            at,
            provisionalTitle: topic,
          };
        }
      }

      return { chat, at };
    });
  }

  /**
   * Завершённый видимый блок ответа обновляет запись с тем же ключом запуска.
   * Другой запуск может использовать такой же идентификатор блока.
   */
  appendBlock(chatId: ChatId, block: AssistantBlock): Promise<AppendReceipt> {
    const key = stableMessageKey({ ...block, role: 'assistant' });

    return this.mutate(chatId, (current, entry) => {
      const messages = [...(entry?.chat.messages || [])];
      const index = messages.findIndex((stored) => stableMessageKey(stored) === key);
      const previous = messages[index];

      // appendFinal сохраняет ключ блока, но снимает kind. После этого запись
      // принадлежит итогу, и запоздалое закрытие черновика не вправе её менять.
      if (previous && previous.kind !== 'assistant-block') {
        return null;
      }

      const author = block.modelRef ? { modelRef: block.modelRef } : {};
      const cursor = block.sequence !== undefined && (previous?.sequence ?? block.sequence) === block.sequence
        ? {
            sequence: block.sequence,
            revision: block.revision,
            completedAt: block.completedAt,
            truncated: block.truncated,
          }
        : {};

      if (previous) {
        const patchedBlock = {
          ...previous,
          ...author,
          ...cursor,
          text: block.text,
          serverCanonical: true,
          ...(block.abandoned ? { abandoned: true, complete: false } : {}),
          ...(block.complete === false ? { complete: false } : {}),
        };

        if (!block.abandoned && block.complete !== false) {
          delete patchedBlock.abandoned;
          delete patchedBlock.complete;
        }

        if (JSON.stringify(patchedBlock) === JSON.stringify(previous)) {
          return null;
        }

        messages[index] = patchedBlock;

        return {
          chat: { ...current, messages },
          at: this.now(),
        };
      }

      return {
        chat: {
          ...current,
          messages: [...messages, {
            role: 'assistant',
            kind: 'assistant-block',
            text: block.text,
            runId: block.runId,
            assistantMessageId: block.assistantMessageId,
            startedAt: block.startedAt || this.now(),
            serverCanonical: true,
            ...author,
            ...cursor,
            ...(block.complete === false ? { complete: false } : {}),
            ...(block.abandoned ? { abandoned: true, complete: false } : {}),
          }],
        },
        at: block.startedAt || this.now(),
      };
    });
  }

  /**
   * Лента шагов принадлежит последней завершённой записи запуска — блоку или финалу.
   * Шаги раньше первого завершённого блока no-op: их принесёт appendFinal.
   */
  appendSteps(chatId: ChatId, runId: RunId, steps: ChatStep[]): Promise<AppendReceipt> {
    return this.mutate(chatId, (current, entry) => {
      const messages = [...(entry?.chat.messages || [])];
      const index = messages.findLastIndex((stored) => String(stored.runId || '') === runId
        && stored.role !== 'user' && stored.kind !== 'in-turn');

      if (index < 0) {
        return null;
      }
      if (JSON.stringify(messages[index]!.steps || []) === JSON.stringify(steps)) {
        return null;
      }

      messages[index] = {
        ...messages[index]!,
        steps,
      };

      return {
        chat: { ...current, messages },
        at: this.now(),
      };
    });
  }

  /**
   * Итог хода: ответ, ошибка, остановка или заметка. Ключ runId+turnId — повтор
   * финала или продолжение цепочки обновляет ту же запись.
   */
  appendFinal(chatId: ChatId, final: TurnFinal): Promise<AppendReceipt> {
    const blockKey = final.assistantMessageId ? stableMessageKey({ ...final, role: 'assistant' }) : '';

    return this.mutate(chatId, (current, entry) => {
      const messages = [...(entry?.chat.messages || [])];
      const finalIndex = messages.findLastIndex((stored) => isSameFinal(stored, final));
      const blockIndex = blockKey
        ? messages.findLastIndex((stored) => stableMessageKey(stored) === blockKey)
        : -1;
      const index = finalIndex >= 0 ? finalIndex : blockIndex;
      const at = Number.isSafeInteger(final.at) && final.at > 0 ? final.at : this.now();

      const record: Record<string, unknown> = {
        role: final.role,
        text: final.text,
        runId: final.runId,
        turnId: final.turnId,
        at,
        serverCanonical: true,
        ...(final.assistantMessageId ? { assistantMessageId: final.assistantMessageId } : {}),
        ...(final.steps ? { steps: final.steps } : {}),
        ...(final.autoContinued !== undefined ? { autoContinued: final.autoContinued } : {}),
        ...(final.deliveryFailure !== undefined ? { deliveryFailure: final.deliveryFailure } : {}),
        ...(final.usage ? { usage: final.usage } : {}),
        ...(final.sessionId !== undefined ? { sessionId: final.sessionId } : {}),
        ...(final.stopped ? { stopped: true } : {}),
        ...(final.interruptedBy ? { interruptedBy: final.interruptedBy } : {}),
        ...(final.modelRef ? { modelRef: final.modelRef } : {}),
        ...(final.model !== undefined ? { model: final.model } : {}),
        ...(final.actualModel !== undefined ? { actualModel: final.actualModel } : {}),
        ...(final.effort !== undefined ? { effort: final.effort } : {}),
      };

      if (index >= 0) {
        const previous = messages[index]!;

        // Успешный итог не понижается ошибкой повтора: при startup-сверке ленту
        // мог опередить настоящий финал, а заглушка идёт ему вслед.
        const settledGood = previous.role === 'assistant' && !previous.stopped
          && !previous.interruptedBy;

        if (settledGood && final.role === 'error') {
          return null;
        }

        const patched = {
          ...messages[blockIndex],
          ...previous,
          ...record,
        };

        if (!final.stopped) {
          delete patched.stopped;
        }
        if (!final.interruptedBy) {
          delete patched.interruptedBy;
        }
        if (final.deliveryFailure === undefined) {
          delete patched.deliveryFailure;
        }
        if (patched.kind === 'assistant-block') {
          delete patched.kind;
        }
        if (final.role === 'assistant' && !final.stopped && !final.interruptedBy) {
          delete patched.complete;
          delete patched.abandoned;
          delete patched.truncated;
        }

        if ((blockIndex < 0 || blockIndex === index)
          && JSON.stringify(patched) === JSON.stringify(previous)) {
          return null;
        }

        if (finalIndex < 0 && final.role === 'assistant' && !final.stopped && !final.interruptedBy
          && hasEarlierDraftsAfter(messages, index)) {
          messages.splice(index, 1);
          messages.push(patched);
        } else {
          messages[index] = patched;
        }

        if (blockIndex >= 0 && blockIndex !== index) {
          messages.splice(blockIndex, 1);
        }
      } else {
        messages.push(record);
      }

      // Имя и ответ становятся видимы одновременно. Проверяем временное
      // название под той же блокировкой, что и ручное переименование.
      const title = final.generatedTitle;
      const useTitle = title && !current.manualTitle && !current.taskId
        && (!current.title || current.title === title.provisional);

      return {
        chat: {
          ...current,
          messages,
          ...(useTitle ? { title: title.text, autoTitle: title.text } : {}),
          ...(final.role === 'assistant' && !final.stopped && !final.interruptedBy
            ? { unread: true } : {}),
        },
        at,
      };
    });
  }

  /**
   * Server-owned составная правка под той же очередью чата: переходы рабочей папки
   * и служебные заметки, которым нужны одновременно поля и запись ленты.
   * Единственный способ менять запись в обход типизированных append-ов.
   */
  mutateChat(
    chatId: ChatId,
    update: (current: StoredChat, exists: boolean) => Partial<StoredChat> | null,
    { keepOrder = false, metadataOnly = false } = {},
  ): Promise<AppendReceipt> {
    return this.mutate(chatId, (current, entry) => {
      const patch = update(current, !!entry);

      if (!patch) {
        return null;
      }

      return {
        chat: { ...current, ...patch } as StoredChat,
        // Прочтение, закрепление и редактирование черновика не меняют дату
        // последней реплики и место чата на границе страниц каталога.
        at: keepOrder && current.updatedAt ? current.updatedAt : this.now(),
      };
    }, metadataOnly);
  }

  /**
   * Server-owned метаданные: сессия, папка, контекст, семя, заголовок, view-поля.
   * `usage` суммируется (сюда сливает буфер), остальные поля замещаются.
   */
  patchMeta(chatId: ChatId, patch: MetaPatch): Promise<AppendReceipt> {
    return this.mutate(chatId, (current, entry) => {
      const next: Record<string, unknown> = { ...current };

      if (patch.usage) {
        next.usage = addUsage(entry?.chat.usage as UsageSnapshot | undefined, patch.usage);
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

      return {
        chat: next as StoredChat,
        at: this.now(),
      };
    }, true);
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

  /**
   * Атомарная мутация ленты под очередью чата: читает свежий файл, применяет build,
   * пишет только при реальном отличии результата (revision+1) и объявляет `changed`.
   */
  private async mutate(
    chatId: ChatId,
    build: (current: StoredChat, entry: EntrySnapshot | null) => BuildResult,
    metadataOnly = false,
  ): Promise<AppendReceipt> {
    if (!isChatId(chatId)) {
      throw new ChatHistoryError('bad_chat_id', 'Недопустимый идентификатор чата.', { statusCode: 400 });
    }

    return this.store.withChatLock(chatId, async () => {
      const entry: EntrySnapshot | null = metadataOnly
        ? await this.store.readForMetadata(chatId)
        : await this.store.readEntry(chatId);

      // Tombstone удалённого разговора запрещает воскрешение любой новой записью.
      if (!entry && await this.store.isDeletedChat(chatId)) {
        throw new ChatHistoryError('chat_deleted', 'Чат удалён.', { statusCode: 409 });
      }

      const current: StoredChat = entry?.chat || { id: chatId } as StoredChat;
      const prepared = build(current, entry);

      if (!prepared) {
        return this.receipt(entry);
      }

      const next: StoredChat = {
        ...prepared.chat,
        id: chatId,
        updatedAt: prepared.at || this.now(),
      };
      const revision = Number(entry?.chat.revision || 0);

      if (!entry) {
        await this.store.ensureDir();

        // Новый чат получает схему и поверхность по умолчанию того же слоя, что saveOne.
        next.createdAt ||= next.updatedAt;
        next.messages ||= [];
        next.schema = CHAT_SCHEMA;
        next.surface = this.store.defaultSurface;
        next.revision = revision + 1;
      } else {
        next.revision = revision;
      }

      if (entry?.rawMessages && next.messages !== entry.chat.messages) {
        throw new Error('Обновление метаданных не может заменить сообщения');
      }

      const serialized = await serializeHistoryChat(next, entry?.rawMessages);

      if (entry && serialized.matches(entry.json)) {
        return this.receipt(entry);
      }

      const json = await serialized.forWrite(revision + 1);
      const target = entry?.path || this.store.fileOf(next);

      next.revision = revision + 1;
      await this.store.writeAtomic(target, json, false, next);

      const version = this.store.versionOf(json);
      const at = next.updatedAt || this.now();
      const head = projectWebChatHead(next, version);

      this.emit({
        id: chatId,
        // Срез текста для превью иначе может удерживать весь исходный JSON.
        head: entry?.rawMessages ? structuredClone(head) : head,
        version,
        at,
      });

      return {
        revision: revision + 1,
        version,
        at,
        ...(prepared.provisionalTitle !== undefined ? { provisionalTitle: prepared.provisionalTitle } : {}),
      };
    });
  }

  /** Подтверждение без записи: текущие версия и отметка файла (для idempotent-повторов). */
  private receipt(entry: EntrySnapshot | null): AppendReceipt {
    return {
      revision: Number(entry?.chat.revision || 0),
      version: entry ? this.store.versionOf(entry.json) : '',
      at: Number(entry?.chat.updatedAt || this.now()),
    };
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
