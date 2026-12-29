import fs from 'node:fs/promises';
import path from 'node:path';

import { isRecord } from '../../../shared/lib/objects.ts';
import { measureStorageTree } from '../../../shared/node/storageTree.ts';
import {
  DEFAULT_STORAGE_POLICY, MAX_STORAGE_GIB, STORAGE_GIB, storageHeadroom, validStoragePolicy,
  type StorageCapacity, type StorageLimits, type StoragePolicy, type StorageProjectSettings,
} from '../../../shared/runtime/storageCleanup.ts';
import { writeDurableFile } from './durableFile.ts';
import { PROFILE_RE } from './profiles.ts';

type Quota = Pick<StorageLimits, 'projectGiB' | 'runGiB'>;
type Limits = {
  revision: number;
  reserveGiB: number;
  policy: StoragePolicy;
  projects: Map<string, Quota>;
};

interface Lease {
  projectId: string;
  granted: number;
  written: number;
}

const messages = {
  'disk-reserve': 'Достигнут резерв диска артефактов. Освободи место в хранилище GrigDesk.',
  'project-limit': 'Не хватает места в квоте проекта. Проверь хранилище в карточке проекта.',
  'run-limit': 'Достигнут лимит артефактов запуска. Проверь хранилище в карточке проекта.',
  'budget-unavailable': 'Не удалось проверить ограничения хранилища. Проверь диск артефактов.',
  'stale-limits': 'Настройки хранилища изменились в другом окне.',
  'invalid-limits': 'Некорректные ограничения хранилища.',
};

export class StorageBudgetError extends Error {
  readonly code: keyof typeof messages;

  constructor(code: keyof typeof messages) {
    super(messages[code]);
    this.code = code;
  }
}

/**
 * Снимает ёмкость раздела указанной папки. Непрочитанная файловая
 * система отображается отдельно от нулевого остатка.
 */
export async function capacity(directory: string): Promise<StorageCapacity | null> {
  const stat = await fs.statfs(directory).catch(() => null);

  return stat ? {
    freeBytes: stat.bavail * stat.bsize,
    totalBytes: stat.blocks * stat.bsize,
    measuredAt: Date.now(),
  } : null;
}

function amount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_STORAGE_GIB;
}

/**
 * Повреждённый файл не означает отключение защиты. Только отсутствие файла
 * возвращает исходные нулевые лимиты совместимых установок.
 */
async function readLimits(file: string): Promise<Limits> {
  const raw = await fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error;
    }

    return null;
  });
  const projects = new Map<string, Quota>();

  if (raw === null) {
    return {
      revision: 0,
      reserveGiB: 0,
      policy: { ...DEFAULT_STORAGE_POLICY },
      projects,
    };
  }

  const data: unknown = JSON.parse(raw);

  if (!isRecord(data) || typeof data.revision !== 'number' || !Number.isSafeInteger(data.revision)
    || data.revision < 0 || !amount(data.reserveGiB) || !isRecord(data.projects)
    || data.policy !== undefined && !validStoragePolicy(data.policy)) {
    throw new StorageBudgetError('budget-unavailable');
  }

  for (const [id, quota] of Object.entries(data.projects)) {
    if (!PROFILE_RE.test(id) || !isRecord(quota) || !amount(quota.runGiB) || !amount(quota.projectGiB)) {
      throw new StorageBudgetError('budget-unavailable');
    }

    projects.set(id, { runGiB: quota.runGiB, projectGiB: quota.projectGiB });
  }

  return {
    revision: data.revision,
    reserveGiB: data.reserveGiB,
    policy: data.policy ?? { ...DEFAULT_STORAGE_POLICY },
    projects,
  };
}

/**
 * Учитывает все выделенные блоки, включая закреплённые и незарегистрированные.
 * Пропуск ветки делает начальный допуск недостоверным. При работе файлы могут
 * исчезать между readdir и stat, поэтому текущий замер служит нижней границей.
 */
async function used(directory: string, initial = false) {
  const real = await fs.realpath(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT' || !initial) {
      throw error;
    }

    return null;
  });

  if (real === null) {
    return 0;
  }

  if (real !== directory) {
    throw new StorageBudgetError('budget-unavailable');
  }

  const measured = await measureStorageTree(directory, new Set(), new Set());

  if (initial && measured.partial) {
    throw new StorageBudgetError('budget-unavailable');
  }

  return measured.bytes;
}

export class StorageBudget {
  private readonly file: string;
  private readonly root: string;
  private readonly leases = new Set<Lease>();
  private readonly scans = new Map<string, Promise<number>>();
  private state: Limits | null = null;
  private queue = Promise.resolve();

  constructor(stateDir: string, root: string) {
    this.file = path.join(stateDir, 'storage-cleanup', 'limits.json');
    this.root = root;
  }

  /**
   * Проверка и выдача места происходят в одной очереди даже для двух проектов
   * на одном разделе. Отказ предыдущего запроса не блокирует следующий.
   */
  private serialize<T>(task: (state: Limits) => Promise<T>) {
    const current = this.queue.then(async () => {
      this.state ??= await readLimits(this.file);

      return task(this.state);
    }).catch((error) => {
      throw error instanceof StorageBudgetError ? error : new StorageBudgetError('budget-unavailable');
    });

    this.queue = current.then(() => undefined, () => undefined);

    return current;
  }

  /**
   * Общий резерв принадлежит диску, остальные две границы относятся только
   * к выбранному проекту. Уже записанные байты учтены самим разделом.
   */
  private async describe(state: Limits, id: string, title: string): Promise<StorageProjectSettings> {
    let reservedBytes = 0;
    let projectReservedBytes = 0;

    for (const lease of this.leases) {
      const remaining = Math.max(0, lease.granted - lease.written);

      reservedBytes += remaining;

      if (lease.projectId === id) {
        projectReservedBytes += remaining;
      }
    }

    return {
      id,
      title,
      limits: {
        revision: state.revision,
        reserveGiB: state.reserveGiB,
        policy: { ...state.policy },
        projectGiB: state.projects.get(id)?.projectGiB ?? 0,
        runGiB: state.projects.get(id)?.runGiB ?? 0,
      },
      disk: await capacity(this.root),
      reservedBytes,
      projectReservedBytes,
    };
  }

  settings(id: string, title: string) {
    return this.serialize((state) => this.describe(state, id, title));
  }

  policy() {
    return this.serialize(async (state) => ({ ...state.policy }));
  }

  /**
   * Записывает новую версию до публикации. Прежняя вкладка не может тихо
   * перезаписать общий резерв, который изменил владелец другого проекта.
   */
  save(id: string, title: string, input: StorageLimits) {
    return this.serialize(async (state) => {
      const { revision, reserveGiB, projectGiB, runGiB } = input;

      if (!PROFILE_RE.test(id) || !amount(reserveGiB) || !amount(projectGiB) || !amount(runGiB)
        || projectGiB > 0 && runGiB > projectGiB
        || input.policy !== undefined && !validStoragePolicy(input.policy)) {
        throw new StorageBudgetError('invalid-limits');
      }

      if (revision !== state.revision) {
        throw new StorageBudgetError('stale-limits');
      }

      const projects = new Map(state.projects);

      if (projectGiB || runGiB) {
        projects.set(id, { projectGiB, runGiB });
      } else {
        projects.delete(id);
      }

      const next = {
        revision: revision + 1,
        reserveGiB,
        policy: { ...input.policy ?? state.policy },
        projects,
      };

      await writeDurableFile(this.file, JSON.stringify({
        ...next,
        projects: Object.fromEntries(projects),
      }));
      this.state = next;

      return this.describe(next, id, title);
    });
  }

  /**
   * Проект проверяется перед стартом, даже когда его запуски моложе суток.
   * При заданном лимите хода выдаётся весь его объём или отказ без запуска.
   */
  acquire(projectId: string | null, directory: string) {
    const id = projectId ?? '';

    return this.serialize(async (state) => {
      if (!state.reserveGiB && !state.projects.has(id) && ![...this.leases].some((item) => item.granted)) {
        return state.policy.warnGiB ? this.hold(id, directory, {
          revision: state.revision,
          runGiB: 0,
          projectGiB: 0,
          reserveGiB: 0,
          policy: state.policy,
        }) : null;
      }

      const bytes = state.projects.get(id)?.projectGiB ? await used(path.dirname(directory), true) : 0;
      const snapshot = await this.describe(state, id, '');
      const { required, diskRoom, projectRoom } = storageHeadroom(snapshot, bytes);

      if (diskRoom === null) {
        throw new StorageBudgetError('budget-unavailable');
      }

      if (diskRoom < required) {
        throw new StorageBudgetError('disk-reserve');
      }

      if (projectRoom !== null && projectRoom < required) {
        throw new StorageBudgetError('project-limit');
      }

      return this.hold(id, directory, snapshot.limits);
    });
  }

  /**
   * Одновременные ходы читают один снимок занятого места проекта. После
   * окончания прохода следующий опрос обязательно обращается к диску заново.
   */
  private measure(directory: string) {
    const pending = this.scans.get(directory);

    if (pending) {
      return pending;
    }

    const current = used(directory).finally(() => this.scans.delete(directory));

    this.scans.set(directory, current);

    return current;
  }

  /**
   * Контроль свободного места работает независимо от длительности обхода
   * файлов. При нарушении вызывается штатное прерывание только своего хода.
   */
  private hold(projectId: string, directory: string, limits: StorageLimits) {
    const lease = {
      projectId,
      granted: limits.runGiB * STORAGE_GIB,
      written: 0,
    };
    const projectLimit = limits.projectGiB * STORAGE_GIB;
    const timers = new Set<NodeJS.Timeout>();

    this.leases.add(lease);

    const release = () => {
      this.leases.delete(lease);

      for (const timer of timers) {
        clearTimeout(timer);
      }

      timers.clear();
    };

    /**
     * Старт наблюдения откладывается до появления контроллера исполнения.
     * Общий флаг допускает одну причину прерывания даже при двух отказах.
     */
    const watch = (stop: (error: StorageBudgetError) => void, warn?: (limit: number) => void) => {
      let stopped = false;
      let warned = false;
      const threshold = limits.policy?.warnGiB ?? 0;

      /**
       * Отсчёт начинается после ответа предыдущего замера. Поздний результат
       * после завершения хода не создаёт ещё один таймер и не вызывает остановку.
       */
      const poll = async (check: () => Promise<keyof typeof messages | null>, delay: number) => {
        const problem = await check().catch(() => 'budget-unavailable' as const);

        if (stopped || !this.leases.has(lease)) {
          return;
        }

        if (problem) {
          stopped = true;
          stop(new StorageBudgetError(problem));

          return;
        }

        const timer = setTimeout(() => {
          timers.delete(timer);
          void poll(check, delay);
        }, delay);

        timers.add(timer.unref());
      };

      if (limits.reserveGiB > 0) {
        void poll(async () => {
          const disk = await capacity(this.root);

          if (!disk) {
            return 'budget-unavailable';
          }

          return disk.freeBytes <= limits.reserveGiB * STORAGE_GIB ? 'disk-reserve' : null;
        }, 500);
      }

      if (lease.granted || warn && threshold) {
        void poll(async () => {
          if (!lease.granted && warned) {
            return null;
          }

          lease.written = await this.measure(directory).catch((error) => {
            if (lease.granted) {
              throw error;
            }

            return 0;
          });

          if (warn && !warned && !stopped && this.leases.has(lease)
            && threshold > 0 && lease.written >= threshold * STORAGE_GIB) {
            warned = true;

            try {
              warn(threshold);
            } catch {
              // Сбой публикации предупреждения не должен прервать сам ход.
            }
          }

          return lease.granted && lease.written >= lease.granted ? 'run-limit' : null;
        }, lease.granted ? 1000 : 30_000);
      }

      if (projectLimit) {
        void poll(async () => {
          const total = await this.measure(path.dirname(directory));

          return total >= projectLimit ? 'project-limit' : null;
        }, lease.granted ? 30_000 : 3000);
      }
    };

    return {
      release,
      watch,
      bounded: lease.granted > 0,
    };
  }
}
