import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

import { canonicalJson } from '../lib/canonicalJson.ts';
import { acquireInstallLock } from './binaryInstall.ts';
import { darwinServerPaths, liveDarwinServerLease } from './darwinInstalledOwner.ts';
import type { DarwinServiceReceipt } from './darwinServiceRegistration.ts';
import { inspectInstalledServer, serverSettings, stopInstalledServerFromCli } from './installedServer.ts';
import type { InstalledServerOwner, UpdateProcess } from './installedServer.ts';
import type { InstallationReceipt } from './installedLayout.ts';
import { darwinInstalledService, stopDarwinInstalledService } from './launchdInstalledService.ts';
import type { DarwinServiceState } from './launchdInstalledService.ts';
import {
  findDarwinDesktopProcesses, readDarwinProcessCensus, readDarwinProcessIdentity, signalDarwinBuildMember,
  type DarwinProcessIdentity,
} from './processIdentity.ts';

export interface DarwinVerificationBinding {
  installationId: string;
  port: number;
  registration: DarwinServiceReceipt;
}

/** Сверяет общие для native ctl и libproc поля инкарнации. */
function sameProcess(actual: UpdateProcess | null | undefined,
  expected: UpdateProcess | null | undefined): boolean {
  return Boolean(actual && expected && actual.pid === expected.pid
    && actual.starttime === expected.starttime && actual.executable === expected.executable);
}

/**
 * Очищает один запуск под тем же lock, которым пользуется Start.
 * Живой API требует штатный Stop и прежнюю инкарнацию, если её уже подтвердил Start.
 */
export async function stopDarwinVerificationServer(receipt: InstallationReceipt,
  binding: DarwinVerificationBinding, expected: InstalledServerOwner | null,
  ports: { stop?: typeof stopInstalledServerFromCli; publicKeyPem?: string } = {}): Promise<void> {
  const { root, installationId } = receipt;

  if (process.platform !== 'darwin' || receipt.mode === 'remote' || !binding
    || Object.keys(binding).sort().join(',') !== 'installationId,port,registration'
    || binding.installationId !== installationId || !Number.isSafeInteger(binding.port)
    || binding.port <= 0 || binding.port > 65535 || binding.port === 8140
    || (await serverSettings(receipt)).port !== binding.port) {
    throw new Error('dist_verification_service_scope_invalid');
  }

  const maintenance = path.join(root, 'update/maintenance');
  const launch = await acquireInstallLock(path.join(root, 'update/server-launch'), {
    waitMs: 5_000,
    darwinMaintenance: maintenance,
  });

  try {
    const { binary, worker } = await darwinServerPaths(receipt, ports.publicKeyPem);
    const service = await darwinInstalledService(receipt);

    if (canonicalJson(service.registration.receipt) !== canonicalJson(binding.registration)) {
      throw new Error('dist_verification_service_scope_invalid');
    }

    const live = await inspectInstalledServer(receipt, ports.publicKeyPem).catch((error: Error) => {
      if (expected === null && error.message === 'release_server_starting') {
        return null;
      }

      throw error;
    });

    if (expected !== null && (!live?.running || !expected.running || live.kind !== expected.kind
      || live.instanceId !== expected.instanceId || !sameProcess(live.process, expected.process)
      || !sameProcess(live.launcher, expected.launcher))
      || live?.running && (live.kind !== 'service' && live.kind !== 'manual')) {
      throw new Error('dist_verification_startup_owner_unknown');
    }

    if (live?.running) {
      await (ports.stop ?? stopInstalledServerFromCli)(receipt, live);
    } else {
      await stopBeforeApi(receipt, service, {
        binary,
        worker,
        maintenance,
      });
    }

    await verifyStoppedDarwinServer(receipt, [binary, worker, maintenance], ports.publicKeyPem);
  } finally {
    await launch.release();
  }
}

/**
 * Ждёт выхода SEA launcher после штатного Stop.
 * Подтверждение требует двух полных снимков подряд.
 */
async function verifyStoppedDarwinServer(receipt: InstallationReceipt, executables: string[],
  publicKeyPem?: string): Promise<void> {
  const signal = AbortSignal.timeout(6_000);
  let clean = 0;

  while (!signal.aborted) {
    const remaining = await darwinInstalledService(receipt);
    const processes: number[] = [];

    for (const executable of executables) {
      processes.push(...await findDarwinDesktopProcesses(executable));
    }

    if (remaining.state !== 'loaded' && processes.every((pid) => pid === process.pid)
      && !(await inspectInstalledServer(receipt, publicKeyPem)).running) {
      clean++;

      if (clean === 2) {
        return;
      }
    } else {
      clean = 0;
    }

    await pause(100, undefined, { signal }).catch(() => {});
  }

  throw new Error('dist_verification_startup_owner_unknown');
}

/**
 * До появления API использует сохранённый lease и проверенную регистрацию.
 * Manual-сессия подтверждается целиком, служба снимается по своему Label.
 */
async function stopBeforeApi(receipt: InstallationReceipt, service: DarwinServiceState,
  paths: {
    binary: string;
    worker: string;
    maintenance: string;
  }): Promise<void> {
  const lease = await liveDarwinServerLease(receipt, paths.binary);
  const owner = lease?.identity;
  const exclusiveSession = service.state !== 'loaded';
  const signal = AbortSignal.timeout(15_000);

  if (service.state === 'loaded' && (service.startScheduled || service.pid !== (owner?.pid ?? null)
    || lease && lease.record.kind !== 'service')
    || exclusiveSession && lease && (lease.record.kind !== 'manual' || owner?.sid !== owner?.pid)) {
    throw new Error('dist_verification_startup_owner_unknown');
  }

  const members = owner
    ? await startupMembers(owner, paths.worker, paths.maintenance, exclusiveSession, signal) : [];

  if (service.state === 'loaded') {
    await stopDarwinInstalledService(receipt, owner ?? null, service.registration.receipt);
  } else if (owner) {
    for (const child of members) {
      await signalDarwinBuildMember(child, 'TERM', signal);
    }

    await signalDarwinBuildMember(owner, 'TERM', signal);
  }

  const witnessed = owner ? [...members, owner] : members;

  while (witnessed.length > 0) {
    signal.throwIfAborted();

    const expected = witnessed.at(-1)!;
    const actual = await readDarwinProcessIdentity(expected.pid, paths.maintenance);

    if (actual.state === 'unknown') {
      throw new Error('dist_verification_startup_owner_unknown');
    }
    if (actual.state === 'dead'
      || actual.state === 'alive' && actual.identity.starttime !== expected.starttime) {
      witnessed.pop();
    } else {
      await pause(100, undefined, { signal });
    }
  }

  if (owner && exclusiveSession
    && (await readDarwinProcessCensus(signal)).some((entry) => entry.sid === owner.sid)) {
    throw new Error('dist_verification_startup_owner_unknown');
  }
}

/**
 * Known startup children must belong to the exact launcher PID incarnation.
 * An unrecognized member closes the cleanup before any signal is sent.
 */
async function startupMembers(owner: DarwinProcessIdentity, worker: string, maintenance: string,
  exclusiveSession: boolean, signal: AbortSignal): Promise<DarwinProcessIdentity[]> {
  const result: DarwinProcessIdentity[] = [];

  for (const candidate of await readDarwinProcessCensus(signal)) {
    if (candidate.sid !== owner.sid || candidate.pid === owner.pid
      || !exclusiveSession && candidate.ppid !== owner.pid) {
      continue;
    }

    const live = await readDarwinProcessIdentity(candidate.pid, maintenance);

    if (live.state === 'dead') {
      continue;
    }
    if (live.state !== 'alive' || live.identity.starttime !== candidate.starttime
      || live.identity.ppid !== owner.pid || live.identity.sid !== owner.sid
      || live.identity.executable !== worker) {
      throw new Error('dist_verification_startup_owner_unknown');
    }

    result.push(live.identity);
  }

  return result;
}
