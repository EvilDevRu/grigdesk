import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  cleanupArtifacts, DEFAULT_ARTIFACT_RETENTION_MS, DEFAULT_KEEP_GENERATIONS,
  type CleanupEntry, type StorageTopic,
} from '../../../shared/node/artifactsCleanup.ts';
import { CHAT_ARTIFACT_CACHE_ID, CHAT_ARTIFACT_RUN_ID, CHAT_ARTIFACT_RUNS }
  from '../../../shared/node/chatArtifactLayout.ts';
import { sha256 } from '../../../shared/node/hash.ts';
import { measureStorageTree, StorageTreeError } from '../../../shared/node/storageTree.ts';
import {
  MAX_STORAGE_SELECTION, MIN_INTERRUPTED_AGE_MS, STORAGE_CATEGORIES, STORAGE_CLEANUP_ACTIONS,
  STORAGE_RUN_ACTIONS,
} from '../../../shared/runtime/storageCleanup.ts';
import type {
  StorageInventory, StorageLimits, StorageOperation, StoragePageView, StorageProjectChoice, StorageRow,
  StorageSelection, StorageFolderRequest, StorageFolderChoice, StorageMachineEdit, StorageCategory,
} from '../../../shared/runtime/storageCleanup.ts';
import type {
  ArtifactRunStorageEntry, ArtifactRunStoragePlan, ChatArtifactRuns,
} from './chat/artifactRuns.ts';
import { browseStorageFolder, canChooseFolder, estimateFolders, summarizeChats }
  from './chat/artifactFolders.ts';
import { folderEstimate, type LinkChanges } from '../../../shared/node/storageFolders.ts';
import { writeDurableFile } from './durableFile.ts';
import { PROFILE_RE } from './profiles.ts';
import { ProjectStorageReview, projectInventory, type StorageProject } from './projectStorage.ts';
import { capacity } from './storageBudget.ts';

const DAY = 24 * 60 * 60 * 1000;
const PREVIEW_LIFETIME = 30 * 60 * 1000;
const PAGE_SIZE = 100;

interface Roots {
  directory: string;
  stat: Stats;
  protectedPaths: string[];
  repositories?: string[];
  topics?: boolean;
}

interface Job {
  cancel?: AbortController;
  state: StorageOperation;
  rows: StorageRow[];
  owner: string;
  pending: string | null;
}

interface Preview {
  signal: AbortSignal;
  folders?: StorageFolderRequest;
  job: Job;
  roots: Roots;
  selection: StorageSelection;
  now: number;
  runs: Map<string, ArtifactRunStoragePlan>;
  caches: Map<string, StorageTopic>;
  project?: ProjectStorageReview;
}

type ListedProject = Pick<StorageProject, 'id' | 'title'> & Partial<Pick<StorageProject, 'repos'>>;

interface Options {
  machine: string;
  dataHome: string;
  dataStateDir: string;
  artifacts: string;
  runs: ChatArtifactRuns;
  areas: Record<StorageInventory['areas'][number]['kind'], readonly string[]>;
  protectedPaths: readonly string[];
  project?: (id: string) => Promise<StorageProject>;
  projects?: () => Promise<ListedProject[]>;
  applicationRoot?: string;
}

interface ProjectApproval {
  projectId: string;
  choice: StorageProjectChoice;
}

type JournalEvent = {
  job: StorageOperation;
  owner: string;
  approval: string;
}
  | { pending: string } | { row: StorageRow } | { result: StorageOperation };

export class StorageRequestError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

/**
 * Сравнивает пути по границе сегмента. Проверка в обе стороны не даёт удалить
 * ни защищённый каталог, ни дерево, которое его содержит.
 */
function within(root: string, child: string): boolean {
  const relative = path.relative(root, child);

  return relative === '' || relative !== '..'
    && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/**
 * Общая сводка считается из подтверждённых строк. При частичном удалении
 * неопределённый объём не попадает в сумму освобождённого места.
 */
function addRow(job: Job, row: StorageRow) {
  job.rows.push(row);
  job.state.processed++;

  if (['candidate', 'deleted', 'pinned', 'unpinned'].includes(row.status)) {
    job.state.candidates++;
    job.state.bytes += row.bytes ?? 0;
    job.state.images += row.images ?? 0;

    if (row.pinOnly && row.status !== 'unpinned') {
      job.state.pins = (job.state.pins ?? 0) + 1;
    }
  } else if (row.status === 'skipped') {
    job.state.skipped++;
  } else {
    job.state.errors++;
  }
}

/**
 * Один файловый эффект может начаться до сбоя. Если строка с исходом так
 * и не записалась, отчёт показывает папку и не начисляет освобождённые байты.
 */
function addUnknownOutcome(job: Job) {
  if (job.pending !== null) {
    addRow(job, {
      path: job.pending,
      bytes: null,
      status: 'error',
      reason: 'unknown-outcome',
    });
  }
}

/**
 * Результат из реестра использует ту же проекцию, что и кэши. В ответе
 * присутствует только относительный путь, без ключа чата и файла реестра.
 */
function runRow(
  entry: ArtifactRunStorageEntry, preview: boolean, action?: StorageOperation['action'],
): StorageRow {
  const error = entry.reason === 'io-error' || entry.reason === 'partial';
  const success = preview ? 'candidate' : action === 'unpin' ? 'unpinned'
    : entry.pinOnly ? 'pinned' : 'deleted';

  return {
    run: entry.run,
    path: entry.path,
    bytes: entry.bytes,
    images: entry.images,
    retain: entry.retain,
    pinOnly: entry.pinOnly,
    reason: entry.reason,
    status: error ? 'error' : entry.reason ? 'skipped' : success,
  };
}

/**
 * Преобразует статусы штатной уборки в общий экранный отчёт. Причины
 * остаются машинными кодами, которые переводит клиент.
 */
function cacheRow(entry: CleanupEntry): StorageRow {
  return { ...entry, status: entry.status === 'would-delete' ? 'candidate' : entry.status };
}

/**
 * Файлы выбираются из серверного снимка. Неверный или чужой номер запрещает
 * всю операцию, а не превращается в выбор по умолчанию или пустой фильтр.
 */
function chooseProjectFiles(preview: Preview, choice: StorageProjectChoice) {
  if (preview.project?.summary.grouped) {
    return chooseFolders(preview, choice, true);
  }

  const { mode, fileIds, acceptLoss } = choice;
  const selected = new Set(fileIds);
  const runs = new Map<string, ArtifactRunStoragePlan>();

  if (choice.runIds !== undefined || choice.action !== undefined
    || !['safe', 'selective', 'full'].includes(mode)
    || (mode === 'selective' ? !selected.size || selected.size !== fileIds?.length : fileIds !== undefined)) {
    throw new StorageRequestError('invalid-selection', 400);
  }

  let risky = mode === 'full';

  for (const [directory, plan] of preview.runs) {
    const all = plan.files!;
    const files = all.filter((row) => mode === 'selective' ? selected.delete(row.file!.id)
      : mode === 'full' || !!row.file!.copy);

    if (files.length) {
      risky ||= files.some((row) => !row.file!.copy);
      runs.set(directory, {
        ...plan,
        files,
        partial: files.length !== all.length,
      });
    }
  }

  if (selected.size || !runs.size) {
    throw new StorageRequestError('invalid-selection', 400);
  }

  if (risky && acceptLoss !== true) {
    throw new StorageRequestError('confirm-loss', 409);
  }

  return { ...preview, runs };
}

/**
 * Номера папок относятся только к текущему снимку. Выбор из другой вкладки,
 * подмена режима и смешение со списком файлов отклоняются до первого эффекта.
 */
function chooseFolders(preview: Preview, choice: StorageProjectChoice, commit: boolean) {
  const { action, runIds } = choice;
  const selected = new Set(runIds);

  if ((!preview.project?.summary.grouped && preview.folders?.scope !== 'runs')
    || choice.mode !== 'runs' || choice.fileIds !== undefined
    || !action || !STORAGE_RUN_ACTIONS.includes(action)
    || !selected.size || selected.size !== runIds?.length || selected.size > MAX_STORAGE_SELECTION) {
    throw new StorageRequestError('invalid-selection', 400);
  }

  if (commit && action !== 'pin' && choice.acceptLoss !== true) {
    throw new StorageRequestError('confirm-loss', 409);
  }

  const changed: LinkChanges = new Map();
  const runs = new Map<string, ArtifactRunStoragePlan>();

  for (const [directory, plan] of preview.runs) {
    const folder = plan.folder;

    if (folder && selected.has(folder.row.id) && canChooseFolder(folder, action)) {
      selected.delete(folder.row.id);
      runs.set(directory, {
        ...plan,
        folder: {
          ...folder,
          action,
          changed,
        },
      });
    }
  }

  if (selected.size) {
    throw new StorageRequestError('invalid-selection', 400);
  }

  return { ...preview, runs };
}

/**
 * Номера обычных тем существуют только в текущем просмотре. Путь до каталога
 * и отпечаток для карантина всегда берутся из серверной карты кандидатов.
 */
function chooseTopics(preview: Preview, choice: StorageFolderChoice) {
  const selected = new Set(choice.ids);
  const caches = new Map<string, StorageTopic>();

  if (choice.action !== 'remove' || !selected.size || selected.size !== choice.ids.length
    || selected.size > MAX_STORAGE_SELECTION) {
    throw new StorageRequestError('invalid-selection', 400);
  }

  for (const row of preview.job.rows) {
    const topic = preview.caches.get(row.path);

    if (row.topicId && topic && selected.delete(row.topicId)) {
      caches.set(row.path, topic);
    }
  }

  if (selected.size) {
    throw new StorageRequestError('invalid-selection', 400);
  }

  const estimate = folderEstimate(Array.from(caches.values(), (topic) => topic.size));

  return { approved: { ...preview, caches }, estimate };
}

/**
 * Окно и терминал используют одну проверку доступных действий и один расчёт
 * общих блоков. Терминал дополнительно сверяет состав выбора между двумя вызовами.
 */
function selectFolders(preview: Preview, choice: StorageFolderChoice) {
  if (preview.folders?.scope === 'topics') {
    return chooseTopics(preview, choice);
  }

  const approved = chooseFolders(preview, {
    mode: 'runs',
    runIds: choice.ids,
    action: choice.action,
  }, false);

  return { approved, estimate: estimateFolders(approved.runs.values(), choice.action) };
}

/**
 * Привязка к стабильным путям, действию и состоянию папок позволяет повторить
 * расчёт в новой короткой сессии без сохранения cookie. Сам код не даёт прав доступа.
 */
function selectionCode(approved: Preview, action: StorageFolderChoice['action']) {
  const { roots, folders, project, runs, caches } = approved;
  const items = [
    ...Array.from(runs, ([name, plan]) => plan.entry.outcome
      ? [name, plan.stamp, plan.entry.record, plan.entry.outcome] : [name, plan.stamp, plan.entry.record]),
    ...Array.from(caches, ([name, topic]) => [name, topic.stamp]),
  ];

  items.sort(([a], [b]) => String(a) < String(b) ? -1 : String(a) === String(b) ? 0 : 1);

  return sha256(JSON.stringify([
    roots.directory, roots.stat.dev, roots.stat.ino, folders?.scope, folders?.projectId !== undefined,
    folders?.projectId, project?.revision, folders?.olderThanMs, folders?.keepGenerations, action, items,
  ]));
}

export class StorageCleanupService {
  private inventory: StorageInventory | null = null;
  private active: Job | null = null;
  private latest: Job | null = null;
  private preview: Preview | null = null;
  private lastPreview: Job | null = null;
  private lastInventory: Job | null = null;
  private approval: string | null = null;
  private admitting: {
    previewId: string;
    owner: string;
    operationId: string;
    durable: Promise<void>;
  } | null = null;
  private task: Promise<void> | null = null;
  private expiry?: NodeJS.Timeout;
  private readonly stop = new AbortController();
  private readonly journal: string;
  private readonly recovery: Promise<void>;
  private readonly options: Options;

  constructor(options: Options) {
    this.options = options;
    this.journal = path.join(options.dataStateDir, 'storage-cleanup', 'latest.jsonl');
    this.recovery = this.restore();
    options.runs.onMaintenance = () => {
      if (this.inventory) {
        this.inventory = { ...this.inventory, stale: true };
      }
    };
    options.runs.maintenanceGuard = async () => {
      if (this.active || this.preview || this.stop.signal.aborted) {
        return () => true;
      }

      const { protectedPaths, repositories } = await this.roots(true);
      const protectedRuns = [...protectedPaths, ...(repositories ?? [])];

      return (directory) => !!this.active || !!this.preview || this.stop.signal.aborted
        || protectedRuns.some((root) => within(root, directory) || within(directory, root));
    };
  }

  /**
   * Другому окну сообщаем о занятости, чтобы оно дождалось конца расчёта.
   * Его идентификатор, пути и счётчики по-прежнему доступны только владельцу.
   */
  async summary(owner: string) {
    await this.recovery;

    const active = this.active;

    return {
      machine: this.options.machine,
      maintenance: this.options.runs.maintenance,
      dataHome: this.options.dataHome,
      artifacts: this.options.artifacts,
      inventory: this.inventory,
      previewBusy: active?.state.kind === 'preview',
      active: active?.state.kind === 'preview' && active.owner !== owner ? null : active?.state ?? null,
      latestCleanup: this.latest?.state ?? null,
      projectPreview: this.preview?.project && !this.preview.folders && this.preview.job.owner === owner
        ? this.preview.job.state : undefined,
    };
  }

  /**
   * Список строк отдаётся порциями, а готовый предпросмотр доступен только
   * той сессии или устройству, которое запросило его.
   */
  async page(id: string, offset: number, owner: string, view: StoragePageView = 'all') {
    await this.recovery;

    const job = [this.active, this.lastPreview, this.lastInventory, this.latest]
      .find((entry) => entry?.state.id === id);

    if (!job || job.state.kind === 'preview' && job.owner !== owner) {
      throw new StorageRequestError('not-found', 404);
    }

    const source = view === 'all' ? job.rows : job.rows.filter((row) => {
      if (view === 'issues') {
        return row.status === 'skipped' || row.status === 'error';
      }

      return row.file && (view === 'copies' ? !!row.file.copy : !row.file.copy);
    });
    const rows = source.slice(offset, offset + PAGE_SIZE);

    return {
      operation: job.state,
      rows,
      next: offset + rows.length < source.length ? offset + rows.length : null,
    };
  }

  /**
   * Параллельные открытия окна присоединяются к активному замеру.
   * Неудачный обход оставляет предыдущий снимок доступным.
   */
  async inventoryJob(owner: string) {
    await this.recovery;

    if (this.active?.state.kind === 'inventory') {
      return this.active.state.id;
    }

    const job = this.start('inventory', owner);

    this.lastInventory = job;

    this.run(job, async () => {
      this.inventory = await this.measure(job);
    });

    return job.state.id;
  }

  /**
   * Рабочие копии приходят только из текущего паспорта проекта. Клиент
   * не может подставить в поиск копий путь, произвольную папку или фильтр кэша.
   */
  private async project(id: string) {
    const value = PROFILE_RE.test(id) && this.options.project
      ? await this.options.project(id).catch(() => null) : null;

    if (!value || value.id !== id) {
      throw new StorageRequestError('unknown-project', 404);
    }

    return value;
  }

  /**
   * Политика принадлежит машине даже при пустом каталоге. Бюджет
   * принимает только квоты существующих проектов, без путей репозиториев.
   */
  async machineSettings(edit?: StorageMachineEdit) {
    const projects = await this.options.projects?.() ?? [];

    return this.options.runs.budget.machine(projects, edit);
  }

  /**
   * Настройки доступны только для существующего проекта. Простое открытие
   * карточки не обходит файлы и не создаёт пустого файла ограничений.
   */
  async projectSettings(id: string, limits?: StorageLimits) {
    const source = await this.project(id);
    const { budget, chatCatalog, runOutcome } = this.options.runs;
    const settings = limits ? await budget.save(id, source.title, limits)
      : await budget.settings(id, source.title);

    return chatCatalog && runOutcome ? { ...settings, interruptedRuns: true as const } : settings;
  }

  /**
   * Клиент узнаёт настроенный корень и доступные паспорта до запуска сканирования.
   * Проекты без файлов также доступны, абсолютные пути рабочих копий не передаются.
   */
  async folderSources() {
    const { machine, dataHome, artifacts, projects } = this.options;

    return {
      format: 1,
      machine,
      dataHome,
      artifacts,
      projects: (await projects?.() ?? []).map(({ id, title }) => ({ id, title })),
    };
  }

  /**
   * В одном снимке либо завершённые запуски, либо темы вне chat-runs.
   * Пропущенный проект разрешает все группы, явный null выбирает только запуски без проекта.
   */
  async previewFolders(input: StorageFolderRequest, owner: string) {
    for (const value of [input.olderThanMs, input.keepGenerations]) {
      if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) {
        throw new StorageRequestError('invalid-selection', 400);
      }
    }

    if (input.action !== undefined && (input.scope !== 'runs'
      || !STORAGE_CLEANUP_ACTIONS.includes(input.action) || input.interrupted && input.action !== 'remove')) {
      throw new StorageRequestError('invalid-selection', 400);
    }

    if (input.interrupted !== undefined && (input.interrupted !== true || input.scope !== 'runs'
      || input.olderThanMs !== undefined && input.olderThanMs < MIN_INTERRUPTED_AGE_MS)) {
      throw new StorageRequestError('invalid-selection', 400);
    }

    if (input.scope === 'runs') {
      const { runNames } = input;

      if (input.keepGenerations !== undefined || runNames !== undefined && (!Array.isArray(runNames)
        || !runNames.length || runNames.length > MAX_STORAGE_SELECTION
        || new Set(runNames).size !== runNames.length
        || runNames.some((name) => typeof name !== 'string' || !CHAT_ARTIFACT_RUN_ID.test(name)
          && (input.interrupted || !CHAT_ARTIFACT_CACHE_ID.test(name))))) {
        throw new StorageRequestError('invalid-selection', 400);
      }

      return this.startPreview({ runDays: null }, owner, {
        projectId: input.projectId ?? undefined,
        grouped: true,
        interrupted: input.interrupted,
        compare: false,
        folders: { ...input, runNames: runNames?.slice() },
      });
    }

    if (input.scope !== 'topics' || input.projectId !== undefined || input.runNames !== undefined) {
      throw new StorageRequestError('invalid-selection', 400);
    }

    const olderThanMs = input.olderThanMs ?? DEFAULT_ARTIFACT_RETENTION_MS;
    const keepGenerations = input.keepGenerations ?? DEFAULT_KEEP_GENERATIONS;

    return this.startPreview({ cacheDays: olderThanMs / DAY }, owner, {
      folders: {
        scope: 'topics',
        olderThanMs,
        keepGenerations,
      },
    });
  }

  /**
   * После закрытия терминала снимок больше некому подтверждать. Отмена
   * освобождает память и снимает паузу обслуживания, не прерывая принятую уборку.
   */
  async releaseFolders(id: string, owner: string) {
    const job = this.lastPreview;

    if (!job?.cancel || job.state.id !== id || job.owner !== owner || this.admitting?.previewId === id) {
      throw new StorageRequestError('stale-preview', 409);
    }

    job.cancel.abort();
    clearTimeout(this.expiry);
    this.preview = null;
    this.lastPreview = null;

    return { released: true };
  }

  /**
   * Общая уборка читает метаданные. Только явная проверка проекта сопоставляет
   * содержимое с рабочими копиями и формирует пофайловый снимок без изменений на диске.
   */
  async previewJob(
    selection: StorageSelection, owner: string, projectId?: string, compare = true, grouped = false,
    interrupted = false,
  ) {
    return this.startPreview(selection, owner, {
      projectId,
      compare,
      grouped,
      interrupted,
    });
  }

  /**
   * Расчёт из окна и расчёт для выбранных папок занимают один слот.
   * Параметры терминального клиента попадают сюда только через проверку previewFolders.
   */
  private async startPreview(selection: StorageSelection, owner: string, options: {
    projectId?: string;
    compare?: boolean;
    grouped?: boolean;
    interrupted?: boolean;
    folders?: StorageFolderRequest;
  }) {
    const { projectId, compare = false, grouped = false, interrupted, folders } = options;

    await this.recovery;

    const source = projectId === undefined ? null : await this.project(projectId);

    if (interrupted && !grouped || grouped && (!source && folders?.scope !== 'runs' || compare)
      || source && (selection.cacheDays !== undefined || selection.runDays !== null)) {
      throw new StorageRequestError('invalid-selection', 400);
    }

    const job = this.start('preview', owner);

    if (folders) {
      job.state.scope = folders.scope;
      job.state.action = folders.action;
      job.state.olderThanMs = folders.olderThanMs;
      job.state.keepGenerations = folders.keepGenerations;
      job.cancel = new AbortController();
    }
    if (interrupted) {
      job.state.interrupted = true;
      job.state.olderThanMs ??= MIN_INTERRUPTED_AGE_MS;
    }

    const signal = job.cancel ? AbortSignal.any([this.stop.signal, job.cancel.signal]) : this.stop.signal;

    clearTimeout(this.expiry);
    this.preview = null;
    this.lastPreview = job;

    this.run(job, async () => {
      const checkRepos = selection.runDays !== undefined || !!folders;
      const roots = await this.roots(checkRepos, folders?.scope === 'topics');
      const project = source
        ? new ProjectStorageReview(source, roots.directory, signal, compare, grouped) : undefined;
      const preview: Preview = {
        signal,
        folders,
        job,
        roots,
        selection,
        now: Date.now(),
        runs: new Map(),
        caches: new Map(),
        project,
      };

      signal.throwIfAborted();

      if (project) {
        job.state.project = project.summary;
        job.state.current = project.summary.title;

        const protectedPaths = roots.protectedPaths.filter((dir) => dir !== this.options.applicationRoot);

        await project.prepare([roots.directory, await fs.realpath(this.options.dataHome), ...protectedPaths]);
      }

      if (selection.runDays !== undefined) {
        await this.options.runs.previewStorage(this.runInput(preview), (entry) => {
          job.state.current = entry.path;

          if (entry.plan) {
            preview.runs.set(entry.path, entry.plan);
          }

          if (entry.plan?.files) {
            for (const row of entry.plan.files) {
              addRow(job, row);
            }
          } else {
            addRow(job, runRow(entry, true));
          }
        });
        project?.releaseIndex();

        if (grouped) {
          summarizeChats(preview.runs.values());
        }
      }

      if (selection.cacheDays !== undefined) {
        const report = await cleanupArtifacts(this.cacheOptions(preview, job, true));
        const previousBytes = job.state.bytes;

        let sequence = 0;

        for (const entry of report.entries) {
          const row = cacheRow(entry);

          if (folders && row.status === 'candidate') {
            row.topicId = ++sequence;
          }

          addRow(job, row);
        }

        const sizes = Array.from(preview.caches.values(), (topic) => topic.size);

        job.state.bytes = previousBytes + folderEstimate(sizes).reclaimable;
      }

      signal.throwIfAborted();

      job.rows.sort((left, right) =>
        Number(right.status === 'candidate') - Number(left.status === 'candidate')
        || (right.run?.chatBytes ?? 0) - (left.run?.chatBytes ?? 0)
        || (left.run?.chat ?? 0) - (right.run?.chat ?? 0)
        || (project || folders ? (right.run?.occupied ?? right.bytes ?? 0)
          - (left.run?.occupied ?? left.bytes ?? 0) : 0));
      job.state.freeBefore = await capacity(roots.directory);
      signal.throwIfAborted();
      job.state.expiresAt = Date.now() + PREVIEW_LIFETIME;
      this.preview = preview;
      this.expiry = setTimeout(() => {
        if (this.preview === preview) {
          this.preview = null;
          this.lastPreview = null;
        }
      }, PREVIEW_LIFETIME).unref();
    });

    return job.state.id;
  }

  /**
   * Для оценки и просмотра папки действуют тот же срок и тот же владелец,
   * что и для удаления. Снятый с публикации или чужой снимок недоступен.
   */
  private folderPreview(id: string, owner: string, projectId: string) {
    const preview = this.preview;

    if (preview?.folders || !preview?.project?.summary.grouped || preview.job.state.id !== id
      || preview.job.owner !== owner
      || preview.project.summary.id !== projectId || (preview.job.state.expiresAt ?? 0) <= Date.now()) {
      throw new StorageRequestError('stale-preview', 409);
    }

    return preview;
  }

  /**
   * Групповая оценка считается на сервере из уже проверенных метаданных.
   * Карта inode не передаётся по сети, повторного обхода диска нет.
   */
  async estimate(id: string, owner: string, project: ProjectApproval) {
    const preview = this.folderPreview(id, owner, project.projectId);
    const { runs } = chooseFolders(preview, project.choice, false);

    return estimateFolders(runs.values(), project.choice.action!);
  }

  /**
   * Окно получает номера папок без передачи всего списка путей и чатов.
   * Для удаления завершённых запусков целиком нужен явный срок в полных сутках.
   */
  async categoryPlan(id: string, owner: string, category: StorageCategory) {
    const preview = this.selectionPreview(id, owner);
    const interrupted = category === 'interrupted';
    const action = interrupted || category === 'completed' ? 'remove' : category;
    const days = (preview.folders?.olderThanMs ?? 0) / DAY;

    if (preview.folders?.scope !== 'runs' || !!preview.folders.interrupted !== interrupted
      || preview.folders.action && preview.folders.action !== action
      || !STORAGE_CATEGORIES.includes(category)
      || category === 'completed' && (!Number.isInteger(days) || days < 1 || days > 3650)) {
      throw new StorageRequestError('invalid-selection', 400);
    }

    const ids: number[] = [];

    for (const { folder, entry } of preview.runs.values()) {
      if (!folder || entry.record.retained || !canChooseFolder(folder, action)) {
        continue;
      }

      const { row } = folder;

      const eligible = action !== 'remove' ? row.parts[action].files > 0
        : interrupted ? row.outcomeAt !== undefined : row.finishedAt !== null;

      if (eligible) {
        ids.push(row.id);
      }
    }

    if (ids.length > MAX_STORAGE_SELECTION) {
      throw new StorageRequestError('too-many-folders', 409);
    }

    const choice: StorageFolderChoice = {
      previewId: id,
      ids,
      action,
    };

    return ids.length ? { ...choice, ...await this.estimateSelection(choice, owner) } : choice;
  }

  /**
   * Проверка выбора не блокирует папки и не записывает журнал. Чужой снимок,
   * истёкший срок и другой режим требуют нового просмотра.
   */
  private selectionPreview(id: string, owner: string) {
    const preview = this.preview;

    if (!preview?.folders || preview.job.state.id !== id || preview.job.owner !== owner
      || (preview.job.state.expiresAt ?? 0) <= Date.now()) {
      throw new StorageRequestError('stale-preview', 409);
    }

    return preview;
  }

  /**
   * Обе формы выбора получают один и тот же код подтверждения.
   * Состав папок и занятые блоки определяет сервер по собственному снимку.
   */
  async estimateSelection(choice: StorageFolderChoice, owner: string) {
    const preview = this.selectionPreview(choice.previewId, owner);
    const { approved, estimate } = selectFolders(preview, choice);

    return { ...estimate, confirmation: selectionCode(approved, choice.action) };
  }

  /**
   * Путь ограничен папкой запуска из снимка. Смена проекта или его
   * рабочих папок отменяет разрешение на просмотр до нового расчёта.
   */
  async browse(id: string, owner: string, projectId: string, run: number, relative: string, offset: number) {
    const preview = this.folderPreview(id, owner, projectId);
    const plan = [...preview.runs.values()].find((item) => item.folder?.row.id === run);

    if (!plan || !preview.project?.matches(await this.project(projectId))) {
      throw new StorageRequestError('changed', 409);
    }

    await this.validateRoot(preview.roots);

    return browseStorageFolder(plan, relative, offset, preview.roots.directory, preview.roots.stat)
      .catch(() => {
        throw new StorageRequestError('changed', 409);
      });
  }

  /**
   * Повтор подтверждения возвращает идентификатор той же операции. Запись
   * журнала принимается до запуска файловых эффектов и ответа клиенту.
   */
  async confirm(id: string, owner: string, project?: ProjectApproval, choice?: StorageFolderChoice) {
    await this.recovery;

    const retry = this.confirmed(id, owner);

    if (retry) {
      return retry;
    }

    const preview = this.preview;

    if (!preview || preview.job.state.id !== id || preview.job.owner !== owner
      || (preview.job.state.expiresAt ?? 0) <= Date.now() || !preview.job.state.candidates) {
      throw new StorageRequestError('stale-preview', 409);
    }

    if (!!preview.folders !== !!choice || choice && (project || choice.previewId !== id)
      || !choice && preview.project?.summary.id !== project?.projectId) {
      throw new StorageRequestError('stale-preview', 409);
    }

    if (preview.project && !preview.project.matches(await this.project(preview.project.summary.id))) {
      throw new StorageRequestError('changed', 409);
    }

    const approved = choice ? selectFolders(preview, choice).approved
      : project ? chooseProjectFiles(preview, project.choice) : preview;

    if (choice && choice.action !== 'pin' && choice.acceptLoss !== true) {
      throw new StorageRequestError('confirm-loss', 409);
    }

    if (choice && selectionCode(approved, choice.action) !== choice.confirmation) {
      throw new StorageRequestError('changed', 409);
    }

    await this.validateRoot(preview.roots);

    const concurrent = this.confirmed(id, owner);

    if (concurrent) {
      return concurrent;
    }

    if (preview !== this.preview || (preview.job.state.expiresAt ?? 0) <= Date.now()) {
      throw new StorageRequestError('stale-preview', 409);
    }

    const job = this.start('cleanup', owner);

    job.state.interrupted = preview.job.state.interrupted;
    job.state.olderThanMs = preview.job.state.olderThanMs;

    if (choice) {
      job.state.scope = preview.folders!.scope;
      job.state.keepGenerations = preview.folders!.keepGenerations;
      job.state.action = choice.action;
      job.state.project = preview.project?.summary;
    } else if (project) {
      job.state.project = preview.project!.summary;
      job.state.mode = project.choice.mode;
      job.state.action = project.choice.action;
    }

    const header: JournalEvent = {
      job: job.state,
      owner,
      approval: id,
    };
    const admitted = writeDurableFile(this.journal, JSON.stringify(header) + '\n');

    this.admitting = {
      previewId: id,
      owner,
      operationId: job.state.id,
      durable: admitted,
    };

    this.run(job, async () => {
      await admitted;
      this.latest = job;
      this.approval = id;
      clearTimeout(this.expiry);
      this.preview = null;
      this.lastPreview = null;
      await this.apply(approved, job);
    });

    try {
      await admitted;

      return job.state.id;
    } finally {
      this.admitting = null;
    }
  }

  /**
   * Ищет уже принятый запрос, включая короткое ожидание durable-записи.
   * Обе вкладки получают одну операцию после подтверждённого перехода.
   */
  private confirmed(id: string, owner: string): string | Promise<string> | null {
    const pending = this.admitting;

    if (pending?.previewId === id && pending.owner === owner) {
      return pending.durable.then(() => pending.operationId);
    }

    return this.approval === id && this.latest?.owner === owner ? this.latest.state.id : null;
  }

  /**
   * Закрытие сервера прекращает обход и допуск новых папок. Текущий эффект
   * завершает журнал в пределах штатного времени остановки сервера.
   */
  async close() {
    this.stop.abort();
    await this.task;
    clearTimeout(this.expiry);
  }

  /**
   * Владелец слота назначается синхронно до первого await. Вызов с другого
   * устройства не может одновременно запустить второй обход или запись журнала.
   */
  private start(kind: StorageOperation['kind'], owner: string): Job {
    if (this.active || this.stop.signal.aborted) {
      throw new StorageRequestError('busy', 409);
    }

    const job: Job = {
      owner,
      rows: [],
      pending: null,
      state: {
        kind,
        id: randomUUID(),
        status: 'working',
        current: '',
        processed: 0,
        candidates: 0,
        skipped: 0,
        errors: 0,
        bytes: 0,
        images: 0,
      },
    };

    this.active = job;

    return job;
  }

  /**
   * Фоновое задание живёт независимо от HTTP-ответа и открытых вкладок.
   * Завершение обязательно освобождает слот и сохраняет результаты уборки.
   */
  private run(job: Job, action: () => Promise<void>) {
    this.task = (async () => {
      let status: StorageOperation['status'] = 'error';

      try {
        await action();
        status = this.stop.signal.aborted ? 'interrupted'
          : job.state.errors || job.state.skipped && job.state.kind === 'cleanup' ? 'partial' : 'done';
      } catch (error) {
        status = this.stop.signal.aborted ? 'interrupted' : 'error';

        if (!this.stop.signal.aborted && job.pending === null) {
          const row: StorageRow = {
            path: '',
            bytes: null,
            status: 'error',
            reason: error instanceof StorageRequestError ? error.code : 'io-error',
          };

          if (job.state.kind === 'cleanup' && this.latest === job) {
            await this.record(job, row).catch(() => addRow(job, row));
          } else {
            addRow(job, row);
          }
        }
      } finally {
        job.state.current = '';

        if (job.state.kind === 'cleanup' && this.latest === job) {
          job.state.freeAfter = await capacity(this.options.artifacts);
          await this.append({ result: { ...job.state, status } }).catch(() => {
            status = 'interrupted';
          });
          addUnknownOutcome(job);
        }

        job.state.status = status;

        if (this.active === job) {
          this.active = null;
        }
      }
    })();
  }

  /**
   * Эффективный корень берётся из настроек процесса. Пересечение с путями
   * данных проверяется и по заданным именам, и по разрешённым физическим путям.
   */
  private async roots(checkRuns: boolean, topics = false): Promise<Roots> {
    if (!path.isAbsolute(this.options.artifacts)) {
      throw new StorageRequestError('unsafe-root', 409);
    }

    const directory = await fs.realpath(this.options.artifacts).catch(() => null);
    const data = await fs.realpath(this.options.dataHome);

    if (!directory || directory === path.parse(directory).root || within(directory, data)) {
      throw new StorageRequestError('unsafe-root', 409);
    }

    const stat = await fs.lstat(directory);
    const protectedPaths = await Promise.all(this.options.protectedPaths.map(async (value) => [
      path.resolve(value), await fs.realpath(value).catch(() => path.resolve(value)),
    ]));

    if (!stat.isDirectory() || protectedPaths.flat().some((value) => within(value, directory))) {
      throw new StorageRequestError('unsafe-root', 409);
    }

    return {
      directory,
      stat,
      protectedPaths: protectedPaths.flat(),
      topics,
      repositories: checkRuns ? await this.runRepositories(directory, topics) : undefined,
    };
  }

  /**
   * Рабочую копию любого проекта могли разместить внутри чужого запуска.
   * Посторонние пути не влияют на срок жизни снимка и на индекс копий проекта.
   */
  private async runRepositories(directory: string, topics = false) {
    const runs = topics ? directory : path.join(directory, CHAT_ARTIFACT_RUNS);
    const paths = new Set<string>();

    for (const project of await this.options.projects?.() ?? []) {
      const source = project.repos ? project : await this.options.project?.(project.id);

      for (const repo of source?.repos ?? []) {
        const root = path.resolve(repo.dir);
        const real = await fs.realpath(root).catch(() => root);

        for (const item of [root, real]) {
          if (within(runs, item) || within(item, runs)) {
            paths.add(item);
          }
        }
      }
    }

    return [...paths].sort();
  }

  /**
   * Сравнение inode защищает подтверждение от переезда или замены корня.
   * Та же проверка повторяется перед каждой секцией файлового эффекта.
   */
  private async validateRoot(expected: Roots, checkRuns = expected.repositories !== undefined) {
    const current = await this.roots(checkRuns, expected.topics);

    if (current.directory !== expected.directory || current.stat.dev !== expected.stat.dev
      || current.stat.ino !== expected.stat.ino
      || checkRuns && JSON.stringify(current.repositories) !== JSON.stringify(expected.repositories)
      || JSON.stringify(current.protectedPaths) !== JSON.stringify(expected.protectedPaths)) {
      throw new StorageRequestError('changed', 409);
    }
  }

  /**
   * Мера строится для настроенных путей. Вложенный корень другой категории
   * измеряется отдельно, подмены и ошибки чтения видны в признаке partial.
   */
  private async measure(job: Job): Promise<StorageInventory> {
    const paths = new Map<string, StorageInventory['areas'][number]['kind']>();
    const areas: StorageInventory['areas'] = [];
    const seen = new Set<string>();
    const projects = projectInventory();
    const parts = {
      results: 0,
      temporary: 0,
      cache: 0,
      other: 0,
    };

    for (const [kind, configured] of Object.entries(this.options.areas) as Array<[
      StorageInventory['areas'][number]['kind'], readonly string[],
    ]>) {
      areas.push({
        kind,
        bytes: 0,
        partial: false,
      });

      for (const dir of configured) {
        const real = await fs.realpath(dir).catch((error: NodeJS.ErrnoException) => {
          areas.at(-1)!.partial ||= error.code !== 'ENOENT';

          return null;
        });

        if (real && !paths.has(real)) {
          paths.set(real, kind);
        }
      }
    }

    for (const [directory, kind] of paths) {
      this.stop.signal.throwIfAborted();
      job.state.current = directory;

      const area = areas.find((entry) => entry.kind === kind)!;
      const excluded = new Set([...paths.keys()]
        .filter((dir) => directory !== dir && within(directory, dir)));

      try {
        // Недоступный реестр мешает определить назначение папок, но сам диск
        // ещё можно измерить. Неизвестные данные попадут в «Прочее».
        const category = kind === 'artifacts'
          ? await this.options.runs.inventoryParts(directory, this.stop.signal).catch(() => {
            this.stop.signal.throwIfAborted();
            area.partial = true;

            return () => 'other' as const;
          }) : null;
        const measure = category ? (name: string, stat: Stats, bytes: number) => {
          parts[category(name, stat)] += bytes;

          if (this.options.project) {
            projects.measure(name, stat, bytes);
          }
        } : undefined;
        const result = await measureStorageTree(directory, seen, excluded, this.stop.signal, measure);

        area.bytes = (area.bytes ?? 0) + result.bytes;
        area.partial ||= result.partial;
      } catch {
        this.stop.signal.throwIfAborted();
        area.partial = true;
      }

      job.state.processed++;
    }

    const [dataStat, artifactsStat] = await Promise.all([
      fs.stat(this.options.dataHome).catch(() => null), fs.stat(this.options.artifacts).catch(() => null),
    ]);

    const groups = projects.sorted();
    const registered = groups.length && this.options.projects
      ? await this.options.projects().catch(() => null) : null;

    if (registered) {
      const names = new Map(registered.map((item) => [item.id, item.title]));

      for (const group of groups) {
        if (names.has(group.id)) {
          group.title = names.get(group.id);
        } else {
          group.unregistered = true;
        }
      }
    }

    return {
      measuredAt: Date.now(),
      areas,
      parts,
      projects: groups,
      separateArtifactsDisk: dataStat?.dev !== artifactsStat?.dev,
      dataDisk: await capacity(this.options.dataHome),
      artifactsDisk: await capacity(this.options.artifacts),
    };
  }

  /**
   * Возраст запуска определяется временем завершения из реестра. Порог
   * закреплён на момент предпросмотра и не сдвигается с ожиданием человека.
   */
  private runInput(preview: Preview, job = preview.job) {
    const protectedRuns = [...preview.roots.protectedPaths, ...(preview.roots.repositories ?? [])];

    return {
      grouped: preview.project?.summary.grouped || preview.folders?.scope === 'runs',
      action: preview.folders?.action,
      interrupted: preview.job.state.interrupted,
      unassigned: preview.folders?.projectId === null,
      onlyRuns: job === preview.job && preview.folders?.runNames
        ? new Set(preview.folders.runNames) : undefined,
      progress: (amount: number) => {
        const state = job.state;

        state.scannedFiles = (state.scannedFiles ?? 0) + amount;
      },
      project: preview.project,
      root: preview.roots.directory,
      rootStat: preview.roots.stat,
      now: preview.now,
      cutoff: preview.now - (preview.job.state.olderThanMs ?? (preview.selection.runDays ?? 0) * DAY),
      signal: preview.signal,
      protected: (dir: string) => !!preview.project?.protects(dir)
        || protectedRuns.some((root) => within(root, dir) || within(dir, root)),
    };
  }

  /**
   * Возраст и поколения использует общий движок. Эффект получает только
   * пути, уже показанные в подтверждённом предпросмотре.
   */
  private cacheOptions(preview: Preview, job: Job, dryRun: boolean): Parameters<typeof cleanupArtifacts>[0] {
    return {
      root: preview.roots.directory,
      scope: 'artifacts',
      now: preview.now,
      dryRun,
      olderThanMs: preview.folders?.olderThanMs ?? preview.selection.cacheDays! * DAY,
      keepGenerations: preview.folders?.keepGenerations,
      protectedPaths: [...preview.roots.protectedPaths, ...(preview.roots.repositories ?? [])],
      signal: preview.signal,
      approval: dryRun ? undefined : { root: preview.roots.directory, paths: new Set(preview.caches.keys()) },
      onProgress: (progress) => {
        job.state.current = progress.path;
        job.state.scannedFiles = progress.visited;
      },
      storage: {
        includeTopics: preview.folders?.scope === 'topics',
        rootIdentity: preview.roots.stat,
        candidate: (directory, topic) => preview.caches.set(directory, topic),
        approved: dryRun ? undefined : preview.caches,
        recording: dryRun ? undefined : async (pending) => {
          await this.validateRoot(preview.roots);
          await this.beginEffect(job, pending);
        },
        settled: dryRun ? undefined : (entry) => this.record(job, cacheRow(entry)),
      },
    };
  }

  /**
   * Подтверждённый список обрабатывается последовательно. Падение одной
   * папки видно в отчёте, смена корня останавливает операцию целиком.
   */
  private async apply(preview: Preview, job: Job) {
    job.state.freeBefore = await capacity(preview.roots.directory);

    if (this.inventory) {
      this.inventory = { ...this.inventory, stale: true };
    }

    for (const [directory, plan] of preview.runs) {
      this.stop.signal.throwIfAborted();
      await this.validateRoot(preview.roots, false);
      job.state.current = directory;

      const result = await this.options.runs.applyStorage(this.runInput(preview, job), plan, async () => {
        const repositories = await this.runRepositories(preview.roots.directory);
        const target = path.join(plan.entry.record.base, plan.entry.id);

        if (repositories.some((root) => within(root, target) || within(target, root))) {
          throw new StorageTreeError('changed');
        }

        return this.beginEffect(job, directory);
      });

      await this.record(job, runRow(result, false, job.state.action));
    }

    if (preview.project) {
      job.state.remaining = await preview.project.remaining().catch(() => undefined);
    }

    if (preview.caches.size) {
      this.stop.signal.throwIfAborted();
      await this.validateRoot(preview.roots);

      const previousCount = job.rows.length;
      const report = await cleanupArtifacts(this.cacheOptions(preview, job, false));
      const recorded = new Set(job.rows.slice(previousCount).map((entry) => entry.path));

      for (const entry of report.entries) {
        if (!recorded.has(entry.path) && (!entry.path || preview.caches.has(entry.path))) {
          await this.record(job, cacheRow(entry));
          recorded.add(entry.path);
        }
      }

      for (const directory of preview.caches.keys()) {
        if (!recorded.has(directory) && !report.interrupted) {
          await this.record(job, {
            path: directory,
            bytes: null,
            status: 'skipped',
            reason: 'disappeared',
          });
        }
      }
    }
  }

  /**
   * Допуск к файловому эффекту выдаётся после записи пути на диск. До
   * устойчивой записи именно этой папки она считается незавершённой.
   */
  private async beginEffect(job: Job, directory: string) {
    await this.append({ pending: directory });

    job.pending = directory;
  }

  /**
   * Успешный эффект и его объём публикуются после устойчивой записи отчёта,
   * чтобы обновление клиента не опережало восстановление сервера.
   */
  private async record(job: Job, row: StorageRow) {
    await this.append({ row });

    if (job.pending === row.path) {
      job.pending = null;
    }

    addRow(job, row);
  }

  /**
   * Один JSONL-журнал хранит последнее подтверждение. На каждом переходе
   * дописывается только одна строка, без перезаписи всего списка папок.
   */
  private async append(event: JournalEvent) {
    const fd = await fs.open(this.journal, 'a', 0o600);

    try {
      // Разделитель сохраняет следующий переход, если предыдущая запись оборвалась в середине строки.
      await fd.writeFile(`\n${JSON.stringify(event)}\n`);
      await fd.sync();
    } finally {
      await fd.close();
    }
  }

  /**
   * Рестарт восстанавливает последнее подтверждение и известные результаты.
   * Незаконченная запись об эффекте получает отдельную причину в отчёте.
   */
  private async restore() {
    try {
      const contents = await fs.readFile(this.journal, 'utf8');

      for (const line of contents.split('\n').slice(0, -1)) {
        if (!line) {
          continue;
        }

        let event: JournalEvent;

        try {
          event = JSON.parse(line);
        } catch {
          continue;
        }

        if ('job' in event) {
          this.latest = {
            owner: event.owner,
            state: event.job,
            rows: [],
            pending: null,
          };
          this.approval = event.approval;
        } else if ('pending' in event && this.latest) {
          this.latest.pending = event.pending;
        } else if ('row' in event && this.latest) {
          addRow(this.latest, event.row);

          if (this.latest.pending === event.row.path) {
            this.latest.pending = null;
          }
        } else if ('result' in event && this.latest) {
          const { status, freeBefore, freeAfter, remaining } = event.result;

          Object.assign(this.latest.state, {
            status,
            freeBefore,
            freeAfter,
            remaining,
          });
        }
      }

      if (this.latest) {
        if (this.latest.state.status === 'working') {
          this.latest.state.status = 'interrupted';
        }

        addUnknownOutcome(this.latest);
      }
    } catch {
      this.latest = null;
      this.approval = null;
    }
  }
}
