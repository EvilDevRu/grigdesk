import type {
  TrackerCapabilities,
  TrackerSettingsSchema,
  TrackerWidget,
} from '../../../../shared/trackers/contracts.ts';

import type { TrackerIdentity } from './accountScope.ts';

export type { TrackerIdentity } from './accountScope.ts';

export type TaskData = Record<string, unknown>;
export type TaskRef = { trackerId: string; id: string };
export type TaskPresence = 'exists' | 'absent' | 'unknown';
export type ChecklistItemInput = { title: string; parentId?: string };
export type ChecklistItemUpdate = { title?: string; complete?: boolean };

export interface DriverManifest {
  logo?: string;
  id: string;
  name: string;
  version: string;
  contract: 1;
  settings: TrackerSettingsSchema;
}

export interface TrackerReadOptions {
  signal?: AbortSignal;
}

export interface TrackerReadTrace {
  operation: 'identity' | 'dashboard' | 'task' | 'taskPage' | 'users' | 'groups' | 'probe';
  phase: 'queued' | 'started' | 'request' | 'headers' | 'settled';
  outcome?: 'success' | 'error' | 'cancelled' | 'timeout';
  ms?: number;
  waitMs?: number;
  attempt?: number;
  status?: number;
  transport?: {
    resource: 'identity' | 'tasks' | 'timers';
    code: string;
  };
}

export interface TrackerHost {
  traceRead?(event: TrackerReadTrace): void;
  fetch?: typeof fetch;
  credentials: { read(): TaskData | null };
  dataDir: string;
  cookiePath: string;
  serial<T>(operation: () => Promise<T>): Promise<T>;
  logger: { info(message: string): void; warn(message: string): void };
}

export const DASHBOARD_ROLES = ['tasks', 'toReview', 'created', 'accomplice', 'auditor'] as const;

export interface TrackerDashboard extends TaskData {
  tasks: TaskData[];
  toReview: TaskData[];
  created: TaskData[];
  accomplice?: TaskData[];
  auditor?: TaskData[];
  widgets: TrackerWidget[];
  compatibility?: TaskData;
}

export interface TaskTracker {
  id: string;
  capabilities: TrackerCapabilities;
  isConfigured(): boolean;
  accountIdentity(options?: TrackerReadOptions): Promise<TrackerIdentity | null>;
  testAuth(): Promise<{
    ok: boolean;
    userId?: number | null;
    error?: string;
  }>;
  listTasks(options?: TrackerReadOptions): Promise<TaskData[]>;
  taskDetail(id: string, options?: TrackerReadOptions): Promise<unknown>;
  getDashboard(options?: TrackerReadOptions): Promise<TrackerDashboard>;
  sourceUrl(id: string): Promise<string> | string;
  probeTaskNumber(id: string): Promise<TaskPresence>;
  taskPageData?(id: string, options?: TrackerReadOptions): Promise<unknown>;
  createTask?(input: TaskData): Promise<unknown>;
  updateTask?(id: string, input: unknown): Promise<unknown>;
  addComment?(id: string, text: unknown): Promise<unknown>;
  timer?(action: string, id: string): Promise<unknown>;
  completeTask?(id: string): Promise<unknown>;
  deleteTask?(id: string): Promise<{ ok: boolean }>;
  renewTask?(id: string): Promise<unknown>;
  addChecklistItem?(id: string, input: ChecklistItemInput): Promise<unknown>;
  updateChecklistItem?(id: string, itemId: string, input: ChecklistItemUpdate): Promise<unknown>;
  deleteChecklistItem?(id: string, itemId: string): Promise<unknown>;
  updateTaskTags?(id: string, tags: string[]): Promise<unknown>;
  approveTask?(id: string): Promise<unknown>;
  disapproveTask?(id: string): Promise<unknown>;
  findUsers?(query: string, options?: TrackerReadOptions): Promise<unknown>;
  listGroups?(options?: TrackerReadOptions): Promise<unknown>;
  dispose?(): Promise<void>;
}

export type TrackerFactory = (host: TrackerHost) => TaskTracker | Promise<TaskTracker>;

export class TrackerError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/**
 * Внешний пакет держит собственный снимок контракта 1, и его TrackerError не
 * проходит instanceof ядра: классы из разных ESM-модулей не совпадают.
 * Граница узнаёт форму ошибки контракта — строковые code и message и статус
 * 400–599; отсутствующий или невозможный статус заменяется умолчанием 400.
 * Ошибки ядра и всё, что не похоже на контракт, возвращается без изменений.
 */
export function normalizeTrackerError(error: unknown): unknown {
  if (error instanceof TrackerError || !(error instanceof Error)) {
    return error;
  }

  const candidate = error as Error & { code?: unknown; status?: unknown };

  if (typeof candidate.code !== 'string' || !candidate.code.trim()
    || typeof candidate.message !== 'string' || !candidate.message.trim()) {
    return error;
  }

  const status = typeof candidate.status === 'number' && Number.isSafeInteger(candidate.status)
    && candidate.status >= 400 && candidate.status <= 599 ? candidate.status : 400;

  return new TrackerError(candidate.code, candidate.message, status);
}
