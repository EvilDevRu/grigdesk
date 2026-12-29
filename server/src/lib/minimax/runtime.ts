import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import type { ChildProcess } from 'node:child_process';

import type { ChatRunMetadata } from '../../../../shared/chat/chatRun.ts';
import { isProviderTurnTokens } from '../../../../shared/chat/providersContracts.ts';
import type {
  InTurnPort,
  InTurnUnavailableReason,
} from '../../../../shared/chat/chatInTurnContracts.ts';
import { AcpRpcError, createAcpClient, initializeAcp } from '../acp/client.ts';
import { contextCacheStatus } from '../chat/contextCache.ts';
import { createStepSink } from '../chat/streamSteps.ts';
import type { ChatStep } from '../chat/streamSteps.ts';
import { createKimiStepNormalizer } from '../executors/_kimiSteps.ts';
import type { KimiUpdate } from '../executors/_kimiSteps.ts';
import { spawn } from '../providerInstall/externalCliProcess.ts';
import { buildMinimaxLaunch } from './launch.ts';
import {
  isMinimaxWorkToolRequest,
  minimaxPermissionPresentation,
  minimaxPolicyDenial,
  minimaxUnparsedCommand,
  selectMinimaxPermissionOutcome,
} from './permission.ts';
import type {
  MinimaxCommandPolicy,
  MinimaxPermissionAnswer,
  MinimaxPermissionParams,
  MinimaxToolCallContext,
} from './permission.ts';
import {
  MINIMAX_AGENT_NAME,
  MINIMAX_CONFIG_EFFORT,
  MINIMAX_CONFIG_MODEL,
  MINIMAX_CONFIG_PERMISSION,
  MINIMAX_CONTEXT_METRIC,
  MINIMAX_FACTORY_VERSIONS,
  MINIMAX_PERMISSION_ASK,
  MINIMAX_PERMISSION_FULL,
  MINIMAX_PROVIDER_ID,
  MINIMAX_SESSION_MODE_DEFAULT,
  MINIMAX_SESSION_MODE_PLAN,
  MINIMAX_STEER_METHOD,
  minimaxModelContext,
  minimaxSupportsEffort,
  resolveMinimaxModelOption,
} from './profile.ts';

const MAX_REPLY_CHARS = 8 * 1024 * 1024;
const EXIT_WAIT_MS = 8_000;
const STOP_GRACE_MS = 1_500;
const SIGNAL_GRACE_MS = 1_500;
// Потолок памяти о вызовах хода — как у моста Kimi.
const TOOL_CALL_MEMORY_LIMIT = 200;
const CONFIG_TIMEOUT_MS = 15_000;
const SESSION_TIMEOUT_MS = 30_000;
const AUTH_REQUIRED_CODE = -32000;
const RESOURCE_NOT_FOUND_CODE = -32002;
const ATTACHMENT_ROOT = 'attachments';
const REPLY_TRUNCATED_NOTE = '\n\n[Ответ MiniMax сокращён: превышен лимит вывода GrigDesk.]';
// Уведомления, с которых начинается работа агента: раньше них уточнение сервер не примет.
const TURN_STARTED_UPDATES = new Set([
  'agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update', 'plan',
]);

export interface MinimaxRuntimeConfig {
  minimaxBin?: unknown;
  minimaxHome?: unknown;
  chatsDir: string;
}

// Запись MCP-сервера сессии в том виде, в котором её передаёт чат.
export interface MinimaxMcpServer {
  name?: string;
  command?: string;
  args?: string[];
  env?: Array<{ name: string; value: string }>;
  [field: string]: unknown;
}

// Подменяемые в тестах соседи; умолчание — настоящая реализация рядом.
export interface MinimaxRuntimeDeps {
  spawn?: typeof spawn;
  buildLaunch?: typeof buildMinimaxLaunch;
  // Этапу обязательны проверенная версия CLI и точное применение всех параметров.
  factory?: boolean;
}

interface MinimaxRuntimeLog {
  warn?: (fields: Record<string, unknown>, message: string) => void;
}

interface MinimaxTurnError extends Record<string, unknown> {
  retryState?: string;
}

interface MinimaxToolCallState extends MinimaxToolCallContext {
  finished?: boolean;
  asked?: boolean;
}

interface UsageUpdate {
  used?: unknown;
  size?: unknown;
}

interface MinimaxPromptResult {
  stopReason?: unknown;
  usage?: { inputTokens?: unknown; outputTokens?: unknown };
  _meta?: {
    'minimax-code/turn'?: {
      model?: { providerId?: unknown; modelId?: unknown };
      usageIncomplete?: unknown;
    };
  };
}

interface MinimaxSessionInfo {
  sessionId?: unknown;
  modes?: { availableModes?: unknown };
  models?: { currentModelId?: unknown; availableModels?: unknown };
}

interface MinimaxInitialized {
  protocolVersion?: number;
  agentInfo?: { name?: string; version?: string };
  agentCapabilities?: { sessionCapabilities?: { resume?: object } };
  _meta?: { 'minimax-code/extensions'?: { methods?: unknown } };
}

interface MinimaxTurnInput {
  config: MinimaxRuntimeConfig;
  env?: NodeJS.ProcessEnv;
  message?: unknown;
  cwd?: string;
  attachmentPaths?: readonly string[];
  model?: string;
  effort?: string;
  sessionId?: string | null;
  permissionMode?: string;
  providerSettings?: Record<string, unknown> | null;
  mcpServers?: readonly MinimaxMcpServer[];
  workTools?: { descriptors?: unknown } | null;
  signal?: AbortSignal;
  onStep?: (step: ChatStep) => void;
  onActivity?: () => void;
  onProgress?: (tokens: number, info?: Record<string, unknown>) => void;
  onPermission?: (ask: Record<string, unknown>) =>
    Promise<MinimaxPermissionAnswer | null | undefined>;
  onSessionCreated?: (sessionId: string) => unknown;
  onRunMetadata?: (metadata: ChatRunMetadata) => void;
  onInTurnReady?: (port: InTurnPort) => void;
  onInTurnAvailability?: (status: {
    available: boolean;
    reason?: InTurnUnavailableReason;
  }) => void;
  log?: MinimaxRuntimeLog;
  deps?: MinimaxRuntimeDeps;
}

function textOfContent(value: unknown): string {
  const content = value as { type?: unknown; text?: unknown } | null;

  if (content?.type === 'text') {
    return String(content.text || '');
  }

  return '';
}

/**
 * Выход фиксируем по exit: потомок CLI может удерживать унаследованный pipe.
 * close также покрывает отказ spawn, при котором события exit может не быть.
 */
function observeExit(child: ChildProcess) {
  let onExit: (code: number | null) => void;
  const result = new Promise<{ code: number | null }>((resolve) => {
    onExit = (code) => resolve({ code });
    child.once('exit', onExit);
    child.once('close', onExit);
  });

  return {
    result,
    dispose() {
      child.off('exit', onExit);
      child.off('close', onExit);
    },
  };
}

/**
 * Ожидание завершается по выходу, сроку или прерыванию штатного ожидания кнопкой «Стоп».
 * Таймер и его подписка снимаются и при раннем выходе процесса.
 */
async function waitForExit(
  exit: ReturnType<typeof observeExit>['result'],
  timeout: number,
  interrupt?: AbortSignal,
) {
  const deadline = new AbortController();
  const signal = interrupt ? AbortSignal.any([deadline.signal, interrupt]) : deadline.signal;

  try {
    return await Promise.race([
      exit,
      delay(timeout, null, { signal, ref: false }).catch(() => null),
    ]);
  } finally {
    deadline.abort();
  }
}

/**
 * После паузы для штатного выхода сигнал посылается только своему процессу.
 * После каждого сигнала ждём выход. Последний срок ограничивает ожидание транспорта.
 */
async function finishProcess(
  child: ChildProcess,
  exit: ReturnType<typeof observeExit>['result'],
  normalExit: boolean,
  signal?: AbortSignal,
) {
  let ended = normalExit ? await waitForExit(exit, EXIT_WAIT_MS, signal) : null;

  if (!ended && (!normalExit || signal?.aborted)) {
    ended = await waitForExit(exit, STOP_GRACE_MS);
  }

  for (const stopSignal of ['SIGTERM', 'SIGKILL'] as const) {
    if (ended) {
      break;
    }

    child.kill(stopSignal);
    ended = await waitForExit(exit, SIGNAL_GRACE_MS);
  }

  return ended;
}

/**
 * Вложения хост-процесс читает по исходным путям: пути строит chat-модуль, и все
 * они обязаны лежать в каталоге вложений чата. Чужой корень закрывает ход до запуска.
 */
function assertAttachmentPaths(attachmentPaths: readonly string[], chatsDir: string) {
  const allowedRoot = path.resolve(chatsDir, ATTACHMENT_ROOT);

  for (const sourcePath of attachmentPaths) {
    const resolved = path.resolve(sourcePath);

    if (resolved !== allowedRoot && !resolved.startsWith(`${allowedRoot}${path.sep}`)) {
      throw Object.assign(new Error('Вложение вне каталога вложений чата.'), {
        code: 'minimax_attachment_outside_root',
      });
    }
  }
}

/**
 * Ошибка ACP до prompt: отказ входа узнаётся по коду и тексту сервера mcode и
 * получает явный код; остальное проходит как есть. Состояние retryState на ошибку
 * дописывает общий catch хода.
 */
function asTurnError(error: unknown): unknown {
  // mcode сообщает о блокировке SQLite внутри data.details. Там же находится
  // полный путь личного профиля, поэтому выводим только известную причину.
  if (error instanceof AcpRpcError && error.code === -32603) {
    const details = (error.data as { details?: unknown } | null)?.details;

    if (typeof details === 'string'
      && details.startsWith('current_local_runtime_v2_migration_failed:sqlite:runtime-state:open:EBUSY:')) {
      return Object.assign(new Error('MiniMax Code не смог открыть SQLite. '
        + 'Закройте другие сеансы mcode и проверьте, что папка данных доступна на локальном диске.'), {
        code: 'minimax_storage_busy',
      });
    }
  }

  const auth = error instanceof AcpRpcError
    && error.code === AUTH_REQUIRED_CODE
    && /authentication required/iu.test(error.message);

  if (auth) {
    return Object.assign(new Error('MiniMax Code не авторизован: выполните mcode login.'), {
      code: 'auth_required',
      turnFailure: { code: 'auth_required', message: error.message },
    });
  }

  return error;
}

/**
 * Отказ resume: хранилище CLI могло потерять сессию (смена data dir, обновление
 * формата). Явный код подсказывает сброс памяти; отказ входа остаётся отказом входа.
 */
function asResumeError(error: unknown): unknown {
  const lost = error instanceof AcpRpcError
    && (error.code === RESOURCE_NOT_FOUND_CODE || /resource not found/iu.test(error.message));

  if (!lost) {
    return asTurnError(error);
  }

  return Object.assign(
    new Error('MiniMax Code не смог восстановить сессию чата. '
      + 'Сбросьте память агента, чтобы начать новую сессию.'),
    { code: 'minimax_session_resume_failed', cause: error },
  );
}

/**
 * Список расширений, который сервер mcode объявил в initialize: без него уточнения
 * считаются неподдерживаемыми, а не «наверное есть».
 */
function extensionMethodsOf(initialized: MinimaxInitialized | null): string[] {
  const methods = initialized?._meta?.['minimax-code/extensions']?.methods;

  return Array.isArray(methods) ? methods.map((method) => String(method)) : [];
}

/**
 * Значение параметра из ответа session/set_config_option в обеих известных формах.
 * Отсутствующее значение нельзя считать подтверждением выбора этапа.
 */
function appliedOption(result: unknown, id: string): unknown {
  const reported = result as { configOptions?: unknown; options?: unknown } | null;
  const listed = reported?.configOptions;
  const options = Array.isArray(listed) ? listed : reported?.options;

  if (!Array.isArray(options)) {
    return undefined;
  }

  const option = options.find((entry) => (entry as { id?: unknown } | null)?.id
    === id) as { currentValue?: unknown } | undefined;

  return option?.currentValue;
}

/**
 * В изолированном режиме принимаем только версии с проверенным профилем инструментов.
 * Тот же контракт проверяется без сессии на preflight и в самом запуске перед входом.
 */
export function assertMinimaxAgent(value: unknown, factory = false) {
  const initialized = value as MinimaxInitialized | null;

  if (initialized?.protocolVersion !== 1 || initialized.agentInfo?.name !== MINIMAX_AGENT_NAME
    || (factory && !MINIMAX_FACTORY_VERSIONS.includes(initialized.agentInfo.version ?? ''))) {
    throw Object.assign(
      new Error('MiniMax ACP protocol/version не совпал с проверенным контрактом.'),
      { code: 'minimax_acp_protocol_mismatch' },
    );
  }

  return initialized;
}

/**
 * Чат MiniMax относится к профилю подписки. Чужой источник может объявить то же
 * имя модели, поэтому до отправки текста проверяем полный идентификатор сессии.
 */
function confirmedModel(value: unknown): string {
  const prefix = `${MINIMAX_PROVIDER_ID}/`;
  const id = typeof value === 'string' && value.startsWith(prefix)
    ? value.slice(prefix.length).split('#')[0] : '';

  if (!id || !minimaxModelContext(id)) {
    throw Object.assign(new Error(
      'Не удалось подтвердить модель подписки MiniMax. Проверьте вход и выбранный профиль mcode.',
    ), { code: 'minimax_provider_unconfirmed' });
  }

  return id;
}

/**
 * mcode возвращает снимок настроек после каждого изменения. Проверяем и предыдущие
 * параметры, чтобы сброс модели при выборе усилия остановил этап до передачи задачи.
 */
function assertFactoryConfig(result: unknown, model?: string, effort?: string) {
  if (appliedOption(result, MINIMAX_CONFIG_PERMISSION) !== MINIMAX_PERMISSION_ASK) {
    throw Object.assign(new Error('MiniMax Code не подтвердил режим прав этапа.'), {
      code: 'minimax_permission_unconfirmed',
    });
  }
  if (model && confirmedModel(appliedOption(result, MINIMAX_CONFIG_MODEL)) !== model) {
    throw Object.assign(new Error('MiniMax Code не подтвердил модель этапа.'), {
      code: 'minimax_model_unconfirmed',
    });
  }
  if (effort && appliedOption(result, MINIMAX_CONFIG_EFFORT) !== effort) {
    throw Object.assign(new Error('MiniMax Code не подтвердил усилие этапа.'), {
      code: 'minimax_effort_unconfirmed',
    });
  }
}

function modelIdOf(value: unknown): string {
  return typeof value === 'string' ? value.split('/').pop()?.split('#')[0]?.trim() || '' : '';
}

/**
 * Режим прав ACP: «Без подтверждений» включает родный bypassPermissions самого mcode,
 * остальные режимы оставляют агент спрашивающим — «Авто» решает классификатор GrigDesk.
 */
function permissionValueOf(permissionMode: unknown): string {
  return String(permissionMode || '') === 'yolo' ? MINIMAX_PERMISSION_FULL : MINIMAX_PERMISSION_ASK;
}

/**
 * Режим сессии: «План» переводит агента в plan, прочие режимы возвращают default.
 */
function sessionModeOf(permissionMode: unknown): string {
  return String(permissionMode || '') === 'plan'
    ? MINIMAX_SESSION_MODE_PLAN
    : MINIMAX_SESSION_MODE_DEFAULT;
}

/**
 * Один ACP-ход MiniMax. Процесс `mcode acp` поднимается на ход и закрывается после
 * ответа; сессия живёт в data dir самого CLI и восстанавливается по id.
 * Prompt уходит только после закрепления сессии, прав и модели, поэтому отказ до
 * prompt безопасно повторять, а после — нет: состояние хода лежит на ошибке.
 */
export async function runMinimaxTurn({
  config,
  env,
  message,
  cwd,
  attachmentPaths = [],
  model,
  effort,
  sessionId,
  permissionMode,
  providerSettings,
  mcpServers = [],
  workTools,
  signal,
  onStep,
  onActivity,
  onProgress,
  onPermission,
  onSessionCreated,
  onRunMetadata,
  onInTurnReady,
  onInTurnAvailability,
  log,
  deps = {},
}: MinimaxTurnInput) {
  if (effort && !minimaxSupportsEffort(model, effort)) {
    throw new Error(`MiniMax effort не поддерживается: ${effort}`);
  }

  const catalogWindow = minimaxModelContext(model);

  if (!catalogWindow) {
    throw new Error(`MiniMax model не прошла pinned catalog gate: ${model}`);
  }

  assertAttachmentPaths(attachmentPaths, String(config.chatsDir || ''));

  // Запрет прямого SSH и БД держится на мосту разрешений: команду агента общая
  // политика проверяет до показа человеку. Запрет не зависит от режима прав, а в
  // режиме «Без подтверждений» агент не спрашивает и мост не видит команды — такой
  // ход отклоняется, пока запрет включён.
  const commandPolicy: MinimaxCommandPolicy = {
    blockDirectSsh: providerSettings?.blockDirectSsh !== false,
    blockDirectDb: providerSettings?.blockDirectDb === true,
    strictUnknownDbClient: providerSettings?.strictUnknownDbClient === true,
  };
  const fullAccess = String(permissionMode || '') === 'yolo';

  if (fullAccess && commandPolicy.blockDirectSsh) {
    throw Object.assign(new Error(
      'Режим «Без подтверждений» не позволяет проверять команды MiniMax Code: '
      + 'выберите другой режим или снимите запрет прямого SSH.',
    ), { code: 'direct_ssh_policy_unavailable' });
  }
  if (fullAccess && commandPolicy.blockDirectDb) {
    throw Object.assign(new Error(
      'Режим «Без подтверждений» не позволяет проверять команды MiniMax Code: '
      + 'выберите другой режим или выключите плагин БД.',
    ), { code: 'direct_db_policy_unavailable' });
  }

  const spawnProcess = deps.spawn || spawn;
  const launch = await (deps.buildLaunch || buildMinimaxLaunch)({
    config,
    cwd,
    env,
  });
  const container = deps.factory ? launch.container : undefined;
  const sessionMcpServers = container?.mcpServer
    ? [container.mcpServer] : mcpServers.filter((entry) => typeof entry?.name === 'string');
  const descriptors = Array.isArray(workTools?.descriptors) ? workTools.descriptors : [];
  const workNames = new Set(descriptors
    .map((descriptor) => String(descriptor?.name || ''))
    .filter(Boolean));
  const stepSink = createStepSink(onStep);
  const normalizeStep = createKimiStepNormalizer({
    model,
    cwd,
    mode: permissionMode || 'manual',
  });
  const toolCalls = new Map<string, MinimaxToolCallState>();
  const bansActive = commandPolicy.blockDirectSsh === true || commandPolicy.blockDirectDb === true;
  let silentCommandNoted = false;
  let shutdown: (() => Promise<void>) | undefined;
  let currentSession = String(sessionId || '');
  let boundSession = currentSession;
  let reply = '';
  let replyTruncated = false;
  let contextTokens = 0;
  let contextWindow = catalogWindow;
  let contextMeasured = false;
  let actualModel = '';
  let stopped = false;
  let promptState = 'pre_prompt';
  let steerSupported = false;
  let turnChannelOpened = false;

  // Замер берём только из usage_update сессии; до него окно каталога — оценка.
  const contextSnapshot = () => (contextMeasured
    ? {
      contextTokens,
      contextWindow,
      contextMetric: MINIMAX_CONTEXT_METRIC,
      contextIsEstimate: false,
      contextCache: contextCacheStatus('unavailable'),
    }
    : {
      contextTokens: 0,
      contextWindow,
      contextMetric: 'unavailable',
      contextIsEstimate: true,
      contextCache: contextCacheStatus('unavailable'),
    });

  // Уведомления измеряют только контекст. Расход вывода mcode присылает с итогом
  // prompt, причём неполную сводку помечаем в окне как оценку.
  const emitProgress = (tokens?: unknown, incomplete = false) => {
    const known = typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens >= 0;

    try {
      onProgress?.(known ? tokens : 0, {
        ...contextSnapshot(),
        ...(known ? { tokensIsEstimate: incomplete } : {}),
      });
    } catch { /* колбэк окна не влияет на ход */ }
  };
  const stoppedError = () => Object.assign(new Error('Ход остановлен.'), {
    stopped: true,
    steps: stepSink.steps,
    sessionId: boundSession || null,
    ...contextSnapshot(),
  });
  const port: InTurnPort = {
    deliver: async () => ({
      ok: false,
      code: 'in_turn_unavailable',
      message: 'Канал уточнений для этого хода не открыт.',
      uncertain: false,
    }),
  };

  // Канал уточнений открывается первым событием работы агента: до этого сервер ещё
  // не принял prompt и отвечает на steer отказом.
  const openTurnChannel = () => {
    if (!steerSupported || turnChannelOpened) {
      return;
    }

    turnChannelOpened = true;

    onInTurnReady?.(port);
    onInTurnAvailability?.({ available: true });
  };

  // Уже остановленный ход не поднимает процесс и не закрепляет сессию.
  if (signal?.aborted) {
    stopped = true;

    throw stoppedError();
  }

  try {
    const proc = spawnProcess(launch.command, launch.args, {
      cwd: launch.cwdReal,
      env: launch.env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderrTail = '';

    const onStderr = (chunk: Buffer) => {
      stderrTail = `${stderrTail}${String(chunk || '')}`.slice(-8_000);
    };

    container?.watch(proc);
    proc.stderr?.on('data', onStderr);

    const exit = observeExit(proc);

    /**
     * При заполнении сначала вытесняется завершённый вызов. Свежие завершения
     * сохраняются для поздних обновлений, а начатые вызовы держат свой контекст.
     */
    const saveToolCall = (id: string, context: MinimaxToolCallState) => {
      if (!id) {
        return;
      }

      toolCalls.delete(id);

      if (toolCalls.size >= TOOL_CALL_MEMORY_LIMIT) {
        let finished: string | undefined;

        for (const [key, call] of toolCalls) {
          if (call.finished) {
            finished = key;

            break;
          }
        }

        if (!finished && context.finished) {
          return;
        }

        const oldest = finished ?? toolCalls.keys().next().value;

        if (oldest !== undefined) {
          toolCalls.delete(oldest);
        }
      }

      toolCalls.set(id, context);
    };

    /**
     * Обновление может содержать только id и статус. Сохраняем поля прежнего
     * уведомления и признак запроса разрешения для проверки финала.
     */
    const rememberToolCall = (update: KimiUpdate) => {
      const id = String(update.toolCallId || '');
      const previous = toolCalls.get(id);
      const finished = update.status === 'completed' || update.status === 'failed';
      const context = {
        ...previous,
        kind: update.kind ?? previous?.kind,
        title: update.title ?? previous?.title,
        name: (update as { name?: unknown }).name ?? previous?.name,
        rawInput: update.rawInput ?? previous?.rawInput,
        finished: finished || previous?.finished,
      };

      saveToolCall(id, context);

      // У mcode запрос разрешения может иметь собственный id. После отказа приходит
      // failed с id инструмента, и только completed подтверждает успешное выполнение.
      if (silentCommandNoted || !bansActive || context.asked || update.status !== 'completed') {
        return;
      }

      if (minimaxPolicyDenial(null, commandPolicy, context)
        || minimaxUnparsedCommand(null, commandPolicy, context)) {
        silentCommandNoted = true;
        stepSink.emit({
          k: 'note',
          level: 'warn',
          label: 'commandPolicy',
          reasonCode: 'unrequested',
          name: 'MiniMax Code',
        });
      }
    };

    // Замер контекста приходит уведомлением сессии; пустые и чужие числа пропускаем,
    // чтобы кольцо не показало ложный расход.
    const applyUsage = (update: UsageUpdate) => {
      const used = Number(update.used);
      const size = Number(update.size);

      if (!Number.isSafeInteger(used) || used < 0 || !Number.isSafeInteger(size) || size <= 0) {
        return;
      }

      contextTokens = used;
      contextWindow = size;
      contextMeasured = true;
      emitProgress();
    };

    // Ответ копится до конца хода с потолком: агент может написать больше лимита,
    // и хвост заменяется явной пометкой сокращения.
    const appendReply = (text: string) => {
      if (!text) {
        return;
      }

      const next = `${reply}${text}`;

      replyTruncated ||= next.length > MAX_REPLY_CHARS;
      reply = next.slice(0, MAX_REPLY_CHARS);
    };

    const acp = createAcpClient(proc, {
      // Лента: уведомления сессии переводятся общим нормализатором ACP в шаги;
      // usage_update вместо шага обновляет кольцо контекста.
      onNotification(method, params) {
        if (method !== 'session/update') {
          return;
        }

        const notification = params as { update?: KimiUpdate & UsageUpdate } | null;
        const update = notification?.update;

        if (!update) {
          return;
        }

        if (update.sessionUpdate === 'usage_update') {
          applyUsage(update);

          return;
        }
        if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
          rememberToolCall(update);
        }
        if (update.sessionUpdate === 'agent_message_chunk') {
          appendReply(textOfContent(update.content));
        }
        if (TURN_STARTED_UPDATES.has(String(update.sessionUpdate))) {
          openTurnChannel();

          if (promptState === 'prompt_sent' && !stopped) {
            onActivity?.();
          }
        }

        stepSink.emitAll(normalizeStep(notification));
      },

      // Разрешения идут только через session/request_permission; неизвестный обратный
      // метод отклоняется ошибкой, рабочие инструменты не спрашиваются второй раз,
      // а запрещённая настройкой команда закрывается до показа человеку.
      async onReverseRequest(method, value) {
        if (method === 'grigdesk/minimax/work' && container?.relay) {
          return container.relay(value);
        }

        if (method !== 'session/request_permission') {
          throw new Error(`ACP reverse method не разрешён: ${method}`);
        }

        const params = value as MinimaxPermissionParams | null;

        // Размышление, за которым последовал спрос, уже в ленте: человек решает по нему.
        stepSink.emitAll(normalizeStep.flush());

        const toolCallId = String(params?.toolCall?.toolCallId || '');
        const previous = toolCalls.get(toolCallId);
        const call = params?.toolCall;
        const context = {
          ...previous,
          kind: call?.kind ?? previous?.kind,
          title: call?.title ?? previous?.title,
          name: call?.name ?? previous?.name,
          rawInput: call?.rawInput ?? previous?.rawInput,
          asked: true,
        };

        saveToolCall(toolCallId, context);

        if (isMinimaxWorkToolRequest(params, workNames)) {
          return selectMinimaxPermissionOutcome(params, { allow: true });
        }

        // Политика читает слитые данные запроса и уведомления: заголовок без команды
        // не должен пропускать запрет, а неразобранная форма закрывается fail-closed.
        const denial = minimaxPolicyDenial(params, commandPolicy, context);
        const unparsed = !denial && minimaxUnparsedCommand(params, commandPolicy, context);

        if (denial || unparsed) {
          stepSink.emit({
            k: 'note',
            level: 'warn',
            label: 'commandPolicy',
            reasonCode: denial || 'unparsed',
          });

          return selectMinimaxPermissionOutcome(params, { allow: false });
        }

        const presentation = minimaxPermissionPresentation(params, context);
        // Процесс работает на хосте. Даже обычная правка может касаться файла
        // вне проекта, а запрос команды может скрывать изменение нескольких путей.
        const requiresExplicitUser = presentation.isQuestion
          || !['read', 'search', 'think'].includes(presentation.input.kind);
        const answer = onPermission
          ? await onPermission({
              ...presentation,
              raw: params,
              requiresExplicitUser,
            })
          : { allow: false };

        return selectMinimaxPermissionOutcome(params, answer);
      },
    });

    let closing: ReturnType<typeof finishProcess> | undefined;

    const finish = (normalExit: boolean) => (
      closing ??= finishProcess(proc, exit.result, normalExit, signal)
    );

    // Отмена запускает завершение независимо от RPC, на котором сейчас ждёт ход.
    // Закрытие клиента после эскалации отклоняет все оставшиеся запросы.
    const abort = () => {
      if (stopped) {
        return;
      }

      stopped = true;

      if (currentSession) {
        try {
          acp.notify('session/cancel', { sessionId: currentSession });
        } catch { /* транспорт уже закрыт */ }
      }

      void finish(false).then(acp.close, acp.close);
    };

    shutdown = async () => {
      signal?.removeEventListener('abort', abort);
      acp.close();

      try {
        if (!await finish(false)) {
          log?.warn?.({}, 'MiniMax ACP: выход процесса после SIGKILL не подтверждён');
        }
      } finally {
        exit.dispose();
        proc.stderr?.off('data', onStderr);
        proc.stdin?.destroy();
        proc.stdout?.destroy();
        proc.stderr?.destroy();
      }
    };

    if (signal?.aborted) {
      abort();
    }

    signal?.addEventListener('abort', abort, { once: true });

    const initialized = assertMinimaxAgent(await initializeAcp(acp).catch((error: unknown) => {
      throw asTurnError(error);
    }), deps.factory);

    steerSupported = extensionMethodsOf(initialized).includes(MINIMAX_STEER_METHOD);

    if (!steerSupported) {
      onInTurnAvailability?.({ available: false, reason: 'unsupported' });
    }

    const resuming = Boolean(currentSession);
    const confirmNew = !resuming && Boolean(initialized.agentCapabilities?.sessionCapabilities?.resume);
    const modeId = sessionModeOf(permissionMode);

    // У mcode 0.8.8 session/new резервирует id в памяти процесса. Подключение к нему
    // через объявленный resume сохраняет сессию до привязки, даже если «Стоп» придёт
    // во время записи. MCP передаём один раз при окончательном подключении.
    const openSession = async (id: string) => {
      const opened = await acp.request(
        id ? 'session/resume' : 'session/new',
        {
          ...(id ? { sessionId: id } : {}),
          cwd: container?.cwd ?? launch.cwdReal,
          mcpServers: !id && confirmNew ? [] : sessionMcpServers,
        },
        SESSION_TIMEOUT_MS,
      ).catch((error: unknown) => {
        throw resuming ? asResumeError(error) : asTurnError(error);
      }) as MinimaxSessionInfo | null;
      const available = opened?.modes?.availableModes;
      const modes = (Array.isArray(available) ? available : [])
        .map((entry) => String((entry as { id?: unknown } | null)?.id || ''));

      if (modeId === MINIMAX_SESSION_MODE_PLAN && !modes.includes(modeId)) {
        throw Object.assign(
          new Error('Эта версия MiniMax Code не поддерживает режим «План».'),
          { code: 'minimax_mode_unavailable' },
        );
      }

      return { ...opened, modes };
    };
    let opened = await openSession(currentSession);

    if (!currentSession) {
      currentSession = typeof opened.sessionId === 'string' ? opened.sessionId.trim() : '';

      if (!currentSession) {
        throw new Error('MiniMax ACP не вернул sessionId');
      }
      if (confirmNew && !stopped) {
        opened = await openSession(currentSession);
      }
    }
    if (stopped) {
      throw stoppedError();
    }

    const setConfig = (configId: string, value: string) => acp.request(
      'session/set_config_option',
      {
        sessionId: currentSession,
        configId,
        value,
      },
      CONFIG_TIMEOUT_MS,
    );

    // Режим прав обязателен: без него ход не начинается, ведь иначе агент действовал бы
    // с чужой политикой подтверждений. «План» требует режима самой сессии.
    const permissions = await setConfig(MINIMAX_CONFIG_PERMISSION, permissionValueOf(permissionMode));

    if (deps.factory) {
      assertFactoryConfig(permissions);
    }

    if (opened.modes.includes(modeId)) {
      await acp.request(
        'session/set_mode',
        { sessionId: currentSession, modeId },
        CONFIG_TIMEOUT_MS,
      );
    }

    // Если агент не принял выбор, оставляем только подтверждённую модель той же подписки.
    // При потере ответа фактическое состояние сессии неизвестно, ход прерывается.
    const modelValue = resolveMinimaxModelOption(opened?.models?.availableModels, model);
    const previousModel = opened.models?.currentModelId;

    try {
      const configured = await setConfig(MINIMAX_CONFIG_MODEL, modelValue);
      const applied = appliedOption(configured, MINIMAX_CONFIG_MODEL);

      if (deps.factory) {
        assertFactoryConfig(configured, model);
        actualModel = model || '';
      } else if (applied === undefined) {
        // Пустой ответ сохраняет пометку «запрошено». И прежний, и запрошенный
        // варианты должны относиться к подписке, даже если CLI не применил смену.
        confirmedModel(previousModel);
      } else {
        actualModel = confirmedModel(applied);
      }
    } catch (error) {
      if (deps.factory || !(error instanceof AcpRpcError)) {
        throw error;
      }

      actualModel = confirmedModel(previousModel);
      log?.warn?.(
        { model: modelValue, reason: (error as Error)?.message },
        'MiniMax: не удалось настроить модель сессии',
      );
    }

    if (effort) {
      const configured = await setConfig(MINIMAX_CONFIG_EFFORT, String(effort)).catch((error: unknown) => {
        if (deps.factory) {
          throw error;
        }

        log?.warn?.({ effort, reason: (error as Error)?.message }, 'MiniMax: усилие не принято сессией');
      });

      if (deps.factory) {
        assertFactoryConfig(configured, model, effort);
      }
    }
    if (actualModel) {
      onRunMetadata?.({ actualModelId: actualModel, modelSource: 'session' });
    }

    if (steerSupported) {
      // Уточнение вводится в активный prompt расширением самого сервера; отказ сервера
      // означает «в ход ничего не добавлено», обрыв транспорта эффекта не подтверждает.
      port.deliver = async ({ messageId, text }) => {
        try {
          await acp.request(MINIMAX_STEER_METHOD, {
            sessionId: currentSession,
            text,
            clientRequestId: messageId,
          }, CONFIG_TIMEOUT_MS);

          return { ok: true as const, state: 'forwarded' as const };
        } catch (error) {
          const uncertain = !(error instanceof AcpRpcError);

          return {
            ok: false as const,
            code: 'in_turn_unavailable',
            message: uncertain
              ? 'Связь с MiniMax Code оборвалась во время уточнения.'
              : 'MiniMax Code не принимает уточнение в этом ходу.',
            uncertain,
          };
        }
      };
    }

    if (signal?.aborted) {
      abort();
    }
    if (stopped) {
      throw stoppedError();
    }

    // После всех обязательных настроек и до отправки текста чат закрепляет id за собой.
    // При отказе настройки или ранней остановке привязка остаётся пустой.
    if (!resuming) {
      await onSessionCreated?.(currentSession);
      boundSession = currentSession;

      if (stopped || signal?.aborted) {
        throw stoppedError();
      }
    }

    promptState = 'prompt_sent';

    const promptResult = await acp.request('session/prompt', {
      sessionId: currentSession,
      prompt: [{ type: 'text', text: String(message || '') }],
    }) as MinimaxPromptResult | null;

    promptState = 'post_prompt';
    stepSink.emitAll(normalizeStep.flush());

    // Сервис может заменить настроенную модель во время хода. Нужна именно пара
    // из метаданных, текст ответа не подтверждает выбор исполнителя.
    const turn = promptResult?._meta?.['minimax-code/turn'];
    const served = turn?.model;
    const responseModel = typeof served?.providerId === 'string' && served.providerId.trim()
      ? modelIdOf(served.modelId) : '';

    if (responseModel) {
      actualModel = responseModel;
      onRunMetadata?.({ actualModelId: actualModel, modelSource: 'response' });
    }

    if (promptResult?.stopReason === 'cancelled' || signal?.aborted) {
      stopped = true;
    }

    acp.close();

    const ended = await finish(!stopped);

    const steps = stepSink.steps;
    const emptyRun = !reply.trim() && steps.length === 0;

    if (stopped) {
      throw stoppedError();
    }
    if (deps.factory && (promptResult?.stopReason !== 'end_turn' || ended?.code !== 0
      || (served && (served.providerId !== MINIMAX_PROVIDER_ID || responseModel !== model)))) {
      throw Object.assign(new Error('MiniMax Code не подтвердил завершение хода на выбранной модели.'), {
        code: 'minimax_turn_incomplete',
      });
    }
    if (emptyRun && ended?.code && ended.code !== 0) {
      throw Object.assign(
        new Error(stderrTail.trim().slice(-800) || `MiniMax ACP завершился с кодом ${ended.code}`),
        { retryState: promptState },
      );
    }

    const usage = promptResult?.usage;
    const incomplete = turn?.usageIncomplete === true;
    const turnTokens = !incomplete && isProviderTurnTokens(usage)
      ? { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens }
      : null;

    emitProgress(usage?.outputTokens, incomplete);

    return {
      reply: `${reply.trim()}${replyTruncated ? REPLY_TRUNCATED_NOTE : ''}`,
      sessionId: currentSession,
      cost: null,
      steps,
      actualModel,
      ...(turnTokens ? { turnTokens } : {}),
      ...contextSnapshot(),
      emptyRun,
      retryState: promptState,
    };
  } catch (thrown) {
    if (stopped || signal?.aborted) {
      // Незавершённое размышление остаётся в ленте вместе с другими шагами.
      stepSink.emitAll(normalizeStep.flush());

      throw Object.assign(stoppedError(), { retryState: promptState });
    }

    const error = thrown as MinimaxTurnError;

    error.retryState ||= promptState;

    throw error;
  } finally {
    try {
      await shutdown?.();
    } finally {
      onInTurnAvailability?.({ available: false, reason: 'not_ready' });
      await container?.cleanup();
    }
  }
}
