import { randomUUID } from 'node:crypto';

import type { WebChatHead } from '../../../../shared/chat/chatListProjection.ts';
import type { BoardTask } from '../trackers/taskDiscussion.ts';
import { isChatSpeed } from '../../../../shared/chat/chatSpeed.ts';
import type { ChatSpeed } from '../../../../shared/chat/chatSpeed.ts';
import { normalizeChatWorkdir, normalizeRecentWorkdirs } from '../../../../shared/chat/chatWorkdir.ts';
import { FACTORY_TASK_ID } from '../../../../shared/runtime/factoryOwnership.ts';
import { trimmedText } from '../../../../shared/lib/text.ts';
import { ChatHistoryError } from './historyError.ts';
import type { WorkdirState } from './workdirTransition.ts';
import type { Recipient, RecipientCursor } from './storage/heads.ts';
import { connect } from './storage/connection.ts';
import type { HistoryCommands, HistoryOperation, Mutation } from './storage/contract.ts';
import { isChatId } from './storage/identity.ts';
import { legacySessionState, normalizedChat } from './storage/settings.ts';
import type { ModelRegistry } from './modelRef.ts';
import {
  CHAT_SCHEMA,
  CHAT_SURFACES,
  migrateChatModelRecord,
  migrateDefaultModel,
  normalizeModelRef,
} from './modelRef.ts';

export { ChatHistoryError } from './historyError.ts';
export { isChatId } from './storage/identity.ts';
export { needsChatWorkdirRecovery } from './storage/projections.ts';

export const WORKDIR_MEMORY_KEYS = [
  'sessionId', 'pendingSeed', 'contextTokens', 'contextWindow', 'contextMetric',
  'contextIsEstimate', 'totalInputTokens', 'cachedInputTokens', 'contextCache', 'compactedAt',
];

const COMPANION_PURPOSE = 'companion';
export const ROUTE_CHAT_PURPOSE = 'route-editor';
const ROUTE_CHAT_KEY = /^route-editor:([a-z0-9][a-z0-9_-]{0,40})$/u;

/**
 * Сообщение ленты: постоянные id (turnId, assistantMessageId) задаёт серверный автор.
 */
export interface ChatMessage {
  role?: string;
  text?: unknown;
  [field: string]: unknown;
}

// Запись чата: лента + server-owned поля состояния.
export interface ChatRecord {
  messages?: ChatMessage[];
  updatedAt?: number;
  createdAt?: number;
  title?: string;
  autoTitle?: string;
  manualTitle?: boolean;
  [field: string]: unknown;
}

// Запись чата на диске.
export interface StoredChat extends ChatRecord {
  historyClearId?: string;
  speed?: ChatSpeed | null;
  id?: string;
  purpose?: string;
  taskId?: string | null;
  boardTask?: BoardTask;
  logicalIdentity?: string;
  revision?: number;
  archived?: boolean;
  pinned?: boolean;
  surface?: string;
  sessionId?: string | null;
  workdirState?: WorkdirState;
  windowsWorkspace?: true;
  sessionBindingState?: { state?: string; reason?: string };
  model?: unknown;
  modelRef?: unknown;
  modelRefState?: unknown;
}

// Шапка чата для лёгких списков: поля строки списка без сообщений и состояния хода.
export type ChatHead = Pick<
  StoredChat,
  | 'id'
  | 'title'
  | 'purpose'
  | 'taskId'
  | 'boardTask'
  | 'logicalIdentity'
  | 'model'
  | 'modelRef'
  | 'unread'
  | 'archived'
  | 'createdAt'
  | 'updatedAt'
> & { preview: string };

// Итог серверной записи одного чата.
export interface SaveResult {
  written: boolean;
  chat?: StoredChat;
}

// Итог ensureByPurpose. `restored` здесь означает «поднят из архива», а не число
// восстановленных слиянием сообщений, поэтому тип отдельный от SaveResult.
export interface EnsuredChat {
  chat?: StoredChat;
  created: boolean;
  restored: boolean;
  written: boolean;
  dropped?: number;
  stale?: boolean;
}

// Мета истории: активный чат и дефолты новых чатов.
export interface ChatMeta {
  activeId?: string | null;
  defModel?: unknown;
  defModelRef?: unknown;
  defModelRefState?: unknown;
  defEffort?: unknown;
  defMode?: unknown;
  defWorkdir?: unknown;
  recentWorkdirs?: unknown;
  schema?: number;
}

// Журнал сервера в том минимуме, который использует хранилище.
interface HistoryLog {
  warn?: (fields: Record<string, unknown>, message: string) => void;
}


export function normalizeCompanionTaskId(value: unknown): string | null {
  if (value == null) return null;
  const taskId = typeof value === 'number' && Number.isSafeInteger(value)
    ? String(value)
    : value;

  if (typeof taskId !== 'string' || !FACTORY_TASK_ID.test(taskId)) {
    throw new ChatHistoryError(
      'bad_companion_task_id',
      'Нужен канонический положительный номер задачи.',
      { statusCode: 400 },
    );
  }
  return taskId;
}

export function companionLogicalIdentity(taskId: unknown = null): string {
  const canonical = normalizeCompanionTaskId(taskId);
  return canonical ? `companion:task:${canonical}` : 'companion:global';
}

// Логическая идентичность companion-чата: валидна ли она и чему равна.
interface CompanionIdentity {
  valid: boolean;
  taskId: string | null;
  key: string;
}

function companionIdentity(chat: StoredChat | null | undefined): CompanionIdentity | null {
  if (chat?.purpose !== COMPANION_PURPOSE) return null;
  let taskId: string | null;
  try { taskId = normalizeCompanionTaskId(chat.taskId); }
  catch { return { valid: false, taskId: chat.taskId ?? null, key: '' }; }
  const key = companionLogicalIdentity(taskId);
  return { valid: chat.logicalIdentity === key, taskId, key };
}

/**
 * Извлекает профиль из защищённой логической идентичности маршрутов.
 * Чат с задачей или повреждённой идентичностью не получает профильную область.
 */
export function routeChatProfile(chat: StoredChat | null | undefined): string | null {
  if (chat?.purpose !== ROUTE_CHAT_PURPOSE || chat.taskId || !chat.logicalIdentity) {
    return null;
  }

  return ROUTE_CHAT_KEY.exec(chat.logicalIdentity)?.[1] ?? null;
}

/**
 * Оба назначения используют одну блокировку, снимок истории и проверку перепривязки.
 * Идентичность маршрутов хранит ID профиля в существующем ключе записи.
 */
function ownedIdentity(chat: StoredChat | null | undefined) {
  if (chat?.purpose === ROUTE_CHAT_PURPOSE) {
    return {
      valid: Boolean(routeChatProfile(chat)),
      taskId: null,
      key: chat.logicalIdentity ?? '',
    };
  }

  return companionIdentity(chat);
}

function conflictView(chat: StoredChat | null | undefined) {
  return {
    id: String(chat?.id || ''),
    title: String(chat?.title || ''),
    archived: !!chat?.archived,
    createdAt: chat?.createdAt || null,
    updatedAt: chat?.updatedAt || null,
  };
}

function identityConflict(conflicts: StoredChat[] = []): ChatHistoryError {
  return new ChatHistoryError(
    'companion_chat_conflict',
    'Найдено несколько или повреждённых companion-чатов с одной logical identity.',
    { conflicts: conflicts.map(conflictView) },
  );
}

function rebindError(): ChatHistoryError {
  return new ChatHistoryError(
    'chat_identity_rebind',
    'Обычный save не может создать или изменить server-owned identity чата.',
  );
}

function stableJson(value: unknown): string {
  return JSON.stringify(value);
}

export class ChatHistoryStore {
  readonly dir: string;

  readonly log: HistoryLog | null;

  readonly registryProvider: () => Promise<ModelRegistry>;

  readonly defaultSurface: string;

  readonly now: () => number;

  private isProjectDeleted: (id: string) => boolean;
  private guardNewChat: <T>(commit: () => Promise<T>, record?: StoredChat) => Promise<T>;
  private readonly catalogTaskProject: (id: string) => Promise<string | null>;
  private connection?: ReturnType<typeof connect>;
  private closed = false;
  private migration?: Promise<{ changed: boolean }>;
  private migrationRegistry?: Promise<ModelRegistry>;
  private webPrepared = false;

  constructor({
    chatsDir,
    isProjectDeleted = () => false,
    guardNewChat = (commit) => commit(),
    log = null,
    registryProvider = async () => ({}),
    defaultSurface = 'chats',
    catalogTaskProject = async () => null,
    now = () => Date.now(),
  }: {
    chatsDir: string;
    isProjectDeleted?: (id: string) => boolean;
    guardNewChat?: <T>(commit: () => Promise<T>, record?: StoredChat) => Promise<T>;
    // Совместимость с прежними регистраторами. Импорт общего chats.json
    // был удалён до внедрения SQLite, настройка не меняет источник ленты.
    legacyPath?: string;
    log?: HistoryLog | null;
    registryProvider?: () => Promise<ModelRegistry>;
    defaultSurface?: string;
    catalogTaskProject?: (id: string) => Promise<string | null>;
    now?: () => number;
  }) {
    this.dir = chatsDir;
    this.isProjectDeleted = isProjectDeleted;
    this.guardNewChat = guardNewChat;
    this.log = log;
    this.registryProvider = registryProvider;
    this.catalogTaskProject = catalogTaskProject;
    this.defaultSurface = CHAT_SURFACES.has(defaultSurface) ? defaultSurface : 'embedded';
    this.now = now;
  }

  /**
   * Только регистрация сервера запрашивает исключительное владение журналами.
   * Фасады проектных служб используют тот же клиент и очереди данного каталога.
   */
  async open(service = false) {
    if (this.closed) {
      throw new ChatHistoryError('history_closed', 'Хранилище истории закрыто.');
    }

    this.connection ??= connect(this.dir, service).catch((error) => {
      this.connection = undefined;

      throw error;
    });

    return this.connection;
  }

  async closeCatalog() {
    this.closed = true;
    await (await this.connection)?.release();
  }

  async ensureDir() {
    await this.open();
  }

  /**
   * Все обращения проходят типизированную границу. Дисковые операции,
   * проверка состояния и нормализация данных исполняются в рабочем потоке.
   */
  async request<K extends HistoryOperation>(name: K, input: HistoryCommands[K][0]) {
    const { client } = await this.open();

    return client.call(name, input);
  }

  async commit(id: string, change: Mutation, now = this.now()) {
    return this.request('write', {
      id,
      change,
      now,
      surface: this.defaultSurface,
    });
  }

  async readEntry(id: unknown) {
    return isChatId(id) ? this.request('snapshot', id) : null;
  }

  async readMetadata(id: unknown) {
    return (await this.readEntry(id))?.chat ?? null;
  }

  async readWindow(id: string, before = '', limit = 40) {
    return isChatId(id) ? this.request('page', {
      id,
      before,
      limit,
    }) : null;
  }

  async clientPage(id: string, before = '', limit?: number) {
    return isChatId(id) ? this.request('page', {
      id,
      before,
      limit,
      web: true,
    }) : null;
  }

  /**
   * Устаревший внутренний вызов только для небольших лент. Публичный GET
   * проходит через clientPage, служебные операции используют readMetadata.
   */
  async peek(id: unknown): Promise<StoredChat | null> {
    return isChatId(id) ? (await this.request('page', { id }))?.chat ?? null : null;
  }

  async readOne(id: unknown) {
    await this.prepareWeb();

    return this.peek(id);
  }

  async storedChatIds() {
    return this.request('ids', undefined);
  }

  async heads() {
    await this.prepareWeb();

    const heads = await this.request('heads', undefined);

    return heads.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  }

  /**
   * Только получатели вкладок, от свежих к старым. Проверка доверенных
   * проектов может отвергнуть часть порции и запросить следующую.
   */
  async *browserRecipients(): AsyncGenerator<Recipient> {
    await this.prepareWeb();

    let cursor: RecipientCursor | undefined;

    for (;;) {
      const rows = await this.request('recipients', cursor);

      if (!rows.length) {
        return;
      }

      yield* rows;

      const { id, created } = rows.at(-1)!;

      cursor = { id, created };
    }
  }

  async worktreeChats(roots: string[]) {
    await this.prepareWeb();

    return this.request('worktrees', roots);
  }

  async workdirRecoveryIds() {
    await this.prepareWeb();

    return this.request('recovery', undefined);
  }

  /**
   * Нормализация моделей не участвует в физическом переносе архива.
   * Между транзакциями доступны точечные чтения уже готовых карточек.
   */
  async migrateSchema() {
    this.migrationRegistry = this.registry();

    const registry = await this.migrationRegistry;
    const compact = Object.fromEntries(Object.entries(registry).map(([provider, models]) => [
      provider,
      (models || []).map((model) => ({
        id: model?.id,
        family: model?.family,
        tier: model?.tier,
        extra: model?.extra,
        aliases: model?.aliases,
        modelRefAliases: model?.modelRefAliases,
      })),
    ]));
    let after = '';
    let changed = false;

    do {
      const result = await this.request('normalize', {
        registry: compact,
        surface: this.defaultSurface,
        after,
      });

      changed ||= result.changed;
      after = result.next;
    } while (after);

    this.webPrepared = true;

    return { changed };
  }

  ensureMigrated() {
    this.migration ??= this.migrateSchema().catch((error) => {
      this.migration = undefined;

      throw error;
    });

    return this.migration;
  }

  async prepareWeb() {
    await this.ensureMigrated();
  }

  /**
   * Уже нормализованная запись доступна во время подготовки каталога.
   * Неподготовленная дожидается подтверждённой версии в базе.
   */
  async webEntry(id: string) {
    if (!this.webPrepared && this.migrationRegistry) {
      const entry = await this.readEntry(id);

      if (entry) {
        const hasModel = normalizeModelRef(entry.chat.modelRef) || trimmedText(entry.chat.model);
        const registry = hasModel ? await this.migrationRegistry : {};

        if (!normalizedChat(entry.chat, registry, this.defaultSurface)) {
          return entry;
        }
      }
    }

    await this.prepareWeb();

    return this.readEntry(id);
  }

  /**
   * Производная принадлежность использует только проверенный task scope.
   * Ошибка/отсутствие trusted проекта сохраняют явный выбор папки разговора.
   */
  async catalogHead(head: WebChatHead): Promise<WebChatHead> {
    const task = this.catalogTaskId(head);
    const project = task ? await this.catalogTaskProject(task) : null;

    return { ...head, catalogProjectId: project || head.catalogProjectId || null };
  }

  private catalogTaskId(head: WebChatHead): string {
    const task = String(head.taskId ?? '');

    return FACTORY_TASK_ID.test(task) ? task : '';
  }

  async readHead(id: string) {
    if (!isChatId(id)) {
      return null;
    }

    await this.prepareWeb();

    return this.request('head', id);
  }

  async webHead(id: string): Promise<WebChatHead | null> {
    const entry = await this.webEntry(id);

    return entry ? this.catalogHead(entry.head) : null;
  }

  async webCatalog(): Promise<WebChatHead[]> {
    await this.prepareWeb();

    return this.request('webHeads', undefined);
  }

  async webHeads(): Promise<WebChatHead[]> {
    return this.catalogHeads(await this.webCatalog());
  }

  /**
   * Текущий task scope читается один раз на задачу и максимум четырьмя workers.
   * Версия карточки остаётся прежней: производная метка не является CAS истории.
   */
  async catalogHeads(heads: WebChatHead[]): Promise<WebChatHead[]> {
    const tasks = [...new Set(heads.map((head) => this.catalogTaskId(head)).filter(Boolean))];

    if (!tasks.length) {
      return heads;
    }

    const projects = await this.taskProjects(tasks);

    return heads.map((head) => ({
      ...head,
      catalogProjectId: projects.get(this.catalogTaskId(head)) || head.catalogProjectId || null,
    }));
  }

  /**
   * Только канонический id может быть основанием для запроса доверенного
   * проекта. Число одновременных обращений к фабрике ограничено и для фильтра.
   */
  async taskProjects(tasks: string[]) {
    const projects = new Map<string, string | null>();
    let next = 0;

    await Promise.all(Array.from({ length: Math.min(4, tasks.length) }, async () => {
      while (next < tasks.length) {
        const task = tasks[next++]!;

        const valid = FACTORY_TASK_ID.test(task);

        projects.set(task, valid ? await this.catalogTaskProject(task) : null);
      }
    }));

    return projects;
  }

  async searchWeb(query: string, archived: boolean) {
    await this.prepareWeb();

    return this.request('search', { query, archived });
  }

  async registry(): Promise<ModelRegistry> {
    try { return (await this.registryProvider()) || {}; }
    catch (error) {
      this.log?.warn?.(
        { err: (error as Error).message },
        'реестр моделей недоступен для миграции чатов',
      );
      return {};
    }
  }

  async readMetaRaw() {
    return this.request('meta', undefined);
  }

  /**
   * Служебное создание и импорт явно переданной ленты. Прежняя защита
   * от перепривязки и подмены рабочей папки применяется под очередью чата.
   */
  async saveOne(
    chat: StoredChat | null | undefined,
    archived = false,
    { serverIdentity = '' }: { serverIdentity?: string } = {},
  ): Promise<SaveResult> {
    if (!chat?.id) {
      return { written: false };
    }

    const incoming = chat;

    await this.ensureMigrated();

    return this.withChatLock(incoming.id!, async () => {
      await this.ensureDir();

      const prev = await this.readEntry(incoming.id);
      const incomingId = String(incoming.id);

      if (!prev && await this.isDeletedChat(incomingId)) {
        throw new ChatHistoryError('chat_deleted', 'Чат удалён.', { statusCode: 409 });
      }

      const chat: StoredChat = { ...incoming, archived: !!archived };
      const choice = normalizeChatWorkdir(chat.workdir);
      const registry = await this.registry();

      delete chat.historyWindow;
      delete chat.windowRefs;
      delete chat.clearHistory;

      if (Object.hasOwn(chat, 'speed') && !isChatSpeed(chat.speed)) {
        throw new ChatHistoryError('bad_chat_speed', 'Некорректная скорость чата.', { statusCode: 400 });
      }
      if (Object.hasOwn(chat, 'workdir') && !choice) {
        throw new ChatHistoryError('bad_workdir', 'Выбор папки повреждён.', { statusCode: 400 });
      }

      chat.workdir = prev
        ? (Object.hasOwn(prev.chat, 'workdir') ? prev.chat.workdir : { kind: 'grigdesk' })
        : choice;

      const previousIdentity = ownedIdentity(prev?.chat);
      const declaresIdentity = chat.purpose === COMPANION_PURPOSE
        || chat.purpose === ROUTE_CHAT_PURPOSE
        || Object.hasOwn(chat, 'logicalIdentity');
      let identity = previousIdentity;

      if (serverIdentity) {
        identity = ownedIdentity(chat);

        if (!identity?.valid || identity.key !== serverIdentity) {
          throw rebindError();
        }
      } else if (prev && previousIdentity) {
        if (!previousIdentity.valid) {
          throw identityConflict([prev.chat]);
        }
        if ((Object.hasOwn(chat, 'purpose') && chat.purpose !== prev.chat.purpose)
          || (Object.hasOwn(chat, 'logicalIdentity') && chat.logicalIdentity !== previousIdentity.key)) {
          throw rebindError();
        }
      } else if (declaresIdentity) {
        throw rebindError();
      }
      if (identity && choice?.kind !== 'grigdesk') {
        throw new ChatHistoryError('workdir_change_required', 'Рабочая папка принадлежит назначению чата.');
      }
      if (identity) {
        chat.purpose = serverIdentity ? chat.purpose : prev?.chat.purpose;
        chat.taskId = identity.taskId;
        chat.logicalIdentity = identity.key;
      }

      const surface = CHAT_SURFACES.has(String(prev?.chat?.surface))
        ? String(prev?.chat?.surface)
        : this.defaultSurface;
      const prepared = migrateChatModelRecord(chat, registry, { surface }).chat as StoredChat;
      const currentRevision = Number.isSafeInteger(prev?.chat?.revision)
        ? Number(prev?.chat?.revision)
        : 0;
      const c: StoredChat = {
        ...prepared,
        schema: CHAT_SCHEMA,
        surface,
        sessionBindingState: legacySessionState(prev?.chat || prepared),
        archived: !!archived,
        revision: currentRevision,
      };

      // Маркеры исполнения принадлежат серверу и не сбрасываются служебной перезаписью.
      if (prev?.chat.executionRunId !== undefined) {
        c.executionRunId = prev.chat.executionRunId;
      }

      c.createdAt = c.createdAt || c.updatedAt || Date.now();

      const result = await this.commit(incomingId, {
        type: 'replace',
        base: prev?.version || '',
        chat: c,
      });

      c.revision = result.receipt.revision;

      return { written: !!result.head, chat: c };
    });
  }

  /**
   * Асинхронный сброс сессии выполняется под очередью, вне транзакции.
   * Отметка перехода и смена метаданных затем публикуются одновременно.
   */
  async patchExecution(
    id: string,
    patch: (chat: StoredChat, conversation: boolean) => Partial<StoredChat> | Promise<Partial<StoredChat>>,
    options: { durable?: boolean; skipUnchanged?: boolean } = {},
  ): Promise<StoredChat> {
    await this.prepareWeb();

    return this.withChatLock(id, async () => {
      const entry = await this.readEntry(id);

      if (!entry) {
        throw new ChatHistoryError('unknown_chat', 'Чат не найден.', { statusCode: 404 });
      }

      const { historyNote, ...fields } = await patch(entry.chat, entry.hints.conversation);
      const result = await this.commit(id, {
        type: 'edit',
        base: entry.version,
        patch: fields,
        note: historyNote as ChatMessage | undefined,
        preserveDate: true,
        force: !options.skipUnchanged,
      });

      return {
        ...entry.chat,
        ...fields,
        revision: result.receipt.revision,
      };
    });
  }

  async withChatLock<Value>(id: string, fn: () => Promise<Value>): Promise<Value> {
    return (await this.open()).ordered('chat:' + id, fn);
  }

  async withNewChatGuard<T>(commit: () => Promise<T>, record?: StoredChat): Promise<T> {
    return this.guardNewChat(commit, record);
  }

  async withLogicalLock<Value>(key: string, fn: () => Promise<Value>): Promise<Value> {
    return (await this.open()).ordered('scope:' + key, fn);
  }

  /**
   * Атомарно найти, создать или восстановить обычный chat record по server-owned
   * purpose и области задачи или профиля.
   */
  async ensureByPurpose({ purpose, taskId = null, profile }: {
    purpose?: string;
    taskId?: unknown;
    profile?: string;
  } = {}): Promise<EnsuredChat> {
    if (purpose !== COMPANION_PURPOSE && purpose !== ROUTE_CHAT_PURPOSE) {
      throw new ChatHistoryError(
        'bad_chat_purpose',
        'Неизвестное назначение чата.',
        { statusCode: 400 },
      );
    }

    const routeEditor = purpose === ROUTE_CHAT_PURPOSE;
    const canonicalTaskId = routeEditor ? null : normalizeCompanionTaskId(taskId);
    const key = routeEditor ? `route-editor:${profile ?? ''}` : companionLogicalIdentity(canonicalTaskId);

    if (routeEditor && (taskId !== null || !ROUTE_CHAT_KEY.test(key))) {
      throw rebindError();
    }

    await this.ensureMigrated();

    return this.withLogicalLock<EnsuredChat>(key, async () => {
      await this.ensureDir();

      const matching = await this.request('scope', {
        purpose,
        key,
        task: canonicalTaskId,
      });
      const candidates = matching.filter((candidate) => {
        if (candidate.logicalIdentity === key) {
          return true;
        }

        try {
          return !routeEditor && normalizeCompanionTaskId(candidate.taskId) === canonicalTaskId;
        } catch {
          return false;
        }
      });

      if (candidates.length > 1) {
        throw identityConflict(candidates);
      }

      const candidate = candidates[0];

      if (candidate?.id) {
        const id = candidate.id;

        return this.withChatLock(id, async () => {
          const entry = await this.readEntry(id);
          const current = entry?.chat;
          const identity = ownedIdentity(current);

          if (!entry || !current || current.purpose !== purpose || !identity?.valid || identity.key !== key) {
            throw identityConflict(candidates);
          }
          if (!current.archived) {
            return { chat: current, created: false, restored: false, written: false };
          }

          const { receipt } = await this.commit(id, {
            type: 'edit',
            base: entry.version,
            patch: { archived: false },
            preserveDate: true,
          });

          return {
            chat: {
              ...current,
              archived: false,
              revision: receipt.revision,
            },
            created: false,
            restored: true,
            written: true,
          };
        });
      }

      const at = this.now();
      const saved = await this.saveOne({
        id: randomUUID(),
        title: routeEditor ? `Маршруты · ${profile}`
          : canonicalTaskId ? `Компаньон · задача #${canonicalTaskId}` : 'Компаньон',
        purpose,
        speed: 'standard',
        taskId: canonicalTaskId,
        logicalIdentity: key,
        messages: [],
        createdAt: at,
        updatedAt: at,
      }, false, { serverIdentity: key });
      return {
        ...saved,
        chat: saved.chat,
        created: true,
        restored: false,
      };
    });
  }

  async isDeletedChat(id: string) {
    return isChatId(id) && this.request('deleted', id);
  }

  /**
   * Порядок блокировок совпадает с ensure. Проверка, памятка и отключение
   * текущей ленты происходят внутри одной транзакции в рабочем потоке.
   */
  async remove(id: unknown): Promise<boolean> {
    if (!isChatId(id)) {
      return false;
    }

    const initial = await this.readHead(id);
    const identity = ownedIdentity(initial);
    const remove = () => this.withChatLock(id, () => this.request('remove', { id, at: this.now() }));

    return identity?.valid ? this.withLogicalLock(identity.key, remove) : remove();
  }

  /**
   * Мета (активный чат и дефолты новых чатов) — отдельно от чатов, поэтому переключение
   * вкладки не тащит за собой переписку. Пишем слиянием: частичное обновление не должно
   * стирать соседние поля.
   */
  async saveMeta(meta: ChatMeta | null | undefined): Promise<ChatMeta> {
    await this.ensureMigrated();
    await this.ensureDir();

    return this.withMetaLock(async () => {
      const prev = await this.readMetaRaw();
      const next: Record<string, unknown> = { ...prev };
      const source = (meta ?? {}) as Record<string, unknown>;

      const metaKeys = [
        'activeId', 'defModel', 'defModelRef', 'defEffort', 'defMode', 'defWorkdir', 'recentWorkdirs',
      ];

      for (const k of metaKeys) {
        if (source[k] !== undefined) next[k] = source[k];
      }

      if (source.defWorkdir !== undefined) {
        const workdir = normalizeChatWorkdir(source.defWorkdir);

        if (!workdir) {
          throw new ChatHistoryError('bad_workdir', 'Папка по умолчанию повреждена.', { statusCode: 400 });
        }

        next.defWorkdir = workdir;
      }

      next.recentWorkdirs = normalizeRecentWorkdirs(next.recentWorkdirs);

      this.filterDeletedPreferences(next);

      const migrated = migrateDefaultModel(next, await this.registry()).meta;
      migrated.schema = CHAT_SCHEMA;
      await this.request('saveMeta', migrated);
      return migrated;
    });
  }

  /**
   * Очередь меты согласует очистку со старым PUT без захвата разговоров.
   * Отказ записи не отравляет последующие сохранения и повтор удаления.
   */
  private async withMetaLock<T>(operation: () => Promise<T>): Promise<T> {
    return (await this.open()).ordered('settings', operation);
  }

  /**
   * Новые defaults и recents не восстанавливают удалённую регистрацию.
   * Существующие разговоры и их рабочие папки здесь не изменяются.
   */
  private filterDeletedPreferences(meta: ChatMeta, removed?: string): void {
    const deleted = (value: unknown) => {
      const choice = normalizeChatWorkdir(value);

      return choice?.kind === 'project'
        && (choice.projectId === removed || this.isProjectDeleted(choice.projectId));
    };

    if (deleted(meta.defWorkdir)) {
      meta.defWorkdir = { kind: 'grigdesk' };
    }

    meta.recentWorkdirs = normalizeRecentWorkdirs(meta.recentWorkdirs).filter((item) => !deleted(item));
  }

  /**
   * Повреждённые настройки запрещают финал. Поздние PUT ожидают конца
   * той же очереди, даже если пришли через другой фасад.
   */
  async withProjectPreferencesRemoved(id: string, finalize: () => void): Promise<void> {
    await this.prepareWeb();
    await this.withMetaLock(async () => {
      const meta = await this.readMetaRaw();

      if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
        throw new Error('Повреждены настройки чатов.');
      }

      const before = stableJson(meta);

      this.filterDeletedPreferences(meta, id);

      if (stableJson(meta) !== before) {
        await this.request('saveMeta', meta);
      }

      finalize();
    });
  }

}
