import fs from 'node:fs/promises';
import path from 'node:path';

import { folderUsage, type LinkChanges } from '../../../../shared/node/storageFolders.ts';
import { StorageTreeError } from '../../../../shared/node/storageTree.ts';
import { STORAGE_GIB, type StorageMaintenance, type StoragePolicy }
  from '../../../../shared/runtime/storageCleanup.ts';
import { capacity } from '../storageBudget.ts';
import type { ArtifactRunStorageInput, ArtifactRunStoragePlan, ChatArtifactRuns } from './artifactRuns.ts';

const HOUR = 60 * 60 * 1000;

type Plan = ArtifactRunStoragePlan & { folder: NonNullable<ArtifactRunStoragePlan['folder']> };
type Candidate = {
  plan: Plan;
  action: 'remove' | 'temporary' | 'cache';
  alsoCache: boolean;
  due: boolean;
};

/**
 * Неразмеченные данные не получают срок хранения задним числом. От старых
 * запусков можно убрать лишь пустой каталог, уже прошедший прежний срок.
 */
function candidate(plan: Plan, input: ArtifactRunStorageInput, policy: StoragePolicy): Candidate | null {
  const { snapshot, row } = plan.folder;
  const finished = row.finishedAt!;

  if (row.pinned) {
    return null;
  }

  if (row.outcomeAt !== undefined) {
    // Только подтверждённый итог, отобранный по отдельному сроку. Давление
    // на диск не может превратить более свежий ход в расходные данные.
    return policy.interruptedEnabled ? {
      plan,
      action: 'remove',
      alsoCache: false,
      due: true,
    } : null;
  }

  if (!row.sharedCache && !snapshot.hasOther
    && (!row.managed || input.resultsBefore !== undefined && finished <= input.resultsBefore)) {
    return {
      plan,
      action: 'remove',
      alsoCache: false,
      due: true,
    };
  }

  const temporary = snapshot.children.has('temporary');
  const cache = snapshot.children.has('cache');

  if (!temporary && !cache && !row.sharedCache) {
    return null;
  }

  return {
    plan,
    action: temporary ? 'temporary' : 'cache',
    alsoCache: temporary && cache,
    due: !row.sharedCache && policy.temporaryHours > 0
      && finished <= input.now - policy.temporaryHours * HOUR,
  };
}

/**
 * Удаление выполняется тем же проверяемым путём, что и ручная операция.
 * Даже за время длительного сканирования владелец мог отключить уборку или добавить репозиторий.
 */
async function apply(
  runs: ChatArtifactRuns, input: ArtifactRunStorageInput, policy: StoragePolicy,
  item: Candidate, changed: LinkChanges, report: StorageMaintenance,
) {
  const { plan, action, alsoCache } = item;
  const result = await runs.applyStorage(input, {
    ...plan,
    folder: {
      ...plan.folder,
      action,
      alsoCache,
      changed,
    },
  }, async () => {
    const guard = await runs.maintenanceGuard?.();

    if (guard?.(path.join(plan.entry.record.base, plan.entry.id))
      || JSON.stringify(await runs.budget.policy()) !== JSON.stringify(policy)) {
      throw new StorageTreeError('changed');
    }

    runs.onMaintenance?.();
  });

  if (result.reason === 'io-error' || result.reason === 'partial') {
    report.errors++;
  } else if (result.reason) {
    report.skipped++;
  } else {
    report.cleaned++;
    report.removedBytes += result.bytes ?? 0;

    if (item.plan.entry.outcome) {
      report.interruptedCleaned++;
    }
  }

  return !result.reason;
}

/**
 * Сначала истёкшие сроки, затем при нехватке места самые давно использованные
 * временные папки и кэши. Давление на диск никогда не сокращает срок результатов.
 */
export async function maintainArtifacts(
  runs: ChatArtifactRuns, directory: string, policy: StoragePolicy, now: number, signal: AbortSignal,
): Promise<StorageMaintenance> {
  const root = await fs.realpath(directory);

  if (!path.isAbsolute(directory) || root === path.parse(root).root) {
    throw new StorageTreeError('changed');
  }

  const input: ArtifactRunStorageInput = {
    root,
    rootStat: await fs.lstat(root),
    protected: await runs.maintenanceGuard?.() ?? (() => false),
    now,
    cutoff: now,
    automatic: true,
    grouped: true,
    interruptedBefore: policy.interruptedEnabled ? now - policy.interruptedDays * 24 * HOUR : undefined,
    resultsBefore: policy.resultDays ? now - policy.resultDays * 24 * HOUR : undefined,
    signal,
  };
  const report: StorageMaintenance = {
    at: now,
    pressure: false,
    eligibleBytes: 0,
    remainingBytes: 0,
    shortfall: false,
    removedBytes: 0,
    cleaned: 0,
    interruptedCleaned: 0,
    skipped: 0,
    errors: 0,
  };
  const candidates: Candidate[] = [];
  const changed: LinkChanges = new Map();

  await runs.previewStorage(input, (row) => {
    const item = row.plan?.folder && candidate({ ...row.plan, folder: row.plan.folder }, input, policy);

    if (item) {
      candidates.push(item);
    } else if (row.reason === 'io-error') {
      report.errors++;
    } else if (row.reason || row.run?.pinned) {
      report.skipped++;
    }
  });

  const parts = [];

  for (const item of candidates) {
    if (item.due) {
      await apply(runs, input, policy, item, changed, report);
    } else {
      const { cache, temporary } = item.plan.folder.snapshot.parts;

      parts.push(cache, temporary);
    }
  }

  const usage = folderUsage(parts);

  report.eligibleBytes = usage.estimate.occupied;
  report.remainingBytes = report.eligibleBytes;

  const excess = policy.highGiB > 0 && report.eligibleBytes > policy.highGiB * STORAGE_GIB;
  const available = policy.freeGiB ? await capacity(root) : null;
  const minimum = policy.freeGiB * STORAGE_GIB;
  let low = !!available && available.freeBytes < minimum;

  report.pressure = low || excess;

  if (report.pressure) {
    const oldest = candidates.filter((item) => !item.due)
      .sort((a, b) => a.plan.folder.row.finishedAt! - b.plan.folder.row.finishedAt!);

    for (const item of oldest) {
      signal.throwIfAborted();

      if (!low && (!excess || report.remainingBytes <= policy.lowGiB * STORAGE_GIB)) {
        break;
      }

      if (await apply(runs, input, policy, item, changed, report)) {
        const { temporary, cache } = item.plan.folder.snapshot.parts;

        usage.subtract(temporary);
        report.remainingBytes = usage.subtract(cache);
      }

      if (low) {
        const current = await capacity(root);

        low = !!current && current.freeBytes < minimum;
      }
    }
  }

  report.shortfall = low || excess && report.remainingBytes > policy.lowGiB * STORAGE_GIB;

  return report;
}
