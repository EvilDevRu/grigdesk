import { selectedDeepSeekBinary } from './deepseek/distribution.ts';
import type { FactoryEngineProtocol } from './factoryRuntime.ts';
// Вызовы route-движка из GrigDesk: аргументы, запуск в отвязанном юните и разбор отказов.
//
// ТРИ ВЕЩИ, КОТОРЫЕ ЗДЕСЬ НЕЛЬЗЯ ДЕЛАТЬ ИНАЧЕ.
//
// 1. Каталоги — только явными аргументами. GrigDesk и движок используют один каталог
//    runtime-состояния и один опубликованный каталог маршрутов; скрытых legacy roots нет.
//
// 2. Окружение transient-**сервиса** не наследуется вовсе (в отличие от `--scope`).
//    Всё нужное перечисляется `--setenv` поимённо. Забыть здесь `FACTORY_SB_K` —
//    значит вернуть гонку слотов: подъём выберет индекс сам, и два прогона возьмут один.
//
// 3. `systemd-run` без `--scope` возвращает 0 сразу после регистрации юнита, поэтому
//    код возврата движка до GrigDesk НЕ доходит. Исход читаем из состояния: жив ли юнит
//    и появился ли ORCH_PID; текст отказа — из журнала запуска.
import { randomUUID } from 'node:crypto';
import { declaredCredentials } from './executorCredentials.ts';
import { preparePipelineAccess, routeProviders } from './accessProfiles/pipeline.ts';
import { runnerPreflightDetail } from './factoryRunnerHandoff.ts';
import { execFile, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { errorMessage } from '../../../shared/lib/errors.ts';
import { runDarwinBuildProcess } from '../../../cli/darwinBuildProcesses.ts';
import { config as runtimeConfig } from '../config.ts';

import { factoryUnitArgs, prepareFactoryRouteLaunch } from './factoryLaunch.ts';
import { spawnDarwinRouteProcess } from './factoryDarwinLaunch.ts';
import { macEngineDependency, type MacEngineTool } from './factoryDarwinRuntime.ts';
import { verifyDarwinOwnershipRoots } from './factoryDarwinOwnershipRoots.ts';
import type { FactoryRuntimeSelection } from './factoryRuntimePins.ts';
import { grigDeskCliPath } from './cliPath.ts';
import { getProviderAdapters } from './executors/index.ts';
import { parseGlmAccessMode } from './glm/contract.ts';
import { GLM_ROUTE_KEY_ENV, GLM_SEARCH_KEY_ENV } from './glm/env.ts';
import {
  buildFactoryExternalCliDescriptor, factoryExternalCliDescriptorPath,
} from './providerInstall/factoryExternalCli.ts';
import { nodeExecutable, runtimeKind } from './runtimePaths.ts';
import { accessService, type AccessProfileService } from './accessProfiles/service.ts';
import { ALIBABA_QUOTA_TOKEN, QWENCLOUD_QUOTA_TOKEN } from './qwen/services.ts';

/**
 * На длинной попытке goto записал решение, но прежних 30 секунд не хватило на выход.
 * Lifecycle-журнал растёт с кругами; 180 секунд дают запас до серверного предела запроса.
 */
export const ROUTE_DECISION_TIMEOUT_MS = 180_000;

// Модельные ключи, которые этапы получают от сервера: только файлом EnvironmentFile 0600
// и в detached-ветке — окружением процесса, никогда аргументом systemd-run. Ключ Coding
// Plan передаётся с 29.10.2026 (решение владельца): этап GLM допущен и в подписке.
const ROUTE_SECRET_NAMES = ['DEEPSEEK_API_KEY', 'ZAI_API_KEY', 'ZAI_CODING_API_KEY'] as const;

const CLI_PREPARATION_REASONS: Record<string, string> = {
  cli_missing: 'выбранная копия не найдена',
  cli_broken: 'выбранная копия повреждена или не исполняется',
};

// Служебный ключ маршрута GLM этапам не передаётся ни в одной ветке: wrapper этапа
// выводит его сам из ключа активного режима (buildGlmChildEnv), этапу нужен только исходный.
const ROUTE_WITHHELD_NAMES = [GLM_ROUTE_KEY_ENV, GLM_SEARCH_KEY_ENV, QWENCLOUD_QUOTA_TOKEN, ALIBABA_QUOTA_TOKEN];

// Необъявленное имя доступа тоже не становится публичным параметром маршрута.
// Разрешённые ключи возвращаются отдельно из проверенного источника секретов.
const ROUTE_PRIVATE_ENV_NAME = /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD)(?:_|$)/u;

// Имена, которыми владеет хост. Значение из extraEnv их не подменяет, даже если сам
// хост переменную не задал (необязательные пути не открываются вызывающему).
const ROUTE_HOST_NAMES = [
  'GRIGDESK_BROWSER_NODE',
  'GRIGDESK_BROWSER_HELPER',
  'GRIGDESK_BROWSER_RELAY_SOCKET',
  'GRIGDESK_BROWSER_MODES',
  'PATH',
  'HOME',
  'SHELL',
  'GRIGDESK_HOME',
  'GRIGDESK_FACTORY_AGENT_TIMEOUTS',
  'GRIGDESK_QWEN_HOME',
  'GRIGDESK_MINIMAX_HOME',
  'GRIGDESK_MINIMAX_BIN',
  'GRIGDESK_MINIMAX_NODE_BIN',
  'GRIGDESK_MINIMAX_CLI_NODE',
  'GRIGDESK_MINIMAX_WORKTREE',
  'GRIGDESK_MINIMAX_SANDBOX',
  'MINIMAX_DATA_DIR',
  'GRIGDESK_QWEN_CONFIG_ROOT',
  'QWEN_CODE_SYSTEM_SETTINGS_PATH',
  'QWEN_CODE_SYSTEM_DEFAULTS_PATH',
  'GRIGDESK_PROVIDER_PREFS_PATH',
  'GRIGDESK_GLM_API_MODE',
  'GRIGDESK_GLM_FACTORY_NATIVE_TOOLS',
  'GRIGDESK_GLM_FACTORY_INTERACTION',
  'GRIGDESK_GLM_FACTORY_PLAN_STAGE',
  'GRIGDESK_GLM_FACTORY_SCHEDULE_STAGE',
  'GRIGDESK_GLM_FACTORY_DIRECT_SSH',
  'GRIGDESK_GLM_FACTORY_DIRECT_DB',
  'GRIGDESK_GLM_FACTORY_WRITE_DIRS',
  'GRIGDESK_GLM_FACTORY_PROJECT_MCP',
  'GRIGDESK_DEEPSEEK_NODE_BIN',
  'GRIGDESK_DEEPSEEK_RUNTIME_MODE',
  'GRIGDESK_DEEPSEEK_GENERATION_ROOT',
  'GRIGDESK_DEEPSEEK_ARTIFACT_DIR',
  'GRIGDESK_DEEPSEEK_CACHE_DIR',
  'GRIGDESK_DEEPSEEK_BIN',
  'GRIGDESK_DEEPSEEK_RUNTIME_HOME',
  'FACTORY_HOME',
  'FACTORY_EXTERNAL_CLI_DESCRIPTOR',
  'FACTORY_RUNNER_ACCESS_SCOPE',
  'FACTORY_RUNNER_HANDOFF_HEAD',
  'FACTORY_QWEN_CREDENTIAL_NAMES',
  'FACTORY_PROFILES_DIR',
  'FACTORY_CONFIG_ROOT',
  'FACTORY_CONTROL_ROOT',
  'FACTORY_DARWIN_PROCESS_HELPER',
  'FACTORY_DARWIN_PROCESS_HELPER_SHA256',
  'FACTORY_DARWIN_SETSID',
  'FACTORY_DARWIN_BASH',
  'FACTORY_DARWIN_TIMEOUT',
  'FACTORY_DARWIN_LAUNCH_ID',
  'FACTORY_DARWIN_LAUNCH_BOOT_ID',
  'FACTORY_WINDOWS_BASH',
  'PYTHONDONTWRITEBYTECODE',
  'NODE_BIN',
  'GRIGDESK_SERVER_RUNTIME_RESERVATION',
  'GRIGDESK_SERVER_RUNTIME_NODE',
  'GRIGDESK_SERVER_RUNTIME_PIN_HELPER',
];

// Пути и бинари, без которых команду движку не собрать.
export interface RouteConfig {
  accessProfiles?: AccessProfileService;
  dataHome?: string;
  routesDir: string;
  stateDir: string;
  factoryControlDir: string;
  factoryBin: string;
  factoryEngineProtocol?: FactoryEngineProtocol;
  rootDir: string;
  installationBin?: string;
  factoryHome: string;
  profilesDir: string;
  factoryConfigRoot: string;
  qwenHome?: string;
  minimaxHome?: string;
  minimaxBin?: string;
  deepseekBin?: string;
  deepseekBinOverride?: string;
  deepseekNpmBinding?: import('./deepseek/distribution.ts').DeepSeekNpmBinding | null;
  deepseekRuntimeMode?: 'binary';
  deepseekCacheDir?: string;
  deepseekArtifactDir?: string;
  deepseekGenerationRoot?: string;
  deepseekRuntimeHome?: string;
  prefsPath?: string;
  decisionTimeoutMs?: number;
  externalCliDescriptor?: string;
  runtime?: FactoryRuntimeSelection & { cacheDir: string };
  runtimeNode?: string;
  runtimeHostEnv?: Record<string, string>;
}

// Кого именно продолжаем: задача, профиль и закреплённая попытка.
export interface RouteIdentityArgs {
  task: string | number;
  profile: string;
  attempt: string;
}

// Итог синхронного вызова движка: код, потоки и разобранная причина отказа.
export interface RouteEngineResult {
  code: number;
  ok: boolean;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  message: string;
  failure: RouteFailure | null;
}

// Typed-отказ движка по стабильному маркеру FACTORY_ERROR.
export interface RouteFailure {
  error: string;
  message: string;
  runners?: string[];
  expectedCatalogHash?: string;
  actualCatalogHash?: string | null;
  tool?: MacEngineTool;
}

// Сводка чистого времени попытки из проверенного журнала.
export interface RouteWorkTime {
  workSec: number;
  gateWaitSec: number;
  lastEventSec: number;
}

// Служебная причина возврата без указания согласована с EmptyHumanRewindReason движка.
export const EMPTY_HUMAN_REWIND_REASON = 'возврат из GrigDesk';

/** Коды выхода route-движка человеческим текстом. */
export const ROUTE_EXIT_HINTS: Record<string, string | undefined> = {
  73: 'занято: идёт другой прогон этой задачи, попытка ещё активна или стенд не отвечает',
  75: 'песочница создана частично — автоудаление запрещено, нужен человек (снеси стенд и запусти заново)',
  78: 'контракт не выполнен: аргументы, профиль, маршрут или занятый лок оркестратора',
};

/** Имя юнита прогона: фиксированное — два оркестратора одной задачи параллельно не поднимутся. */
export const routeUnitName = (task: string | number) => `factory-t${task}`;

/** Общие пути для любой команды. Порядок аргументов стабилен — на него смотрят тесты. */
export function routePathArgs(config: RouteConfig): string[] {
  return [
    '--routes-dir', config.routesDir,
    '--state-dir', config.stateDir,
    '--control-dir', config.factoryControlDir,
  ];
}

/** `check` — единственная команда без побочных эффектов: профиль, capability, маршрут в каталоге. */
const CATALOG_HASH_RE = /^[a-f0-9]{64}$/;
const DISPATCH_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function routeCheckArgs(config: RouteConfig, { profile, route, expectedCatalogHash = '' }: {
  profile: string;
  route?: string;
  expectedCatalogHash?: string;
}): string[] {
  const args = ['check', '--profile', profile];
  if (route) args.push('--route', route);
  if (expectedCatalogHash) {
    if (!CATALOG_HASH_RE.test(expectedCatalogHash)) {
      throw new TypeError('expectedCatalogHash должен быть sha256 в нижнем регистре');
    }
    args.push('--expected-catalog-hash', expectedCatalogHash);
  }
  return [...args, '--routes-dir', config.routesDir];
}

/**
 * Проверяет объявления ABI закреплённого профиля до восстановления среды.
 * Task и attempt заставляют выбрать тот же runtime, что у последующего resume.
 */
export function routeAttemptPlatformCheckArgs(
  config: RouteConfig, { task, profile, attempt }: RouteIdentityArgs,
): string[] {
  return [String(task), 'check', '--profile', profile, '--attempt', attempt, ...routePathArgs(config)];
}

export function routeStartArgs(config: RouteConfig, {
  task, profile, route, ticketFile,
  runnerPrimary = '',
  expectedCatalogHash = '', queueDispatchId = '',
  instrumentationFiles = [], diagnosisKind = '', diagnosisSignal = '',
  deliveryTargets = [], taskComment = false, holdStart = false,
}: {
  task: string | number;
  profile: string;
  route: string;
  ticketFile: string;
  runnerPrimary?: string;
  expectedCatalogHash?: string;
  queueDispatchId?: string;
  instrumentationFiles?: readonly string[];
  diagnosisKind?: string;
  diagnosisSignal?: string;
  deliveryTargets?: readonly string[];
  taskComment?: boolean;
  holdStart?: boolean;
}): string[] {
  const args = [String(task), 'start', '--profile', profile, '--route', route,
    '--ticket-json', ticketFile];
  // Выбор исполнителя — сразу за постановкой: порядок аргументов стабилен,
  // на него смотрят тесты.
  if (runnerPrimary) args.push('--runner-primary', runnerPrimary);
  if (expectedCatalogHash) {
    if (!CATALOG_HASH_RE.test(expectedCatalogHash)) {
      throw new TypeError('expectedCatalogHash должен быть sha256 в нижнем регистре');
    }
    args.push('--expected-catalog-hash', expectedCatalogHash);
  }
  if (queueDispatchId) {
    if (!expectedCatalogHash) {
      throw new TypeError('queueDispatchId требует expectedCatalogHash');
    }
    if (!DISPATCH_ID_RE.test(queueDispatchId)) {
      throw new TypeError('queueDispatchId должен быть UUID');
    }
    args.push('--queue-dispatch-id', queueDispatchId);
  }
  args.push(...routePathArgs(config));
  for (const file of instrumentationFiles) args.push('--instrumentation-file', file);
  if (diagnosisKind) args.push('--diagnosis-kind', diagnosisKind);
  if (diagnosisSignal) args.push('--diagnosis-signal', diagnosisSignal);
  for (const target of deliveryTargets) args.push('--delivery-target', target);
  // Комментарий со ссылками на PR во внешней задаче — отдельное immutable-действие
  // `task-comment` в delivery contract попытки; без флага движок его не выдаёт.
  if (taskComment) args.push('--task-comment');
  // Создание без старта добавляется последним: порядок прежних аргументов стабилен,
  // на него смотрят контрактные тесты запуска.
  if (holdStart) args.push('--hold-start');
  return args;
}

export function routeResumeArgs(
  config: RouteConfig,
  { task, profile, attempt }: RouteIdentityArgs,
): string[] {
  return [String(task), 'resume', '--profile', profile, '--attempt', attempt, ...routePathArgs(config)];
}

/**
 * Полная проекция находок читается движком под task lock, включая sealed attempt.
 * Операция не запускает модель и не зависит от общего task-level Markdown-файла.
 */
export function routeFindingsArgs(config: RouteConfig, {
  task, profile, attempt,
}: RouteIdentityArgs): string[] {
  return [String(task), 'findings-export', '--profile', profile, '--attempt', attempt,
    '--format', 'json', ...routePathArgs(config)];
}

/**
 * Ответ адресует immutable stop отдельного bootstrap, а текст передаётся файлом.
 * Команда завершается после CAS и не смешивается с отдельным resume.
 */
export function routeBootstrapAnswerArgs(config: RouteConfig, {
  task, profile, attempt, visitId, stopHash, answerFile,
}: RouteIdentityArgs & {
  visitId: string;
  stopHash: string;
  answerFile: string;
}): string[] {
  if (!/^b_[a-f0-9]{32}$/.test(visitId) || !CATALOG_HASH_RE.test(stopHash)) {
    throw new TypeError('ответ требует exact bootstrap visit и stop hash');
  }

  return [String(task), 'bootstrap-answer', '--profile', profile, '--attempt', attempt,
    '--node', 'scout', '--visit', visitId, '--stop-hash', stopHash, '--answer-file', answerFile,
    ...routePathArgs(config)];
}

/**
 * `gate` — фиксация решения человека или арбитра. `--commit-only` обязателен: без него gate сам
 * ведёт маршрут дальше и держит команду столько, сколько работает следующий узел,
 * а вызывающий по HTTP упирается в свой таймаут. Продолжение — отдельным resume.
 */
export function routeGateArgs(config: RouteConfig, {
  task, profile, attempt, node, decision, comment, expectedStage, actor,
}: RouteIdentityArgs & {
  node: string;
  decision: string;
  comment?: string;
  actor?: 'grigdesk-arbiter';
  expectedStage?: { sequence: number; headEventHash: string };
}): string[] {
  const args = [String(task), 'gate', '--profile', profile, '--attempt', attempt,
    '--node', node, '--decision', decision, '--commit-only'];

  if (comment) {
    args.push('--comment', comment);
  }
  if (actor) {
    args.push('--actor', actor);
  }
  if (expectedStage) {
    args.push('--expected-stage', `${expectedStage.sequence}:${expectedStage.headEventHash}`);
  }
  return [...args, ...routePathArgs(config)];
}

/**
 * Строит доверенный возврат человека с полным текстом указания и exact identity попытки.
 * Новый диалог передаёт expectedStage для CAS; прежние входы сохраняют свой контракт.
 */
export function routeGotoArgs(config: RouteConfig, {
  task, profile, attempt, node, reason, actor = '', expectedStage,
}: RouteIdentityArgs & {
  node: string;
  reason: string;
  actor?: string;
  expectedStage?: { sequence: number; headEventHash: string };
}): string[] {
  const args = [String(task), 'goto', '--profile', profile, '--attempt', attempt,
    '--node', node, '--reason', reason];
  // Кто решил. Умолчание — человек, и тогда флага нет вовсе: событие журнала остаётся
  // прежним байт в байт. Машинное решение обязано называть себя, иначе журнал попытки
  // утверждает, что курсор вернул человек.
  if (actor) args.push('--actor', actor);
  if (expectedStage) {
    args.push('--expected-stage', `${expectedStage.sequence}:${expectedStage.headEventHash}`);
  }
  return [...args, ...routePathArgs(config)];
}

export function routeAbandonArgs(
  config: RouteConfig,
  { task, profile, attempt, reason }: RouteIdentityArgs & { reason: string },
): string[] {
  return [String(task), 'abandon', '--profile', profile, '--attempt', attempt,
    '--reason', reason, ...routePathArgs(config)];
}

/**
 * Адресует проверенную попытку для завершения её очистки после выхода процессов.
 * Использует те же каталоги и закреплённый runtime, что и обычное продолжение.
 */
export function routeStopCleanupArgs(
  config: RouteConfig, { task, profile, attempt }: RouteIdentityArgs, explicit = false, expected?: string,
): string[] {
  return [String(task), 'stop-cleanup', '--profile', profile, '--attempt', attempt,
    ...(explicit ? ['--confirm-manual-restore'] : []), ...(expected ? ['--expected-cleanup', expected] : []),
    ...routePathArgs(config)];
}

/** Read-only сводка чистого времени из проверенного журнала попытки. */
export function routeWorkTimeArgs(
  config: RouteConfig,
  { task, profile, attempt }: RouteIdentityArgs,
): string[] {
  return [String(task), 'work-time', '--profile', profile, '--attempt', attempt,
    ...routePathArgs(config)];
}

/**
 * Identity of a fully pinned fresh start as projected by the route engine.
 *
 * ORCH_PID appears in the registry before the attempt and route bundle are pinned.
 * Treating that short-lived bootstrap projection as a successful launch lets a
 * fast rc=75/78 look green in the UI. Only the complete, non-stalled identity is
 * eligible for launch confirmation.
 */
export function startRegistryIdentity(registry: Record<string, string | undefined> | null, {
  profile,
  route,
  expectedCatalogHash = '',
  queueDispatchId = '',
  runnerPrimaryOverride = '',
}: {
  profile: string;
  route: string;
  expectedCatalogHash?: string;
  queueDispatchId?: string;
  runnerPrimaryOverride?: string;
}): string | null {
  if (!registry || typeof registry !== 'object') return null;
  const attempt = String(registry.ATTEMPT_ID || '');
  const routeHash = String(registry.ROUTE_HASH || '');
  const pid = String(registry.ORCH_PID || '');
  if (!/^a_[a-f0-9]{32}$/.test(attempt)
    || !/^[a-f0-9]{64}$/.test(routeHash)
    || !/^[1-9][0-9]*$/.test(pid)
    || registry.PROFILE !== profile
    || registry.ROUTE !== route
    || (expectedCatalogHash && registry.CATALOG_HASH !== expectedCatalogHash)
    || (registry.QUEUE_DISPATCH_ID || '') !== queueDispatchId
    || (registry.RUNNER_OVERRIDE_PRIMARY || '') !== runnerPrimaryOverride
    || registry.RUN_PROTOCOL !== '2'
    || registry.CATALOG_PROTOCOL !== 'route-v2'
    || !['publish', 'disabled'].includes(String(registry.DELIVERY_MODE))
    || registry.STALLED_HUMAN === '1') return null;
  const base = `${attempt}:${pid}:${routeHash}`;
  // Старые callers использовали эту строку только как стабильный bootstrap token.
  // Новая launch identity добавляется, когда caller действительно её pin-ит.
  return expectedCatalogHash || queueDispatchId || runnerPrimaryOverride
    ? `${base}:${registry.CATALOG_HASH || ''}:${registry.QUEUE_DISPATCH_ID || ''}:${registry.RUNNER_OVERRIDE_PRIMARY || ''}`
    : base;
}

/**
 * Identity создания без старта: движок пишет полную проекцию попытки и штатно
 * завершается, поэтому живого ORCH_PID здесь нет и быть не должно. Маркер
 * HELD_START доказывает, что заход был именно созданием без старта: pending —
 * стенд ещё поднимается, 1 — конвейер готов к ручному запуску. Остальные ключи
 * сверяются так же строго, как у обычного запуска.
 */
export function heldRegistryIdentity(registry: Record<string, string | undefined> | null, {
  profile,
  route,
  expectedCatalogHash = '',
  queueDispatchId = '',
  runnerPrimaryOverride = '',
}: {
  profile: string;
  route: string;
  expectedCatalogHash?: string;
  queueDispatchId?: string;
  runnerPrimaryOverride?: string;
}): string | null {
  if (!registry || typeof registry !== 'object') return null;
  const attempt = String(registry.ATTEMPT_ID || '');
  const routeHash = String(registry.ROUTE_HASH || '');
  const held = String(registry.HELD_START || '');
  if (!/^a_[a-f0-9]{32}$/.test(attempt)
    || !/^[a-f0-9]{64}$/.test(routeHash)
    || !['pending', '1'].includes(held)
    || registry.PROFILE !== profile
    || registry.ROUTE !== route
    || (expectedCatalogHash && registry.CATALOG_HASH !== expectedCatalogHash)
    || (registry.QUEUE_DISPATCH_ID || '') !== queueDispatchId
    || (registry.RUNNER_OVERRIDE_PRIMARY || '') !== runnerPrimaryOverride
    || registry.RUN_PROTOCOL !== '2'
    || registry.CATALOG_PROTOCOL !== 'route-v2'
    || !['publish', 'disabled'].includes(String(registry.DELIVERY_MODE))
    || registry.STALLED_HUMAN === '1') return null;
  // Значение маркера в строку не входит: переход pending→1 при готовности стенда
  // не должен сбрасывать счётчик последовательных подтверждений.
  return `${attempt}:${routeHash}:${registry.CATALOG_HASH || ''}`
    + `:${registry.QUEUE_DISPATCH_ID || ''}:${registry.RUNNER_OVERRIDE_PRIMARY || ''}`;
}

/**
 * Окружение прогона. Runtime roots передаются аргументами, здесь остаются только
 * process-level настройки профилей и runner control. Пути от корня GrigDesk выводятся,
 * только если корень известен и абсолютен — как и для PATH; иначе wrapper берёт свои.
 * Host-owned имена и модельные ключи из extraEnv отбрасываются: ключи едут отдельно.
 */
export function routeLaunchEnv(
  config: RouteConfig,
  extra: Record<string, string> = {},
): Record<string, string> {
  const root = config.rootDir && path.isAbsolute(config.rootDir) ? config.rootDir : '';
  const prefsPath = config.prefsPath;
  const minimaxBin = config.minimaxBin ?? runtimeConfig.minimaxBin;
  const blocked = new Set<string>([...ROUTE_HOST_NAMES, ...ROUTE_SECRET_NAMES, ...ROUTE_WITHHELD_NAMES]);
  const windows = process.platform === 'win32';
  const safeExtra = Object.fromEntries(Object.entries(extra)
    .filter(([name]) => {
      const hostName = windows ? name.toUpperCase() : name;

      return !blocked.has(hostName) && !ROUTE_PRIVATE_ENV_NAME.test(hostName);
    }));

  return {
    ...safeExtra,
    PATH: grigDeskCliPath(config.rootDir, process.env.PATH, config.installationBin),
    GRIGDESK_HOME: config.dataHome ?? runtimeConfig.dataHome,
    GRIGDESK_FACTORY_AGENT_TIMEOUTS: process.env.GRIGDESK_FACTORY_AGENT_TIMEOUTS ?? '',
    ...(prefsPath ? { GRIGDESK_PROVIDER_PREFS_PATH: path.resolve(prefsPath) } : {}),
    // Режим доступа GLM — явный выбор человека; неизвестное значение этапу не передаётся.
    GRIGDESK_GLM_API_MODE: parseGlmAccessMode(process.env.GRIGDESK_GLM_API_MODE) ?? '',
    GRIGDESK_GLM_FACTORY_NATIVE_TOOLS: process.env.GRIGDESK_GLM_FACTORY_NATIVE_TOOLS === '1' ? '1' : '',
    GRIGDESK_GLM_FACTORY_INTERACTION: process.env.GRIGDESK_GLM_FACTORY_INTERACTION === '1' ? '1' : '',
    GRIGDESK_GLM_FACTORY_SCHEDULE_STAGE: process.env.GRIGDESK_GLM_FACTORY_SCHEDULE_STAGE ?? '',
    GRIGDESK_GLM_FACTORY_PLAN_STAGE: process.env.GRIGDESK_GLM_FACTORY_PLAN_STAGE ?? '',
    GRIGDESK_GLM_FACTORY_DIRECT_SSH: process.env.GRIGDESK_GLM_FACTORY_DIRECT_SSH === '1' ? '1' : '',
    GRIGDESK_GLM_FACTORY_DIRECT_DB: process.env.GRIGDESK_GLM_FACTORY_DIRECT_DB === '1' ? '1' : '',
    GRIGDESK_GLM_FACTORY_WRITE_DIRS: process.env.GRIGDESK_GLM_FACTORY_WRITE_DIRS ?? '',
    GRIGDESK_GLM_FACTORY_PROJECT_MCP: process.env.GRIGDESK_GLM_FACTORY_PROJECT_MCP ?? '',
    GRIGDESK_DEEPSEEK_NODE_BIN: config.runtimeNode ?? nodeExecutable(),
    GRIGDESK_DEEPSEEK_RUNTIME_MODE: 'binary',
    GRIGDESK_DEEPSEEK_GENERATION_ROOT: config.deepseekGenerationRoot || '',
    GRIGDESK_DEEPSEEK_ARTIFACT_DIR: config.deepseekArtifactDir || '',
    GRIGDESK_DEEPSEEK_CACHE_DIR: config.deepseekCacheDir || '',
    GRIGDESK_DEEPSEEK_BIN: selectedDeepSeekBinary(config),
    ...(config.deepseekRuntimeHome
      ? { GRIGDESK_DEEPSEEK_RUNTIME_HOME: config.deepseekRuntimeHome }
      : {}),
    GRIGDESK_MINIMAX_HOME: config.minimaxHome ?? runtimeConfig.minimaxHome,
    GRIGDESK_MINIMAX_BIN: path.isAbsolute(minimaxBin) ? minimaxBin : '',
    GRIGDESK_MINIMAX_NODE_BIN: config.runtimeNode ?? nodeExecutable(),
    GRIGDESK_MINIMAX_SANDBOX: process.env.GRIGDESK_MINIMAX_SANDBOX ?? '',
    GRIGDESK_QWEN_HOME: config.qwenHome || process.env.GRIGDESK_QWEN_HOME || process.env.QWEN_HOME || '',
    GRIGDESK_QWEN_CONFIG_ROOT: root,
    GRIGDESK_QWEN_SERVICE: process.env.GRIGDESK_QWEN_SERVICE || '',
    QWEN_CODE_SYSTEM_SETTINGS_PATH: process.env.QWEN_CODE_SYSTEM_SETTINGS_PATH || '',
    QWEN_CODE_SYSTEM_DEFAULTS_PATH: process.env.QWEN_CODE_SYSTEM_DEFAULTS_PATH || '',
    HOME: process.env.HOME || (windows ? os.homedir() : ''),
    SHELL: config.runtimeHostEnv?.FACTORY_DARWIN_BASH || process.env.SHELL || '/bin/bash',
    ...(windows && process.env.FACTORY_WINDOWS_BASH
      ? { FACTORY_WINDOWS_BASH: process.env.FACTORY_WINDOWS_BASH } : {}),
    FACTORY_HOME: config.factoryHome,
    FACTORY_PROFILES_DIR: config.profilesDir,
    FACTORY_CONFIG_ROOT: config.factoryConfigRoot,
    ...(config.externalCliDescriptor
      ? { FACTORY_EXTERNAL_CLI_DESCRIPTOR: config.externalCliDescriptor } : {}),
    // Transient-юнит env сервера не наследует, а движок закреплённого поколения лежит в R:
    // без явного запрета первый импорт Python пишет туда __pycache__ и ломает prepare.
    PYTHONDONTWRITEBYTECODE: '1',
    ...(config.runtimeNode ? { NODE_BIN: config.runtimeNode } : {}),
    ...config.runtimeHostEnv,
  };
}

/**
 * Разрешённые модельные ключи сервера для этапов. Перевод строки, CR и NUL отвергаются
 * до любой записи: иначе значение стало бы новой переменной EnvironmentFile.
 */
export function routeSecrets(
  source: Record<string, string | undefined> = process.env,
  names: readonly string[] = ROUTE_SECRET_NAMES,
): Record<string, string> {
  const secrets: Record<string, string> = {};

  for (const name of names) {
    const value = source[name];

    if (!value) {
      continue;
    }

    if (/[\r\n\0]/u.test(value)) {
      throw Object.assign(new Error(`Ключ ${name} содержит перевод строки или NUL — маршрут не запущен`), {
        code: 'route_secret_invalid',
      });
    }

    secrets[name] = value;
  }

  return secrets;
}

/**
 * Порог автосжатия контекста ЭТАПА для движка (prefs `stageAutoCompactWindow`).
 *
 * Передаётся ЯВНО и всегда, включая `0`: пустое значение движок читает как «спроси
 * профиль» (`AUTO_COMPACT_WINDOW` в его `runners.env`), и осознанный ноль человека молча
 * проигрывал бы настройке проекта. Дальше движок отдаёт разрешённое значение раннеру
 * своим `RUNNER_AUTO_COMPACT_WINDOW` — диалект CLI знает уже раннер, не GrigDesk.
 */
export function stageAutoCompactEnv(
  prefsData: { stageAutoCompactWindow?: unknown } | null | undefined,
): Record<string, string> {
  const n = Math.max(0, Math.round(Number(prefsData?.stageAutoCompactWindow) || 0));
  return { FACTORY_STAGE_AUTO_COMPACT: String(n) };
}

/**
 * Ошибка выбора закреплённого runtime возвращается до любых engine mutations.
 * Код и человеческая причина одинаковы у синхронной и transient веток запуска.
 */
export function runtimeLaunchFailure(error: unknown): RouteFailure {
  const tool = macEngineDependency(error);

  if (tool) {
    return {
      error: 'macos_engine_dependency_missing',
      tool,
      message: `Для конвейера macOS требуется «${tool}».`,
    };
  }

  const code = (error as { code?: unknown } | null)?.code;

  if (code === 'factory_runtime_pin_migration_pending') {
    return {
      error: code,
      message: 'Закрепление runtime не завершено. Повторите разрешённое решение по попытке.',
    };
  }

  if (code === 'factory_runtime_engine_retired') {
    return {
      error: code,
      message: 'Попытка закреплена за прежней фабрикой. Перепривяжите рантайм остановленной попытки.',
    };
  }

  return {
    error: typeof code === 'string' && code.startsWith('factory_runtime_') ? code : 'factory_runtime_pin_invalid',
    message: 'Закреплённый runtime попытки недоступен или несовместим',
  };
}

/**
 * Синхронный вызов движка сохраняет код выхода и отдельно отмечает убийство по сроку.
 * При таймауте stderr не объясняет отказ: решение могло уже попасть в журнал.
 */
export async function runRouteEngine(
  config: RouteConfig,
  args: string[],
  { timeout = 30000 } = {},
): Promise<RouteEngineResult> {
  let prepared;

  try {
    prepared = await prepareFactoryRouteLaunch(config, args);
  } catch (error) {
    const failure = runtimeLaunchFailure(error);

    return {
      code: 78,
      ok: false,
      timedOut: false,
      stdout: '',
      stderr: `FACTORY_ERROR=${failure.error}${failure.tool ? ` TOOL=${failure.tool}` : ''}`,
      message: failure.message,
      failure,
    };
  }

  config = prepared.config;

  const env = { ...process.env, ...routeLaunchEnv(config) };

  if (process.platform === 'darwin' && (prepared.runtimeContext !== undefined || args[1] === 'abandon')) {
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const result = await runDarwinBuildProcess({
      file: prepared.command,
      args: prepared.args,
      cwd: config.rootDir,
      env,
      setsid: config.runtimeHostEnv!.FACTORY_DARWIN_SETSID!,
      output: 'pipe',
      timeoutMs: timeout,
      contextFd3: prepared.runtimeContext,
      capture: async (child, signal) => {
        await Promise.all([
          readDecisionOutput(child.stdout!, stdout, signal),
          readDecisionOutput(child.stderr!, stderr, signal),
        ]);
      },
    });
    const text = Buffer.concat(stdout).toString('utf8');
    const errors = Buffer.concat(stderr).toString('utf8');
    const code = result.reason ?? result.code ?? 1;
    const reported = routeFailure(errors || text);
    const cleanupConfirmed = result.cleanupConfirmed && reported?.error !== 'release_activity_unknown';
    const timedOut = cleanupConfirmed && (result.reason === 124 || result.code === 124);

    return {
      code: cleanupConfirmed ? code : 78,
      ok: code === 0 && cleanupConfirmed,
      timedOut,
      stdout: text,
      stderr: errors,
      message: timedOut ? `движок не уложился за ${timeout / 1000} с`
        : !cleanupConfirmed ? 'Не подтверждено завершение процесса решения'
        : routeMessage(code, errors || text),
      failure: !cleanupConfirmed ? {
        error: 'release_activity_unknown',
        message: 'Не подтверждено завершение процесса решения',
      } : timedOut ? null : reported,
    };
  }

  return new Promise<RouteEngineResult>((resolve) => {
    execFile(prepared.command, prepared.args, {
      timeout,
      env,
      maxBuffer: 1024 * 1024,
    }, (err, stdout, stderr) => {
      const rawCode = (err as { code?: unknown } | null)?.code;
      const code = err ? (typeof rawCode === 'number' ? rawCode : 1) : 0;
      const timedOut = err?.killed === true;
      const output = stderr || stdout || err?.message || '';

      resolve({
        code,
        ok: !timedOut && code === 0,
        timedOut,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        message: timedOut ? `движок не уложился за ${timeout / 1000} с` : routeMessage(code, output),
        failure: timedOut ? null : routeFailure(output),
      });
    });
  });
}

/**
 * Preserves complete stdout or stderr only below the same limit as execFile.
 * An overflow stops the native scope before the caller sees a decision result.
 */
async function readDecisionOutput(stream: AsyncIterable<Buffer>, output: Buffer[],
  signal: AbortSignal): Promise<void> {
  let bytes = 0;

  for await (const chunk of stream) {
    signal.throwIfAborted();
    bytes += chunk.length;

    if (bytes > 1024 * 1024) {
      throw new Error('factory_decision_output_limit');
    }

    output.push(chunk);
  }
}

/**
 * Решения получают отдельный срок: их запись и закрытие lifecycle-сессии растут с журналом.
 * Настройка срока позволяет офлайн-тестам проверить таймаут без трёхминутного ожидания.
 */
export function runRouteDecision(config: RouteConfig, args: string[]): Promise<RouteEngineResult> {
  return runRouteEngine(config, args, {
    timeout: config.decisionTimeoutMs ?? ROUTE_DECISION_TIMEOUT_MS,
  });
}

export function parseRouteWorkTime(output: string | null | undefined): RouteWorkTime | null {
  const fields: Record<string, number | undefined> = {};
  for (const line of String(output || '').trim().split('\n')) {
    const match = /^(work_time_s|gate_wait_s|last_event_at)=([0-9]+)$/.exec(line.trim());
    if (match) fields[String(match[1])] = Number(match[2]);
  }
  if (!Number.isSafeInteger(fields.work_time_s)) return null;
  if (!Number.isSafeInteger(fields.gate_wait_s)) fields.gate_wait_s = 0;
  if (!Number.isSafeInteger(fields.last_event_at)) fields.last_event_at = 0;
  return {
    workSec: fields.work_time_s ?? 0,
    gateWaitSec: fields.gate_wait_s ?? 0,
    lastEventSec: fields.last_event_at ?? 0,
  };
}

/**
 * Старые активные попытки могли появиться до реестровой проекции WORK_TIME_S.
 * Движок проверяет их hash-chain и возвращает ту же сводку без изменения попытки.
 */
export async function readRouteWorkTime(
  config: RouteConfig,
  identity: RouteIdentityArgs,
): Promise<RouteWorkTime | null> {
  const result = await runRouteEngine(config, routeWorkTimeArgs(config, identity), { timeout: 10000 });
  return result.ok ? parseRouteWorkTime(result.stdout) : null;
}

/**
 * Typed-отказ движка. Код 1 сам по себе ничего не доказывает: preflight
 * распознаётся только по стабильному FACTORY_ERROR-маркеру из engine.
 */
export function routeFailure(output: string | null | undefined): RouteFailure | null {
  const text = String(output || '');

  if (/^FACTORY_ERROR=release_activity_unknown\r?$/mu.test(text)) {
    return { error: 'release_activity_unknown', message: 'Не подтверждено завершение процесса решения' };
  }

  if (/^FACTORY_ERROR=unsupported_macos_profile HOOK=agent_control\r?$/mu.test(text)) {
    return {
      error: 'unsupported_macos_profile',
      message: 'Текущий движок не поддерживает канал управления этого профиля на macOS.',
    };
  }

  if (/^FACTORY_ERROR=macos_shared_restore_hook_required\r?$/mu.test(text)) {
    return {
      error: 'macos_shared_restore_hook_required',
      message: 'Общий профиль macOS должен объявить режим восстановления live-checkout или copy-snapshot.',
    };
  }

  if (/^FACTORY_ERROR=release_task_cleanup_required\r?$/mu.test(text)) {
    return {
      error: 'release_task_cleanup_required',
      message: 'Очистка остановки не подтверждена. Повтори «Стоп» для этой попытки.',
    };
  }

  if (/^FACTORY_ERROR=release_drain_busy\r?$/mu.test(text)) {
    return { error: 'release_drain_busy', message: 'Конвейер занят другой защищённой операцией.' };
  }

  if (/FACTORY_ERROR=stale_stage\b/u.test(text)) {
    return { error: 'stale_stage', message: 'Остановка уже изменилась; решение не применено.' };
  }

  const pinned = /FACTORY_ERROR=(factory_runtime_[a-z_]+)/u.exec(text);

  if (pinned) {
    return { error: pinned[1]!, message: 'Закреплённый runtime попытки недоступен или несовместим' };
  }

  const runtime = /FACTORY_ERROR=runtime_changed(?:\s+RUNNERS=([a-z][a-z0-9_,.-]*))?/.exec(text);

  if (runtime) {
    return {
      error: 'runtime_changed',
      runners: runtime[1]?.split(',') || [],
      message: 'сборка runtime изменилась после проверки; обнови каталог и повтори preflight',
    };
  }

  const catalog = /FACTORY_ERROR=catalog_changed\s+EXPECTED=([a-f0-9]{64})\s+ACTUAL=([a-f0-9]{64}|none)\b/.exec(text);
  if (catalog) {
    return {
      error: 'catalog_changed',
      expectedCatalogHash: catalog[1],
      actualCatalogHash: catalog[2] === 'none' ? null : catalog[2] ?? null,
      message: 'опубликованный каталог изменился после выбора маршрута; поставь задачу заново',
    };
  }

  const marker = new RegExp(
    'FACTORY_ERROR=(runner_preflight_unavailable|runner_preflight_failed|runner_preflight_incompatible)'
    + '(?:\\s+RUNNERS=([a-z][a-z0-9_-]*(?:,[a-z][a-z0-9_-]*)*))?',
    'u',
  ).exec(text);

  if (!marker) {
    return null;
  }

  const runners = marker[2] ? String(marker[2]).split(',') : [];
  const unavailable = marker[1] === 'runner_preflight_unavailable';
  const incompatible = marker[1] === 'runner_preflight_incompatible';

  if ((unavailable || incompatible) && runners.length === 0) {
    return null;
  }

  const message = incompatible
    ? `закреплённый рантайм попытки несовместим с поставкой исполнителей: ${runners.join(', ')}`
    : unavailable
      ? `недоступны исполнители профиля: ${runners.join(', ')}`
      : 'проверка исполнителей профиля не выполнена';
  const detail = runnerPreflightDetail(text);

  return {
    error: String(marker[1]),
    runners,
    message: detail ? `${message}. ${detail}` : message,
  };
}

/** Отказ движка — человеку: typed-причина либо его текст плюс расшифровка кода. */
export function routeMessage(code: number, output: string | null | undefined): string {
  const failure = routeFailure(output);
  const tail = String(output || '').trim().split('\n').filter(Boolean).slice(-3).join('; ').slice(-400);
  const hint = ROUTE_EXIT_HINTS[code];
  if (!code) return tail;
  if (failure) return `${failure.message} (код ${code})`;
  return [tail, hint ? `(код ${code}: ${hint})` : `(код ${code})`].filter(Boolean).join(' ');
}

// Итог вспомогательной команды: успех и обрезанный текст отказа.
export interface CmdResult {
  ok: boolean;
  message: string;
}

/** Вызов внешней команды без исключений — для остановки юнита. */
function runCmd(cmd: string, args: string[], { timeout = 70000 } = {}): Promise<CmdResult> {
  return new Promise<CmdResult>((resolve) => {
    execFile(cmd, args, { timeout }, (err, stdout, stderr) => {
      resolve({ ok: !err, message: String(stderr || err?.message || '').trim().slice(-400) });
    });
  });
}

/**
 * Остановить работающий оркестратор прогона по кнопке человека.
 *
 * Юнит собран под graceful-остановку (KillMode=mixed в factoryUnitArgs): TERM
 * приходит главному процессу, обработчик движка гасит активный runner и снимает
 * инструментацию. Без systemd — прямой TERM по pid из реестра; isAlive сверяет
 * cmdline, поэтому сигнал не уйдёт чужому процессу. Попытка остаётся открытой:
 * дальше работает обычный resume.
 */
export async function stopRouteOrchestrator({
  task, orchPid, isAlive, waitMs = 10000, stepMs = 300, exactPid = false,
  run = runCmd, kill = (pid: number) => process.kill(pid, 'SIGTERM'), onStopping,
}: {
  task: string | number;
  orchPid: string | number;
  isAlive: () => boolean;
  exactPid?: boolean;
  waitMs?: number;
  stepMs?: number;
  run?: (cmd: string, args: string[]) => Promise<CmdResult>;
  kill?: (pid: number) => void;
  onStopping?: () => void;
}): Promise<{ ok: boolean; outcome: 'not_running' | 'stopped' | 'stop_sent'; message?: string }> {
  if (!isAlive()) return { ok: true, outcome: 'not_running' };

  onStopping?.();

  const viaUnit = exactPid
    ? { ok: false, message: 'Остановка точного PID вместо меняющегося имени юнита.' }
    : await run('systemctl', ['--user', 'stop', routeUnitName(task)]);
  if (!viaUnit.ok && isAlive()) {
    // Нет systemd (или юнита): detached-запуск останавливается прямым сигналом.
    try { kill(Number(orchPid)); } catch { /* умер между проверками */ }
  }
  const deadline = Date.now() + waitMs;
  while (isAlive() && Date.now() < deadline) await sleep(stepMs);
  if (isAlive()) {
    if (!viaUnit.ok) return { ok: false, outcome: 'stop_sent', message: viaUnit.message || 'не удалось остановить прогон' };
    return { ok: true, outcome: 'stop_sent' };
  }
  return { ok: true, outcome: 'stopped' };
}

/**
 * Различает завершившийся юнит, переходные состояния и отказ опроса.
 * Исчезновение юнита после collect подтверждается статусом отсутствующего юнита.
 */
export function routeUnitState(task: string | number): Promise<'live' | 'exited' | 'unknown'> {
  return new Promise((resolve) => {
    const args = ['--user', 'is-active', routeUnitName(task)];

    execFile('systemctl', args, { timeout: 5000 }, (error, stdout) => {
      const state = stdout.trim();
      const rc = error?.code ?? 0;

      // После --collect разные версии systemctl отвечают inactive или unknown.
      // Один код 4 без состояния не подтверждает завершение процесса.
      if ((rc === 3 && (state === 'inactive' || state === 'failed'))
        || (rc === 4 && (state === 'unknown' || state === 'inactive'))) {
        resolve('exited');
      } else if ((rc === 0 && (state === 'active' || state === 'reloading'))
        || (rc === 3 && ['activating', 'deactivating', 'maintenance', 'refreshing'].includes(state))) {
        resolve('live');
      } else {
        resolve('unknown');
      }
    });
  });
}

/**
 * Код выхода юнита прогона — пока systemd не собрал его после завершения (`--collect`).
 * Собранный юнит читается как not-found: это честное «код неизвестен», а не ноль.
 * Без systemd (Windows, detached-запуск) ответ тот же — null; journal хранит код дальше.
 */
export function routeUnitExitCode(task: string | number): Promise<number | null> {
  return new Promise<number | null>((resolve) => {
    const args = ['--user', 'show', routeUnitName(task), '-p', 'LoadState', '-p', 'ExecMainStatus'];

    execFile('systemctl', args, { timeout: 5000 }, (err, stdout) => {
      if (err) {
        resolve(null);

        return;
      }

      const fields = Object.fromEntries(String(stdout || '').split('\n').filter(Boolean)
        .map((line) => line.split('=', 2) as [string, string]));
      const status = fields.ExecMainStatus ?? '';

      resolve(fields.LoadState === 'loaded' && /^\d+$/.test(status) ? Number(status) : null);
    });
  });
}

/** Хвост журнала запуска — единственное, что остаётся от умершего юнита. */
export async function readLaunchLog(file: string, bytes = 2000): Promise<string> {
  try {
    const text = await fs.readFile(file, 'utf8');
    return text.slice(-bytes).trim();
  } catch { return ''; }
}

/**
 * Длина журнала в СИМВОЛАХ на момент запуска — точка отсчёта для `readLogSince`.
 *
 * Не размер в байтах: журнал этапов пишется по-русски, и смешение единиц срезало бы
 * причину отказа посередине символа.
 */
export async function logLength(file: string): Promise<number> {
  try { return (await fs.readFile(file, 'utf8')).length; } catch { return 0; }
}

/** Что движок дописал в журнал ПОСЛЕ запуска: причина быстрого отказа без чужих строк. */
export async function readLogSince(
  file: string,
  offset: number,
  { lines = 3, limit = 400 } = {},
): Promise<string> {
  try {
    const text = await fs.readFile(file, 'utf8');
    return text.slice(offset).trim().split('\n').filter(Boolean).slice(-lines)
      .join('; ')
      .slice(-limit);
  } catch { return ''; }
}

/**
 * При раннем отказе health движок ещё не открыл журнал этапа.
 * Читаем только строку текущего запуска и не передаём клиенту вывод хука.
 */
export async function readStandCheckFailure(launch: {
  logFile: string;
  logOffset: number;
}): Promise<RouteFailure | null> {
  const last = await readLogSince(launch.logFile, launch.logOffset, {
    lines: 1,
    limit: 2000,
  });
  const match = /^factory: проверка стенда: .+ \(код ([1-9]\d{0,2})\)$/u.exec(last);

  if (!match) {
    return null;
  }

  if (last.startsWith('factory: проверка стенда: signal: ')) {
    return {
      error: 'resume_failed',
      message: 'Проверка стенда прервалась. Проверьте состояние задачи перед продолжением.',
    };
  }

  return {
    error: 'stand_unavailable',
    message: `Движок не прошёл проверку стенда (код ${match[1]}). Восстановите стенд и продолжите запуск.`,
  };
}

/**
 * Подтвердить, что resume действительно поднял оркестратор.
 *
 * `systemd-run` возвращает 0 сразу после регистрации юнита, поэтому мёртвый прогон
 * выглядел запущенным: юнит умирал через пару секунд на fail-closed преflight
 * (например, контракт профиля разошёлся с закреплённым — код 75), а GrigDesk отвечал
 * «продолжено». Человек жал кнопку снова и снова видел успех — так могли пройти
 * четыре попытки подряд.
 *
 * Один живой ORCH_PID ничего не доказывает: движок пишет его ДО проверки контракта,
 * поэтому «жив» держится ровно те две секунды, что и обречённый процесс. Ждём, пока
 * окно быстрых отказов пройдёт целиком, и только потом считаем прогон поднятым;
 * смерть юнита внутри окна — отказ с причиной из журнала этапов.
 *
 * Второе окно — на ЗАПИСЬ identity, и оно оплачено ложной тревогой. Раньше после
 * settle делался ОДИН снимок реестра: не успел движок дописать `ATTEMPT_ID`/`ORCH_PID`
 * за шесть секунд — и GrigDesk отвечал «оркестратор не подтвердил запуск», хотя прогон
 * поехал. Живой замер: возврат курсора записан в 10:55:14, узел зашёл в 10:55:33 —
 * девятнадцать секунд, из них львиная доля на preflight исполнителей. Человек при этом
 * видел плашку «Записано, но прогон не поехал» над идущим прогоном.
 *
 * До публикации identity движок несколько раз полностью проверяет lifecycle-журнал;
 * число чтений зависит от восстановления. Второе окно даёт на подъём 120 секунд после
 * шести секунд settle: около 126 секунд номинально. Это не общий timeout callbacks
 * identity/unitAlive/reason и не жёсткий предел времени HTTP-запроса.
 *
 * Ждём только НЕОПРЕДЕЛЁННОСТЬ (реестр не прочитан, попытка ещё не записана, демона
 * пока нет). ЧУЖАЯ непустая попытка в реестре — ответ авторитетный и мгновенный: ждать
 * тут нечего, ситуация от времени не изменится.
 */
export async function confirmRouteResume({
  attempt, identity, unitAlive, reason,
  settleMs = 6000, stepMs = 250, confirmMs = 120000,
}: {
  attempt: string;
  identity: () => Promise<{ alive?: boolean; attempt?: string } | null>;
  unitAlive: () => Promise<boolean>;
  reason: () => Promise<string>;
  settleMs?: number;
  stepMs?: number;
  confirmMs?: number;
}): Promise<{ ok: boolean; outcome: 'running' | 'exited' | 'unconfirmed'; message?: string }> {
  const settleDeadline = Date.now() + settleMs;
  while (Date.now() < settleDeadline) {
    await sleep(stepMs);
    if (!(await unitAlive())) {
      return { ok: false, outcome: 'exited', message: await reason() || 'прогон вышел сразу после запуска' };
    }
  }

  const confirmDeadline = Date.now() + confirmMs;
  for (;;) {
    const current = await identity();
    if (current && current.alive && current.attempt === attempt) return { ok: true, outcome: 'running' };
    // Реестр назвал другую попытку — это факт, а не задержка записи.
    const foreign = Boolean(current && current.attempt && current.attempt !== attempt);
    if (foreign || Date.now() >= confirmDeadline) break;
    await sleep(stepMs);
    if (!(await unitAlive())) {
      return { ok: false, outcome: 'exited', message: await reason() || 'прогон вышел сразу после запуска' };
    }
  }
  return {
    ok: false,
    outcome: 'unconfirmed',
    message: await reason() || 'оркестратор не подтвердил запуск попытки',
  };
}

/**
 * Запустить route-движок в отвязанном юните.
 *
 * Юнит именно transient-**сервис**, а не scope: оркестратор живёт часами и обязан
 * пережить рестарт GrigDesk, а его собственный обработчик TERM должен успеть снять
 * инструментацию (KillMode=mixed в factoryUnitArgs).
 */
/**
 * Пишет секреты движка в файл `EnvironmentFile` юнита с правами 0600.
 *
 * Через `--setenv=NAME=VALUE` значение попало бы в argv systemd-run и в `ps`, а форму
 * `--setenv=NAME` без значения systemd 249 не поддерживает. Профильный запуск получает
 * собственный каталог файла, поэтому другой dispatch не заменяет его доступ. Запись атомарна
 * (эксклюзивный временный файл и rename), а без единого ключа прежний файл удаляется:
 * старый секрет не переживает запуск, которому он уже не положен.
 */
async function writeRouteSecretsFile(
  stateDir: string,
  secrets: Record<string, string>,
): Promise<string | null> {
  const file = path.join(stateDir, 'route-secrets.env');
  const lines = Object.entries(secrets)
    .map(([name, value]) => `${name}="${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);

  if (!lines.length) {
    await fs.rm(file, { force: true });

    return null;
  }

  const temp = path.join(stateDir, `.route-secrets.${process.pid}.${Date.now()}.tmp`);

  await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });

  try {
    await fs.writeFile(temp, `${lines.join('\n')}\n`, { mode: 0o600, flag: 'wx' });
    await fs.chmod(temp, 0o600);
    await fs.rename(temp, file);
  } catch (error) {
    await fs.rm(temp, { force: true });

    throw error;
  }

  return file;
}

/**
 * Окружение detached-ветки: env сервера без модельных ключей и Coding Plan, затем
 * host-owned маршрут и только разрешённые ключи — тот же набор, что у transient-юнита.
 */
function detachedRouteEnv(
  env: Record<string, string>,
  secrets: Record<string, string>,
  accessKeys: readonly string[] = [],
): Record<string, string | undefined> {
  const inherited: Record<string, string | undefined> = { ...process.env };

  for (const name of [...ROUTE_SECRET_NAMES, ...ROUTE_WITHHELD_NAMES, ...accessKeys]) {
    delete inherited[name];
  }

  for (const name of Object.keys(inherited)) {
    if (ROUTE_PRIVATE_ENV_NAME.test(name)) {
      delete inherited[name];
    }
  }

  return {
    ...inherited,
    ...env,
    ...secrets,
  };
}

/**
 * Стадия получает закрытый descriptor выбранных внешних копий, а не PATH оркестратора.
 * Профильный запуск требует копии всех закреплённых CLI до регистрации движка.
 * Без профильных окружений сохраняется прежняя проверка на probe самого раннера.
 */
async function prepareRouteExternalCliDescriptor(config: RouteConfig,
  profileEnvironments?: Record<string, NodeJS.ProcessEnv>, descriptorOverride?: string): Promise<string> {
  const dataHome = config.dataHome;

  if (!dataHome || !path.isAbsolute(dataHome)) {
    return '';
  }

  try {
    const adapters = await getProviderAdapters();
    const home = process.env.HOME && path.isAbsolute(process.env.HOME)
      ? process.env.HOME : os.homedir();
    const descriptorPath = descriptorOverride ?? factoryExternalCliDescriptorPath(dataHome);

    const descriptor = await buildFactoryExternalCliDescriptor({
      adapters,
      config: runtimeConfig,
      env: process.env,
      home,
      scratch: path.join(dataHome, 'artifacts', 'provider-install-probes', 'factory'),
      leaseDirectory: path.join(dataHome, 'provider-cli-leases'),
      descriptorPath,
      profileEnvironments,
    });

    for (const provider of Object.keys(profileEnvironments ?? {})) {
      const adapter = adapters.get(provider);

      if (adapter?.externalCli && !descriptor.providers[provider]) {
        const bin = descriptor.unavailableBins?.[provider] || provider;
        const reason = descriptor.unavailable[provider] || 'environment_unavailable';
        const description = CLI_PREPARATION_REASONS[reason] || 'окружение недоступно';

        throw new Error(
          `${adapter.name || provider} (${provider}): не удалось подготовить выбранную копию CLI «${bin}»`
          + ` для профиля конвейера: ${description} (${reason}).`,
        );
      }
    }

    return descriptorPath;
  } catch (error) {
    if (profileEnvironments) {
      const providers = Object.keys(profileEnvironments).join(', ');

      throw new Error(
        `Не удалось подготовить окружение CLI (${providers}): `
        + errorMessage(error, 'причина недоступна'),
      );
    }

    return '';
  }
}

/**
 * Доступы маршрута закрепляются до первой границы запуска и переживают паузу.
 * Обе ветви запуска получают одни секреты без публикации ключей в argv.
 * После spawn результат несёт discardAccess: вызывающий снимает закрепления
 * своего dispatch, если юнит доказуемо вышел до подтверждения identity.
 */
export async function spawnRouteEngine(config: RouteConfig, {
  task, args, extraEnv = {}, accessProviderIds, runnerHandoffHead,
}: {
  task: string | number;
  args: string[];
  extraEnv?: Record<string, string>;
  accessProviderIds?: string[];
  runnerHandoffHead?: string;
}): Promise<{
  ok: boolean;
  unit: string | null;
  logFile: string;
  logOffset: number;
  exited?: number | null;
  message?: string;
  failure?: RouteFailure | null;
  failedBeforeSpawn?: true;
  discardAccess?: () => Promise<void>;
}> {
  const logFile = path.join(config.stateDir, `t${task}.launch.log`);
  // launch.log переиспользуется задачей. Typed-ошибку разрешено брать только из
  // текущего запуска, иначе старый preflight замаскирует новый несвязанный отказ.
  const logOffset = await logLength(logFile);

  if (process.platform === 'darwin' && runtimeKind() === 'packaged'
    && process.env.GRIGDESK_ENGINE_MODE !== 'external') {
    try {
      await verifyDarwinOwnershipRoots({ ...config, dataHome: config.dataHome ?? runtimeConfig.dataHome });
    } catch {
      const message = 'Не удалось подтвердить каталоги состояния конвейера на macOS.';

      return {
        ok: false,
        unit: null,
        logFile,
        logOffset,
        message,
        failure: { error: 'release_activity_unknown', message },
      };
    }
  }

  let secrets: Record<string, string>;
  const qwenKeys: string[] = [];
  const service = config.accessProfiles ?? accessService({ stateDir: config.stateDir });
  let accessEnv: NodeJS.ProcessEnv = {};
  let rollback = async () => {};
  let environments: Record<string, NodeJS.ProcessEnv> | undefined;
  let runnerParticipants: string[] | undefined;
  const accessKeys = service ? [...new Set([...(await service.adaptersOf()).values()]
    .flatMap((adapter) => adapter.accessProfiles?.envKeys ?? []))] : [];

  // Секреты проверяются до записи descriptor и до регистрации юнита.
  try {
    let participants = accessProviderIds;
    const allowedSecrets: string[] = [...ROUTE_SECRET_NAMES];

    if (service) {
      const access = await preparePipelineAccess(service, config, String(task), args, accessProviderIds);

      participants = access.providers;
      accessEnv = access.env;
      allowedSecrets.push(...access.keys);
      environments = access.environments;
      accessKeys.push(...access.keys);
      rollback = access.rollback;
    }

    // Старые вызовы без access service могут не иметь графа до запуска движка.
    // В таком случае новые динамические ключи не выдаются, прежний запуск сохраняется.
    participants ??= await routeProviders(config, String(task), args).catch(() => []);
    runnerParticipants = service ? participants : undefined;

    if (participants.includes('glm') && process.env.GRIGDESK_GLM_FACTORY_NATIVE_TOOLS === '1') {
      allowedSecrets.push(GLM_SEARCH_KEY_ENV);
    }

    const adapters = service ? await service.adaptersOf() : await getProviderAdapters();

    // Все декларации очищаются из наследования; доставку получают только участники.
    // Это сохраняет приватность ключа чужой карточки и исключает hostile extraEnv.
    for (const adapter of adapters.values()) {
      if (adapter.accessProfiles) {
        continue;
      }

      const fields = await declaredCredentials(adapter, config);

      for (const field of fields) {
        if (field.kind !== 'secret' || ROUTE_HOST_NAMES.includes(field.env)
          || ROUTE_WITHHELD_NAMES.includes(field.env)
          || /^(?:NODE_|LD_|DYLD_|FACTORY_|GRIGDESK_)/.test(field.env)) {
          continue;
        }

        accessKeys.push(field.env);

        if (participants.includes(adapter.id)) {
          allowedSecrets.push(field.env);

          if (adapter.id === 'qwen') {
            qwenKeys.push(field.env);
          }
        }
      }
    }

    secrets = routeSecrets(service ? accessEnv : process.env, [...new Set(allowedSecrets)]);
  } catch (error) {
    await rollback();

    // Отказ сервиса доступа получен до подготовки движка. Неизвестную ошибку
    // или обрыв отката нельзя выдавать за подтверждённый отказ до передачи.
    const code = (error as { code?: string } | null)?.code;

    return {
      ok: false,
      unit: null,
      logFile,
      logOffset,
      ...(code === 'access_busy' || code === 'access_auth_required' ? { failedBeforeSpawn: true } : {}),
      message: (error as Error).message,
    };
  }

  let prepared;

  try {
    prepared = await prepareFactoryRouteLaunch(config, args);
  } catch (error) {
    const failure = runtimeLaunchFailure(error);

    await rollback();

    return {
      ok: false,
      unit: null,
      logFile,
      logOffset,
      message: failure.message,
      failure,
      ...(failure.tool ? { failedBeforeSpawn: true as const } : {}),
    };
  }

  config = prepared.config;
  args = prepared.args;

  const launchDirectory = service
    ? path.join(config.factoryControlDir, 'access-launches', String(task), randomUUID()) : config.stateDir;
  let externalCliDescriptor;

  try {
    externalCliDescriptor = await prepareRouteExternalCliDescriptor(config, environments,
      service ? path.join(launchDirectory, 'external-cli.json') : undefined);
  } catch (error) {
    await rollback();

    return {
      ok: false,
      unit: null,
      logFile,
      logOffset,
      failedBeforeSpawn: true,
      message: errorMessage(error, 'Не удалось подготовить окружение выбранного CLI.'),
    };
  }

  if (externalCliDescriptor) {
    config = { ...config, externalCliDescriptor };
  }

  await fs.mkdir(config.stateDir, { recursive: true });

  const env = routeLaunchEnv(config, extraEnv);
  if (runnerHandoffHead) {
    env.FACTORY_RUNNER_HANDOFF_HEAD = runnerHandoffHead;
  }


  if (qwenKeys.length) {
    env.FACTORY_QWEN_CREDENTIAL_NAMES = [...new Set(qwenKeys)].join(',');
  }

  for (const key of accessKeys) {
    delete env[key];
  }

  if (process.platform === 'darwin') {
    if (runnerParticipants) env.FACTORY_RUNNER_ACCESS_SCOPE = `detached:${runnerParticipants.join(',')}`;

    const attempt = args.indexOf('--attempt');
    const dispatch = args.indexOf('--queue-dispatch-id');
    const launch = await spawnDarwinRouteProcess({
      task: String(task),
      attempt: attempt < 0 ? null : args[attempt + 1] ?? null,
      dispatch: dispatch < 0 ? null : args[dispatch + 1] ?? null,
      controlRoot: config.factoryControlDir,
      command: prepared.command,
      args,
      env: detachedRouteEnv(env, secrets, accessKeys),
      logFile,
    }).catch(() => ({ state: 'unknown' } as const));

    if (launch.state === 'before-spawn') {
      await rollback();

      return {
        ok: false,
        unit: null,
        logFile,
        logOffset,
        failedBeforeSpawn: true,
        message: 'Запуск конвейера на macOS остановлен до выдачи разрешения.',
      };
    }

    if (launch.state !== 'launched') {
      const message = 'Не удалось подтвердить состояние запуска конвейера на macOS.';

      return {
        ok: false,
        unit: null,
        logFile,
        logOffset,
        message,
        failure: { error: 'release_activity_unknown', message },
      };
    }

    if (launch.exit) {
      const output = await readLogSince(logFile, logOffset, { lines: 10, limit: 2000 });

      return {
        ok: false,
        unit: null,
        logFile,
        logOffset,
        exited: launch.exit,
        message: routeMessage(launch.exit, output),
        failure: routeFailure(output),
      };
    }

    return {
      ok: true,
      unit: null,
      logFile,
      logOffset,
      exited: launch.exit,
    };
  }

  const haveSystemd = process.platform !== 'win32' && await new Promise<boolean>((res) => {
    execFile('systemd-run', ['--version'], (err) => res(!err));
  });

  if (runnerParticipants) {
    env.FACTORY_RUNNER_ACCESS_SCOPE = `${haveSystemd ? 'systemd' : 'detached'}:${runnerParticipants.join(',')}`;
  }

  if (!haveSystemd) {
    const out = await fs.open(logFile, 'a');
    const child = spawn(prepared.command, args, {
      detached: true,
      windowsHide: true,
      stdio: ['ignore', out.fd, out.fd],
      env: detachedRouteEnv(env, secrets, accessKeys),
    });
    child.unref();
    const exited = await new Promise<number | null>((res) => {
      const timer = setTimeout(() => res(null), 3000);

      child.once('exit', (code) => {
        clearTimeout(timer);
        res(code ?? 1);
      });
      child.once('error', () => {
        clearTimeout(timer);
        res(126);
      });
    });
    await out.close();

    if (exited) {
      // Дочерний процесс вышел, не оставив движка: закрепления этого dispatch снимаются
      // здесь же, иначе вызывающий получит отказ без шанса на rollback.
      await rollback();

      const output = await readLogSince(logFile, logOffset, { lines: 10, limit: 2000 });

      return {
        ok: false,
        unit: null,
        logFile,
        logOffset,
        exited,
        message: routeMessage(exited, output),
        failure: routeFailure(output),
      };
    }

    return {
      ok: true,
      unit: null,
      logFile,
      logOffset,
      exited: null,
      discardAccess: rollback,
    };
  }

  const unit = routeUnitName(task);
  const secretsFile = await writeRouteSecretsFile(launchDirectory, secrets);
  const argv = [
    ...factoryUnitArgs(task),
    // Без этого отказ движка не оставит следа: у сервиса stdout уходит в журнал
    // systemd, а GrigDesk его не читает и читать не должен.
    `--property=StandardOutput=append:${logFile}`,
    ...Object.entries(env).filter(([, v]) => v !== '' && v !== undefined).map(([k, v]) => `--setenv=${k}=${v}`),
    // Секрет едет файлом 0600, а не аргументом: в argv systemd-run его нет. Форма
    // `--setenv=NAME` без значения здесь не годится — systemd 249 (Ubuntu 22.04) её не
    // знает и отвергает весь юнит как «Invalid environment block». Non-systemd ветка
    // получает тот же разрешённый набор ключей окружением отвязанного процесса.
    ...(secretsFile ? [`--property=EnvironmentFile=${secretsFile}`] : []),
    prepared.command, ...args,
  ];
  const started = await new Promise<{ ok: boolean; message?: string }>((resolve) => {
    execFile('systemd-run', argv, { timeout: 15000 }, (err, stdout, stderr) => {
      resolve(err ? { ok: false, message: String(stderr || err.message).trim().slice(-400) } : { ok: true });
    });
  });
  if (!started.ok) {
    return {
      ok: false,
      unit,
      logFile,
      logOffset,
      message: `юнит не зарегистрирован: ${started.message}`,
    };
  }

  return {
    ok: true,
    unit,
    logFile,
    logOffset,
    exited: null,
    discardAccess: rollback,
  };
}
