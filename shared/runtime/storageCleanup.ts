export interface StorageSelection {
  runDays?: number | null;
  cacheDays?: number;
}

export type StorageFileKind = 'models' | 'images' | 'video' | 'archives' | 'other';

export interface StorageProjectUsage {
  id: string;
  title?: string;
  unregistered?: true;
  bytes: number;
  folders: number;
  types: Record<StorageFileKind, number>;
}

export interface StorageProjectReview extends StorageProjectUsage {
  grouped?: boolean;
  title: string;
  compared: boolean;
  partial: boolean;
  checkedRoots: number;
  totalRoots: number;
  indexedFiles: number;
  copiedFiles: number;
  copiedBytes: number;
}

export interface StorageProjectFile {
  id: number;
  name: string;
  finishedAt: number;
  copy?: {
    repo: string;
    name: string;
  };
}

export interface StorageProjectChoice {
  mode: 'safe' | 'selective' | 'full' | 'runs';
  fileIds?: number[];
  runIds?: number[];
  action?: StorageRunAction;
  acceptLoss?: boolean;
}

export const MAX_STORAGE_SELECTION = 5_000;
export const MIN_INTERRUPTED_AGE_MS = 60 * 60 * 1000;
export const STORAGE_RUN_ACTIONS = ['remove', 'temporary', 'cache', 'pin', 'unpin'] as const;

export type StorageRunAction = typeof STORAGE_RUN_ACTIONS[number];
export type StorageRunPart = 'results' | 'temporary' | 'cache' | 'other';

export interface StorageFolderRequest {
  scope: 'runs' | 'topics';
  interrupted?: true;
  projectId?: string | null;
  runNames?: string[];
  olderThanMs?: number;
  keepGenerations?: number;
}

export interface StorageFolderChoice {
  previewId: string;
  action: StorageRunAction;
  ids: number[];
  confirmation?: string;
  acceptLoss?: boolean;
}

export interface StorageEstimate {
  occupied: number;
  reclaimable: number;
  files: number;
}

export interface StorageRun extends StorageEstimate {
  id: number;
  projectId?: string;
  chat: number;
  chatBytes?: number;
  chatRuns?: number;
  actions: StorageRunAction[];
  title?: string;
  finishedAt: number | null;
  outcomeAt?: number;
  managed: boolean;
  sharedCache: boolean;
  pinned: boolean;
  parts: Record<StorageRunPart, StorageEstimate>;
}

export interface StorageFolderPage {
  path: string;
  entries: Array<{
    name: string;
    directory: boolean;
    bytes: number;
  }>;
  next: number | null;
}

export interface StoragePolicy {
  enabled: boolean;
  temporaryHours: number;
  resultDays: number;
  highGiB: number;
  lowGiB: number;
  freeGiB: number;
  warnGiB: number;
}

export const DEFAULT_STORAGE_POLICY: Readonly<StoragePolicy> = Object.freeze({
  enabled: true,
  temporaryHours: 24,
  resultDays: 90,
  highGiB: 80,
  lowGiB: 60,
  freeGiB: 50,
  warnGiB: 10,
});

export interface StorageLimits {
  policy?: StoragePolicy;
  revision: number;
  reserveGiB: number;
  projectGiB: number;
  runGiB: number;
}

export interface StorageProjectSettings {
  interruptedRuns?: true;
  id: string;
  title: string;
  limits: StorageLimits;
  disk: StorageCapacity | null;
  reservedBytes: number;
  projectReservedBytes: number;
}

export const STORAGE_GIB = 1024 ** 3;
export const MAX_STORAGE_GIB = 1_000_000;

/**
 * Нулевые пороги отключают соответствующую проверку. Для уборки по объёму
 * нужен запас между включением и остановкой, иначе каждое добавление запустит её снова.
 */
export function validStoragePolicy(value: unknown): value is StoragePolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const policy = value as StoragePolicy;
  const keys = Object.keys(DEFAULT_STORAGE_POLICY) as Array<keyof StoragePolicy>;

  return Object.keys(value).length === keys.length && typeof policy.enabled === 'boolean'
    && keys.every((key) => key === 'enabled' || Number.isInteger(policy[key])
      && policy[key] >= 0 && policy[key] <= MAX_STORAGE_GIB)
    && (policy.highGiB ? policy.lowGiB < policy.highGiB : policy.lowGiB === 0)
    && policy.resultDays <= 3650 && policy.temporaryHours <= 3650 * 24;
}

/**
 * На диске и в проекте учитывается только ещё не записанная часть резерва
 * соседних запусков. Отрицательный остаток показывает фактический дефицит.
 */
export function storageHeadroom(settings: StorageProjectSettings, projectBytes?: number) {
  const { limits, disk, reservedBytes, projectReservedBytes } = settings;
  const diskRoom = disk ? disk.freeBytes - limits.reserveGiB * STORAGE_GIB - reservedBytes : null;
  const projectRoom = limits.projectGiB && projectBytes !== undefined
    ? limits.projectGiB * STORAGE_GIB - projectBytes - projectReservedBytes : null;
  const available = projectRoom === null || diskRoom === null ? diskRoom : Math.min(diskRoom, projectRoom);

  return {
    diskRoom,
    projectRoom,
    available,
    required: Math.max(1, limits.runGiB * STORAGE_GIB),
  };
}

export interface StorageRow {
  topicId?: number;
  run?: StorageRun;
  path: string;
  status: 'candidate' | 'deleted' | 'pinned' | 'unpinned' | 'skipped' | 'error';
  reason: string | null;
  bytes: number | null;
  images?: number;
  retain?: boolean;
  pinOnly?: true;
  file?: StorageProjectFile;
}

export interface StorageCapacity {
  freeBytes: number;
  totalBytes: number;
  measuredAt: number;
}

export interface StorageInventory {
  measuredAt: number;
  projects?: StorageProjectUsage[];
  stale?: boolean;
  separateArtifactsDisk: boolean;
  areas: Array<{
    kind: 'artifacts' | 'factory' | 'runtimes' | 'speech';
    bytes: number | null;
    partial: boolean;
  }>;
  dataDisk: StorageCapacity | null;
  artifactsDisk: StorageCapacity | null;
}

export interface StorageOperation {
  scope?: StorageFolderRequest['scope'];
  interrupted?: true;
  olderThanMs?: number;
  keepGenerations?: number;
  action?: StorageRunAction;
  scannedFiles?: number;
  id: string;
  kind: 'inventory' | 'preview' | 'cleanup';
  status: 'working' | 'done' | 'partial' | 'error' | 'interrupted';
  current: string;
  processed: number;
  candidates: number;
  pins?: number;
  skipped: number;
  errors: number;
  bytes: number;
  images: number;
  expiresAt?: number;
  freeBefore?: StorageCapacity | null;
  freeAfter?: StorageCapacity | null;
  project?: StorageProjectReview;
  remaining?: StorageProjectUsage;
  mode?: StorageProjectChoice['mode'];
}

export interface StorageSummary {
  maintenance?: StorageMaintenance;
  machine: string;
  dataHome: string;
  artifacts: string;
  inventory: StorageInventory | null;
  active: StorageOperation | null;
  latestCleanup: StorageOperation | null;
  projectPreview?: StorageOperation;
}

export interface StorageMaintenance {
  at: number;
  pressure: boolean;
  eligibleBytes: number;
  remainingBytes: number;
  shortfall: boolean;
  removedBytes: number;
  cleaned: number;
  skipped: number;
  errors: number;
}

export type StoragePageView = 'all' | 'copies' | 'other' | 'issues';

export interface StorageOperationPage {
  operation: StorageOperation;
  rows: StorageRow[];
  next: number | null;
}
