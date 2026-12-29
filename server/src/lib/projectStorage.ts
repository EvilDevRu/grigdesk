import { constants, type Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { CHAT_ARTIFACT_RUN_ID, CHAT_ARTIFACT_RUNS } from '../../../shared/node/chatArtifactLayout.ts';
import { sha256File } from '../../../shared/node/hash.ts';
import {
  listStorageFiles, measureStorageTree, STORAGE_DIRECTORY_FLAGS, storageMount, StorageTreeError,
  type SnapshotRow,
} from '../../../shared/node/storageTree.ts';
import type { ProjectSummary } from '../../../shared/runtime/projectsContracts.ts';
import type {
  StorageFileKind, StorageProjectFile, StorageProjectReview, StorageProjectUsage, StorageRow,
} from '../../../shared/runtime/storageCleanup.ts';
import { PROFILE_RE } from './profiles.ts';

export type StorageProject = Pick<ProjectSummary, 'id' | 'title' | 'repos' | 'revision'>;
type Copy = NonNullable<StorageProjectFile['copy']>;
type Bucket = {
  files: Copy[];
  hashes?: Map<string, { copy: Copy; identity: string }>;
};

const EXCLUDED = new Set(['node_modules', '__pycache__', 'dist', 'build', 'target', 'tmp', 'cache']);
const MAX_INDEX = 300_000;
const MAX_FILES = 250_000;
const FILE_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

function sameFile(stat: Stats, initial: Stats) {
  return stat.isFile() && stat.nlink === 1 && stat.ino === initial.ino && stat.dev === initial.dev
    && stat.ctimeMs === initial.ctimeMs && stat.mtimeMs === initial.mtimeMs && stat.size === initial.size;
}

/**
 * Категории нужны только для диаграммы. Ни расширение, ни название файла
 * не участвуют в решении, есть ли независимая копия.
 */
function fileKind(name: string): StorageFileKind {
  const ext = path.extname(name).toLowerCase();

  if (/^\.(blend\d*|gltf|glb|fbx|usd[ac]?|stl|obj)$/u.test(ext)) {
    return 'models';
  }

  if (/^\.(png|jpe?g|gif|webp|avif|bmp|tiff?)$/u.test(ext)) {
    return 'images';
  }

  if (/^\.(mp4|mov|mkv|avi|webm|m4v)$/u.test(ext)) {
    return 'video';
  }

  return /^\.(zip|7z|tar|gz|bz2|xz|rar|zst)$/u.test(ext) ? 'archives' : 'other';
}

function usage(id: string): StorageProjectUsage {
  return {
    id,
    bytes: 0,
    folders: 0,
    types: {
      models: 0,
      images: 0,
      video: 0,
      archives: 0,
      other: 0,
    },
  };
}

/**
 * В общий объём входят также служебные блоки каталогов и защищённые запуски.
 * Оценка удаления рассчитывается отдельно, только по обычным файлам с одним именем.
 */
function count(item: StorageProjectUsage, name: string, stat: Stats, bytes: number) {
  item.bytes += bytes;
  item.types[stat.isFile() ? fileKind(name) : 'other'] += bytes;

  if (stat.isDirectory() && CHAT_ARTIFACT_RUN_ID.test(name)) {
    item.folders++;
  }
}

/**
 * Группирует данные в ходе существующего обхода без нового сканирования диска.
 * Учитывается только штатный корень чатов внутри раздела артефактов.
 */
export function projectInventory() {
  const projects = new Map<string, StorageProjectUsage>();
  const prefix = CHAT_ARTIFACT_RUNS + '/projects/';

  return {
    /**
     * Первый сегмент после служебной папки определяет группу. Папки
     * без проекта и посторонние темы не меняют сводку по проектам.
     */
    measure(name: string, stat: Stats, bytes: number) {
      if (!name.startsWith(prefix)) {
        return;
      }

      const rest = name.slice(prefix.length);
      const id = rest.split('/', 1)[0]!;

      if (!PROFILE_RE.test(id) || rest === id && !stat.isDirectory()) {
        return;
      }

      const item = projects.get(id) ?? usage(id);

      count(item, rest.slice(id.length + 1), stat, bytes);
      projects.set(id, item);
    },
    sorted: () => [...projects.values()].sort((a, b) => b.bytes - a.bytes),
  };
}

/**
 * Читает байты только через закреплённые дескрипторы исходного дерева.
 * Подмена предка, bind-маунт, спецфайл или несколько имён не доказывают копию.
 */
async function digest(
  root: string, name: string, signal: AbortSignal, expected?: Stats,
) {
  const parts = name.split(path.sep);
  const leaf = parts.pop();

  if (!leaf || [...parts, leaf].some((item) => !item || item === '..' || item === '.')) {
    throw new StorageTreeError('changed');
  }

  const handles = [await fs.open(root, STORAGE_DIRECTORY_FLAGS)];

  try {
    let dir = handles[0]!;
    const mount = await storageMount(dir);

    for (const part of parts) {
      dir = await fs.open('/proc/self/fd/' + dir.fd + '/' + part, STORAGE_DIRECTORY_FLAGS);
      handles.push(dir);

      if (await storageMount(dir) !== mount) {
        throw new StorageTreeError('mount');
      }
    }

    const source = '/proc/self/fd/' + dir.fd + '/' + leaf;
    const info = await fs.lstat(source);

    if (!info.isFile() || info.nlink !== 1) {
      throw new StorageTreeError('changed');
    }

    const file = await fs.open(source, FILE_FLAGS);

    handles.push(file);

    const initial = expected ?? info;
    const target = '/proc/self/fd/' + file.fd;

    if (!sameFile(await file.stat(), initial) || await storageMount(file) !== mount
      || await fs.realpath(target) !== path.join(root, name)) {
      throw new StorageTreeError('changed');
    }

    const hash = await sha256File(target, signal);

    if (!sameFile(await file.stat(), initial) || await fs.realpath(target) !== path.join(root, name)) {
      throw new StorageTreeError('changed');
    }

    return {
      hash,
      identity: info.dev + ':' + info.ino,
      stat: info,
    };
  } finally {
    await Promise.all(handles.map((handle) => handle.close()));
  }
}

/**
 * Сверяет один выбранный проект с его зарегистрированными рабочими копиями.
 * Окно получает номер строки и метку копии, но не задаёт путь для обхода или удаления.
 */
export class ProjectStorageReview {
  readonly summary: StorageProjectReview;
  readonly directory: string;
  readonly snapshotLimit = MAX_FILES + 1;
  private readonly protectedPaths = new Set<string>();
  private readonly roots = new Map<string, string>();
  private readonly bySize = new Map<number, Bucket>();
  private readonly sizes = new Set<number>();
  private sequence = 0;
  private readonly signal: AbortSignal;
  private readonly source: StorageProject;

  constructor(
    source: StorageProject, artifacts: string, signal: AbortSignal, compared: boolean, grouped = false,
  ) {
    this.source = {
      id: source.id,
      revision: source.revision,
      title: source.title,
      repos: source.repos.map((repo) => ({ ...repo })),
    };
    this.signal = signal;
    this.directory = path.join(artifacts, CHAT_ARTIFACT_RUNS, 'projects', source.id);
    this.summary = {
      ...usage(source.id),
      title: source.title,
      compared,
      grouped,
      checkedRoots: 0,
      totalRoots: source.repos.length,
      indexedFiles: 0,
      copiedBytes: 0,
      copiedFiles: 0,
      partial: false,
    };
  }

  get revision() {
    return this.source.revision;
  }

  matches(project: StorageProject) {
    return project.id === this.source.id && project.revision === this.source.revision
      && JSON.stringify(project.repos) === JSON.stringify(this.source.repos);
  }

  /**
   * Рабочую копию, оказавшуюся внутри каталога запуска, нельзя принять
   * за расходный результат. Защищаем и настроенный путь, и его реальную цель.
   */
  protects(directory: string) {
    for (const root of this.protectedPaths) {
      if (root === directory || root.startsWith(directory + path.sep)
        || directory.startsWith(root + path.sep)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Отдельный замер проекта включает и папки без допуска к удалению.
   * В индекс не попадают корни ОС, ссылки, данные приложения и служебные ветки.
   */
  async prepare(excluded: string[]) {
    const real = await fs.realpath(this.directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        throw error;
      }

      return null;
    });

    if (real === null) {
      return;
    }

    if (real !== this.directory) {
      throw new StorageTreeError('changed');
    }

    const result = await measureStorageTree(real, new Set(), new Set(excluded), this.signal,
      (name, stat, bytes) => {
        count(this.summary, name, stat, bytes);

        if (this.summary.compared && stat.isFile() && stat.nlink === 1 && this.sizes.size < MAX_FILES) {
          this.sizes.add(stat.size);
        }
      });

    this.summary.partial = result.partial || this.sizes.size >= MAX_FILES;

    for (const repo of this.source.repos) {
      this.signal.throwIfAborted();

      const root = path.resolve(repo.dir);
      const actual = await fs.realpath(root).catch(() => null);

      this.protectedPaths.add(root);
      this.protectedPaths.add(actual ?? root);

      if (!this.summary.compared) {
        continue;
      }

      const invalid = !path.isAbsolute(repo.dir) || root === path.parse(root).root
        || excluded.some((dir) => root === dir || root.startsWith(dir + path.sep));

      if (invalid || actual !== root) {
        this.summary.partial = true;
        continue;
      }

      if ([...this.roots.values()].includes(root)) {
        this.summary.checkedRoots++;
        continue;
      }

      this.roots.set(repo.key, root);

      const complete = !this.sizes.size || await this.index(repo.key, root, excluded).catch(() => false);

      this.signal.throwIfAborted();

      if (complete) {
        this.summary.checkedRoots++;
      } else {
        this.summary.partial = true;
      }
    }
  }

  /**
   * Сканирование рабочих копий хранит только имена и длины. Потоковое чтение
   * понадобится лишь для тех размеров, которые встретились и среди артефактов.
   */
  private async index(repo: string, root: string, excluded: string[]) {
    const skip = (name: string) => {
      const base = path.basename(name);

      return base.startsWith('.') || EXCLUDED.has(base) || excluded.includes(path.join(root, name))
        || this.summary.indexedFiles >= MAX_INDEX;
    };

    const complete = await listStorageFiles(root, skip, (name, size) => {
      this.summary.indexedFiles++;

      if (!this.sizes.has(size)) {
        return;
      }

      const bucket = this.bySize.get(size) ?? { files: [] };

      bucket.files.push({ repo, name });
      this.bySize.set(size, bucket);
    }, this.signal);

    return complete && this.summary.indexedFiles < MAX_INDEX;
  }

  /**
   * Ошибка чтения одной пары оставляет её без отметки о совпадении.
   * Для одинаковых размеров рабочие копии хешируются единожды за просмотр.
   */
  private async compare(root: string, item: SnapshotRow) {
    const bucket = this.bySize.get(item.stat.size);

    if (!bucket || !item.stat.isFile() || item.stat.nlink !== 1) {
      return undefined;
    }

    if (!bucket.hashes) {
      bucket.hashes = new Map();

      for (const copy of bucket.files) {
        try {
          const { hash, identity } = await digest(this.roots.get(copy.repo)!, copy.name, this.signal);

          bucket.hashes.set(hash, { copy, identity });
        } catch {
          this.signal.throwIfAborted();
          this.summary.partial = true;
        }
      }
    }

    try {
      const { hash, identity } = await digest(root, item.name, this.signal, item.stat);
      const match = bucket.hashes.get(hash);

      return match && match.identity !== identity ? match.copy : undefined;
    } catch {
      this.signal.throwIfAborted();
      this.summary.partial = true;

      return undefined;
    }
  }

  /**
   * Номер считается только в границах снятого списка. Для пустого запуска
   * отдельная строка даёт возможность удалить сам каталог в полном режиме.
   */
  async inspect(root: string, entries: SnapshotRow[], finishedAt: number) {
    const items = entries.filter((entry) => !entry.stat.isDirectory());
    const rows: StorageRow[] = [];

    if (this.sequence + Math.max(1, items.length) > MAX_FILES) {
      this.summary.partial = true;

      return null;
    }

    for (const item of items.length ? items : [entries.at(-1)!]) {
      this.signal.throwIfAborted();

      const copy = await this.compare(root, item);
      const bytes = item.stat.isFile() && item.stat.nlink === 1 ? item.stat.blocks * 512 : 0;

      if (copy) {
        this.summary.copiedFiles++;
        this.summary.copiedBytes += bytes;
      }

      rows.push({
        path: path.basename(root),
        status: 'candidate',
        reason: null,
        bytes,
        file: {
          id: ++this.sequence,
          name: item.name,
          finishedAt,
          copy,
        },
      });
    }

    return rows;
  }

  /**
   * Во время сравнения крупных файлов в подкаталоге мог появиться .keep или
   * новый результат. Проверяем состав всех папок до первого удаления в запуске.
   */
  private async verifyDirectories(root: string, entries: SnapshotRow[]) {
    for (const { name, stat } of entries) {
      if (!stat.isDirectory()) {
        continue;
      }

      this.signal.throwIfAborted();

      const directory = path.join(root, name);
      const current = await fs.lstat(directory).catch(() => null);

      if (!current?.isDirectory() || current.ino !== stat.ino || current.dev !== stat.dev) {
        throw new StorageTreeError('changed');
      }

      if (current.ctimeMs !== stat.ctimeMs || current.mtimeMs !== stat.mtimeMs) {
        const pinned = await fs.lstat(path.join(directory, '.keep')).catch(() => null);

        throw new StorageTreeError(pinned ? 'pinned' : 'changed');
      }
    }
  }

  /**
   * Сверка повторяется под блокировкой запуска. При потере хотя бы одной
   * обещанной копии весь запуск пропускается, объём не засчитывается.
   */
  async verify(root: string, entries: SnapshotRow[], selected: StorageRow[]) {
    const byName = new Map(entries.map((entry) => [entry.name, entry]));
    const copies = new Map<string, Stats>();

    for (const row of selected) {
      this.signal.throwIfAborted();

      const file = row.file!;
      const item = byName.get(file.name);

      if (!item) {
        throw new StorageTreeError('changed');
      }

      if (file.copy) {
        try {
          const copy = this.roots.get(file.copy.repo)!;
          const original = await digest(root, file.name, this.signal, item.stat);
          const target = await digest(copy, file.copy.name, this.signal);

          if (original.hash !== target.hash || original.identity === target.identity) {
            throw new StorageTreeError('changed');
          }

          copies.set(path.join(copy, file.copy.name), target.stat);
        } catch {
          this.signal.throwIfAborted();

          throw new StorageTreeError('changed');
        }
      }
    }

    if (copies.size) {
      await this.verifyDirectories(root, entries);
    }

    // Пока читались последние крупные файлы, первые копии могли исчезнуть.
    // Ещё раз проверяем именно те имена и inode, которые увидим сразу перед удалением.
    for (const [file, stat] of copies) {
      this.signal.throwIfAborted();

      const current = await fs.lstat(file).catch(() => null);

      if (!current || !sameFile(current, stat) || await fs.realpath(file).catch(() => null) !== file) {
        throw new StorageTreeError('changed');
      }
    }
  }

  releaseIndex() {
    this.bySize.clear();
    this.sizes.clear();
  }

  /**
   * После удаления заново измеряет оставшиеся блоки, включая закреплённые
   * и завершившиеся за время проверки папки. Неполное число в отчёт не попадает.
   */
  async remaining() {
    if (await fs.realpath(this.directory) !== this.directory) {
      return undefined;
    }

    const item = usage(this.source.id);
    const result = await measureStorageTree(this.directory, new Set(), new Set(), this.signal,
      (name, stat, bytes) => count(item, name, stat, bytes));

    return result.partial ? undefined : item;
  }
}
