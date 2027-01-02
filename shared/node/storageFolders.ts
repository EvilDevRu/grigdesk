import { createHash } from 'node:crypto';
import {
  closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync, readFileSync, rmdirSync,
  unlinkSync, type Stats,
} from 'node:fs';
import { readdir } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';

import type { StorageEstimate, StorageRunPart } from '../runtime/storageCleanup.ts';
import { storageEntryLock, type LockReason } from './artifactLocks.ts';
import { mountFromInfo, STORAGE_DIRECTORY_FLAGS, STORAGE_MEDIA, StorageTreeError } from './storageTree.ts';

type Links = {
  bytes: number;
  count: number;
  total: number;
};

type LinkChange = {
  dev: number;
  initialTime: number;
  initialLinks: number;
  currentTime: number;
  currentLinks: number;
};

export type LinkChanges = Map<number, LinkChange>;
export type FolderProof = Map<number, string[]>;

export interface FolderSize {
  bytes: number;
  files: number;
  links: Map<number, Links>;
}

export interface FolderSnapshot {
  stamp: string;
  newest: number;
  hasOther: boolean;
  root: Stats;
  parts: Record<StorageRunPart, FolderSize>;
  children: Map<StorageRunPart, Stats>;
  marker?: Stats;
  blocked: LockReason | 'pinned' | 'preserved' | 'protected-media';
}

interface ScanOptions {
  expected?: Stats;
  onlyPart?: 'temporary' | 'cache';
  disposableOnly?: boolean;
  protectMedia?: boolean;
  mount: string;
  managed: boolean;
  parts?: Record<string, Pick<Stats, 'dev' | 'ino'> | null>;
  sharedCache: boolean;
  signal: AbortSignal;
  changed?: LinkChanges;
  proof?: FolderProof;
  progress?: (amount: number) => void;
}

const BATCH = 256;
const PATH_ONLY = 0o10000000 | constants.O_NOFOLLOW;

function emptySize(): FolderSize {
  return {
    bytes: 0,
    files: 0,
    links: new Map(),
  };
}

/**
 * У всех записей уже проверено общее монтирование. Имён одного inode может
 * быть несколько внутри папки, в соседних запусках и за пределами проекта.
 */
function addEntry(size: FolderSize, stat: Stats) {
  const bytes = stat.blocks * 512;

  if (stat.isDirectory() || stat.nlink === 1) {
    size.bytes += bytes;
  } else {
    const link = size.links.get(stat.ino) ?? {
      bytes,
      count: 0,
      total: stat.nlink,
    };

    link.count++;
    size.links.set(stat.ino, link);
  }

  if (!stat.isDirectory()) {
    size.files++;
  }
}

/**
 * Сумма выбора не равна сумме независимых оценок строк. Блоки общей записи
 * освобождаются только при выборе всех её имён на диске.
 */
export function folderUsage(parts: Iterable<FolderSize>) {
  const links = new Map<number, Links>();
  let exclusive = 0;
  let files = 0;

  for (const part of parts) {
    exclusive += part.bytes;
    files += part.files;

    for (const [inode, link] of part.links) {
      const current = links.get(inode);

      if (current) {
        current.count += link.count;
        current.total = Math.max(current.total, link.total);
      } else {
        links.set(inode, { ...link });
      }
    }
  }

  let occupied = exclusive;
  let reclaimable = exclusive;

  for (const { bytes, count, total } of links.values()) {
    occupied += bytes;

    if (count === total) {
      reclaimable += bytes;
    }
  }

  const estimate = {
    files,
    occupied,
    reclaimable,
  };

  /**
   * Для порога кэша считаем оставшиеся имена только в управляемых папках.
   * Если где-то осталась внешняя ссылка, место на диске при этом не освободится.
   */
  function subtract(part: FolderSize) {
    occupied -= part.bytes;

    for (const [inode, link] of part.links) {
      const current = links.get(inode)!;

      current.count -= link.count;

      if (!current.count) {
        occupied -= current.bytes;
        links.delete(inode);
      }
    }

    return occupied;
  }

  return { estimate, subtract };
}

/**
 * Предпросмотру нужны только три числа. Промежуточный индекс ссылок
 * освобождается сразу, даже когда снимок доступен ещё полчаса.
 */
export function folderEstimate(parts: Iterable<FolderSize>): StorageEstimate {
  return folderUsage(parts).estimate;
}

/**
 * У старой папки имя tmp само по себе ничего не разрешает. Для новых запусков
 * отдельной единицей уборки может быть только настоящий каталог верхнего уровня.
 */
export function storageFolderPart(
  name: string, stat: Stats, options: Pick<ScanOptions, 'managed' | 'sharedCache' | 'parts'>,
): StorageRunPart {
  if (options.sharedCache) {
    return 'cache';
  }

  const saved = options.parts?.[name];

  if (options.managed && stat.isDirectory() && saved?.dev === stat.dev && saved.ino === stat.ino) {
    if (name === 'tmp') {
      return 'temporary';
    }

    if (name === 'cache' || name === 'results') {
      return name;
    }
  }

  return 'other';
}

function mountOf(fd: number) {
  return mountFromInfo(readFileSync(`/proc/self/fdinfo/${fd}`, 'utf8'));
}

/**
 * После снятия одного имени меняются ctime и nlink соседних жёстких ссылок.
 * Нормализуем только точное состояние, полученное с удержанного fd после своего unlink.
 */
function identity(stat: Stats, changed?: LinkChanges) {
  const link = changed?.get(stat.ino);
  const own = link && stat.dev === link.dev && stat.nlink === link.currentLinks
    && stat.ctimeMs === link.currentTime;

  // Отложенное выделение блоков меняет st_blocks после fsync без изменения файла.
  // Блоки нужны для оценки места, идентичность проверяем по метаданным записи.
  return [stat.dev, stat.ino, stat.mode, stat.size, own ? link.initialTime : stat.ctimeMs,
    stat.mtimeMs, own ? link.initialLinks : stat.nlink];
}

/**
 * Порция хранит только имена и метаданные непосредственных детей. Для повтора
 * в карантине достаточно одного отпечатка на порцию, без массива из миллионов Stats.
 */
function batch(base: string, names: string[], changed?: LinkChanges) {
  const hash = createHash('sha256');
  const rows = names.map((name) => {
    if (name.includes('\uFFFD')) {
      throw new StorageTreeError('changed');
    }

    const file = base + '/' + name;
    const stat = lstatSync(file);

    const saved = identity(stat, changed);

    hash.update(JSON.stringify([name, ...saved]));

    return {
      name,
      file,
      stat,
      saved,
    };
  });

  return { rows, digest: hash.digest('hex') };
}

/**
 * Удерживаем дескриптор объекта даже для ссылок и FIFO. Проверка ID монтирования
 * исключает bind одного файла, который не отличить по номеру устройства.
 */
function checkedFile(file: string, stat: Stats, mount: string) {
  const fd = openSync(file, PATH_ONLY);

  try {
    if (mountOf(fd) !== mount) {
      throw new StorageTreeError('mount');
    }

    if (JSON.stringify(identity(fstatSync(fd))) !== JSON.stringify(identity(stat))) {
      throw new StorageTreeError('changed');
    }

    return fd;
  } catch (error) {
    closeSync(fd);

    throw error;
  }
}

/**
 * В каждый каталог входим только от удержанного родителя. Открытая папка
 * должна совпадать с проверенной записью и принадлежать тому же монтированию.
 */
function checkDirectory(fd: number, expected: Stats, mount: string) {
  const stat = fstatSync(fd);

  if (mountOf(fd) !== mount) {
    throw new StorageTreeError('mount');
  }

  if (stat.dev !== expected.dev || stat.ino !== expected.ino || !stat.isDirectory()) {
    throw new StorageTreeError('changed');
  }
}

/**
 * Снимок запуска строится по дескрипторам. В предпросмотре остаются счётчики,
 * хеш дерева и карта общих inode. Проверка перед удалением строит ещё и отпечатки порций.
 */
export async function scanStorageFolder(source: string, options: ScanOptions): Promise<FolderSnapshot> {
  const root = lstatSync(source);

  if (!root.isDirectory() || options.expected
    && (root.dev !== options.expected.dev || root.ino !== options.expected.ino)) {
    throw new StorageTreeError('changed');
  }

  const digest = createHash('sha256');
  const result: FolderSnapshot = {
    stamp: '',
    newest: root.mtimeMs,
    hasOther: false,
    root,
    parts: {
      results: emptySize(),
      temporary: emptySize(),
      cache: emptySize(),
      other: emptySize(),
    },
    children: new Map(),
    blocked: null,
  };
  let processed = 0;
  let nextYield = performance.now() + 10;

  digest.update(JSON.stringify(identity(root)));

  if (!options.onlyPart || options.sharedCache) {
    addEntry(options.sharedCache ? result.parts.cache : result.parts.other, root);
  }

  /**
   * Количество открытых дескрипторов ограничено глубиной. Даже дерево из
   * множества пустых подкаталогов периодически отдаёт управление серверу.
   */
  async function visit(file: string, expected: Stats, parent: string, part?: StorageRunPart) {
    options.signal.throwIfAborted();

    if (performance.now() >= nextYield) {
      options.progress?.(processed);
      processed = 0;
      await setImmediate();
      nextYield = performance.now() + 10;
    }

    const fd = openSync(file, STORAGE_DIRECTORY_FLAGS);

    try {
      checkDirectory(fd, expected, options.mount);

      const base = `/proc/self/fd/${fd}`;
      const names = (await readdir(base)).sort();
      const proofs: string[] = [];
      const partialRoot = !part && options.onlyPart && !options.sharedCache;

      if (options.disposableOnly && !options.managed && !options.sharedCache && names.length) {
        result.blocked = 'preserved';

        return;
      }

      if (!partialRoot) {
        options.proof?.set(expected.ino, proofs);
      }

      for (let offset = 0; offset < names.length; offset += BATCH) {
        const chunk = batch(base, names.slice(offset, offset + BATCH), options.changed);

        if (!partialRoot) {
          digest.update(chunk.digest);

          if (options.proof) {
            proofs.push(chunk.digest);
          }
        }

        for (const row of chunk.rows) {
          const { name, file: child, stat } = row;
          const kind = part ?? storageFolderPart(name, stat, options);
          const lock = !result.blocked && storageEntryLock(base, parent, name, stat);

          if (stat.dev !== root.dev) {
            throw new StorageTreeError('mount');
          }

          result.newest = Math.max(result.newest, stat.mtimeMs);

          if (lock) {
            result.blocked = await lock;
          }

          if (options.protectMedia && !stat.isDirectory() && STORAGE_MEDIA.test(name)) {
            result.blocked ??= 'protected-media';
          }

          if (name === '.keep') {
            if (!part && stat.isFile() && stat.nlink === 1 && stat.size === 0) {
              result.marker = stat;
            } else {
              result.blocked = 'pinned';
            }
          }

          // Проверяем защиту корня и соседние блокировки даже при выборе одной
          // категории. Объём и содержимое остальных папок для неё не нужны.
          if (options.onlyPart && kind !== options.onlyPart) {
            if (name === '.locks' && stat.isDirectory()) {
              await visit(child, stat, name, kind);
            }

            continue;
          }

          // В карантин уйдёт только выбранная папка. Изменение mtime соседнего
          // каталога не должно отменять подтверждение неизменной категории.
          if (partialRoot) {
            digest.update(JSON.stringify([name, ...row.saved]));
          }

          if (!part && kind !== 'other' && !options.sharedCache) {
            result.children.set(kind, stat);
          }

          if (kind === 'other') {
            result.hasOther = true;
          }

          addEntry(result.parts[kind], stat);
          processed++;

          if (options.disposableOnly && kind !== 'temporary' && kind !== 'cache') {
            continue;
          }

          if (stat.isDirectory()) {
            await visit(child, stat, name, kind);
          } else if (options.proof) {
            closeSync(checkedFile(child, stat, options.mount));
          }
        }

        if (performance.now() >= nextYield) {
          options.progress?.(processed);
          processed = 0;
          await setImmediate();
          options.signal.throwIfAborted();
          nextYield = performance.now() + 10;
        }
      }

      if (fstatSync(fd).ctimeMs !== expected.ctimeMs) {
        throw new StorageTreeError('changed');
      }
    } finally {
      closeSync(fd);
    }
  }

  await visit(source, root, '');
  options.progress?.(processed);
  result.stamp = digest.digest('hex');

  return result;
}

/**
 * Снимает одно имя, сверяя объект ещё раз после возможной паузы на соседнем
 * подкаталоге. Общие файлы суммируются только на последней жёсткой ссылке.
 */
function eraseFile(file: string, saved: number[], mount: string, changed: LinkChanges) {
  const current = lstatSync(file);
  const observed = identity(current, changed);

  if (saved.some((value, index) => observed[index] !== value)) {
    throw new StorageTreeError('changed');
  }

  const fd = checkedFile(file, current, mount);

  try {
    unlinkSync(file);

    if (current.nlink > 1) {
      const after = fstatSync(fd);
      const previous = changed.get(current.ino);

      if (after.nlink !== current.nlink - 1 || after.mtimeMs !== current.mtimeMs
        || after.size !== current.size || after.mode !== current.mode) {
        throw new StorageTreeError('changed');
      }

      changed.set(current.ino, {
        dev: current.dev,
        initialTime: previous?.initialTime ?? current.ctimeMs,
        initialLinks: previous?.initialLinks ?? current.nlink,
        currentTime: after.ctimeMs,
        currentLinks: after.nlink,
      });

      return 0;
    }

    changed.delete(current.ino);

    return current.blocks * 512;
  } finally {
    closeSync(fd);
  }
}

/**
 * Go оставляет каталоги распакованных модулей с правами 0555. После проверки
 * первой порции даём запись только владельцу и только на удержанном каталоге.
 */
function enableOwnerWrite(fd: number, saved: Stats) {
  if ((saved.mode & 0o7777) !== 0o555 || saved.uid !== process.geteuid?.()) {
    return false;
  }

  const current = fstatSync(fd);

  if (current.uid !== saved.uid || current.mode !== saved.mode) {
    throw new StorageTreeError('changed');
  }

  fchmodSync(fd, 0o755);

  return true;
}

/**
 * Вызывается после атомарного переноса в карантин. Каждая порция сравнивается
 * с проверкой под блокировкой до первого unlink. Остатки при ошибке вернёт владелец карантина.
 */
export async function eraseStorageFolder(
  source: string, root: Stats, mount: string, proof: FolderProof, changed: LinkChanges,
  options: { allowOwnerWrite?: boolean } = {},
) {
  let bytes = 0;
  let nextYield = performance.now() + 10;

  /**
   * Открытые родители удерживаются до удаления детей. Удалять записи вне
   * снимка или следовать по ссылке при замене каталога нельзя.
   */
  async function erase(file: string, stat: Stats) {
    const fd = openSync(file, STORAGE_DIRECTORY_FLAGS);
    let restoreMode = false;

    try {
      checkDirectory(fd, stat, mount);

      const base = `/proc/self/fd/${fd}`;
      const names = (await readdir(base)).sort();
      const expected = proof.get(stat.ino);

      if (!expected || expected.length !== Math.ceil(names.length / BATCH)) {
        throw new StorageTreeError('changed');
      }

      for (let offset = 0; offset < names.length; offset += BATCH) {
        const chunk = batch(base, names.slice(offset, offset + BATCH), changed);

        if (chunk.digest !== expected[offset / BATCH]) {
          throw new StorageTreeError('changed');
        }

        if (offset === 0 && options.allowOwnerWrite) {
          restoreMode = enableOwnerWrite(fd, stat);
        }

        for (const { file: child, stat: info, saved } of chunk.rows) {
          if (info.isDirectory()) {
            await erase(child, info);
            rmdirSync(child);
          } else {
            bytes += eraseFile(child, saved, mount, changed);
          }

          if (performance.now() >= nextYield) {
            await setImmediate();
            nextYield = performance.now() + 10;
          }
        }
      }

      bytes += stat.blocks * 512;
    } finally {
      try {
        if (restoreMode) {
          fchmodSync(fd, 0o555);
        }
      } finally {
        closeSync(fd);
      }
    }
  }

  await erase(source, root);

  return bytes;
}
