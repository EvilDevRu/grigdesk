import { createHash } from 'node:crypto';
import { constants, lstatSync, type Stats } from 'node:fs';
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';

export const STORAGE_DIRECTORY_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

export const STORAGE_MEDIA = /\.(?:png|jpe?g|gif|webp|wav|mp3|m4a|aac|ogg|oga|opus|flac|webm|vtt|srt)$/iu;
const IMAGE = /\.(?:png|jpe?g|gif|webp)$/iu;

export type SnapshotRow = {
  name: string;
  stat: Stats;
  kept: boolean;
};

// Ограничение размера списка относится к просмотру одного проекта. Общая
// уборка работает без такого лимита и сохраняет собственный перечень причин.
export class StorageTreeLimitError extends Error {}

export class StorageTreeError extends Error {
  readonly reason: 'mount' | 'changed' | 'protected-media' | 'pinned';

  constructor(reason: StorageTreeError['reason']) {
    super(reason);
    this.reason = reason;
  }
}

/**
 * Проверяет ID монтирования открытого каталога. st_dev совпадает у bind-маунта,
 * поэтому для границы обхода требуется именно ID из fdinfo.
 */
export async function storageMount(handle: FileHandle): Promise<string> {
  const info = await fs.readFile(`/proc/self/fdinfo/${handle.fd}`, 'utf8');

  return mountFromInfo(info);
}

/**
 * Чтение по одному дескриптору и быстрый порционный обход сверяют один формат.
 * Если ядро не сообщило ID монтирования, допуск к удалению закрыт.
 */
export function mountFromInfo(info: string): string {
  const mount = /^mnt_id:\s*(\d+)$/mu.exec(info)?.[1];

  if (!mount) {
    throw new StorageTreeError('mount');
  }

  return mount;
}

/**
 * Сверяет открытую запись со снимком по типу и идентичности. Файлы проверяются
 * также на смену содержимого и числа имён после построения списка.
 */
function matches(stat: Stats, expected: Stats, directory = false): boolean {
  return stat.dev === expected.dev && stat.ino === expected.ino && stat.mode === expected.mode
    && (directory || stat.ctimeMs === expected.ctimeMs && stat.mtimeMs === expected.mtimeMs
      && stat.size === expected.size && stat.nlink === expected.nlink);
}

/**
 * Закрепляет каждый каталог отдельно и выполняет обход от дескриптора. Разрыв
 * монтирования либо замена inode переводят ветку в контролируемый отказ.
 */
async function walk(
  source: string, visit: (name: string, stat: Stats, source: string) => boolean,
  options: {
    mount?: string;
    signal?: AbortSignal;
    partial?: () => void;
    exclude?: (relative: string) => boolean;
  },
  prefix = '', expected?: Stats,
): Promise<void> {
  options.signal?.throwIfAborted();

  const fd = await fs.open(source, STORAGE_DIRECTORY_FLAGS);

  try {
    const stat = await fd.stat();
    const mount = await storageMount(fd);

    if (expected && !matches(stat, expected)) {
      throw new StorageTreeError('changed');
    }

    if (options.mount && options.mount !== mount) {
      throw new StorageTreeError('mount');
    }

    const base = `/proc/self/fd/${fd.fd}`;

    if (!visit(prefix, stat, base)) {
      return;
    }

    const names = (await fs.readdir(base)).sort();
    const batched = !!options.partial && names.length >= 64;
    let deadline = performance.now() + 8;

    for (const name of names) {
      // Замер и индекс обходят большие каталоги короткими порциями. В малых
      // каталогах и при строгой проверке снимка оставляем асинхронный путь.
      if (batched && performance.now() >= deadline) {
        await setImmediate();
        deadline = performance.now() + 8;
      }

      options.signal?.throwIfAborted();

      const relative = path.join(prefix, name);
      const child = path.join(base, name);

      if (options.exclude?.(relative)) {
        continue;
      }

      try {
        const info = batched ? lstatSync(child) : await fs.lstat(child);

        if (info.isDirectory()) {
          await walk(child, visit, { ...options, mount }, relative, info);
        } else {
          if (!options.partial) {
            await checkStorageFileMount(child, info, mount);
          } else if (info.dev !== stat.dev) {
            throw new StorageTreeError('mount');
          }

          visit(relative, info, child);
        }
      } catch (error) {
        if (!options.partial || options.signal?.aborted) {
          throw error;
        }

        options.partial();
      }
    }
  } finally {
    await fd.close();
  }
}

/**
 * Проверка ID монтирования нужна и для bind-маунтов отдельных файлов. O_PATH
 * открывает только запись метаданных, включая ссылки, FIFO и сокеты.
 */
async function checkStorageFileMount(source: string, stat: Stats, mount: string): Promise<void> {
  const linuxPathOnly = 0o10000000;
  const fd = await fs.open(source, linuxPathOnly | constants.O_NOFOLLOW);

  try {
    if (!matches(await fd.stat(), stat)) {
      throw new StorageTreeError('changed');
    }

    if (await storageMount(fd) !== mount) {
      throw new StorageTreeError('mount');
    }
  } finally {
    await fd.close();
  }
}

/**
 * Измеряет выделенные блоки и учитывает каждую жёсткую ссылку один раз в описи.
 * Неизмеренные ветки дают частичный итог, корень можно целиком исключить.
 */
export async function measureStorageTree(
  source: string, seen: Set<string>, excluded: ReadonlySet<string>, signal?: AbortSignal,
  measure?: (name: string, stat: Stats, bytes: number) => void,
) {
  let bytes = 0;
  let partial = false;

  await walk(source, (name, stat) => {
    if (excluded.has(path.join(source, name))) {
      return false;
    }

    if (!stat.isDirectory() && stat.nlink > 1) {
      const key = `${stat.dev}:${stat.ino}`;

      if (seen.has(key)) {
        return true;
      }

      seen.add(key);
    }

    bytes += stat.blocks * 512;
    measure?.(name, stat, stat.blocks * 512);

    return true;
  }, { signal, partial: () => {
    partial = true;
  } });

  return { bytes, partial };
}

/**
 * Перечисляет обычные независимые файлы рабочей копии без чтения содержимого.
 * Фильтр закрытых ветвей применяется до входа в них, ошибки отмечают неполный индекс.
 */
export async function listStorageFiles(
  root: string, exclude: (relative: string) => boolean,
  file: (relative: string, size: number) => void, signal: AbortSignal,
) {
  let partial = false;

  await walk(root, (name, stat) => {
    if (stat.isFile() && stat.nlink === 1) {
      file(name, stat.size);
    }

    return true;
  }, {
    signal,
    exclude,
    partial: () => {
      partial = true;
    },
  });

  return !partial;
}

/**
 * Запоминает состав папки и распознаёт файлы, которым нужен прежний путь.
 * Ссылки на медиа сохраняются вместе с подтверждённой целью внутри запуска.
 */
export async function snapshotStorageTree(
  source: string, preserve: boolean | 'project', signal?: AbortSignal, mount?: string,
  limit = Infinity,
) {
  const root = await fs.realpath(source);
  const hash = createHash('sha256');
  const rows = new Map<string, SnapshotRow>();
  const mediaLinks: string[] = [];
  let images = 0;

  await walk(source, (name, stat) => {
    if (path.basename(name) === '.keep') {
      throw new StorageTreeError('pinned');
    }

    if (rows.size >= limit) {
      throw new StorageTreeLimitError('review-limit');
    }

    const media = preserve !== 'project' && !stat.isDirectory() && STORAGE_MEDIA.test(name);

    if (media && !preserve) {
      throw new StorageTreeError('protected-media');
    }

    if (media && IMAGE.test(name)) {
      images++;
    }

    if (media && stat.isSymbolicLink()) {
      mediaLinks.push(name);
    }

    hash.update(JSON.stringify([name, stat.dev, stat.ino, stat.mode, stat.size,
      stat.ctimeMs, stat.mtimeMs, stat.nlink]) + '\n');
    rows.set(name, {
      name,
      stat,
      kept: media || preserve === true && stat.isSymbolicLink(),
    });

    return true;
  }, { signal, mount });

  for (const name of mediaLinks) {
    const resolved = await fs.realpath(`${source}/${name}`).catch(() => null);
    const target = resolved && rows.get(path.relative(root, resolved));

    if (!target || !target.stat.isFile()) {
      throw new StorageTreeError('protected-media');
    }

    target.kept = true;
  }

  const entries = [...rows.values()].reverse();
  const preserveRoot = entries.some((entry) => entry.kept);
  let bytes = 0;

  for (const entry of entries) {
    if (entry.kept && entry.name) {
      const dirname = path.dirname(entry.name);

      rows.get(dirname === '.' ? '' : dirname)!.kept = true;
    } else if (entry.stat.isFile() && entry.stat.nlink === 1) {
      bytes += entry.stat.blocks * 512;
    }
  }

  return {
    entries,
    bytes,
    images,
    preserveRoot,
    stamp: hash.digest('hex'),
  };
}

/**
 * Удаляет только строки проверенного снимка. Дескрипторы родителей и ID mount
 * проверяются на каждом шаге. Пустые каталоги снимаются после их содержимого.
 */
export async function removeStorageEntries(
  source: string, entries: readonly SnapshotRow[], allowedMount: string,
): Promise<void> {
  const root = await fs.open(source, STORAGE_DIRECTORY_FLAGS);
  const opened = new Map<string, FileHandle>([['.', root]]);
  const expected = new Map(entries.map((entry) => [entry.name || '.', entry.stat]));

  try {
    const mount = await storageMount(root);

    if (mount !== allowedMount || !matches(await root.stat(), expected.get('.')!, true)) {
      throw new StorageTreeError('changed');
    }

    /**
     * Открытые предки относятся к снимку. Дескриптор дочернего каталога
     * закрывается при выходе из его ветки, чтобы число fd было ограничено глубиной.
     */
    async function parentOf(relative: string): Promise<FileHandle> {
      const cached = opened.get(relative);

      if (cached) {
        return cached;
      }

      const parent = await parentOf(path.dirname(relative));
      const child = `/proc/self/fd/${parent.fd}/${path.basename(relative)}`;
      const fd = await fs.open(child, STORAGE_DIRECTORY_FLAGS);

      opened.set(relative, fd);

      if (!matches(await fd.stat(), expected.get(relative)!, true) || await storageMount(fd) !== mount) {
        throw new StorageTreeError('changed');
      }

      return fd;
    }

    for (const { name, stat, kept } of entries) {
      if (stat.isDirectory() && opened.has(name)) {
        await opened.get(name)!.close();
        opened.delete(name);
      }

      if (kept || !name) {
        continue;
      }

      const parent = await parentOf(path.dirname(name));
      const child = `/proc/self/fd/${parent.fd}/${path.basename(name)}`;
      const current = await fs.lstat(child);

      if (!matches(current, stat, stat.isDirectory() || stat.nlink > 1)) {
        throw new StorageTreeError('changed');
      }

      await checkStorageFileMount(child, current, mount);

      if (stat.isDirectory()) {
        await fs.rmdir(child);
      } else {
        await fs.unlink(child);
      }
    }
  } finally {
    for (const fd of opened.values()) {
      await fd.close();
    }
  }
}
