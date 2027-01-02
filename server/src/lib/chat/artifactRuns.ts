import { constants, type Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { openArtifactDirectory } from '../../../../shared/node/artifactRemoval.ts';
import { artifactTreeBusy } from '../../../../shared/node/artifactsCleanup.ts';
import { CHAT_ARTIFACT_CACHE_ID as CACHE_ID, CHAT_ARTIFACT_RUN_ID as RUN_ID, CHAT_ARTIFACT_RUNS }
  from '../../../../shared/node/chatArtifactLayout.ts';
import { acquireDirectoryLock } from '../../../../shared/node/directoryLock.ts';
import { sha256 } from '../../../../shared/node/hash.ts';
import { storageFolderPart, type FolderSnapshot, type LinkChanges }
  from '../../../../shared/node/storageFolders.ts';
import {
  removeStorageEntries, snapshotStorageTree, storageMount, StorageTreeError, StorageTreeLimitError,
} from '../../../../shared/node/storageTree.ts';
import { writeDurableFile } from '../durableFile.ts';
import { PROFILE_RE } from '../profiles.ts';
import { StorageBudget } from '../storageBudget.ts';
import {
  MIN_INTERRUPTED_AGE_MS, type StorageMaintenance, type StorageRow, type StorageRun, type StorageRunAction,
  type StorageCleanupAction, type StorageRunPart,
} from '../../../../shared/runtime/storageCleanup.ts';
import type { ProjectStorageReview } from '../projectStorage.ts';
import { inspectFolder } from './artifactFolders.ts';
import { maintainArtifacts } from './artifactRetention.ts';

export const CHAT_ARTIFACT_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

const OWNER_ID = /^[a-f0-9]{64}$/u;
const DIRECTORY_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

interface Identity {
  dev: number;
  ino: number;
}

export interface RunRecord {
  base: string;
  baseIdentity: Identity;
  identity: Identity;
  finishedAt: number | null;
  retained?: true;
  layout?: 'split' | 'cache';
  parts?: Record<string, Identity | null>;
}

interface RunEnvironment {
  environment: string;
}

interface CacheLease {
  directory: string;
  finish: (now: number, retained: boolean) => Promise<void>;
}

interface RunRoot {
  key: string;
  path: string;
  label: string;
  fixed: true;
}

interface RunOutcome {
  at: number;
  stamp: string;
}

interface RunEntry {
  id: string;
  chatKey?: string;
  outcome?: RunOutcome;
  file: string;
  title?: string;
  group?: Pick<StorageRun, 'id' | 'chat' | 'projectId'>;
  record: RunRecord;
}

export interface ArtifactRunStoragePlan {
  entry: RunEntry;
  stamp: string;
  files?: StorageRow[];
  partial?: boolean;
  folder?: {
    snapshot: FolderSnapshot;
    row: StorageRun;
    onlyAction?: StorageCleanupAction;
    action?: StorageRunAction;
    changed?: LinkChanges;
    alsoCache?: boolean;
  };
}

export interface ArtifactRunStorageEntry {
  run?: StorageRun;
  path: string;
  reason: string | null;
  bytes: number | null;
  images: number;
  retain: boolean;
  pinOnly?: true;
  plan?: ArtifactRunStoragePlan;
}

export interface ArtifactRunStorageInput {
  unassigned?: boolean;
  interrupted?: true;
  action?: StorageCleanupAction;
  onlyRuns?: ReadonlySet<string>;
  resultsBefore?: number;
  interruptedBefore?: number;
  disposableOnly?: boolean;
  automatic?: boolean;
  progress?: (amount: number) => void;
  grouped?: boolean;
  root: string;
  rootStat: Stats;
  now: number;
  cutoff: number;
  protected: (directory: string) => boolean;
  signal: AbortSignal;
  project?: ProjectStorageReview;
}

function identityOf(stat: Stats): Identity {
  return { dev: stat.dev, ino: stat.ino };
}

function hasIdentity(stat: Stats, expected: Identity): boolean {
  return stat.isDirectory() && stat.dev === expected.dev && stat.ino === expected.ino;
}

function present(file: string): Promise<Stats | null> {
  return fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return null;
    }

    throw error;
  });
}

/**
 * Создаёт дочерний каталог относительно открытого родителя. Ссылки внутри
 * хранилища не могут перенаправить запись в другой каталог.
 */
async function makeRun(
  base: string, parts: readonly string[], id: string, environment?: RunEnvironment,
): Promise<RunRecord> {
  const handles = [await fs.open(base, DIRECTORY_FLAGS)];
  let parent = handles[0]!;

  try {
    for (const part of parts) {
      const child = `/proc/self/fd/${parent.fd}/${part}`;

      await fs.mkdir(child, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') {
          throw error;
        }
      });
      parent = await fs.open(child, DIRECTORY_FLAGS);
      handles.push(parent);
    }

    const anchored = `/proc/self/fd/${parent.fd}`;
    const directory = path.join(base, ...parts);

    if (await fs.realpath(anchored) !== directory) {
      throw new Error('Папка артефактов заменена');
    }

    const pending = path.join(anchored, id);

    await fs.mkdir(pending, { mode: 0o700 });

    const record: RunRecord = {
      base: directory,
      baseIdentity: identityOf(await parent.stat()),
      identity: identityOf(await fs.lstat(pending)),
      finishedAt: null,
    };

    if (environment) {
      const handle = await fs.open(pending, DIRECTORY_FLAGS);

      handles.push(handle);

      if (!hasIdentity(await handle.stat(), record.identity)) {
        throw new StorageTreeError('changed');
      }

      record.layout = 'split';
      record.parts = {};

      for (const name of ['results', 'tmp', 'cache']) {
        const target = `/proc/self/fd/${handle.fd}/${name}`;

        await fs.mkdir(target, { mode: 0o700 });
        record.parts[name] = identityOf(await fs.lstat(target));
      }
    }

    return record;
  } finally {
    for (const handle of handles.reverse()) {
      await handle.close();
    }
  }
}

export class ChatArtifactRuns {
  readonly budget: StorageBudget;
  maintenance?: StorageMaintenance;
  maintenanceGuard?: () => Promise<(directory: string) => boolean>;
  onMaintenance?: () => void;
  onManagedFinish?: () => void;
  chatCatalog?: () => Promise<Array<{ id: string; title?: unknown }>>;
  runOutcome?: (chatKey: string, runId: string) => Promise<RunOutcome | null>;
  private readonly index: string;
  private readonly sharedRoot: string;
  private readonly live = new Set<string>();

  constructor(index: string, sharedRoot: string) {
    this.index = index;
    this.sharedRoot = sharedRoot;
    this.budget = new StorageBudget(path.dirname(index), sharedRoot);
  }

  /**
   * Связь запуска с чатом записывает сервер до передачи каталога исполнителю.
   * Идентификатор проекта группирует данные в общем хранилище, отдельно от репозиториев.
   */
  async begin(chatKey: string, id: string, projectId: string | null, context?: RunEnvironment) {
    if (!RUN_ID.test(id)) {
      throw new Error('Неизвестный формат идентификатора запуска');
    }

    if (projectId !== null && !PROFILE_RE.test(projectId)) {
      throw new Error('Неизвестный формат идентификатора проекта');
    }

    await fs.mkdir(this.sharedRoot, { recursive: true, mode: 0o700 });

    const base = await fs.realpath(this.sharedRoot);
    const parts = projectId === null ? [CHAT_ARTIFACT_RUNS] : [CHAT_ARTIFACT_RUNS, 'projects', projectId];
    const file = path.join(this.index, sha256(chatKey), id + '.json');
    const directory = path.join(base, ...parts, id);
    const lease = await this.budget.acquire(projectId, directory);
    let record: RunRecord;

    try {
      record = await makeRun(base, parts, id, context);
      await writeDurableFile(file, JSON.stringify(record));
    } catch (error) {
      lease?.release();

      throw error;
    }

    this.live.add(id);

    // При жёстком лимите хода все записи кэша должны входить в замер
    // именно этого запуска. Общий кэш учитывает квота проекта.
    const reusable = context?.environment && projectId && !lease?.bounded
      ? await this.borrowCache(base, parts, record, context.environment).catch(() => null) : null;
    const cache = reusable?.directory ?? path.join(directory, 'cache');
    let keepCache = false;

    return {
      directory,
      cache,
      watch: lease?.watch,
      // Если в сообщении всё же опубликован путь из служебной области,
      // консервативно оставляем его для явного разбора. Текст ответа не сохраняется.
      protectLinks: (text: string) => {
        const normalized = text.replace(/%2f/giu, '/');

        if (context && (normalized.includes('/' + id + '/tmp/')
          || normalized.includes('/' + id + '/cache/'))) {
          record.retained = true;
        }

        keepCache ||= !!reusable && normalized.includes('/' + path.basename(cache) + '/');
      },
      finish: async (now = Date.now()) => {
        try {
          await writeDurableFile(file, JSON.stringify({ ...record, finishedAt: now }));
        } finally {
          lease?.release();
          this.live.delete(id);
          await reusable?.finish(now, keepCache);

          if (context) {
            this.onManagedFinish?.();
          }
        }
      },
    };
  }

  /**
   * Только совместимым ходам одного проекта выдаётся прежняя папка кэша.
   * Конкурентный ход получает собственную папку, неизвестное дерево не усыновляется.
   */
  private async borrowCache(
    base: string, parts: string[], run: RunRecord, environment: string,
  ): Promise<CacheLease | null> {
    const key = JSON.stringify([run.base, process.platform, process.arch, environment]);
    const id = 'cache-' + sha256(key);
    const file = path.join(this.index, 'caches', id + '.json');
    const directory = path.join(run.base, id);
    const parent = await fs.open(run.base, DIRECTORY_FLAGS);
    let borrowed = false;
    let lock;

    try {
      if (!hasIdentity(await parent.stat(), run.baseIdentity)
        || await fs.realpath(`/proc/self/fd/${parent.fd}`) !== run.base) {
        return null;
      }

      const anchor = `/proc/self/fd/${parent.fd}/${id}`;
      const held = await acquireDirectoryLock(anchor + '.lock', { waitMs: 0 });

      lock = held;

      const current = await present(anchor);
      let record: RunRecord;

      if (current) {
        const entry = await this.readEntry(file, id);

        if (!entry || entry.record.layout !== 'cache' || entry.record.base !== run.base
          || entry.record.finishedAt === null || entry.record.retained
          || !hasIdentity(current, entry.record.identity)
          || !hasIdentity(await parent.stat(), entry.record.baseIdentity)
          || await fs.realpath(anchor) !== directory || await present(anchor + '/.keep')) {
          return null;
        }

        record = { ...entry.record, finishedAt: null };
      } else {
        record = await makeRun(base, parts, id);
        record.layout = 'cache';
      }

      await writeDurableFile(file, JSON.stringify(record));
      borrowed = true;
      this.live.add(id);

      return {
        directory,
        finish: async (now, retained) => {
          try {
            record.finishedAt = now;

            if (retained) {
              record.retained = true;
            }

            await writeDurableFile(file, JSON.stringify(record));
          } finally {
            this.live.delete(id);
            await held.release().finally(() => parent.close());
          }
        },
      };
    } finally {
      if (!borrowed) {
        try {
          await lock?.release();
        } finally {
          await parent.close();
        }
      }
    }
  }

  /**
   * Чат получает только папки собственных запусков с прежним inode.
   * Подменённые и исчезнувшие рабочие корни исключаются по одному.
   */
  async roots(chatKey: string) {
    const entries = await this.entries(sha256(chatKey));
    const roots: RunRoot[] = [];

    for (const { id, record } of entries) {
      const directory = path.join(record.base, id);
      const stat = await present(directory).catch(() => null);
      const canonical = stat ? await fs.realpath(directory).catch(() => null) : null;

      if (stat && hasIdentity(stat, record.identity) && canonical === directory) {
        roots.push({
          key: id,
          path: directory,
          label: path.basename(directory),
          fixed: true,
        });
      }
    }

    return roots;
  }

  /**
   * Для одного файла достаточно записи нужного запуска в индексе чата.
   * Удерживаем проверенный корень и открываем каждый следующий компонент без ссылок.
   */
  async openFile(chatKey: string, requested: string) {
    const parts = requested.split('/');
    const id = parts.findLast((part) => RUN_ID.test(part));

    if (!id || !path.isAbsolute(requested) || path.resolve(requested) !== requested
      || parts.some((part) => part === '.state' || part === '.git')) {
      return null;
    }

    const entry = await this.readEntry(path.join(this.index, sha256(chatKey), id + '.json'), id);

    if (!entry) {
      return null;
    }

    const root = path.join(entry.record.base, id);

    if (!requested.startsWith(root + '/')) {
      return null;
    }

    const names = requested.slice(root.length + 1).split('/');
    const name = names.pop();

    if (!name || names.length > 64) {
      return null;
    }

    let parent = await fs.open(root, DIRECTORY_FLAGS);

    try {
      if (!hasIdentity(await parent.stat(), entry.record.identity)
        || await fs.realpath(`/proc/self/fd/${parent.fd}`) !== root) {
        return null;
      }

      for (const part of names) {
        const next = await fs.open(`/proc/self/fd/${parent.fd}/${part}`, DIRECTORY_FLAGS);

        await parent.close();
        parent = next;
      }

      const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

      return await fs.open(`/proc/self/fd/${parent.fd}/${name}`, flags);
    } finally {
      await parent.close();
    }
  }

  /**
   * Для незакрытых запусков нужен отдельный срок и подтверждённый итог.
   * В исходных настройках ротация рассматривает только завершённые записи.
   */
  async sweep(now = Date.now(), signal = new AbortController().signal) {
    const policy = await this.budget.policy();

    if (!policy.enabled || !await present(this.sharedRoot)) {
      this.maintenance = undefined;

      return 0;
    }

    this.maintenance = await maintainArtifacts(this, this.sharedRoot, policy, now, signal);

    return this.maintenance.errors;
  }

  /**
   * В реестре имена чатов заменены хешами. Общий кэш учитывается
   * отдельно от запусков и никогда не имеет итога в ленте чата.
   */
  private async owners(caches: boolean) {
    const owners = await fs.readdir(this.index, { withFileTypes: true })
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
          return [];
        }

        throw error;
      });

    return owners.filter((item) => item.isDirectory()
      && (OWNER_ID.test(item.name) || caches && item.name === 'caches'));
  }

  /**
   * Общая опись уже обходит дерево в глубину и устраняет повторные ссылки.
   * Забираем категорию при входе в каталог, без второго обхода его файлов.
   */
  async inventoryParts(root: string, signal: AbortSignal) {
    const records = new Map<string, RunRecord | null>();

    for (const owner of await this.owners(true)) {
      signal.throwIfAborted();

      for (const entry of await this.entries(owner.name)) {
        if (this.storageRunPath(root, entry)) {
          const key = path.relative(root, path.join(entry.record.base, entry.id));

          records.set(key, records.has(key) ? null : entry.record);
        }
      }
    }

    let current: { name: string; record: RunRecord } | undefined;
    let prefix = '';
    let part: StorageRunPart = 'other';

    /**
     * Без совпадения реестра и inode имя tmp не говорит о назначении файлов.
     * Переход к соседнему поддереву завершает учёт предыдущей категории.
     */
    return (name: string, stat: Stats): StorageRunPart => {
      if (prefix && name.startsWith(prefix)) {
        return part;
      }

      prefix = '';

      if (!stat.isDirectory()) {
        return 'other';
      }

      const record = records.get(name);

      if (record && hasIdentity(stat, record.identity)) {
        current = { name, record };
        part = record.layout === 'cache' ? 'cache' : 'other';

        if (record.layout !== 'split') {
          prefix = name + '/';
        }
      } else if (current && path.dirname(name) === current.name) {
        part = storageFolderPart(path.basename(name), stat, {
          managed: current.record.layout === 'split',
          sharedCache: false,
          parts: current.record.parts,
        });
        prefix = name + '/';
      } else {
        return 'other';
      }

      return part;
    };
  }

  /**
   * Предпросмотр читает реестр, сверяет физическое размещение и собирает план
   * по каждой записи. Сироты доступны в отчёте без допуска к удалению.
   */
  async previewStorage(input: ArtifactRunStorageInput, publish: (entry: ArtifactRunStorageEntry) => void) {
    const owners = await this.owners(!!input.grouped && !input.interrupted);
    const found = new Map<string, RunEntry | null>();
    const chats = new Map<string, { id: string; title?: string }>();

    const includeInterrupted = input.interrupted || input.interruptedBefore !== undefined;

    if (input.grouped && (!input.automatic || includeInterrupted) && this.chatCatalog) {
      for (const chat of await this.chatCatalog().catch(() => [])) {
        const title = typeof chat.title === 'string' ? chat.title.trim().slice(0, 160) : '';

        chats.set(sha256(chat.id), { id: chat.id, title: title || undefined });
      }
    }

    const runs = path.join(input.root, CHAT_ARTIFACT_RUNS);
    const groups = new Map<string, number>();
    let sequence = 0;

    for (const owner of owners) {
      input.signal.throwIfAborted();

      for (const entry of await this.entries(owner.name, input.onlyRuns)) {
        const directory = path.join(entry.record.base, entry.id);

        if (this.storageRunPath(input.root, entry)
          && (!input.unassigned || entry.record.base === runs)
          && (!input.project || entry.record.base === input.project.directory)) {
          const chat = chats.get(owner.name);

          entry.title = chat?.title;

          if (includeInterrupted && entry.record.finishedAt === null) {
            entry.chatKey = chat?.id;
          }

          if (input.grouped && !input.automatic) {
            // Один чат может сменить проект. Номера относятся только к этому
            // просмотру и не раскрывают имена служебных папок реестра.
            const base = entry.record.base;
            const key = path.join(base, owner.name);
            const chat = groups.get(key) ?? groups.size + 1;

            groups.set(key, chat);
            entry.group = {
              id: ++sequence,
              chat,
              projectId: base === runs ? undefined : path.basename(base),
            };
          }

          found.set(directory, found.has(directory) ? null : entry);
        }
      }
    }

    if (!input.automatic && !input.interrupted) {
      await this.findUnregisteredRuns(input, runs, found);
    }

    for (const [directory, entry] of found) {
      input.signal.throwIfAborted();

      // Сначала исключаем дубликаты владельцев, даже если у одной из записей уже есть finish().
      if (input.interrupted && entry && entry.record.finishedAt !== null) {
        continue;
      }

      if (entry) {
        publish(await this.checkStorage(input, entry));
      } else {
        publish({
          path: path.relative(input.root, directory),
          reason: 'unregistered',
          bytes: null,
          images: 0,
          retain: false,
        });
      }
    }
  }

  /**
   * Повторяет проверку из предпросмотра под барьером поддерева и штатным lock
   * ротации. Закрепление выполняется перед первым удалением в папке с медиа.
   */
  async applyStorage(
    input: ArtifactRunStorageInput, plan: ArtifactRunStoragePlan, recordEffect: () => Promise<void>,
  ): Promise<ArtifactRunStorageEntry> {
    return this.checkStorage(input, plan.entry, plan, recordEffect);
  }

  /**
   * Только два штатных места хранения могут участвовать в уборке. Реестр
   * от старого корня после изменения настроек не переносит право удаления.
   */
  private storageRunPath(root: string, entry: RunEntry): boolean {
    const parts = path.relative(root, entry.record.base).split(path.sep);

    return parts[0] === CHAT_ARTIFACT_RUNS && (parts.length === 1
      || parts.length === 3 && parts[1] === 'projects' && PROFILE_RE.test(parts[2]!));
  }

  /**
   * Физические каталоги без записи показываются пользователю с причиной.
   * На структурных уровнях ссылки и произвольные имена не раскрываются.
   */
  private async findUnregisteredRuns(
    input: ArtifactRunStorageInput, runs: string, found: Map<string, RunEntry | null>,
  ): Promise<void> {
    const dirs = async (directory: string) => {
      input.signal.throwIfAborted();

      if (await fs.realpath(directory).catch(() => null) !== directory) {
        return [];
      }

      return (await fs.readdir(directory, { withFileTypes: true })).filter((record) => record.isDirectory());
    };

    const bases = input.project ? [input.project.directory] : input.unassigned ? [runs] : [runs,
      ...(await dirs(path.join(runs, 'projects'))).filter(({ name }) => PROFILE_RE.test(name))
        .map(({ name }) => path.join(runs, 'projects', name))];

    for (const base of bases) {
      for (const { name } of await dirs(base)) {
        if (input.onlyRuns && !input.onlyRuns.has(name)) {
          continue;
        }

        const directory = path.join(base, name);

        if ((RUN_ID.test(name) || input.grouped && CACHE_ID.test(name)) && !found.has(directory)) {
          found.set(directory, null);
        }
      }
    }
  }

  /**
   * Реестр сохраняем без изменений. Ручной и фоновый разбор требуют
   * один и тот же подтверждённый итог именно этого чата и запуска.
   */
  private async interruptedOutcome(entry: RunEntry) {
    if (!entry.chatKey || entry.record.finishedAt !== null || entry.record.layout === 'cache'
      || this.live.has(entry.id) || !this.runOutcome) {
      return null;
    }

    const result = await this.runOutcome(entry.chatKey, entry.id);

    return result && Number.isSafeInteger(result.at) && result.at > 0 && result.stamp
      ? { at: result.at, stamp: result.stamp } : null;
  }

  /**
   * Длинный обход мог пережить удаление чата или позднюю запись finish().
   * Проверка идёт под блокировкой запуска перед первым изменением на диске.
   */
  private async verifyInterrupted(entry: RunEntry) {
    const outcome = await this.interruptedOutcome(entry);
    const current = await this.readEntry(entry.file, entry.id);

    if (!outcome || !entry.outcome || outcome.at !== entry.outcome.at || outcome.stamp !== entry.outcome.stamp
      || this.live.has(entry.id) || !current
      || JSON.stringify(current.record) !== JSON.stringify(entry.record)) {
      throw new StorageTreeError('changed');
    }
  }

  /**
   * В режиме чтения проверяет тот же кандидат без создания блокировок.
   * При применении допуск проверяется заново с обоими удерживаемыми lock.
   */
  private async checkStorage(
    request: ArtifactRunStorageInput, entry: RunEntry, approved?: ArtifactRunStoragePlan,
    recordEffect?: () => Promise<void>,
  ): Promise<ArtifactRunStorageEntry> {
    const input = request.automatic && entry.record.finishedAt === null
      && request.interruptedBefore !== undefined
      ? {
        ...request,
        interrupted: true as const,
        cutoff: request.interruptedBefore,
      } : request;
    const directory = path.join(entry.record.base, entry.id);
    const row: ArtifactRunStorageEntry = {
      path: path.relative(input.root, directory),
      reason: null,
      bytes: null,
      images: 0,
      retain: false,
    };
    const skipped = (reason: string) => ({ ...row, reason });
    const finishedAt = entry.record.finishedAt;
    const project = input.project;

    /**
     * Действующий запуск исключён даже при наличии итогового сообщения.
     * Переиспользуем проверку под блокировкой после повторного чтения реестра.
     */
    const status = () => {
      if (this.live.has(entry.id)) {
        return 'active';
      }
      if (input.interrupted) {
        if (!input.grouped || finishedAt !== null
          || input.automatic && input.interruptedBefore === undefined) {
          return 'unfinished';
        }

        const minimum = input.automatic ? 24 * MIN_INTERRUPTED_AGE_MS : MIN_INTERRUPTED_AGE_MS;

        return input.cutoff <= input.now - minimum ? null : 'young';
      }

      if (finishedAt === null) {
        return 'unfinished';
      }

      return finishedAt > Math.min(input.cutoff, input.now) ? 'young' : null;
    };
    let effectStarted = false;

    try {
      const reason = status();

      if (project ? entry.record.base !== project.directory
        : entry.record.retained && (!input.grouped || input.automatic)) {
        return skipped('preserved');
      }

      if (reason || input.protected(directory) || !this.storageRunPath(input.root, entry)) {
        return skipped(reason ?? 'current');
      }

      if (input.action && (entry.record.layout === 'cache' && input.action !== 'cache'
        || !entry.record.layout && input.action !== 'remove')) {
        return skipped('preserved');
      }

      if (input.interrupted && !approved) {
        const outcome = await this.interruptedOutcome(entry);

        if (!outcome || entry.record.retained) {
          return skipped(entry.record.retained ? 'preserved' : 'unfinished');
        }
        if (outcome.at > input.cutoff) {
          return skipped('young');
        }

        entry.outcome = outcome;
      }

      if (input.automatic && !input.interrupted && !entry.record.layout
        && finishedAt! > input.now - CHAT_ARTIFACT_RETENTION_MS) {
        return skipped('young');
      }

      const stat = await present(directory);
      const base = await present(entry.record.base);

      if (!stat || !base) {
        return skipped('disappeared');
      }

      if (!hasIdentity(stat, entry.record.identity) || !hasIdentity(base, entry.record.baseIdentity)
        || await fs.realpath(directory) !== directory) {
        return skipped('changed');
      }

      const anchor = await openArtifactDirectory({
        root: input.root,
        directory,
        rootStat: input.rootStat,
        stat,
        signal: input.signal,
        singleMount: true,
        protectKeep: true,
      });
      let barrier;
      let lock;

      try {
        if (approved) {
          barrier = await acquireDirectoryLock(`${anchor.path}.cleanup.lock`, {
            waitMs: 0, signal: input.signal,
          });
          lock = await acquireDirectoryLock(`${anchor.path}.lock`, {
            waitMs: 0,
            signal: input.signal,
            cleanupBarrier: { path: `${directory}.cleanup.lock`, owner: barrier.owner },
          });

          const current = await this.readEntry(entry.file, entry.id);

          if (!current || JSON.stringify(current.record) !== JSON.stringify(entry.record) || status()) {
            return skipped('changed');
          }
        }

        // Только общий список папок допускает отдельное снятие закрепления.
        // Для уборки достаточно увидеть метку, даже если содержимое закрыто для чтения.
        const allowUnpin = input.grouped && !input.action && !input.interrupted && !input.automatic
          && (!approved || approved.folder?.action === 'unpin');

        if (!allowUnpin && await present(`${anchor.path}/.keep`)) {
          return skipped('pinned');
        }

        if (input.grouped) {
          const held = lock ? [{ path: `${directory}.lock`, owner: lock.owner }] : [];
          const busy = await artifactTreeBusy(input.root, directory, held, input.signal, true);

          if (busy) {
            return skipped(busy);
          }

          const disposableOnly = input.automatic && !input.interrupted && entry.record.layout !== 'cache'
            && (!entry.record.layout || input.resultsBefore === undefined
              || finishedAt! > input.resultsBefore);

          const beforeEffect = input.interrupted ? async () => {
            await this.verifyInterrupted(entry);
            await recordEffect?.();
          } : recordEffect;

          return await inspectFolder({
            input: { ...input, disposableOnly },
            entry,
            row,
            anchor,
            stat,
            approved,
            recordEffect: beforeEffect,
            onEffect: () => {
              effectStarted = true;
            },
          });
        }

        const held = lock ? [{ path: `${directory}.lock`, owner: lock.owner }] : [];
        const busy = await artifactTreeBusy(input.root, directory, held, input.signal);

        if (busy) {
          return skipped(busy);
        }

        const snapshot = await snapshotStorageTree(
          anchor.path, project ? 'project' : true, input.signal, anchor.mount, project?.snapshotLimit,
        );

        row.bytes = snapshot.bytes;
        row.images = snapshot.images;
        row.retain = snapshot.preserveRoot;

        if (!snapshot.entries.some(({ name, kept }) => name && !kept) && row.retain) {
          row.pinOnly = true;
        }

        if (!approved) {
          const files = await project?.inspect(directory, snapshot.entries, finishedAt!);

          if (files === null) {
            return skipped('review-limit');
          }

          return {
            ...row,
            plan: {
              entry,
              stamp: snapshot.stamp,
              files,
            },
          };
        }

        const freshRoot = await present(input.root);

        if (!freshRoot || !hasIdentity(freshRoot, input.rootStat)
          || await fs.realpath(directory) !== directory || approved.stamp !== snapshot.stamp || status()) {
          return skipped('changed');
        }

        if (project && !approved.files?.length || !project && approved.files) {
          return skipped('changed');
        }

        await recordEffect?.();
        input.signal.throwIfAborted();

        if (project && approved.files) {
          await project.verify(directory, snapshot.entries, approved.files);
          input.signal.throwIfAborted();

          if (approved.partial) {
            const names = new Set(approved.files.map((file) => file.file!.name));

            for (const item of snapshot.entries) {
              item.kept = !names.has(item.name);
            }

            row.retain = true;
            row.bytes = approved.files.reduce((sum, file) => sum + (file.bytes ?? 0), 0);
          }
        }

        if (row.retain) {
          const rootHandle = await fs.open(anchor.path, DIRECTORY_FLAGS);

          try {
            if (!hasIdentity(await rootHandle.stat(), entry.record.identity)
              || await storageMount(rootHandle) !== anchor.mount) {
              throw new StorageTreeError('changed');
            }

            const pinned = `/proc/self/fd/${rootHandle.fd}`;

            if (project) {
              // Остаток не подлежит ротации. Явное закрепление владельца имеет приоритет
              // и запрещает даже повторную пофайловую уборку из карточки проекта.
              await writeDurableFile(entry.file, JSON.stringify({ ...entry.record, retained: true }));

              if (await present(`${pinned}/.keep`)) {
                return skipped('pinned');
              }

              effectStarted = true;
              await removeStorageEntries(`${pinned}/.`, snapshot.entries, anchor.mount!);

              return row;
            }

            const marker = await fs.open(`${pinned}/.keep`, 'wx', 0o600)
              .catch((error: NodeJS.ErrnoException) => {
                if (error.code === 'EEXIST') {
                  throw new StorageTreeError('pinned');
                }

                throw error;
              });

            effectStarted = true;

            try {
              await marker.sync();
            } finally {
              await marker.close();
            }

            await rootHandle.sync();

            if (!row.pinOnly) {
              await removeStorageEntries(`${pinned}/.`, snapshot.entries, anchor.mount!);
            }
          } finally {
            await rootHandle.close();
          }
        } else {
          effectStarted = true;
          await anchor.remove((source) => removeStorageEntries(source, snapshot.entries, anchor.mount!));
          await fs.rm(entry.file, { force: true });
        }

        return row;
      } finally {
        try {
          await lock?.release();
        } finally {
          try {
            await barrier?.release();
          } finally {
            await anchor.close();
          }
        }
      }
    } catch (error) {
      input.signal.throwIfAborted();

      if (error instanceof StorageTreeError && error.reason === 'pinned') {
        return skipped('pinned');
      }

      if (effectStarted) {
        return skipped('partial');
      }

      if (error instanceof StorageTreeLimitError && project) {
        project.summary.partial = true;

        return skipped('review-limit');
      }

      if (error instanceof StorageTreeError) {
        return skipped(error.reason);
      }

      const code = (error as NodeJS.ErrnoException).code;

      return skipped(code === 'directory_lock_busy' ? 'locked'
        : code === 'ENOENT' ? 'disappeared' : 'io-error');
    }
  }

  /**
   * Возраст берётся только из записей, которые создал сервер. Неполная
   * запись и неизвестное имя никогда не дают допуска к удалению.
   */
  private async entries(owner: string, onlyRuns?: ReadonlySet<string>) {
    const directory = path.join(this.index, owner);
    const names = await fs.readdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return [];
      }

      throw error;
    });
    const entries: RunEntry[] = [];

    for (const name of names) {
      const id = name.slice(0, -5);

      if (onlyRuns && !onlyRuns.has(id) || !name.endsWith('.json')
        || !(owner === 'caches' ? CACHE_ID : RUN_ID).test(id)) {
        continue;
      }

      const entry = await this.readEntry(path.join(directory, name), id);

      if (entry) {
        entries.push(entry);
      }
    }

    return entries;
  }

  /**
   * Читает неизменяемую запись из регулярного файла. Подмена записи ссылкой,
   * специальным файлом или частичным JSON не даёт допуска к очистке.
   */
  private async readEntry(file: string, id: string): Promise<RunEntry | null> {
    const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      .catch(() => null);

    if (!handle) {
      return null;
    }

    try {
      const stat = await handle.stat();

      if (!stat.isFile() || stat.size > 65536) {
        return null;
      }

      const record = JSON.parse(await handle.readFile('utf8')) as RunRecord;

      if (record && typeof record.base === 'string' && path.isAbsolute(record.base)
        && (CACHE_ID.test(id) ? record.layout === 'cache'
          : record.layout === undefined || record.layout === 'split')
        && (record.layout !== 'split' || ['results', 'tmp', 'cache'].every((name) =>
          name !== 'results' && record.parts?.[name] === null
          || Number.isSafeInteger(record.parts?.[name]?.dev)
            && Number.isSafeInteger(record.parts?.[name]?.ino)))
        && (record.finishedAt === null || Number.isSafeInteger(record.finishedAt))
        && [record.baseIdentity, record.identity].every((value) =>
          Number.isSafeInteger(value?.dev) && Number.isSafeInteger(value?.ino))) {
        return {
          id,
          file,
          record,
        };
      }

      return null;
    } catch {
      return null;
    } finally {
      await handle.close();
    }
  }
}
