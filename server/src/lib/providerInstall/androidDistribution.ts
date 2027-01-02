import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import semver from 'semver';

import type { ExecutorAdapter, ExecutorDistributionProbe } from '../executors/index.ts';
import { probeDeepSeekBinary } from '../deepseek/binaryProbe.ts';
import { InstallEnvironmentError } from './npmEnvironment.ts';
import { runPreparedDistribution } from './distributionPlan.ts';
import {
  type AndroidModule,
  type AndroidRelease,
  androidLabels,
  androidStore,
  fetchAndroidRelease,
  localAndroidRelease,
  rememberAndroidRelease,
  requestAndroidPackage,
  stageAndroidRelease,
} from './androidPackages.ts';

const exec = promisify(execFile);

type Delivery = Required<Pick<ExecutorAdapter,
  'distribution' | 'distributionActions' | 'prepareDistribution' | 'installDistribution'
  | 'refreshDistribution'>>;

interface AndroidPorts {
  arch?: NodeJS.Architecture;
  home?: string;
  latest?: typeof fetchAndroidRelease;
  request?: typeof requestAndroidPackage;
  stage?: typeof stageAndroidRelease;
  check?: typeof checkProgram;
}

function program(home: string, id: AndroidModule) {
  return path.join(home, 'native-tools', id === 'dsh' ? 'deepseek' : 'codex');
}

function versionIn(value?: string | null) {
  return value?.match(/\b\d+\.\d+\.\d+\b/u)?.[0];
}

/**
 * Установка проверяет программу в контексте самой службы. Вызов не получает
 * ключей моделей и не обращается к ним. При повреждении доступен новый install.
 */
async function checkProgram(id: AndroidModule, home: string, signal?: AbortSignal, verify = false) {
  const file = program(home, id);
  const options = {
    timeout: verify ? 180_000 : 12_000,
    signal,
    env: {
      HOME: home,
      PATH: path.dirname(file) + ':/system/bin',
      TMPDIR: os.tmpdir(),
    },
    maxBuffer: 128 * 1024,
  };

  if (id === 'codex') {
    const { stdout } = await exec(file, ['--version'], options);

    return versionIn(stdout);
  }

  const info = await probeDeepSeekBinary(file);

  if (verify) {
    const cache = path.join(home, 'grigdesk/runtimes/deepseek');
    const { stdout } = await exec(file, [
      '--verify', '--json', '--cache-dir', cache, '--expect-package-id', info.packageId,
    ], options);
    const result = JSON.parse(stdout);

    if (result.verified !== true || result.packageId !== info.packageId) {
      return undefined;
    }
  }

  return info.binaryVersion;
}

/**
 * Состояние ссылки переопределяется службой при замене пакета. План устаревает
 * при любом таком изменении, в том числе при замене тем же номером версии.
 */
async function selectedLink(target: string) {
  try {
    return await fs.readlink(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }

    throw new InstallEnvironmentError('android_package_conflict', 'Команда не принадлежит службе Android.');
  }
}

/**
 * Один адаптер поставки обслуживает всю группу. В общий протокол v2 передаются
 * те же версии, действия, прогресс и итог, что и у настольных установщиков.
 */
export function androidDistribution(id: AndroidModule, ports: AndroidPorts = {}): Delivery {
  const latest = ports.latest ?? fetchAndroidRelease;
  const request = ports.request ?? requestAndroidPackage;
  const stage = ports.stage ?? stageAndroidRelease;
  const check = ports.check ?? checkProgram;
  const label = 'GrigDesk · ' + androidLabels[id];
  let candidate: AndroidRelease | undefined;

  /**
   * Каталог не ходит в сеть при отрисовке карточки. Номер работающей копии
   * берётся из фактической проверки CLI, а не из последнего скачанного APK.
   */
  function describe(probe?: ExecutorDistributionProbe) {
    const installed = probe?.ok ? probe.binaryVersion ?? versionIn(probe.version) : undefined;
    const available = candidate && (!installed || semver.gt(candidate.version, installed));

    return {
      kind: 'binary' as const,
      managed: true,
      external: false,
      canInstall: !probe?.requirement,
      label,
      ...(installed ? { installedVersion: installed } : {}),
      ...(available ? { availableVersion: candidate?.version } : {}),
      ...(probe?.runtimeVersion ? { runtimeVersion: probe.runtimeVersion } : {}),
      ...(probe?.packageId ? { packageId: probe.packageId } : {}),
      ...(probe?.buildId ? { buildId: probe.buildId } : {}),
    };
  }

  return {
    distribution: (_config, probe) => describe(probe),
    async distributionActions() {
      return {
        canUninstall: Boolean(await selectedLink(program(ports.home ?? os.homedir(), id))),
        canRollback: false,
      };
    },
    async refreshDistribution(_config, signal) {
      candidate = await latest(id, signal);
    },
    installDistribution: runPreparedDistribution,
    /**
     * Карточка фиксирует версию и текущий путь. Клиент подтверждает token,
     * а передавать имя произвольного пакета или путь к нему не может.
     */
    async prepareDistribution(_config, { action, tag }, { home, signal, env }) {
      const socket = env.GRIGDESK_ANDROID_INSTALL_SOCKET;

      if (!socket || (ports.arch ?? process.arch) !== 'arm64') {
        throw new InstallEnvironmentError('android_service_unavailable', 'Требуется сервер Android ARM64.');
      }
      if (tag || action === 'rollback') {
        throw new InstallEnvironmentError('unsupported_action', 'Откат APK недоступен.');
      }

      const target = program(home, id);
      const selected = await selectedLink(target);
      const current = selected ? await check(id, home, signal).catch(() => undefined) : undefined;
      const directory = await androidStore(home);
      const removing = action === 'uninstall';
      const cached = removing ? undefined : await localAndroidRelease(directory, id);

      signal?.throwIfAborted();

      if (removing && !selected || action === 'install' && current) {
        throw new InstallEnvironmentError('preparation_changed', 'Состояние программы изменилось.');
      }

      let release: AndroidRelease | null = null;

      if (!removing) {
        const reusable = cached && (!candidate || !semver.gt(candidate.version, cached.version))
          && (action !== 'update' || !current || semver.gt(cached.version, current));

        release = reusable ? cached : candidate ?? await latest(id, signal).catch(() => null);
        signal?.throwIfAborted();

        if (!release) {
          throw new InstallEnvironmentError('android_package_unavailable', 'Нет доступной поставки Android.');
        }
        if (current && (semver.lt(release.version, current)
          || action === 'update' && release.version === current)) {
          throw new InstallEnvironmentError('distribution_current', 'Установлена актуальная версия.');
        }
      }

      const artifact = release;

      return {
        target,
        external: false,
        fromVersion: current ?? null,
        targetVersion: artifact?.version ?? null,
        command: artifact ? `${label} ${artifact.version} (ARM64)` : label,
        prefix: path.dirname(target),
        warnings: [{ code: 'android_confirmation', message: '' }],
        /**
         * Один запуск покрывает загрузку, запрос системного разрешения и probe.
         * Успех Android не должен скрывать несовместимый исполняемый файл.
         */
        async run(abort, progress) {
          if (artifact) {
            await stage(directory, id, artifact, abort);
          }

          abort.throwIfAborted();

          if (await selectedLink(target) !== selected) {
            throw new InstallEnvironmentError('preparation_changed', 'Состояние программы изменилось.');
          }

          await request(socket, id, artifact, abort);
          await progress(removing ? 'cleanup' : 'version');

          if (!artifact) {
            if (await selectedLink(target)) {
              throw new InstallEnvironmentError('android_package_failed', 'Пакет остался на устройстве.');
            }

            return { warnings: [] };
          }

          const version = await check(id, home, abort, true).catch(() => undefined);

          abort.throwIfAborted();

          if (version !== artifact.version) {
            throw new InstallEnvironmentError('android_package_probe_failed',
              'После установки Android не удалось запустить программу требуемой версии.');
          }

          await rememberAndroidRelease(directory, id, artifact);

          return {
            version,
            warnings: [],
          };
        },
      };
    },
  };
}

export const androidHarness = process.platform === 'android' ? androidDistribution('dsh') : undefined;
export const androidCodex = process.platform === 'android' ? androidDistribution('codex') : undefined;
