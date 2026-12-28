import { ChatHistoryError } from './historyError.ts';

export { ChatHistoryError } from './historyError.ts';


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
import { restoreLegacyTitle } from './historyTitle.ts';
import { canonicalJson } from '../../../../shared/lib/canonicalJson.ts';
import { trimmedText } from '../../../../shared/lib/text.ts';
import { sha256 } from '../../../../shared/node/hash.ts';
import { CHAT_MONTH_PATTERN, ChatCatalogCache, ChatCatalogChanges, sameFileStat } from './catalogCache.ts';
import type { CatalogHead, SearchText } from './catalogCache.ts';
import { chatPreview } from './chatPreview.ts';
import { writeDurableFile } from '../durableFile.ts';
import { promises as fs } from 'node:fs';
import type { Stats } from 'node:fs';
import path from 'node:path';

import { normalizeChatWorkdir, normalizeRecentWorkdirs, sameChatWorkdir }
  from '../../../../shared/chat/chatWorkdir.ts';
import type { WorkdirState } from './workdirTransition.ts';

import { HistoryMigration } from './historyMigration.ts';
import { serializeHistoryChat } from './historySerialization.ts';
import { catalogHistory, catalogSnapshot, LARGE_HISTORY_BYTES } from './catalogHistory.ts';
import { HistoryFileWindows } from './historyFileWindows.ts';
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
  'executionRunId', 'mobileHistoryAppliedAt', 'mobileHistoryEpoch', 'historyClearId',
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

/**
 * Идентификатор одинаков для адресного чтения и записи файла.
 * В подстановку имени файла попадают только строки из этого набора символов.
 */
export function isChatId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

// Памятки об удалённых чатах живут в chats/deleted.json и переживают рестарт
// процесса: без них страховочный снимок спящего телефона воскресал стёртый на
// другом устройстве разговор — saveOne без прежнего файла просто создавал его заново.
const TOMBSTONES_FILE = 'deleted.json';
const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const TOMBSTONE_MAX = 2000;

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

  // Путь чат-файла → признаки файла и его шапка. Список чатов телефона не разбирает
  // неизменённые файлы заново: полная история весит сотни мегабайт.
  private headCache = new Map<string, CatalogHead>();

  private readonly headPaths = new Map<string, Set<string>>();

  private readonly headQueue = new Map<string, Promise<void>>();

  private webSnapshot: WebChatHead[] | null = null;

  private searchCache = new Map<string, SearchText>();

  private readonly windows = new HistoryFileWindows();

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

  /** `legacyPath` — принят для совместимости конструктора; импорт единого файла удалён. */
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
    return this.readSnapshot(id, false);
  }

  /**
   * Этот снимок разрешён только при изменении метаданных. Писатель переносит
   * исходный массив сообщений целиком, не сериализуя его краткую проекцию.
   */
  async readForMetadata(id: string) {
    return this.readSnapshot(id, true);
  }

  /**
   * Для нестандартной структуры сохраняем обычный разбор. Ошибка оптимизации
   * не должна превращать существующую ленту в отсутствующую запись.
   */
  private async readSnapshot(id: unknown, metadataOnly: boolean) {
    return this.findEntry(id, async (file, chatId) => {
      const bytes = await fs.readFile(file);
      const json = bytes.toString('utf8');
      let snapshot: { chat: StoredChat; rawMessages?: string } | undefined;

      if (metadataOnly && bytes.length >= LARGE_HISTORY_BYTES) {
        try {
          snapshot = catalogSnapshot(json);
        } catch {
          // Нестандартные старые сообщения всё ещё может прочитать обычный JSON.parse.
        }
      }

      const chat: StoredChat = snapshot?.chat ?? JSON.parse(json);

      if (chat?.id !== chatId) {
        return null;
      }

      restoreLegacyTitle(chat);

      return {
        path: file,
        chat,
        json,
        ...(snapshot?.rawMessages ? { rawMessages: snapshot.rawMessages } : {}),
      };
    });
  }

  /**
   * Порционное чтение использует индекс только для выдачи сообщений.
   * Для изменения сообщений писатель получает полную свежую запись через readEntry.
   */
  async readWindow(id: string, before = '', limit = 40) {
    return this.findEntry(id, (file, chatId) =>
      this.windows.read(file, chatId, before, limit, (source) => this.versionOf(source)));
  }

  /**
   * Один порядок поиска по месяцам для полного файла и страницы.
   * Ошибка курсора относится к найденному чату, её нельзя подменять отсутствием файла.
   */
  private async findEntry<T>(id: unknown, read: (file: string, chatId: string) => Promise<T | null>) {
    const chatId = String(id || '');

    if (!isChatId(chatId)) {
      return null;
    }

    for await (const file of this.pathsForId(chatId)) {
      try {
        const entry = await read(file, chatId);

        if (entry) {
          return entry;
        }
      } catch (error) {
        if (error instanceof ChatHistoryError) {
          throw error;
        }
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
   * Для сбора старых привязок достаточно имён, включая архив и повреждённые файлы.
   * При неполном обходе прерываем уборку, чтобы не потерять действующую привязку.
   */
  async storedChatIds(): Promise<Set<string>> {
    const ids = new Set<string>();

    for await (const file of this.catalogFiles()) {
      const id = path.basename(file, '.json');
      const known = this.headCache.get(file)?.head?.id;

      if (isChatId(id)) {
        ids.add(id);
      }

      if (known) {
        ids.add(known);
      }
    }

    return ids;
  }

  /**
   * Полный снимок для совместимого read() и проверок хранилища. Держит в памяти
   * все ленты и их JSON, поэтому рабочие маршруты используют шапки или storedChatIds().
   */
  async scan(): Promise<Map<string, ChatEntry>> {
    const map = new Map<string, ChatEntry>();

    for await (const file of this.catalogFiles()) {
      try {
        const json = await fs.readFile(file, 'utf8');
        const chat = JSON.parse(json);

        if (chat?.id) {
          restoreLegacyTitle(chat);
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

    const months = await fs.readdir(this.dir);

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
   * Занятость явной папки нужна редактору без выдачи идентификаторов и заголовков чатов.
   * Отпечатки сверяются по той же ревизии, что список. Архив не удерживает рабочую копию.
   */
  async worktreeChats(roots: string[]): Promise<Map<string, number>> {
    await this.prepareWeb();
    await this.refreshHeads();

    const counts = new Map<string, number>();

    for (const { head, worktreeHash } of this.headCache.values()) {
      if (worktreeHash && head && !head.archived) {
        counts.set(worktreeHash, (counts.get(worktreeHash) ?? 0) + 1);
      }
    }

    return new Map(roots.map((root) => [root, counts.get(sha256(root)) ?? 0]));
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
    restoreLegacyTitle(chat);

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

    const choice = normalizeChatWorkdir(chat?.workdir);
    const root = choice?.kind === 'project' ? choice.worktreePath : choice?.kind === 'path' && choice.path;

    // Короткий срез строки может удерживать исходный текст сообщения в памяти V8.
    // Копия проекции отделяет превью от ленты, которую мы прочитали для сверки.
    this.headCache.set(file, structuredClone({
      ino: Number(stat.ino),
      ctimeMs: Number(stat.ctimeMs),
      size: Number(stat.size),
      mtimeMs: Number(stat.mtimeMs),
      head,
      web: head ? projectWebChatHead(chat, this.versionOf(source)) : null,
      worktreeHash: root ? sha256(path.resolve(root)) : '',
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
    return this.withHeadLock(file, async () => {
      try {
        const stat = await fs.stat(file);
        const cached = this.headCache.get(file);

        if (cached && sameFileStat(cached, stat)) {
          return;
        }

        const bytes = await fs.readFile(file);
        const source = bytes.toString('utf8');
        const chat = bytes.length >= LARGE_HISTORY_BYTES ? catalogHistory(source) : JSON.parse(source);

        this.refreshFileHead(file, chat, bytes, stat);
      } catch (error) {
        this.windows.forget(file);
        this.forgetHead(file);

        throw error;
      }
    });
  }

  /**
   * Карточка и индекс окна опираются на одни байты. При изменении только
   * метаданных сохраняем границы сообщений уже открытой ленты.
   */
  private refreshFileHead(file: string, chat: StoredChat, bytes: Buffer, stat: Stats) {
    this.cacheHead(file, chat, bytes, stat);

    const head = this.headCache.get(file)?.web;

    if (head) {
      this.windows.refresh(file, stat, head.version, chat, bytes);
    }
  }

  /**
   * Публикация карточки и сверка файла образуют одну очередь на путь.
   * Чтение старого снимка не может заменить результат более свежей записи.
   */
  private withHeadLock(file: string, run: () => Promise<void>): Promise<void> {
    const previous = this.headQueue.get(file);
    const pending = (previous ? previous.then(run, run) : run()).finally(() => {
      if (this.headQueue.get(file) === pending) {
        this.headQueue.delete(file);
      }
    });

    this.headQueue.set(file, pending);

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


  /**
   * Общая подготовка импортирует старую историю и прогревает короткие проекции.
   * Неудача освобождает singleflight, чтобы следующий запрос мог повторить подготовку.
   */
  prepareWeb(): Promise<void> {
    if (!this.preparation) {
      this.preparation = (async () => {
        await this.ensureMigrated();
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
    if (!isChatId(id)) {
      return null;
    }

    await this.ensureMigrated();

    return (await this.findHead(id))?.entry.head ?? null;
  }

  /**
   * Обе адресные проекции ищут один и тот же файл по порядку путей хранилища.
   * При переносе запись обнаруживается в следующей подходящей папке.
   */
  private async findHead(id: string) {
    for await (const file of this.pathsForId(id)) {
      try {
        await this.headOf(file);

        const entry = this.headCache.get(file);

        if (entry?.head?.id === id) {
          return { path: file, entry };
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
    if (!isChatId(id)) {
      return null;
    }

    if (!this.webPrepared) {
      const entry = await this.webEntry(id);

      return entry ? this.catalogHead(projectWebChatHead(entry.chat, this.versionOf(entry.json))) : null;
    }

    const head = (await this.findHead(id))?.entry.web;

    return head ? this.catalogHead(head) : null;
  }

  /**
   * Возвращает снимок текущей файловой ревизии. Принадлежность задачи к проекту
   * проверяет вызывающий для тех карточек, где она влияет на выдачу.
   */
  async webCatalog(): Promise<WebChatHead[]> {
    await this.prepareWeb();
    await this.refreshHeads();

    this.webSnapshot ??= [...this.headCache.values()].flatMap(({ head, web }) => {
      if (!web || web.purpose === ROUTE_CHAT_PURPOSE) {
        return [];
      }

      // Черновик веб-версии занимает previewSource. Для клиентов с местными черновиками
      // берём реплику из второй шапки той же ревизии без повторного чтения истории.
      return web.hasDraft ? [{ ...web, messagePreview: head?.preview ?? '' }] : [web];
    });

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
          const bytes = await fs.readFile(file);
          const source = bytes.toString('utf8');
          const large = bytes.length >= LARGE_HISTORY_BYTES;
          const chat: StoredChat = large ? catalogHistory(source) : JSON.parse(source);

          restoreLegacyTitle(chat);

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

          // Срезы из сканера могут удерживать строку целого файла. Отделяем
          // короткие тексты и не оставляем в кэше массивы с большим объёмом текста.
          if (!large) {
            this.searchCache.set(file, text);
          } else if (messages.reduce((size, row) => size + row.text.length, 0) < LARGE_HISTORY_BYTES / 2) {
            this.searchCache.set(file, structuredClone(text));
          }
        } catch (error) {
          this.log?.warn?.({ file, err: (error as Error).message }, 'поиск: чат-файл пропущен');
          continue;
        }
      }

      const snippetSource = chatSearchSnippet(text.chat, normalized, text.lowercase);

      if (snippetSource !== null) {
        matches.push({ id: head.web.id, snippetSource: structuredClone(snippetSource) });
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
   * Запись через tmp+rename: оборванная запись не оставляет полуфайл.
   * При durable приёме сообщения fsync завершается до ответа об успешной записи.
   */
  async writeAtomic(p: string, data: string | Buffer, durable = false, chat?: StoredChat): Promise<void> {
    if (durable) {
      await writeDurableFile(p, data);
      this.catalogChanges.record(p);

      return;
    }

    if (chat && Buffer.byteLength(data) >= LARGE_HISTORY_BYTES) {
      const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);

      return this.withHeadLock(p, () => this.publishFile(p, bytes, chat));
    }

    return this.publishFile(p, data);
  }

  /**
   * При большой записи строим карточку из уже готовой ленты. Проверяем, что
   * опубликован именно наш inode. При внешней замене остаётся обычная сверка.
   */
  private async publishFile(p: string, data: string | Buffer, chat?: StoredChat): Promise<void> {
    await fs.mkdir(path.dirname(p), { recursive: true });

    const temp = `${p}.${process.pid}.${randomUUID()}.tmp`;

    let written;

    try {
      await fs.writeFile(temp, data, { mode: 0o600, flag: 'wx' });
      written = chat ? await fs.stat(temp) : null;
      await fs.rename(temp, p);
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => {});

      throw error;
    }

    this.catalogChanges.record(p);
    await fs.chmod(p, 0o600).catch(() => {});

    if (!written || !chat || !Buffer.isBuffer(data)) {
      return;
    }

    try {
      const stat = await fs.stat(p);

      if (stat.ino !== written.ino || stat.size !== written.size || stat.mtimeMs !== written.mtimeMs) {
        return;
      }

      this.refreshFileHead(p, { ...chat }, data, stat);
    } catch (error) {
      // После rename запись состоялась. Ошибка производного индекса не отменяет её.
      this.forgetHead(p);
      this.windows.forget(p);
      this.log?.warn?.({ err: (error as Error).message }, 'карточка будет обновлена при сверке');
    }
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
   * Держим исходные байты и новую ленту только на время обработки одного пути.
   * Битую историю пропускаем, а ошибка записи копии обязана прервать миграцию.
   */
  private async prepareMigrationFile(file: string, registry: ModelRegistry, pending: HistoryMigration) {
    let stat: Stats;
    let bytes: Buffer;
    let migrated: StoredChat | null;

    try {
      stat = await fs.stat(file);

      const cached = this.headCache.get(file);

      if (cached?.migrationChecked && sameFileStat(cached, stat)) {
        return;
      }

      bytes = await fs.readFile(file);

      const source = bytes.toString('utf8');
      const large = bytes.length >= LARGE_HISTORY_BYTES;
      const chat: StoredChat = large ? catalogHistory(source) : JSON.parse(source);

      if (!chat?.id) {
        this.forgetHead(file);

        return;
      }

      migrated = this.chatMigration(chat, registry);

      if (migrated && large) {
        migrated = this.chatMigration(JSON.parse(source), registry);
      }

      if (!migrated) {
        this.cacheHead(file, chat, bytes, stat, true);

        return;
      }
    } catch (error) {
      this.forgetHead(file);
      this.log?.warn?.({ file, err: (error as Error).message }, 'чат-файл не читается, пропущен');

      return;
    }

    const serialized = await serializeHistoryChat(migrated);
    const next = await serialized.forWrite();

    await pending.stage(file, stat, bytes, next);
    this.cacheHead(file, migrated, next, stat, true);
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
      catalog: 5,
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

    const pending = new HistoryMigration(this.dir, this.now());
    const seen = new Set<string>();
    const { meta: migratedMeta } = migrateDefaultModel(meta, registry);

    migratedMeta.schema = CHAT_SCHEMA;

    const metaChanged = stableJson(migratedMeta) !== stableJson(meta);
    let backupDir: string | null;

    try {
      for await (const file of this.catalogFiles(true)) {
        seen.add(file);
        await this.prepareMigrationFile(file, registry, pending);
      }

      backupDir = await pending.publish(metaChanged ? meta : null, this.now(), (file, stat) => {
        const cached = this.headCache.get(file);

        if (cached) {
          cached.ino = stat.ino;
          cached.size = stat.size;
          cached.ctimeMs = stat.ctimeMs;
          cached.mtimeMs = stat.mtimeMs;
        }

        this.catalogChanges.record(file);
      });
    } finally {
      await pending.discardPending();
    }

    for (const file of this.headCache.keys()) {
      if (!seen.has(file)) {
        this.forgetHead(file);
      }
    }

    if (metaChanged) {
      await this.writeAtomic(path.join(this.dir, 'meta.json'), stableJson(migratedMeta));
    }

    await this.catalogCache.save(this.headCache);

    return { changed: backupDir !== null, backupDir };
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
   * Серверная запись одного чата: создание companion/route-лент и служебные переходы.
   * Клиентского PUT истории больше нет — слияние лент, step-reuse, окна и защита
   * canonical-реплик удалены вместе со старой схемой (контракт §2). Запись сериализована
   * по id: конкурентные создания одного чата читают диск под общей очередью.
   *
   * Возвращает written=false, когда на диске лежит ровно это состояние.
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
      const target = this.fileOf(c);
      const serialized = await serializeHistoryChat(c);

      if (prev && prev.path === target && serialized.matches(prev.json)) {
        return {
          written: false,
          chat: prev.chat,
        };
      }

      c.revision = currentRevision + 1;
      await this.writeAtomic(target, await serialized.forWrite(c.revision), false, c);

      if (prev && prev.path !== target) {
        await fs.rm(prev.path, { force: true });
        this.catalogChanges.record(prev.path);
      }

      return {
        written: true,
        chat: c,
      };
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

      let before = '';

      if (options.skipUnchanged) {
        const previous = await serializeHistoryChat(entry.chat);

        before = previous.matches(entry.json) ? entry.json : previous.json;
      }

      const next = {
        ...entry.chat,
        ...await patch(entry.chat),
      };

      const serialized = await serializeHistoryChat(next);

      if (options.skipUnchanged && serialized.matches(before)) {
        if (options.durable) {
          await this.writeAtomic(entry.path, entry.json, true);
        }

        return entry.chat;
      }

      next.revision = Number(entry.chat.revision || 0) + 1;

      await this.writeAtomic(entry.path, await serialized.forWrite(next.revision), options.durable, next);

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

  /**
   * Создание нового чата проходит ту же очередь регистраций проекта, что saveOne.
   * Нужна внешним авторам (writer), которые пишут ленту мимо старого пути.
   */
  async withNewChatGuard<T>(commit: () => Promise<T>, record?: StoredChat): Promise<T> {
    return this.guardNewChat(commit, record);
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

      const candidates = (await this.heads())
        .filter((chat) => {
          if (chat?.purpose !== purpose) {
            return false;
          }
          // Берём объединение canonical scope и уже объявленного key. Иначе запись
          // `{taskId: 2, logicalIdentity: task:1}` была бы невидима ensure(task:1),
          // и сервер создал бы второй файл с тем же logical identity.
          if (chat.logicalIdentity === key) {
            return true;
          }

          if (routeEditor) {
            return false;
          }

          try {
            return normalizeCompanionTaskId(chat.taskId) === canonicalTaskId;
          } catch {
            return false;
          }
        });

      if (candidates.length > 1) {
        throw identityConflict(candidates);
      }

      const candidate = candidates[0];

      if (candidate) {
        const current = await this.peek(candidate.id);
        const identity = ownedIdentity(current);

        if (!current || current.purpose !== purpose || !identity?.valid || identity.key !== key) {
          throw identityConflict(candidates);
        }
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
  async isDeletedChat(id: string): Promise<boolean> {
    await this.loadTombstones();
    return this.tombstones.has(id);
  }

  /**
   * Для удаления нужны путь и логическая принадлежность. Свежесть карточки проверяем
   * по признакам файла до захвата очереди и ещё раз после возможной записи в ней.
   */
  async remove(id: unknown): Promise<boolean> {
    if (!isChatId(id)) {
      return false;
    }

    await this.ensureMigrated();

    const chatId = id;
    // Companion ensure держит logical lock, а внутри него берёт per-id lock. DELETE
    // соблюдает тот же порядок, чтобы конкурентный ensure был линейным и без deadlock.
    const initial = await this.findHead(chatId);
    const identity = ownedIdentity(initial?.entry.head);
    const removeUnderChatLock = () => this.withChatLock(chatId, async () => {
      const prev = await this.findHead(chatId);

      if (!prev) {
        return false;
      }

      // Памятка пишется до удаления файла: отказ её записи откатывает удаление
      // целиком, а обратный порядок оставлял окно, в котором рестарт сервера
      // снимал защиту уже после исчезновения файла.
      await this.rememberDeleted(chatId, this.now());
      await fs.rm(prev.path, { force: true });
      this.windows.forget(prev.path);
      this.forgetHead(prev.path);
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
