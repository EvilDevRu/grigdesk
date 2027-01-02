import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { openArtifactDirectory } from '../../../../shared/node/artifactRemoval.ts';
import {
  eraseStorageFolder, folderEstimate, scanStorageFolder,
  type FolderProof, type FolderSnapshot, type LinkChanges,
} from '../../../../shared/node/storageFolders.ts';
import {
  STORAGE_DIRECTORY_FLAGS, StorageTreeError, storageMount,
} from '../../../../shared/node/storageTree.ts';
import {
  STORAGE_RUN_ACTIONS, type StorageFolderPage, type StorageRun, type StorageRunAction,
} from '../../../../shared/runtime/storageCleanup.ts';
import { writeDurableFile } from '../durableFile.ts';
import type {
  ArtifactRunStorageEntry, ArtifactRunStorageInput, ArtifactRunStoragePlan,
} from './artifactRuns.ts';

type Plan = ArtifactRunStoragePlan;
type Folder = NonNullable<Plan['folder']>;
type Anchor = Awaited<ReturnType<typeof openArtifactDirectory>>;

interface FolderContext {
  input: ArtifactRunStorageInput;
  entry: Plan['entry'];
  row: ArtifactRunStorageEntry;
  anchor: Anchor;
  stat: Stats;
  approved?: Plan;
  recordEffect?: () => Promise<void>;
  onEffect: () => void;
}

/**
 * Закрепление разрешает только отдельное снятие пустой метки в корне.
 * Служебный кэш не является запуском чата, его удаляют только как кэш.
 */
export function canChooseFolder(folder: Folder, action: StorageRunAction) {
  const { row, snapshot } = folder;

  if (folder.onlyAction && action !== folder.onlyAction) {
    return false;
  }

  if (row.outcomeAt !== undefined) {
    return action === 'remove' && !row.pinned && !row.sharedCache;
  }

  if (row.pinned || action === 'unpin') {
    return row.pinned && action === 'unpin';
  }

  if (row.sharedCache) {
    return action === 'cache';
  }

  return action === 'pin' || action === 'remove' || snapshot.children.has(action);
}

/**
 * В сводке одного чата повторные имена файла также считаются один раз.
 * Числа учитывают все страницы доступных запусков, включая закреплённые.
 */
export function summarizeChats(plans: Iterable<Plan>) {
  const chats = new Map<number, Plan[]>();

  for (const plan of plans) {
    const chat = plan.folder!.row.chat;
    const group = chats.get(chat) ?? [];

    group.push(plan);
    chats.set(chat, group);
  }

  for (const group of chats.values()) {
    const { occupied } = estimateFolders(group, 'remove');

    for (const plan of group) {
      plan.folder!.row.chatBytes = occupied;
      plan.folder!.row.chatRuns = group.length;
    }
  }
}

/**
 * Итог одновременно учитывает все отмеченные запуски. Повторные имена
 * в выбранных папках одного проекта не увеличивают оценку освобождения.
 */
export function estimateFolders(plans: Iterable<Plan>, action: StorageRunAction) {
  const sizes = [];

  for (const plan of plans) {
    const { parts } = plan.folder!.snapshot;

    if (action === 'temporary' || action === 'cache') {
      sizes.push(parts[action]);
    } else {
      sizes.push(...Object.values(parts));
    }
  }

  const total = folderEstimate(sizes);

  if (action === 'pin' || action === 'unpin') {
    total.reclaimable = 0;
  }

  return total;
}

/**
 * Состояние согласуется по прежнему inode папки. Удалять произвольное
 * содержимое с именем .keep нельзя, допустима только показанная пустая метка.
 */
async function updateMarker(anchor: Anchor, snapshot: FolderSnapshot, pin: boolean) {
  const handle = await fs.open(anchor.path, STORAGE_DIRECTORY_FLAGS);

  try {
    const actual = await handle.stat();
    const marker = `/proc/self/fd/${handle.fd}/.keep`;

    if (actual.ino !== snapshot.root.ino || actual.dev !== snapshot.root.dev
      || await storageMount(handle) !== anchor.mount) {
      throw new StorageTreeError('changed');
    }

    if (pin) {
      // Метка могла появиться после повторного снимка: внешний процесс не держит
      // нашу блокировку. Такой отказ — причина pinned, а не ошибка ввода-вывода.
      const file = await fs.open(marker, 'wx', 0o600).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'EEXIST') {
          throw new StorageTreeError('pinned');
        }

        throw error;
      });

      try {
        await file.sync();
      } finally {
        await file.close();
      }
    } else {
      const current = await fs.lstat(marker);

      if (current.ino !== snapshot.marker?.ino || current.dev !== snapshot.marker.dev
        || !current.isFile() || current.size || current.nlink !== 1) {
        throw new StorageTreeError('changed');
      }

      await fs.unlink(marker);
    }

    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * При частичной очистке в карантин перемещается только зарегистрированная
 * категория. Файлы результатов и сам каталог запуска сохраняют прежние пути.
 */
async function erasePart(
  ctx: FolderContext, snapshot: FolderSnapshot, proof: FolderProof,
  action: 'cache' | 'temporary', changed: LinkChanges,
) {
  const root = path.join(ctx.entry.record.base, ctx.entry.id);
  const stat = snapshot.children.get(action)!;
  const name = action === 'temporary' ? 'tmp' : 'cache';
  const child = await openArtifactDirectory({
    root,
    rootStat: snapshot.root,
    directory: path.join(root, name),
    stat,
    signal: ctx.input.signal,
    singleMount: true,
    protectKeep: true,
  });

  try {
    if (child.mount !== ctx.anchor.mount) {
      throw new StorageTreeError('mount');
    }

    await child.remove(async (source) => {
      await rejectMarker(ctx.anchor.path);
      ctx.onEffect();
      ctx.row.bytes = await eraseStorageFolder(source, stat, child.mount!, proof, changed, {
        allowOwnerWrite: !ctx.input.automatic,
      });
    });
  } finally {
    await child.close();
  }

  // Не оставляем за удалённой категорией право на уборку вновь созданной
  // папки с тем же именем. Файловая система может повторно выдать старый inode.
  const { record, file } = ctx.entry;

  record.parts = { ...record.parts, [name]: null };
  await writeDurableFile(file, JSON.stringify(record));
  ctx.row.retain = true;
}

/**
 * Между переносом временных файлов и первым удалением закрепление всё ещё
 * должно защитить запуск. Проверяем исходный корень через удержанного родителя.
 */
async function rejectMarker(root: string) {
  const marker = await fs.lstat(root + '/.keep').catch((error: NodeJS.ErrnoException) => {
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
 * Из общего обхода на диск попадают только эффекты после durable-записи.
 * Проверка снимка и повторная проверка блокировок выполнены до первого изменения.
 */
async function applyFolder(ctx: FolderContext, snapshot: FolderSnapshot, proof: FolderProof) {
  const { row, anchor, entry, input } = ctx;
  const { action, changed } = ctx.approved!.folder!;

  if (!action || !changed || !canChooseFolder(ctx.approved!.folder!, action)) {
    throw new StorageTreeError('changed');
  }

  await ctx.recordEffect?.();
  input.signal.throwIfAborted();

  if (action === 'pin' || action === 'unpin') {
    await updateMarker(anchor, snapshot, action === 'pin');
    row.pinOnly = true;
    row.bytes = 0;
  } else if (action !== 'remove' && entry.record.layout !== 'cache') {
    await erasePart(ctx, snapshot, proof, action, changed);

    if (ctx.approved!.folder!.alsoCache && action === 'temporary') {
      const previous = row.bytes ?? 0;

      await erasePart(ctx, snapshot, proof, 'cache', changed);
      row.bytes = previous + (row.bytes ?? 0);
    }
  } else {
    await anchor.remove(async (source) => {
      ctx.onEffect();
      row.bytes = await eraseStorageFolder(source, snapshot.root, anchor.mount!, proof, changed, {
        allowOwnerWrite: !input.automatic,
      });
    });
    await fs.rm(entry.file, { force: true });
  }
}

/**
 * Хранит счётчики и отпечаток запуска или запрошенной категории. Пофайловый лимит
 * и сверка копий не участвуют даже при нескольких миллионах записей.
 */
export async function inspectFolder(ctx: FolderContext): Promise<ArtifactRunStorageEntry> {
  const { entry, row, anchor, input, approved } = ctx;
  const proof: FolderProof | undefined = approved ? new Map() : undefined;
  const managed = entry.record.layout === 'split';
  const sharedCache = entry.record.layout === 'cache';
  const snapshot = await scanStorageFolder(anchor.path, {
    mount: anchor.mount!,
    expected: ctx.stat,
    managed,
    parts: entry.record.parts,
    sharedCache,
    onlyPart: input.action === 'remove' ? undefined : input.action,
    disposableOnly: input.disposableOnly,
    signal: input.signal,
    proof,
    changed: approved?.folder?.changed,
    progress: input.progress,
  });
  const directory = path.join(entry.record.base, entry.id);

  if (snapshot.root.dev !== ctx.stat.dev || snapshot.root.ino !== ctx.stat.ino
    || await fs.realpath(anchor.path) !== directory) {
    throw new StorageTreeError('changed');
  }

  if (snapshot.blocked) {
    return { ...row, reason: snapshot.blocked };
  }
  if (input.interrupted) {
    if (snapshot.marker) {
      return { ...row, reason: 'pinned' };
    }
    if (!entry.outcome || snapshot.newest > input.cutoff) {
      return { ...row, reason: entry.outcome ? 'young' : 'unfinished' };
    }
  }

  if (approved) {
    if (snapshot.marker && approved.folder?.action !== 'unpin') {
      return { ...row, reason: 'pinned' };
    }

    const root = await fs.lstat(input.root);

    if (root.dev !== input.rootStat.dev || root.ino !== input.rootStat.ino
      || snapshot.stamp !== approved.stamp || !approved.folder) {
      throw new StorageTreeError('changed');
    }

    await applyFolder(ctx, snapshot, proof!);

    return row;
  }

  const parts = snapshot.parts;
  const run: StorageRun = {
    ...entry.group ?? { id: 0, chat: 0 },
    ...folderEstimate(Object.values(parts)),
    actions: [],
    title: entry.title,
    finishedAt: entry.record.finishedAt,
    ...(entry.outcome ? { outcomeAt: entry.outcome.at } : {}),
    sharedCache,
    managed,
    pinned: !!snapshot.marker,
    parts: {
      results: folderEstimate([parts.results]),
      temporary: folderEstimate([parts.temporary]),
      cache: folderEstimate([parts.cache]),
      other: folderEstimate([parts.other]),
    },
  };
  const folder = {
    snapshot,
    row: run,
    onlyAction: input.action,
  };

  run.actions = STORAGE_RUN_ACTIONS.filter((action) => canChooseFolder(folder, action));

  if (!run.actions.length) {
    return { ...row, reason: run.pinned ? 'pinned' : 'preserved' };
  }

  return {
    ...row,
    run,
    bytes: run.pinned ? 0 : run.reclaimable,
    plan: {
      entry,
      stamp: snapshot.stamp,
      folder,
    },
  };
}

/**
 * Просмотр папки внутри окна не запускает файловый менеджер другой машины.
 * Каждая часть пути открывается без перехода по ссылке. Содержимое файлов не читается.
 */
export async function browseStorageFolder(
  plan: Plan, relative: string, offset: number, root: string, rootStat: Stats,
): Promise<StorageFolderPage> {
  const parts = relative ? relative.split('/') : [];

  if (parts.length > 64 || parts.some((name) => !name || name === '.' || name === '..'
    || name.includes('\0') || name === '.git' || name === '.state')) {
    throw new StorageTreeError('changed');
  }

  const directory = path.join(plan.entry.record.base, plan.entry.id);
  const stat = plan.folder!.snapshot.root;
  const anchor = await openArtifactDirectory({
    root,
    rootStat,
    directory,
    stat,
    singleMount: true,
  });
  const handles = [];

  try {
    let source = anchor.path;

    for (const component of ['', ...parts]) {
      const fd = await fs.open(component ? source + '/' + component : source, STORAGE_DIRECTORY_FLAGS);

      handles.push(fd);

      if (await storageMount(fd) !== anchor.mount || !component && (await fd.stat()).ino !== stat.ino) {
        throw new StorageTreeError('changed');
      }

      source = `/proc/self/fd/${fd.fd}`;
    }

    const names = (await fs.readdir(source)).filter((name) => name !== '.git' && name !== '.state').sort();
    const entries = [];

    for (const name of names.slice(offset, offset + 100)) {
      const child = await fs.lstat(source + '/' + name);

      entries.push({
        name,
        directory: child.isDirectory(),
        bytes: child.blocks * 512,
      });
    }

    return {
      path: path.join(directory, relative),
      entries,
      next: offset + entries.length < names.length ? offset + entries.length : null,
    };
  } finally {
    await Promise.all(handles.map((handle) => handle.close()));
    await anchor.close();
  }
}
