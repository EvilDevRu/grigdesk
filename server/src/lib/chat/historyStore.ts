import { ChatHistoryError } from './historyError.ts';

export { ChatHistoryError } from './historyError.ts';

import type { ChatWindowBase } from '../../../../shared/chat/chatPaging.ts';
import { inflateHistoryWindow } from './historyWindow.ts';

// Хранилище истории чатов: папка chats/ в корне проекта.
// Каждый чат — свой файл chats/YYYY-MM/<id>.json (месяц СОЗДАНИЯ чата, файл не переезжает),
// мета (активный чат, дефолты модели/усилия) — chats/meta.json. Битый файл одного чата
// не валит остальную историю: он пропускается с предупреждением.
import { isChatSpeed } from '../../../../shared/chat/chatSpeed.ts';
import type { ChatSpeed } from '../../../../shared/chat/chatSpeed.ts';
import { isUtf8 } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual } from 'node:util';
import { projectWebChatHead, chatSearchSnippet } from '../../../../shared/chat/chatListProjection.ts';
import type { WebChatHead } from '../../../../shared/chat/chatListProjection.ts';
import { isChatTaskTitlePlaceholder } from '../../../../shared/chat/chatTaskTitle.ts';
import { canonicalJson } from '../../../../shared/lib/canonicalJson.ts';
import { trimmedText } from '../../../../shared/lib/text.ts';
import { sha256 } from '../../../../shared/node/hash.ts';
import { CHAT_MONTH_PATTERN, ChatCatalogCache, ChatCatalogChanges, sameFileStat } from './catalogCache.ts';
import type { CatalogHead, SearchText } from './catalogCache.ts';
import { chatPreview } from './chatPreview.ts';
import { writeDurableFile } from '../durableFile.ts';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { normalizeChatWorkdir, normalizeRecentWorkdirs, sameChatWorkdir }
  from '../../../../shared/chat/chatWorkdir.ts';
import type { WorkdirState } from './workdirTransition.ts';

import { mergeChat } from './mergeChat.ts';
import type { ChatRecord } from './mergeChat.ts';
import { mergeTurnJournalCopies, messageKey, turnJournalMessageKey }
  from '../../../../shared/chat/chatMessageIdentity.ts';
import { historyStepReuseAck, restoreHistorySteps } from './historyStepReuse.ts';
import { serializeHistoryChat } from './historySerialization.ts';
import type { HistoryStepReuseAck } from '../../../../shared/chat/chatHistoryStepReuse.ts';
import type { ModelRegistry } from './modelRef.ts';
import {
  CHAT_SCHEMA,
  CHAT_SURFACES,
  migrateChatModelRecord,
  migrateDefaultModel,
  normalizeModelRef,
} from './modelRef.ts';

const SERVER_CHAT_KEYS = new Set([
  'schema', 'surface', 'revision', 'modelRefState', 'sessionBindingState',
  'logicalIdentity', 'workdirState', 'catalogProjectId', 'pinned',
  'executionRunId', 'mobileHistoryAppliedAt', 'mobileHistoryEpoch',
  // Binding не должен оказаться в chat JSON даже под выдуманным клиентом именем.
  'binding', 'bindingGeneration', 'sessionBinding',
]);

export const WORKDIR_MEMORY_KEYS = [
  'sessionId', 'pendingSeed', 'contextTokens', 'contextWindow', 'contextMetric',
  'contextIsEstimate', 'totalInputTokens', 'cachedInputTokens', 'contextCache', 'compactedAt',
];

const COMPANION_PURPOSE = 'companion';
export const ROUTE_CHAT_PURPOSE = 'route-editor';
const ROUTE_CHAT_KEY = /^route-editor:([a-z0-9][a-z0-9_-]{0,40})$/u;
const COMPANION_TASK_RE = /^[1-9][0-9]{0,18}$/;

// Памятки об удалённых чатах живут в chats/deleted.json и переживают рестарт
// процесса: без них страховочный снимок спящего телефона воскресал стёртый на
// другом устройстве разговор — saveOne без прежнего файла просто создавал его заново.
const TOMBSTONES_FILE = 'deleted.json';
const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const TOMBSTONE_MAX = 2000;

// Запись чата на диске. Форма открытая: клиент владеет своими полями, сервер —
// перечисленными в SERVER_CHAT_KEYS.
export interface StoredChat extends ChatRecord {
  speed?: ChatSpeed | null;
  id?: string;
  purpose?: string;
  taskId?: string | null;
  logicalIdentity?: string;
  revision?: number;
  archived?: boolean;
  pinned?: boolean;
  surface?: string;
  sessionId?: string | null;
  workdirState?: WorkdirState;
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
  | 'logicalIdentity'
  | 'model'
  | 'modelRef'
  | 'unread'
  | 'archived'
  | 'createdAt'
  | 'updatedAt'
> & { preview: string };

// Файл чата вместе с исходными байтами: они нужны сравнению и переносу.
export interface ChatEntry {
  path: string;
  chat: StoredChat;
  json: string;
}

// Итог сохранения одного чата.
export interface SaveResult {
  written: boolean;
  restored: number;
  dropped: number;
  stale?: boolean;
  chat?: StoredChat;
  stepReuseAck?: HistoryStepReuseAck;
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
  if (typeof taskId !== 'string' || !COMPANION_TASK_RE.test(taskId)) {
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

/**
 * Клиентское представление не получает серверные identity и durable receipt.
 * Сохранение старого окна сравнивается только с разрешёнными клиенту полями.
 */
function clientChat(value: StoredChat | null | undefined): StoredChat {
  const next: StoredChat = { ...(value || {}) };

  for (const key of SERVER_CHAT_KEYS) {
    delete next[key];
  }

  if (Array.isArray(next.messages)) {
    next.messages = next.messages.map((message) => {
      const { mobileId: _mobileId, ...clientMessage } = message;

      return clientMessage;
    });
  }

  return next;
}

/**
 * Серверные receipt и блоки перекрывают копию окна с тем же устойчивым id.
 * Повтор журнала может захватить невидимый префикс окна. Убираем копии после
 * его границы, сохраняя позиции префикса для ACK и метаданные финала.
 */
function protectCanonicalMessages(
  messages: NonNullable<ChatRecord['messages']>,
  canonical: NonNullable<ChatRecord['messages']>,
  fixedPrefix = 0,
) {
  const result: NonNullable<ChatRecord['messages']> = [];
  const positions = new Map<string, number>();
  let duplicates = 0;

  for (const [index, message] of messages.entries()) {
    const journalKey = turnJournalMessageKey(message);
    const previous = journalKey ? positions.get(journalKey) : undefined;

    if (previous !== undefined && index >= fixedPrefix) {
      result[previous] = mergeTurnJournalCopies(result[previous]!, message);
      duplicates += 1;

      continue;
    }

    positions.set(journalKey || messageKey(message), result.length);
    result.push(message);
  }

  const trustedRecords = new Map<string, NonNullable<ChatRecord['messages']>[number]>();

  for (const message of canonical) {
    if (!message?.serverCanonical) {
      continue;
    }

    const journalKey = turnJournalMessageKey(message);
    const key = journalKey || messageKey(message);
    const previous = journalKey ? trustedRecords.get(journalKey) : undefined;
    const trusted = previous ? mergeTurnJournalCopies(previous, message) : message;
    const index = positions.get(key);

    if (journalKey) {
      trustedRecords.set(journalKey, trusted);
    }
    if (index === undefined) {
      positions.set(key, result.length);
      result.push(trusted);
    } else {
      result[index] = { ...result[index], ...trusted };
    }
  }

  return { messages: result, duplicates };
}

function legacySessionState(chat: StoredChat | null | undefined) {
  if (chat?.sessionBindingState?.state) return chat.sessionBindingState;
  return chat?.sessionId
    ? { state: 'legacy_unbound', reason: 'missing_server_identity' }
    : { state: 'none' };
}

/**
 * Адресное чтение и общий проход используют одинаковый признак восстановления.
 * Готовая папка и завершённые переходы доступны во время прогрева каталога.
 */
export function needsChatWorkdirRecovery(chat: StoredChat): boolean {
  const state = chat.workdirState;
  const phase = state?.transition?.phase;

  return !!state?.seedClaim || !!phase && !['done', 'failed'].includes(phase);
}

export class ChatHistoryStore {
  readonly dir: string;

  readonly legacyPath: string;

  readonly log: HistoryLog | null;

  readonly registryProvider: () => Promise<ModelRegistry>;

  readonly defaultSurface: string;

  readonly now: () => number;

  private metaTail: Promise<unknown> = Promise.resolve();
  private isProjectDeleted: (id: string) => boolean;
  private guardNewChat: <T>(commit: () => Promise<T>, record?: StoredChat) => Promise<T>;

  private migrationPromise: Promise<{ changed: boolean; backupDir: string | null }> | null;

  private locks: Map<string, Promise<void>>;

  private logicalLocks: Map<string, Promise<void>>;

  private canonicalMessages: ((
    chatId: string,
    chat: StoredChat,
  ) => ChatRecord['messages'] | Promise<ChatRecord['messages']>) | null = null;

  // Путь чат-файла → признаки файла и его шапка. Список чатов телефона не разбирает
  // неизменённые файлы заново: полная история весит сотни мегабайт.
  private headCache = new Map<string, CatalogHead>();

  private readonly headPaths = new Map<string, Set<string>>();

  private readonly headReads = new Map<string, Promise<void>>();

  private webSnapshot: WebChatHead[] | null = null;

  private searchCache = new Map<string, SearchText>();

  private catalogCache: ChatCatalogCache;

  private readonly catalogChanges: ChatCatalogChanges;

  private readonly catalogTaskProject: (id: string) => Promise<string | null>;

  private catalogRegistry: ModelRegistry | null = null;

  private migrationRegistry: Promise<ModelRegistry> | null = null;

  private headsRefresh: Promise<void> | null = null;

  // id удалённого чата → время удаления. Кэш читается с диска один раз,
  // обновляется собственной очередью и переживает рестарт вместе с файлом.
  private tombstones = new Map<string, number>();
  private tombstonesLoaded = false;
  private tombstoneQueue: Promise<unknown> = Promise.resolve();

  /** `legacyPath` — старая схема «вся история в одном файле», мигрируется однократно. */
  constructor({
    chatsDir,
    isProjectDeleted = () => false,
    guardNewChat = (commit) => commit(),
    legacyPath = '',
    log = null,
    registryProvider = async () => ({}),
    defaultSurface = 'chats',
    catalogTaskProject = async () => null,
    now = () => Date.now(),
  }: {
    chatsDir: string;
    isProjectDeleted?: (id: string) => boolean;
    guardNewChat?: <T>(commit: () => Promise<T>, record?: StoredChat) => Promise<T>;
    legacyPath?: string;
    log?: HistoryLog | null;
    registryProvider?: () => Promise<ModelRegistry>;
    defaultSurface?: string;
    catalogTaskProject?: (id: string) => Promise<string | null>;
    now?: () => number;
  }) {
    this.dir = chatsDir;
    this.catalogCache = new ChatCatalogCache(chatsDir, log);
    this.catalogChanges = new ChatCatalogChanges(chatsDir);
    this.isProjectDeleted = isProjectDeleted;
    this.guardNewChat = guardNewChat;
    this.legacyPath = legacyPath;
    this.log = log;
    this.registryProvider = registryProvider;
    this.catalogTaskProject = catalogTaskProject;
    this.defaultSurface = CHAT_SURFACES.has(defaultSurface) ? defaultSurface : 'embedded';
    this.now = now;
    this.migrationPromise = null;
    // id чата → хвост очереди его сохранений (см. withChatLock).
    this.locks = new Map();
    // Логическая идентичность → хвост атомарного создания или восстановления. Блокировки по id недостаточно:
    // до появления первого файла у двух окон ещё нет общего id чата.
    this.logicalLocks = new Map();
  }

  /** Привязка durable-журналов уточнений после создания их владельцев в chat module. */
  setCanonicalMessages(source: NonNullable<ChatHistoryStore['canonicalMessages']>): void {
    this.canonicalMessages = source;
  }

  closeCatalog(): void {
    this.catalogChanges.close();
  }

  /**
   * Папка истории с самогитигнором: чаты — рабочие данные, в репозиторий не едут.
   */
  async ensureDir(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    const gi = path.join(this.dir, '.gitignore');
    try { await fs.access(gi); } catch { await fs.writeFile(gi, '*\n!.gitignore\n'); }
  }

  fileOf(chat: StoredChat): string {
    const month = new Date(chat.createdAt || chat.updatedAt || Date.now()).toISOString().slice(0, 7);
    return path.join(this.dir, month, `${chat.id}.json`);
  }

  /**
   * Точечное чтение файла по id, без полного `scan()`.
   *
   * Сначала пробует известный путь, затем одно имя в каждом месяце. Байты всегда
   * читаются заново, чтобы запись под блокировкой видела свежую копию.
   */
  async readEntry(id: unknown): Promise<ChatEntry | null> {
    if (!id) {
      return null;
    }
    const chatId = String(id);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(chatId)) {
      return null;
    }

    for await (const file of this.pathsForId(chatId)) {
      try {
        const json = await fs.readFile(file, 'utf8');
        const chat = JSON.parse(json);

        if (chat?.id === chatId) {
          return {
            path: file,
            chat,
            json,
          };
        }
      } catch {
        // Нет в этом месяце или файл битый — ищем дальше.
      }
    }
    return null;
  }

  /**
   * Новый или перемещённый внешним процессом файл может ещё не иметь отметки в каталоге.
   * Запасной поиск читает только имена месяцев и проверяет конкретный id.
   */
  private async *pathsForId(id: string): AsyncGenerator<string> {
    const known = [...(this.headPaths.get(id) ?? [])].sort().reverse();

    yield* known;

    const months = await fs.readdir(this.dir).catch(() => [] as string[]);

    for (const month of months.filter((name) => CHAT_MONTH_PATTERN.test(name)).sort().reverse()) {
      const file = path.join(this.dir, month, `${id}.json`);

      if (!known.includes(file)) {
        yield file;
      }
    }
  }

  /** Читает один чат без запуска миграции для служебных подписчиков. */
  async peek(id: unknown): Promise<StoredChat | null> {
    return (await this.readEntry(id))?.chat ?? null;
  }

  /**
   * Скан всех чат-файлов: Map id → { path, chat, json }.
   * Нечитаемый файл пропускаем — теряется один чат, не вся история.
   */
  async scan(): Promise<Map<string, ChatEntry>> {
    const map = new Map<string, ChatEntry>();

    for await (const file of this.catalogFiles()) {
      try {
        const json = await fs.readFile(file, 'utf8');
        const chat = JSON.parse(json);

        if (chat?.id) {
          map.set(chat.id, {
            path: file,
            chat,
            json,
          });
        }
      } catch (e) {
        this.log?.warn?.({ file, err: (e as Error).message }, 'чат-файл не читается, пропущен');
      }
    }
    return map;
  }

  /**
   * Шапки всех чатов без сообщений для частых лёгких списков (мобильный фасад).
   * Файл разбирается заново только при смене inode, размера или mtime; при повторе id,
   * как и в scan(), остаётся последний найденный файл. Удалённые файлы покидают кэш.
   */
  async heads(): Promise<ChatHead[]> {
    await this.ensureMigrated();
    await this.refreshHeads();

    const map = new Map<string, ChatHead>();

    for (const entry of this.headCache.values()) {
      if (entry.head?.id) {
        map.set(entry.head.id, entry.head);
      }
    }

    return [...map.values()].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  }

  /**
   * Проход ограничен числом файлов и временем порции, включая попадания в кэш.
   * Явный yield даёт HTTP и SSE исполниться даже при горячем файловом кэше ОС.
   */
  private async *catalogFiles(track = false): AsyncGenerator<string> {
    let count = 0;
    let started = performance.now();

    if (track) {
      this.catalogChanges.watchRoot();
    }

    const months = await fs.readdir(this.dir).catch(() => [] as string[]);

    for (const month of months) {
      if (!CHAT_MONTH_PATTERN.test(month)) {
        continue;
      }

      const directory = path.join(this.dir, month);

      if (track) {
        this.catalogChanges.watchMonth(directory);
      }

      const names = await fs.readdir(directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
          return [];
        }

        throw error;
      });

      for (const name of names) {
        if (!name.endsWith('.json')) {
          continue;
        }

        yield path.join(directory, name);
        count += 1;

        if (count >= 50 || performance.now() - started >= 8) {
          await yieldToLoop();
          count = 0;
          started = performance.now();
        }
      }
    }
  }

  /**
   * Запрос, пришедший во время сверки, дополнительно учитывает накопившиеся записи.
   * Следующую порцию параллельные запросы разделяют без ожидания тишины на диске.
   */
  private async refreshHeads(): Promise<void> {
    if (this.headsRefresh) {
      await this.headsRefresh;
    }

    if (!this.headsRefresh) {
      const { full, files } = this.catalogChanges.take();

      if (!full && !files.length) {
        return;
      }

      this.headsRefresh = this.readHeads(full, files).finally(() => {
        this.headsRefresh = null;
      });
    }

    return this.headsRefresh;
  }

  /**
   * Сверка по событиям проверяет ровно затронутые файлы. Полная сверка дополнительно
   * убирает шапки отсутствующих путей и восстанавливает потерянные наблюдатели.
   */
  private async readHeads(full: boolean, dirty: string[]): Promise<void> {
    const seen = full ? new Set<string>() : null;
    const files = full ? this.catalogFiles(true) : dirty;

    for await (const file of files) {
      seen?.add(file);

      try {
        await this.headOf(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          this.log?.warn?.({ file, err: (error as Error).message }, 'чат-файл не читается, пропущен');
        }
      }
    }

    if (seen) {
      for (const file of this.headCache.keys()) {
        if (!seen.has(file)) {
          this.forgetHead(file);
        }
      }
    }

    await this.catalogCache.save(this.headCache);
  }

  private indexHead(file: string, id: string): void {
    const files = this.headPaths.get(id) ?? new Set<string>();

    files.add(file);
    this.headPaths.set(id, files);
  }

  /**
   * Снимает путь из обоих индексов и освобождает проекции. Последующая выдача
   * использует новую ревизию короткого снимка и текста поиска.
   */
  private forgetHead(file: string): void {
    const id = this.headCache.get(file)?.head?.id;

    if (id) {
      const paths = this.headPaths.get(id);

      paths?.delete(file);

      if (!paths?.size) {
        this.headPaths.delete(id);
      }
    }
    if (this.headCache.delete(file)) {
      this.webSnapshot = null;
    }

    this.searchCache.delete(file);
  }

  /**
   * Для восстановления нужны только id чатов с незавершённой durable фазой.
   * Полные ленты читает адресный recover, остальные истории остаются на диске.
   */
  async workdirRecoveryIds(): Promise<string[]> {
    await this.prepareWeb();

    return [...this.headCache.values()].flatMap((entry) =>
      entry.needsWorkdirRecovery && entry.web ? [entry.web.id] : []);
  }

  /**
   * Запоминает две короткие проекции ровно тех байтов, которые были прочитаны.
   * Признаки до чтения не позволяют приписать старые байты более новой записи.
   */
  private cacheHead(
    file: string,
    chat: StoredChat,
    source: string | Buffer,
    stat: Awaited<ReturnType<typeof fs.stat>>,
    migrationChecked = false,
  ) {
    const checked = migrationChecked || !!chat?.id && this.catalogRegistry !== null
      && !this.chatMigration(chat, this.catalogRegistry);
    const head: ChatHead | null = chat?.id ? {
      id: chat.id,
      title: chat.title,
      purpose: chat.purpose,
      taskId: chat.taskId,
      logicalIdentity: chat.logicalIdentity,
      model: chat.model,
      modelRef: chat.modelRef,
      unread: chat.unread,
      archived: chat.archived,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
      preview: chatPreview(chat),
    } : null;

    this.forgetHead(file);
    // Короткий срез строки может удерживать исходный текст сообщения в памяти V8.
    // Копия проекции отделяет превью от ленты, которую мы прочитали для сверки.
    this.headCache.set(file, structuredClone({
      ino: Number(stat.ino),
      ctimeMs: Number(stat.ctimeMs),
      size: Number(stat.size),
      mtimeMs: Number(stat.mtimeMs),
      head,
      web: head ? projectWebChatHead(chat, this.versionOf(source)) : null,
      needsWorkdirRecovery: !!head && needsChatWorkdirRecovery(chat),
      migrationChecked: checked,
    }));
    this.webSnapshot = null;

    if (head?.id) {
      this.indexHead(file, head.id);
    }
  }

  /**
   * Шапка одного файла: из кэша по признакам файла либо из свежего разбора JSON.
   * В кэше остаются только поля списка, сообщения после разбора освобождаются.
   */
  private headOf(file: string): Promise<void> {
    const previous = this.headReads.get(file);

    // Очередь не даёт разбору прежних байтов завершиться после записи более
    // свежей шапки. Каждый читатель начинает с актуального stat.
    const read = async () => {
      try {
        const stat = await fs.stat(file);
        const cached = this.headCache.get(file);

        if (cached && sameFileStat(cached, stat)) {
          return;
        }

        const bytes = await fs.readFile(file);

        this.cacheHead(file, JSON.parse(bytes.toString('utf8')) as StoredChat, bytes, stat);
      } catch (error) {
        this.forgetHead(file);

        throw error;
      }
    };
    const pending = (previous ? previous.then(read, read) : read()).finally(() => {
      if (this.headReads.get(file) === pending) {
        this.headReads.delete(file);
      }
    });

    this.headReads.set(file, pending);

    return pending;
  }

  /**
   * Корректный UTF-8 хешируется напрямую. Ошибочные байты декодируются с заменой,
   * чтобы совпасть с прежней версией ленты, которая читает файл как строку.
   */
  versionOf(source: string | Buffer): string {
    const versionSource = typeof source === 'string' || isUtf8(source) ? source : source.toString('utf8');

    return sha256(versionSource);
  }

  private preparation: Promise<void> | null = null;

  private webPrepared = false;

  private legacyImport: Promise<void> | null = null;

  /**
   * Общая подготовка импортирует старую историю и прогревает короткие проекции.
   * Неудача освобождает singleflight, чтобы следующий запрос мог повторить подготовку.
   */
  prepareWeb(): Promise<void> {
    if (!this.preparation) {
      this.preparation = (async () => {
        await this.ensureMigrated();
        await this.importLegacy();
        this.webPrepared = true;
      })().catch((error) => {
        this.preparation = null;

        throw error;
      });
    }

    return this.preparation;
  }

  /**
   * Уже нормализованный чат можно открыть во время подготовки каталога. Если
   * его байты требуют миграции либо файл есть только в старом общем хранилище,
   * ответ ждёт сохранения версии с прежним контрактом резервной копии.
   */
  async webEntry(id: string): Promise<ChatEntry | null> {
    if (!this.webPrepared && this.migrationRegistry) {
      const entry = await this.readEntry(id);

      if (entry) {
        const hasModel = normalizeModelRef(entry.chat.modelRef) || trimmedText(entry.chat.model);
        const registry = hasModel ? await this.migrationRegistry : {};

        if (!this.chatMigration(entry.chat, registry)) {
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

    return /^[1-9][0-9]{0,18}$/u.test(task) ? task : '';
  }

  /**
   * Адресное чтение замечает запись или замену чата по stat файла.
   * Проверки доступа получают свежие метаданные без сверки всего каталога.
   */
  async readHead(id: string): Promise<ChatHead | null> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      return null;
    }

    await this.ensureMigrated();

    return (await this.findHead(id))?.head ?? null;
  }

  /**
   * Обе адресные проекции ищут один и тот же файл по порядку путей хранилища.
   * При переносе запись обнаруживается в следующей подходящей папке.
   */
  private async findHead(id: string): Promise<CatalogHead | null> {
    for await (const file of this.pathsForId(id)) {
      try {
        await this.headOf(file);

        const entry = this.headCache.get(file);

        if (entry?.head?.id === id) {
          return entry;
        }
      } catch {
        // Файл мог исчезнуть при переносе; продолжаем по остальным месяцам.
      }
    }

    return null;
  }

  /**
   * Адресный запрос web сохраняет правила подготовки и импорта истории.
   * После подготовки достаточно проверить файл и актуальную принадлежность задачи.
   */
  async webHead(id: string): Promise<WebChatHead | null> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      return null;
    }

    if (!this.webPrepared) {
      const entry = await this.webEntry(id);

      return entry ? this.catalogHead(projectWebChatHead(entry.chat, this.versionOf(entry.json))) : null;
    }

    const head = (await this.findHead(id))?.web;

    return head ? this.catalogHead(head) : null;
  }

  /**
   * Возвращает снимок текущей файловой ревизии. Принадлежность задачи к проекту
   * проверяет вызывающий для тех карточек, где она влияет на выдачу.
   */
  async webCatalog(): Promise<WebChatHead[]> {
    await this.prepareWeb();
    await this.refreshHeads();

    this.webSnapshot ??= [...this.headCache.values()]
      .flatMap((entry) => entry.web && entry.web.purpose !== ROUTE_CHAT_PURPOSE ? [entry.web] : []);

    return this.webSnapshot;
  }

  async webHeads(): Promise<WebChatHead[]> {
    return this.catalogHeads(await this.webCatalog());
  }

  /**
   * Текущий task scope читается один раз на задачу и максимум четырьмя workers.
   * Файловая версия головы остаётся прежней: производная метка не является CAS истории.
   */
  async catalogHeads(heads: WebChatHead[]): Promise<WebChatHead[]> {
    const tasks = [...new Set(heads.map((head) => this.catalogTaskId(head)).filter(Boolean))];

    if (!tasks.length) {
      return heads;
    }

    const projects = new Map<string, string | null>();
    let next = 0;

    await Promise.all(Array.from({ length: Math.min(4, tasks.length) }, async () => {
      while (next < tasks.length) {
        const task = tasks[next++]!;

        projects.set(task, await this.catalogTaskProject(task));
      }
    }));

    return heads.map((head) => ({
      ...head,
      catalogProjectId: projects.get(this.catalogTaskId(head)) || head.catalogProjectId || null,
    }));
  }

  /**
   * Поиск хранит только тексты реплик и их lowercase, без steps и вложений.
   * Сверка шапок инвалидирует изменённые файлы; тёплый запрос не читает JSON.
   */
  async searchWeb(query: string, archived: boolean): Promise<Array<{ id: string; snippetSource: string }>> {
    const matches: Array<{ id: string; snippetSource: string }> = [];
    const normalized = query.trim().toLowerCase();

    if (!normalized) {
      return matches;
    }

    await this.prepareWeb();
    await this.refreshHeads();

    let started = performance.now();
    let count = 0;

    for (const [file, head] of this.headCache) {
      if (!head.web || head.web.purpose === ROUTE_CHAT_PURPOSE || !!head.web.archived !== archived) {
        continue;
      }

      let text = this.searchCache.get(file);

      if (!text || !sameFileStat(text, head)) {
        const stat = await fs.stat(file).catch(() => null);

        if (!stat) {
          continue;
        }

        try {
          const chat = JSON.parse(await fs.readFile(file, 'utf8')) as StoredChat;
          const messages = (chat.messages || []).map((message) => ({ text: String(message.text || '') }));

          text = {
            ino: stat.ino,
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            ctimeMs: stat.ctimeMs,
            chat: {
              title: chat.title,
              taskId: chat.taskId,
              messages,
            },
            lowercase: messages.map((message) => message.text.toLowerCase()),
          };
          this.searchCache.set(file, text);
        } catch (error) {
          this.log?.warn?.({ file, err: (error as Error).message }, 'поиск: чат-файл пропущен');
          continue;
        }
      }

      const snippetSource = chatSearchSnippet(text.chat, normalized, text.lowercase);

      if (snippetSource !== null) {
        matches.push({ id: head.web.id, snippetSource });
      }

      count += 1;

      if (count >= 50 || performance.now() - started >= 8) {
        await yieldToLoop();
        count = 0;
        started = performance.now();
      }
    }

    return matches;
  }

  /**
   * Импорт прежнего общего файла разделяется полной выдачей и подготовкой каталога.
   * Сама миграция формата остаётся в существующем save с legacyImport.
   */
  private importLegacy(): Promise<void> {
    if (!this.legacyImport) {
      this.legacyImport = this.importLegacyOnce().catch((error) => {
        this.legacyImport = null;

        throw error;
      });
    }

    return this.legacyImport;
  }

  /**
   * Только владелец singleflight переносит прежний файл и переименовывает источник.
   * Параллельные полная выдача и каталог ждут завершённый импорт, а не гоняются за rename.
   */
  private async importLegacyOnce(): Promise<void> {
    if (!this.legacyPath || [...this.headCache.values()].some((entry) => entry.head)) {
      return;
    }

    // Между ensureMigrated и первым read мог появиться чат через saveOne.
    // Пустой снимок шапок не разрешает импорт поверх уже непустого каталога.
    await this.refreshHeads();

    if ([...this.headCache.values()].some((entry) => entry.head)) {
      return;
    }

    let legacy;

    try {
      legacy = JSON.parse(await fs.readFile(this.legacyPath, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }

      throw error;
    }

    if (legacy?.sessions?.length || legacy?.archived?.length) {
      await this.save(legacy, { legacyImport: true });

      try {
        await fs.rename(this.legacyPath, this.legacyPath + '.migrated');
      } catch (error) {
        // Другой store мог завершить тот же импорт после нашего чтения legacy.
        // Подтверждённый файл миграции отличает эту гонку от потери источника.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error;
        }

        await fs.access(this.legacyPath + '.migrated');
      }

      await this.refreshHeads();
    }
  }

  /**
   * Запись через tmp+rename: оборванная запись не оставляет полуфайл.
   * При durable приёме сообщения fsync завершается до ответа об успешной записи.
   */
  async writeAtomic(p: string, data: string, durable = false): Promise<void> {
    if (durable) {
      await writeDurableFile(p, data);
      this.catalogChanges.record(p);

      return;
    }

    await fs.mkdir(path.dirname(p), { recursive: true });

    const temp = `${p}.${process.pid}.${randomUUID()}.tmp`;

    await fs.writeFile(temp, data, { mode: 0o600, flag: 'wx' });
    await fs.rename(temp, p);
    this.catalogChanges.record(p);
    await fs.chmod(p, 0o600).catch(() => {});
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

  async readMetaRaw(): Promise<ChatMeta> {
    try { return JSON.parse(await fs.readFile(path.join(this.dir, 'meta.json'), 'utf8')); }
    catch { return {}; }
  }

  /**
   * Исходные байты того, что сейчас будет перезаписано. История чатов нигде больше
   * не хранится (папка под самогитигнором), а мигратор переписывает файлы сам при
   * старте — без копии ошибка в нём стёрла бы переписку молча и безвозвратно.
   *
   * Копируются ТОЛЬКО перезаписываемые файлы. Прежняя полная копия всей истории на
   * каждое расхождение защиты не добавляла (нетронутые файлы и так лежат целыми,
   * а откат возвращает ровно затёртое), зато набрала 268 МБ за три недели: рутинный
   * перерезолв моделей после обновления каталога стоил 7,5 МБ на каждый перезапуск.
   * Настоящая смена схемы трогает все файлы и поэтому копируется целиком сама собой.
   *
   * `sources` — файлы и их байты ДО записи, `meta` — прежняя мета, если её тоже
   * перезаписывают.
   */
  async backupMigration(
    sources: Array<{ path: string; json: string }>,
    meta: ChatMeta | null,
    label = 'chat-schema-v2',
  ): Promise<string> {
    const backupDir = path.join(
      this.dir,
      '.migration-backups',
      `${this.now()}-${label}-${randomUUID()}`,
    );
    await fs.mkdir(backupDir, { recursive: true, mode: 0o700 });
    let chats = 0;
    for (const { path: source, json } of sources) {
      const rel = path.relative(this.dir, source);
      const target = path.join(backupDir, rel);
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await fs.writeFile(target, json, { mode: 0o600, flag: 'wx' });
      chats += 1;
    }
    if (meta && Object.keys(meta).length) {
      await fs.writeFile(
        path.join(backupDir, 'meta.json'),
        stableJson(meta),
        { mode: 0o600, flag: 'wx' },
      );
    }
    await fs.writeFile(path.join(backupDir, 'manifest.json'), `${JSON.stringify({
      schema: 1,
      targetSchema: CHAT_SCHEMA,
      createdAt: new Date(this.now()).toISOString(),
      chats,
    }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    return backupDir;
  }

  /**
   * Мигратор меняет только поля верхнего уровня и разделяет с оригиналом сообщения.
   * Сравнение объектов пропускает общие ссылки и сохраняет байты нормализованных чатов.
   */
  private chatMigration(chat: StoredChat, registry: ModelRegistry): StoredChat | null {
    const surface = CHAT_SURFACES.has(String(chat.surface)) ? chat.surface : this.defaultSurface;
    const next = migrateChatModelRecord(chat, registry, { surface }).chat as StoredChat;

    next.revision = Number.isSafeInteger(chat.revision) && Number(chat.revision) >= 0
      ? chat.revision : 0;
    next.sessionBindingState = legacySessionState(chat);

    return isDeepStrictEqual(chat, next) ? null : next;
  }

  /**
   * Миграция и шапки делят один разбор каждого изменённого файла при старте.
   * Кэш действителен только для того же реестра моделей и версии мигратора.
   */
  async migrateSchema(): Promise<{ changed: boolean; backupDir: string | null }> {
    this.migrationRegistry ??= this.registry();

    await this.ensureDir();

    const meta = await this.readMetaRaw();
    const registry = await this.migrationRegistry;
    // Миграция зависит от identity, алиасов и порядка выбора legacy-модели.
    // Динамические efforts, подписи и окна контекста не меняют сохранённые чаты.
    const migrationRegistry = Object.fromEntries(Object.entries(registry).map(([provider, models]) => [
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
    const migration = this.versionOf(canonicalJson({
      schema: CHAT_SCHEMA,
      catalog: 2,
      surface: this.defaultSurface,
      registry: JSON.parse(stableJson(migrationRegistry)),
    }));

    this.headCache = await this.catalogCache.load(migration);
    this.catalogRegistry = registry;
    this.searchCache.clear();
    this.headPaths.clear();
    this.webSnapshot = null;
    this.catalogChanges.take();

    for (const [file, entry] of this.headCache) {
      if (entry.head?.id) {
        this.indexHead(file, entry.head.id);
      }
    }

    const changes: Array<{
      path: string;
      migrated: StoredChat;
      json: string;
      originalJson: string;
    }> = [];
    const seen = new Set<string>();

    for await (const file of this.catalogFiles(true)) {
      seen.add(file);

      try {
        const stat = await fs.stat(file);
        const cached = this.headCache.get(file);

        if (cached?.migrationChecked && sameFileStat(cached, stat)) {
          continue;
        }

        const bytes = await fs.readFile(file);
        const originalJson = bytes.toString('utf8');
        const chat = JSON.parse(originalJson) as StoredChat;

        if (!chat?.id) {
          this.forgetHead(file);
          continue;
        }

        const migrated = this.chatMigration(chat, registry);

        if (migrated) {
          changes.push({
            path: file,
            migrated,
            json: (await serializeHistoryChat(migrated)).json,
            originalJson,
          });
        } else {
          this.cacheHead(file, chat, bytes, stat, true);
        }
      } catch (error) {
        this.forgetHead(file);
        this.log?.warn?.({ file, err: (error as Error).message }, 'чат-файл не читается, пропущен');
      }
    }
    for (const file of this.headCache.keys()) {
      if (!seen.has(file)) {
        this.forgetHead(file);
      }
    }

    const { meta: migratedMeta } = migrateDefaultModel(meta, registry);
    migratedMeta.schema = CHAT_SCHEMA;
    const metaChanged = stableJson(migratedMeta) !== stableJson(meta);
    const backupDir = changes.length || metaChanged ? await this.backupMigration(
      changes.map((change) => ({ path: change.path, json: change.originalJson })),
      metaChanged ? meta : null,
    ) : null;

    for (const change of changes) {
      await this.writeAtomic(change.path, change.json);

      const stat = await fs.stat(change.path);

      this.cacheHead(change.path, change.migrated, change.json, stat, true);
      await yieldToLoop();
    }

    if (metaChanged) {
      await this.writeAtomic(path.join(this.dir, 'meta.json'), stableJson(migratedMeta));
    }

    await this.catalogCache.save(this.headCache);

    return { changed: !!changes.length || metaChanged, backupDir };
  }

  async ensureMigrated(): Promise<{ changed: boolean; backupDir: string | null }> {
    if (!this.migrationPromise) {
      this.migrationPromise = this.migrateSchema().catch((error) => {
        this.migrationPromise = null;
        this.migrationRegistry = null;

        throw error;
      });
    }
    return this.migrationPromise;
  }

  /** Явное восстановление chat-файлов из backup; production API этот метод не публикует. */
  async restoreMigrationBackup(backupDir: string): Promise<string[]> {
    const backupRoot = await fs.realpath(path.join(this.dir, '.migration-backups'));
    const sourceRoot = await fs.realpath(backupDir);
    if (!sourceRoot.startsWith(`${backupRoot}${path.sep}`)) throw new Error('backup вне chatsDir');
    const manifest = JSON.parse(await fs.readFile(path.join(sourceRoot, 'manifest.json'), 'utf8'));
    if (manifest?.schema !== 1) throw new Error('неподдерживаемый backup');
    const restored: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const item of await fs.readdir(dir, { withFileTypes: true })) {
        if (item.name === 'manifest.json') continue;
        const source = path.join(dir, item.name);
        if (item.isDirectory()) { await walk(source); continue; }
        if (!item.isFile() || !item.name.endsWith('.json')) continue;
        const rel = path.relative(sourceRoot, source);
        const target = path.join(this.dir, rel);
        if (!target.startsWith(`${this.dir}${path.sep}`)) throw new Error('небезопасный backup path');
        await this.writeAtomic(target, await fs.readFile(source, 'utf8'));
        restored.push(rel);
      }
    };
    await walk(sourceRoot);
    this.migrationPromise = null;
    return restored;
  }

  /**
   * Раскладывает стор по файлам: пишет только изменившиеся чаты, удаляет файлы
   * исчезнувших, переносит файл при смене месяца (не должно случаться).
   * HTTP-восстановление задаёт preserveMissing: старый снимок не удаляет чужие новые чаты.
   */
  async save(body: {
    sessions?: StoredChat[];
    archived?: StoredChat[];
    activeId?: string | null;
    defModel?: unknown;
    defModelRef?: unknown;
    defEffort?: unknown;
    defMode?: unknown;
    defWorkdir?: unknown;
    recentWorkdirs?: unknown;
  }, { preserveMissing = false, legacyImport = false } = {}): Promise<void> {
    await this.ensureMigrated();
    await this.ensureDir();
    const incoming = [
      ...(body.sessions || []).map((c) => ({ ...c, archived: false })),
      ...(body.archived || []).map((c) => ({ ...c, archived: true })),
    ];
    const existing = await this.scan();
    const seen = new Set();

    for (const c of incoming) {
      if (!c.id) continue;
      seen.add(c.id);
      await this.saveOne(c, !!c.archived, { legacyImport });
    }
    for (const [id, v] of existing) {
      // Полный PUT остался миграционным compatibility endpoint-ом. Server-created
      // companion нельзя удалить устаревшим снимком всего стора; для явного удаления
      // есть точечный DELETE.
      if (!preserveMissing && !seen.has(id)
        && v.chat?.purpose !== COMPANION_PURPOSE && v.chat?.purpose !== ROUTE_CHAT_PURPOSE
        && !v.chat?.workdirState) {
        await this.remove(id);
      }
    }

    await this.saveMeta({
      activeId: body.activeId ?? null,
      defModel: body.defModel,
      defModelRef: body.defModelRef,
      defEffort: body.defEffort,
      defMode: body.defMode,
      defWorkdir: body.defWorkdir,
      recentWorkdirs: body.recentWorkdirs,
    });
  }

  /**
   * Запись ОДНОГО чата — основной путь сохранения. Раньше клиент присылал весь стор
   * одним телом; вместе с лентами шагов он дорос до лимита тела запроса, сервер начал
   * отвечать 413, и история не сохранялась вовсе. Одно тело = один чат, и объём запроса
   * больше не зависит от того, сколько всего чатов накопилось.
   *
   * Присланная копия НЕ ЗАМЕЩАЕТ серверную, а сливается с ней (`mergeChat`): окно может
   * отстать и принести ленту без чужих сообщений — раньше это стирало ответы, дошедшие
   * до другого устройства. Запись сериализована по id: два окна, сохраняющие один чат
   * одновременно, читали бы диск до записи друг друга и всё равно теряли сообщения.
   *
   * @returns {{written: boolean, restored: number, dropped: number}}
   *   written — файл изменился (false — на диске уже лежит ровно это, частый случай
   *   лишнего persist); restored/dropped — что дало слияние, см. merge-chat.js.
   */
  async saveOne(
    chat: StoredChat | null | undefined,
    archived = false,
    { serverIdentity = '', reuseSteps, legacyImport = false, window, clearHistory = false }: {
      serverIdentity?: string;
      reuseSteps?: unknown;
      legacyImport?: boolean;
      window?: ChatWindowBase;
      clearHistory?: boolean;
    } = {},
  ): Promise<SaveResult> {
    if (!chat?.id) return { written: false, restored: 0, dropped: 0 };

    const incoming = chat;

    await this.ensureMigrated();

    return this.withChatLock(incoming.id!, async () => {
      await this.ensureDir();
      // Ищем прежний файл этого чата: он мог лежать в другом месяце (архив, ручная правка).
      const prev = await this.readEntry(incoming.id);
      // Чат удалён человеком — страховочная копия спящего устройства не имеет права
      // воскресить его: телефон ставил отсутствующий на сервере чат в очередь
      // восстановления, и стёртый разговор возвращался во все окна. Проверка нужна
      // только при отсутствии файла: существующий чат живёт своей ревизией.
      // Companion-записи с identity-полями не проходят здесь: их ждёт прежний
      // identity gate с контрактным отказом chat_identity_rebind.
      const declaresIdentity = incoming.purpose === COMPANION_PURPOSE
        || incoming.purpose === ROUTE_CHAT_PURPOSE
        || Object.hasOwn(incoming, 'logicalIdentity');

      if (!prev && !declaresIdentity && await this.isDeletedChat(incoming.id!)) {
        throw new ChatHistoryError('chat_deleted', 'Чат удалён.', { statusCode: 409 });
      }
      /**
       * Подготовленный снимок и запись остаются под блокировкой одного разговора.
       * Новая запись дополнительно удерживает очередь регистраций до завершения commit.
       */
      const commit = async () => {
        if (window) {
          inflateHistoryWindow(prev?.chat || null, incoming, window);
        }
        if (clearHistory && (!prev || incoming.revision !== prev.chat.revision
          || incoming.messages?.length !== 0)) {
          throw new ChatHistoryError('chat_window_changed', 'Чат изменился. Повторите очистку.');
        }

        const source = window && prev ? {
          ...prev.chat,
          messages: (prev.chat.messages || []).slice(window.offset),
        } : prev?.chat || null;
        const suffix = reuseSteps === undefined
          ? incoming
          : restoreHistorySteps(incoming, source, reuseSteps);
        const chat: StoredChat = window && !clearHistory
          ? inflateHistoryWindow(prev?.chat || null, suffix, window)
          : { ...suffix };

        delete chat.historyWindow;
        delete chat.windowRefs;
        delete chat.clearHistory;

        if (Object.hasOwn(chat, 'speed') && !isChatSpeed(chat.speed)) {
          throw new ChatHistoryError('bad_chat_speed', 'Некорректная скорость чата.', { statusCode: 400 });
        }

        const registry = await this.registry();
        const incomingRevision = Number.isSafeInteger(chat.revision) ? chat.revision : null;
        const currentRevision = Number.isSafeInteger(prev?.chat?.revision)
          ? Number(prev?.chat?.revision)
          : 0;
        // Клиент без revision — старая версия. Историю от него по-прежнему принимаем,
        // но server-owned выбор модели уже не откатываем.
        const stale = !!prev && incomingRevision !== currentRevision;
        const clean = clientChat(chat);
        const choice = normalizeChatWorkdir(chat.workdir);

        if (Object.hasOwn(chat, 'workdir') && !choice) {
          throw new ChatHistoryError('bad_workdir', 'Выбор папки повреждён.', { statusCode: 400 });
        }
        if (prev && !stale && (
          (Object.hasOwn(chat, 'workdir') && !sameChatWorkdir(chat.workdir, prev.chat.workdir))
          || (Object.hasOwn(chat, 'taskId') && (chat.taskId || null) !== (prev.chat.taskId || null))
        ) && prev.chat.purpose !== COMPANION_PURPOSE) {
          throw new ChatHistoryError(
            'workdir_change_required',
            'Папка и задача меняются отдельным переходом.',
          );
        }

        clean.workdir = prev
          ? (Object.hasOwn(prev.chat, 'workdir') ? prev.chat.workdir : { kind: 'grigdesk' })
          : choice;

        if (prev) {
          clean.taskId = prev.chat.taskId ?? null;

          if (String(chat.taskId || '') !== String(clean.taskId || '')
            && isChatTaskTitlePlaceholder(clean.title, chat.taskId)) {
            delete clean.title;
          }
        }

        if (prev && !Object.hasOwn(chat, 'speed') && Object.hasOwn(prev.chat, 'speed')) {
          clean.speed = prev.chat.speed;
        }

        const phase = prev?.chat.workdirState?.transition?.phase;

        if (phase && !['done', 'failed'].includes(phase)
          && ['modelRef', 'mode', 'modeSelection', 'effort', 'speed'].some((key) => (
            Object.hasOwn(chat, key) && JSON.stringify(chat[key]) !== JSON.stringify(prev?.chat[key])
          ))) {
          throw new ChatHistoryError('chat_busy', 'Сначала дождитесь переноса разговора.');
        }

        const previousIdentity = ownedIdentity(prev?.chat);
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
          if (Object.hasOwn(chat, 'taskId')) {
            try {
              if (normalizeCompanionTaskId(chat.taskId) !== previousIdentity.taskId) {
                throw rebindError();
              }
            } catch {
              throw rebindError();
            }
          }
        } else if (declaresIdentity) {
          throw rebindError();
        }
        if (identity && choice?.kind !== 'grigdesk') {
          throw new ChatHistoryError('workdir_change_required', 'Рабочая папка принадлежит назначению чата.');
        }
        if (identity) {
          clean.purpose = serverIdentity ? chat.purpose : prev?.chat.purpose;
          clean.taskId = identity.taskId;
          clean.logicalIdentity = identity.key;
        }
        const surface = CHAT_SURFACES.has(String(prev?.chat?.surface))
          ? String(prev?.chat?.surface)
          : this.defaultSurface;
        let prepared: StoredChat;
        if (stale) {
          prepared = {
            ...clean,
            model: prev?.chat.model,
            modelRef: prev?.chat.modelRef,
            modelRefState: prev?.chat.modelRefState,
          };
        } else {
          prepared = migrateChatModelRecord(clean, registry, { surface }).chat;
        }
        const { chat: merged, restored, dropped } = mergeChat(
          prev?.chat || null,
          prepared,
          { allowClear: !stale },
        );
        const c: StoredChat = {
          ...merged,
          schema: CHAT_SCHEMA,
          surface,
          sessionBindingState: legacySessionState(prev?.chat || merged),
          archived: !!archived,
          // Закрепление меняется отдельным PATCH и переживает даже запись старого окна.
          ...(prev?.chat.pinned === true ? { pinned: true } : {}),
      };

      // Маркеры исполнения принадлежат серверу даже у свежего клиентского PUT.
      // Подтверждённая очистка меняет поколение, чтобы ledger не вернул старые реплики.
      for (const key of ['executionRunId', 'mobileHistoryAppliedAt', 'mobileHistoryEpoch']) {
        if (prev?.chat[key] !== undefined) {
          c[key] = prev.chat[key];
        }
      }

      const cleared = !stale && !!prev?.chat.messages?.length
        && Array.isArray(chat.messages) && chat.messages.length === 0;

      if (cleared) {
        c.mobileHistoryEpoch = Number(prev?.chat.mobileHistoryEpoch || 0) + 1;
        c.executionRunId = null;
        c.mobileHistoryAppliedAt = 0;
      }

      const protectedHistory = cleared ? { messages: [], duplicates: 0 } : protectCanonicalMessages(
        c.messages || [],
        [
          ...(prev?.chat.messages || []).filter((message) => message.serverCanonical),
          ...(await this.canonicalMessages?.(String(chat.id), c) || []),
        ],
        window?.offset,
      );

      c.messages = protectedHistory.messages;

      // Идентификаторы старых реплик принадлежат серверу, включая неканоническую историю веба.
      // Кратность одинаковых legacy-реплик сохраняется: один прежний id не назначается двум сообщениям.
      const mobileIds = new Map<string, string[]>();

      for (const message of prev?.chat.messages || []) {
        if (typeof message.mobileId !== 'string') {
          continue;
        }

        const key = messageKey(message);
        const ids = mobileIds.get(key) || [];

        ids.push(message.mobileId);
        mobileIds.set(key, ids);
      }

      for (const message of c.messages || []) {
        const id = mobileIds.get(messageKey(message))?.shift();

        if (id) {
          message.mobileId = id;
        }
      }

      if (stale && prev?.chat) {
        c.model = prev.chat.model;
        c.modelRef = prev.chat.modelRef;
        c.modelRefState = prev.chat.modelRefState;
        c.effort = prev.chat.effort;

        if (Object.hasOwn(prev.chat, 'speed')) {
          c.speed = prev.chat.speed;
        } else {
          delete c.speed;
        }

        c.mode = prev.chat.mode;
        c.modeSelection = prev.chat.modeSelection;
        c.unread = prev.chat.unread;
      }
      if (prev?.chat.workdirState) {
        c.workdirState = prev.chat.workdirState;

        for (const key of WORKDIR_MEMORY_KEYS) {
          c[key] = prev.chat[key] ?? null;
        }
      }
      c.createdAt = c.createdAt || c.updatedAt || Date.now();
      const target = this.fileOf(c);
      // Нет семантического изменения — revision не накручиваем из-за повторного PUT.
      const currentShape = prev ? { ...c, revision: currentRevision } : null;
      const serialized = await serializeHistoryChat(currentShape || c);

      if (prev && prev.path === target && serialized.json === prev.json) {
        return {
          written: false,
          restored,
          dropped: dropped + protectedHistory.duplicates,
          stale,
          chat: prev.chat,
          stepReuseAck: historyStepReuseAck(chat, prev.chat)
        };
      }
      c.revision = currentRevision + 1;

      const json = serialized.withRevision(c.revision);
      await this.writeAtomic(target, json);

      if (prev && prev.path !== target) {
        await fs.rm(prev.path, { force: true });
        this.catalogChanges.record(prev.path);
      }

      return {
        written: true,
        restored,
        dropped: dropped + protectedHistory.duplicates,
        stale,
        chat: c,
        stepReuseAck: historyStepReuseAck(chat, c)
      };
      };

      if (prev || legacyImport) {
        return commit();
      }

      return this.guardNewChat(async () => {
        const choice = normalizeChatWorkdir(incoming.workdir);

        if (choice?.kind === 'project' && this.isProjectDeleted(choice.projectId)) {
          throw new ChatHistoryError('workdir_unknown_project', 'Регистрация проекта удалена.');
        }

        return commit();
      }, incoming);
    });
  }

  /**
   * Серверная мутация исполняемого состояния поверх свежей записи.
   * Async callback завершает атомарный сброс сессии до допуска следующего PUT.
   * Генерация ответа модели под этим lock не выполняется.
   */
  async patchExecution(
    id: string,
    patch: (chat: StoredChat) => Partial<StoredChat> | Promise<Partial<StoredChat>>,
    options: { durable?: boolean; skipUnchanged?: boolean } = {},
  ): Promise<StoredChat> {
    await this.ensureMigrated();

    return this.withChatLock(id, async () => {
      const entry = await this.readEntry(id);

      if (!entry) {
        throw new ChatHistoryError('unknown_chat', 'Чат не найден.', { statusCode: 404 });
      }

      const before = options.skipUnchanged ? (await serializeHistoryChat(entry.chat)).json : '';
      const next = {
        ...entry.chat,
        ...await patch(entry.chat),
      };

      const serialized = await serializeHistoryChat(next);

      if (options.skipUnchanged && serialized.json === before) {
        if (options.durable) {
          await this.writeAtomic(entry.path, entry.json, true);
        }

        return entry.chat;
      }

      next.revision = Number(entry.chat.revision || 0) + 1;

      await this.writeAtomic(entry.path, serialized.withRevision(next.revision), options.durable);

      return next;
    });
  }

  /**
   * Барьер истории перед следующим ходом: короткий lock, свежая копия и одна
   * атомарная запись. При ошибке вызывающий не запускает executor.
   */
  async syncMessages(
    id: string,
    project: (messages: ChatRecord['messages'], chat: StoredChat) => Promise<ChatRecord['messages']>,
  ): Promise<StoredChat> {
    await this.ensureMigrated();

    return this.withChatLock(id, async () => {
      const entry = await this.readEntry(id);

      if (!entry) {
        throw new ChatHistoryError('unknown_chat', 'Чат не найден.', { statusCode: 404 });
      }

      const messages = await project(entry.chat.messages, entry.chat);
      const { messages: protectedMessages } = protectCanonicalMessages(
        messages || [],
        await this.canonicalMessages?.(id, entry.chat) || [],
      );

      if (stableJson(protectedMessages) === stableJson(entry.chat.messages)) {
        return entry.chat;
      }

      const next = {
        ...entry.chat,
        messages: protectedMessages,
        revision: Number(entry.chat.revision || 0) + 1,
      };

      await this.writeAtomic(entry.path, stableJson(next));

      return next;
    });
  }

  /**
   * Очередь записи на чат: сохранения одного чата выполняются по очереди, разных —
   * параллельно. Ошибка одного сохранения не рвёт цепочку следующим.
   */
  async withChatLock<Value>(id: string, fn: () => Promise<Value>): Promise<Value> {
    const prev = this.locks.get(id) || Promise.resolve();
    const next = prev.then(fn, fn);
    // Хвост очереди чистим, только если за время работы её никто не продлил.
    const done = next.then(() => {}, () => {});
    this.locks.set(id, done);
    done.then(() => { if (this.locks.get(id) === done) this.locks.delete(id); });
    return next;
  }

  /** Та же очередь, но до появления физического chat id — по logical identity. */
  async withLogicalLock<Value>(key: string, fn: () => Promise<Value>): Promise<Value> {
    const prev = this.logicalLocks.get(key) || Promise.resolve();
    const next = prev.then(fn, fn);
    const done = next.then(() => {}, () => {});
    this.logicalLocks.set(key, done);
    done.then(() => { if (this.logicalLocks.get(key) === done) this.logicalLocks.delete(key); });
    return next;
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
      const entries = await this.scan();
      const candidates = [...entries.values()]
        .map((entry) => entry.chat)
        .filter((chat) => {
          if (chat?.purpose !== purpose) {
            return false;
          }
          // Берём объединение canonical scope и уже объявленного key. Иначе запись
          // `{taskId: 2, logicalIdentity: task:1}` была бы невидима ensure(task:1),
          // и сервер создал бы второй файл с тем же logical identity.
          if (chat.logicalIdentity === key) return true;
          if (routeEditor) {
            return false;
          }
          try { return normalizeCompanionTaskId(chat.taskId) === canonicalTaskId; }
          catch { return false; }
        });
      if (candidates.length !== 1 && candidates.length !== 0) throw identityConflict(candidates);
      const current = candidates.length === 1 ? candidates[0] : null;

      if (current) {
        const identity = ownedIdentity(current);
        if (!identity?.valid || identity.key !== key) throw identityConflict(candidates);
        if (!current.archived) {
          return { chat: current, created: false, restored: false, written: false };
        }
        const saved = await this.saveOne(current, false, { serverIdentity: key });
        return {
          ...saved,
          chat: saved.chat,
          created: false,
          restored: true,
        };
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

  /**
   * Один чат по id — точечная досинхронизация окон: по событию `chat-store` окно тянет
   * ровно изменившийся чат, а не всю историю (она растёт, а меняется всегда один чат).
   */
  async readOne(id: unknown): Promise<StoredChat | null> {
    if (!id) return null;
    await this.ensureMigrated();
    const found = await this.readEntry(id);
    return found ? found.chat : null;
  }

  /**
   * Памятки об удалении читаются с диска один раз за жизнь процесса и дальше
   * держатся в памяти. Отсутствующий или битый файл означает пустой набор:
   * это не должно блокировать ни удаления, ни сохранения остальных чатов.
   */
  private async loadTombstones(): Promise<void> {
    if (this.tombstonesLoaded) {
      return;
    }

    try {
      const raw = JSON.parse(await fs.readFile(path.join(this.dir, TOMBSTONES_FILE), 'utf8'));
      const deleted = Array.isArray((raw as { deleted?: unknown }).deleted)
        ? (raw as { deleted: unknown[] }).deleted
        : [];

      for (const entry of deleted) {
        const record = entry !== null && typeof entry === 'object' ? entry as { id?: unknown; at?: unknown } : {};
        const at = Number(record.at);

        if (typeof record.id === 'string' && record.id && Number.isFinite(at)) {
          this.tombstones.set(record.id, at);
        }
      }
    } catch {
      // Файла ещё нет или он повреждён — памяток просто нет.
    }

    this.tombstonesLoaded = true;
  }

  /**
   * Удаление чата оставляет памятку: файл больше не может быть молча воссоздан
   * страховочным снимком другого устройства. Записи идут отдельной очередью, чтобы
   * параллельные удаления разных чатов не затирали друг друга, а набор обрезается
   * по возрасту и количеству — файл обязан оставаться маленьким.
   */
  private async rememberDeleted(id: string, at: number): Promise<void> {
    const run = this.tombstoneQueue.then(async () => {
      await this.loadTombstones();
      this.tombstones.set(id, at);

      const fresh = [...this.tombstones.entries()]
        .sort(([, first], [, second]) => second - first)
        .filter(([, deletedAt]) => at - deletedAt <= TOMBSTONE_TTL_MS)
        .slice(0, TOMBSTONE_MAX);

      this.tombstones = new Map(fresh);
      await this.ensureDir();
      await this.writeAtomic(
        path.join(this.dir, TOMBSTONES_FILE),
        stableJson({
          schema: 1,
          deleted: fresh.map(([chatId, deletedAt]) => ({ id: chatId, at: deletedAt })),
        }),
      );
    });

    this.tombstoneQueue = run.then(() => {}, () => {});
    await run;
  }

  /** Жив ли чат только в страховочных копиях клиентов: удалён и ещё не забыт. */
  private async isDeletedChat(id: string): Promise<boolean> {
    await this.loadTombstones();
    return this.tombstones.has(id);
  }

  /** Удаление чата (человек стёр его в списке). Файла нет — значит уже удалён. */
  async remove(id: unknown): Promise<boolean> {
    if (!id) return false;
    await this.ensureMigrated();
    const chatId = String(id);
    // Companion ensure держит logical lock, а внутри него берёт per-id lock. DELETE
    // соблюдает тот же порядок, чтобы конкурентный ensure был линейным и без deadlock.
    const initial = await this.readEntry(chatId);
    const identity = companionIdentity(initial?.chat);
    const removeUnderChatLock = () => this.withChatLock(chatId, async () => {
      // Перечитываем файл уже под тем же per-id lock, что использует saveOne. DELETE,
      // начавшийся во время atomic PUT, удалит его результат, а не позволит позднему
      // rename воскресить durable companion identity.
      const prev = await this.readEntry(chatId);
      if (!prev) return false;
      // Памятка пишется до удаления файла: отказ её записи откатывает удаление
      // целиком, а обратный порядок оставлял окно, в котором рестарт сервера
      // снимал защиту уже после исчезновения файла.
      await this.rememberDeleted(chatId, this.now());
      await fs.rm(prev.path, { force: true });
      this.catalogChanges.record(prev.path);

      return true;
    });
    return identity?.valid
      ? this.withLogicalLock(identity.key, removeUnderChatLock)
      : removeUnderChatLock();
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
      await this.writeAtomic(path.join(this.dir, 'meta.json'), stableJson(migrated));
      return migrated;
    });
  }

  /**
   * Очередь меты согласует очистку со старым PUT без захвата разговоров.
   * Отказ записи не отравляет последующие сохранения и повтор удаления.
   */
  private withMetaLock<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.metaTail.then(operation, operation);

    this.metaTail = result.then(() => undefined, () => undefined);

    return result;
  }

  /**
   * Новые defaults и recents не восстанавливают удалённую регистрацию.
   * Существующие разговоры и их рабочие папки здесь не изменяются.
   */
  private filterDeletedPreferences(meta: Record<string, unknown>, removed?: string): void {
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
   * Только отсутствие файла считается пустой метой: повреждение запрещает финал.
   * Финал вызывается синхронно после записи, пока поздние PUT ещё ждут очередь.
   */
  async withProjectPreferencesRemoved(id: string, finalize: () => void): Promise<void> {
    await this.ensureMigrated();
    await this.withMetaLock(async () => {
      let meta: Record<string, unknown>;

      try {
        meta = JSON.parse(await fs.readFile(path.join(this.dir, 'meta.json'), 'utf8'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error;
        }

        meta = {};
      }

      if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
        throw new Error('Повреждены настройки чатов.');
      }

      const before = stableJson(meta);

      this.filterDeletedPreferences(meta, id);

      if (stableJson(meta) !== before) {
        await this.writeAtomic(path.join(this.dir, 'meta.json'), stableJson(meta));
      }

      finalize();
    });
  }

  /**
   * Полная совместимая выдача читает историю после общей миграции старого файла.
   * Новый каталог использует отдельные короткие проекции, не изменяя этот контракт.
   */
  async read(): Promise<Record<string, unknown>> {
    await this.ensureMigrated();
    await this.importLegacy();

    const map = await this.scan();
    const meta = await this.readMetaRaw();
    const all = [...map.values()].map((v) => v.chat)
      .filter((chat) => chat.purpose !== ROUTE_CHAT_PURPOSE)
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    return {
      sessions: all.filter((c) => !c.archived),
      archived: all.filter((c) => c.archived),
      activeId: meta.activeId ?? null,
      defModel: meta.defModel,
      defModelRef: meta.defModelRef,
      defModelRefState: meta.defModelRefState,
      defEffort: meta.defEffort,
      // defMode клиент присылал, а мета его не хранила — выбранный режим прав не переживал
      // перезагрузку страницы и молча откатывался к режиму по умолчанию.
      defMode: meta.defMode,
      defWorkdir: normalizeChatWorkdir(meta.defWorkdir) || { kind: 'grigdesk' },
      recentWorkdirs: normalizeRecentWorkdirs(meta.recentWorkdirs),
    };
  }
}
