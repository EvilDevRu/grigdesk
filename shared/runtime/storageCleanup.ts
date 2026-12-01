export interface StorageSelection {
  runDays?: number | null;
  cacheDays?: number;
}

export interface StorageRow {
  path: string;
  status: 'candidate' | 'deleted' | 'pinned' | 'skipped' | 'error';
  reason: string | null;
  bytes: number | null;
  images?: number;
  retain?: boolean;
  pinOnly?: true;
}

export interface StorageCapacity {
  freeBytes: number;
  totalBytes: number;
  measuredAt: number;
}

export interface StorageInventory {
  measuredAt: number;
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
}

export interface StorageSummary {
  machine: string;
  dataHome: string;
  artifacts: string;
  inventory: StorageInventory | null;
  active: StorageOperation | null;
  latestCleanup: StorageOperation | null;
}

export interface StorageOperationPage {
  operation: StorageOperation;
  rows: StorageRow[];
  next: number | null;
}
