import { constants, type Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { openArtifactDirectory } from '../../../../shared/node/artifactRemoval.ts';
import { artifactTreeBusy } from '../../../../shared/node/artifactsCleanup.ts';
import { CHAT_ARTIFACT_RUN_ID as RUN_ID, CHAT_ARTIFACT_RUNS }
  from '../../../../shared/node/chatArtifactLayout.ts';
import { acquireDirectoryLock } from '../../../../shared/node/directoryLock.ts';
import { sha256 } from '../../../../shared/node/hash.ts';
import {
  removeStorageEntries, snapshotStorageTree, storageMount, StorageTreeError, StorageTreeLimitError,
} from '../../../../shared/node/storageTree.ts';
import { writeDurableFile } from '../durableFile.ts';
import { PROFILE_RE } from '../profiles.ts';
import { StorageBudget } from '../storageBudget.ts';
import type { StorageRow } from '../../../../shared/runtime/storageCleanup.ts';
import type { ProjectStorageReview } from '../projectStorage.ts';

export const CHAT_ARTIFACT_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

const OWNER_ID = /^[a-f0-9]{64}$/u;
const DIRECTORY_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

interface Identity {
  dev: number;
  ino: number;
}

interface RunRecord {
  base: string;
  baseIdentity: Identity;
  identity: Identity;
  finishedAt: number | null;
  retained?: true;
}

interface RunRoot {
  key: string;
  path: string;
  label: string;
  fixed: true;
}

interface RunEntry {
  id: string;
  file: string;
  record: RunRecord;
}

export interface ArtifactRunStoragePlan {
  entry: RunEntry;
  stamp: string;
  files?: StorageRow[];
  partial?: boolean;
}

export interface ArtifactRunStorageEntry {
  path: string;
  reason: string | null;
  bytes: number | null;
  images: number;
  retain: boolean;
  pinOnly?: true;
  plan?: ArtifactRunStoragePlan;
}

export interface ArtifactRunStorageInput {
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
async function makeRun(base: string, parts: readonly string[], id: string) {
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

    return {
      base: directory,
      baseIdentity: identityOf(await parent.stat()),
      identity: identityOf(await fs.lstat(pending)),
      finishedAt: null,
    };
  } finally {
    for (const handle of handles.reverse()) {
      await handle.close();
    }
  }
}

export class ChatArtifactRuns {
  readonly budget: StorageBudget;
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
  async begin(chatKey: string, id: string, projectId: string | null) {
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
      record = await makeRun(base, parts, id);
      await writeDurableFile(file, JSON.stringify(record));
    } catch (error) {
      lease?.release();

      throw error;
    }

    this.live.add(id);

    return {
      directory,
      watch: lease?.watch,
      finish: async (now = Date.now()) => {
        try {
          await writeDurableFile(file, JSON.stringify({ ...record, finishedAt: now }));
        } finally {
          lease?.release();
          this.live.delete(id);
        }
      },
    };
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
   * Только завершённые записи индекса допускаются к ротации. Без отметки
   * о завершении исход неизвестен, поэтому даже после рестарта каталог остаётся.
   */
  async sweep(now = Date.now(), signal?: AbortSignal) {
    const owners = await fs.readdir(this.index).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return [];
      }

      throw error;
    });
    let errors = 0;

    for (const owner of owners.filter((id) => OWNER_ID.test(id))) {
      for (const { id, file, record } of await this.entries(owner)) {
        signal?.throwIfAborted();

        if (!record.retained && record.finishedAt !== null
          && record.finishedAt <= now - CHAT_ARTIFACT_RETENTION_MS) {
          try {
            await this.expire(id, file, record, signal);
          } catch {
            errors++;
          }
        }
      }
    }

    return errors;
  }

  /**
   * Предпросмотр читает реестр, сверяет физическое размещение и собирает план
   * по каждой записи. Сироты доступны в отчёте без допуска к удалению.
   */
  async previewStorage(input: ArtifactRunStorageInput, publish: (entry: ArtifactRunStorageEntry) => void) {
    const owners = await fs.readdir(this.index, { withFileTypes: true })
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
          return [];
        }

        throw error;
      });
    const found = new Map<string, RunEntry | null>();

    for (const owner of owners) {
      input.signal.throwIfAborted();

      if (!owner.isDirectory() || !OWNER_ID.test(owner.name)) {
        continue;
      }

      for (const entry of await this.entries(owner.name)) {
        const directory = path.join(entry.record.base, entry.id);

        if (this.storageRunPath(input.root, entry)
          && (!input.project || entry.record.base === input.project.directory)) {
          found.set(directory, found.has(directory) ? null : entry);
        }
      }
    }

    const runs = path.join(input.root, CHAT_ARTIFACT_RUNS);

    await this.findUnregisteredRuns(input, runs, found);

    for (const [directory, entry] of found) {
      input.signal.throwIfAborted();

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

    const bases = input.project ? [input.project.directory] : [runs,
      ...(await dirs(path.join(runs, 'projects'))).filter(({ name }) => PROFILE_RE.test(name))
        .map(({ name }) => path.join(runs, 'projects', name))];

    for (const base of bases) {
      for (const { name } of await dirs(base)) {
        const directory = path.join(base, name);

        if (RUN_ID.test(name) && !found.has(directory)) {
          found.set(directory, null);
        }
      }
    }
  }

  /**
   * В режиме чтения проверяет тот же кандидат без создания блокировок.
   * При применении допуск проверяется заново с обоими удерживаемыми lock.
   */
  private async checkStorage(
    input: ArtifactRunStorageInput, entry: RunEntry, approved?: ArtifactRunStoragePlan,
    recordEffect?: () => Promise<void>,
  ): Promise<ArtifactRunStorageEntry> {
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
    const status = () => this.live.has(entry.id) ? 'active' : finishedAt === null
      ? 'unfinished' : finishedAt > Math.min(input.cutoff, input.now) ? 'young' : null;
    let effectStarted = false;

    try {
      const reason = status();

      if (project ? entry.record.base !== project.directory : entry.record.retained) {
        return skipped('preserved');
      }

      if (reason || input.protected(directory) || !this.storageRunPath(input.root, entry)) {
        return skipped(reason ?? 'current');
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

        if (await present(`${anchor.path}/.keep`)) {
          return skipped('pinned');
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
  private async entries(owner: string) {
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

      if (!name.endsWith('.json') || !RUN_ID.test(id)) {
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

  /**
   * Удаляется только зарегистрированное дерево, закреплённое за физическим
   * родителем. Локальная отметка .keep и занятый каталог откладывают удаление.
   */
  private async expire(id: string, file: string, record: RunRecord, signal?: AbortSignal) {
    const directory = path.join(record.base, id);
    const base = await present(record.base);

    if (!base || !hasIdentity(base, record.baseIdentity) || await fs.realpath(record.base) !== record.base) {
      return;
    }

    const stat = await present(directory);

    if (!stat) {
      await fs.rm(file, { force: true });

      return;
    }

    if (!hasIdentity(stat, record.identity) || await fs.realpath(directory) !== directory) {
      return;
    }

    const pinned = await openArtifactDirectory({
      root: record.base,
      directory,
      rootStat: base,
      stat,
      signal,
      protectKeep: true,
    });

    try {
      const lock = await acquireDirectoryLock(pinned.path + '.lock', { waitMs: 0, signal })
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'directory_lock_busy') {
            return null;
          }

          throw error;
        });

      if (!lock) {
        return;
      }

      try {
        const current = await this.readEntry(file, id);

        if (!current || current.record.retained || JSON.stringify(current.record) !== JSON.stringify(record)
          || await present(path.join(pinned.path, '.keep'))) {
          return;
        }

        try {
          await pinned.remove();
        } catch (error) {
          if (error instanceof StorageTreeError && error.reason === 'pinned') {
            return;
          }

          throw error;
        }

        await fs.rm(file, { force: true });
      } finally {
        await lock.release();
      }
    } finally {
      await pinned.close();
    }
  }
}
