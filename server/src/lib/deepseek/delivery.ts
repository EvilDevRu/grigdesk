import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import distribution from '../../../deepseek-distribution.json' with { type: 'json' };
import rawHost from '../../../deepseek-host-contract.json' with { type: 'json' };
import { decodeDeepSeekHostContract } from '../../../../shared/chat/deepSeekBinary.ts';
import type { ProviderDistributionRequest } from '../../../../shared/chat/providersContracts.ts';
import { lstatOrNull } from '../../../../shared/node/binaryInstall.ts';
import { sha256File } from '../../../../shared/node/hash.ts';
import { dataHome, dataPath } from '../../../../shared/runtime/dataHome.ts';
import { compareProductVersions } from '../../../../shared/runtime/productReleaseVersion.ts';
import { runtimeRoot } from '../runtimePaths.ts';
import { parseGlmAccessMode } from '../glm/contract.ts';
import { isOutdated } from '../executors/_npmLatest.ts';
import type {
  DistributionOperation, DistributionPlan, DistributionProgress,
} from '../providerInstall/distributionPlan.ts';
import { canManageDeepSeekBinary, deepSeekTarget, selectedDeepSeekBinary } from './distribution.ts';
import { probeDeepSeekBinaryCached } from './binaryProbe.ts';
import { fetchDeepSeekRelease, resolveHarnessRelease } from './distributionSource.ts';
import { hasDeepSeekReceipt, installBinary, uninstallBinary } from './installer.ts';
import type { DeepSeekRuntimeConfig } from './runtimeProcess.ts';

export const deepSeekDeliveryGroup = 'deepseek-harness';
const cooldownMs = 6 * 60 * 60 * 1000;
const hostContract = decodeDeepSeekHostContract(rawHost);
const hash = /^[a-f0-9]{64}$/u;

type DeliveryConfig = DeepSeekRuntimeConfig & { installationBin?: string; dataHome?: string };
type Release = Awaited<ReturnType<typeof resolveHarnessRelease>>;
type GlmMode = typeof hostContract.glm.mode;

interface PreparedDelivery {
  release?: Release;
  targetSha256: string | null;
  activePath: string;
  progress: DistributionProgress;
}

interface Reserve {
  file: string;
  sha256: string;
  binaryVersion: string;
  mtimeMs: number;
}

interface CatalogState {
  expires: number;
  latest?: Release;
  pending?: Promise<void>;
}

const catalogs = new Map<string, CatalogState>();
const reserveProbes = new Map<string, { signature: string; pending: Promise<Reserve | undefined> }>();

/**
 * В checkout используется его bin. Установка релиза хранит изменяемый bin в папке данных,
 * чтобы не менять файл, внесённый в подписанную опись серверного комплекта.
 * Цель совпадает с путём, по которому резолвер ищет управляемый Harness.
 */
function deliveryPaths(config: DeliveryConfig) {
  const root = config.rootDir ?? runtimeRoot();
  const target = deepSeekTarget(config);
  const home = config.dataHome ?? dataHome({ env: process.env, home: os.homedir() });

  return { root, target, releasesDir: path.join(dataPath(home, 'deepseekRuntime'), 'releases') };
}

/**
 * Каталог общий для DeepSeek, GLM и Qwen. Параллельные запросы делят одну проверку.
 * Ручная проверка и плановый таймер допускают обновление ещё свежего кэша.
 */
export async function refreshDeepSeekDelivery(
  config: DeliveryConfig, signal?: AbortSignal, force = false,
): Promise<void> {
  if (!canManageDeepSeekBinary(config)) {
    return;
  }

  const { root } = deliveryPaths(config);
  const state = catalogs.get(root) ?? { expires: 0 };

  catalogs.set(root, state);

  if (state.pending) {
    return state.pending;
  }

  if (!force && state.expires > Date.now()) {
    return;
  }

  state.pending = (async () => {
    try {
      state.latest = await resolveHarnessRelease(await releaseOptions(root, signal));
    } catch {
      signal?.throwIfAborted();
    } finally {
      state.expires = Date.now() + cooldownMs;
      state.pending = undefined;
    }
  })();

  return state.pending;
}

/**
 * Версия потребителя читается из текущего R, одинаково для исходников и SEA.
 * Явный тег задаётся только операцией пользователя; default для UI — stable.
 */
async function releaseOptions(root: string, signal?: AbortSignal) {
  return {
    repository: distribution.repository,
    catalog: distribution.catalog,
    hostContract,
    serverVersion: (await fs.readFile(path.join(root, 'VERSION'), 'utf8')).trim(),
    compare: compareProductVersions,
    signal,
  };
}

/**
 * Stable с тем же базовым номером новее предварительного ELF.
 * Произвольный вывод upstream не участвует в сравнении версии поставки.
 */
function newerVersion(current: string, latest: string): boolean {
  return isOutdated(current, latest) || /^\d+\.\d+\.\d+$/u.test(latest) && current.startsWith(latest + '-');
}

/**
 * UI получает версию и тег одного снимка, без сетевого запроса на каждый рендер.
 * Установленный предварительный выпуск сравнивается с появившимся stable.
 */
export function availableDeepSeekRelease(config: DeliveryConfig, binaryVersion?: string) {
  const { root } = deliveryPaths(config);
  const release = catalogs.get(root)?.latest;

  if (release && (!binaryVersion || newerVersion(binaryVersion, release.asset.binaryVersion))) {
    return { availableVersion: release.asset.binaryVersion, availableTag: release.manifest.tag };
  }

  return {};
}

/**
 * Подтверждение закрепляет выбранный релиз и байты существующей управляемой копии.
 * При первой установке достаточен базовый допуск хоста. При замене сохраняем рабочий Coding Plan.
 */
export async function prepareDeepSeekDistribution(
  config: DeliveryConfig, operation: DistributionOperation,
): Promise<DistributionPlan> {
  const { root, target } = deliveryPaths(config);
  const activePath = selectedDeepSeekBinary(config);
  const external = !canManageDeepSeekBinary(config);
  const active = await probeDeepSeekBinaryCached(activePath).catch(() => null);
  const fromVersion = active?.info.binaryVersion ?? null;
  const denied = operation === 'uninstall' ? !(await deepSeekDistributionActions(config)).canUninstall
    : operation === 'install' ? !external && Boolean(fromVersion) : external || !fromVersion;

  if (denied) {
    throw Object.assign(new Error('Действие недоступно для выбранной копии Harness'), {
      code: 'unsupported_action',
    });
  }

  const glmMode = operation !== 'install' && active?.info.glm.admission.some(({ mode }) => mode === 'coding-plan')
    ? 'coding-plan' : hostContract.glm.mode;
  const lstat = await lstatOrNull(target);

  if (lstat && (!lstat.isFile() || !await hasDeepSeekReceipt(target))) {
    throw Object.assign(new Error('Целевой файл Harness не принадлежит установщику GrigDesk'), {
      code: 'installation_conflict',
    });
  }

  const targetSha256 = lstat ? await sha256File(target) : null;
  const tag = operation === 'reinstall' ? `v${fromVersion}` : undefined;
  const release = operation === 'uninstall' ? undefined
    : await resolveHarnessRelease({ ...await releaseOptions(root), tag, glmMode });
  const targetVersion = release?.asset.binaryVersion ?? null;

  if (operation === 'update' && targetVersion && !newerVersion(fromVersion!, targetVersion)) {
    throw Object.assign(new Error('Уже установлен последний выпуск Harness'), { code: 'distribution_current' });
  }
  if (operation === 'reinstall' && fromVersion !== targetVersion) {
    throw Object.assign(new Error('Выпуск установленной версии Harness недоступен'), {
      code: 'deepseek_release_invalid',
    });
  }

  return {
    target,
    external,
    fromVersion,
    targetVersion,
    run: (signal, progress) => installDeepSeekDelivery(config, signal,
      { action: operation, tag: release?.manifest.tag }, glmMode, { release, targetSha256, activePath, progress }),
  };
}

/**
 * Резервы — обычные приватные файлы владельца под каталогом своей SHA.
 * Повреждённая копия пропускается до запуска metadata-пробы.
 */
async function readReserve(directory: string, sha256: string): Promise<Reserve | undefined> {
  const file = path.join(directory, 'deepseek');
  const [folder, stat] = await Promise.all([fs.lstat(directory), fs.lstat(file)]);
  const uid = process.getuid?.();

  if (!folder.isDirectory() || folder.uid !== uid || (folder.mode & 0o077) !== 0
    || !stat.isFile() || stat.uid !== uid || (stat.mode & 0o022) !== 0) {
    return;
  }

  const signature = [stat.dev, stat.ino, stat.size, stat.ctimeMs, stat.mtimeMs].join(':');
  const cached = reserveProbes.get(file);

  if (cached?.signature === signature) {
    return cached.pending;
  }

  const pending = (async () => {
    if (await sha256File(file) !== sha256) {
      return;
    }

    const probed = await probeDeepSeekBinaryCached(file);

    if (probed.file.sha256 === sha256) {
      return { file, sha256, binaryVersion: probed.info.binaryVersion, mtimeMs: stat.mtimeMs };
    }
  })();

  const entry = { signature, pending };

  reserveProbes.set(file, entry);
  void pending.catch(() => {
    if (reserveProbes.get(file) === entry) {
      reserveProbes.delete(file);
    }
  });

  return pending;
}

/**
 * Список строится по резервам, созданным установщиком, и упорядочен от свежего.
 * Проверка каталогов исключает переход через ссылку или дерево другого владельца.
 */
async function reserves(config: DeliveryConfig): Promise<Reserve[]> {
  const { releasesDir } = deliveryPaths(config);
  const stat = await fs.lstat(releasesDir).catch(() => null);

  if (!stat?.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
    return [];
  }

  const entries = await fs.readdir(releasesDir, { withFileTypes: true }).catch(() => []);
  const result = [];

  for (const entry of entries) {
    if (entry.isDirectory() && hash.test(entry.name)) {
      const directory = path.join(releasesDir, entry.name);
      const reserve = await readReserve(directory, entry.name).catch(() => undefined);

      if (reserve) {
        result.push(reserve);
      }
    }
  }

  return result.sort((a, b) => b.mtimeMs - a.mtimeMs || a.sha256.localeCompare(b.sha256));
}

/**
 * Копия из прежней папки установки остаётся доступной при переходе на внешний Harness.
 * Обычные резервы предшествуют ей, чтобы повторный откат мог вернуть заменённый выпуск.
 */
async function rollbackSources(config: DeliveryConfig, target: string): Promise<Reserve[]> {
  const saved = await reserves(config);
  const bundled = config.deepseekManagedBin && config.deepseekBin;

  if (bundled && bundled !== target) {
    const previous = await probeDeepSeekBinaryCached(bundled).catch(() => null);

    if (previous) {
      saved.push({
        file: bundled,
        sha256: previous.file.sha256,
        binaryVersion: previous.info.binaryVersion,
        mtimeMs: 0,
      });
    }
  }

  return saved;
}

/**
 * Откат исключает те же байты, которые уже стоят в target.
 * SHA связывает кнопку с конкретным резервом даже при совпадающем номере версии.
 */
export async function deepSeekRollback(config: DeliveryConfig) {
  if (!canManageDeepSeekBinary(config)) {
    return { canRollback: false };
  }

  const { target } = deliveryPaths(config);
  const sources = await rollbackSources(config, target);

  if (sources.length === 0) {
    return { canRollback: false };
  }

  const current = await probeDeepSeekBinaryCached(selectedDeepSeekBinary(config)).catch(() => null);
  const reserve = sources.find(({ sha256 }) => sha256 !== current?.file.sha256);

  return reserve ? { canRollback: true, rollbackVersion: reserve.binaryVersion, rollbackTag: reserve.sha256 }
    : { canRollback: false };
}

/**
 * Карточки получают одинаковые файловые действия независимо от ключа и готовности
 * конкретного исполнителя. Резервы доступны, пока есть активная копия.
 */
export async function deepSeekDistributionActions(config: DeliveryConfig) {
  if (!canManageDeepSeekBinary(config)) {
    return {};
  }

  const { target } = deliveryPaths(config);
  const active = selectedDeepSeekBinary(config);
  const stat = await lstatOrNull(active);

  if (!stat) {
    return { canUninstall: false, canRollback: false };
  }

  const canUninstall = active === target
    ? await hasDeepSeekReceipt(target).catch(() => false)
    : Boolean(config.deepseekManagedBin && active === config.deepseekBin && stat.isFile());

  return { canUninstall, ...await deepSeekRollback(config) };
}

/**
 * Карточки используют единый target и общую блокировку публикации и удаления.
 * Кандидат удерживается в своём staging до проверки и удаляется после любого исхода.
 */
export async function installDeepSeekDelivery(
  config: DeliveryConfig, signal: AbortSignal | undefined, request: ProviderDistributionRequest,
  glmMode: GlmMode = parseGlmAccessMode(process.env.GRIGDESK_GLM_API_MODE) ?? 'api',
  prepared?: PreparedDelivery,
) {
  const external = !canManageDeepSeekBinary(config);
  const activePath = selectedDeepSeekBinary(config);

  if (external && request.action !== 'install') {
    throw new Error('Управление недоступно для вручную выбранного файла DeepSeek');
  }
  if (prepared && prepared.activePath !== activePath) {
    throw Object.assign(new Error('Выбранная копия Harness изменилась после подтверждения'), {
      code: 'preparation_changed',
    });
  }

  const { root, target, releasesDir } = deliveryPaths(config);

  signal?.throwIfAborted();
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });

  if (request.action === 'uninstall') {
    return uninstallBinary({
      target,
      disableFallback: Boolean(config.deepseekManagedBin),
      expectedSha256: prepared?.targetSha256,
      signal,
    });
  }

  const active = await probeDeepSeekBinaryCached(activePath, signal).catch(() => null);
  const current = activePath === target ? active : null;
  const targetExists = await fs.lstat(target).catch(() => null);
  const currentSha256 = current?.file.sha256 ?? (targetExists ? undefined : null);
  const options = {
    target,
    releasesDir,
    hostContract,
    glmMode,
    signal,
    currentSha256: prepared ? prepared.targetSha256 : currentSha256,
    activateOverride: external ? config.deepseekBinOverride : undefined,
    bundledJournalWrite: activePath !== target ? active?.info.journal.write : undefined,
  };

  if (request.action === 'rollback') {
    const reserve = (await rollbackSources(config, target)).find(({ sha256 }) =>
      sha256 !== active?.file.sha256 && (!request.tag || sha256 === request.tag));

    if (!reserve) {
      throw new Error('Подходящий резерв DeepSeek не найден');
    }

    return installBinary({ ...options, binary: reserve.file, expectedSha256: reserve.sha256 });
  }

  const source = await releaseOptions(root, signal);
  const resolved = catalogs.get(root)?.latest;
  const cached = prepared?.release ?? (resolved?.manifest.tag === request.tag ? resolved : undefined);
  const download = await fetchDeepSeekRelease({
    ...source,
    tag: request.tag,
    resolved: cached,
    glmMode,
    stagingDir: path.dirname(target),
    onDownloadProgress: prepared
      ? (receivedBytes, totalBytes) => prepared.progress('download-install', { receivedBytes, totalBytes })
      : undefined,
  });

  try {
    if (!external && active && request.action !== 'reinstall'
      && !newerVersion(active.info.binaryVersion, download.asset.binaryVersion)) {
      throw new Error('Версия кандидата DeepSeek должна быть новее установленной');
    }

    await prepared?.progress('version');

    return await installBinary({ ...options, binary: download.file, expectedSha256: download.asset.sha256 });
  } finally {
    await download.cleanup();
  }
}
