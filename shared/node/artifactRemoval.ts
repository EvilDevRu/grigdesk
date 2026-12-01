import { randomBytes } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import fs from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { storageMount, StorageTreeError } from './storageTree.ts';

interface ArtifactRemovalOptions {
  root: string;
  directory: string;
  rootStat: Stats;
  stat: Stats;
  signal?: AbortSignal;
  singleMount?: boolean;
  protectKeep?: boolean;
}

function sameDirectory(stat: Stats, expected: Stats): boolean {
  return stat.isDirectory() && stat.ino === expected.ino && stat.dev === expected.dev;
}

/**
 * Проверяет маркер внутри уже перенесённой папки. Успевшее записаться по
 * прежнему имени закрепление будет видно до первого удаления содержимого.
 */
async function rejectPinnedArtifact(directory: string): Promise<void> {
  const marker = await fs.lstat(`${directory}/.keep`).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error;
    }

    return null;
  });

  if (marker) {
    throw new StorageTreeError('pinned');
  }
}

/**
 * Каждый структурный предок открывается от уже закреплённого fd без перехода по symlink.
 * Подмена исходного пути после открытия не перенаправляет последующее удаление наружу.
 */
async function openParent(options: ArtifactRemovalOptions, handles: FileHandle[]): Promise<FileHandle> {
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  let parent = await fs.open(options.root, flags);

  handles.push(parent);

  if (!sameDirectory(await parent.stat(), options.rootStat)) {
    throw Object.assign(new Error('Корень уборки заменён'), { code: 'ENOENT' });
  }

  const mount = options.singleMount ? await storageMount(parent) : null;

  const segments = path.relative(options.root, options.directory).split(path.sep);

  if (segments.some((segment) => !segment || segment === '..')) {
    throw new Error('Удаление требует дочерний каталог выбранного корня');
  }

  for (const segment of segments.slice(0, -1)) {
    options.signal?.throwIfAborted();
    parent = await fs.open(`/proc/self/fd/${parent.fd}/${segment}`, flags);
    handles.push(parent);

    if (mount && await storageMount(parent) !== mount) {
      throw new StorageTreeError('mount');
    }
  }

  return parent;
}

/**
 * Корень и родитель открыты до захвата candidate lock и живут до его release.
 * Один fd закрепляет и sidecar lock, и quarantine, поэтому подмена предка не меняет ни один эффект.
 */
export async function openArtifactDirectory(options: ArtifactRemovalOptions) {
  const handles: FileHandle[] = [];
  let parent: FileHandle;
  let mount: string | undefined;

  try {
    parent = await openParent(options, handles);
    mount = options.singleMount ? await storageMount(parent) : undefined;
  } catch (error) {
    for (const handle of handles.reverse()) {
      await handle.close();
    }

    throw error;
  }

  const source = `/proc/self/fd/${parent.fd}/${path.basename(options.directory)}`;

  return {
    path: source,
    mount,
    /**
     * Atomic rename отделяет leaf от публичного имени; inode сверяется уже после переноса.
     * Чужая замена не удаляется, а ошибка удаления по возможности возвращает остатки назад.
     */
    async remove(erase?: (quarantine: string) => Promise<void>): Promise<void> {
      const quarantine = `${source}.cleanup-${randomBytes(16).toString('hex')}`;

      if (!sameDirectory(await fs.lstat(source), options.stat)) {
        throw Object.assign(new Error('Каталог уборки заменён'), { code: 'ENOENT' });
      }

      options.signal?.throwIfAborted();
      await fs.rename(source, quarantine);

      try {
        if (!sameDirectory(await fs.lstat(quarantine), options.stat)) {
          throw Object.assign(new Error('Перенесённый каталог заменён'), { code: 'ENOENT' });
        }

        if (options.protectKeep) {
          await rejectPinnedArtifact(quarantine);
        }

        if (erase) {
          await erase(quarantine);
          await fs.rmdir(quarantine);
        } else {
          await fs.rm(quarantine, { recursive: true });
        }
      } catch (error) {
        // Неполное удаление оставляет читаемые остатки под прежним именем, если оно свободно.
        // При внешней замене имени случайный quarantine сохраняется для повторной явной уборки.
        const restored = !await fs.lstat(source).catch(() => null)
          && await fs.rename(quarantine, source).then(() => true, () => false);

        if (error instanceof StorageTreeError && error.reason === 'pinned' && !restored) {
          throw new StorageTreeError('changed');
        }

        throw error;
      }
    },
    /**
     * Вызывающий сначала освобождает lock, использующий этот же fd в своём пути.
     * Повторное закрытие не обходит список дескрипторов второй раз.
     */
    async close(): Promise<void> {
      for (const handle of handles.splice(0).reverse()) {
        await handle.close();
      }
    },
  };
}
