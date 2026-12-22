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
  mode: 'safe' | 'selective' | 'full';
  fileIds?: number[];
  acceptLoss?: boolean;
}

export interface StorageLimits {
  revision: number;
  reserveGiB: number;
  projectGiB: number;
  runGiB: number;
}

export interface StorageProjectSettings {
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
  path: string;
  status: 'candidate' | 'deleted' | 'pinned' | 'skipped' | 'error';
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
  machine: string;
  dataHome: string;
  artifacts: string;
  inventory: StorageInventory | null;
  active: StorageOperation | null;
  latestCleanup: StorageOperation | null;
  projectPreview?: StorageOperation;
}

export type StoragePageView = 'all' | 'copies' | 'other' | 'issues';

export interface StorageOperationPage {
  operation: StorageOperation;
  rows: StorageRow[];
  next: number | null;
}
