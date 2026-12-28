import { factoryBrowserChildEnv } from '../browser/factoryBrowserEnvironment.ts';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import type { spawn } from 'node:child_process';

import { recordOrEmpty } from '../../../../shared/lib/objects.ts';

import type { InTurnAssistantEvent, InTurnPort } from '../../../../shared/chat/chatInTurnContracts.ts';
import type { ChatRunMetadata } from '../../../../shared/chat/chatRun.ts';
import { contextCacheStatus } from '../chat/contextCache.ts';
import { validateWorkdirPath } from '../chat/workdir.ts';
import type { ChatStep } from '../chat/streamSteps.ts';
import { nearestProjectRoot } from '../deepseek/projectMcp.ts';
import { inspectSessionJournal } from '../deepseek/journal.ts';
import type { DeepSeekRuntimeConfig } from '../deepseek/runtimeProcess.ts';
import type { PreparedExecutorRuntime } from '../executorSettings/types.ts';
import { createGlmTreeObserver } from './treeObserver.ts';
import { preparedGlmRuntime } from './preparedRuntime.ts';
import { DeepSeekWebError } from '../deepseek/serverClient.ts';
import { runDeepSeekServerTurn } from '../deepseek/serverTurn.ts';
import type { CommandOptions } from '../chat/commandCatalog.ts';
import type { DeepSeekTurnVariant } from '../deepseek/serverTurn.ts';
import {
  GLM_DEFAULT_EFFORT,
  GLM_MODEL_UNAVAILABLE,
  glmZaiModelName,
} from './contract.ts';
import type { GlmAccessMode } from './contract.ts';
import {
  GLM_SEARCH_KEY_ENV, assertGlmRuntimeHome, buildGlmChildEnv, glmAccessError, resolveGlmAccess,
} from './env.ts';
import { classifyGlmModelError } from './modelErrors.ts';
import { createGlmGoalTurn, resumeGlmGoal } from './goalTurn.ts';
import { pollGlmSchedule, waitForGlmStageSchedule } from './scheduleTurn.ts';
import type { ExecutorScheduleRun } from '../chat/scheduledTurns.ts';
import { approveGlmProjectMcp } from './mcp.ts';
import { assertGlmFactoryContext } from './factoryContext.ts';
import type { GlmFactoryTurnContext } from './factoryContext.ts';
import {
  GLM_FACTORY_STATUS_SERVER,
  glmFactoryPolicy,
  glmFactoryToolInventory,
} from './factoryPolicy.ts';
import { assertGlmGenerationAdmission, describeGlmGenerationAsync, glmRuntimeConfig } from './generation.ts';
import { glmChatHome, prepareGlmLaunch, startGlmProcess } from './launch.ts';
import { createGlmTurnGuard, glmDirectDbBlocked } from './permissions.ts';
import { runScopedGlmTurn } from './scopedTurn.ts';
import { glmSessionJournalDir, isGlmSessionCorrupt } from './session.ts';

type PermissionAnswer = {
  allow?: boolean;
  rawAnswers?: Array<{ selected?: string[]; text?: string }>;
};

export interface GlmCatalogModel {
  id: string;
  efforts?: readonly string[];
}

export interface GlmRuntimeDeps {
  env: NodeJS.ProcessEnv | Record<string, string | undefined>;
  admission?: readonly { mode: GlmAccessMode; compatibility: string }[];
  catalog?: readonly GlmCatalogModel[];
  // Только тестовая подмена (Р16): адрес фейковой модели, сторож fetch и запуск процесса.
  modelEndpoint?: string;
  egressGuard?: string;
  spawn?: typeof spawn;
}

export interface GlmTurnOptions extends CommandOptions {
  config: DeepSeekRuntimeConfig & { glmRuntimeHome?: string };
  message?: string;
  userMessage?: string;
  model?: string;
  effort?: string;
  cwd?: string;
  chatKey?: string;
  sessionId?: string | null;
  permissionMode?: string;
  signal?: AbortSignal;
  preparedRuntime?: PreparedExecutorRuntime;
  factory?: boolean;
  // Контекст отвязанного этапа от host-wrapper; без него factory=true отвергается.
  factoryContext?: GlmFactoryTurnContext;
  workspaceAccess?: unknown;
  untrustedInput?: unknown;
  scopedWorkspace?: unknown;
  providerSettings?: Record<string, unknown> | null;
  schedule?: ExecutorScheduleRun;
  mcpServers?: readonly {
    name: string;
    command: string;
    args: readonly string[];
    env: readonly { name: string; value: string }[];
  }[];
  workTools?: unknown;
  attachmentPaths?: readonly string[];
  attachmentsDir?: string;
  extraDirs?: readonly string[];
  onStep?: (step: ChatStep) => void;
  onProgress?: (tokens: number, info?: Record<string, unknown>) => void;
  onRunMetadata?: (metadata: ChatRunMetadata) => void;
  onSessionCreated?: (sessionId: string) => void | Promise<void>;
  onPermission?: (presentation: Record<string, unknown>) => Promise<PermissionAnswer | null | undefined>;
  onAssistantMessage?: (event: InTurnAssistantEvent) => void | Promise<void>;
  onInTurnReady?: (port: InTurnPort) => void;
  onInTurnAvailability?: (status: { available: boolean; reason?: 'not_ready' | 'awaiting_answer' }) => void;
  log?: { warn?: (value: unknown, message?: string) => void };
}

export const GLM_AMBIGUOUS_MESSAGE = 'Связь с GLM оборвалась после отправки. '
  + 'Действие могло выполниться; автоматического повтора не было.';

const LABELS: DeepSeekTurnVariant['labels'] = Object.freeze({
  stopped: 'Ход GLM остановлен.',
  blocked: 'Ход GLM заблокирован.',
  modelError: 'Ошибка модели GLM',
  action: 'Действие GLM',
  source: 'GLM',
});

/**
 * Пустое значение и прежний default требуют подтверждений в режиме «Спрашивать».
 * Общий allowedMode уже превратил неизвестное значение в пустую строку.
 */
function chatMode(value: unknown): 'default' | 'auto' {
  if (value === undefined || value === null || value === '' || value === 'default') {
    return 'default';
  }

  if (value === 'auto') {
    return 'auto';
  }

  throw glmAccessError('glm_mode_unsupported', 'Этот режим прав GLM не поддерживает.');
}

function hasToolSteps(steps: readonly ChatStep[]): boolean {
  return steps.some((step) => step.k === 'tool' || step.k === 'res');
}

/**
 * Этап фабрики принимается только с typed context хоста: свежая сессия, единственный
 * статусный MCP из контекста и файловый режим узла. Чатовые режимы прав сюда не входят.
 */
function factoryPreflight(options: GlmTurnOptions) {
  const factory = assertGlmFactoryContext(options.factoryContext);
  const policy = glmFactoryPolicy(factory.filesystem);

  if (options.sessionId || options.mcpServers?.length) {
    throw glmAccessError('glm_factory_context_invalid', 'Этап GLM начинает свою сессию без чужих MCP.');
  }

  if (options.permissionMode !== undefined && options.permissionMode !== policy.mode) {
    throw glmAccessError('glm_mode_unsupported', 'Режим прав этапа GLM задаёт только контекст хоста.');
  }

  return {
    context: factory,
    policy,
  };
}

/**
 * Предполётная проверка до любого процесса: потребитель, режим, доступ, модель и effort.
 * Возвращает выбранные значения; любой отказ — ошибка с публичным кодом glm_*.
 */
function preflight(options: GlmTurnOptions, deps: GlmRuntimeDeps) {
  if (options.workspaceAccess || options.untrustedInput || options.scopedWorkspace
    || Boolean(options.factory) !== (options.factoryContext !== undefined)) {
    throw glmAccessError('glm_consumer_unsupported', 'GLM работает только в обычном чате и этапе фабрики.');
  }

  if (!options.chatKey || !options.onSessionCreated) {
    throw glmAccessError('glm_consumer_unsupported', 'GLM требует server-owned chatKey и привязку сессии.');
  }

  const factory = options.factory ? factoryPreflight(options) : null;
  const mode = factory ? null : chatMode(options.permissionMode);
  const access = resolveGlmAccess({ env: deps.env, admission: deps.admission });

  if (access.reason || !access.mode) {
    throw glmAccessError(access.reason || 'glm_access_mode_missing', 'GLM недоступен: проверь карточку.');
  }

  // Этап фабрики идёт в режиме службы (api или coding-plan — policy-v2, решение владельца
  // 29.10.2026): ключ режима подставляет buildGlmChildEnv, допуск сверяет resolveGlmAccess
  // по metadata DSH. Отдельной привязки этапа к «только api» больше нет.

  const model = glmZaiModelName(options.model);
  // Каталог адаптера — сам DSH: без списка в зависимостях принадлежность модели и уровня
  // подтверждает session/selectModel до prompt (отказ — session/model-unavailable).
  const entry = deps.catalog?.find((item) => item.id === options.model);

  if (!model || (deps.catalog && !entry)) {
    throw glmAccessError('glm_model_mismatch', 'Модель не из каталога GLM.');
  }

  const effort = options.effort || GLM_DEFAULT_EFFORT;

  if (entry?.efforts?.length && !entry.efforts.includes(effort)) {
    throw glmAccessError('glm_effort_mismatch', 'Уровень рассуждения не поддерживается моделью GLM.');
  }

  if (!options.cwd || !path.isAbsolute(options.cwd)) {
    throw new TypeError('GLM cwd должен быть абсолютным');
  }

  return {
    mode,
    factory,
    accessMode: access.mode,
    model,
    effort,
  };
}

/**
 * Перевод ошибки хода в таблицу исходов Р6. Отказ привязки чата и собственные коды
 * glm_* проходят как есть; до prompt — сбой запуска, после prompt — неясный исход.
 */
function turnFailure(error: unknown, state: { promptAttempted: boolean; bindingError: unknown }): Error {
  if (error === state.bindingError) {
    return error as Error;
  }

  const failure = error as Error & {
    code?: string;
    stopped?: boolean;
    sessionId?: string;
    steps?: unknown;
  };
  const carried = {
    ...(failure?.sessionId ? { sessionId: failure.sessionId } : {}),
    ...(failure?.steps ? { steps: failure.steps } : {}),
  };

  if (failure?.stopped || failure?.code === 'deepseek_binary_cleanup'
    || String(failure?.code || '').startsWith('glm_')) {
    return Object.assign(failure, carried);
  }

  const unavailable = failure instanceof DeepSeekWebError && failure.code === GLM_MODEL_UNAVAILABLE;

  if (!state.promptAttempted && failure instanceof DeepSeekWebError && isGlmSessionCorrupt(failure.message)) {
    return Object.assign(glmAccessError('glm_session_missing',
      'Журнал сессии GLM повреждён; сбрось память чата.'), { cause: failure });
  }

  if (!state.promptAttempted && unavailable) {
    const effort = /reasoning effort/iu.test(failure.message);

    return glmAccessError(effort ? 'glm_effort_mismatch' : 'glm_model_mismatch',
      effort ? 'Уровень рассуждения не принят GLM.' : 'Модель не принята GLM.');
  }

  if (!state.promptAttempted) {
    return glmAccessError('glm_runtime_start_failed', 'GLM не запустился до отправки сообщения.');
  }

  return Object.assign(glmAccessError('glm_ambiguous_outcome', GLM_AMBIGUOUS_MESSAGE), {
    ...carried,
    cause: failure,
  });
}

/**
 * Один ход GLM: предполётная проверка, закрепление generation и identity допуска,
 * подготовка запуска и параметризованный web-ход DSH. Повторов нет ни на каком слое.
 */
export async function runGlmTurn(options: GlmTurnOptions, deps: GlmRuntimeDeps) {
  if (options.workspaceAccess && !options.factory && !options.untrustedInput && !options.scopedWorkspace) {
    return runScopedGlmTurn(options, deps);
  }

  const selected = preflight(options, deps);

  if (options.signal?.aborted) {
    throw Object.assign(new Error(LABELS.stopped), { stopped: true });
  }

  const config = glmRuntimeConfig(options.config);
  const runtime = await preparedGlmRuntime(config, options.preparedRuntime).catch((error) => {
    if ((error as { code?: string }).code === 'glm_runtime_changed') {
      throw error;
    }

    throw glmAccessError('glm_runtime_missing', 'Встроенная сборка DSH недоступна.');
  });
  const generation = await describeGlmGenerationAsync(config, runtime);

  if (!selected.factory && runtime.metadata?.capabilities.glmNativeGate !== true) {
    throw glmAccessError('glm_policy_gate_missing', 'В поставке GLM нет обязательного native gate.');
  }

  if (generation.buildId !== runtime.buildId) {
    throw glmAccessError('glm_runtime_start_failed', 'Сборка DSH сменилась во время подготовки хода.');
  }

  const identity = assertGlmGenerationAdmission(generation, selected.accessMode, deps.admission);
  const askBeforeChanges = selected.mode === 'default';

  if (askBeforeChanges && runtime.metadata?.capabilities.glmAskBeforeChanges !== true) {
    throw glmAccessError(
      'glm_ask_unavailable',
      'Для режима «Спрашивать» обновите DSH в настройках GLM. В «Авто» правки идут без подтверждения.',
    );
  }

  // STATE_DIR — единственный workspace проверяющего узла. Рабочие деревья читаются
  // по абсолютным путям, а native write/edit и shell остаются в одной песочнице DSH.
  const factory = selected.factory;
  const nativeFactory = Boolean(factory && runtime.metadata?.capabilities.glmNativeGate === true);

  if (factory?.context.nativeTools && !nativeFactory) {
    throw glmAccessError('glm_policy_gate_missing', 'Для расширенного профиля этапа нужен native gate GLM.');
  }
  if (factory?.context.interaction && !options.onPermission) {
    throw glmAccessError('glm_factory_context_invalid', 'Нет канала решений для интерактивного этапа GLM.');
  }

  const goalRequested = !factory && /^\/goal\s+\S/u.test(options.userMessage?.trim() ?? '');
  const goalResume = goalRequested && options.userMessage?.trim() === '/goal resume';
  const planRequested = factory?.context.plan === true
    || !factory && /^\/plan(?:\s|$)/u.test(options.userMessage?.trim() ?? '');
  const scheduledSession = options.schedule?.dispatchSessionId;
  const chatSchedule = !factory && options.providerSettings?.allowSchedule === true
    && runtime.metadata?.capabilities.glmManagedSchedule === true && options.schedule;
  const stageSchedule = factory?.context.schedule === true;

  if (stageSchedule && runtime.metadata?.capabilities.glmManagedSchedule !== true) {
    throw glmAccessError('glm_schedule_unavailable', 'Поставка DSH не поддерживает расписание этапа GLM.');
  }
  if (scheduledSession && (!chatSchedule || options.sessionId !== scheduledSession)) {
    throw glmAccessError('glm_schedule_unavailable', 'Расписание недоступно в текущей сессии GLM.');
  }

  const webSearch = (!factory || nativeFactory) && Boolean(deps.env[GLM_SEARCH_KEY_ENV]?.trim());
  const cwd = await fs.realpath(factory?.context.filesystem === 'state-only'
    ? factory.context.stateDir! : options.cwd!);
  const projectMcp = factory?.context.projectMcp;
  const approvedMcp = !factory || projectMcp ? await approveGlmProjectMcp(cwd, options, projectMcp) : undefined;
  const runtimeHome = assertGlmRuntimeHome(String(options.config.glmRuntimeHome ?? ''));
  const home = glmChatHome(runtimeHome, options.chatKey!);
  let sessionId = options.sessionId;
  let journalNote: ChatStep | undefined;

  if (sessionId) {
    glmSessionJournalDir(home, cwd, sessionId);

    const journal = await inspectSessionJournal(home, cwd, sessionId, runtime.metadata!.journal.read);

    if (journal.state === 'missing') {
      throw glmAccessError('glm_session_missing', 'Журнал сессии GLM не найден; сбрось память чата.');
    }
    if (journal.state === 'incompatible') {
      if (scheduledSession) {
        throw glmAccessError('glm_schedule_unavailable', 'Журнал сессии расписания GLM несовместим.');
      }
      sessionId = null;
      journalNote = {
        k: 'note',
        text: 'Память исполнителя начата заново: формат журнала несовместим.',
        at: Date.now(),
      };
      options.onStep?.(journalNote);
    }
  }

  const descriptors = factory ? [] : (options.workTools as { descriptors?: unknown } | null)?.descriptors;
  const workTools = (Array.isArray(descriptors) ? descriptors : [])
    .map((entry) => String(
      recordOrEmpty(entry).name || recordOrEmpty(recordOrEmpty(entry).function).name || ''
    ))
    .filter(Boolean);
  const settings = options.providerSettings ?? {};
  const extraDirs = options.extraDirs ?? [];
  const factoryRoots = factory?.context.writableRoots ?? [];
  const resolvedFactoryRoots = await Promise.all(factoryRoots.map((dir) => validateWorkdirPath(dir)));

  if (resolvedFactoryRoots.some((dir, index) => dir !== factoryRoots[index])) {
    throw glmAccessError('glm_factory_context_invalid', 'Дополнительная папка этапа GLM сменила физический путь.');
  }

  let writableRoots = [...new Set(resolvedFactoryRoots)].filter((dir) => dir !== cwd);

  if (!factory && settings.writeAdditionalFolders === true && extraDirs.length) {
    const attachmentRoot = options.attachmentsDir
      ? await fs.realpath(options.attachmentsDir).catch((error) => {
        if (error.code !== 'ENOENT') throw error;

        return path.resolve(options.attachmentsDir!);
      }) : undefined;
    const roots = await Promise.all(extraDirs.filter((dir) => dir !== options.attachmentsDir)
      .map((dir) => validateWorkdirPath(dir)));

    writableRoots = [...new Set(roots)].filter((dir) => {
      if (dir === cwd) return false;
      if (!attachmentRoot) return true;

      const relative = path.relative(dir, attachmentRoot);

      return path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`);
    });
  }
  const launch = await prepareGlmLaunch({
    runtimeHome: assertGlmRuntimeHome(String(options.config.glmRuntimeHome ?? '')),
    identity,
    chatKey: options.chatKey!,
    cwd,
    workspaceRoot: cwd,
    writableRoots,
    projectRoot: await nearestProjectRoot(cwd),
    accessMode: selected.accessMode,
    model: selected.model,
    transport: 'web',
    askBeforeChanges,
    // Fallback hooks этапа закрыты, его отдельные разрешения проверяет native gate.
    hooks: factory ? {
      ssh: true,
      db: true,
      strictDb: true,
    } : {
      ssh: settings.blockDirectSsh !== false,
      db: glmDirectDbBlocked(settings),
      strictDb: settings.strictUnknownDbClient === true,
    },
    mcpServers: factory ? [factory.context.statusServer] : options.mcpServers,
    ...(factory ? {
      factory: {
        filesystem: factory.context.filesystem,
        ...(factory.context.browser ? { browser: true as const } : {}),
        ...(nativeFactory ? { native: true as const } : {}),
        ...(factory.context.nativeTools ? { nativeWork: true as const } : {}),
        ...(factory.context.interaction ? { interaction: true as const } : {}),
        ...(factory.context.directSsh ? { directSsh: true as const } : {}),
        ...(factory.context.directDb ? { directDb: true as const } : {}),
      },
      hostServer: GLM_FACTORY_STATUS_SERVER,
    } : {}),
    workTools,
    approvedMcp,
    goalRequested,
    workflow: !factory && settings.allowWorkflow === true,
    schedule: Boolean(chatSchedule || stageSchedule),
    ralph: !factory && /^\/ralph\s+\S/u.test(options.userMessage?.trim() ?? ''),
    webSearch,
    modelEndpoint: deps.modelEndpoint,
    egressGuard: deps.egressGuard,
    warn: (message) => options.log?.warn?.({ chatKey: options.chatKey }, message),
  });
  const env = factoryBrowserChildEnv(buildGlmChildEnv({
    source: deps.env,
    dshHome: launch.dshHome,
    mode: selected.accessMode,
    webSearch,
  }), deps.env, Boolean(factory));
  const state = {
    promptAttempted: false,
    bindingError: null as unknown,
  };
  const expected = {
    provider: 'zai',
    model: selected.model,
    reasoningEffort: selected.effort,
  };
  // MCP mount, hook и сторож хода используют один точный inventory этапа.
  const guard = createGlmTurnGuard({
    workTools,
    signal: options.signal,
    ...(factory ? {
      rawMcpTools: glmFactoryToolInventory(factory.context.browser === true),
      hostServer: GLM_FACTORY_STATUS_SERVER,
    } : {}),
  });

  // Пути вложений читаются вне workspace; просмотр изображения зависит от модели.
  // Проверку image input оставляем инструменту Harness, не политике GrigDesk.
  if (options.attachmentPaths?.length) {
    options.onStep?.({
      k: 'note',
      text: 'Вложения переданы в сообщении путями и доступны только на чтение. '
        + 'Просмотр изображений доступен только моделям GLM с image input; '
        + 'текстовые модели получат отказ read_image от Harness.',
    } as ChatStep);
  }

  if (extraDirs.length && !writableRoots.length) {
    options.onStep?.({
      k: 'note',
      level: 'warn',
      text: `GLM пишет только в рабочей папке ${cwd}; дополнительные каталоги доступны только на чтение.`,
    } as ChatStep);
  }

  let result: Awaited<ReturnType<typeof runDeepSeekServerTurn>>;
  let cleanupFailed = false;

  try {
    result = await runDeepSeekServerTurn({
      runtime,
      bin: runtime.command,
      overlayPath: launch.overlayPath,
      cwd,
      env,
      message: goalRequested
        ? 'Пользователь явно выбрал работу по цели через /goal. Вызови штатные инструменты цели.\n\n'
          + String(options.message || '')
        : String(options.message || ''),
      sessionId,
      model: options.model,
      effort: selected.effort,
      signal: options.signal,
      onStep: options.onStep,
      onProgress: options.onProgress,
      onRunMetadata: options.onRunMetadata,
      onCommandCatalog: options.onCommandCatalog,
      preferNativeCompact: options.preferNativeCompact,
      onAssistantMessage: options.onAssistantMessage,
      onInTurnReady: options.onInTurnReady,
      onInTurnAvailability: options.onInTurnAvailability,
      /**
       * Отказ CAS привязки чата — не сбой GLM: он возвращается вызывающему как есть,
       * а prompt после него не отправляется.
       */
      onSessionCreated: async (sessionId) => {
        try {
          if (scheduledSession && sessionId !== scheduledSession) {
            throw glmAccessError('glm_schedule_unavailable', 'Harness открыл другую сессию GLM.');
          }
          await options.onSessionCreated?.(sessionId);
          if (chatSchedule) await chatSchedule.beforePrompt?.(sessionId);
        } catch (error) {
          state.bindingError = error;

          throw error;
        }
      },
      onPermission: factory && !factory.context.interaction ? async () => ({ allow: false }) : options.onPermission,
      permissionMode: factory ? factory.policy.mode : options.permissionMode,
      factory: Boolean(factory),
      onPromptAttempted: () => {
        state.promptAttempted = true;
      },
      startServer: () => startGlmProcess({
        runtime,
        launch,
        cwd,
        env,
        signal: options.signal,
        spawnProcess: deps.spawn,
        projectMcp: approvedMcp?.name,
        ...(factory ? { hostServer: GLM_FACTORY_STATUS_SERVER } : {}),
      }),
      variant: {
        labels: LABELS,
        ...(chatSchedule ? {
          schedule: {
            ...(scheduledSession ? {
              async dispatch(client, sessionId, signal) {
                await chatSchedule.validate?.();

                return (await pollGlmSchedule(client, sessionId, true, signal)).dispatched;
              },
            } : {}),
            async onIdle(client, sessionId, signal) {
              const { nextAt } = await pollGlmSchedule(client, sessionId, false, signal);

              await chatSchedule.onNext(sessionId, nextAt);
            },
          },
        } : {}),
        ...(stageSchedule ? { schedule: { afterTurn: waitForGlmStageSchedule } } : {}),
        ...(goalRequested || factory?.context.nativeTools ? { goal: createGlmGoalTurn() } : {}),
        ...(goalResume ? { startTurn: resumeGlmGoal } : {}),
        ...(planRequested ? {
          async startTurn(client, sessionId, signal) {
            const leave = options.userMessage?.trim() === '/plan off';
            const execution = recordOrEmpty(await client.rpc('commands/execute', {
              agentId: sessionId,
              line: leave ? '/plan off' : '/plan',
              submittedAttachments: [],
            }, 5000, signal));

            if (recordOrEmpty(execution.result).kind !== 'success') {
              throw glmAccessError('glm_plan_unavailable', 'Harness не подтвердил переключение режима планирования.');
            }

            return client.prompt(sessionId, String(options.message || ''), randomUUID(), 'queue', signal);
          },
        } : {}),
        ...(launch.nativeGate ? {
          createObserver: (context) => createGlmTreeObserver({
            ...context,
            ...launch.nativeGate!,
            workTools,
            ...(factory ? {
              rawMcpTools: glmFactoryToolInventory(factory.context.browser === true),
              hostServer: GLM_FACTORY_STATUS_SERVER,
            } : {}),
          }),
        } : {}),
        classifyModelError: classifyGlmModelError,
        verifySnapshot: (snapshot) => {
          const next = recordOrEmpty(
            recordOrEmpty(recordOrEmpty(recordOrEmpty(snapshot.projections).values).modelSelection).next
          );

          if (next.provider !== expected.provider || next.model !== expected.model) {
            return glmAccessError('glm_model_mismatch', 'GLM подтвердил другую модель.');
          }

          return next.reasoningEffort === expected.reasoningEffort ? null
            : glmAccessError('glm_effort_mismatch', 'GLM подтвердил другой уровень рассуждения.');
        },
        autoApprove: guard.autoApprove,
        inspectEvent: launch.nativeGate ? undefined : guard.inspect,
        approve: guard.approve,
        settle: guard.settle,
        // Блокировка — определённый исход: DSH отказал до модели, повтора и эффекта нет.
        blocked: () => glmAccessError('glm_turn_blocked', 'Политика GrigDesk заблокировала ход GLM.'),
      },
    });
  } catch (error) {
    cleanupFailed = (error as { code?: unknown }).code === 'deepseek_binary_cleanup';

    throw turnFailure(error, state);
  } finally {
    if (!cleanupFailed) {
      await fs.rm(launch.launchDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  const steps = result.steps as ChatStep[];
  const { emptyRun, ...rest } = result as typeof result & { emptyRun?: boolean };
  // Пустой ход — только без текста и без шагов инструментов: иначе эффект уже был.
  const empty = Boolean(emptyRun) && !hasToolSteps(steps);

  return {
    ...rest,
    ...(journalNote ? {
      reply: `${journalNote.text}\n\n${result.reply || ''}`,
      steps: [journalNote, ...steps],
    } : {}),
    ...(empty ? { emptyRun: true, retryState: 'post_prompt' } : {}),
    contextCache: contextCacheStatus('unavailable'),
  };
}
