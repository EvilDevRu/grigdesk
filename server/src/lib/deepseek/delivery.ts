import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import rawHost from '../../../deepseek-host-contract.json' with { type: 'json' };
import { decodeDeepSeekHostContract } from '../../../../shared/chat/deepSeekBinary.ts';
import type {
  ProviderDistributionRequest, ProviderDistributionResult,
} from '../../../../shared/chat/providersContracts.ts';
import type {
  ProviderInstallNotice, ProviderInstallTerminal,
} from '../../../../shared/chat/providerInstallContracts.ts';
import { isRecord } from '../../../../shared/lib/objects.ts';
import { shellQuote } from '../../../../shared/lib/shellQuote.ts';
import { sha256File } from '../../../../shared/node/hash.ts';
import { compareProductVersions } from '../../../../shared/runtime/productReleaseVersion.ts';
import { applyEnvChanges, readEnvFile, updateEnvFile } from '../envFile.ts';
import { parseGlmAccessMode } from '../glm/contract.ts';
import {
  contextWarnings, buildInstallContext, type ActiveBinding,
} from '../providerInstall/installContext.ts';
import reviewedHooks from '../providerInstall/npmReviewedHooks.json' with { type: 'json' };
import { executeNpmStrategy } from '../providerInstall/npmStrategy.ts';
import { InstallEnvironmentError } from '../providerInstall/npmEnvironment.ts';
import { setupBashTerminal } from '../providerInstall/terminalSetup.ts';
import { ptyStartEnvironment, resolveUserCliEnvironment } from '../providerInstall/userCliEnvironment.ts';
import type {
  DistributionEnvironment, DistributionPlan, DistributionProgress,
} from '../providerInstall/distributionPlan.ts';
import { runCommand } from '../packageInstall/runCommand.ts';
import { nodeExecutable, runtimeRoot } from '../runtimePaths.ts';
import {
  canManageDeepSeekBinary, findLegacyDeepSeekBinary, selectedDeepSeekBinary, type DeepSeekNpmBinding,
} from './distribution.ts';
import { probeDeepSeekBinary, probeDeepSeekBinaryCached } from './binaryProbe.ts';
import { prepareWindowsHarness } from './windowsDelivery.ts';
import { compareHarnessVersions, LATEST_RELEASE, resolveHarnessRelease } from './distributionSource.ts';
import type { DeepSeekRuntimeConfig } from './runtimeProcess.ts';

export const deepSeekDeliveryGroup = 'deepseek-harness';

const cooldownMs = 6 * 60 * 60 * 1000;
const hostContract = decodeDeepSeekHostContract(rawHost);
const npmBinding = {
  packageId: '@grigdesk/dsh',
  binName: 'dsh',
  configKey: 'deepseekBin',
  envKey: 'GRIGDESK_DEEPSEEK_BIN',
};
const bindingKey = 'GRIGDESK_DEEPSEEK_NPM_BINDING';
const versionPattern = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;

type DeliveryConfig = DeepSeekRuntimeConfig & { envPath?: string };
type Release = Awaited<ReturnType<typeof resolveHarnessRelease>>;

interface ReleaseCheck {
  expires: number;
  latest?: Release;
  pending?: Promise<void>;
}

interface PackageState {
  version: string;
  binary: string | null;
  installedVersions: string[];
  warnings: ProviderInstallNotice[];
}

const releaseChecks = new Map<string, ReleaseCheck>();
const pendingStatus = new Map<string, Promise<PackageState | null>>();

const absolute = (value: unknown): value is string =>
  typeof value === 'string' && path.isAbsolute(value) && !value.includes('\0');

const tagPattern = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith('v') && versionPattern.test(value.slice(1));

const failure = (code: string, message: string) => Object.assign(new Error(message), { code });

/**
 * Версия общая для DeepSeek, GLM и Qwen. Параллельные запросы делят одну проверку.
 * Ручная проверка и плановый таймер допускают обновление ещё свежего кэша.
 */
export async function refreshDeepSeekDelivery(
  config: DeliveryConfig, signal?: AbortSignal, force = false,
): Promise<void> {
  const root = config.rootDir ?? runtimeRoot();
  const state = releaseChecks.get(root) ?? { expires: 0 };

  releaseChecks.set(root, state);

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
 * Обычная установка из карточки следует latest в реестре npm.
 */
async function releaseOptions(root: string, signal?: AbortSignal) {
  return {
    hostContract,
    serverVersion: (await fs.readFile(path.join(root, 'VERSION'), 'utf8')).trim(),
    compare: compareProductVersions,
    signal,
  };
}

/**
 * UI получает версию и тег одного снимка, без сетевого запроса на каждый рендер.
 * Сравнение учитывает переход с предварительного выпуска на stable.
 */
export function availableDeepSeekRelease(config: DeliveryConfig, binaryVersion?: string) {
  const release = releaseChecks.get(config.rootDir ?? runtimeRoot())?.latest;

  if (release && (!binaryVersion
    || (compareHarnessVersions(release.asset.binaryVersion, binaryVersion) ?? 0) > 0)) {
    return { availableVersion: release.asset.binaryVersion, availableTag: release.manifest.tag };
  }

  return {};
}

/**
 * Установщик запускается серверным Node по пути внутри выбранного npm-пакета.
 * Вывод stderr и подробности окружения остаются внутри дочернего процесса.
 */
async function launcher(packageRoot: string, action: 'install' | 'status' | 'remove',
  env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<unknown> {
  const file = path.join(packageRoot, 'bin/dsh.mjs');
  const result = await runCommand(nodeExecutable(), [file, action, '--json'], {
    cwd: packageRoot,
    env,
    signal,
    timeoutMs: action === 'install' ? 21 * 60_000 : 15_000,
  });

  if (result.code !== 0 || result.aborted || result.timedOut || result.stdoutTruncated) {
    throw failure('deepseek_package_failed', 'npm-пакет DSH не завершил обслуживание');
  }

  try {
    return JSON.parse(result.stdout);
  } catch {
    throw failure('deepseek_package_protocol', 'Установите выпуск @grigdesk/dsh с поддержкой install --json');
  }
}

const warningsOf = (value: unknown): ProviderInstallNotice[] => (Array.isArray(value) ? value : [])
  .filter((entry) => isRecord(entry) && typeof entry.code === 'string' && typeof entry.message === 'string')
  .slice(0, 20).map(({ code, message }) => ({ code: code.slice(0, 100), message: message.slice(0, 1024) }));

/**
 * Для привязки принимается стабильный путь ELF через current в каталоге пакета.
 * Отчёт протокола 2 не содержит команд терминала: их создаёт npm, сервер их не читает.
 */
function decodePackage(value: unknown): PackageState {
  if (!isRecord(value) || typeof value.version !== 'string' || !versionPattern.test(value.version)
    || !absolute(value.dataHome) || !Array.isArray(value.installedVersions)
    || !value.installedVersions.every(tagPattern)) {
    throw failure('deepseek_package_protocol', 'Повреждён отчёт npm-пакета DSH');
  }

  if (value.binary !== null && value.binary !== path.join(value.dataHome, 'current/deepseek')) {
    throw failure('deepseek_package_protocol', 'Пакет DSH вернул посторонний путь ELF');
  }

  return {
    version: value.version,
    binary: value.binary,
    installedVersions: value.installedVersions,
    warnings: warningsOf(value.warnings),
  };
}

/**
 * Чтение статуса не запускает npm и не требует сети. Карточки делят один короткий
 * запрос к launcher из сохранённой привязки.
 */
function boundStatus(packageRoot: string): Promise<PackageState | null> {
  let pending = pendingStatus.get(packageRoot);

  if (!pending) {
    pending = launcher(packageRoot, 'status', process.env).then(decodePackage).catch(() => null)
      .finally(() => pendingStatus.delete(packageRoot));
    pendingStatus.set(packageRoot, pending);
  }

  return pending;
}

/**
 * Для отката выбирается самая новая сохранённая версия ниже действующей.
 * Новые версии сохраняются в пакете и могут снова устанавливаться через обновление.
 */
function rollbackTag(state: PackageState | null, current?: string | null): string | undefined {
  const version = current ?? state?.version;

  return version ? state?.installedVersions
    .filter((tag) => (compareHarnessVersions(tag.slice(1), version) ?? 0) < 0)
    .sort((left, right) => compareHarnessVersions(right.slice(1), left.slice(1)) ?? 0)[0] : undefined;
}

/**
 * Действия над npm-копией публикуются для трёх карточек. Список версий
 * принадлежит пакету, поэтому этот код не читает и не удаляет каталоги ELF.
 */
export async function deepSeekDistributionActions(config: DeliveryConfig) {
  const binding = canManageDeepSeekBinary(config) ? config.deepseekNpmBinding : null;

  if (binding?.kind === 'windows-release') {
    return {
      packageUnavailable: !await fs.stat(binding.binary).then((stat) => stat.isFile(), () => false),
      canUninstall: true,
      canRollback: false,
    };
  }

  const state = binding ? await boundStatus(binding.packageRoot) : null;
  const current = state?.binary ? await probeDeepSeekBinaryCached(state.binary).catch(() => null) : null;
  const tag = current ? rollbackTag(state, current.info.binaryVersion) : undefined;

  return {
    packageUnavailable: Boolean(binding && !state),
    canUninstall: Boolean(binding),
    canRollback: Boolean(tag),
    rollbackVersion: tag?.slice(1),
    rollbackTag: tag,
  };
}

/**
 * Действующая npm-привязка ставит `dsh` в `<prefix>/bin` — тот же каталог, что и у
 * остальных npm-исполнителей. Пакет одной командой, поэтому управляемый блок PATH
 * получает одну запись на префикс.
 */
export async function deepSeekCommandBindings(config: DeliveryConfig): Promise<ActiveBinding[]> {
  const binding = config.deepseekNpmBinding;

  if (!binding || binding.kind || !canManageDeepSeekBinary(config)
    || !await fs.stat(binding.packageRoot).then((stat) => stat.isDirectory(), () => false)) {
    return [];
  }

  return [{ name: npmBinding.binName, directory: path.resolve(binding.packageRoot, '../../../../bin') }];
}

/**
 * Отсутствие каталога разрешает снять осиротевшую привязку без npm и launcher.
 * Другие ошибки проверки должны сохранять привязку для повторного удаления.
 */
async function packagePresent(packageRoot: string): Promise<boolean> {
  try {
    await fs.lstat(packageRoot);

    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }

    throw error;
  }
}

/**
 * Ссылка npm на пропавший каталог пакета — не чужая команда, а остаток нашей
 * собственной установки. Общая проверка цели видит в битой ссылке конфликт,
 * поэтому снимаем её до подготовки: npm создаст новую при установке.
 * Ссылку на чужой путь не трогаем — там остаётся штатный npm_bin_conflict.
 */
async function removeStaleBinLink(packageRoot: string): Promise<void> {
  const prefix = path.resolve(packageRoot, '../../../..');
  const link = path.join(prefix, 'bin', npmBinding.binName);
  const stat = await fs.lstat(link).catch(() => null);

  if (!stat?.isSymbolicLink() || await fs.realpath(link).catch(() => null) !== null) {
    return;
  }

  const target = path.resolve(path.dirname(link), await fs.readlink(link));

  if (target.startsWith(packageRoot + path.sep)) {
    await fs.unlink(link);
  }
}

/**
 * Прежняя копия Harness остаётся на месте после перехода на npm-пакет. Её путь
 * нужен только для предупреждения при снятии привязки: сам файл сервер не удаляет.
 */
function legacyCopy(environment: DistributionEnvironment): string | undefined {
  return findLegacyDeepSeekBinary(environment.roots.dataHome,
    path.join(environment.roots.installationRoot, 'bin'));
}

/**
 * Способ установки сверяется с реестром проверенных хуков до подтверждения: пакет,
 * для которого GrigDesk ещё не выпустил профиль, нельзя предложить к установке.
 */
function assertReviewedRelease(version: string | null): void {
  if (version === null) {
    return;
  }

  const reviewed = reviewedHooks.some((entry) => entry.name === npmBinding.packageId
    && entry.reviewedVersion === version);

  if (!reviewed) {
    throw failure('installer_strategy_unverified',
      `Способ установки @grigdesk/dsh@${version} не проверен: нужен выпуск GrigDesk с профилем этой версии`);
  }
}

/**
 * Готовит npm-префикс через общую логику исполнителей и строит PATH для DSH.
 * Ошибка startup-файлов оставляет исходную пользовательскую среду для npm.
 */
async function npmContext(config: DeliveryConfig, request: ProviderDistributionRequest,
  environment: DistributionEnvironment, boundRoot?: string) {
  const { home, scratch } = environment;
  const uninstall = request.action === 'uninstall';
  const base: NodeJS.ProcessEnv = { ...environment.env, HOME: home };

  await fs.mkdir(scratch, { recursive: true, mode: 0o700 });

  const shell = await resolveUserCliEnvironment({
    env: base,
    cliName: npmBinding.binName,
    scratch,
  }).catch(() => null);
  const env = { ...shell?.env ?? ptyStartEnvironment(base) };
  const packageKeys = [
    'GRIGDESK_DEEPSEEK_DATA_HOME', 'GRIGDESK_DEEPSEEK_DOWNLOAD_BASE',
  ];

  for (const key of packageKeys) {
    if (base[key]) {
      env[key] = base[key];
    }
  }

  const command = {
    executable: 'npm',
    args: [],
    command: '',
    fallbackCommand: '',
    npmBinding,
  };
  const requestedPrefix = boundRoot ? path.resolve(boundRoot, '../../../..') : undefined;
  const context = await buildInstallContext({
    ...environment,
    config: { ...config },
    env,
    cliName: npmBinding.binName,
    command,
    declared: {
      install: command,
      update: command,
      loginCommand: '',
    },
    operation: request.action === 'install' ? 'install' : 'update',
    withShell: !uninstall,
    requestedPrefix,
  });

  // Первая установка следует правилу остальных CLI: при недоступном npm-prefix
  // пакет уходит в ~/.local. Привязанный пакет всегда ставится в свой прежний prefix.
  if (!context.npm || boundRoot && context.npm.fallback) {
    throw new InstallEnvironmentError('npm_prefix_unwritable', boundRoot
      ? 'Недоступен npm-префикс установленного DSH'
      : 'Не найден npm для установки DSH');
  }

  return {
    ...context,
    npm: context.npm,
  };
}

/**
 * Preview фиксирует точный релиз и выбранный префикс. Откат берётся только
 * из установленных пакетом версий и проходит ту же проверку манифеста.
 */
export async function prepareDeepSeekDistribution(
  config: DeliveryConfig, request: ProviderDistributionRequest, environment: DistributionEnvironment,
  resolveRelease = resolveHarnessRelease,
): Promise<DistributionPlan> {
  if (process.platform === 'win32') {
    return prepareWindowsHarness({
      config,
      request,
      environment,
      resolveRelease: async (tag, expectedTag, glmMode) => resolveRelease({
        ...await releaseOptions(config.rootDir ?? runtimeRoot(), environment.signal),
        tag,
        expectedTag,
        glmMode,
      }),
      defaultGlmMode: hostContract.glm.mode,
      bindingKey,
      binKey: npmBinding.envKey,
    });
  }

  const activePath = selectedDeepSeekBinary(config);
  const external = !canManageDeepSeekBinary(config);
  const binding = external ? null : config.deepseekNpmBinding;
  const active = await probeDeepSeekBinaryCached(activePath).catch(() => null);
  const state = binding ? await boundStatus(binding.packageRoot) : null;
  const fromVersion = active?.info.binaryVersion ?? state?.version ?? null;
  const action = request.action;
  const uninstall = action === 'uninstall';

  if (action !== 'install' && (external || !binding)) {
    throw new InstallEnvironmentError('unsupported_action', 'Сначала подключите npm-пакет DSH в карточке');
  }
  if (!state && (action === 'rollback' || action === 'update')) {
    throw failure('deepseek_package_unavailable', 'Пакет DSH недоступен по сохранённому пути');
  }

  let tag = request.tag;

  if (action === 'reinstall' && fromVersion) {
    tag = `v${fromVersion}`;
  }
  if (action === 'rollback') {
    tag ??= rollbackTag(state, fromVersion);

    if (!tag || !state?.installedVersions.includes(tag) || tag === `v${fromVersion}`) {
      throw new InstallEnvironmentError('unsupported_action', 'Версия Harness для отката недоступна');
    }
  }

  const boundRoot = binding?.packageRoot;
  const detachOnly = uninstall && boundRoot && !await packagePresent(boundRoot);

  if (boundRoot && !detachOnly) {
    await removeStaleBinLink(boundRoot);
  }

  const context = detachOnly ? null : await npmContext(config, request, environment,
    state || uninstall ? boundRoot : undefined);
  const prefix = context?.npm.prefix ?? path.resolve(boundRoot!, '../../../..');
  const packageRoot = path.join(prefix, 'lib/node_modules', npmBinding.packageId);

  // Даже при заходе с карточки DeepSeek сохраняем рабочий режим GLM.
  const codingPlan = active?.info.glm.admission.some(({ mode }) => mode === 'coding-plan');
  const glmMode = parseGlmAccessMode(environment.env.GRIGDESK_GLM_API_MODE)
    ?? (codingPlan ? 'coding-plan' : hostContract.glm.mode);
  const release = uninstall ? null : await resolveRelease({
    ...await releaseOptions(config.rootDir ?? runtimeRoot(), environment.signal),
    tag: action === 'update' ? undefined : tag,
    expectedTag: action === 'update' && tag !== LATEST_RELEASE ? tag : undefined,
    glmMode,
  });
  const targetVersion = release?.manifest.tag.slice(1) ?? null;

  if (action === 'update' && fromVersion && targetVersion
    && (compareHarnessVersions(targetVersion, fromVersion) ?? 0) <= 0) {
    throw failure('distribution_current', 'Уже установлен последний выпуск Harness');
  }

  assertReviewedRelease(targetVersion);

  const envPath = config.envPath;

  if (!envPath) {
    throw failure('npm_binding_failed', 'Не задан файл настроек исполнителя');
  }

  const stored = await readEnvFile(envPath);
  const expected = {
    [npmBinding.envKey]: stored[npmBinding.envKey] ?? null,
    [bindingKey]: stored[bindingKey] ?? null,
  };
  const command = uninstall ? `npm uninstall -g ${npmBinding.packageId}`
    : `npm i -g ${npmBinding.packageId}@${targetVersion}`;
  const warnings: ProviderInstallNotice[] = context ? contextWarnings(context) : [];

  if (context?.npm.fallback) {
    warnings.push({
      code: 'npm_prefix_fallback',
      message: 'npm-префикс недоступен для записи: пакет DSH ставится в ~/.local.',
    });
  }

  // Окно подтверждения показывает то же действие, что и для установленного пакета:
  // команда валидна для клиента, хотя npm при отсутствующем пакете не вызывается.
  if (detachOnly) {
    warnings.push({
      code: 'deepseek_package_detached',
      message: 'Пакет DSH уже отсутствует: привязка снимается без npm.',
    });
  }

  return {
    target: packageRoot,
    external,
    fromVersion,
    targetVersion,
    command: `${command} --prefix ${shellQuote(prefix)}`,
    prefix,
    warnings,
    run: (signal, progress) => installDeepSeekDelivery(config, {
      context,
      environment,
      packageRoot,
      release,
      targetVersion,
      expected,
      activePath,
      glmMode,
      envPath,
      previousCodec: active?.info.journal.write,
    }, signal, progress),
  };
}

interface PreparedDelivery {
  context: Awaited<ReturnType<typeof npmContext>> | null;
  environment: DistributionEnvironment;
  packageRoot: string;
  release: Release | null;
  targetVersion: string | null;
  expected: Record<string, string | null>;
  activePath: string;
  glmMode: typeof hostContract.glm.mode;
  envPath: string;
  previousCodec?: number;
}

/**
 * Сохраняет npm-привязку и ELF одним обновлением .env, после сопоставления
 * прежнего значения. Текущие адаптеры получают этот же выбор без перезапуска.
 */
async function activate(config: DeliveryConfig, prepared: PreparedDelivery,
  binding: DeepSeekNpmBinding | null): Promise<void> {
  const binary = binding?.binary ?? null;
  const changes = {
    [npmBinding.envKey]: binary,
    [bindingKey]: binding ? Buffer.from(JSON.stringify(binding)).toString('base64url') : null,
  };

  await updateEnvFile(prepared.envPath, changes, { expected: prepared.expected });
  config.deepseekBin = binary ?? '';
  config.deepseekBinOverride = binary ?? undefined;
  config.deepseekNpmBinding = binding;
  applyEnvChanges(changes, prepared.environment.env);
}

/**
 * После снятия привязки резолвер снова выберет прежнюю копию. Человек должен узнать
 * об этом в момент удаления, а не после перезапуска сервера.
 */
async function legacyNotice(environment: DistributionEnvironment): Promise<ProviderInstallNotice[]> {
  if (!legacyCopy(environment)) {
    return [];
  }

  return [{
    code: 'deepseek_legacy_copy',
    message: 'Прежняя копия Harness снова станет внешней после перезапуска. '
      + 'Удалите её файл, если она не нужна.',
  }];
}

/**
 * Стандартный этап терминала npm-исполнителей: управляемый блок PATH для `<prefix>/bin`
 * и проверка `dsh --version` в interactive и login Bash. Команды создаёт npm, поэтому
 * ожидаемый bin — ссылка префикса, а не отчёт пакета. Пакет остаётся установленным
 * при любой ошибке настройки. Без плана причина берётся из контекста оболочки,
 * как в общем этапе: конфликт порядка PATH — это `conflict`, а не `needs_setup`.
 */
async function setupTerminal(
  context: NonNullable<PreparedDelivery['context']>, environment: DistributionEnvironment,
  warnings: ProviderInstallNotice[], expectedVersion: string, signal: AbortSignal,
): Promise<ProviderInstallTerminal> {
  const shell = context.shell;
  const binDirectory = path.join(context.npm.prefix, 'bin');

  if (!shell?.plan || !shell.report.bash) {
    const reason = shell?.reason ?? 'terminal_setup_required';

    return {
      status: reason === 'terminal_command_conflict' ? 'conflict' : 'needs_setup',
      reason,
      binDirectory,
      shell: shell?.report.shell ?? 'other',
    };
  }

  const result = await setupBashTerminal({
    plan: shell.plan,
    env: environment.env,
    roots: environment.roots,
    home: environment.home,
    scratch: environment.scratch,
    bash: shell.report.bash,
    cliName: npmBinding.binName,
    expectedBin: path.join(binDirectory, npmBinding.binName),
    expectedVersion,
    nonce: randomBytes(12).toString('base64url'),
    signal,
  });

  warnings.push(...result.warnings);

  return result.terminal;
}

/**
 * Повторяем проверку после загрузки. За время ожидания пользователь мог
 * выбрать другую поставку или изменить настройки вне запущенного сервера.
 */
async function assertSelection(config: DeliveryConfig, prepared: PreparedDelivery): Promise<void> {
  const stored = await readEnvFile(prepared.envPath);

  if (prepared.activePath !== selectedDeepSeekBinary(config)
    || Object.entries(prepared.expected).some(([key, value]) => (stored[key] ?? null) !== value)) {
    throw failure('preparation_changed', 'Выбранная копия Harness изменилась после подтверждения');
  }
}

/**
 * Postinstall работает в приватной папке задания. Старая привязка читает
 * current даже во время обновления, поэтому до проверки запускать публикацию нельзя.
 */
async function installReviewedPackage(config: DeliveryConfig, prepared: PreparedDelivery,
  signal: AbortSignal, runNpm: (env: Record<string, string>) => Promise<void>) {
  const { context, packageRoot, targetVersion, release, glmMode } = prepared;

  if (!context || !release || !targetVersion) {
    throw failure('version_unverified', 'Не задан проверяемый выпуск Harness');
  }

  const stage = await fs.mkdtemp(path.join(prepared.environment.scratch, 'dsh-candidate-'));
  const env: Record<string, string> = { ...context.npm.runtime.env, GRIGDESK_DSH_STAGE: stage };
  const expected = release.asset.sha256;

  delete env.GRIGDESK_DSH_APPROVED_SHA256;

  try {
    await runNpm(env);
    signal.throwIfAborted();

    const candidate = path.join(stage, 'deepseek');

    if (!(await fs.lstat(candidate)).isFile() || await sha256File(candidate) !== expected) {
      throw failure('version_unverified', 'Контрольная сумма ELF отличается от манифеста Harness');
    }

    const info = await probeDeepSeekBinary(candidate);

    if (info.binaryVersion !== targetVersion || info.buildId !== release.asset.buildId
      || !info.glm.admission.some(({ mode }) => mode === glmMode)) {
      throw failure('version_unverified', 'Кандидат ELF не соответствует проверенному выпуску Harness');
    }

    await assertSelection(config, prepared);
    signal.throwIfAborted();

    const state = decodePackage(await launcher(packageRoot, 'install', {
      ...env,
      GRIGDESK_DSH_APPROVED_SHA256: expected,
    }, signal));

    if (!state.binary || targetVersion !== state.version
      || (await probeDeepSeekBinaryCached(state.binary, signal)).file.sha256 !== expected) {
      throw failure('version_unverified', 'npm-пакет DSH вернул другую версию ELF');
    }

    return {
      state,
      binary: state.binary,
      info,
    };
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}

/**
 * Удаление выполняет очистку перед снятием npm-пакета. При установке
 * сервер сначала подтверждает кандидата, затем привязывает опубликованную версию.
 */
async function installDeepSeekDelivery(config: DeliveryConfig, prepared: PreparedDelivery,
  signal: AbortSignal, progress: DistributionProgress): Promise<ProviderDistributionResult> {
  const { context, packageRoot, targetVersion } = prepared;
  const uninstall = targetVersion === null;

  await assertSelection(config, prepared);
  signal.throwIfAborted();

  if (uninstall && !await packagePresent(packageRoot)) {
    await progress('cleanup');
    await activate(config, prepared, null);

    return { warnings: await legacyNotice(prepared.environment) };
  }
  if (!context) {
    throw failure('preparation_changed', 'Пакет DSH появился после подтверждения удаления');
  }

  const { prefix, runtime } = context.npm;
  const warnings = contextWarnings(context);

  const runNpm = (env: Record<string, string>) => executeNpmStrategy({
    method: 'declared-npm',
    runtime: { ...runtime, env },
    prefix,
    packageId: npmBinding.packageId,
    version: targetVersion,
    binLinks: true,
    scratch: prepared.environment.scratch,
    signal,
  }, {
    phase: (phase) => progress(uninstall ? 'cleanup' : phase === 'version' ? 'version' : 'download-install'),
  });

  if (uninstall) {
    await progress('cleanup');

    const result = await launcher(packageRoot, 'remove', runtime.env, signal);

    warnings.push(...warningsOf(isRecord(result) ? result.warnings : null));
    await runNpm(runtime.env);

    if (await packagePresent(packageRoot)) {
      throw failure('uninstall_unverified', 'npm оставил каталог пакета DSH');
    }

    await activate(config, prepared, null);

    return { warnings: [...warnings, ...await legacyNotice(prepared.environment)] };
  }

  const { state, binary, info } = await installReviewedPackage(config, prepared, signal, runNpm);

  await activate(config, prepared, { binary, packageRoot });
  await progress('terminal');

  warnings.push(...state.warnings);

  const terminal = await setupTerminal(
    context, prepared.environment, warnings, info.upstreamVersion, signal,
  );

  if (prepared.previousCodec && !info.journal.read.includes(prepared.previousCodec)) {
    warnings.push({ code: 'distribution_memory_reset', message: '' });
  }

  return {
    version: state.version,
    terminal,
    warnings,
  };
}
