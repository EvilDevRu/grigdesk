import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';

import { acquireInstallLock } from '../../../shared/node/binaryInstall.ts';
import { registerDarwinServerLaunch } from '../../../shared/node/darwinInstalledOwner.ts';
import { readInstallation, writeInstallationJson } from '../../../shared/node/installedLayout.ts';
import type { InstallationReceipt } from '../../../shared/node/installedLayout.ts';
import {
  inspectInstalledServer, installedServerRequest, installedServerUnit, INSTALLED_SERVER_UNIT,
} from '../../../shared/node/installedServer.ts';
import type { ServerIdentity } from '../../../shared/node/installedServer.ts';
import type { InstalledUpdateJob } from '../../../shared/node/installedUpdateState.ts';
import { startDarwinInstalledService } from '../../../shared/node/launchdInstalledService.ts';
import { readUpdateProcess } from '../../../shared/node/updateProcessOwner.ts';
import { verifyInstalledGeneration } from './installedGeneration.ts';
import { launchInstalledProcess } from './installedProcess.ts';

const execute = promisify(execFile);

/**
 * Запускается только канонический launcher своей установки; существующий unit имеет приоритет.
 * Само скачивание этот метод не вызывает, а lease ручного процесса переживает завершение ctl.
 */
export async function startInstalledServer(receipt: InstallationReceipt): Promise<void> {
  const lock = await acquireInstallLock(path.join(receipt.root, 'update/server-launch'), {
    waitMs: 1000,
    darwinMaintenance: path.join(receipt.root, 'update/maintenance'),
  });

  try {
    await startServerLocked(receipt);
  } finally {
    await lock.release();
  }
}

/**
 * Отдельный launch-lock сериализует два ctl без конфликта с удерживаемым apply-lock.
 * Живой процесс либо запускающийся unit исключают повторный spawn.
 */
async function startServerLocked(receipt: InstallationReceipt): Promise<void> {
  if (process.platform === 'darwin') {
    await startDarwinServer(receipt);

    return;
  }

  const unit = await installedServerUnit(receipt);

  if (unit && ['active', 'activating', 'reloading'].includes(unit.ActiveState!)) {
    return;
  }

  const state = await inspectInstalledServer(receipt);

  if (state.running) {
    return;
  }

  if (unit) {
    await execute('systemctl', ['--user', 'start', '--no-block', INSTALLED_SERVER_UNIT], { timeout: 15000 });

    return;
  }

  await launchInstalledProcess(receipt, ['launch', 'server'],
    `manual-${receipt.installationId}-${randomUUID()}`);

  const deadline = Date.now() + 90000;

  while (Date.now() < deadline) {
    if ((await inspectInstalledServer(receipt)).running) {
      return;
    }

    await pause(300);
  }

  throw new Error('release_server_start_timeout');
}

/**
 * Известное отсутствие GUI разрешает отдельный manual launcher. В обоих
 * случаях возврат следует после совпавшей HTTP identity текущего поколения.
 */
async function startDarwinServer(receipt: InstallationReceipt): Promise<void> {
  if (receipt.mode === 'remote') {
    throw new Error('installation_component_missing');
  }

  const existing = await inspectInstalledServer(receipt).catch((error: Error) => {
    if (error.message !== 'release_server_starting') {
      throw error;
    }

    return null;
  });

  if (existing?.running) {
    return;
  }

  if (existing && !await startDarwinInstalledService(receipt)) {
    await launchInstalledProcess(receipt, ['launch', 'server'],
      `manual-${receipt.installationId}-${randomUUID()}`);
  }

  const deadline = Date.now() + 90000;

  while (Date.now() < deadline) {
    try {
      if ((await inspectInstalledServer(receipt)).running) {
        return;
      }
    } catch (error) {
      if ((error as Error).message !== 'release_server_starting') {
        throw error;
      }
    }

    await pause(300);
  }

  throw new Error('release_server_start_timeout');
}

/**
 * Успех требует новой boot identity, packageId и версии реального процесса.
 * Отложенный stopped-выпуск проверяется только после отдельного явного запуска.
 */
export async function proveInstalledServer(
  receipt: InstallationReceipt, job: InstalledUpdateJob, rollback: boolean,
): Promise<void> {
  const pointer = rollback ? job.previous : job.target;
  const version = pointer.server?.split('/')[1];
  const envelope = await verifyInstalledGeneration(receipt, pointer.server!, 'server');
  const deadline = Date.now() + 90000;

  while (Date.now() < deadline) {
    try {
      const owner = await inspectInstalledServer(receipt);
      const identity = await installedServerRequest(receipt,
        '/api/system/runtime-identity') as ServerIdentity;

      if (owner.running && identity.productVersion === version
        && identity.packageId === envelope.payload.artifacts.server.packageId) {
        return;
      }
    } catch {
      // Readiness ограничен общим сроком; чужой процесс не получает сигнал даже при неудаче.
    }

    await pause(300);
  }

  throw new Error('release_server_boot_proof_missing');
}

/**
 * Lease записывает сам maintenance launcher до exec готового SEA с тем же PID.
 * Desktop-child обозначается отдельно и не притворяется ручным ctl-запуском.
 */
export async function registerInstalledServerLaunch(
  root: string, binary?: string, kind: 'service' | 'manual' = 'manual',
): Promise<void> {
  const receipt = await readInstallation(root);

  if (process.platform === 'darwin') {
    await registerDarwinServerLaunch(receipt, binary ?? '', kind);

    return;
  }

  await writeInstallationJson(root, 'update/server-process.json', {
    process: await readUpdateProcess(process.pid),
  });
}
