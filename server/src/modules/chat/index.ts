import { isNewChatLabel } from '../../lib/chat/historyTitle.ts';
import { TrackerError } from '../../lib/trackers/contract.ts';
import type { TrackerFacade } from '../../lib/trackers/facade.ts';
import { resolveTaskTarget } from '../../lib/trackers/taskTarget.ts';
import {
  boardTaskContext, DISCUSSION_INSTRUCTIONS, isBoardTask,
} from '../../lib/trackers/taskDiscussion.ts';
import { isChatTaskTitlePlaceholder } from '../../../../shared/chat/chatTaskTitle.ts';
import { ChatCatalogPaging } from '../../lib/chat/catalogPaging.ts';
import { ChatCommandCatalogs } from '../../lib/chat/commandCatalog.ts';
import { reserveExecutorAccess } from '../../lib/accessProfiles/adapter.ts';
import type { HistoryPage } from '../../lib/chat/storage/contract.ts';
import { sendHistory } from '../../lib/chat/clientHistory.ts';

import { applyChatSpeed } from '../../lib/chat/speed.ts';
import { isChatSpeed } from '../../../../shared/chat/chatSpeed.ts';
import type { HelpService } from '../../lib/help/service.ts';
import { buildRouteAgentContext, ROUTE_AGENT_INSTRUCTIONS } from '../routes/routeAgentContext.ts';
import { routeAuthoringToken, routePermissionToken } from '../../lib/chat/routeAuthoringToken.ts';
import { withHelpHint } from '../../lib/chat/helpHint.ts';
import type { WebChatHead } from '../../../../shared/chat/chatListProjection.ts';
import { ChatProjectWorkspaces } from '../../lib/chat/projectWorkspaces.ts';
import { ChatArtifactRuns } from '../../lib/chat/artifactRuns.ts';
import { openChatMedia } from '../../lib/chat/media.ts';
import type { ChatAudioReader } from '../../lib/sound/audio.ts';
import { inspectResults, openResultFile, RESULT_PAGE_LIMIT } from '../../lib/chat/results.ts';
import { readVisualization } from '../../lib/chat/visualizations.ts';
import { StorageBudgetError } from '../../lib/storageBudget.ts';
import { isProjectDeleted, readProjectsMeta, readProjectRecord, projectRepos } from '../../lib/projects.ts';
import type { ProjectsService } from '../projects/service.ts';
import { projectDeletionError } from '../projects/errors.ts';
// Модуль chat — интерактивное обсуждение с CLI-агентом прямо из GrigDesk.
// Два режима:
//   • по задаче  — выбранный executor в worktree задачи, контекст через его sessionId;
//   • без задачи — свободный вопрос в выбранной рабочей папке.
// Интерактивные права реализованы Claude executor-ом через permission-prompt-tool
// (lib/chat/permission-mcp.js): запрос показывается всплывашкой в браузере.
import fp from 'fastify-plugin';

// Расширения Fastify нужны и при отдельном импорте модуля из веб-фикстуры.
// Импорты типов не регистрируют плагины: это по-прежнему делает серверное приложение.
import type {} from '@fastify/multipart';
import type {} from '@fastify/websocket';

import { promises as fs, createWriteStream, rmSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isRecord, recordOrEmpty } from '../../../../shared/lib/objects.ts';
import { BROWSER_DESCRIPTOR } from '../../../../shared/browser/browserTool.ts';

import {
  createWorkTools, getExecutor, withBrowserToolPolicy, withReadToolPolicy,
} from '../../lib/executors/index.ts';
import { resolveCatalogVisionModel } from '../../lib/chat/visionModel.ts';
import {
  chatMediaRoots, liveMediaPort, mediaWriteMode, turnMedia, type MediaPort,
} from '../../lib/executors/work-tools/media.ts';
import { chatVisionRoots } from '../../lib/chat/visionRoots.ts';
import { createChatBrowserOwnerSource } from '../../lib/chat/browserOwners.ts';
import type { BrowserService } from '../../lib/browser/browserService.ts';
import { ExecutorRuntimeError } from '../../lib/executors/errors.ts';
import { prepareChatNativeSettings } from '../../lib/executorSettings/launch.ts';
import { NativeSettingsError } from '../../lib/executorSettings/errors.ts';
import { createWorkIpc } from '../../lib/executors/workIpc.ts';
import { helperCommand } from '../../lib/runtimePaths.ts';
import { getModelsRegistry } from '../../lib/modelsRegistry.ts';
import { resolveRequestedEffort } from '../../lib/modelEffort.ts';
import {
  ChatHistoryError,
  ChatHistoryStore,
  companionLogicalIdentity,
  isChatId,
  needsChatWorkdirRecovery,
  normalizeCompanionTaskId,
  routeChatProfile,
  ROUTE_CHAT_PURPOSE,
} from '../../lib/chat/historyStore.ts';
import {
  clearedBeforeUpgrade, recoverTurnHistory, restoredWorkspace,
} from '../../lib/chat/legacyTurnHistory.ts';
import { ChatHistoryWriter } from '../../lib/chat/historyWriter.ts';
import type { TurnFinal, UsageSnapshot } from '../../lib/chat/historyWriter.ts';
import { ChatSessionBindingStore } from '../../lib/chat/sessionBindingStore.ts';
import { ChatTurnLocks } from '../../lib/chat/turnLocks.ts';
import { ChatTurnLedger, TURN_ID_RE } from '../../lib/chat/turnLedger.ts';
import { chatTurnErrorMessage } from '../../lib/chat/turnError.ts';
import { ChatInTurnLedger } from '../../lib/chat/inTurnLedger.ts';
import { LiveSteps } from '../../lib/chat/liveSteps.ts';
import { ChatAssistantPublisher } from '../../lib/chat/assistantPublisher.ts';
import type { StreamBlock } from '../../lib/chat/assistantPublisher.ts';
import { InTurnHistory } from '../../lib/chat/inTurnHistory.ts';
import { waitingIdentity } from '../../lib/chat/waitingIdentity.ts';
import { writeDurableFile } from '../../lib/durableFile.ts';
import { assertFreeReceipt, hasResult, readReceipt, receiptFiles } from '../../lib/chat/receiptFiles.ts';
import { InTurnMessages } from '../../lib/chat/inTurnMessages.ts';
import { ChatBackgroundRuns, visibleExtraDirs } from '../../lib/chat/backgroundRuns.ts';
import { ChatScheduledTurns } from '../../lib/chat/scheduledTurns.ts';
import type { ExecutorScheduleRun, ScheduleOwner } from '../../lib/chat/scheduledTurns.ts';
import { settingsFingerprint } from '../../lib/executorSettings/fingerprint.ts';
import { ChatLiveSessions, liveSessionEnabled } from '../../lib/chat/liveSessions.ts';
import { validateStructuredAnswers } from '../../lib/chat/structuredAnswers.ts';
import { createPermissionQueue } from '../../lib/chat/permissionQueue.ts';
import { mayRetryEmptyRun } from '../../lib/chat/retryContract.ts';
import {
  AUTO_CONTINUE_PROMPT,
  continueAfterFailures,
  createContinueGate,
  deliveryFailureView,
} from '../../lib/chat/autoContinue.ts';
import type { AutoContinueResult, ContinueSummary } from '../../lib/chat/autoContinue.ts';
import { AUTO_CONTINUE_DELAYS_MS, classifyTurnFailure } from '../../lib/chat/turnFailures.ts';
import { streamDiagnostics } from '../../lib/chat/streamDiagnostics.ts';
import type { StreamDiagnostics } from '../../lib/chat/streamDiagnostics.ts';
import { writeOperationalEvent } from '../../lib/operationalLog.ts';
import type { DiagnosticLoggingPolicy } from '../../lib/diagnosticLogging.ts';
import type { ContinuableKind } from '../../lib/chat/turnFailures.ts';
import {
  chatAttachmentsBlock,
  describeChatAttachment,
  openChatAttachment,
  resolveChatAttachment,
  resolveMessageAttachments,
  storeChatAttachment,
} from '../../lib/chat/attachments.ts';
import { isWithinChatImageRoot, readChatImage } from '../../lib/chat/chatImages.ts';
import { withChatImageHint } from '../../lib/chat/imageHint.ts';
import { withPluginDocsHint } from '../../lib/chat/pluginDocsHint.ts';
import type { PluginDocsEntry } from '../../lib/pluginDocs.ts';
import { autoDecision } from '../../lib/chat/autoApprove.ts';
import { normalizeContextCache } from '../../lib/chat/contextCache.ts';
import { normalizeContextUsage } from '../../../../shared/chat/chatContextUsage.ts';
import type { ChatContextUsage } from '../../../../shared/chat/chatContextUsage.ts';
import { chatFilterQueryError } from '../../../../shared/chat/chatPaging.ts';

import type { ChatRunSnapshot } from '../../../../shared/chat/chatRun.ts';
import { MAX_CHAT_STEPS, pushChatStep } from '../../lib/chat/streamSteps.ts';
import {
  IN_TURN_ATTACHMENT_LIMIT,
  IN_TURN_ID_RE,
  IN_TURN_PROTOCOL,
  IN_TURN_PAGE_LIMIT,
  parseInTurnCapability,
  utf8Bytes,
} from '../../../../shared/chat/chatInTurnContracts.ts';
import type {
  InTurnAssistantBlock,
  InTurnAssistantEvent,
  InTurnPort,
  InTurnReceiptEvent,
  InTurnUnavailableReason,
} from '../../../../shared/chat/chatInTurnContracts.ts';
import {
  contextPrefix,
  normalizeUiContext,
  pageHint,
} from '../../lib/chat/uiContext.ts';
import { DISCUSSION_SECTION_TITLE, stripDiscussionSection } from '../../lib/telegram/discussion.ts';
import {
  normalizeModelRef,
  resolveLegacyModel,
  resolveModelRef,
  sameModelRef,
} from '../../lib/chat/modelRef.ts';
import { createChatTitles } from '../../lib/chat/titleGeneration.ts';
import { normalizeChatWorkdir, sameChatWorkdir } from '../../../../shared/chat/chatWorkdir.ts';
import {
  newChatHome,
  projectRepoWorktrees, resolveChatWorkdir, resolveWorkdirCapability, resolveWorkdirSource, ChatWorkdirError,
} from '../../lib/chat/workdir.ts';
import type { ResolvedWorkdir } from '../../lib/chat/workdir.ts';
import type { TurnWorkspace } from '../../lib/chat/workdirMemory.ts';
import {
  ChatWorkdirTransitions, EMPTY_WORKDIR_MEMORY, workdirTaskId,
} from '../../lib/chat/workdirTransition.ts';
import { PROFILE_RE, listProjects } from '../../lib/profiles.ts';
import { normalizeSpeechSettings, speechSettingsRevision } from '../../lib/speechSettings.ts';
import { selectedDriver, speechRegistry } from '../../lib/speech/driverCatalog.ts';
import {
  SPEECH_STREAM_AUDIO,
  SPEECH_STREAM_PROTOCOL_VERSION,
} from '../../lib/speech/streamProcess.ts';

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { RawData } from 'ws';
import type { GrigDeskConfig } from '../../config.ts';
import type { FactoryStateAdapter } from '../../adapters/factoryState.ts';
import type { DocumentReader } from '../../lib/documents/reader.ts';
import type { SseBus } from '../../lib/fastifyDecorations.ts';
import type { ClaudeAuthStore } from '../../lib/claudeAuthStore.ts';
import type { StoredChat, ChatMeta } from '../../lib/chat/historyStore.ts';
import type { ModelRef, ModelRegistry, RegistryModel } from '../../lib/chat/modelRef.ts';
import type { BindingIdentity, BindingRecord } from '../../lib/chat/sessionBindingStore.ts';
import type { TurnEntry } from '../../lib/chat/turnLedger.ts';
import type { ContextCache } from '../../lib/chat/contextCache.ts';
import type { ChatStep } from '../../lib/chat/streamSteps.ts';
import type { UiContext } from '../../lib/chat/uiContext.ts';
import type { LiveExecutor } from '../../lib/chat/liveSessions.ts';
import type { PermissionQueue } from '../../lib/chat/permissionQueue.ts';
import type { StructuredQuestion, StructuredAnswer } from '../../lib/chat/structuredAnswers.ts';
import type { WorkIpc, WorkToolsPort } from '../../lib/executors/workIpc.ts';
import type { ExecutorAdapter, ExecutorRunInput, ExecutorRunResult } from '../../lib/executors/index.ts';
import { isChatModeSelection } from '../../../../shared/chat/chatPermissionModes.ts';
import { PERMISSION_WAIT_MS } from '../../lib/chat/permissionQueue.ts';
import type { SshBroker, BrokerScope, BrokerInput } from '../../lib/ssh/broker.ts';
import type { DbChatPort } from '../../lib/db/chatAccess.ts';
import type { DbBroker, DbBrokerScope, DbBrokerInput } from '../../lib/db/broker.ts';
import type { SpeechRuntime } from '../../lib/speech/runtime.ts';

// HTTP-контракт чата: авторитетные model/session данные проверяются по durable истории.
interface ChatTurnInput {
  id?: string | null;
  message?: string;
  model?: string;
  modelRef?: unknown;
  effort?: string;
  mode?: string;
  modeSelection?: unknown;
  sessionId?: string | null;
  context?: unknown;
  attachments?: Array<{ file?: unknown; name?: unknown }>;
  chatKey?: string;
  requestTitle?: boolean;
  provisionalTitle?: string;
  sentAt?: number;
  compact?: boolean;
  workdir?: unknown;
  workspaceKey?: string;
  slashCommand?: unknown;
  userCommand?: string;
  // Устойчивый id отправки из окна: с ним ход принимается коротко и исполняется без
  // HTTP-соединения, а повтор с тем же id не запускает исполнителя второй раз.
  turnId?: unknown;
}

interface AnswerInput {
  key?: string;
  header?: string;
  question?: string;
  selected?: string[];
  text?: string;
  value?: unknown;
}

interface PermissionInput extends Record<string, unknown> {
  command?: unknown;
  description?: unknown;
  kind?: unknown;
  questions?: StructuredQuestion[];
  prompt?: string;
  source?: string;
  structured?: boolean;
  actions?: string[];
}

interface ChatBody extends ChatTurnInput, ChatMeta {
  expected?: { runId?: unknown; queued?: unknown };
  expectedVersion?: unknown;
  tool_name?: string;
  input?: PermissionInput;
  action?: string;
  answers?: AnswerInput[];
  comment?: unknown;
  allow?: boolean;
  remember?: boolean;
  choice?: unknown;
  purpose?: unknown;
  profile?: unknown;
  taskId?: unknown;
  origin?: unknown;
  candidate?: { taskId?: unknown; workdir?: unknown; };
  operationId?: string;
  expectedRevision?: number;
  verifyOptions?: boolean;
  nextOptions?: unknown;
  requireIdle?: boolean;
  expectedWorkspaceKey?: string;
  transfer?: string;
  sessions?: StoredChat[];
  archived?: StoredChat[] | boolean;
  chat?: StoredChat;
  reuseSteps?: unknown;
  known?: Record<string, unknown>;
  onlyKnown?: boolean;
  top?: {
    archived?: boolean;
    q?: string;
    unread?: string;
    waiting?: string;
    working?: string;
    task?: string;
    provider?: string;
    fresh?: string;
    project?: string;
  };
  window?: unknown;
  clearHistory?: boolean;
  patch?: Record<string, unknown>;
  readReplyKey?: unknown;
  loadedIds?: unknown;
  knownIds?: unknown;
  deliveryIds?: unknown;
}

type ChatRoute = {
  Body: ChatBody;
  Params: Record<string, string>;
  Querystring: Record<string, string | undefined>;
};
type ChatRequest = FastifyRequest<ChatRoute>;

// Интерактивный канал дополняет общую очередь полями самой карточки вопроса.
interface InteractionPresentation {
  blocking?: boolean;
  isQuestion?: boolean;
  actions?: string[];
  questions?: StructuredQuestion[];
  prompt?: unknown;
  source?: unknown;
  structured?: boolean;
  input?: PermissionInput;
  tool?: string;
  acceptsComment?: boolean;
  acceptsText?: boolean;
  structuredAnswers?: boolean;
  canRemember?: boolean;
  requiresExplicitUser?: boolean;
  signal?: AbortSignal;
}

interface InteractionDecision {
  allow?: boolean;
  action?: string;
  error?: string;
  outcome?: { outcome: string };
  behavior?: string;
  message?: string;
  answers?: StructuredAnswer[];
  rawAnswers?: AnswerInput[];
  selected?: string[];
  text?: string;
  comment?: string;
  remember?: boolean;
  choice?: string;
  updatedInput?: PermissionInput;
}

interface PendingInteraction {
  dbReview?: boolean;
  origin?: string;
  chatKey?: string;
  at: number;
  direct?: boolean;
  provider?: string;
  isQuestion?: boolean;
  tool?: string;
  input?: PermissionInput;
  presentation?: Record<string, unknown>;
  acceptsComment?: boolean;
  acceptsText?: boolean;
  structuredAnswers?: boolean;
  canRemember?: boolean;
  cleanup?: (() => void) | null;
  resolve: (value: InteractionDecision) => void;
}

type InteractionQueue = Omit<PermissionQueue, 'entries'> & {
  entries: Map<string, PendingInteraction>;
};

// Порт исполнителя в объёме одного интерактивного хода. Каталоги остаются unknown
// до проверки массива, а модели и ответы несут только поля, которые читает модуль.
interface ChatExecutor {
  chatAccess?: ExecutorAdapter['chatAccess'];
  acceptsSystemInstructions?: boolean;
  chatSpeed?: ExecutorAdapter['chatSpeed'];
  id: string;
  bin?: ExecutorAdapter['bin'];
  nativeSettings?: ExecutorAdapter['nativeSettings'];
  prepareRuntime?: ExecutorAdapter['prepareRuntime'];
  runtimeProfileFingerprint?: ExecutorAdapter['runtimeProfileFingerprint'];
  workToolPolicy?: ExecutorAdapter['workToolPolicy'];
  mediaAccess?: ExecutorAdapter['mediaAccess'];
  // Канал ввода в активный ход объявляет сам адаптер; отсутствие — честное «не умею».
  inTurnInput?: ExecutorAdapter['inTurnInput'];
  // Одноразовый вход нужен vision-инструменту и подсказке [Вложения].
  untrustedInput?: ExecutorAdapter['untrustedInput'];
  runUntrusted?: ExecutorAdapter['runUntrusted'];
  scheduledTurnsEnabled?: ExecutorAdapter['scheduledTurnsEnabled'];
  workToolsTransport?: string;
  autoCompactEnv?: string;
  retryContract?: string;
  // Таблицу видов сбоя объявляет адаптер; отсутствие — работают общие признаки.
  turnFailureRules?: ExecutorAdapter['turnFailureRules'];
  modes?: ExecutorAdapter['modes'];
  normalizePermissionMode?: ExecutorAdapter['normalizePermissionMode'];
  commands?: (config: GrigDeskConfig) => Promise<Array<{
    cmd: string;
    run?: string;
    kind?: 'skill';
    userMessage?: boolean;
  }>>;
  run: NonNullable<ExecutorAdapter['run']>;
  sessionBinding?: ExecutorAdapter['sessionBinding'];
  session?: LiveExecutor['session'] & { mode?: string };
  compaction?: { kind: string; message?: string };
  workdir?: ExecutorAdapter['workdir'];
  writeAdditionalFolders?: ExecutorAdapter['writeAdditionalFolders'];
  validateWorkdir?: ExecutorAdapter['validateWorkdir'];
  imageRoots?: ExecutorAdapter['imageRoots'];
}

interface ExecutorTurnOptions extends ExecutorRunInput {
  config: GrigDeskConfig;
  model: string;
  extraDirs?: string[];
  sessionId?: string | null;
  onSessionCreated?: (sessionId: string) => Promise<void>;
  onPermission: (presentation: InteractionPresentation) => InteractionDecision | Promise<InteractionDecision>;
  onProgress?: (tokens: number, info?: Record<string, unknown>) => void;
  onStep?: (step: ChatStep) => void;
}

interface ChatPrefs extends Record<string, unknown> {
  projects?: Record<string, unknown>;
  speech?: Record<string, unknown>;
  providerSettings?: Record<string, Record<string, unknown>>;
}

interface ChatModuleOptions {
  connectAudio?: (reader: ChatAudioReader) => void;
  tracker?: TrackerFacade;
  help?: HelpService;
  projectsService?: Pick<ProjectsService, 'withReferences' | 'registerDeletionCleanup'>;
  config: GrigDeskConfig;
  artifactRuns?: ChatArtifactRuns | null;
  factoryState: Pick<FactoryStateAdapter,
    'readRegistry' | 'readTrustedAttempt' | 'readEnv' | 'verifyTrustedEnvironment'>;
  claudeAuth?: Pick<ClaudeAuthStore, 'env'>;
  internalToken?: string;
  prefs: { read: () => ChatPrefs; readStored?: () => ChatPrefs };
  speechRuntime?: SpeechRuntime;
  sshBroker?: SshBroker;
  dbBroker?: DbBroker;
  dbChatAccess?: DbChatPort;
  browser?: BrowserService;
  permissionQueue?: PermissionQueue;
  speechStreamStartTimeoutMs?: number;
  modelsRegistry?: (config: GrigDeskConfig) => Promise<ModelRegistry>;
  executorResolver?: (provider: string) => Promise<ExecutorAdapter | null>;
  taskExists?: (taskId: string) => Promise<boolean>;
  // Бюджеты слива на остановке: сколько ждать естественного конца хода и сколько —
  // после прерывания. Подменяются в тестах.
  backgroundStopGraceMs?: number;
  shutdownGraceMs?: number;
  shutdownInterruptMs?: number;
  // Просмотрщик документов: чат объявляет ему свои папки областью `chat:<id>`.
  documentReader?: Pick<DocumentReader, 'addScopeProvider'>;
  // Паузы автопродолжения: боевые берутся из реестра, тесты подставляют короткие,
  // чтобы не ждать реальные минуты.
  autoContinueDelaysMs?: Partial<Record<ContinuableKind, readonly number[]>>;
  // Включённая диагностика добавляет к обычному исходу хода запись причины сбоя.
  diagnosticLogging?: Pick<DiagnosticLoggingPolicy, 'enabled'>;
}

interface ModelTarget {
  ok: true;
  record: StoredChat | null;
  provider: string;
  model: string;
  modelInfo: RegistryModel & { efforts?: string[] };
}

interface TargetFailure {
  ok: false;
  error: string;
  message: string;
  statusCode?: number;
}

interface RunTarget extends ModelTarget {
  workspace?: ResolvedWorkdir;
  binding: BindingRecord | null;
  sessionId: string | null;
}

interface CompanionPreflight {
  ok: true;
  record: StoredChat | null;
}

interface RunningTurn extends ChatContextUsage {
  snapshot: ChatRunSnapshot;
  startedAt: number;
  // Расход ВЫВОДА текущего хода в токенах (0 — исполнитель его не публикует) и признак
  // того, что число получено оценкой, а не замером.
  tokens: number;
  tokensIsEstimate?: boolean;
  steps: ChatStep[];
  historySteps?: LiveSteps;
  historyFailure?: () => void;
  protectArtifactLinks?: (text: string) => void;
  media?: MediaPort['invoke'];
  historyClearId?: string;
  ac: AbortController;
  compact: boolean;
  workToolScopeKey: string;
  contextCache?: ContextCache;
  onPermission?: ExecutorTurnOptions['onPermission'];
  // Остановка сервера: id сессии, известный с первого события хода; обещание конца
  // хода; причина прерывания и запись хода «на память», если он не закончился сам.
  sessionId?: string | null;
  finished: Promise<void>;
  finish: () => void;
  interruptedBy?: 'server_shutdown';
  stopRequestedBy?: TurnStopSource;
  abandon?: () => Promise<void>;
  // Id принятого хода: окно после F5 узнаёт по нему своё сообщение в работе.
  turnId?: string;
  // Идентификатор конкретного исполнения: уточнения адресуются ему, а не «чату вообще».
  runId: string;
}

type TurnStopSource = 'user_stop' | 'session_closed' | 'server_shutdown';

/**
 * Фиксируем пару из разрешённой цели запуска до изменения настроек чата.
 * Саму цель с записью чата, путями и данными сессии в журнал не переносим.
 */
function turnModelRef({ provider, model }: ModelTarget): ModelRef {
  return { provider, model };
}

/**
 * Первый запрос остановки определяет её источник. Он попадает в журнал и в том случае,
 * когда исполнитель не вернул итог и сервер не дошёл до завершения хода.
 */
function requestRunStop(run: RunningTurn, source: TurnStopSource): void {
  if (!run.stopRequestedBy) {
    run.stopRequestedBy = source;
    writeOperationalEvent('chat.turn.stop_requested', 30, {
      provider: run.snapshot.providerId,
      startedAt: run.startedAt,
      source,
    });
  }

  run.ac.abort();
}

/**
 * До регистрации запуска нет активного хода. Отказ всё равно имеет собственный итог
 * с этапом, на котором сервер отказался обращаться к исполнителю.
 */
function logTurnPreparationFailure(
  provider: string,
  phase: 'access' | 'preparation' | 'runtime' | 'native_settings' | 'session_profile',
): void {
  writeOperationalEvent('chat.turn.end', 40, {
    provider,
    outcome: 'failed',
    phase,
  });
}

// Код сбоя — контрактное значение адаптера, а не текст ошибки. Допускаем только
// буквенно-цифровой вид с точкой, двоеточием, дефисом и подчёркиванием.
const TURN_FAILURE_CODE_RE = /^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/u;

/**
 * Код сбоя для журнала: посторонняя строка из сообщения не должна попасть в поле.
 * Отсутствие или неподходящий вид дают `unknown`, а не выдуманный код.
 */
function safeTurnFailureCode(value: unknown): string {
  return typeof value === 'string' && TURN_FAILURE_CODE_RE.test(value) ? value : 'unknown';
}

/**
 * Причина сбоя хода пишется один раз, в момент завершения хода и только при включённой
 * диагностике. Поля контрактные: исполнитель, модель, исходный код ошибки и начало хода
 * для сопоставления с chat.turn.end. Текст ошибки и данные разговора сюда не попадают.
 */
function logTurnFailure({
  provider, model, code, startedAt, stream,
}: {
  provider: string;
  model: string;
  code: string;
  startedAt: number;
  stream?: StreamDiagnostics;
}): void {
  writeOperationalEvent('chat.turn.failure', 40, {
    provider,
    model,
    code,
    startedAt,
    ...stream,
  });
}

class ChatFinalWriteError extends Error {}

// Сервер сохраняет итог в ленте при любом транспорте. Синхронному запуску
// также отвечает по HTTP, пока сокет жив.
interface TurnChannel {
  turnId: string;
  // Появляется только при регистрации исполнения; подготовка может завершиться раньше.
  runId?: string;
  // Некому вернуть итог по HTTP: он доступен через серверную ленту.
  detached: () => boolean;
  // Записать итог в ленту и обновить журнал приёма.
  park: (result: Record<string, unknown>, workdir?: TurnWorkspace) => Promise<void>;
  // Отказ или ошибка: у принятого хода итог сохраняется в ленте.
  refuse: (status: number, body: Record<string, unknown>) => unknown;
  // Событие нормального завершения принятого хода ждёт освобождения его резерва.
  done: (data: Record<string, unknown>) => void;
  // Что вернуть обработчику после парковки итога: синхронному запуску — reply.
  settled: () => unknown;
}

// Проверки хода до очереди прошли: цель исполнения, UI-контекст и ключи очереди.
interface PreparedTurn {
  ok: true;
  target: RunTarget;
  context: UiContext | null;
  attachments: NonNullable<Awaited<ReturnType<typeof resolveMessageAttachments>>>;
  scope: {
    chatKey: string;
    provider: string;
    sessionId: string | null;
  };
}

// Полностью разрешённый вход после очереди; служебная выжимка может задать другую папку.
type ChatTurnExecutionInput = ChatTurnInput & {
  model: string;
  target: RunTarget;
  summaryWorkspace?: ResolvedWorkdir;
  scheduledOwner?: ScheduleOwner;
  queued: boolean;
  context: UiContext | null;
};

interface TurnReply {
  status: number;
  body: Record<string, unknown>;
}

interface ChatHead {
  at?: number;
  title: string;
  taskId: string | null;
}

interface ChatFailure extends Record<string, unknown> {
  message?: string;
  code?: string;
  steps?: ChatStep[];
  sessionId?: string;
  contextTokens?: number;
}

interface SpeechStreamStart {
  type: 'start';
  sessionId: string;
  revision: string;
}

const SPEECH_STREAM_START_MAX_BYTES = 4 * 1024;
const SPEECH_STREAM_START_TIMEOUT_MS = 10_000;
// Слив на остановке: короткое окно закончить ход самому, потом прерывание как «стоп».
// Сумма обязана укладываться в бюджет остановки (config.shutdownTimeoutMs) с запасом на
// закрытие процессов исполнителей.
const SHUTDOWN_GRACE_MS = 5_000;
const SHUTDOWN_INTERRUPT_MS = 10_000;
const SHUTDOWN_CUT_REPLY = '⏹ Ход прерван перезапуском сервера — память сессии сохранена.';
// Итог принятого хода, который остановка сервера застала ещё в очереди чата.
const QUEUED_CUT_REPLY = 'Сервер перезапускается — сообщение не выполнено.'
  + ' Отправь его ещё раз, когда он вернётся.';
// Итоги ходов, которые прошлый процесс принял, но не довёл до конца (падение без слива).
const CRASH_RUNNING_REPLY = 'Сервер GrigDesk остановился до завершения хода. Итоговый ответ недоступен.';
const CRASH_QUEUED_REPLY = 'Сообщение не выполнено: сервер GrigDesk перезапустился до начала хода.'
  + ' Отправь его ещё раз.';
const SPEECH_STREAM_SESSION_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SPEECH_STREAM_PUBLIC_ERRORS: Readonly<Record<string, string>> = Object.freeze({
  speech_model_missing: 'Локальная модель речи не установлена.',
  speech_unavailable: 'Локальное распознавание сейчас недоступно.',
  speech_stream_busy: 'Сейчас уже выполняется слишком много локальных диктовок.',
  speech_stream_protocol: 'Поток речи нарушил протокол.',
  speech_stream_too_long: 'Достигнут предел длительности диктовки.',
  speech_stream_backpressure: 'Распознавание не успевает за диктовкой.',
  speech_stream_timeout: 'Не удалось завершить распознавание вовремя.',
  stale_speech_settings: 'Настройки речи изменились — начни диктовку заново.',
});

/** Multipart допускает массивы и файлы: только одиночное текстовое поле несёт value. */
function multipartValue(value: unknown): unknown {
  return (value as { value?: unknown } | null | undefined)?.value;
}

function normalizeExecutorContextCache<T>(out: T): T {
  if (!isRecord(out) || !Object.hasOwn(out, 'contextCache')) return out;
  const contextCache = normalizeContextCache(out.contextCache);

  if (contextCache || out.contextCache === null) {
    return { ...out, contextCache };
  }
  const clean = { ...out };
  delete clean.contextCache;
  return clean;
}

function hasExactKeys(value: unknown, expected: readonly string[]): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value).sort();
  const keys = [...expected].sort();
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

function sameSpeechStreamAudio(value: unknown) {
  return hasExactKeys(value, ['encoding', 'sampleRate', 'channels', 'frameSamples'])
    && value.encoding === SPEECH_STREAM_AUDIO.encoding
    && value.sampleRate === SPEECH_STREAM_AUDIO.sampleRate
    && value.channels === SPEECH_STREAM_AUDIO.channels
    && value.frameSamples === SPEECH_STREAM_AUDIO.frameSamples;
}

/** WebSocket с cookie принимаем только со строгого origin самого GrigDesk. */
export function speechStreamOriginMatches(request: {
  headers?: Record<string, unknown>;
  host?: string;
  protocol?: string;
}) {
  const rawOrigin = request?.headers?.origin;
  const host = request?.host || request?.headers?.host;
  if (typeof rawOrigin !== 'string' || !rawOrigin || typeof host !== 'string' || !host) return false;
  try {
    const origin = new URL(rawOrigin);
    const expected = new URL(`${request.protocol}://${host}`);
    // Header Origin не содержит path/query/credentials. Сравнение только `.origin`
    // приняло бы искусственный `https://grigdesk/evil`, что уже не является exact form.
    return rawOrigin === origin.origin && origin.origin === expected.origin;
  } catch {
    return false;
  }
}

function parseSpeechStreamStart(raw: Buffer): SpeechStreamStart | null {
  if (raw.length > SPEECH_STREAM_START_MAX_BYTES) return null;
  let message;
  try { message = JSON.parse(raw.toString('utf8')); } catch { return null; }
  if (!hasExactKeys(message, ['type', 'protocolVersion', 'sessionId', 'revision', 'audio'])) return null;
  if (message.type !== 'start' || message.protocolVersion !== SPEECH_STREAM_PROTOCOL_VERSION) return null;
  if (typeof message.sessionId !== 'string' || !SPEECH_STREAM_SESSION_RE.test(message.sessionId)) return null;
  if (typeof message.revision !== 'string' || !message.revision || message.revision.length > 128) return null;
  if (!sameSpeechStreamAudio(message.audio)) return null;
  return message as typeof message & SpeechStreamStart;
}

function parseSpeechStreamControl(raw: Buffer): { type: 'cancel' } | { type: 'stop'; seq: number } | null {
  if (raw.length > SPEECH_STREAM_START_MAX_BYTES) return null;
  let message;
  try { message = JSON.parse(raw.toString('utf8')); } catch { return null; }
  if (hasExactKeys(message, ['type']) && message.type === 'cancel') return message as { type: 'cancel' };
  if (hasExactKeys(message, ['type', 'seq'])
    && message.type === 'stop'
    && Number.isSafeInteger(message.seq)
    && typeof message.seq === 'number'
    && message.seq >= 0
    && message.seq <= 0xffffffff) return message as { type: 'stop'; seq: number };
  return null;
}

// Заказ выжимки для исполнителей без родного компакта (см. compaction в lib/executors).
// Просим ИМЕННО рабочее состояние, а не пересказ реплик: выжимка станет первым сообщением
// новой сессии, и агент должен продолжить работу, а не заново выяснять, что происходит.
const SUMMARY_PROMPT = `Сожми наш разговор в рабочую выжимку, чтобы продолжить его в новой сессии с чистым контекстом.
Верни ТОЛЬКО текст выжимки, без вступлений и без вопросов. Обязательно сохрани:
— задачу, которую решаем, и текущее состояние;
— уже принятые решения и причины, по которым они приняты;
— файлы и места в коде, которых касались (с путями);
— что уже сделано и что осталось;
— договорённости и ограничения, о которых просил человек.`;

/**
 * Получатель owned позволяет снять блокировку даже при сбое регистрации.
 * Восстановление журналов и запуск фоновых задач требуют владения папкой.
 */
async function registerChat(
  instance: FastifyInstance, opts: ChatModuleOptions, owned: (history: ChatHistoryStore) => void,
) {
  const fastify = instance as FastifyInstance & { sse: SseBus };
  const {
    factoryState, config, claudeAuth, internalToken, prefs, speechRuntime,
  } = opts;
  // Папка артефактов общая для всех разговоров. Частичная конфигурация (тесты, служебные
  // сборки модуля) её не задаёт — тогда ход идёт без неё, как до появления папки.
  const artifactsDir = config.artifactsDir ? path.resolve(config.artifactsDir) : '';
  const artifactsDirs = artifactsDir ? [artifactsDir] : [];
  const canRegisterRuns = artifactsDir && config.dataStateDir && process.platform === 'linux';
  const artifactRuns = opts.artifactRuns ?? (canRegisterRuns
    ? new ChatArtifactRuns(path.join(config.dataStateDir, 'chat-artifact-runs'), artifactsDir)
    : null);
  const sshBroker = opts.sshBroker || fastify.sshBroker as SshBroker | null || null;
  const dbBroker = opts.dbBroker || fastify.dbBroker as DbBroker | null || null;
  const permissionQueue = (opts.permissionQueue || createPermissionQueue()) as InteractionQueue;
  const workIpcs = new Map<string, WorkIpc>();
  const speechStreamStartTimeoutMs = Number.isInteger(opts.speechStreamStartTimeoutMs)
    && opts.speechStreamStartTimeoutMs! > 0
    ? opts.speechStreamStartTimeoutMs!
    : SPEECH_STREAM_START_TIMEOUT_MS;
  const modelsRegistry = opts.modelsRegistry || ((cfg) => getModelsRegistry(cfg));
  const executorResolver = (opts.executorResolver || getExecutor) as (
    provider: string,
  ) => Promise<ChatExecutor | null>;
  const taskExistsResolver = typeof opts.taskExists === 'function'
    ? opts.taskExists
    : async (taskId: string) => {
      if (typeof factoryState?.readRegistry !== 'function') return false;
      try { await factoryState.readRegistry(taskId); return true; }
      catch { return false; }
    };
  // Несколько вкладок могут одновременно запросить одну логическую идентичность. Проверка задачи
  // способна обратиться к живому трекеру, поэтому объединяем только текущую проверку без устаревающего кэша.
  const taskVerificationJobs = new Map<string, Promise<boolean>>();

  /**
   * Источник корней рабочего разговора берётся только из trusted attempt ledger.
   * Каталог сохраняет прежний выбор для неизвестного ID; tombstone нужен историческому scope.
   */
  async function trustedWorkspaceProject(taskId: string | null | undefined) {
    if (!taskId || typeof factoryState?.readTrustedAttempt !== 'function') {
      return null;
    }
    try {
      const registry = typeof factoryState.readRegistry === 'function'
        ? (await factoryState.readRegistry(taskId))?.registry
        : undefined;
      const attempt = await factoryState.readTrustedAttempt(taskId, registry);
      const projectId = String(attempt?.profile || '');
      if (!PROFILE_RE.test(projectId)) {
        return null;
      }

      return isProjectDeleted(prefs, projectId)
        || (await listProjects(config, prefs, 'all')).includes(projectId)
        ? projectId : null;
    } catch {
      return null;
    }
  }

  /**
   * Свободный чат использует проект из сохранённого сервером выбора рабочей области.
   * Задача сохраняет trusted scope без fallback; удалённые проекты не получают инструменты.
   */
  async function trustedWorkProject(taskId: string | null | undefined, storedWorkdir?: unknown) {
    const workdir = normalizeChatWorkdir(storedWorkdir);
    const id = taskId
      ? await trustedWorkspaceProject(taskId)
      : workdir?.kind === 'project' ? workdir.projectId : null;

    return id && (await listProjects(config, prefs, 'all')).includes(id) ? id : null;
  }

  /** Один UDS живёт вместе с chat scope и переиспользуется живым CLI-процессом. */
  async function ensureWorkIpc(scopeKey: string, workToolsValue: WorkToolsPort) {
    const current = workIpcs.get(scopeKey);
    if (current) {
      return current;
    }
    const ipc = await createWorkIpc({ workTools: workToolsValue });
    workIpcs.set(scopeKey, ipc);
    return ipc;
  }

  fastify.addHook('onClose', async () => {
    const values = [...workIpcs.values()];
    workIpcs.clear();
    await Promise.all(values.map((ipc) => ipc.close().catch(() => {})));
  });

  async function companionTaskExists(taskId: string | null) {
    if (taskId == null) return true;
    const key = String(taskId);
    if (taskVerificationJobs.has(key)) return taskVerificationJobs.get(key);
    const job = Promise.resolve()
      .then(() => taskExistsResolver(key))
      .then((exists) => exists === true, () => false);
    taskVerificationJobs.set(key, job);
    job.finally(() => {
      if (taskVerificationJobs.get(key) === job) taskVerificationJobs.delete(key);
    });
    return job;
  }

  // История является server-owned источником surface/modelRef. Binding лежит отдельно:
  // никакой PUT чата не может назначить Kimi resume id или его generation.
  const history = new ChatHistoryStore({
    chatsDir: config.chatsDir,
    legacyPath: config.chatStoreLegacyPath,
    catalogTaskProject: trustedWorkspaceProject,
    log: fastify.log,
    registryProvider: () => modelsRegistry(config),
    defaultSurface: 'chats',
    isProjectDeleted: (id) => isProjectDeleted(prefs, id),
    guardNewChat: (commit, record) => {
      const operation = async () => {
        // Создание истории проверяет только явно записываемую ссылку на проект.
        // Стенд и доверенный профиль задачи разрешаются при работе с её файлами.
        const workdir = normalizeChatWorkdir(record?.workdir);

        if (workdir?.kind === 'project' && isProjectDeleted(prefs, workdir.projectId)) {
          throw new ChatHistoryError('workdir_unknown_project', 'Регистрация проекта удалена.');
        }

        return commit();
      };

      return opts.projectsService ? opts.projectsService.withReferences(operation) : operation();
    },
  });

  await history.open(true);
  owned(history);
  fastify.addHook('onClose', async () => history.closeCatalog());

  if (artifactRuns) {
    // Названия берём из текущего каталога лишь для ручного просмотра.
    // В реестре запуска остаётся прежняя обезличенная привязка к чату.
    artifactRuns.chatCatalog = () => history.webCatalog();
  }

  const projectWorkspaces = new ChatProjectWorkspaces(config.chatsDir);
  const chatBrowserOwners = createChatBrowserOwnerSource({ history, trustedProject: trustedWorkProject });
  const removeBrowserOwners = opts.browser?.owners.register('chat', chatBrowserOwners);
  const storeBroadcasts = new Map<string, { origin: string }>();

  /**
   * Рассылка изменения чата всем окнам вместе со свежей шапкой: получателю не нужен
   * отдельный GET head, чтобы поправить строку списка или метку непрочитанного.
   * Писатель передаёт шапку опубликованной версии. Для других источников
   * читается только изменённая карточка. Более новый вызов или удаление
   * отменяют старую рассылку, чтобы задержанное чтение не возвращало прежнюю шапку.
   * Разные источники объединяются с пустым origin: ни одно окно не вправе
   * пропустить чужие изменения как собственное эхо последней записи.
   */
  const broadcastChatStore = async (
    id: string,
    extra: Record<string, unknown> = {},
    published?: WebChatHead,
  ): Promise<void> => {
    const prior = storeBroadcasts.get(id);
    const origin = typeof extra.origin === 'string' ? extra.origin : '';
    const token = { origin: prior && prior.origin !== origin ? '' : origin };
    let head: WebChatHead | null = null;

    storeBroadcasts.set(id, token);

    try {
      if (published) {
        head = await history.catalogHead(published);
      } else {
        const entry = await history.readEntry(id);

        head = entry ? await history.catalogHead(entry.head) : null;
      }
    } catch {
      // Адресное чтение недоступно — получатель сверит шапку следующим запросом.
    }

    if (storeBroadcasts.get(id) !== token) {
      return;
    }

    storeBroadcasts.delete(id);
    fastify.sse.broadcast('chat-store', {
      id,
      ...extra,
      origin: token.origin,
      head,
      ...(head ? { archived: !!head.archived } : {}),
      at: Date.now(),
    });
  };

  fastify.addHook('onClose', async () => {
    storeBroadcasts.clear();
    removeBrowserOwners?.();
  });


  opts.projectsService?.registerDeletionCleanup(async ({ id, revision }, finalize) => {
    try {
      const repos = await projectRepos({
        config,
        prefs,
        id,
        strict: true,
      });

      await projectWorkspaces.capture(id, {
        revision,
        repos: repos.map(({ key, dir }) => ({ key, dir })),
        defaultRepoKey: readProjectRecord(prefs, id)?.defaultRepoKey ?? null,
      });
    } catch (cause) {
      throw projectDeletionError('снимок корней', cause);
    }

    try {
      await history.withProjectPreferencesRemoved(id, finalize);
    } catch (cause) {
      throw projectDeletionError('настройки чатов', cause);
    }
  });

  const bindingStore = new ChatSessionBindingStore({
    dir: config.chatBindingsDir || path.join(config.chatsDir, '.bindings'),
  });
  const turnLocks = new ChatTurnLocks();
  const finalWrites = new ChatTurnLocks();
  let historyClosing = false;
  // Приём хода, очистка и удаление согласуются синхронно до первого await. Так история не исчезнет,
  // пока ход ещё только проходит strict preflight и потому не виден ни activeRuns,
  // ни turnLocks.
  const acceptedTurns = new Map<string, number>(); // chatKey -> число preflight/queued/locked/running ходов
  // Один gate на модуль: область отмены открывается по chatKey синхронно, поэтому
  // сообщение или «Стоп», пришедшие в окне подготовки/паузы, отменяют продолжение.
  const continueGate = createContinueGate();
  const stoppedQueuedTurns = new Set<string>();
  const clearingOrDeletingChats = new Set<string>();
  const archivingChats = new Set<string>();
  // Журнал ходов, принятых по turnId: идемпотентность приёма, статус после F5 и итог
  // ходам, которые прошлый процесс не довёл до конца.
  const turnResultsDir = path.join(config.chatsDir, 'turn-results');
  const pendingDir = path.join(config.chatsDir, 'pending');
  const turnLedger = new ChatTurnLedger({
    retain: (id) => hasResult([turnResultsDir, pendingDir], id),
    dir: path.join(config.chatsDir, 'turns'),
    checks: (entry) => history.withChatLock(entry.chatKey, () => history.request('admission', entry)),
  });
  const inTurnLedger = new ChatInTurnLedger({
    dir: path.join(config.chatsDir, 'in-turn'),
    sync: (changes) => history.request('syncReceipts', changes),
  });
  // Единственный автор ленты: все изменения разговора (реплики, блоки, шаги, финалы,
  // метаданные) проходят через writer; нижний слой — атомарная запись historyStore.
  const historyWriter = new ChatHistoryWriter({ store: history, log: fastify.log });
  const chatTitles = createChatTitles({
    writer: historyWriter,
    config,
    settings: () => prefs.read().chatTitle,
    modelsRegistry: () => modelsRegistry(config),
    executorResolver,
    warn: () => fastify.log.warn('чат: не удалось уточнить название, оставлена исходная подпись'),
  });

  // Проекция разговора для модели читает ленту writer — один источник (контракт §2).
  const inTurnHistory = new InTurnHistory({
    writer: historyWriter,
    store: history,
    ledger: inTurnLedger,
    turns: turnLedger,
    warn: () => fastify.log.warn('чат: отметка переноса уточнения требует повторной сверки'),
  });

  // SSE `chat-store` — на каждую реальную запись ленты; no-op событий не порождает.
  historyWriter.on('changed', (event) => {
    void broadcastChatStore(event.id, { version: event.version }, event.head);
  });
  fastify.addHook('onClose', async () => {
    chatTitles.close();
    await historyWriter.drain();
    await turnLedger.close();
    await inTurnLedger.close();
    await bindingStore.close();
  });

  // Координатор уточнений: приём и доставка живут отдельно от очереди обычных ходов.
  const inTurnMessages: InTurnMessages = new InTurnMessages({
    ledger: inTurnLedger,
    save: (entry, duplicate) => inTurnHistory.save(entry, duplicate),
    // Источник блоков — память публикаций текущего запуска; durable-журнала больше нет.
    assistant: {
      byRun: (runId: string): StreamBlock[] => assistantPublisher.byRun(runId),
    },
    onChange: (event) => {
      fastify.sse.broadcast('chat-in-turn', { ...event, at: Date.now() });
    },
  });
  const assistantPublisher: ChatAssistantPublisher = new ChatAssistantPublisher({
    writer: historyWriter,
    log: fastify.log,
    nextSequence: (runId: string) => (
      inTurnMessages.hasRun(runId) ? inTurnMessages.nextSequence(runId) : 0
    ),
    capture: (chatKey, runId) => {
      const run = activeRuns.get(chatKey);

      return run?.runId === runId ? run.historySteps?.capture() : undefined;
    },
    onFailure: ({ chatKey, runId, assistantMessageId }) => {
      const current = activeRuns.get(chatKey);

      if (current?.runId === runId) {
        const block = assistantPublisher.get(runId, assistantMessageId);

        if (block) {
          current.protectArtifactLinks?.(block.text);
        }

        current.historyFailure?.();
      }
    },
    onMessage: (block: StreamBlock) => {
      // К концу длинного хода закрытый блок уже может покинуть память.
      // Проверяем ссылки при публикации, не сканируя каждую дельту черновика.
      if (block.complete || block.abandoned) {
        const current = activeRuns.get(block.chatKey);

        if (current?.runId === block.runId) {
          current.protectArtifactLinks?.(block.text);
        }
      }

      fastify.sse.broadcast('assistant-block', {
        chatKey: block.chatKey,
        runId: block.runId,
        assistantMessageId: block.assistantMessageId,
        text: block.text,
        complete: block.complete === true,
        ...(block.abandoned ? { abandoned: true } : {}),
        at: Date.now(),
      });
    },
  });
  // turnId → приём, который идёт прямо сейчас: одновременный повтор ждёт его исхода.
  const acceptingTurns = new Map<string, Promise<TurnReply>>();
  // chatKey → хвост приёма. Приём одного чата идёт строго по очереди прихода, иначе
  // preflight разной длины переставил бы сообщения местами ещё до очереди ходов.
  const admissions = new Map<string, Promise<void>>();

  function beginAcceptedTurn(chatKey: string) {
    if (!chatKey) return () => {};
    acceptedTurns.set(chatKey, (acceptedTurns.get(chatKey) || 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = (acceptedTurns.get(chatKey) || 1) - 1;
      if (remaining > 0) acceptedTurns.set(chatKey, remaining);
      else acceptedTurns.delete(chatKey);
    };
  }

  /**
   * Ожидание паузы автопродолжения. Запись области отмены живёт в общем gate, а таймер
   * создаётся только на время самой паузы: тесты подставляют управляемый планировщик.
   */
  function openContinueWait(chatKey: string, signal?: AbortSignal | null) {
    return continueGate.open(chatKey, signal);
  }

  /**
   * Есть ли у чата ожидающая работа человека. Принятый ход занимает один слот в
   * acceptedTurns до собственного finally, поэтому второй слот означает новое сообщение,
   * даже если очередь журнала ещё не успела его записать. Уточнение, уже принятое в
   * текущую модель, отдельным ходом не является и здесь не считается.
   */
  function hasQueuedTurn(chatKey: string): boolean {
    return turnLedger.queued(chatKey).length > 0 || (acceptedTurns.get(chatKey) || 0) > 1;
  }

  // Потолок описания в конверте: поле ticket.description допускает до 100 000 символов
  // (TICKET_LIMITS), тащить всё в каждый ход чата расточительно — детали агент при
  // надобности дочитает из самого файла, путь к которому указан в маркере обрезки.
  const TICKET_DESCRIPTION_MAX = 6000;

  /**
   * Проект задачи — он же профиль её прогона: по нему allowlist телеграма решает,
   * показывать ли переписку. Реестра может не быть вовсе (задача ещё не
   * запускалась, ручная, историческая) — тогда проект неизвестен, и это не повод
   * ни закрыть привязанный чат, ни открыть непривязанный: сверка проекта
   * пропускается, сам allowlist остаётся (lib/telegram/link-scope.js).
   */
  async function taskProject(task: string) {
    try {
      const { registry } = await factoryState.readRegistry(task);
      return String(registry?.PROFILE || '').trim() || null;
    } catch {
      return null;
    }
  }

  /**
   * Документация включённых плагинов для хода. Реестра плагинов может не быть (сборка
   * без модуля), а чтение диска может упасть — ход тогда идёт без подсказки.
   */
  async function pluginDocsForTurn(): Promise<PluginDocsEntry[]> {
    try {
      return await fastify.pluginDocs?.() ?? [];
    } catch (error) {
      fastify.log.warn({ err: (error as Error)?.message }, 'чат: документация плагинов не прочитана');

      return [];
    }
  }

  /**
   * Контекст выбранной в чате задачи: тикет лежит в server-owned хранилище
   * (config.ticketsDir, lib/factory-ticket.js) и до сих пор агенту не передавался —
   * выбор задачи влиял только на cwd. Чтение лучшее усилие: задача без тикета
   * (ручная, историческая) или битый файл не должны ронять ход чата.
   */
  async function taskTicketBlock(id: string | null | undefined) {
    const task = String(id ?? '');
    if (!/^[1-9][0-9]{0,18}$/.test(task) || !config.ticketsDir) return '';
    try {
      const file = path.join(config.ticketsDir, `t${task}.ticket.json`);
      const ticket = JSON.parse(await fs.readFile(file, 'utf8'));
      const title = String(ticket?.title || '').trim();
      const lines = [`В чате выбрана задача #${task}${title ? `: «${title}»` : ''}.`];
      // Секцию обсуждения, вклеенную в описание при запуске, выбрасываем: тикет —
      // замороженный снимок постановки, а разговор в чате продолжается. Свежую
      // версию соберём ниже сами.
      let description = stripDiscussionSection(String(ticket?.description || '')).trim();
      const source = [title, description].filter(Boolean).join('\n');
      if (description) {
        if (description.length > TICKET_DESCRIPTION_MAX) {
          description = `${description.slice(0, TICKET_DESCRIPTION_MAX)}\n[описание обрезано; полный текст: ${file}]`;
        }
        lines.push(`Описание задачи:\n${description}`);
      }
      const criteria: string[] = (Array.isArray(ticket?.acceptanceCriteria) ? ticket.acceptanceCriteria : [])
        .map((item: unknown) => String(item || '').trim())
        .filter(Boolean);
      if (criteria.length) {
        lines.push(`Критерии приёмки:\n${criteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}`);
      }
      const sourceUrl = String(ticket?.sourceUrl || '').trim();
      if (sourceUrl) lines.push(`Источник: ${sourceUrl}`);

      // Переписка по телеграм-ссылкам — ПОСЛЕ подрезки описания и своей секцией,
      // а не внутри него: потолок выше режет с конца, и обсуждение, стоящее в
      // хвосте, срезалось бы первым и молча. Свой лимит у разворота есть
      // (DISCUSSION_LIMITS). Ищем по очищенному описанию: ссылки, попавшие в
      // прошлый разворот, охват не расширяют.
      // Ссылка на декоратор ленивая — модуль telegram регистрируется позже нас,
      // а выключенный плагин и любой сбой отдают пустоту (см. modules/telegram).
      if (source && typeof fastify.telegramDiscussion === 'function') {
        const view = await fastify.telegramDiscussion(source, { project: await taskProject(task) }) as {
          text?: string;
        };
        if (view.text) lines.push(`${DISCUSSION_SECTION_TITLE}\n${view.text}`);
      }

      lines.push('Используй контекст задачи, только если просьба к нему относится. На отвлечённые вопросы отвечай как обычно, без упоминания задачи.');
      return `[Задача чата]\n${lines.join('\n')}\n[/Задача чата]\n\n`;
    } catch {
      return '';
    }
  }

  /**
   * Единый запуск выбранного executor-а. cwd/доп-директории зависят от наличия задачи
   * и UI-контекста (страницы, с которой пишет пользователь).
   * Возвращает { reply, sessionId, cost, contextTokens } или reply-ошибку.
   */
  // ── Активные запуски агента: перезагруженная страница восстанавливает «думает…»
  // и уже показанную ленту шагов текущего хода. ──
  // Ключ чата → { startedAt, tokens, steps[], ac, compact }.
  const activeRuns = new Map<string | undefined, RunningTurn>();
  const commandCatalogs = new ChatCommandCatalogs();

  // Каталог доступен человеку. Авторитет хода остаётся в активной записи:
  // долгоживущий MCP не удерживает идентификатор первого запуска в замыкании.
  const activeDbRun = (key: string) => {
    const run = activeRuns.get(key);

    return run && !run.ac.signal.aborted && !run.compact ? run.runId : '';
  };

  /**
   * Соединение MCP может жить дольше одного хода. Захватываем запуск
   * именно на время вызова, чтобы поздний ответ не создал новый вопрос.
   */
  function dbScope(scope: DbBrokerScope) {
    const key = String(scope.chatKey || '');
    const runId = activeDbRun(key);

    return {
      ...scope,
      runId,
      stillActive: () => !!runId && activeDbRun(key) === runId,
    };
  }

  opts.dbChatAccess?.attach({
    heads: (project) => catalogPaging.projectTargets(project),
    head: (key) => history.webHead(key),
    project: trustedWorkProject,
    active: activeDbRun,
  });

  // Сколько токенов вывода уже передано в буфер usage по каждому запуску: тики —
  // приращения, а не повторный снимок счётчика.
  const runUsageAccounted = new Map<string, number>();
  // Сервер останавливается: новые ходы получают 503, идущие сливает drainTurns ниже.
  let draining = false;
  const shutdownGraceMs = Number.isInteger(opts.shutdownGraceMs) && opts.shutdownGraceMs! >= 0
    ? opts.shutdownGraceMs!
    : SHUTDOWN_GRACE_MS;
  const shutdownInterruptMs = Number.isInteger(opts.shutdownInterruptMs) && opts.shutdownInterruptMs! >= 0
    ? opts.shutdownInterruptMs!
    : SHUTDOWN_INTERRUPT_MS;
  const backgroundStopGraceMs = Number.isInteger(opts.backgroundStopGraceMs)
    && opts.backgroundStopGraceMs! >= 0
    ? opts.backgroundStopGraceMs!
    : 10_000;
  const backgroundRuns = new ChatBackgroundRuns({
    broadcast: (event, data) => fastify.sse.broadcast(event, data),
    hiddenDirs: [path.join(config.chatsDir, 'attachments'), ...artifactsDirs],
    managedActive: (key) => activeRuns.has(key),
    queuedCount: (key) => turnLedger.queued(key).length,
    log: fastify.log,
  });

  const scheduledTurns = new ChatScheduledTurns(
    path.join(config.chatsDir, 'scheduled-turns'),
    deliverScheduledTurn,
    () => fastify.log.warn('чат: не удалось проверить расписание'),
  );

  fastify.addHook('onReady', async () => {
    await scheduledTurns.start();
  });
  fastify.addHook('onClose', async () => {
    scheduledTurns.close();
  });

  /**
   * За один проход по принятым и фоновым ходам проверяем все запрошенные копии.
   * В плагин передаём только совпавшие корни, без переписки или id сессий.
   */
  async function busyCodeRoots(roots: string[]): Promise<Set<string>> {
    const busy = new Set<string>();
    const keys = new Set([
      ...acceptedTurns.keys(),
      ...activeRuns.keys(),
      ...backgroundRuns.list().map((run) => String(run.chatKey)),
    ]);

    for (const key of keys) {
      try {
        const record = key ? await history.readMetadata(key) : null;
        const workspace = await workspaceOf(record || { workdir: { kind: 'grigdesk' } });

        for (const candidate of [workspace.cwd, ...workspace.extraDirs]) {
          const canonical = await fs.realpath(candidate);

          for (const root of roots) {
            if (canonical === root || canonical.startsWith(`${root}${path.sep}`)
              || root.startsWith(`${canonical}${path.sep}`)) {
              busy.add(root);
            }
          }

          if (busy.size === roots.length) {
            return busy;
          }
        }
      } catch {
        // Неизвестная папка живого хода не доказывает, что checkout свободен.
        return new Set(roots);
      }
    }

    return busy;
  }

  fastify.decorate('codeAgentsBusy', async (root: string) => (await busyCodeRoots([root])).has(root));
  fastify.decorate('codeWorktreeUsage', async (roots: string[]) => {
    const [chats, active] = await Promise.all([
      history.worktreeChats(roots),
      busyCodeRoots(roots),
    ]);

    return { chats, active };
  });

  /** Отказ новому ходу на остановке: окно покажет причину, человек повторит после подъёма. */
  function restartingReply(reply: FastifyReply) {
    return reply.code(503).send({
      error: 'server_restarting',
      message: 'Сервер перезапускается — повтори сообщение, когда он вернётся.',
    });
  }

  // ── Живые сессии исполнителей ────────────────────────────────────────────────
  // Процесс агента переживает свой ход, поэтому фоновые команды и субагенты не гибнут
  // вместе с ответом, а CLI сам будит модель, когда они закончились. Такой НЕПРОШЕНЫЙ
  // ход некому вернуть ответом на HTTP-запрос — он уезжает тем же путём, что и ответы
  // после закрытого окна (chats/pending + SSE), поэтому доезжает во все окна разом.
  const liveSessions = new ChatLiveSessions({
    log: fastify.log,
    isArchived: async (chatKey) => {
      const entry = await history.readEntry(chatKey);

      return entry?.chat.archived === true && !activeRuns.has(chatKey)
        && !turnLocks.isBusy({ chatKey }) && !backgroundRuns.has(chatKey)
        && !acceptedTurns.get(chatKey);
    },
    onBackgroundStart: ({ identity, session }) => {
      backgroundRuns.start(identity, session);
    },
    onBackgroundStep: ({ identity, step }) => {
      backgroundRuns.step(identity, step as ChatStep);
    },
    onBackgroundProgress: ({ identity, tokens, extra }) => {
      backgroundRuns.progress(identity, tokens, extra);
    },
    onSessionClosed: ({ sessionToken }) => {
      backgroundRuns.closeSession(sessionToken);
    },
    // Состав живых процессов виден человеку («Настройки → Запуски»), поэтому его
    // изменения не должны ждать опроса. Событие означает «перечитай список», а не
    // несёт сам список: окно с закрытой карточкой не обязано за него платить.
    onChange: () => {
      fastify.sse.broadcast('chat-sessions', {});
    },
    // Непрошеный ход живой сессии — обычный финал ленты: тот же автор, тот же ключ
    // runId, без отдельного pending-каталога и событий-подборов.
    // Старт и конец непрошеного хода объявляет backgroundRuns (announce/settle):
    // здесь только durable-запись финала; сбой пишется в журнал, индикатор гаснет всё
    // равно — лента догонит при следующей сверке.
    onBackgroundTurn: (event) => backgroundRuns.publish(event.identity, async (runId) => {
      const { chatKey, result, executorId, model } = event;

      try {
        await settleTurnToTape(chatKey, '', {
          ...normalizeExecutorContextCache(result as ExecutorRunResult),
          chatKey,
          modelRef: { provider: executorId, model },
          runId,
          source: 'background',
          at: Date.now(),
        });
      } catch (error) {
        fastify.log.warn({ err: (error as Error)?.message, chatKey },
          'чат: итог фона не лёг в ленту');
      }

      fastify.log.info({ chatKey }, 'чат: непрошеный ход агента закрыт');
    }),
  });

  const accessParticipant = {
    busy: (provider: string) => liveSessions.stats().some((session) =>
      session.executor === provider && (session.busy || session.sleeping)),
    /**
     * Свободный процесс закрывается до подтверждения переключения доступа.
     * Занятые, фоновые и спящие сессии остаются под защитой admission.
     */
    async closeIdle(provider: string) {
      let failure: unknown;

      for (const session of liveSessions.stats()) {
        if (session.executor === provider && !session.busy && !session.sleeping) {
          try {
            await liveSessions.close(session.chatKey, 'смена профиля доступа');
          } catch (error) {
            failure = failure ?? error;
            fastify.log.warn({ err: (error as Error).message, chatKey: session.chatKey },
              'чат: живой процесс не подтвердил закрытие');
          }
        }
      }

      if (failure) {
        throw failure;
      }

      commandCatalogs.forgetProvider(provider);
    },
  };

  fastify.accessProfiles?.participants.add(accessParticipant);
  fastify.addHook('onClose', async () => {
    fastify.accessProfiles?.participants.delete(accessParticipant);
  });
  /** Ждать конца всех идущих ходов, но не дольше бюджета. */
  function settleRuns(ms: number): Promise<void> {
    const pending = [...activeRuns.values()].map((run) => run.finished);
    if (!pending.length) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      void Promise.all(pending).then(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /**
   * Слив ходов на остановке сервера. Новые ходы с этого момента получают 503. Идущим
   * даём короткое окно закончиться самим, потом прерываем тем же путём, что кнопка
   * «стоп». Сохраняем шаги и id сессии даже если исполнитель не ответил на прерывание.
   * После этого процессы закрывает onClose-хук пула.
   */
  async function drainTurns(): Promise<void> {
    draining = true;
    scheduledTurns.close();

    try {
      await drainActiveRuns();
    } finally {
      // Принятые ходы, не дождавшиеся очереди, на этом процессе уже не стартуют. Окно
      // подтверждение приёма получило, поэтому молчать нельзя: итог — явная ошибка.
      await refuseQueuedTurns(QUEUED_CUT_REPLY);
      backgroundRuns.close();
      await backgroundRuns.whenPublished(shutdownInterruptMs);
    }
  }

  /**
   * Идущие ходы: сначала короткое окно закончиться самим, затем прерывание как «стоп»,
   * затем запись в ленту тех, кто не ответил и на прерывание. Бюджеты — shutdownGraceMs
   * и shutdownInterruptMs, их сумма укладывается в общий срок остановки сервера.
   */
  async function drainActiveRuns(): Promise<void> {

    if (!activeRuns.size) return;
    fastify.log.info({ count: activeRuns.size }, 'чат: остановка сервера — жду завершения ходов');
    await settleRuns(shutdownGraceMs);

    for (const [chatKey, run] of activeRuns) {
      run.interruptedBy = 'server_shutdown';
      dropPending(chatKey!, 'Сервер останавливается — ход прерван');
      requestRunStop(run, 'server_shutdown');
    }
    if (activeRuns.size) {
      fastify.log.info({ count: activeRuns.size }, 'чат: ходы прерваны остановкой сервера');
    }
    await settleRuns(shutdownInterruptMs);

    for (const [chatKey, run] of [...activeRuns]) {
      try {
        await run.abandon?.();
        fastify.log.warn({ chatKey }, 'чат: ход не ответил на прерывание — итог сохранён в ленте');
      } catch (error) {
        fastify.log.error({ chatKey, err: (error as Error)?.message }, 'чат: ход не сохранён при остановке');
      }
    }
  }

  fastify.shutdown?.register('чат: ходы агентов', drainTurns);

  fastify.addHook('onClose', async () => {
    await liveSessions.closeAll('остановка сервера');
  });

  // ── Очередь ходов на чат ─────────────────────────────────────────────────────
  // ДВА CLI НА ОДНУ СЕССИЮ НЕ ЖИВУТ: второй `claude --resume <тот же id>` падает
  // мгновенно (result без текста, subtype error_during_execution, turns=0, cost=0),
  // а человек видит «⚠ Агент завершил ход без текстового ответа» и повторяет вопрос —
  // порождая ещё один процесс-смертник. Такие повторы теряются до входа в CLI-сессию,
  // поэтому агент их не увидит.
  // Поэтому сообщение, пришедшее во время чужого хода, НЕ отклоняем и ввод не блокируем
  // (человек имеет право готовить следующее сообщение) — ставим в очередь: запрос висит,
  // пока не дойдёт черёд, и уходит сразу после текущего хода.
  // chatKey → sessionId последнего завершённого хода.
  const lastSession = new Map<string | undefined, string | null>();

  /**
   * Сделать текущую Kimi session непригодной для resume, не удаляя сам vendor transcript.
   * Пустой binding остаётся server-owned маркером: старое окно ещё может прислать прежний
   * sessionId, но сервер его проигнорирует и заведёт новую сессию вместо forged resume.
   */
  async function invalidateProviderSession(chatKey: string, provider: string, {
    expectedSessionId = '',
    reason = 'reset',
  } = {}) {
    const current = await bindingStore.read(chatKey!);
    if (!current) return null;
    if (current.provider !== provider) throw new Error('binding provider не совпал с исполнителем');
    if (expectedSessionId && current.sessionId && current.sessionId !== expectedSessionId) {
      throw new Error('provider binding изменился до сброса session');
    }
    const next = current.sessionId
      ? await bindingStore.rotate(current, current.generation)
      : current;
    lastSession.delete(chatKey);
    fastify.log.info({ chatKey, provider, reason }, 'provider session binding сброшен');
    return next;
  }

  /**
   * Папка разрешается по durable выбору и текущей capability адаптера.
   * Кандидат предпросмотра не меняет сохранённую модель или scope рабочих инструментов.
   */
  async function workspaceOf(record: StoredChat, selection?: {
    taskId: string | null;
    workdir: NonNullable<ReturnType<typeof normalizeChatWorkdir>>;
  }): Promise<ResolvedWorkdir> {
    const ref = normalizeModelRef(record.modelRef);
    const executor = ref ? await executorResolver(ref.provider) : null;
    const caps = await resolveWorkdirCapability(executor, config);

    // Право записи в дополнительные корни объявляет адаптер с учётом сохранённых настроек.
    // Без метода адаптер считается разрешающим: у Claude и Codex extras были доступны и раньше.
    const providerSettings = prefs.read?.().providerSettings?.[executor?.id ?? ref?.provider ?? '']
      || {};
    const writableExtras = executor?.writeAdditionalFolders?.(providerSettings) !== false;

    let retainedProject;
    const unchanged = !selection || (selection.taskId === (record.taskId || null)
      && sameChatWorkdir(selection.workdir, record.workdir));
    const saved = unchanged && record.id ? await history.readMetadata(record.id) : null;
    const source = await resolveWorkdirSource({
      taskId: record.taskId || null,
      workdir: normalizeChatWorkdir(record.workdir) || { kind: 'grigdesk' },
      factoryState,
      trustedProject: trustedWorkspaceProject,
    });
    const id = source.copies.length ? null : source.projectId;

    if (saved && id && isProjectDeleted(prefs, id)) {
      const tombstone = readProjectsMeta(prefs).tombstones[id];
      const snapshot = tombstone ? await projectWorkspaces.retained(id, tombstone.revision) : null;

      if (snapshot) {
        retainedProject = { id, ...snapshot };
      }
    }

    return resolveChatWorkdir({
      retainedProject,
      windowsWorkspace: process.platform === 'win32' && record.windowsWorkspace === true,
      taskId: selection?.taskId === undefined ? record.taskId || null : selection.taskId,
      workdir: selection?.workdir ?? record.workdir,
      provider: ref?.provider || '',
      caps,
      validateWorkdir: executor?.validateWorkdir,
      config,
      prefs,
      factoryState,
      trustedProject: trustedWorkspaceProject,
      allowArchived: !selection || sameChatWorkdir(selection.workdir, record.workdir),
      writableExtras,
    });
  }

  /**
   * Прежний cwd берётся из серверного снимка, живого процесса или ACP binding.
   * При неизвестном происхождении сессии summary не должен выполняться в случайной папке.
   */
  async function workspaceMemory(record: StoredChat) {
    const live = liveSessions.stats().find((entry) => entry.chatKey === record.id);
    const binding = record.id ? await bindingStore.read(record.id) : null;
    const sessionId = binding?.sessionId || live?.sessionId || lastSession.get(record.id)
      || record.sessionId || null;
    let workspace = record.workdirState?.sessionWorkspace;

    if (!workspace && (binding?.cwdRealpath || live?.cwd)) {
      const cwd = binding?.cwdRealpath || live!.cwd;

      workspace = {
        taskId: record.taskId || null,
        workdir: normalizeChatWorkdir(record.workdir) || { kind: 'grigdesk' },
        provider: normalizeModelRef(record.modelRef)?.provider || '',
        cwd,
        extraDirs: live?.extraDirs || [],
        copies: [],
        source: 'session',
        label: cwd,
        workspaceKey: '',
        warnings: [],
      };
    }

    return { sessionId, workspace };
  }

  /**
   * Внутренний сброс вызывается уже под блокировкой хода.
   * Он одинаков для явного reset, перехода и восстановления выжимки после сбоя.
   */
  async function resetWorkspaceMemory(record: StoredChat): Promise<void> {
    const id = record.id!;
    const ref = normalizeModelRef(record.modelRef);
    const executor = ref ? await executorResolver(ref.provider) : null;

    await liveSessions.close(id, 'перенос или сброс памяти');

    if (executor?.sessionBinding) {
      await invalidateProviderSession(id, ref!.provider, { reason: 'workdir' });
    }

    lastSession.delete(id);
  }

  /**
   * Служебная выжимка использует прежнюю сессию внутри уже взятого turn lock.
   * Обычный путь compact здесь не сбрасывает память: сначала journal сохранит seed.
   */
  async function workspaceSummary(record: StoredChat, workspace: ResolvedWorkdir, sessionId: string) {
    const target = await resolveRunTarget({ chatKey: record.id, sessionId });

    if (!target.ok) {
      throw new ChatWorkdirError(target.error, target.message);
    }

    const channel: TurnChannel = {
      turnId: '',
      detached: () => false,
      park: async () => { },
      refuse: (status, body) => {
        throw new ChatWorkdirError(String(body.error), String(body.message), status);
      },
      done: announceDone,
      settled: () => undefined,
    };
    const result = await runChatTurn(channel, {
      id: workspace.taskId,
      chatKey: record.id,
      model: target.model,
      effort: String(record.effort || ''),
      mode: String(record.mode || ''),
      modeSelection: record.modeSelection ?? undefined,
      sessionId,
      target,
      queued: false,
      context: null,
      compact: true,
      summaryWorkspace: workspace,
    }) as {
      stopped?: boolean;
      compact?: {
        seed?: string;
      };
      deliveryFailure?: unknown;
    };

    if (result?.stopped || result?.deliveryFailure) {
      throw new ChatWorkdirError('workdir_summary_stopped', 'Выжимка прервана; папка не изменена.');
    }

    return result?.compact?.seed || '';
  }

  /**
   * Учитываем и принятый, но ещё не запущенный ход. Окно другой машины
   * может отправить изменение до следующего снимка работающих чатов.
   */
  function chatBusy(id: string) {
    return clearingOrDeletingChats.has(id) || archivingChats.has(id) || !!acceptedTurns.get(id)
      || activeRuns.has(id) || turnLocks.isBusy({ chatKey: id }) || backgroundRuns.has(id);
  }

  const workdirTransitions = new ChatWorkdirTransitions({
    history,
    withReferences: opts.projectsService?.withReferences,
    busy: (id) => draining || chatBusy(id),
    lock: (id, job) => turnLocks.run({ chatKey: id }, job),
    resolve: workspaceOf,
    capability: async (record) => {
      const ref = normalizeModelRef(record.modelRef);

      return resolveWorkdirCapability(ref ? await executorResolver(ref.provider) : null, config);
    },
    memory: workspaceMemory,
    summary: workspaceSummary,
    reset: resetWorkspaceMemory,
    notify: (id) => {
      void broadcastChatStore(id);
    },
  });

  /**
   * Незавершённые переходы выбираются из общей подготовки коротких шапок.
   * Для каждого перехода достаточно состояния папки и признака начатого разговора.
   */
  async function recoverCatalogWorkdirs() {
    for (const id of await history.workdirRecoveryIds()) {
      try {
        await workdirTransitions.recover(id);
      } catch (error) {
        fastify.log.warn({ err: (error as Error).message }, 'восстановление рабочей папки не завершено');
      }
    }
  }

  let catalogWorkdirsRecovered = false;

  fastify.addHook('onRequest', async (request) => {
    const route = request.routeOptions.url;
    const pointRead = request.method === 'GET'
      && (route === '/api/chat/store/head/:id' || route === '/api/chat/store/chat/:id');

    if (!pointRead && /^\/api\/chat\/(?:store|workdir|access|sessions?)(?:\/|\?|$)/.test(request.url)) {
      await catalogPreparation;
    }
  });

  /**
   * Адресный GET готовой карточки не ждёт соседние чаты. Если у самого разговора
   * осталась незавершённая рабочая папка, сначала действует прежний барьер восстановления.
   */
  async function readWebChat(id: string) {
    const entry = await history.webEntry(id);

    if (!catalogWorkdirsRecovered && entry && needsChatWorkdirRecovery(entry.chat)) {
      await catalogPreparation;

      return history.readEntry(id);
    }

    return entry;
  }

  /**
   * Ошибка workspace всегда является отказом до запуска исполнителя.
   * Обе HTTP-ручки возвращают один контракт кодов и русское объяснение.
   */
  function workdirFailure(reply: FastifyReply, error: unknown) {
    const failure = error as {
      statusCode?: number;
      code?: string;
      message?: string;
    };

    return reply.code(failure.statusCode || 500).send({
      error: failure.code || 'workdir_failed',
      message: failure.message || 'Рабочая папка недоступна.',
    });
  }

  fastify.get<{ Params: { projectId: string; }; }>('/api/chat/workdir/:projectId/worktrees',
    async (request, reply) => {
      const id = request.params.projectId;

      if (!PROFILE_RE.test(id) || !(await listProjects(config, prefs)).includes(id)) {
        const error = new ChatWorkdirError('workdir_unknown_project', 'Проект недоступен.', 404);

        return workdirFailure(reply, error);
      }

      try {
        const repos = await projectRepos({
          config,
          prefs,
          id,
        });
        const groups = await Promise.allSettled(repos.map((repo) => projectRepoWorktrees(repo)));
        const available = groups.filter((group) => group.status === 'fulfilled');

        if (!available.length && groups[0]?.status === 'rejected') {
          return workdirFailure(reply, groups[0].reason);
        }

        return { worktrees: available.flatMap((group) => group.value) };
      } catch (error) {
        return workdirFailure(reply, error);
      }
    });

  fastify.post<ChatRoute>('/api/chat/workdir/preview', async (request, reply) => {
    try {
      const body = request.body || {};
      const record = body.chatKey ? await history.readMetadata(body.chatKey) : {
        ...await newChatHome(),
        modelRef: body.modelRef,
        taskId: null,
        workdir: { kind: 'grigdesk' },
      };

      if (!record) {
        throw new ChatWorkdirError('unknown_chat', 'Чат не найден.', 404);
      }

      const choice = body.candidate && Object.hasOwn(body.candidate, 'workdir')
        ? body.candidate.workdir : record.workdir;
      const workdir = normalizeChatWorkdir(choice);

      if (!workdir) {
        throw new ChatWorkdirError('bad_workdir', 'Выбор папки повреждён.', 400);
      }

      const candidate = body.candidate ? {
        taskId: workdirTaskId(body.candidate.taskId), workdir,
      } : undefined;

      return await workdirTransitions.preview(record, candidate);
    } catch (error) {
      return workdirFailure(reply, error);
    }
  });

  fastify.get<{ Params: { id: string } }>('/api/chat/access/:id', async (request, reply) => {
    try {
      const record = await history.readMetadata(request.params.id);
      const ref = normalizeModelRef(record?.modelRef);
      const executor = ref ? await executorResolver(ref.provider) : null;

      if (!record || !ref || !executor?.chatAccess) {
        return reply.code(404).send({ error: 'chat_access_unavailable' });
      }

      const workspace = await workspaceOf(record);
      const owner = await chatBrowserOwners.owner(request.params.id);
      const browser = opts.browser;
      const tabs = owner && browser
        ? recordOrEmpty(await browser.access.invoke(owner, { action: 'list' }, {
          signal: AbortSignal.timeout(2500),
        }).catch(() => null)) : {};
      const browserTabs = Array.isArray(tabs.tabs) ? tabs.tabs.length : 0;
      const settings = prefs?.read?.().providerSettings?.[executor.id] ?? {};
      const access = await executor.chatAccess({
        cwd: workspace.cwd,
        model: ref.model,
        settings: { ...settings, blockDirectDb: fastify.pluginEnabled?.('db') === true },
      });

      return {
        ...access,
        writablePath: workspace.cwd,
        readOnlyPaths: access.writeAdditionalFolders ? [] : workspace.extraDirs,
        ...(access.writeAdditionalFolders ? { additionalWritablePaths: workspace.extraDirs } : {}),
        browser: tabs.ok === true ? 'ready' : 'unavailable',
        ...(!owner ? { browserReason: 'owner' } : {}),
        browserTabs,
      };
    } catch (error) {
      return workdirFailure(reply, error);
    }
  });

  /**
   * Статусы из журнала имеют свои ревизии и сроки жизни. Добавляем
   * их только в конверт страницы, не меняя ни сообщения, ни их курсор.
   */
  async function sendClientPage(reply: FastifyReply, page: HistoryPage, fields: Record<string, unknown>) {
    if (page.window && page.receiptIndices?.length) {
      const receipts = await inTurnHistory.windowReceipts(page);

      if (receipts.length) {
        const window = { ...page.window, receipts };

        return sendHistory(reply, { ...page, window }, fields);
      }
    }

    return sendHistory(reply, page, fields);
  }

  /**
   * Старые ответы и окно используют одно согласованное чтение ленты.
   * Версия относится к репликам до обработки служебных плашек для показа.
   */
  async function clientHistory(
    reply: FastifyReply, id: string, windowed: boolean, fields: Record<string, unknown> = {},
  ) {
    const page = await history.clientPage(id, '', windowed ? 40 : undefined);

    return page ? sendClientPage(reply, page, fields) : reply.code(404).send({ error: 'no_chat' });
  }

  fastify.post<ChatRoute>('/api/chat/workdir/change', async (request, reply) => {
    try {
      const chat = await workdirTransitions.change(String(request.body?.chatKey || ''), request.body);

      return await clientHistory(reply, chat.id!, request.query.window === '1');
    } catch (error) {
      return workdirFailure(reply, error);
    }
  });

  const modesCache = new Map<string, { at: number; ids: Set<string> }>();
  const MODES_TTL = 10 * 60 * 1000;

  /**
   * Читает синхронный или асинхронный список адаптера и кэширует его на исполнителя.
   * Некоторые адаптеры запускают CLI для получения списка, поэтому повтор нужен только после TTL.
   */
  async function allowedMode(executor: ChatExecutor | null, want: string | undefined) {
    if (!want || typeof executor?.modes !== 'function') {
      return '';
    }

    let entry = modesCache.get(executor.id);

    if (!entry || Date.now() - entry.at > MODES_TTL) {
      let list: unknown = null;

      try {
        list = await executor.modes(config);
      } catch {
        // Недоступный список обрабатывается как пустой.
      }

      const ids = Array.isArray(list)
        ? list.filter(isRecord).map((mode) => mode.id).filter((id) => typeof id === 'string')
        : [];

      entry = { at: Date.now(), ids: new Set(ids) };
      modesCache.set(executor.id, entry);
    }

    // Список не прочитался — доверяем клиенту (он берёт значения из того же реестра).
    if (!entry.ids.size || entry.ids.has(want)) {
      return want;
    }

    fastify.log.warn({ want, provider: executor.id }, 'чат: неизвестный режим прав — беру режим по умолчанию');

    return '';
  }

  /**
   * Публичное состояние канала уточнений у запуска: готовность с ревизией и ограниченная
   * проекция записей. Полный список окно добирает страницами GET по runId, не зная id заранее.
   */
  function publicInTurnState(runId: string) {
    const availability = inTurnMessages.availability(runId);

    if (!availability) {
      return null;
    }

    return { ...availability, ...inTurnMessages.activeProjection(runId) };
  }

  fastify.get<ChatRoute>('/api/chat/active', async () => ({
    protocol: IN_TURN_PROTOCOL,
    // `ac` наружу не отдаём: это AbortController хода, не данные для UI.
    active: [...[...activeRuns.entries()].map(([chatKey, v]) => ({
      chatKey,
      runId: v.runId,
      snapshot: v.snapshot,
      inTurn: publicInTurnState(v.runId),
      ...(v.turnId ? { turnId: v.turnId } : {}),
      startedAt: v.startedAt,
      // Сколько ход уже идёт — по часам СЕРВЕРА, на момент ответа. Окно после F5 или
      // с другого устройства считает время от этой длительности, а не от `startedAt`:
      // разница часов машин превращала бы «сколько идёт» в выдуманное число.
      elapsedMs: Math.max(0, Date.now() - v.startedAt),
      tokens: v.tokens,
      ...(v.tokensIsEstimate === true ? { tokensIsEstimate: true } : {}),
      steps: v.steps,
      compact: !!v.compact,
      // Живой размер контекста идущего хода — чтобы F5 посреди часового хода не
      // возвращал кольцо к цифре с прошлого хода (у claude она бывает ДО автокомпакта).
      ...normalizeContextUsage(v),
      ...(v.contextCache ? { contextCache: v.contextCache } : {}),
    })), ...backgroundRuns.list().filter((run) => !activeRuns.has(String(run.chatKey)))],
    // Принятые ходы, которые ждут своей очереди: после F5 окно показывает их «в очереди»,
    // а не голыми репликами без исполнителя.
    queued: turnLedger.queued().map((entry) => ({
      chatKey: entry.chatKey,
      turnId: entry.turnId,
      acceptedAt: entry.acceptedAt,
    })),
  }));

  // Приём уточнения в активный ход. Отвечает коротко после устойчивой записи, а доставку
  // выполняет координатор: HTTP-соединение не держится ни до ответа модели, ни до ACK.
  fastify.post<ChatRoute>('/api/chat/in-turn', async (request, reply) => {
    const body = (request.body || {}) as Record<string, unknown>;
    const allowed = new Set([
      'chatKey',
      'targetRunId',
      'messageId',
      'text',
      'attachments',
      'sentAt',
      'context',
    ]);
    const unknown = Object.keys(body).filter((key) => !allowed.has(key));

    if (unknown.length) {
      return reply.code(400).send({
        error: 'invalid_in_turn_message',
        message: `Неизвестные поля: ${unknown.join(', ')}`,
      });
    }

    const chatKey = String(body.chatKey || '');
    const targetRunId = String(body.targetRunId || '');
    const messageId = String(body.messageId || '');
    const text = typeof body.text === 'string' ? body.text : '';
    const sentAt = Number.isSafeInteger(body.sentAt) ? Number(body.sentAt) : 0;

    if (!chatKey || !IN_TURN_ID_RE.test(messageId) || !IN_TURN_ID_RE.test(targetRunId)) {
      return reply.code(400).send({
        error: 'invalid_in_turn_message',
        message: 'Некорректный чат, id сообщения или запуска.',
      });
    }
    if (Array.isArray(body.attachments) && body.attachments.length > IN_TURN_ATTACHMENT_LIMIT) {
      return reply.code(413).send({
        error: 'message_too_large',
        message: `В одном уточнении не больше ${IN_TURN_ATTACHMENT_LIMIT} картинок.`,
      });
    }

    // Картинки проверяются тем же правилом, что вложения обычного хода: только файлы
    // каталога вложений, без симлинков и выхода по пути.
    const attachments = await resolveMessageAttachments(attachDir, body.attachments, { imageOnly: true });

    if (!attachments) {
      return reply.code(400).send({
        error: 'invalid_in_turn_message',
        message: 'Вложение не найдено или не является картинкой.',
      });
    }

    const result = await inTurnMessages.accept({
      chatKey,
      runId: targetRunId,
      messageId,
      text,
      ...(attachments.length ? { attachments } : {}),
      ...(sentAt > 0 ? { sentAt } : {}),
      ...(body.context !== undefined ? { context: body.context } : {}),
    });

    if (!result.ok) {
      return reply.code(result.status).send({
        error: result.code,
        message: result.message,
        ...(result.reason ? { reason: result.reason } : {}),
      });
    }

    return reply.code(202).send({ accepted: true, ...result.receipt });
  });

  // Восстановление уточнений и ответов: список известных id или страницы по runId.
  // Второй режим работает и после финала запуска — окно подбирает пропуски, не зная id.
  fastify.get<ChatRoute>('/api/chat/in-turn', async (request, reply) => {
    const query = request.query || {};
    const chatKey = String(query.chatKey || '');
    const runId = String(query.runId || '');
    const ids = String(query.ids || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);

    if (!chatKey) {
      return reply.code(400).send({ error: 'invalid_in_turn_message', message: 'Не указан чат.' });
    }
    if (!ids.length && !runId) {
      return reply.code(400).send({
        error: 'invalid_in_turn_message',
        message: 'Нужен runId или список ids.',
      });
    }
    if (ids.length > IN_TURN_PAGE_LIMIT) {
      return reply.code(400).send({
        error: 'invalid_in_turn_message',
        message: `За один запрос не больше ${IN_TURN_PAGE_LIMIT} id.`,
      });
    }

    if (ids.length) {
      const messages: Record<string, unknown> = {};

      for (const id of ids) {
        messages[id] = IN_TURN_ID_RE.test(id) ? await inTurnMessages.stored(chatKey, id) : null;
      }

      return { messages };
    }

    // Во время завершения память публикаций уже может быть снята. Из ленты
    // возвращаем те же завершённые блоки и исходные номера в общем курсоре запуска.
    const live = inTurnMessages.hasRun(runId) ? assistantPublisher.byRun(runId) : [];
    const after = Math.max(0, Math.floor(Number(query.afterSequence) || 0));
    const refs = await history.request('receiptPage', {
      chatKey,
      runId,
      after,
    });
    const receipts = [];

    for (const { message, seq } of refs.items) {
      const row = await inTurnMessages.stored(chatKey, message);

      if (row && row.runId === runId && row.sequence === seq) {
        receipts.push(row);
      }
    }

    const { blocks, last } = await inTurnHistory.runBlocks(chatKey, runId, refs.last, after, live);
    const owner = inTurnMessages.chatKeyOf(runId, blocks) || (last || refs.last ? chatKey : null);

    if (owner !== chatKey) {
      return reply.code(404).send({ error: 'not_found', message: 'Запуск не найден в этом чате.' });
    }

    const page = inTurnMessages.page(runId, {
      receipts,
      afterSequence: after,
      throughSequence: Number(query.throughSequence) || 0,
      limit: Math.min(Number(query.limit) || IN_TURN_PAGE_LIMIT, IN_TURN_PAGE_LIMIT),
    }, blocks, Math.max(last, refs.last));

    return { ...page, availability: inTurnMessages.availability(runId) };
  });

  /**
   * Живые процессы исполнителей: кто сейчас держит память, MCP-серверы и незакрытые
   * фоновые команды. Отдельная ручка от `/api/chat/active`: там ИДУЩИЕ ходы, здесь —
   * процессы, которые живут и между ходами. Свободная сессия ходом не занята, но
   * ресурсы держит, и увидеть её иначе нечем — в `ps` она выглядит обычным CLI.
   */
  fastify.get<ChatRoute>('/api/chat/sessions', async () => {
    const sessions = await Promise.all(liveSessions.stats().map(async (session) => {
      const head = await chatHeadOf(session.chatKey);
      return {
        ...session,
        chatTitle: head.title,
        taskId: head.taskId,
        // Ход может идти и вне живой сессии (её тумблер выключили после старта), поэтому
        // занятость сверяем с реестром ходов, а не только с признаком самого пула.
        running: activeRuns.has(session.chatKey) || turnLocks.isBusy({ chatKey: session.chatKey })
          || backgroundRuns.has(session.chatKey),
      };
    }));
    return {
      enabled: (prefs?.read?.() || {}).chatLiveSessions !== false,
      ...liveSessions.limits(),
      sessions,
    };
  });

  /**
   * Погасить один процесс. По умолчанию отказываем на идущем ходе: убить процесс под
   * работающим агентом — это потерять его работу без предупреждения. Явный `force=1`
   * (второе нажатие человека) сначала обрывает ход, чтобы окно получило понятное
   * «Ход остановлен», а не необъяснимый обрыв.
   */
  fastify.delete<ChatRoute>('/api/chat/sessions/:chatKey', async (request, reply) => {
    const chatKey = String(request.params?.chatKey || '');
    if (!chatKey) return reply.code(400).send({ error: 'bad_chat_key' });
    if (!liveSessions.has(chatKey)) return reply.code(404).send({ error: 'no_live_session' });

    const force = String(request.query?.force || '') === '1';
    const busy = activeRuns.has(chatKey) || turnLocks.isBusy({ chatKey }) || backgroundRuns.has(chatKey);
    if (busy && !force) {
      return reply.code(409).send({
        error: 'chat_busy',
        message: 'в этом чате идёт ход: останови его или погаси сессию вместе с ходом',
      });
    }
    if (busy) {
      const run = activeRuns.get(chatKey);

      dropPending(chatKey, 'Сессия агента погашена');

      if (run) {
        requestRunStop(run, 'session_closed');
      }
    }
    await liveSessions.close(chatKey, force ? 'погашена человеком вместе с ходом' : 'погашена человеком');
    fastify.log.info({ chatKey, forced: busy }, 'чат: живая сессия погашена человеком');
    return { ok: true, forced: busy };
  });

  /**
   * Погасить всё свободное. Занятые ходом сессии пропускаются намеренно: массовое
   * действие не должно молча обрывать работу, поэтому их гасят по одной и осознанно.
   */
  fastify.delete<ChatRoute>('/api/chat/sessions', async () => {
    let closed = 0;
    let skipped = 0;
    let failed = 0;
    for (const session of liveSessions.stats()) {
      const busy = session.busy
        || activeRuns.has(session.chatKey)
        || turnLocks.isBusy({ chatKey: session.chatKey });
      if (busy) {
        skipped += 1;
        continue;
      }

      try {
        await liveSessions.close(session.chatKey, 'погашены свободные сессии');
        closed += 1;
      } catch (error) {
        failed += 1;
        fastify.log.warn({ err: (error as Error).message, chatKey: session.chatKey },
          'чат: живой процесс не подтвердил гашение');
      }
    }

    fastify.log.info({
      closed,
      skipped,
      failed,
    }, 'чат: живые сессии погашены человеком');

    return {
      ok: true,
      closed,
      skipped,
      failed,
    };
  });

  /**
   * Явный «сброс памяти» из UI. Для Kimi одного client-side `sessionId = null`
   * недостаточно: resume id принадлежит sidecar-у сервера и намеренно не доверяет
   * браузеру. Поэтому пользовательское действие подтверждается отдельным API-вызовом,
   * который только инвалидирует binding этого же сохранённого чата.
   */
  fastify.post<ChatRoute>('/api/chat/session/reset', async (request, reply) => {
    const chatKey = String(request.body?.chatKey || '');

    if (!chatKey) {
      return reply.code(400).send({ error: 'bad_chat_key' });
    }

    if (!await history.readMetadata(chatKey)) {
      return reply.code(404).send({ error: 'unknown_chat' });
    }

    const busy = () => workdirTransitions.isBusy(chatKey) || acceptedTurns.get(chatKey)
      || clearingOrDeletingChats.has(chatKey) || archivingChats.has(chatKey) || turnLocks.isBusy({ chatKey })
      || backgroundRuns.has(chatKey);

    if (busy()) {
      return reply.code(409).send({ error: 'chat_busy', message: 'Сначала дождитесь окончания хода.' });
    }

    // Проверка каталога может ждать холодного реестра. Держим её вне
    // блокировки, затем повторно проверяем занятость перед входом в очередь.
    if (request.body.nextOptions !== undefined) {
      if (!await fastify.supportsChatOptions?.(request.body.nextOptions)) {
        return reply.code(409).send({ error: 'chat_options_unavailable' });
      }
      if (busy()) {
        return reply.code(409).send({ error: 'chat_busy', message: 'Сначала дождитесь окончания хода.' });
      }
    }

    return turnLocks.run({ chatKey }, async () => {
      const record = await history.readMetadata(chatKey);

      if (!record) {
        return reply.code(404).send({ error: 'unknown_chat' });
      }
      const requestedRef = normalizeModelRef(request.body?.modelRef);

      if (request.body.expectedRevision !== undefined && request.body.expectedRevision !== record.revision) {
        return reply.code(409).send({ error: 'chat_changed' });
      }
      if (requestedRef && !sameModelRef(record.modelRef, requestedRef)) {
        return reply.code(409).send({ error: 'stale_chat_model', message: 'Модель изменена в другом окне.' });
      }

      await resetWorkspaceMemory(record);

      const binding = await bindingStore.read(chatKey);

      await historyWriter.mutateChat(chatKey, (current) => ({
        ...EMPTY_WORKDIR_MEMORY,
        executionRunId: null,
        workdirState: {
          ...current.workdirState,
          seed: '',
          seedClaim: null
        },
      }));

      return {
        ok: true,
        reset: true,
        generation: binding?.generation ?? null
      };
    });
  });

  /**
   * Стоп: агент ушёл не туда или завис. Executor, который поддерживает AbortSignal,
   * убивает процесс CLI — ход завершится
   * ошибкой `stopped`, и чат покажет «Ход остановлен» вместо бесконечного «думает…».
   * Ждущий ответа запрос разрешения тоже снимаем: отвечать уже некому.
   */
  async function stopCurrentChat(chatKey: string) {
    const run = activeRuns.get(chatKey);

    if (!run) {
      const identity = backgroundRuns.runningIdentity(chatKey);

      if (!identity) {
        return { ok: false, reason: 'нет активного хода' };
      }

      dropPending(chatKey, 'Фоновый ход остановлен пользователем');

      if (!liveSessions.interruptBackground(identity)) {
        return { ok: false, reason: 'процесс фонового хода уже закрыт' };
      }

      const timer = setTimeout(() => {
        if (backgroundRuns.runningIdentity(chatKey)?.runId === identity.runId) {
          void liveSessions.closeGeneration(identity, 'фоновый ход не ответил на стоп');
        }
      }, backgroundStopGraceMs);

      timer.unref?.();

      return {
        ok: true,
        source: 'background',
        runId: identity.runId,
      };
    }
    dropPending(chatKey, 'Ход остановлен пользователем');
    requestRunStop(run, 'user_stop');
    return { ok: true };
  }

  fastify.post<ChatRoute>('/api/chat/stop', async (request, reply) => {
    const chatKey = String(request.body?.chatKey || '');
    const expected = request.body?.expected as { runId?: unknown; queued?: unknown } | undefined;

    if (expected === undefined) {
      return stopCurrentChat(chatKey);
    }

    return inAdmissionOrder(chatKey, async () => {
      const runId = activeRuns.get(chatKey)?.runId || backgroundRuns.runningIdentity(chatKey)?.runId || null;
      const queued = turnLedger.queued(chatKey);
      const ids = queued.map((entry) => entry.turnId).sort();

      if (!expected || expected.runId !== runId || !Array.isArray(expected.queued)
        || expected.queued.some((id) => typeof id !== 'string')
        || JSON.stringify([...expected.queued].sort()) !== JSON.stringify(ids)) {
        return reply.code(409).send({
          error: 'state_changed',
          message: 'Запуск или очередь изменились; обновите карточку.',
        });
      }

      // Проверка, блокирование queued и abort выполняются без await между ними.
      // Барьер запуска временный, журнал получает done после записи итога в ленту.
      // Сбой одного queued результата не мешает записать итог остальным остановленным ходам.
      queued.forEach((entry) => stoppedQueuedTurns.add(entry.turnId));

      const result = await stopCurrentChat(chatKey);

      const results = await Promise.allSettled(queued.map(async (entry) => {
        try {
          await failTurn(entry, 'Ход из очереди остановлен пользователем.', { stopped: true });
        } finally {
          if (turnLedger.get(entry.turnId)?.state === 'done') {
            stoppedQueuedTurns.delete(entry.turnId);
          }
        }
      }));


      for (const settled of results) {
        if (settled.status === 'rejected') {
          throw settled.reason;
        }
      }

      return { ...result, ok: result.ok || queued.length > 0 };
    });
  });

  // ── Всплывашка разрешений и диалог с агентом: ожидающие ответа пользователя запросы ──
  // pid → { resolve, direct, isQuestion, tool, input, chatKey, at }
  // `direct` — исполнитель ждёт ответа сам (например, Kimi по ACP),
  // без локального HTTP MCP-процесса Claude. От него зависит только ФОРМА ответа, поэтому
  // вендорных веток здесь нет: новый исполнитель ничего не добавляет в ядро.
  const pendingPerms = permissionQueue.entries;
  const questionHolds = new Map<string, {
    count: number;
    desired: { available: boolean; reason?: InTurnUnavailableReason };
  }>();

  /**
   * Пока открыт вопрос агента, обычное уточнение не должно стать ответом на него.
   * Последний закрытый вопрос возвращает готовность, которую запросил транспорт.
   */
  function holdInTurnForQuestion(chatKey: string | undefined): () => void {
    const runId = activeRuns.get(chatKey)?.runId;

    if (!runId || !inTurnMessages.hasRun(runId)) {
      return () => {};
    }

    const current = questionHolds.get(runId);

    if (current) {
      current.count += 1;
    } else {
      const availability = inTurnMessages.availability(runId);

      questionHolds.set(runId, {
        count: 1,
        desired: {
          available: availability?.available === true,
          ...(availability?.reason ? { reason: availability.reason } : {}),
        },
      });
    }

    inTurnMessages.setAvailability(runId, false, 'awaiting_answer');

    return () => {
      const hold = questionHolds.get(runId);

      if (!hold || --hold.count > 0) {
        return;
      }

      questionHolds.delete(runId);

      if (activeRuns.get(chatKey)?.runId === runId) {
        inTurnMessages.setAvailability(runId, hold.desired.available, hold.desired.reason);
      }
    };
  }

  function publishInTurnAvailability(runId: string, status: {
    available: boolean;
    reason?: InTurnUnavailableReason;
  }): void {
    const hold = questionHolds.get(runId);

    if (hold) {
      hold.desired = status;
      inTurnMessages.setAvailability(runId, false, 'awaiting_answer');

      return;
    }

    inTurnMessages.setAvailability(runId, status.available, status.reason);
  }
  // Ждём ответ СКОЛЬКО НУЖНО: «не успел за 4 минуты» — не повод продолжать без человека.
  // Сутки — верхняя граница здравого смысла, столько же держит вызов сам CLI
  // (MCP_TOOL_TIMEOUT, см. runChat). Раньше снимает только «стоп» или конец хода.
  const PERM_WAIT_MS = PERMISSION_WAIT_MS;

  permissionQueue.subscribe?.((event) => {
    const origin = event.origin || event.entry?.origin;
    if (!['ssh', 'db'].includes(origin!)) {
      return;
    }
    if (event.type === 'waiting') {
      fastify.sse.broadcast(`${origin}-permission`, { pid: event.entry!.pid });
    } else {
      fastify.sse.broadcast('chat-permission-done', { pid: event.pid });
      fastify.sse.broadcast(`${origin}-permission`, { pid: event.pid });
    }
  });

  /** Снять висящие запросы чата: ход кончился или остановлен — отвечать уже некому. */
  function dropPending(chatKey: string, message: string) {
    for (const [pid, p] of pendingPerms) {
      if (p.chatKey !== chatKey) continue;
      if (['ssh', 'db'].includes(p.origin!)) {
        permissionQueue.cancel(pid, { allow: false, error: 'session_lost' });
        continue;
      }
      pendingPerms.delete(pid);
      p.cleanup?.();
      p.resolve(p.direct
        ? { outcome: { outcome: 'cancelled' }, allow: false, message }
        : { behavior: 'deny', message });
      fastify.sse.broadcast('chat-permission-done', { pid });
    }
  }

  /**
   * Та же всплывашка возвращает ответ непосредственно исполнителю, например через ACP reverse-RPC Kimi.
   * Этот путь обходится без локального HTTP MCP-процесса, который нужен Claude.
   */
  function requestDirectInteraction(
    presentation: InteractionPresentation, chatKey: string | undefined,
  ): Promise<InteractionDecision> {
    const pid = `p${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
    const at = Date.now();
    const isQuestion = !!presentation?.isQuestion;
    const releaseQuestion = isQuestion && presentation.blocking !== false
      ? holdInTurnForQuestion(chatKey) : () => {};
    const presentationActions = Array.isArray(presentation?.actions)
      && presentation.actions.length
      ? presentation.actions
      : (presentation?.structured === true ? ['accept', 'cancel'] : []);
    const input = isQuestion
      ? {
        questions: presentation.questions || [],
        prompt: String(presentation?.prompt || ''),
        source: String(presentation?.source || ''),
        structured: presentation?.structured === true,
        actions: presentationActions,
      }
      : (presentation?.input || {});
    const tool = presentation?.tool || 'Действие агента';
    return new Promise<InteractionDecision>((resolve) => {
      const entry: PendingInteraction = {
        resolve,
        direct: true,
        acceptsComment: !!presentation?.acceptsComment,
        // Свой текст в ответе на вопрос — тоже свойство канала: ACP-мост Kimi
        // возвращает только выбранный optionId, поэтому текст туда не влезает.
        // Умолчание «влезает» оставляет прежнее поведение остальным исполнителям.
        acceptsText: presentation?.acceptsText !== false,
        structuredAnswers: presentation?.structuredAnswers === true,
        canRemember: presentation?.canRemember !== false,
        isQuestion,
        tool,
        input,
        chatKey: chatKey || '',
        at,
        cleanup: null,
      };
      const signal = presentation?.signal;
      if (signal?.aborted) {
        resolve({ action: 'cancel', outcome: { outcome: 'cancelled' }, allow: false });
        return;
      }
      if (signal?.addEventListener) {
        const onAbort = () => {
          if (pendingPerms.get(pid) !== entry) return;
          pendingPerms.delete(pid);
          entry.cleanup?.();
          resolve({ action: 'cancel', outcome: { outcome: 'cancelled' }, allow: false });
          fastify.sse.broadcast('chat-permission-done', { pid });
        };
        signal.addEventListener('abort', onAbort, { once: true });
        entry.cleanup = () => signal.removeEventListener('abort', onAbort);
      }
      pendingPerms.set(pid, entry);
      if (isQuestion) {
        fastify.sse.broadcast('chat-question', {
          pid,
          chatKey: chatKey || '',
          questions: input.questions,
          prompt: input.prompt,
          source: input.source,
          structured: input.structured,
          actions: input.actions,
          at,
        });
      } else {
        fastify.sse.broadcast('chat-permission', {
          pid, tool, input, canRemember: entry.canRemember, chatKey: chatKey || '', at,
        });
      }
    }).finally(releaseQuestion);
  }

  /**
   * Шапка чата для висящего спроса: название и задача. Своего стора у окна GrigDesk
   * достаточно, но у ВНЕШНИХ потребителей (телеграм-пульт) истории нет вовсе, и вопрос
   * «Что именно выпиливаем?» без имени чата не отвечаем — их у человека несколько.
   * Кэш короткий: `/api/chat/waiting` зовёт каждое окно на каждый `hello`, а чтение
   * файла на этом пути не должно дорожать от числа окон.
   */
  const waitingChatInfo = new Map<string, ChatHead & { at: number }>(); // chatKey → { at, title, taskId }
  const WAITING_INFO_TTL_MS = 30_000;
  async function chatHeadOf(chatKey: string | undefined): Promise<ChatHead> {
    if (!chatKey) return { title: '', taskId: null };
    const cached = waitingChatInfo.get(chatKey);
    if (cached && Date.now() - cached.at < WAITING_INFO_TTL_MS) return cached;
    let head: ChatHead & { at: number } = { at: Date.now(), title: '', taskId: null };

    try {
      const chat = await history.readMetadata(chatKey);
      if (chat) {
        head = {
          at: Date.now(),
          title: typeof chat.title === 'string' ? chat.title : '',
          taskId: chat.taskId == null ? null : String(chat.taskId),
        };
      }
    } catch (errorValue) {
      const error = errorValue as ChatFailure;
      fastify.log.warn({ err: error.message }, 'шапка чата для висящего спроса не прочиталась');
    }
    waitingChatInfo.set(chatKey, head);
    if (waitingChatInfo.size > 200) {
      for (const [key, value] of waitingChatInfo) {
        if (Date.now() - value.at >= WAITING_INFO_TTL_MS) waitingChatInfo.delete(key);
      }
    }
    return head;
  }

  // Что сейчас ждёт человека — чтобы окно после F5 (и второе окно) подняло всплывашки:
  // SSE доставляет событие один раз, а запрос висит, пока на него не ответят.
  fastify.get<ChatRoute>('/api/chat/waiting', async (request) => {
    const included = new Set(String(request.query?.include || '').split(',').filter(Boolean));
    const includeSupervised = request.authKind === 'session';
    const entries = [...pendingPerms.entries()].filter(([, pending]) => (
      !['ssh', 'db'].includes(pending.origin!)
      || (includeSupervised && !pending.dbReview && included.has(pending.origin!))
    ));
    return {
      waiting: await Promise.all(entries.map(async ([pid, p]) => {
      const head = await chatHeadOf(p.chatKey);
      if (['ssh', 'db'].includes(p.origin!)) {
        return {
          pid,
          origin: p.origin,
          chatKey: p.chatKey,
          at: p.at,
          chatTitle: head.title,
          taskId: head.taskId,
          canRemember: false,
          ...p.presentation,
        };
      }

      return {
        pid,
        chatKey: p.chatKey,
        at: p.at,
        version: waitingIdentity(p),
        direct: p.direct === true,
        acceptsComment: !p.direct || p.acceptsComment === true,
        acceptsText: !p.direct || p.acceptsText === true,
        chatTitle: head.title,
        taskId: head.taskId,
        ...(p.isQuestion ? {
          questions: p.input?.questions || [],
          prompt: p.input?.prompt || '',
          source: p.input?.source || '',
          structured: p.input?.structured === true,
          actions: p.input?.actions || [],
        } : {
          tool: p.tool,
          input: p.input,
          canRemember: p.canRemember !== false,
        }),
      };
      })),
    };
  });

  /**
   * Ответ пользователя на вопрос агента (AskUserQuestion) в виде текста для агента.
   * ПОЧЕМУ deny: в headless-режиме сам инструмент отвечать некому — выполненный
   * AskUserQuestion возвращает агенту пустое «User has answered your questions: .».
   * Единственный канал, по которому текст доезжает дословно, — message отказа
   * (проверено: агент читает его как обычный результат инструмента и продолжает).
   */
  function answerText(answers: AnswerInput[] | undefined) {
    const lines = (answers || [])
      .filter((a) => a && (a.selected?.length || a.text))
      .map((a) => `• ${a.header || a.question || 'ответ'}: ${[...(a.selected || []), a.text].filter(Boolean).join(', ')}`);
    if (!lines.length) return 'Пользователь не стал отвечать на вопрос. Действуй по своему усмотрению или спроси иначе.';
    return `Ответ пользователя из GrigDesk:\n${lines.join('\n')}\nПродолжай с учётом этого ответа, повторно спрашивать не нужно.`;
  }

  /**
   * Текст отказа для агента. Пояснение из модалки прилагаем дословно — иначе агент
   * получает голое «отклонил» и не знает, что менять (для плана это разница между
   * доработкой по замечаниям и гаданием). Канал тот же, что у ответов на вопросы.
   */
  function denyText(tool: string | undefined, comment: string) {
    if (!comment) return 'Пользователь отклонил действие в GrigDesk';
    return tool === 'ExitPlanMode'
      ? `Пользователь отправил план на доработку. Что изменить: ${comment}`
      : `Пользователь отклонил действие в GrigDesk. Пояснение: ${comment}`;
  }

  // Сюда стучится permission-mcp.js (child-процесс claude). Держим запрос открытым,
  // пока пользователь не нажмёт кнопку во всплывашке / не ответит на вопрос (или таймаут).
  fastify.post<ChatRoute>('/api/chat/permission-request', async (request, reply) => {
    const { tool_name, input, chatKey } = request.body || {};

    if (request.routePermissionChat
      && (chatKey !== request.routePermissionChat || !activeRuns.has(chatKey))) {
      return reply.code(403).send({ error: 'route_chat_scope_mismatch' });
    }

    const pid = `p${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
    // Вопрос агента — не разрешение, а диалог: показываем варианты, а не «разрешить/отклонить».
    const isQuestion = tool_name === 'AskUserQuestion';
    const releaseQuestion = isQuestion ? holdInTurnForQuestion(chatKey) : () => {};
    const at = Date.now();
    return new Promise((resolve) => {
      // chatKey запоминаем, чтобы «стоп» и конец хода сняли именно запросы этого чата.
      pendingPerms.set(pid, { resolve, provider: 'claude', isQuestion, tool: tool_name || '?', input: input || {}, chatKey: chatKey || '', at });
      // Агент умер, пока мы ждали человека (упал, убит извне) — снимаем спрос сами,
      // иначе он остался бы висеть на экране навсегда: отвечать в мёртвый процесс некому.
      //
      // Слушаем ОТВЕТ, а не запрос. `request.raw` здесь — уже дочитанный поток тела:
      // json-парсер Fastify высасывает его до конца ДО обработчика, поток автоуничтожается
      // и шлёт свой 'close' на ближайшем тике — то есть сразу, при живом агенте. С
      // `request.raw.on('close')` каждый вопрос мгновенно отклонялся с «Агент отключился»,
      // а всплывашка успевала лишь мигнуть на экране. У `reply.raw` 'close' означает то,
      // что нужно: ответ дописан (тогда pid уже снят — сработает guard ниже) либо
      // соединение оборвалось раньше времени, то есть агента не стало.
      // На GET без тела (SSE, plugins/sse.js) подвоха нет: там тело никто не читает.
      reply.raw.on('close', () => {
        if (!pendingPerms.has(pid)) return;
        pendingPerms.delete(pid);
        fastify.sse.broadcast('chat-permission-done', { pid });
        resolve({ behavior: 'deny', message: 'Агент отключился' });
      });
      if (isQuestion) {
        fastify.sse.broadcast('chat-question', { pid, chatKey: chatKey || '', questions: input?.questions || [], at });
      } else {
        fastify.sse.broadcast('chat-permission', { pid, tool: tool_name || '?', input: input || {}, chatKey: chatKey || '', at });
      }
    }).finally(releaseQuestion);
  });

  // Ответ пользователя из браузера: разрешение (allow) либо ответы на вопросы (answers).
  fastify.post<ChatRoute>('/api/chat/permission/:pid', async (request, reply) => {
    const pid = String(request.params.pid);
    const p = pendingPerms.get(pid);
    if (!p) return reply.code(404).send({ error: 'not_found' });
    if (['ssh', 'db'].includes(p.origin!)) {
      return reply.code(409).send({ error: 'origin_mismatch' });
    }
    const body = request.body || {};

    if (body.expectedVersion !== undefined && body.expectedVersion !== waitingIdentity(p)) {
      return reply.code(409).send({
        error: 'state_changed',
        message: 'Запрос изменился; перечитайте его перед решением.',
      });
    }

    let structuredDecision = null;
    if (p.direct && p.isQuestion && p.structuredAnswers) {
      const action = typeof body.action === 'string' ? body.action : '';
      const actions = Array.isArray(p.input?.actions) ? p.input.actions : [];
      if (!actions.includes(action)) {
        return reply.code(400).send({ error: 'invalid_action' });
      }
      if (action === 'accept') {
        const validated = validateStructuredAnswers(
          p.input?.questions || [],
          Array.isArray(body.answers) ? body.answers : [],
        );
        if (!validated.ok) return reply.code(400).send({ error: validated.error });
        structuredDecision = { action, answers: validated.answers };
      } else {
        structuredDecision = { action, answers: [] };
      }
    }
    pendingPerms.delete(pid);
    p.cleanup?.();
    fastify.sse.broadcast('chat-permission-done', { pid });
    // Пояснение к отказу из модалки. У claude едет агенту в deny-message (канал ответов
    // на вопросы), у прямых исполнителей отдельного текстового канала нет — фронт по
    // флагу commentDelivered отправит его отдельным сообщением в очередь чата.
    const comment = String(body.comment || '').trim().slice(0, 4000);
    if (p.direct && p.isQuestion) {
      if (p.structuredAnswers) {
        p.resolve(structuredDecision!);
        return { ok: true };
      }
      const answers = Array.isArray(body.answers) ? body.answers : [];
      const text = answers.map((answer) => answer?.text || '').find(Boolean) || '';

      p.resolve({
        selected: answers.flatMap((answer) => answer?.selected || []).filter(Boolean),
        text,
        rawAnswers: answers,
      });
      // Свой текст в ответе доезжает не всегда (см. acceptsText): молчаливая потеря
      // выглядела бы как «агент проигнорировал ответ», поэтому говорим прямо — фронт
      // отправит его обычным сообщением в очередь чата.
      return text && !p.acceptsText ? { ok: true, textDelivered: false } : { ok: true };
    } else if (p.direct) {
      // `remember` («разрешать до конца сессии») и `choice` (кнопка плана) — часть
      // ответа КАНАЛУ: у ACP это выбор конкретного optionId (allow_always, plan_*),
      // а не отдельная политика GrigDesk. Исполнитель, который таких вариантов не
      // предлагает, поля просто игнорирует.
      p.resolve({
        allow: body.allow === true,
        comment,
        remember: p.canRemember !== false && body.remember === true,
        choice: typeof body.choice === 'string' ? body.choice.slice(0, 100) : '',
      });
      // Дойдёт ли пояснение до агента — свойство КАНАЛА, а не вендора: ACP-outcome Kimi
      // текста не несёт, а другой канал может передавать его. Канал сам об этом и
      // сообщает при создании запроса (presentation.acceptsComment).
      return comment && !p.acceptsComment ? { ok: true, commentDelivered: false } : { ok: true };
    } else if (p.isQuestion) {
      p.resolve({ behavior: 'deny', message: answerText(body.answers) });
    } else {
      p.resolve(body.allow
        ? { behavior: 'allow', updatedInput: p.input }
        : { behavior: 'deny', message: denyText(p.tool, comment) });
    }
    return { ok: true };
  });

  // ── Итог хода: автор ленты пишет его сам (контракт §3, §8, §10) ──────────────────
  /**
   * Чем кончился ход — для журнала: стоп, ошибка или ответ. По этой отметке после F5
   * видно, что ход закончен и как, даже если окно не видело его живьём.
   */
  function outcomeOf(result: Record<string, unknown>): string {
    if (result.interruptedBy === 'server_shutdown') {
      return 'interrupted';
    }
    if (result.stopped) {
      return 'stopped';
    }

    return result.role === 'error' ? 'error' : 'reply';
  }

  /**
   * Закрытие дожидается начатой записи вместе с резервом и журналом.
   * После снятия владения никакой поздний ответ уже не создаёт turn-results.
   */
  function settleTurnToTape(...input: Parameters<typeof commitTurn>) {
    return finalWrites.run({ chatKey: input[0] || input[1] }, () => commitTurn(...input));
  }

  /**
   * Финал хода в ленте: барьер счётчиков, durable-запись итога и отметка журнала.
   * Ключ runId+turnId идемпотентен: автопродолжение цепочки и повтор слива
   * обновляют ту же запись. chat-store окно получит из события writer.
   */
  async function commitTurn(
    chatKey: string,
    turnId: string,
    result: Record<string, unknown>,
    { updateChatMeta = true, importing = false, workdir, liveStepEnd }: {
      updateChatMeta?: boolean;
      importing?: boolean;
      liveStepEnd?: number;
      workdir?: TurnWorkspace;
    } = {},
  ) {
    const active = activeRuns.get(chatKey);
    const activeRunId = active && (!turnId || active.turnId === turnId) ? active.runId : '';
    const known = turnId ? await turnLedger.lookup(turnId) : null;
    const entry = known?.chatKey === chatKey ? known : null;
    const runId = String(result.runId || entry?.runId || activeRunId);
    // У восстановленного хода может остаться только журнал. Синхронный и фоновый
    // запуски передают ту же пару с итогом, без обращения к текущей шапке чата.
    const storedRef = entry && (!entry.runId || entry.runId === runId) ? entry.modelRef : null;
    const modelRef = normalizeModelRef(storedRef) ?? normalizeModelRef(result.modelRef);
    const contextUsage = normalizeContextUsage(result);

    await historyWriter.flush(chatKey).catch((error) => {
      fastify.log.warn({ err: (error as Error)?.message, chatKey },
        'чат: барьер usage перед финалом не выполнен');
    });

    const contextCache = normalizeContextCache(result.contextCache);
    const sessionId = result.sessionId === undefined && workdir
      ? active?.sessionId || null : result.sessionId;
    const card = updateChatMeta ? {
      ...contextUsage,
      ...(result.role === 'error' && !result.sessionReset && runId
        && (contextCache || Object.keys(contextUsage).length) ? { executionRunId: runId } : {}),
      ...(contextCache || result.contextCache === null ? { contextCache } : {}),
      ...(sessionId !== undefined ? { sessionId: String(sessionId || '') || null } : {}),
    } : undefined;
    const final: TurnFinal = {
      replay: importing,
      liveStepEnd,
      generation: entry ? entry.historyClearId || ''
        : activeRunId === runId ? active?.historyClearId : undefined,
      workdir: updateChatMeta ? workdir : undefined,
      card,
      role: result.role === 'error' ? 'error' : result.role === 'note' ? 'note' : 'assistant',
      runId,
      turnId,
      text: String(result.reply ?? result.text ?? ''),
      ...(Array.isArray(result.steps) ? { steps: result.steps as ChatStep[] } : {}),
      usage: {
        ...contextUsage,
        ...(result.cost !== undefined && result.cost !== null ? { cost: result.cost } : {}),
        ...(result.tokensIsEstimate === true ? { tokensIsEstimate: true } : {}),
        at: Number(result.at || Date.now()),
      } as UsageSnapshot,
      ...(result.sessionId !== undefined
        ? { sessionId: result.sessionId == null ? null : String(result.sessionId) } : {}),
      ...(result.stopped ? { stopped: true } : {}),
      ...(result.interruptedBy ? { interruptedBy: String(result.interruptedBy) } : {}),
      ...(modelRef ? { modelRef } : {}),
      ...(result.model !== undefined ? { model: result.model == null ? null : String(result.model) } : {}),
      ...(result.actualModel !== undefined
        ? { actualModel: result.actualModel == null ? null : String(result.actualModel) } : {}),
      ...(result.effort !== undefined
        ? { effort: result.effort == null ? null : String(result.effort) } : {}),
      ...(result.assistantMessageId !== undefined
        ? { assistantMessageId: String(result.assistantMessageId || '') } : {}),
      ...(typeof result.autoContinued === 'number' ? { autoContinued: result.autoContinued } : {}),
      ...(typeof result.deliveryFailure === 'boolean' ? { deliveryFailure: result.deliveryFailure } : {}),
      at: Number(result.at || Date.now()),
    };

    try {
      const live = active?.runId === runId ? active.historySteps : undefined;
      const boundary = await live?.final(final.steps);

      // Исполнитель вправе не дублировать уже показанные действия в итоге.
      // При отказе записи сохраняем окно только своего хода, включая резерв.
      if (!importing && activeRunId === runId && live && !boundary) {
        Object.assign(final, live.unconfirmed(final.steps));
      }

      const append = () => historyWriter.appendFinal(chatKey, final, boundary);

      await append().catch((error) => {
        fastify.log.warn({
          err: (error as Error)?.message,
          chatKey,
        }, 'чат: повтор записи финала и контекста');

        return append();
      });
    } catch (error) {
      if (turnId && entry && !importing) {
        const file = path.join(turnResultsDir, turnId + '.json');
        const saved = {
          ...result,
          ...(final.steps?.length ? { steps: final.steps } : {}),
          historyLiveStepEnd: final.liveStepEnd,
          modelRef: final.modelRef,
          sessionId,
          historyCompletion: workdir && {
            workspaceKey: workdir.workspace.workspaceKey,
            previousRunId: workdir.previousRunId,
            consumeSeed: workdir.consumeSeed,
          },
          id: turnId,
          chatKey,
          turnId,
          runId,
          reply: final.text,
          at: final.at,
        };

        try {
          await assertFreeReceipt(turnResultsDir, file);
          await writeDurableFile(file, JSON.stringify(saved));
        } catch (backupError) {
          fastify.log.error({
            err: backupError,
            chatKey,
            turnId,
          }, 'чат: итог не записан в резервный файл');
        }
      }

      throw new ChatFinalWriteError('Итог хода не записан в ленту.', { cause: error });
    }

    if (turnId && entry) {
      await turnLedger.update(turnId, {
        state: 'done',
        finishedAt: Date.now(),
        outcome: outcomeOf(result),
        ...(runId ? { runId } : {}),
      }).catch((error) => {
        fastify.log.error({ turnId, err: (error as Error)?.message }, 'чат: журнал хода не обновлён');
      });
    }
  }

  /**
   * Ошибка-итог ходу, который так и не дошёл до исполнителя в этом процессе (остановка,
   * падение прошлого процесса). С interruptedBy окно предложит «Продолжить ход».
   */
  async function failTurn(entry: TurnEntry, message: string, extra: Record<string, unknown> = {}) {
    await settleTurnToTape(entry.chatKey, entry.turnId, {
      chatKey: entry.chatKey,
      role: 'error',
      reply: message,
      ...(entry.runId ? { runId: entry.runId } : {}),
      ...extra,
      at: Date.now(),
    });

    announceDone({
      chatKey: entry.chatKey,
      turnId: entry.turnId,
      queued: turnLedger.queued(entry.chatKey).length,
      at: Date.now(),
    });
  }

  // Однократный итог на ход: несколько путей дозаписи (refuse, отказ подготовки,
  // страховка finally) не должны давать окнам два chat-done под одним turnId.
  const doneAnnounced = new Set<string>();

  /**
   * Ровно один chat-done на ход: несколько путей дозаписи (отказ подготовки,
   * страховка finally, refuse) не должны давать окнам два конца под одним turnId.
   */
  function announceDone(data: Record<string, unknown>): void {
    if (typeof data.turnId === 'string') {
      const turn = turnLedger.get(data.turnId);

      if (turn && turn.state !== 'done') {
        return;
      }
    }

    const key = data.turnId ? `t:${data.turnId}` : `r:${data.runId || ''}:${data.chatKey || ''}`;

    if (doneAnnounced.has(key)) {
      return;
    }

    doneAnnounced.add(key);

    if (doneAnnounced.size > 2048) {
      for (const old of doneAnnounced) {
        doneAnnounced.delete(old);

        if (doneAnnounced.size <= 1024) {
          break;
        }
      }
    }

    fastify.sse.broadcast('chat-done', data);
  }

  /**
   * Все принятые, но не начатые ходы получают явную ошибку (остановка сервера). Сбой
   * записи одного итога не останавливает остальные: каждое окно ждёт своего ответа.
   */
  async function refuseQueuedTurns(message: string) {
    for (const entry of turnLedger.queued()) {
      // Пока писались предыдущие итоги, ход мог дождаться очереди и получить свой.
      if (turnLedger.get(entry.turnId)?.state !== 'queued') {
        continue;
      }

      try {
        await failTurn(entry, message);
      } catch (error) {
        fastify.log.error(
          { turnId: entry.turnId, err: (error as Error)?.message },
          'чат: итог хода из очереди не записан',
        );
      }
    }
  }

  /** Model/chat identity без side effects binding-а: preflight companion-чата использует
   * этот срез до очереди и до любого session state. */
  async function resolveModelTarget(
    opts: ChatTurnInput, knownRecord: StoredChat | null | undefined = undefined,
  ): Promise<ModelTarget | TargetFailure> {
    const registry = await modelsRegistry(config);
    const chatKey = String(opts.chatKey || '');
    const record = knownRecord === undefined
      ? (chatKey ? await history.readMetadata(chatKey) : null)
      : knownRecord;

    if (chatKey && !record) {
      return { ok: false, error: 'unknown_chat', message: 'чат ещё не сохранён на сервере' };
    }

    const requestedRef = normalizeModelRef(opts.modelRef);

    if (record?.modelRef && requestedRef && !sameModelRef(record.modelRef, requestedRef)) {
      writeOperationalEvent('chat.model.refused', 40, { reason: 'stale_chat_model' });

      return {
        ok: false,
        error: 'stale_chat_model',
        message: 'модель чата уже изменена в другом окне; перечитай чат перед запуском',
      };
    }
    // При наличии chatKey источником является только сохранённая запись. Legacy-поля
    // запроса допускаются лишь для старых вызовов без chat record.
    const resolution = record
      ? resolveModelRef(record.modelRef, registry)
      : (requestedRef
        ? resolveModelRef(requestedRef, registry)
        : resolveLegacyModel(opts.model, registry));

    if (!resolution.ok) {
      if (resolution.error === 'unknown_provider' || resolution.error === 'unknown_model'
        || resolution.error === 'ambiguous_model') {
        const provider = (record ? normalizeModelRef(record.modelRef) : requestedRef)?.provider;
        const registered = provider && Object.hasOwn(registry, provider);

        writeOperationalEvent('chat.model.refused', 40, {
          reason: resolution.error,
          ...(registered ? { provider, modelCount: registry[provider]?.length ?? 0 } : {}),
        });
      }

      const messages: Record<string, string> = {
        invalid_model_ref: 'ссылка на модель повреждена',
        missing_model: 'модель чата не выбрана',
        ambiguous_model: 'legacy model неоднозначна — выбери provider и модель заново',
        unknown_provider: 'исполнитель модели неизвестен',
        unknown_model: 'модель отсутствует в актуальном реестре',
      };
      return {
        ok: false,
        error: resolution.error,
        message: messages[resolution.error] || 'модель чата нельзя разрешить',
      };
    }
    // Нечат-модель (видео, речь, эмбеддинги) видна только под «Показывать все модели»;
    // запуск отвергается до очереди и session state с причиной из каталога.
    if (resolution.model.nonChat) {
      return {
        ok: false,
        error: 'non_chat_model',
        message: resolution.model.nonChatReason || 'Модель не предназначена для текстового чата',
      };
    }
    const provider = resolution.modelRef.provider;
    return {
      ok: true,
      record,
      provider,
      model: resolution.modelRef.model,
      modelInfo: resolution.model,
    };
  }

  async function resolveRunTarget(
    opts: ChatTurnInput, modelTarget: ModelTarget | TargetFailure | null = null,
  ): Promise<RunTarget | TargetFailure> {
    const resolved = modelTarget || await resolveModelTarget(opts);
    if (!resolved.ok) return resolved;
    const {
      record, provider, model, modelInfo,
    } = resolved;
    const chatKey = String(opts.chatKey || '');
    let binding = null;
    let sessionId = record?.workdirState ? record.sessionId || null : opts.sessionId || null;
    const providerExecutor = await executorResolver(provider);
    if (providerExecutor?.sessionBinding) {
      if (record?.surface !== 'chats') {
        return {
          ok: false,
          error: 'provider_surface_denied',
          message: 'Исполнитель с server-owned сессией доступен только пользовательским чатам',
        };
      }
      binding = await bindingStore.read(chatKey!);
      // Клиентский sessionId никогда не участвует в provider resume. При живом binding
      // несовпадающее значение считаем forged/stale. Пустой binding — намеренная
      // инвалидация после reset/пустого хода: старый id из отставшего окна безопасно
      // игнорируем, потому что executor всё равно получит null и создаст новую session.
      if (opts.sessionId && (!binding || (binding.sessionId && opts.sessionId !== binding.sessionId))) {
        return { ok: false, error: 'forged_session', message: 'sessionId не принадлежит этому чату' };
      }
      sessionId = binding?.sessionId || null;
    }
    return {
      ok: true,
      record,
      binding,
      provider,
      model,
      modelInfo,
      sessionId,
    };
  }

  async function routeProfileExists(profile: unknown): Promise<boolean> {
    return typeof profile === 'string' && PROFILE_RE.test(profile)
      && (await listProjects(config, prefs, 'active')).includes(profile);
  }

  function companionFailure(error: string, message: string, statusCode = 409): TargetFailure {
    return { ok: false, statusCode, error, message };
  }

  /**
   * Durable identity companion-чата определяет маршрут хода: общий разговор идёт только
   * через `/api/chat`, задачный — только через `/api/tasks/<id>/chat`. Проверка выполняется
   * до очереди, binding и любого session state; повреждённая запись не становится
   * execution identity.
   */
  async function companionScopePreflight(opts: ChatTurnInput): Promise<CompanionPreflight | TargetFailure> {
    const chatKey = String(opts.chatKey || '');
    const record = chatKey ? (await history.webEntry(chatKey))?.chat ?? null : null;

    if (record?.purpose === ROUTE_CHAT_PURPOSE) {
      const profile = routeChatProfile(record);

      if (!profile || opts.id || !internalToken || !await routeProfileExists(profile)) {
        return companionFailure('route_chat_scope_mismatch', 'Профиль чата маршрутов недоступен.');
      }
    }
    if (record?.purpose !== 'companion') return { ok: true, record };

    let recordTaskId;
    let expectedIdentity = '';
    try {
      recordTaskId = normalizeCompanionTaskId(record.taskId);
      expectedIdentity = companionLogicalIdentity(recordTaskId);
    } catch { /* повреждённая запись не становится execution identity */ }
    if (!expectedIdentity || record.logicalIdentity !== expectedIdentity) {
      return companionFailure(
        'companion_chat_required',
        'Chat key не принадлежит корректной server-owned companion identity.',
      );
    }

    let routeTaskId;
    try { routeTaskId = normalizeCompanionTaskId(opts.id); }
    catch {
      return companionFailure('companion_scope_mismatch', 'Маршрут хода не совпадает со scope companion-чата.');
    }
    if (routeTaskId !== recordTaskId) {
      return companionFailure('companion_scope_mismatch', 'Маршрут хода не совпадает со scope companion-чата.');
    }
    return { ok: true, record };
  }

  /**
   * Запись чата создаёт сервер: новый разговор появляется из тела хода (модель, папка,
   * задача), существующий не перезаписывается. До первого сообщения лента пуста — ровно
   * как задумано контрактом: клиент историю не шлёт никогда.
   */
  async function ensureChatRecord(opts: ChatTurnInput): Promise<void> {
    const chatKey = String(opts.chatKey || '');
    const hasTurn = !opts.compact && (!!String(opts.message || '').trim() || !!opts.attachments?.length);

    if (!chatKey || !hasTurn || await history.readMetadata(chatKey)) {
      return;
    }

    const at = Number.isSafeInteger(opts.sentAt) && opts.sentAt! > 0 ? opts.sentAt! : Date.now();
    const modelRef = normalizeModelRef(opts.modelRef) || null;
    const workdir = normalizeChatWorkdir(opts.workdir);
    const defaults = !opts.id && workdir?.kind === 'grigdesk' ? await newChatHome() : {};

    await history.withNewChatGuard(async () => historyWriter.create({
      ...defaults,
      id: chatKey,
      title: '',
      createdAt: at,
      ...(modelRef ? { modelRef, model: String(modelRef.model || opts.model || '') } : {}),
      effort: String(opts.effort || ''),
      mode: String(opts.mode || ''),
      ...(isChatModeSelection(opts.modeSelection) ? { modeSelection: { ...opts.modeSelection } } : {}),
      ...(workdir ? { workdir } : {}),
      ...(opts.id ? { taskId: String(opts.id) } : {}),
    }), {
      id: chatKey,
      workdir,
      createdAt: at
    });
  }

  /**
   * Проверки хода до очереди, общие для синхронного запуска и приёма по turnId:
   * companion scope, UI-контекст и модель строго по durable записи. Отказ здесь
   * означает «исполнитель точно не запускался».
   */
  async function prepareTurn(opts: ChatTurnInput): Promise<PreparedTurn | (TurnReply & { ok: false })> {
    await catalogPreparation;

    const chatKey = String(opts.chatKey || '');

    // Первый ход нового разговора создаёт запись сервер: клиент историю не шлёт.
    // Отказ создания (например, удалённый проект) — доменный 409 приёма, а не 500.
    try {
      await ensureChatRecord(opts);
    } catch (error) {
      if (!(error instanceof ChatHistoryError)) {
        throw error;
      }

      return {
        ok: false,
        status: error.statusCode,
        body: { error: error.code, message: error.message },
      };
    }

    const strict = await companionScopePreflight(opts);

    if (!strict.ok) {
      return {
        ok: false,
        status: strict.statusCode || 400,
        body: { error: strict.error, message: strict.message },
      };
    }
    // Client context — только bounded prompt data. Нормализуем ровно один раз до
    // очереди хода; contextPrefix узнаёт созданный здесь объект и повторно его не читает.
    const droppedContext: string[] = [];
    const normalizedContext = normalizeUiContext(opts.context, {
      // Отброшенные поля копятся для одного предупреждения в журнал: не больше 16
      // разных, чтобы мусорный контекст не раздувал саму запись.
      onDrop({ code, key = '' }) {
        if (droppedContext.length >= 16) {
          return;
        }

        const item = `${code}:${key}`;

        if (!droppedContext.includes(item)) {
          droppedContext.push(item);
        }
      },
    });

    if (droppedContext.length) {
      fastify.log.warn({ dropped: droppedContext }, 'часть UI-контекста чата отброшена');
    }

    const modelTarget = await resolveModelTarget(opts, strict.record);
    const target = await resolveRunTarget(opts, modelTarget);

    if (!target.ok) {
      return {
        ok: false,
        status: 400,
        body: { error: target.error, message: target.message },
      };
    }

    try {
      if (target.record && (target.record.taskId || null) !== (opts.id || null)) {
        throw new ChatWorkdirError('stale_chat_workdir', 'Маршрут задачи не совпадает с записью чата.');
      }
      if (target.record && opts.workdir !== undefined
        && !sameChatWorkdir(opts.workdir, target.record.workdir)) {
        throw new ChatWorkdirError('stale_chat_workdir', 'Папка изменена в другом окне.');
      }

      target.workspace = await workspaceOf(target.record || {
        taskId: opts.id,
        modelRef: turnModelRef(target),
      });

      for (const root of [target.workspace.cwd, ...target.workspace.extraDirs]) {
        if (await fastify.codeBranchBusy?.(root)) {
          throw new ChatWorkdirError('branch_busy', 'В этой папке переключается и запускается ветка.');
        }
      }

      if (opts.workspaceKey && opts.workspaceKey !== target.workspace.workspaceKey) {
        throw new ChatWorkdirError('stale_chat_workdir', 'Рабочие пути изменились после предпросмотра.');
      }
      if ((opts.workspaceKey || opts.compact) && target.record) {
        const preview = await workdirTransitions.preview(target.record);

        if (['reseed', 'unavailable'].includes(preview.transfer)) {
          throw new ChatWorkdirError(
            'workdir_transfer_required', 'Подтвердите перенос памяти в новую папку.',
          );
        }
      }
    } catch (error) {
      const failure = error as ChatWorkdirError;

      return {
        ok: false,
        status: failure.statusCode || 409,
        body: { error: failure.code || 'workdir_failed', message: failure.message },
      };
    }

    return {
      ok: true,
      target,
      context: normalizedContext,
      attachments: await resolveMessageAttachments(attachDir, opts.attachments) ?? [],
      scope: { chatKey, provider: target.provider, sessionId: target.sessionId },
    };
  }

  /**
   * Канал синхронного запуска (Telegram-пульт, сжатие): итог пишется в ленту всегда —
   * сервер единственный автор, — а ответом на запрос возвращается, пока сокет жив.
   */
  function attachedChannel(
    reply: FastifyReply, request: ChatRequest, turnId: string, chatKey: string,
  ): TurnChannel {
    return {
      turnId,
      detached: () => request.socket.destroyed,
      park: (result, workdir) => settleTurnToTape(
        chatKey || String(result.chatKey || ''), turnId, result, { workdir },
      ),
      refuse: (status, body) => {
        // Отказ после приёма: принятый ход обязан иметь итог в ленте, даже когда
        // ответ HTTP уходит живому сокету.
        if (turnId && chatKey) {
          return settleTurnToTape(chatKey, turnId, {
            chatKey,
            role: 'error',
            reply: String(body.message || body.error || 'Ход отклонён сервером'),
            at: Date.now(),
          }).then(() => reply.code(status).send(body));
        }

        return reply.code(status).send(body);
      },
      done: announceDone,
      settled: () => reply,
    };
  }

  /**
   * Канал принятого хода: окно давно получило подтверждение приёма, поэтому любой итог,
   * включая отказ после приёма, ложится в ленту под turnId и закрывает запись журнала.
   */
  function detachedChannel(entry: TurnEntry, done: TurnChannel['done']): TurnChannel {
    return {
      turnId: entry.turnId,
      detached: () => true,
      park: (result, workdir) => settleTurnToTape(
        entry.chatKey, entry.turnId, { ...result, chatKey: entry.chatKey }, { workdir },
      ),
      refuse: (status, body) => settleTurnToTape(entry.chatKey, entry.turnId, {
        chatKey: entry.chatKey,
        role: 'error',
        reply: String(body.message || body.error || 'Ход отклонён сервером'),
        error: body.error,
        ...(body.sessionReset ? { sessionReset: true } : {}),
        ...(body.sessionResetFailed ? { sessionResetFailed: true } : {}),
        at: Date.now(),
      }),
      done,
      settled: () => undefined,
    };
  }

  /**
   * Известный журналу turnId: повтор отвечает прежним состоянием и ничего не запускает.
   * Тот же id от другого чата — конфликт: id отправки принадлежит одной реплике.
   */
  async function knownTurn(turnId: string, chatKey: string): Promise<TurnReply | { retryAt: number } | null> {
    let known = await turnLedger.lookup(turnId);

    if (known?.reservation) {
      // Неопределённый ответ на прежний запрос не разрешает повторное
      // исполнение. Проверенный вопрос получает честный итог без запуска.
      if (known.chatKey === chatKey) {
        const release = beginAcceptedTurn(chatKey);

        try {
          known = await turnLedger.reconcile(known);

          if (known && known.state !== 'done') {
            await failTurn(known, CRASH_QUEUED_REPLY);
            known = await turnLedger.lookup(turnId);
          }
        } finally {
          release();
        }
      }
    }

    if (!known) {
      const owner = await history.request('owner', turnId);

      if (!owner) {
        return null;
      }

      if (owner.pending && owner.chatKey === chatKey) {
        return { retryAt: owner.sentAt };
      }

      // Истёк недельный журнал, но подтверждённое сообщение ещё в ленте.
      known = {
        turnId,
        chatKey: owner.chatKey,
        acceptedAt: owner.sentAt,
        state: 'done',
      };
    }
    if (known.chatKey !== chatKey) {
      return {
        status: 409,
        body: {
          error: 'turn_conflict',
          message: known.chatKey ? 'Этот id хода уже принадлежит другому чату.'
            : 'У прежнего хода с этим id не удалось подтвердить владельца. Проверьте историю.',
        },
      };
    }

    return {
      status: 202,
      body: {
        accepted: true,
        duplicate: true,
        turnId,
        state: known.state,
      },
    };
  }

  function restartingTurn(): TurnReply {
    return {
      status: 503,
      body: {
        error: 'server_restarting',
        message: 'Сервер перезапускается — повтори сообщение, когда он вернётся.',
      },
    };
  }

  /**
   * Приём одного чата строго по очереди прихода: порядок сообщений задаёт человек, а
   * preflight разной длины иначе переставил бы их ещё до очереди ходов. Хвост снимается,
   * когда за время приёма его никто не продлил.
   */
  function inAdmissionOrder<Value>(chatKey: string, job: () => Promise<Value>): Promise<Value> {
    const previous = admissions.get(chatKey) || Promise.resolve();
    const next = previous.then(job, job);
    const tail = next.then(() => {}, () => {});

    admissions.set(chatKey, tail);
    void tail.then(() => {
      if (admissions.get(chatKey) === tail) {
        admissions.delete(chatKey);
      }
    });

    return next;
  }

  /**
   * Приём хода по turnId. Отвечает сразу после проверок и записи в журнал; сам ход идёт
   * в фоне той же очередью чата, итог сохраняется в ленте под тем же id. Повтор с известным
   * turnId — в том числе пришедший, пока первый ещё принимается, — ничего не запускает.
   */
  async function acceptTurnAnswer(opts: ChatTurnInput): Promise<TurnReply> {
    const turnId = typeof opts.turnId === 'string' && TURN_ID_RE.test(opts.turnId) ? opts.turnId : '';
    const chatKey = String(opts.chatKey || '');

    if (!turnId) {
      return { status: 400, body: {
        error: 'bad_turn_id',
        message: 'Id хода — строка 8–80 символов из латиницы, цифр, «_» и «-».',
      } };
    }
    if (!chatKey) {
      return { status: 400, body: {
        error: 'bad_chat_key',
        message: 'Принять можно только ход сохранённого чата.',
      } };
    }

    await turnLedger.load();

    const inflight = acceptingTurns.get(turnId);

    if (inflight) {
      const first = await inflight;

      const latest = await knownTurn(turnId, chatKey);

      return latest && 'status' in latest ? latest : first;
    }

    const job = inAdmissionOrder(chatKey, () => admitTurn(turnId, opts));

    acceptingTurns.set(turnId, job);

    try {
      return await job;
    } finally {
      if (acceptingTurns.get(turnId) === job) {
        acceptingTurns.delete(turnId);
      }
    }
  }

  /**
   * HTTP-обёртка прежнего контракта приёма сохраняет статус и тело ответа.
   * Веб и доверенный мобильный порт используют одну сериализацию admission.
   */
  async function acceptTurn(reply: FastifyReply, opts: ChatTurnInput) {
    const answer = await acceptTurnAnswer(opts);

    return reply.code(answer.status).send(answer.body);
  }

  /**
   * Проверки, запись в журнал и постановка в очередь; ответ — подтверждение или отказ.
   * Отказ возможен только до записи в журнал: после неё ход уже принадлежит серверу и
   * получит итог в серверной ленте.
   */
  async function admitTurn(turnId: string, opts: ChatTurnInput): Promise<TurnReply> {
    const chatKey = String(opts.chatKey || '');
    const known = await knownTurn(turnId, chatKey);

    if (known && 'status' in known) {
      return known;
    }
    if (clearingOrDeletingChats.has(chatKey) || archivingChats.has(chatKey)
      || workdirTransitions.isBusy(chatKey)) {
      return {
        status: 409,
        body: {
          error: 'chat_busy',
          message: 'Чат сейчас меняется; повторите действие после синхронизации истории.',
        },
      };
    }
    if (draining) {
      return restartingTurn();
    }

    const releaseAcceptedTurn = beginAcceptedTurn(chatKey);
    let launched = false;

    try {
      const prepared = await prepareTurn(opts);

      if (!prepared.ok) {
        return { status: prepared.status, body: prepared.body };
      }
      if (draining) {
        return restartingTurn();
      }

      const userSentAt = Number.isSafeInteger(opts.sentAt) && opts.sentAt! > 0 ? opts.sentAt! : 0;

      // Пока не сохранены журнал и реплика, подтверждать приём нельзя.
      const historyClearId = prepared.target.record?.historyClearId;
      const sentAt = known?.retryAt || userSentAt || Date.now();
      let provisionalTitle: string | undefined;

      const entry = await turnLedger.put({
        turnId,
        chatKey,
        state: 'queued',
        acceptedAt: Date.now(),
        userText: opts.message || '',
        hadAttachments: !!opts.attachments?.length,
        workspace: prepared.target.workspace,
        permissionMode: opts.mode,
        ...(isChatModeSelection(opts.modeSelection) ? { modeSelection: { ...opts.modeSelection } } : {}),
        userSentAt: sentAt,
        ...(prepared.attachments.length ? { attachments: prepared.attachments } : {}),
        ...(historyClearId ? { historyClearId } : {}),
      }, async () => {
        const receipt = await historyWriter.appendUser(chatKey, {
          role: 'user',
          turnId,
          text: opts.message || '',
          sentAt,
          ...(known ? { confirmPending: true } : {}),
          nameChat: !opts.slashCommand && !routeChatProfile(prepared.target.record),
          provisionalTitle: opts.requestTitle ? opts.provisionalTitle : undefined,
          ...(prepared.attachments.length ? { attachments: prepared.attachments } : {}),
        }, historyClearId || '');

        provisionalTitle = receipt.provisionalTitle;
      });

      continueGate.notifyQueued(chatKey);

      // Между проверкой очереди и постановкой в неё нет await: ход либо ждёт, либо стартует.
      const queued = turnLocks.isBusy(prepared.scope) || backgroundRuns.has(chatKey);

      launchAcceptedTurn(entry, opts, prepared, queued, releaseAcceptedTurn);
      launched = true;

      if (provisionalTitle !== undefined) {
        chatTitles.start({
          chatKey,
          generation: historyClearId || '',
          provisional: provisionalTitle,
          message: opts.message || '',
          modelRef: turnModelRef(prepared.target),
        });
      }

      if (queued) {
        fastify.log.info({ chatKey, turnId }, 'чат: ход принят в очередь');
        fastify.sse.broadcast('chat-queued', {
          chatKey,
          turnId,
          at: Date.now(),
        });
      }

      return {
        status: 202,
        body: {
          accepted: true,
          turnId,
          state: queued ? 'queued' : 'started',
        },
      };
    } catch (error) {
      if (error instanceof ChatHistoryError && error.code === 'turn_conflict') {
        return { status: 409, body: { error: error.code, message: error.message } };
      }

      throw error;
    } finally {
      if (!launched) {
        releaseAcceptedTurn();
      }
    }
  }

  /**
   * Фоновая часть принятого хода — та же очередь чата, что у синхронного запуска.
   * Любой исход, включая ошибку вне обработчика хода, сохраняется как итог:
   * окно получило подтверждение приёма и не должно остаться без ответа.
   */
  function launchAcceptedTurn(
    entry: TurnEntry,
    opts: ChatTurnInput,
    prepared: PreparedTurn,
    queued: boolean,
    release: () => void,
  ) {
    const { target, context, scope } = prepared;
    let completed: Record<string, unknown> | undefined;
    const channel = detachedChannel(entry, (data) => {
      completed = data;
    });
    const job = turnLocks.run(scope, async () => {
      await backgroundRuns.waitUntilIdle(entry.chatKey);

      // Итог уже выдан сливом остановки — запускать нечего.
      if (historyClosing || turnLedger.get(entry.turnId)?.state !== 'queued'
        || stoppedQueuedTurns.has(entry.turnId)) {
        return;
      }
      if (draining) {
        await failTurn(entry, QUEUED_CUT_REPLY);

        return;
      }

      await turnLedger.update(entry.turnId, {
        state: 'running',
        startedAt: Date.now(),
        modelRef: turnModelRef(target),
      });

      await runChatTurn(channel, {
        ...opts,
        context,
        model: target.model,
        sessionId: target.sessionId,
        target,
        queued,
      });

      if (!historyClosing && (await turnLedger.lookup(entry.turnId))?.state !== 'done') {
        fastify.log.warn({ turnId: entry.turnId }, 'чат: ход завершился без итога');
        await failTurn(entry, 'Исполнитель завершил ход без результата.');
      }
    });

    void job
      .catch(async (error) => {
        if (historyClosing) {
          return;
        }

        const reason = (error as Error)?.message || 'внутренняя ошибка сервера';

        fastify.log.error(
          {
            chatKey: entry.chatKey,
            turnId: entry.turnId,
            err: reason,
          },
          'чат: принятый ход упал вне обработчика',
        );

        if (!(error instanceof ChatFinalWriteError)
          && (await turnLedger.lookup(entry.turnId))?.state !== 'done') {
          await failTurn(entry, chatTurnErrorMessage(error));
        }
      })
      .catch(() => {})
      .finally(() => {
        release();

        if (completed) {
          announceDone(completed);
        }
      });
  }

  /**
   * Точка входа роутов хода. С turnId ход принимается коротко (acceptTurn) и живёт без
   * HTTP-соединения. Без него — прежний синхронный контракт: ход либо стартует сразу,
   * либо встаёт в очередь чата, а ответ на запрос приходит по завершении СВОЕГО хода.
   */
  async function runChat(reply: FastifyReply, request: ChatRequest, opts: ChatTurnInput) {
    const chatKey = String(opts.chatKey || '');

    if (opts.chatKey != null && opts.chatKey !== '' && !isChatId(opts.chatKey)) {
      return reply.code(400).send({ error: 'bad_chat_id' });
    }

    // Окно прислало id отправки — ход принимается коротко и живёт без HTTP-соединения.
    if (opts.turnId !== undefined && opts.turnId !== null && opts.turnId !== '') {
      return acceptTurn(reply, opts);
    }
    // Удаление и архивация держат признак записи до её завершения.
    // Синхронный ход проверяет его до регистрации, как и приём по turnId.
    if (chatKey && (clearingOrDeletingChats.has(chatKey) || archivingChats.has(chatKey)
      || workdirTransitions.isBusy(chatKey))) {
      return reply.code(409).send({
        error: 'chat_busy',
        message: 'Чат сейчас меняется; повторите действие после синхронизации истории.',
      });
    }
    if (draining) {
      return restartingReply(reply);
    }

    const releaseAcceptedTurn = beginAcceptedTurn(chatKey);

    try {
      const prepared = await prepareTurn(opts);

      if (!prepared.ok) {
        return reply.code(prepared.status).send(prepared.body);
      }

      const { target, context, scope } = prepared;
      const queued = turnLocks.isBusy(scope) || backgroundRuns.has(chatKey);

      // Синхронный путь (пульт, сжатие) тоже означает нового человека в этом чате.
      continueGate.notifyQueued(chatKey);

      // Серверный автор реплики: turnId генерирует сервер, ход без него — служебный
      // (сжатие), свою запись-итог имеет по runId. Дurable до запуска, как и приём.
      const hasReplica = (opts.message || '').trim() || prepared.attachments.length;
      const syncTurnId = chatKey && !opts.compact && hasReplica
        ? `srv-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}` : '';

      if (syncTurnId) {
        await historyWriter.appendUser(String(opts.chatKey || ''), {
          role: 'user',
          turnId: syncTurnId,
          text: String(opts.message || ''),
          sentAt: Number.isSafeInteger(opts.sentAt) && opts.sentAt! > 0 ? opts.sentAt! : Date.now(),
          ...(prepared.attachments.length ? { attachments: prepared.attachments } : {}),
        });
      }

      if (queued) {
        fastify.log.info({ chatKey }, 'чат: ход уже идёт — сообщение поставлено в очередь');
        // Второму окну (и своему же, если оно захочет показать «в очереди») — сигнал.
        fastify.sse.broadcast('chat-queued', { chatKey, at: Date.now() });
      }

      return await turnLocks.run(scope, async () => {
        await backgroundRuns.waitUntilIdle(chatKey);

        // Сообщение дождалось очереди уже на остановке: запускать его некуда.
        if (draining) {
          return restartingReply(reply);
        }

        return runChatTurn(attachedChannel(reply, request, syncTurnId, chatKey), {
          ...opts,
          context,
          model: target.model,
          sessionId: target.sessionId,
          target,
          queued,
        });
      });
    } finally {
      releaseAcceptedTurn();
    }
  }

  /**
   * Тихий запуск под обычной блокировкой чата. Модель, папка, настройки и binding
   * берутся заново, а итог едет в pending без реплики от имени человека.
   */
  async function deliverScheduledTurn(chatKey: string, owner: ScheduleOwner): Promise<void> {
    const scope = { chatKey, provider: owner.provider, sessionId: owner.sessionId };

    if (draining || turnLocks.isBusy(scope) || acceptedTurns.get(chatKey) || backgroundRuns.has(chatKey)
      || workdirTransitions.isBusy(chatKey) || clearingOrDeletingChats.has(chatKey)
      || archivingChats.has(chatKey)) {
      return;
    }

    await turnLocks.run(scope, async () => {
      if (draining || !scheduledTurns.isCurrent(chatKey, owner)) {
        return;
      }

      const binding = await bindingStore.read(chatKey);
      const record = await history.readMetadata(chatKey);

      if (!record || binding?.provider !== owner.provider || binding.sessionId !== owner.sessionId) {
        await scheduledTurns.save(chatKey, owner.provider, owner.sessionId, null);

        return;
      }

      const executor = await executorResolver(owner.provider);
      const settings = prefs.read().providerSettings?.[owner.provider] ?? {};

      if (record.archived || !executor?.scheduledTurnsEnabled?.(settings) || draining) {
        return;
      }

      const input: ChatTurnInput = {
        id: record.taskId ?? null,
        chatKey,
        modelRef: record.modelRef,
        effort: String(record.effort || ''),
        mode: String(record.mode || ''),
        modeSelection: record.modeSelection,
      };
      const prepared = await prepareTurn(input);

      if (!prepared.ok || prepared.target.provider !== owner.provider || draining) {
        return;
      }

      const channel: TurnChannel = {
        turnId: '',
        detached: () => true,
        async park(result, workdir) {
          const runId = String(result.runId || channel.runId || '');

          await settleTurnToTape(chatKey, '', {
            ...result,
            at: Date.now(),
            chatKey,
            runId,
            source: 'background',
          }, { workdir });
        },
        refuse: () => undefined,
        done: announceDone,
        settled: () => undefined,
      };

      await runChatTurn(channel, {
        ...input,
        context: prepared.context,
        model: prepared.target.model,
        sessionId: owner.sessionId,
        target: prepared.target,
        scheduledOwner: owner,
        queued: false,
      });
    });
  }

  /**
   * Подготовка может упасть до регистрации исполнения. Канал сохраняет итог и
   * объявляет завершение, даже если запуску не успели назначить runId.
   */
  async function runChatTurn(channel: TurnChannel, input: ChatTurnExecutionInput) {

    try {
      return await executeChatTurn(channel, input);
    } catch (error) {
      if (error instanceof ChatWorkdirError || error instanceof ChatFinalWriteError) {
        throw error;
      }

      if (!channel.runId) {
        logTurnPreparationFailure(input.target.provider, 'preparation');
      }

      fastify.log.error({ err: error }, 'чат: ошибка подготовки или завершения хода');

      return await channel.refuse(500, {
        error: 'chat_failed',
        message: chatTurnErrorMessage(error),
      });
    } finally {
      if (channel.turnId && !channel.runId) {
        channel.done({
          chatKey: input.chatKey,
          turnId: channel.turnId,
          queued: turnLedger.queued(input.chatKey).length,
        });
      }
    }
  }

  /**
   * Подсказка [Вложения] упоминает grigdesk_vision только у исполнителей с одноразовым
   * входом изображений. Kimi такого входа не объявляет, и подсказка вела бы к отказу.
   */
  function visionHintAvailable(executor: {
    runUntrusted?: unknown;
    untrustedInput?: { images?: boolean };
  } | null) {
    return Boolean(executor && executor.untrustedInput?.images === true
      && typeof executor.runUntrusted === 'function');
  }

  /**
   * Один ход выбранного исполнителя: cwd и доп-каталоги из резолвера workspace, промпт,
   * права, живая сессия или разовый запуск, лента и прогресс в SSE. Куда уходит итог,
   * решает канал: итог сохраняется в ленте и доступен синхронному HTTP-запросу.
   */
  async function executeChatTurn(channel: TurnChannel, {
    id, message, model, effort, mode: wantMode, modeSelection, sessionId, context, attachments,
    chatKey, queued, compact, slashCommand, userCommand, target,
    summaryWorkspace, workspaceKey,
    scheduledOwner,
  }: ChatTurnExecutionInput) {
    const modelRef = turnModelRef(target);

    // Сообщение ждало в очереди — его sessionId устарел: пока оно стояло, предыдущий ход
    // мог завести новый id, и запуск со старым потерял бы контекст разговора. Пустой
    // sessionId не трогаем: это осознанный старт нового разговора, а не устаревшая копия.
    if (queued && sessionId && lastSession.get(chatKey)) sessionId = lastSession.get(chatKey);

    let workspace = summaryWorkspace || target.workspace!;

    if (!summaryWorkspace) {
      try {
        if (chatKey) {
          target.record = await workdirTransitions.recover(chatKey);
        }

        const fresh = await workspaceOf(target.record || {
          taskId: id,
          modelRef,
        });

        if (fresh.workspaceKey !== workspace.workspaceKey) {
          throw new ChatWorkdirError('stale_chat_workdir', 'Рабочие пути изменились, пока ход ждал очереди.');
        }

        workspace = fresh;

        if (target.record?.workdirState) {
          sessionId = target.record.sessionId || null;
        }
      } catch (error) {
        const failure = error as ChatWorkdirError;

        return channel.refuse(failure.statusCode || 409, {
          error: failure.code || 'workdir_failed', message: failure.message,
        });
      }
    }

    const routeProfile = routeChatProfile(target.record);
    const routeContext = routeProfile && !compact
      ? await buildRouteAgentContext(routeProfile, config, prefs) : null;
    let cwd = workspace.cwd;
    const extraDirs = [...workspace.extraDirs];

    if (routeContext?.source.mode === 'profile-script' && routeContext.capabilities.profileAvailable) {
      extraDirs.push(routeContext.profileDirectory);
    }

    let rotationNote = '';

    // Вложения: клиент присылает имена файлов, ранее загруженных через /api/chat/upload.
    // Пути строим сами (только внутри attachDir) и открываем агенту доступ через --add-dir.
    let attachBlock = '';
    const attachPaths = (await Promise.all(
      (attachments || []).map((a) => attachFile(a?.file)),
    )).filter((file): file is string => Boolean(file));
    if (attachPaths.length) {
      // Kimi получает private staging только из перечисленных файлов. Весь каталог
      // вложений в его mount namespace не попадает.
      if (target.provider !== 'kimi') extraDirs.push(attachDir);
    }

    // Target уже разрешён строго по сохранённому modelRef до взятия locks. Никакого
    // fallback к Claude здесь больше нет.
    const info = { provider: target.provider, model: target.modelInfo };
    let executor = await executorResolver(target.provider);
    let accessReservation;
    let artifactRun: Awaited<ReturnType<ChatArtifactRuns['begin']>> | null = null;

    try {
      accessReservation = await reserveExecutorAccess(executor, config);
      executor = accessReservation.adapter;
    } catch (error) {
      const failure = error as Error & { statusCode?: number; code?: string };

      logTurnPreparationFailure(target.provider, 'access');

      return channel.refuse(failure.statusCode ?? 503, {
        error: failure.code ?? 'access_unavailable',
        message: failure.message,
      });
    }

    attachBlock = attachPaths.length
      ? chatAttachmentsBlock(attachPaths, { vision: visionHintAvailable(executor) })
      : '';

    try {

    const currentPrefs = prefs?.read?.() || {};
    const savedSettings = currentPrefs.providerSettings?.[executor?.id ?? target.provider] || {};

    // Ход получает каталог артефактов, если адаптер поддерживает дополнительные корни
    // и выдаёт право записи в них. Kimi держит свою изоляцию без папки данных.
    const multiRoot = (await resolveWorkdirCapability(executor, config))?.roots === 'multi';
    let artifactsReady = false;

    if (artifactsDir && multiRoot && target.provider !== 'kimi'
      && executor?.writeAdditionalFolders?.(savedSettings) !== false) {
      artifactsReady = await fs.mkdir(artifactsDir, { recursive: true, mode: 0o700 })
        .then(() => true, () => false);

      if (artifactsReady) {
        extraDirs.push(artifactsDir);
      }
    }
    // Служебный слэш-ход провайдерской команды (меню «/» в чате). Признак принимаем
    // строго: команда обязана быть в списке commands() исполнителя с run:'prompt', а
    // текст хода — ей самой (с необязательными аргументами через пробел). Иначе полем
    // можно было бы обойти договорённости о повторах для обычного текста.
    let slash = null;

    if (!compact && !routeProfile && slashCommand != null) {
      const want = String(slashCommand);
      const text = String(message || '').trim();
      // Навыки тоже лежат в commands(), но это обычный ход модели, включая /имя.
      // Служебный флаг разрешён только командам CLI без kind: 'skill'. Форму проверяем
      // ДО чтения каталога: у codex это подъём app-server, а ответ всё равно 400.
      const read = executor?.commands;
      const list = !attachments?.length && /^\/\S+$/.test(want) && typeof read === 'function'
        ? await Promise.resolve().then(() => read.call(executor, config)).catch(() => [])
        : [];

      slash = Array.isArray(list) && list.find((c) => c?.cmd === want && c.run === 'prompt'
        && c.kind !== 'skill' && !c.userMessage
        && (text === c.cmd || text.startsWith(`${c.cmd} `))) || null;

      if (!slash) {
        return channel.refuse(400, {
          error: 'unknown_slash_command',
          message: `Команда ${want} не поддерживается исполнителем ${target.provider}.`,
        });
      }
    }
    // Native CLI раскрывает /навык только в начале prompt. Каталог отличает навык
    // от обычного текста; контекст и служебные подсказки остаются частью того же хода.
    const skillName = !compact && !slash && !routeProfile
      ? String(message || '').trim().match(/^\/\S+/)?.[0] : null;
    const readCommands = executor?.commands;
    const catalog = commandCatalogs.get(target.record);
    // У прежних окон есть только текст. Учитываем директиву из той же сессии,
    // пока она известна. Явный выбор нового окна переживает вытеснение снимка.
    const directive = userCommand ?? catalog?.commands.find((entry) =>
      entry.cmd === skillName && entry.run === 'prompt' && entry.userMessage)?.cmd;
    const skillCommands = catalog?.skills ?? (skillName && !directive && typeof readCommands === 'function'
      ? await Promise.resolve().then(() => readCommands.call(executor, config)).catch(() => []) : []);
    const skill = !directive && Array.isArray(skillCommands) && skillCommands.some((entry) =>
      entry?.cmd === skillName && entry.kind === 'skill' && entry.run === 'prompt');

    // Сжатие контекста (кнопка на кольце) — служебный ход, а не сообщение человека: ни
    // контекст страницы, ни вложения, ни название ему не нужны. План берём у
    // исполнителя: родная слэш-команда CLI (сессия сохраняется) либо выжимка текстом,
    // если слэш-команд в неинтерактивном режиме он не понимает (lib/executors/index.js).
    const compaction = !summaryWorkspace && executor?.compaction;
    const plan = compact ? { ...(compaction || { kind: 'summary' }) } : null;
    const runId = `run-${randomUUID()}`;
    const workProjectId = await trustedWorkProject(id, target.record?.workdir);

    const normalizedMode = executor?.normalizePermissionMode?.(wantMode);

    if (normalizedMode && !normalizedMode.ok) {
      return channel.refuse(400, {
        error: 'invalid_permission_mode',
        message: normalizedMode.message,
      });
    }

    const permissionMode = normalizedMode?.ok
      ? normalizedMode.mode : await allowedMode(executor, wantMode);

    if (modeSelection !== undefined && !isChatModeSelection(modeSelection)) {
      return channel.refuse(400, {
        error: 'invalid_permission_mode',
        message: 'Некорректный маркер выбора режима.',
      });
    }

    // Тикет выбранной задачи — только обычному ходу: служебному сжатию он не нужен.
    const boardTask = !plan && !slash && !summaryWorkspace && !routeProfile && target.record?.boardTask;
    let ticket = '';

    if (boardTask) {
      try {
        ticket = await boardTaskContext(opts.tracker, boardTask, workProjectId);
      } catch {
        return channel.refuse(409, {
          error: 'tracker_task_changed',
          message: 'Не удалось прочитать задачу на исходной доске. Проверьте подключение и карточку.',
        });
      }
    } else if (!plan) {
      ticket = await taskTicketBlock(id);
    }

    if (!plan && !slash && artifactsReady) {
      try {
        const environment = JSON.stringify([workspace.workspaceKey, target.provider, permissionMode]);

        artifactRun = await artifactRuns?.begin(chatKey || '', runId, workProjectId, { environment }) ?? null;
      } catch (error) {
        if (error instanceof StorageBudgetError) {
          return channel.refuse(507, { error: error.code, message: error.message });
        }

        fastify.log.warn({ err: error }, 'чат: не удалось подготовить папку артефактов запуска');
      }
    }

    const outputDir = artifactRun?.directory ?? artifactsDir;
    const uniqueExtraDirs = [...new Set(extraDirs.map((dir) => path.resolve(dir)))];
    // Досье прерванного хода — запасная память, когда resume невозможен: binding
    // мёртв (sessionId нет — после empty-run инвалидации), а последний ход был
    // остановлен. При живом binding следующий ход продолжит session резюмом, и
    // полный контекст не нужно дублировать выжимкой. Нужно только исполнителю с
    // server-owned binding (Kimi, DeepSeek) и только обычному ходу: сжатию и
    // слэш-команде ни досье, ни тикет не нужны.
    const stoppedBrief = (!plan && !slash && Boolean(executor?.sessionBinding) && !target.binding?.sessionId)
      ? await history.request('stopped', chatKey || '')
      : '';
    // Документацию плагинов читаем на каждом ходе, а подсказку получает только обычный:
    // сжатию и слэш-команде карта не нужна. Каталоги для права чтения при этом одни и те
    // же у всех ходов — иначе служебный ход зря переоткрывал бы живую сессию.
    const pluginDocs = await pluginDocsForTurn();
    const copiesBlock = workspace.copies.length > 1
      ? `Рабочие копии:\n${workspace.copies.map((copy) => `${copy.key} → ${copy.path}`).join('\n')}\n\n`
      : '';
    const messageContext = (routeProfile ? '' : contextPrefix(context, pageHint(context?.path)))
      + ticket + attachBlock + copiesBlock
      + (stoppedBrief ? `${stoppedBrief}\n\n` : '');
    const systemInstructions = routeContext ? ROUTE_AGENT_INSTRUCTIONS
      : boardTask ? DISCUSSION_INSTRUCTIONS : undefined;
    const discussionHint = boardTask && !executor?.acceptsSystemInstructions
      ? DISCUSSION_INSTRUCTIONS + '\n\n' : '';
    const routeInstructions = routeContext ? [
      executor?.acceptsSystemInstructions ? '' : systemInstructions,
      `Серверный пакет контекста (JSON)\n${JSON.stringify(routeContext)}`,
      'Запрос человека\n',
    ].filter(Boolean).join('\n\n') : '';
    const userMessage = (boardTask ? 'Запрос человека\n' : '') + (message || 'Посмотри вложения.');
    const promptMessage = skill ? `${String(message).trim()}\n\n${discussionHint}${messageContext}`
      : routeInstructions + discussionHint + messageContext + userMessage;
    let fullMessage = slash ? String(message || '').trim() : plan
      ? (plan.kind === 'native' ? plan.message : SUMMARY_PROMPT)
      : withChatImageHint(
        withPluginDocsHint(promptMessage, pluginDocs),
        outputDir,
        !!artifactRun,
        artifactRun?.cache,
      );
    // Режим прав выбирает только пользователь в чате. UI-context не является
    // authorization surface и не даёт ни cwd, ни fallback permission mode.
    if (!plan && !slash && opts.help) {
      fullMessage = withHelpHint(fullMessage ?? '');
    }

    if (!executor) {
      return channel.refuse(400, {
        error: 'unknown_provider',
        message: `нет исполнителя для модели ${model}`,
      });
    }

    // Настройки скорости вычисляются до регистрации vision-порта: живой IPC хранит
    // замыкание первого запроса, и прежнее позднее присваивание оставляло пустой снимок.
    const scheduledSettings = scheduledOwner && settingsFingerprint(savedSettings);
    const { nativeSettings: _container, ...localSettings } = savedSettings;
    const localRunSettings = {
      ...localSettings,
      blockDirectDb: fastify.pluginEnabled?.('db') === true,
      strictUnknownDbClient: (fastify.pluginSettings?.('db') as { strictClientPolicy?: unknown } | null)
        ?.strictClientPolicy === true,
    };
    let providerSettings: Record<string, unknown>;

    try {
      providerSettings = applyChatSpeed(executor, info?.model, target.record?.speed, localRunSettings);
    } catch (error) {
      return channel.refuse(409, {
        error: 'unsupported_speed',
        message: error instanceof Error ? error.message : 'Не удалось выбрать скорость чата.',
      });
    }

    const browser = opts.browser;
    const browserOwner = browser && !routeProfile && chatKey && target.record
      ? await chatBrowserOwners.owner(chatKey) : null;
    // Инструменты чтения (справка и разбор изображения) разрешены во всех режимах:
    // отсутствующий сервис справки сам отсекается enabled-проверкой реестра.
    const previousWorkPolicy = withReadToolPolicy(executor.workToolPolicy?.(permissionMode));
    // Генерация доступна только при наличии собственной папки результатов и
    // человека в чате. Политики служебных и ограниченных профилей не расширяем.
    const mediaRoute = chatKey && artifactRun && !scheduledOwner && !routeProfile && !summaryWorkspace
      && !plan && !slash && !previousWorkPolicy && mediaWriteMode(permissionMode)
      ? executor.mediaAccess?.(config)?.route : undefined;
    const workToolPolicy = browserOwner
      ? withBrowserToolPolicy(previousWorkPolicy, permissionMode, mediaRoute) : previousWorkPolicy;
    const workToolScopeKey = JSON.stringify([
      Boolean(opts.help),
      workProjectId || null,
      chatKey || id || 'free',
      permissionMode,
      workToolPolicy || null,
      ...(mediaRoute ? [mediaRoute] : []),
      browserOwner,
      // Vision читает файлы из текущей рабочей области: смена папки должна дать
      // новый scope, иначе живой MCP сохранит корни прежнего разговора.
      executor.id,
      workspace.cwd,
      workspace.extraDirs,
      // Настройки провайдера попадают в замыкание vision-порта: их смена должна
      // дать новый scope, иначе живой MCP сохранит прежний снимок настроек.
      settingsFingerprint(savedSettings),
      target.record?.speed || 'standard',
    ]);
    const workToolsValue = createWorkTools({
      media: mediaRoute
        ? liveMediaPort(mediaRoute, workToolScopeKey, () => activeRuns.get(chatKey)) : undefined,
      helpInvoke: opts.help ? (input: unknown) => opts.help!.invoke(input) : undefined,
      visionProvider: executor.id,
      visionConfig: config,
      visionProviderSettings: () => providerSettings,
      visionRoots: () => chatVisionRoots({
        artifactRuns,
        chatId: String(target.record?.id || chatKey || id || ''),
        cwd: workspace.cwd,
        extraDirs: workspace.extraDirs,
        attachmentsDir: attachDir,
        executorImageRoots: executor.imageRoots?.(config) || [],
      }),
      resolveVisionModel: (provider: string) => resolveCatalogVisionModel(provider, config),
      projectId: workProjectId,
      chatKey,
      permissionMode,
      workToolPolicy,
      browserOwner,
      browserInvoke: browser?.access.invoke,
      invoke: (scope: BrokerScope, input: BrokerInput) => (sshBroker
        ? sshBroker.invoke(scope, input)
        : Promise.resolve({ ok: false, error: 'not_available' })),
      pluginEnabled: (pluginId: string) => fastify.pluginEnabled?.(pluginId) === true,
      dbInvoke: (scope: DbBrokerScope, input: DbBrokerInput) => (dbBroker
        ? dbBroker.invoke(dbScope(scope), input)
        : Promise.resolve({ ok: false, error: 'not_available' })),
    });
    const workIpc = executor.workToolsTransport === 'mcp'
      ? await ensureWorkIpc(workToolScopeKey, workToolsValue)
      : null;

    // Уровень эффорта CLI не прощает: неизвестное значение приводит к ошибке
    // валидации. Не придумываем замену — принимаем только точное значение каталога.
    const levels = info?.model?.efforts || [];
    const resolvedEffort = resolveRequestedEffort(effort, levels);

    if (!resolvedEffort.ok) {
      return channel.refuse(400, {
        error: 'unsupported_effort',
        message: levels.length
          ? `Уровень effort «${effort}» не поддерживается моделью ${model}. Доступно: ${levels.join(', ')}`
          : `Модель ${model} не сообщила поддерживаемые уровни effort. Отправь запрос без явного effort.`,
      });
    }
    const runEffort = resolvedEffort.effort;

    let nativeSettings: ExecutorRunInput['nativeSettings'];
    let preparedRuntime: ExecutorRunInput['preparedRuntime'];
    let runtimeProfileFingerprint: string | undefined;

    // Подготовка принадлежит серверу: тело HTTP не выбирает handle или descriptor.
    // Один объект проходит settings, binding и запуск даже при пустых overrides.
    if (executor.prepareRuntime) {
      try {
        preparedRuntime = await executor.prepareRuntime(config, {
          signal: AbortSignal.timeout(15_000),
          permissionModeContext: {
            mode: permissionMode,
            ...(modeSelection !== undefined ? { modeSelection } : {}),
            provider: executor.id,
            chatId: String(target.record?.id || chatKey || ''),
            cwd,
            extraDirs: uniqueExtraDirs,
            providerSettings,
            settingsRevision: savedSettings,
            workToolPolicy,
          },
        });

        if (!preparedRuntime || typeof preparedRuntime !== 'object' || Array.isArray(preparedRuntime)) {
          throw new TypeError('Адаптер вернул некорректный runtime handle');
        }

        runtimeProfileFingerprint = executor.runtimeProfileFingerprint?.(preparedRuntime);
      } catch (error) {
        const code = error instanceof ExecutorRuntimeError ? error.code : 'executor_unavailable';
        const status = code === 'invalid_permission_mode' ? 400 : code === 'mode_unavailable' ? 409 : 503;

        logTurnPreparationFailure(executor.id, 'runtime');

        return channel.refuse(status, {
          error: status === 503 ? 'executor_unavailable' : code,
          message: error instanceof ExecutorRuntimeError
            ? error.message : 'Не удалось подготовить runtime исполнителя',
        });
      }
    }

    try {
      nativeSettings = await prepareChatNativeSettings(
        executor, config, cwd, currentPrefs.providerSettings, undefined, preparedRuntime,
      );
    } catch (error) {
      logTurnPreparationFailure(executor.id, 'native_settings');

      if (error instanceof NativeSettingsError) {
        return channel.refuse(error.statusCode, {
          error: error.code,
          message: error.message,
          ...(error.fieldIds.length ? { fieldIds: error.fieldIds, reasons: error.reasons } : {}),
        });
      }

      return channel.refuse(503, {
        error: 'settings_unavailable',
        message: 'Не удалось подготовить нативные настройки исполнителя',
      });
    }

    // Provider session принадлежит не браузеру, а sidecar-у GrigDesk. Все медленные части
    // prompt уже готовы; только теперь перечитываем binding и резервируем generation.
    let providerBinding: BindingRecord | null = null;
    let providerIdentity: (BindingIdentity & { chatKey: string }) | null = null;
    // Буфер шагов ТЕКУЩЕЙ попытки: обнуляется перед каждым фактическим запуском.
    let attemptSteps: ChatStep[] = [];
    // Сводка цепочки попыток для catch: переменная присваивается только внутри callback,
    // поэтому TS не смог бы сузить её тип без отдельного поля-держателя.
    const continuationState: { summary: ContinueSummary | null } = { summary: null };

    if (executor.sessionBinding) {
      const cwdRealpath = await fs.realpath(cwd);
      let authProfileId: string;
      let securityProfile: string;
      let legacySecurityProfiles: readonly string[] = [];

      // Привязку сравниваем только с доступным исполнителем: недоступная сборка или профиль
      // дают отказ хода, а не новую сессию без памяти под отпечатком «недоступно».
      // Текст показываем лишь у ошибок адаптера с кодом `<id исполнителя>_…`.
      try {
        authProfileId = String(await executor.sessionBinding.authProfileId(config, providerSettings));
        securityProfile = String(await executor.sessionBinding.securityProfile(
          config, providerSettings, preparedRuntime,
        ));
        legacySecurityProfiles = await executor.sessionBinding.legacySecurityProfiles?.(
          config, providerSettings, preparedRuntime,
        ) ?? [];
      } catch (error) {
        const code = (error as { code?: unknown })?.code;

        logTurnPreparationFailure(executor.id, 'session_profile');

        return channel.refuse(503, {
          error: 'executor_unavailable',
          message: typeof code === 'string' && code.startsWith(`${executor.id}_`)
            ? (error as Error).message
            : 'Исполнитель недоступен: не удалось определить профиль сессии',
        });
      }

      providerIdentity = {
        chatKey: chatKey!,
        provider: target.provider,
        cwdRealpath,
        model,
        authProfileId,
        securityProfile,
      };

      let current = await bindingStore.read(chatKey!);

      if (scheduledOwner && (!current?.sessionId || current.sessionId !== scheduledOwner.sessionId
        || current.securityProfile !== securityProfile || current.authProfileId !== authProfileId
        || current.cwdRealpath !== cwdRealpath || current.model !== model)) {
        return;
      }

      // Только адаптер знает прежнюю формулу; остальные поля identity должны совпадать.
      // CAS сохраняет sessionId и отвергает конкурентную смену binding до resume.
      if (current && current.securityProfile !== securityProfile
        && legacySecurityProfiles.includes(current.securityProfile)
        && (['provider', 'cwdRealpath', 'model', 'authProfileId'] as const)
          .every((field) => current![field] === providerIdentity![field])) {
        current = await bindingStore.compareAndSwap({
          ...providerIdentity, sessionId: current.sessionId,
        }, current.generation, { legacySecurityProfiles });
      }

      const identityMatches = current
        && (['provider', 'cwdRealpath', 'model', 'authProfileId', 'securityProfile'] as const)
          .every((field) => current[field] === providerIdentity![field]);

      // Выжимка имеет смысл только в той сессии, чью память переносит операция.
      // Ротация здесь скрыла бы потерю исходной памяти успешным ответом новой сессии.
      if (compact && (!identityMatches || !current?.sessionId || current.sessionId !== sessionId)) {
        return channel.refuse(409, {
          error: 'workdir_origin_changed',
          message: 'Профиль или сессия исполнителя изменились. Для смены папки выберите явный сброс памяти.',
        });
      }

      if (!current || !identityMatches) {
        if (current?.sessionId && current.cwdRealpath !== cwdRealpath && !summaryWorkspace) {
          rotationNote = `Новая сессия в ${cwdRealpath}: папка сменилась, прежний разговор агент не помнит.`;
        } else if (current?.sessionId && !summaryWorkspace
          && (current.securityProfile !== securityProfile || current.authProfileId !== authProfileId)) {
          rotationNote = 'Новая сессия: профиль исполнителя изменился (сборка, права или ключ доступа), '
            + 'прежний разговор агент не помнит.';
        }

        if (rotationNote && chatKey) {
          // Плашка перехода — запись ленты: её пишет автор, событие chat-store
          // придёт из истории изменений writer.
          await historyWriter.mutateChat(chatKey, () => ({}), {
            note: {
              role: 'note',
              text: rotationNote,
              serverCanonical: true,
            },
          });
        }

        providerBinding = await bindingStore.rotate(providerIdentity, current?.generation ?? null);
      } else {
        providerBinding = current;
      }
      sessionId = providerBinding.sessionId || null;
      if (sessionId) {
        await bindingStore.assertResumeOwner({ chatKey: chatKey!, provider: target.provider, sessionId });
      }
      cwd = cwdRealpath;
    }

    // Разрешения (claude): default-режим, на действия агент спрашивает через
    // наш MCP-инструмент → всплывашка в браузере.
    const permissionMcp = helperCommand('chat-permission-mcp', []);
    const mcpConfig = {
      mcpServers: {
        'grigdesk-perm': {
          command: permissionMcp.command,
          args: permissionMcp.args,
          // Сколько CLI готов ждать ответа на вызов инструмента. Без этого он обрывает
          // ожидание своим дефолтом (минуты) — и вопрос «висел» бы только у нас на экране,
          // а агент уже пошёл дальше. Дублируется переменной MCP_TOOL_TIMEOUT ниже.
          timeout: PERM_WAIT_MS,
          env: {
            GRIGDESK_PERM_URL: `http://127.0.0.1:${config.port}/api/chat/permission-request`,
            GRIGDESK_CHAT_KEY: chatKey || '',
            // Секрет процесса: у дочернего claude нет сессионной cookie, а вход в GrigDesk
            // закрывает весь /api — без этого заголовка разрешения и вопросы упирались бы в 401.
            GRIGDESK_INTERNAL: routeProfile && internalToken && chatKey
              ? routePermissionToken(internalToken, chatKey) : internalToken || '',
          },
        },
        ...(workIpc ? { 'grigdesk-work': workIpc.mcpServer } : {}),
      },
    };

    // Ход можно оборвать кнопкой «стоп»: контроллер живёт в activeRuns, POST /api/chat/stop
    // дёргает abort, execFile убивает CLI.
    if (scheduledOwner && (draining || !providerBinding?.sessionId)) {
      return;
    }

    let scheduleDispatchAttempted = false;
    const ac = new AbortController();
    const storageStop: { problem?: Error } = {};
    const previousRunId = String(target.record?.executionRunId || '');
    const historyFailure = () => {
      storageStop.problem ??= new ChatHistoryError(
        'history_io', 'Не удалось записать часть истории. Ход остановлен. Проверьте место на диске.',
        { statusCode: 503 },
      );
      ac.abort();
    };
    // compact — служебный ход сжатия: окна показывают его не «думает…», а вертящимся
    // кольцом контекста. Флаг обязан быть здесь, а не только в затеявшем окне: у родного
    // компакта нет ни шагов, ни прогресса (см. ниже), так что второму устройству
    // догадаться о сжатии больше неоткуда.
    // Конец хода как обещание: слив остановки ждёт его, а не опрашивает activeRuns.
    let finishRun!: () => void;
    const finished = new Promise<void>((resolve) => { finishRun = () => resolve(); });
    const historySteps = chatKey && !summaryWorkspace ? new LiveSteps({
      runId,
      save: (batch) => historyWriter.appendEvents(chatKey, target.record?.historyClearId || '', batch),
      onFailure: (error) => {
        fastify.log.warn({
          chatKey,
          runId,
          code: (error as ChatFailure)?.code,
        }, 'чат: не удалось подтвердить порцию шагов, ход остановлен');
        historyFailure();
      },
    }) : undefined;
    const runRec: RunningTurn = {
      runId,
      snapshot: {
        chatKey: String(chatKey || ''),
        runId,
        ...(channel.turnId ? { turnId: channel.turnId } : {}),
        providerId: executor.id,
        requestedModelId: model,
        permissionMode,
        cwd,
        extraDirs: visibleExtraDirs(uniqueExtraDirs, [attachDir, ...artifactsDirs]),
      },
      startedAt: Date.now(),
      tokens: 0,
      steps: historySteps?.visible ?? [],
      historySteps,
      historyFailure,
      protectArtifactLinks: artifactRun?.protectLinks,
      media: mediaRoute && artifactRun && chatKey ? turnMedia({
        route: mediaRoute,
        access: () => executor.mediaAccess?.(config),
        signal: ac.signal,
        finished,
        folder: path.join(artifactRun.directory, 'results'),
        roots: async (args) => chatMediaRoots({
          cwd: workspace.cwd,
          extraDirs: workspace.extraDirs,
          attachments: attachDir,
          owned: (await artifactRuns?.roots(chatKey) ?? []).map((root) => root.path),
          privateDirs: [artifactsDir, config.chatsDir, config.dataStateDir, config.dataHome],
        }, args),
        confirm: async (description, signal) => {
          const decision = await requestDirectInteraction({
            tool: 'Отправить файлы и описание для генерации с разовым расходом квоты?',
            input: { description },
            canRemember: false,
            requiresExplicitUser: true,
            signal,
          }, chatKey);

          return decision.allow === true && activeRuns.get(chatKey)?.runId === runId;
        },
      }) : undefined,
      historyClearId: target.record?.historyClearId || '',
      ac,
      compact: !!plan,
      workToolScopeKey,
      sessionId: sessionId || null,
      finished,
      finish: () => finishRun(),
      ...(channel.turnId ? { turnId: channel.turnId } : {}),
    };
    // Слив остановки: ход не закончился даже после прерывания — его лента, id сессии и
    // итог пишутся в ленту прямо сейчас (interruptedBy server_shutdown). Если ход всё же
    // завершится позже, appendFinal с тем же ключом runId+turnId заменит заглушку ответом.
    let abandonment: Promise<void> | undefined;
    let abandonedRecorded = false;
    let turnSettled = false;
    let assistantOutputSealed = false;

    runRec.abandon = async () => {
      if (abandonment || turnSettled || !chatKey || (scheduledOwner && !scheduleDispatchAttempted)) {
        return;
      }

      abandonment = settleTurnToTape(chatKey, channel.turnId, {
        chatKey,
        reply: SHUTDOWN_CUT_REPLY,
        stopped: true,
        interruptedBy: 'server_shutdown',
        steps: [...runRec.steps],
        sessionId: runRec.sessionId || null,
        ...normalizeContextUsage(runRec),
        cost: null,
        modelRef,
        model: model || null,
        effort: runEffort || null,
        runId,
        at: Date.now(),
      });

      await abandonment;
      abandonedRecorded = true;

      writeOperationalEvent('chat.turn.abandoned', 40, {
        provider: executor.id,
        startedAt: runRec.startedAt,
        reason: 'server_shutdown',
      });
      announceDone({
        chatKey,
        ...(channel.turnId ? { turnId: channel.turnId } : {}),
        queued: turnLedger.queued(chatKey).length,
        at: Date.now(),
      });
    };

    // Настоящий итог ждёт уже начатую запись слива и становится последней версией.
    // После этого слив не может начать запись новой заглушки.
    const markTurnSettled = async () => {
      turnSettled = true;
      await abandonment?.catch(() => {});
    };

    let outcome: 'completed' | 'stopped' | 'failed' | 'delivery_failed' | 'skipped' = 'failed';
    let phase = 'preparation';
    let failureKind: string | undefined;
    // Исходный код последнего сбоя: адаптер объявляет его в turnFailure или в ошибке хода.
    let failureCode = 'unknown';
    let failedStream: StreamDiagnostics | undefined;

    channel.runId = runId;

    try {
      if (channel.turnId) {
        await turnLedger.update(channel.turnId, { runId, workspace });
      }
      if (historyClosing) {
        return channel.settled();
      }
      if (chatKey) {
        activeRuns.set(chatKey, runRec);
        ac.signal.addEventListener('abort', () => opts.dbChatAccess?.endTurn(chatKey, runId), {
          once: true,
        });
        backgroundRuns.hide(chatKey);
        // Канал уточнений открывается на этот запуск; транспорт зарегистрирует порт сам.

        inTurnMessages.beginRun({
          chatKey,
          historyClearId: target.record?.historyClearId || '',
          runId,
          ...(channel.turnId ? { parentTurnId: channel.turnId } : {}),
          images: parseInTurnCapability(executor.inTurnInput)?.images === true,
        });

        if (plan) {
          inTurnMessages.setAvailability(runId, false, 'compacting');
        } else if (!executor.inTurnInput) {
          // Исполнитель честно не умеет ввод в активный ход: причина называется сразу,
          // а не выглядит как «транспорт ещё не поднялся».
          inTurnMessages.setAvailability(runId, false, 'unsupported');
        }

        // Ход пошёл: окна снимают со своего сообщения метку «ждёт очереди».
        fastify.sse.broadcast('chat-turn-start', {
          chatKey,
          at: runRec.startedAt,
          runId,
          snapshot: runRec.snapshot,
          compact: !!plan,
          inTurn: publicInTurnState(runId),
          ...(channel.turnId ? { turnId: channel.turnId } : {}),
        });
      }
      // Ожидание ответа человека не должно упираться в таймаут вызова MCP-инструмента.
      const baseEnv = claudeAuth ? claudeAuth.env() : process.env;
      const routeEnv = routeProfile && internalToken ? {
        GRIGDESK_CLI_TOKEN: routeAuthoringToken(internalToken, routeProfile),
        GRIGDESK_BASE_URL: `http://127.0.0.1:${config.port}`,
      } : {};
      // Порог автокомпакта из «Настроек → Запуски» — только тем CLI, у кого такая ручка
      // вообще есть (executor.autoCompactEnv). Читаем перед каждым ходом: правка настройки
      // действует сразу, без рестарта сервера. 0 — не вмешиваемся, у CLI остаётся свой.
      const compactWindow = Math.max(0, Number(currentPrefs.chatAutoCompactWindow) || 0);
      const compactEnv = compactWindow && executor.autoCompactEnv
        ? { [executor.autoCompactEnv]: String(compactWindow) }
        : {};

      // Живая сессия: процесс исполнителя переживает свой ход. Только так фоновая команда
      // и субагент доживают до конца, а CLI получает возможность разбудить модель сам —
      // разовый запуск умирал вместе с ответом, и обещание «сообщу, когда закончится»
      // выполнить было физически нечем. Умеет ли исполнитель жить между ходами, объявляет
      // он сам (executor.session), а тумблер prefs оставлен для отката: живой процесс
      // держит память и свои MCP-серверы.
      const liveTurn = !routeProfile && currentPrefs.chatLiveSessions !== false && !!chatKey
        && liveSessionEnabled(executor, { config, providerSettings });

      if (!liveTurn && chatKey && liveSessions.has(chatKey)) {
        await liveSessions.close(chatKey, 'живой профиль отключён');
      }

      if (liveTurn) {
        // Кнопка «стоп» остаётся прежней ручкой: она дёргает abort, а мы превращаем его
        // в прерывание ХОДА. Убивать процесс больше нельзя — вместе с ним умрёт разговор.
        ac.signal.addEventListener('abort', () => {
          liveSessions.interrupt(chatKey).catch((error) => {
            fastify.log.warn({ chatKey, err: error?.message }, 'чат: не удалось прервать ход живой сессии');
          });
        }, { once: true });
      }

      // Копия шага в activeRuns нужна окну, открытому посреди хода. Окно скользящее, как у
      // sink: раньше здесь копились первые 400 шагов, и после F5 длинный ход показывал
      // начало часовой давности вместо того, что идёт прямо сейчас.
      // Вынесено из onStep, потому что этим же путём идёт служебная отметка повтора: она
      // приходит не от исполнителя, и аттестацию озвучки трогать не должна.
      const publishStep = (step: ChatStep) => {
        if (!chatKey) return;
        if (activeRuns.get(chatKey)?.runId !== runId) {
          return;
        }

        const a = activeRuns.get(chatKey);

        if (a?.historySteps) {
          a.historySteps.push(step);
        } else if (a) {
          pushChatStep(a.steps, step, MAX_CHAT_STEPS);
        }

        fastify.sse.broadcast('chat-step', {
          chatKey,
          runId,
          step,
        });
      };

      artifactRun?.watch?.((problem) => {
        if (!ac.signal.aborted) {
          storageStop.problem = problem;
          ac.abort();
        }
      }, (limit) => publishStep({
        k: 'note',
        text: `Артефакты запуска достигли ${limit} ГиБ. Проверь место в хранилище проекта.`,
        at: Date.now(),
      }));

      if (!plan && !slash && chatKey) {
        // Сервер сам вклеивает выжимку в prompt и потребляет pendingSeed: лента
        // хранит чистую реплику человека, клиент не переносит seed в тексте.
        const seed = await workdirTransitions.claimSeed(chatKey, channel.turnId, true);

        if (seed) {
          const summary = `[Выжимка предыдущего разговора — продолжаем с этого места]\n${seed}\n[/Выжимка]`;

          fullMessage = skill ? `${fullMessage}\n\n${summary}` : `${summary}\n\n${fullMessage}`;
        }
      }
      if (rotationNote) {
        publishStep({
          k: 'note',
          text: rotationNote,
          at: Date.now()
        });
      }

      // Барьер истории больше не нужен: реплики, уточнения и завершённые блоки легли
      // в ленту своими durable-аппендами до старта исполнителя (контракт §5).

      // Исполнитель может сохранить схему с первого хода. Берём текст из фактически
      // выданного описания после ограничения действий по правам этого разговора.
      const browserHint = workToolsValue.descriptors.find((tool) => tool.name === BROWSER_DESCRIPTOR.name);

      if (browserOwner && !plan && !slash && typeof browserHint?.description === 'string') {
        fullMessage += '\n\n[Системные инструменты GrigDesk]\n'
          + 'Для браузерной проверки используй grigdesk_browser; отдельный браузер не запускай. '
          + browserHint.description + '\n[/Системные инструменты GrigDesk]';
      }

      let schedule: ExecutorScheduleRun | undefined;

      if (chatKey && !summaryWorkspace && executor.scheduledTurnsEnabled?.(providerSettings)) {
        const saveSchedule = (session: string, nextAt: number | null) =>
          scheduledTurns.save(chatKey, executor.id, session, nextAt);

        schedule = scheduledOwner ? {
          dispatchSessionId: scheduledOwner.sessionId,
          /**
           * Между выбором расписания и отправкой мог смениться исполнитель.
           * Повторно сверяем поколение сессии, рабочую папку и разрешения.
           */
          async validate() {
            const fresh = await history.readMetadata(chatKey);
            const binding = await bindingStore.read(chatKey);
            const workspaceNow = fresh && await workspaceOf(fresh);
            const branchBusy = (await Promise.all([cwd, ...extraDirs].map((dir) =>
              fastify.codeBranchBusy?.(dir)))).some(Boolean);
            const strictDb = (fastify.pluginSettings?.('db') as { strictClientPolicy?: unknown } | null)
              ?.strictClientPolicy === true;

            if (!fresh || fresh.archived || draining || ac.signal.aborted
              || clearingOrDeletingChats.has(chatKey) || branchBusy || workdirTransitions.isBusy(chatKey)
              || binding?.generation !== providerBinding?.generation
              || workspaceNow?.workspaceKey !== workspace.workspaceKey
              || !sameModelRef(fresh.modelRef, target.record?.modelRef)
              || fresh.mode !== target.record?.mode || fresh.effort !== target.record?.effort
              || settingsFingerprint(prefs.read().providerSettings?.[executor.id] ?? {})
                !== scheduledSettings
              || localRunSettings.blockDirectDb !== (fastify.pluginEnabled?.('db') === true)
              || localRunSettings.strictUnknownDbClient !== strictDb) {
              throw new Error('Состояние чата изменилось до доставки расписания.');
            }

            scheduleDispatchAttempted = true;
          },
          onNext: saveSchedule,
        } : {
          beforePrompt: (session) => saveSchedule(session, 0),
          onNext: saveSchedule,
        };
      }

      if (scheduledOwner && !schedule) {
        return channel.settled();
      }

      const runArgs: ExecutorTurnOptions = {
        // Это поколение аккаунта процесса: callback работает после хода и в простое.
        // Сверка activeRuns здесь отвергла бы события живой сессии следующего хода.
        onProviderUsage: fastify.providerUsageSink?.(executor.id),
        config,
        chatKey,
        signal: ac.signal,
        env: {
          ...baseEnv,
          MCP_TOOL_TIMEOUT: String(PERM_WAIT_MS),
          ...compactEnv,
          ...routeEnv,
        },
        message: fullMessage,
        systemInstructions,
        ...(!plan && !slash ? { userMessage: message, userCommand: directive } : {}),
        // Запрос выжимки для переноса рабочей папки всегда требует текста.
        // Только обычное сжатие текущей сессии допускает замену на нативное.
        preferNativeCompact: !!sessionId && plan?.kind === 'summary' && !summaryWorkspace,
        onCommandCatalog: !chatKey || routeProfile || summaryWorkspace ? undefined : (id, catalog) => {
          if (!ac.signal.aborted) {
            commandCatalogs.put(chatKey, {
              provider: target.provider,
              model: target.model,
              workspaceKey: workspace.workspaceKey,
              sessionId: id,
              catalog,
            });

            // Если итог уже пишется или записан, окно могло прочитать прежний снимок.
            // У каталога своя отметка: ревизию истории и карточки менять не нужно.
            if (assistantOutputSealed) {
              fastify.sse.broadcast('chat-command-catalog', { chatKey });
            }
          }
        },
        cwd,
        extraDirs: uniqueExtraDirs,
        model,
        effort: runEffort,
        sessionId,
        attachmentPaths: attachPaths,
        // Каталог вложений чата: адаптер может открыть его агенту на чтение заранее, чтобы
        // картинка из уточнения посреди хода открылась без вопроса человеку.
        attachmentsDir: attachDir,
        // Каталоги документации включённых плагинов — так же только на чтение: подсказка
        // называет оглавления, а рабочая папка разговора может лежать вне каталога плагинов.
        pluginDocsDirs: pluginDocs.map((entry) => entry.dir),
        permissionMode,
        modeSelection,
        runtimeProfileFingerprint,
        mcpConfig,
        mcpServers: workIpc ? [{ name: 'grigdesk-work', ...workIpc.mcpServer }] : [],
        permissionPromptTool: 'mcp__grigdesk-perm__approve',
        workTools: workToolsValue,
        workToolScopeKey,
        providerSettings,
        ...(schedule ? { schedule } : {}),
        nativeSettings,
        preparedRuntime,
        nativeSettingsFingerprint: nativeSettings?.fingerprint ?? '',
        // Claude получает порог через env выше, Codex — как официальный config override
        // в своих exec-args. Одно значение настроек, transport выбирает сам executor.
        compactWindow,
        log: fastify.log,
        onRunMetadata: (metadata) => {
          if (activeRuns.get(chatKey)?.runId !== runId) {
            return;
          }
          if (!metadata.actualModelId
            || (metadata.modelSource !== 'session' && metadata.modelSource !== 'response')) {
            return;
          }
          if (runRec.snapshot.modelSource === 'response' && metadata.modelSource === 'session') {
            return;
          }
          if (runRec.snapshot.actualModelId === metadata.actualModelId
            && runRec.snapshot.modelSource === metadata.modelSource) {
            return;
          }

          runRec.snapshot = { ...runRec.snapshot, ...metadata };
          fastify.sse.broadcast('chat-run-metadata', {
            chatKey,
            runId,
            snapshot: runRec.snapshot,
          });
        },
        // ACP возвращает id новой сессии до prompt. Фиксируем его CAS-записью ДО
        // передачи пользовательского текста, чтобы другой чат не мог присвоить id.
        // У остальных исполнителей id известен с первого события потока: запоминаем его в
        // записи хода и сообщаем окнам сразу (SSE `chat-session`), а не в конце хода —
        // иначе перезапуск сервера посреди первого хода оставлял чат без сессии, и
        // следующее сообщение начинало разговор с нуля.
        onSessionCreated: async (newSessionId) => {
          if (historyClosing) {
            throw new ChatHistoryError('history_closed', 'Хранилище истории закрыто.');
          }

          let known = String(newSessionId || '');
          if (!known) return;
          if (executor.sessionBinding) {
            const saved = await bindingStore.compareAndSwap({
              ...providerIdentity,
              sessionId: known,
            }, providerBinding!.generation);
            providerBinding = saved;
            sessionId = saved.sessionId;
            lastSession.set(chatKey, saved.sessionId);
            known = String(saved.sessionId || known);
          }
          runRec.sessionId = known;

          if (chatKey && !summaryWorkspace) {
            // Контракт §11: id сессии и снимок папки — server-owned метаданные ленты.
            await historyWriter.mutateChat(chatKey, (record) => ({
              sessionId: known,
              workdirState: {
                ...record.workdirState,
                committed: workspace,
                sessionWorkspace: workspace,
              },
            }));
          }
          if (chatKey) {
            fastify.sse.broadcast('chat-session', {
              chatKey,
              runId,
              sessionId: known,
              at: Date.now(),
            });
          }
        },
        // Мост всплывашки для исполнителей, которые спрашивают GrigDesk напрямую (например, Kimi по
        // ACP). Выдаётся всем: не поддерживающий
        // его executor просто не вызовет колбэк, а вендорной ветки в ядре не остаётся.
        // Канал ввода в активный ход. Порт принадлежит конкретному запуску: чужой runId
        // отсекается сверкой с activeRuns, поэтому поздние события старого хода не
        // открывают канал следующему.
        onInTurnReady: (port: InTurnPort) => {
          if (activeRuns.get(chatKey)?.runId !== runId) {
            port.close?.('stale_run');

            return;
          }

          inTurnMessages.registerPort(runId, {
            deliver: async (input) => {
              const images = await inTurnImagePaths(input.attachments);

              if (!images) {
                return {
                  ok: false,
                  code: 'attachment_missing',
                  message: 'Картинка уточнения пропала до передачи агенту.',
                };
              }

              const paths = images.map((image) => image.path);
              const text = images.length
                ? chatAttachmentsBlock(paths, { vision: visionHintAvailable(executor) })
                  + (input.text || 'Посмотри вложения.')
                : input.text;

              return port.deliver({
                ...input,
                text: withChatImageHint(text, outputDir, !!artifactRun, artifactRun?.cache),
                ...(images.length ? { images } : {}),
              });
            },
            close: (reason) => port.close?.(reason),
          });

          if (questionHolds.has(runId)) {
            const hold = questionHolds.get(runId)!;

            hold.desired = { available: true };
            inTurnMessages.setAvailability(runId, false, 'awaiting_answer');
          }
        },
        onInTurnAvailability: (status: { available: boolean; reason?: InTurnUnavailableReason }) => {
          if (activeRuns.get(chatKey)?.runId !== runId) {
            return;
          }

          publishInTurnAvailability(runId, status);
        },
        onInTurnReceipt: async (event: InTurnReceiptEvent) => {
          if (historyClosing) {
            return;
          }

          await inTurnMessages.noteReceipt({
            ...event,
            runId,
            chatKey: String(chatKey || ''),
          });
        },
        onAssistantMessage: async (event: InTurnAssistantEvent) => {
          // После выбора итога ленту закрывает сам чат. Запоздалое событие
          // исполнителя не может создать новую реплику после итоговой записи.
          if (assistantOutputSealed || historyClosing) {
            return;
          }

          await assistantPublisher.publish(runId, String(chatKey || ''), {
            ...event,
            modelRef,
            generation: runRec.historyClearId,
          });
        },
        onPermission: (presentation) => {
          // режим GrigDesk «auto»: исполнитель продолжает спрашивать (у Kimi ACP остаётся
          // в default), а на безопасные запросы отвечает общий классификатор.
          // Деструктивные и неизвестные формы по-прежнему уходят человеку во всплывашку.
          if (permissionMode === 'auto' && presentation?.requiresExplicitUser !== true) {
            const decision = autoDecision(presentation);
            if (decision.verdict === 'allow') return { allow: true };
            fastify.log.info({ chatKey, tool: presentation?.tool, reason: decision.reason }, 'Авто-режим: действие — на подтверждение человеку');
          }
          return requestDirectInteraction(presentation, chatKey);
        },
        // Живой счётчик РАСХОДА хода → SSE → «Думаю… · N ток.» в чате. Снимок контекста
        // передаём целиком: без окна и статуса новая цифра могла рисоваться по старой
        // шкале. Отсутствующий замер не подменяем нулём.
        onProgress: chatKey ? (tokens, info) => {
          if (activeRuns.get(chatKey)?.runId !== runId) {
            return;
          }

          const contextUsage = normalizeContextUsage(info);
          const contextCache = normalizeContextCache(info?.contextCache);
          // Оценку (Claude и DeepSeek считают вывод по символам) помечаем отдельно:
          // в окне она показывается как «≈», и путать её с замером нельзя.
          const isEstimate = typeof info?.tokensIsEstimate === 'boolean'
            ? { tokensIsEstimate: info.tokensIsEstimate }
            : {};
          const a = activeRuns.get(chatKey);
          // Тик расхода — только память (контракт §5 «класс буфер»): добавляем прирост
          // счётчика хода, сбросит его usage.flush перед финалом или фоновый таймер.
          const accounted = Number(runUsageAccounted.get(runId) || 0);

          // Промежуточная оценка для индикатора может быть выше точного итога.
          // Такой замер обновляет только живую строку и снимок запуска.
          if (info?.previewOnly !== true && tokens > accounted) {
            runUsageAccounted.set(runId, tokens);
            historyWriter.usage.add(chatKey, {
              outputTokens: tokens - accounted,
              at: Date.now(),
            });
          }

          if (a) {
            a.tokens = tokens;
            Object.assign(a, contextUsage, isEstimate);
            if (contextCache) a.contextCache = contextCache;
          }

          fastify.sse.broadcast('chat-progress', {
            chatKey,
            runId,
            tokens,
            ...contextUsage,
            ...isEstimate,
            ...(contextCache ? { contextCache } : {}),
          });
        } : undefined,
        // Лента хода (размышления, инструменты, их результаты) — живьём в окно.
        // Копия в activeRuns: перезагрузка страницы посреди хода не теряет показанное.
        // Параллельно шаги копятся в буфере ПОПЫТКИ: он нужен только как запасная лента
        // для исключения без steps и никогда не решает, был ли прогресс.
        onStep: chatKey ? (step) => {
          pushChatStep(attemptSteps, step, MAX_CHAT_STEPS);
          publishStep(step);
        } : undefined,
      };
      runRec.onPermission = runArgs.onPermission;
      // Один вход для обоих путей: живая сессия отдаёт то же, что разовый запуск,
      // поэтому остальной код хода про смену модели работы ничего не знает.
      // Попытка автопродолжения подменяет ТОЛЬКО сообщение и сессию: рабочие корни,
      // модель, права и вложения уже зафиксированы исходным ходом. Оба пути —
      // живой и разовый — получают одинаковые значения, иначе они разошлись бы.
      const runTurn = (attempt?: { message: string; sessionId: string }): Promise<ExecutorRunResult> => {
        if (historyClosing) {
          return Promise.reject(new ChatHistoryError('history_closed', 'Хранилище истории закрыто.'));
        }
        if (storageStop.problem) {
          return Promise.reject(storageStop.problem);
        }

        const attemptArgs = attempt
          ? {
            ...runArgs,
            message: attempt.message,
            userMessage: undefined,
            userCommand: undefined,
            sessionId: attempt.sessionId,
            // Вложения исходного запроса повторно не отправляются: агент сверяет уже
            // сохранённые файлы сам, а каталог вложений остаётся ему доступен.
            attachmentPaths: [],
          }
          : runArgs;

        return liveTurn
          ? liveSessions.run({
            ...attemptArgs,
            executor,
            sessionIdAuthoritative: !!executor.sessionBinding,
          }, {
            permissionMode: attemptArgs.permissionMode,
            modeSelection: attemptArgs.modeSelection,
            preparedRuntime: attemptArgs.preparedRuntime,
            runtimeProfileFingerprint: attemptArgs.runtimeProfileFingerprint,
            message: attemptArgs.message,
            signal: attemptArgs.signal,
            attachmentPaths: attemptArgs.attachmentPaths,
            attachmentsDir: attemptArgs.attachmentsDir,
            onStep: attemptArgs.onStep,
            onProgress: attemptArgs.onProgress,
            onPermission: attemptArgs.onPermission,
            onSessionCreated: attemptArgs.onSessionCreated,
            onCommandCatalog: attemptArgs.onCommandCatalog,
            onRunMetadata: attemptArgs.onRunMetadata,
            // Канал уточнений живого режима идёт тем же путём, что разовый: иначе
            // у живой сессии он молча закрывался бы, а окно показывало «недоступно».
            onInTurnReady: attemptArgs.onInTurnReady,
            onInTurnAvailability: attemptArgs.onInTurnAvailability,
            onInTurnReceipt: attemptArgs.onInTurnReceipt,
            onAssistantMessage: attemptArgs.onAssistantMessage,
          }) as Promise<ExecutorRunResult>
          : executor.run(attemptArgs);
      };

      // Тип шире результата адаптера: после петли у хода появляются поля цепочки
      // (вид сбоя, число начатых продолжений, исход) — их читает итог.
      phase = 'execution';
      writeOperationalEvent('chat.turn.start', 30, { provider: executor.id, startedAt: runRec.startedAt });

      let out: ExecutorRunResult & Partial<AutoContinueResult> = await runTurn();

      if (historyClosing || (scheduledOwner && out.scheduleSkipped)) {
        outcome = 'skipped';

        return channel.settled();
      }
      // Пустой ход (ноль шагов, ноль стоимости) = CLI умер на старте и НИЧЕГО не сделал.
      // Повторить его безопасно — и честнее, чем отдать человеку заглушку и ждать, что
      // он пришлёт сообщение заново (а он пришлёт — и получит то же самое).
      // Ход сжатия не повторяем: у родного компакта stdout пуст ВСЕГДА (вывод слэш-команды
      // локальный, в поток он не идёт), так что «пустой ход» тут — норма, а второй прогон
      // сжал бы уже сжатое. Та же логика у служебного слэш-хода: команда выполнена, повтор
      // небезопасен (например claude /clear начал бы ещё одну сессию).
      attemptSteps = [];

      if (!ac.signal.aborted && !slash && mayRetryEmptyRun(executor, out, { compact: !!plan })) {
        fastify.log.warn({ chatKey, subtype: out.subtype }, 'чат: ход пустой (ноль шагов) — повторяю один раз');
        // Повтор человек видит вторым «стартом» в ленте, и без объяснения это читается
        // как дубль показа. Отметку ставит GrigDesk: у исполнителя события на это нет, а
        // лента обязана объяснять собственные строки.
        const retryNote = {
          k: 'note',
          level: 'warn',
          at: Date.now(),
          text: 'Пустой запуск: агент не сделал ни шага — повторяю ход',
        };
        publishStep(retryNote);
        // Ленту пустого запуска не выбрасываем: сохранённый ход обязан совпасть с тем,
        // что человек видел живьём, — старт, отметка, второй старт.
        const emptySteps = Array.isArray(out.steps) ? out.steps : [];

        attemptSteps = [];
        out = await runTurn();
        const retrySteps = Array.isArray(out.steps) ? out.steps : [];
        out = { ...out, steps: [...emptySteps, retryNote, ...retrySteps] };
      }

      // Автопродолжение: тот же ход, тот же runId, только просьба продолжить. Исходный
      // запрос не повторяется ни при каком значении признаков адаптера, поэтому решение
      // принимается по явному turnRecovery Р2 и реестру видов сбоя.
      const continuationMode = !scheduledOwner && !plan && !slash && !summaryWorkspace && Boolean(chatKey)
        && !out?.stopped && !out?.sessionReset && !out?.sessionResetFailed;

      if (out?.deliveryFailure && continuationMode) {
        out = await continueAfterFailures(out, {
          isEnabled: () => (prefs?.read?.() || {}).chatAutoContinue !== false,
          rules: executor.turnFailureRules,
          delaysMs: opts.autoContinueDelaysMs || AUTO_CONTINUE_DELAYS_MS,
          signal: ac.signal,
          continueMessage: AUTO_CONTINUE_PROMPT,
          run: (attempt) => runTurn(attempt),
          attemptSteps: () => attemptSteps,
          openWait: () => openContinueWait(String(chatKey), ac.signal),
          hasQueued: () => hasQueuedTurn(String(chatKey)),
          beforeWait: async () => {
            // Поддерживающий уточнения адаптер теряет канал упавшей попытки: его блоки
            // закрываются, а записи доводятся до диска ДО паузы. Ошибка здесь —
            // обычная ошибка хода, а не повод продолжать модель.
            inTurnMessages.setAvailability(runId, false, 'not_ready');

            await assistantPublisher.abandonOpen(runId);
            await assistantPublisher.flush(runId);
          },
          publishNote: (step) => publishStep(step),
          onSummary: (summary) => {
            continuationState.summary = summary;
          },
          log: fastify.log,
        });
      }

      await assistantPublisher.flush(runId);
      out = normalizeExecutorContextCache(out);

      if (storageStop.problem) {
        throw Object.assign(storageStop.problem, {
          stopped: true,
          steps: out.steps,
          sessionId: out.sessionId,
        });
      }

      if (chatKey && !slash && !plan && !summaryWorkspace && out.turnTokens) {
        fastify.recordProviderTurnTokens?.(executor.id, out.turnTokens);
      }

      // ACP может вернуть end_turn без единого chunk/шага. После принятого prompt
      // повторять нельзя: модель могла выполнить действие, а ответ потеряться. Но и
      // выдавать `(пусто)` как успешный ответ нельзя. На pinned Kimi 0.31.1 так ход
      // завершался после resume отменённой сессии (на 0.33.0 не воспроизводится, см.
      // tools/kimi-resume-smoke.mjs); ветка остаётся страховкой: инвалидируем только
      // binding, чтобы следующий ЯВНЫЙ запрос пользователя начал чистую session без
      // автоповтора, а досье (stopped-brief) передаст туда выжимку сделанного.
      // Служебный слэш-ход под эту ловушку не попадает: молчание команды — штатно.
      if (!scheduledOwner && !slash && !plan && executor.sessionBinding && out?.emptyRun) {
        try {
          await invalidateProviderSession(chatKey!, target.provider, {
            expectedSessionId: out.sessionId || sessionId || '',
            reason: 'empty_post_prompt',
          });
        } catch (resetErrorValue) {
      const resetError = resetErrorValue as ChatFailure;
          fastify.log.error(
            { chatKey, provider: target.provider, err: resetError.message },
            'provider binding после пустого хода не сброшен',
          );
          const error: Error & { code?: string; sessionResetFailed?: boolean } = new Error(
            'Исполнитель завершил ход без ответа, но сессию сбросить не удалось.'
            + ' Выполни явный сброс памяти перед повтором.',
          );
          error.code = 'provider_session_reset_failed';
          error.sessionResetFailed = true;
          throw error;
        }
        const error: Error & { code?: string; sessionReset?: boolean } = new Error(
          'Исполнитель завершил ход без ответа. Сессия сброшена; повтори сообщение явно.',
        );
        error.code = 'provider_empty_response';
        error.sessionReset = true;
        throw error;
      }
      // Итог сжатия. Наружу — короткая строка для ленты: сырой вывод тут либо пуст
      // (родной компакт), либо это сама выжимка — она не ответ агента человеку, а семя
      // новой сессии, поэтому уезжает отдельным полем. contextTokens этого хода —
      // размер контекста ДО сжатия (выжимку писали, читая всю переписку), поэтому его
      // не отдаём вовсе: настоящий размер измерит следующий обычный ход.
      if (plan) {
        if (out.nativeCompact && runArgs.preferNativeCompact && out.sessionId === runArgs.sessionId) {
          plan.kind = 'native';
        }

        const seed = plan.kind === 'summary' ? String(out.reply || '').trim() : '';
        if (plan.kind === 'summary' && !seed) throw new Error('Исполнитель не вернул выжимку — контекст не сжат.');
        // Выжимка — семя НОВОЙ сессии, а живой процесс помнит старый разговор внутри
        // себя. Оставь его — и следующий ход придёт с пустым sessionId, который пул
        // считает «окно ещё не знает id» (liveSessions.ts), поднимет прежнюю сессию и
        // приклеит выжимку поверх полного контекста: сжатия не случится, а через
        // четверть часа исполнитель сожмёт ход сам и ответит вместо работы своей
        // выжимкой (инцидент 14.09.2026). Поэтому старую сессию гасим здесь же, как это
        // делает явный сброс памяти, и id наружу не отдаём — иначе он вернулся бы в
        // lastSession и через pending. Родному компакту всё это не нужно: сессия та же.
        if (plan.kind === 'summary' && !summaryWorkspace) {
          lastSession.delete(chatKey);
          if (liveTurn) await liveSessions.close(chatKey, 'контекст сжат выжимкой');
          // У исполнителей с server-owned binding (DeepSeek, Kimi) id сессии живёт не в
          // чате, а в sidecar: без ротации следующий ход резюмировал бы прежнюю сессию и
          // клеил выжимку поверх полного контекста — 580 К токенов после «сжатия»
          // (инцидент 21.09.2026). Ротируем так же, как явный сброс памяти.
          if (executor.sessionBinding && chatKey) {
            await invalidateProviderSession(chatKey, target.provider, { reason: 'compact' });
          }
        }

        out = {
          ...out,
          ...(plan.kind === 'summary' && !summaryWorkspace ? { sessionId: null } : {}),
          reply: '🗜 Контекст сжат.',
          contextTokens: 0,
          compact: { kind: plan.kind, seed },
        };
      }
      // Служебная команда без вывода — не «пустой ход», а штатное молчание локальной
      // команды: подтверждаем плашкой (role: note на клиенте), как это делает сжатие.
      if (slash && !String(out?.reply || '').trim()) {
        out = { ...out, reply: `✓ Команда ${slash.cmd} выполнена локально — вывода нет.`, note: true };
      }
      // Ход закончился сообщением, которое CLI сочинил САМ, не спросив модель: сеть,
      // TLS, 529 Overloaded, обрыв соединения, недельный лимит. Ответом агента это не
      // является — раньше текст «API Error: …» ложился в историю как слова модели, ход
      // считался успешным, и работа (в инциденте 10.09.2026 — 112 шагов) выглядела
      // выброшенной, а человеку приходилось самому догадываться написать «Продолжай».
      // Session при этом цела: отдаём ошибку хода вместе с лентой, id разговора и той же
      // меткой прерывания, что у перезапуска сервера, — по ней окно рисует кнопку
      // «Продолжить ход». Слово в тексте остаётся для каналов без кнопки (Telegram-пульт
      // доставляет этот же ответ текстом).
      if (out?.deliveryFailure) {
        const cliSaid = String(out.reply || '').trim();
        // Полный id разговора пригоден только без сброса сессии: сброшенная память
        // кнопкой не возвращается, и обещать её человеку нельзя.
        const resumeAvailable = Boolean(out.sessionId)
          && !out.sessionReset && !out.sessionResetFailed;
        const continued = typeof out.autoContinued === 'number' ? out.autoContinued : undefined;
        const view = deliveryFailureView({
          said: cliSaid,
          resumeAvailable,
          ...(out.failureKind !== undefined ? { kind: out.failureKind } : {}),
          ...(out.autoContinueOutcome !== undefined ? { outcome: out.autoContinueOutcome } : {}),
          ...(continued !== undefined ? { attempts: continued } : {}),
        });
        const recovered = out.autoContinueOutcome === 'recovered';

        failureKind = out.failureKind ?? classifyTurnFailure(out.turnFailure, executor.turnFailureRules).kind;
        failureCode = safeTurnFailureCode(out.turnFailure?.code);
        out = {
          ...out,
          reply: view.reply,
          // Метка прерывания — только у НЕзавершённого хода: успешное продолжение
          // является обычным ответом и кнопки не показывает.
          ...(view.resumable && !recovered ? { interruptedBy: 'delivery_failure' } : {}),
        };

        if (!view.resumable) {
          delete (out as Record<string, unknown>).interruptedBy;
        }
      }

      phase = 'finalization';

      // При отказе доставки внешний исполнитель требует самостоятельного
      // сброса. При успехе выжимка и сессия обновятся одним COMMIT с ответом.
      if (chatKey && !summaryWorkspace && !plan && !slash && out.deliveryFailure) {
        const reset = await workdirTransitions.settleSeed(chatKey, false);

        if (reset) {
          out = {
            ...out,
            ...EMPTY_WORKDIR_MEMORY,
            sessionReset: true,
          };
        }
      }

      // Итоговый текст уже может быть видимым блоком этого же хода: финал ленты
      // сливается в запись блока по assistantMessageId, дубля не возникает.
      assistantOutputSealed = true;

      artifactRun?.protectLinks(String(out.reply ?? ''));

      const explicitFinalId = String((out as Record<string, unknown>).assistantMessageId || '');
      const finalBlock = await assistantPublisher.finalBlock(
        String(chatKey || ''), runId, explicitFinalId, typeof out.reply === 'string' ? out.reply : undefined,
      );

      const finalAssistantMessageId = explicitFinalId || finalBlock?.assistantMessageId || '';

      // До записи итога закрываем остальные черновики. Иначе в окне истории
      // с limit=1 после перезапуска останется оборванная реплика вместо ответа.
      const open = assistantPublisher.live(runId);

      if (open.some((block) => block.assistantMessageId !== finalAssistantMessageId)) {
        await assistantPublisher.abandonOpen(runId, finalAssistantMessageId);
      }

      if (finalAssistantMessageId) {
        const replyText = String(out.reply ?? '');
        const successful = !out.stopped && !out.interruptedBy && !out.deliveryFailure && !plan && !out.note;

        // Если исполнитель вернул итог без отдельного закрытия реплики,
        // завершаем тот же черновик с его исходным номером до записи финала.
        if (finalBlock && !finalBlock.complete && successful && replyText.trim()) {
          await assistantPublisher.publish(runId, finalBlock.chatKey, {
            assistantMessageId: finalAssistantMessageId,
            text: replyText,
            sourceRevision: finalBlock.revision + 1,
            complete: true,
          });
        }

        out = {
          ...out,
          runId,
          assistantMessageId: finalAssistantMessageId,
          finalAssistantMessageId,
        };
      }
      // Актуальный id разговора: с ним пойдут сообщения, ждущие в очереди этого чата.
      if (chatKey && out?.sessionId) lastSession.set(chatKey, out.sessionId);
      // Ход всё-таки закончился после слива остановки: настоящий ответ важнее записи
      // «на память» — appendFinal с тем же ключом заменит заглушку.
      await markTurnSettled();
      outcome = out.stopped ? 'stopped' : out.deliveryFailure ? 'delivery_failed' : 'completed';
      // Итог пишется в ленту при любом транспорте: клиент не дождался, принят без
      // соединения или жив — сервер единственный автор истории.
      if (chatKey && !summaryWorkspace) {
        await channel.park({
          chatKey,
          role: plan || out?.note ? 'note' : (out?.deliveryFailure ? 'error' : 'assistant'),
          ...out,
          modelRef,
          model: model || null,
          effort: runEffort || null,
          runId,
          at: Date.now(),
        }, {
          workspace,
          previousRunId,
          consumeSeed: !plan && !slash && !out.deliveryFailure,
          ...(plan?.kind === 'summary'
            ? { summarySeed: (out.compact as { seed?: string })?.seed || '' } : {}),
        });
      }

      if (channel.detached()) {
        return channel.settled();
      }
      // model — что просили, actualModel — чем CLI отработал (алиас он резолвит сам),
      // effort — что реально ушло в запуск. По этой тройке в UI видно любой рассинхрон.

      if (rotationNote) {
        // У синхронного потребителя нет отдельной служебной плашки истории.
        out = { ...out, reply: `${rotationNote}\n\n${out.reply || ''}` };
      }

      return { ...out, model: model || null, effort: runEffort || null };
    } catch (errValue) {
      assistantOutputSealed = true;

      if (historyClosing) {
        outcome = 'skipped';

        return channel.settled();
      }
      if (errValue instanceof ChatFinalWriteError) {
        throw errValue;
      }

      const err = errValue as ChatFailure;
      const turnFailure = isRecord(err.turnFailure) ? err.turnFailure : null;

      outcome = storageStop.problem || err?.stopped ? 'stopped' : 'failed';
      failureKind = outcome === 'failed'
        ? classifyTurnFailure(err, executor.turnFailureRules).kind
        : undefined;
      failureCode = outcome === 'failed'
        ? safeTurnFailureCode(turnFailure?.code ?? err?.code)
        : 'unknown';
      failedStream = streamDiagnostics(err);

      if (scheduledOwner && !scheduleDispatchAttempted) {
        return channel.settled();
      }

      let seedReset = false;

      if (chatKey && !summaryWorkspace && !plan && !slash) {
        seedReset = await workdirTransitions.settleSeed(chatKey, false);
        err.sessionReset ||= seedReset;

        if (err.sessionReset && !seedReset) {
          await historyWriter.mutateChat(chatKey, () => ({ ...EMPTY_WORKDIR_MEMORY, executionRunId: runId }));
        }
      }
      // Остановка по кнопке — не ошибка: отдаём обычный ответ с уже показанной лентой,
      // чтобы в истории осталось, что агент успел сделать до стопа.
      // Сводка цепочки автопродолжения: её лента и известная стоимость обязаны доехать
      // до итога даже тогда, когда ход закончился остановкой или ошибкой.
      const summary = continuationState.summary;
      const summarySteps = summary ? summary.steps : null;
      const summaryCost = summary ? summary.cost : undefined;
      const summaryContinued = summary ? summary.continued : 0;

      // Сводка уже отдана ошибке самой петлёй: второй раз те же шаги не добавляются.
      if (summarySteps && !Array.isArray(err.steps)) {
        err.steps = [...summarySteps];
      }

      if (summaryCost !== undefined && err.cost === undefined) {
        err.cost = summaryCost;
      }

      if (storageStop.problem || err.stopped) {
        // Оборванную session СОХРАНЯЕМ: следующий ход сделает resume и агент продолжит
        // с полным контекстом — не теряется ни работа, ни память. Баг pinned 0.31.1
        // (после cancel CLI принимал prompt без нового llm.request) на 0.33.0 не
        // воспроизводится в tools/kimi-resume-smoke.mjs.
        // Страховка на регресс: если resume всё же проглотит prompt, empty-run ветка
        // выше инвалидирует binding, а повторное сообщение получит досье сделанного
        // (stopped-brief.js) уже в новую session. Binding не трогаем и с точки зрения
        // гонок: его единственный владелец — эта цепочка ходов чата (turnLocks).
        const contextCache = normalizeContextCache(err.contextCache) || runRec.contextCache;
        // Прерывание сливом остановки — не «стоп» человека: текст называет причину, а
        // пометка даёт окну предложить продолжение уже после перезапуска.
        const shutdownCut = runRec.interruptedBy === 'server_shutdown';

        await markTurnSettled();

        const stoppedOut = {
          reply: shutdownCut ? SHUTDOWN_CUT_REPLY
            : storageStop.problem?.message ?? '⏹ Ход остановлен.',
          steps: err.steps || [],
          sessionId: err.sessionId || runRec.sessionId || sessionId || null,
          ...(shutdownCut ? { interruptedBy: 'server_shutdown' } : {}),
          // Размер контекста берём тот, что исполнитель успел увидеть в потоке: раньше здесь
          // стоял жёсткий 0, клиент его игнорировал (нули не пишем), и после «стопа» кольцо
          // врало — у новой сессии оставалось пустым, хотя контекст в ней уже набрался.
          ...normalizeContextUsage(runRec),
          ...normalizeContextUsage(err),
          ...(contextCache ? { contextCache } : {}),
          // Известная стоимость цепочки, а не безусловный null: работа предыдущих
          // попыток уже оплачена, и человек вправе её увидеть.
          cost: summaryCost === undefined ? null : summaryCost,
          autoContinued: summaryContinued,
          model: model || null,
          effort: runEffort || null,
          stopped: true,
          runId,
          ...(seedReset ? EMPTY_WORKDIR_MEMORY : {}),
          sessionReset: seedReset,
        };

        // Следующему ходу из очереди нужен фактический id оборванного разговора:
        // именно с ним он сделает resume, а не заведёт пустую session.
        if (chatKey && stoppedOut.sessionId) lastSession.set(chatKey, stoppedOut.sessionId);

        if (chatKey && !summaryWorkspace) {
          await assistantPublisher.abandonOpen(runId);
          await channel.park({
            chatKey,
            role: 'assistant',
            ...stoppedOut,
            modelRef,
            at: Date.now(),
          }, seedReset ? undefined : { workspace, previousRunId });
        }

        if (channel.detached()) {
          return channel.settled();
        }

        return stoppedOut;
      }
      // Поздний отказ процесса после слива оставляет сохранённую причину прерывания.
      await markTurnSettled();

      if (abandonedRecorded) {
        return channel.settled();
      }
      // Ошибка сохраняет тот же последний замер, что и остановка: он нужен после F5.
      // Поля ошибки уточняют прогресс, отсутствие поля не стирает уже полученное.
      const errorCache = normalizeContextCache(err.contextCache) || runRec.contextCache;
      const errorContext = {
        ...normalizeContextUsage(runRec),
        ...normalizeContextUsage(err),
        ...(errorCache ? { contextCache: errorCache } : {}),
      };

      // Лента упавшего хода едет в ленту вместе с ошибкой: по ней видно, докуда агент
      // дошёл, а окно, не видевшее хода живьём (F5, второе устройство), иначе её не получит.
      if (chatKey && !summaryWorkspace) {
        await assistantPublisher.abandonOpen(runId);
        await channel.park({
          chatKey,
          role: 'error',
          ...errorContext,
          reply: chatTurnErrorMessage(err, err.message),
          steps: summarySteps ? [...summarySteps] : [...runRec.steps],
          modelRef,
          runId,
          at: Date.now(),
          sessionReset: !!err.sessionReset,
          sessionResetFailed: !!err.sessionResetFailed,
        });
      }

      if (channel.detached()) {
        return channel.settled();
      }

      return channel.refuse(500, {
        ...errorContext,
        runId,
        error: err.code || 'chat_failed',
        message: chatTurnErrorMessage(err, err.message),
        ...(err.sessionReset ? { sessionReset: true } : {}),
        ...(err.sessionResetFailed ? { sessionResetFailed: true } : {}),
      });
    } finally {
      const isFailure = outcome === 'failed' || outcome === 'delivery_failed';
      const logLevel = isFailure ? 40 : 30;

      // Причина сбоя — только при включённой диагностике и ровно один раз на ход, даже
      // если внутри были попытки автопродолжения. При выключенной остаётся chat.turn.end.
      if (isFailure && opts.diagnosticLogging?.enabled()) {
        logTurnFailure({
          provider: executor.id,
          model,
          code: failureCode,
          startedAt: runRec.startedAt,
          stream: failedStream,
        });
      }

      writeOperationalEvent('chat.turn.end', logLevel, {
        provider: executor.id,
        outcome,
        startedAt: runRec.startedAt,
        durationMs: Math.max(0, Date.now() - runRec.startedAt),
        ...(outcome === 'failed' ? { phase } : {}),
        ...(failureKind ? { failureKind } : {}),
        ...(runRec.stopRequestedBy ? { stopRequestedBy: runRec.stopRequestedBy } : {}),
      });
      // Исполнитель отпустил запуск: недописанная реплика уже не продолжится. Закрываем её
      // для всех исполнителей сразу, иначе окно держало бы «Пишет…» до перезагрузки.
      // До finish(): слив остановки сразу после него сверяет activeRuns, лишнее ожидание
      // между ними выдало бы законченный ход за зависший.
      await assistantPublisher.settleRun(runId).catch(() => {});
      await historySteps?.flush();
      await artifactRun?.finish().catch(() => {
        fastify.log.warn('чат: срок хранения артефактов запуска не начался после ошибки записи');
      });
      artifactRun = null;
      runUsageAccounted.delete(runId);
      runRec.finish();

      if (chatKey) {
        await inTurnMessages.closeRun(runId, 'Ход завершён.').catch(() => {});

        const current = activeRuns.get(chatKey)?.runId === runId;

        opts.dbChatAccess?.endTurn(chatKey, runId);

        if (current) {
          activeRuns.delete(chatKey);
          // Снимаем спросы только этого исполнения: поздний finally не закрывает новый ход.
          if (!backgroundRuns.runningIdentity(chatKey)) {
            dropPending(chatKey, 'Ход завершён — ответ уже не нужен');
          }

          channel.done({
            chatKey,
            runId,
            ...(channel.turnId ? { turnId: channel.turnId } : {}),
            queued: turnLedger.queued(chatKey).length,
          });

          if (!draining) {
            backgroundRuns.reveal(chatKey);
          }
        }
      }
    }
    } finally {
      await artifactRun?.finish().catch(() => {
        fastify.log.warn('чат: срок хранения артефактов запуска не начался после ошибки записи');
      });
      await accessReservation.release();
    }
  }

  // Корень старых вложений и новых помесячных папок.
  const attachDir = path.join(config.chatsDir, 'attachments');

  function safeName(name: unknown) {
    return String(name || 'file').replace(/[^\w.\-а-яё]+/gi, '_');
  }

  /**
   * Принятые картинки уточнения → пути для транспорта. Проверка повторяется перед
   * передачей: файл мог исчезнуть после приёма, и агент не должен получить пустую ссылку.
   */
  async function inTurnImagePaths(attachments: readonly { file: string }[] = []) {
    const images: Array<{ path: string }> = [];

    for (const attachment of attachments) {
      const resolved = await resolveChatAttachment(attachDir, attachment.file, { imageOnly: true });

      if (!resolved) {
        return null;
      }

      images.push({ path: resolved.path });
    }

    return images;
  }

  /**
   * Имя файла вложения (от клиента) → абсолютный путь строго внутри attachDir.
   * Защита от подстановки произвольного пути в --add-dir/сообщение.
   */
  async function attachFile(file: unknown) {
    const resolved = await resolveChatAttachment(attachDir, file, { imageOnly: false });
    return resolved?.path || null;
  }

  // Загрузка возвращает идентификатор для сообщения и путь для чтения агентом.
  fastify.post<ChatRoute>('/api/chat/upload', async (request, reply) => {
    const data = await request.file();

    if (!data) {
      return reply.code(400).send({ error: 'no_file' });
    }

    const stored = await storeChatAttachment(attachDir, safeName(data.filename), data.file);

    if (!stored) {
      return reply.code(413).send({ error: 'file_too_large' });
    }

    return {
      ...stored,
      ...describeChatAttachment(stored.file, data.filename),
      mime: data.mimetype || '',
    };
  });

  // Отдача вложения (превью в истории чата).
  fastify.get<ChatRoute>('/api/chat/attachment/:file', async (request, reply) => {
    const p = await attachFile(request.params.file);
    if (!p) return reply.code(400).send({ error: 'bad_file' });

    const opened = await openChatAttachment(p).catch(() => null);

    if (!opened) {
      return reply.code(404).send({ error: 'not_found' });
    }

    return reply.type(describeChatAttachment(path.basename(p), null).mime)
      .header('Content-Length', opened.size)
      .send(opened.stream);
  });

  /**
   * Плеер и импорт в библиотеку используют одну проверку записи и рабочего места.
   * За пределами чата доступен только проверенный аудиопоток, без корней и истории.
   */
  async function chatMedia(id: string, file: unknown, audioOnly: boolean) {
    const record = await history.readMetadata(id);

    return record ? openChatMedia({
      chatId: id,
      runs: artifactRuns,
      config,
      workspace: () => workspaceOf(record),
    }, file, audioOnly) : null;
  }

  opts.connectAudio?.((id, file) => chatMedia(id, file, true));

  // В Qt 0.3.14 был только маршрут звука. Для него сохраняем прежние
  // ограничения и не выдаём видеоролик даже при двойном назначении WebM.
  for (const endpoint of ['/api/chat/:id/media', '/api/chat/:id/audio']) {
    const audioOnly = endpoint.endsWith('/audio');

    fastify.post<{ Params: { id: string }; Body: { path?: unknown } }>(endpoint, {
      bodyLimit: 32 * 1024,
      onRequest: async (_request, reply) => {
        reply.header('Cache-Control', 'private, no-store');
        reply.header('X-Content-Type-Options', 'nosniff');
        reply.header('Cross-Origin-Resource-Policy', 'same-origin');
      },
    }, async (request, reply) => {
      const media = await chatMedia(request.params.id, request.body?.path, audioOnly);

      if (!media) {
        return reply.code(404).send({ error: audioOnly ? 'audio_unavailable' : 'media_unavailable' });
      }

      return reply.type(media.type)
        .header('Content-Length', media.size)
        .header('Content-Disposition', 'attachment')
        .send(media.stream);
    });
  }

  // Подготовленные результаты: метаданные для карточек и поток файла.
  // Доступ даёт только реестр запусков этого чата; путь из ссылки не печатается
  // в query и не открывает рабочие копии или общие каталоги.
  fastify.post<{ Params: { id: string }; Body: { paths?: unknown } }>('/api/chat/:id/results/meta', {
    bodyLimit: 64 * 1024,
    onRequest: async (_request, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    },
  }, async (request, reply) => {
    const id = request.params.id;
    const record = await history.readMetadata(id);

    if (!record || !artifactRuns) {
      return reply.code(404).send({ error: 'result_unavailable' });
    }

    const paths = request.body?.paths;

    if (!Array.isArray(paths) || paths.length > RESULT_PAGE_LIMIT) {
      return reply.code(400).send({ error: 'invalid_result_request' });
    }

    return { files: await inspectResults(artifactRuns, id, paths) };
  });

  fastify.post<{ Params: { id: string }; Body: { path?: unknown } }>('/api/chat/:id/results/file', {
    bodyLimit: 32 * 1024,
    onRequest: async (_request, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    },
  }, async (request, reply) => {
    const id = request.params.id;
    const record = await history.readMetadata(id);
    const opened = record && artifactRuns
      ? await openResultFile(artifactRuns, id, request.body?.path) : null;

    if (!opened || 'error' in opened) {
      const tooLarge = !!opened && 'error' in opened && opened.error === 'too_large';
      const payload = { error: tooLarge ? 'result_too_large' : 'result_unavailable' };

      return reply.code(tooLarge ? 413 : 404).send(payload);
    }

    return reply.type(opened.info.mime)
      .header('Content-Length', opened.info.size)
      .header('Content-Disposition', 'attachment')
      .send(opened.stream);
  });

  // Макет передаём только как данные. HTML не исполняется с правами панели,
  // а абсолютный путь из сообщения не попадает в URL и журнал запросов.
  fastify.post<{ Params: { id: string }; Body: { path?: unknown } }>('/api/chat/:id/visualization', {
    bodyLimit: 32 * 1024,
    onRequest: async (_request, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      reply.header('X-Content-Type-Options', 'nosniff');
    },
  }, async (request, reply) => {
    const id = request.params.id;
    const content = artifactRuns && await history.readMetadata(id)
      ? await readVisualization(artifactRuns, id, request.body?.path) : null;

    if (!content) {
      return reply.code(404).send({ error: 'visualization_unavailable' });
    }

    return { content };
  });

  // Рабочая область берётся из durable чата, а query задаёт только запрошенный файл.
  // Общие вложения доступны миниатюрам так же, как агенту, без открытия всей папки чатов.
  // Каталог картинок, сохранённых самим исполнителем, объявляет его адаптер.
  // no-store ставится до schema validation, чтобы отказ тоже не оставался в кэше.
  fastify.get<ChatRoute>('/api/chat/:id/image', {
    schema: {
      querystring: {
        type: 'object',
        required: ['path'],
        properties: {
          path: { type: 'string' },
        },
      },
    },
    onRequest: async (_request, reply) => {
      reply.header('Cache-Control', 'private, no-store');
    },
  }, async (request, reply) => {
    const record = await history.readMetadata(String(request.params.id));

    if (!record) {
      return reply.code(404).send({ error: 'no_chat' });
    }

    const requested = request.query.path;
    const managedRoot = requested && path.isAbsolute(requested) && artifactRuns
      ? (await artifactRuns.roots(String(request.params.id))).find((root) =>
        isWithinChatImageRoot(requested, root.path))
      : null;
    let result;

    if (managedRoot) {
      result = await readChatImage({
        cwd: null,
        fixedImageRoots: [managedRoot.path],
        requested,
      });
    } else {
      let workspace: ResolvedWorkdir;

      try {
        workspace = await workspaceOf(record);
      } catch {
        return reply.code(404).send({ error: 'no_workdir' });
      }

      const ref = normalizeModelRef(record.modelRef);
      const executor = ref ? await executorResolver(ref.provider) : null;

      result = await readChatImage({
        cwd: workspace.cwd,
        extraDirs: workspace.extraDirs,
        imageRoots: [attachDir, ...artifactsDirs, ...(executor?.imageRoots?.(config) || [])],
        requested,
      });
    }

    if ('status' in result) {
      return reply.code(result.status).send({ error: result.error });
    }

    return reply.type(result.type)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cross-Origin-Resource-Policy', 'same-origin')
      .send(result.bytes);
  });

  /**
   * Ссылка на документ из ответа агента открывается в папках именно этого разговора:
   * рабочей, дополнительных и общей папке артефактов. Чужие чаты и остальной диск в область
   * не попадают.
   */
  opts.documentReader?.addScopeProvider('chat', async (chatId) => {
    const record = await history.readMetadata(chatId);

    if (!record) {
      return [];
    }

    const managed = await artifactRuns?.roots(chatId) ?? [];
    const workspace = await workspaceOf(record).catch(() => null);
    const dirs = workspace ? [workspace.cwd, ...workspace.extraDirs, ...artifactsDirs] : [];

    return [
      ...dirs.map((dir) => ({ label: path.basename(dir) || dir, path: dir })),
      ...managed,
    ];
  });

  // Диктовка с микрофона передаёт готовую запись выбранному движку на сервере.
  // Синхронно: записи короткие, ответ нужен сразу в поле ввода.
  fastify.post<ChatRoute>('/api/chat/transcribe/warmup', async (request, reply) => {
    if (!speechRuntime?.warmup) {
      return reply.code(503).send({
        error: 'speech_unavailable',
        message: 'Прогрев локального распознавания недоступен.',
      });
    }
    try {
      const settings = prefs.read().speech;
      const storedRevision = prefs.readStored?.().speech?._revision || null;
      const result = await speechRuntime.warmup({
        settings,
        optionsRevision: speechSettingsRevision(settings, storedRevision),
      });
      return reply.code(202).send(result);
    } catch (errValue) {
      const err = errValue as ChatFailure;
      const status = err.code === 'speech_warmup_busy' ? 429
        : err.code === 'speech_model_missing' ? 409
          : err.code === 'speech_unavailable' ? 503
          : 500;
      return reply.code(status).send({
        error: err.code || 'speech_warmup_failed',
        message: err.message,
      });
    }
  });

  fastify.delete<ChatRoute>('/api/chat/transcribe/warmup/:warmupId', async (request, reply) => {
    if (!speechRuntime?.cancelWarmup) {
      return reply.code(503).send({
        error: 'speech_unavailable',
        message: 'Прогрев локального распознавания недоступен.',
      });
    }
    try {
      const cancelled = await speechRuntime.cancelWarmup(request.params.warmupId!);
      return { warmupId: request.params.warmupId, cancelled };
    } catch (errValue) {
      const err = errValue as ChatFailure;
      return reply.code(500).send({
        error: err.code || 'speech_warmup_cancel_failed',
        message: err.message,
      });
    }
  });

  // Live Whisper: PCM16 идёт по авторизованному same-origin WebSocket, а модель и
  // все исполняемые options берутся только из server-owned snapshot по opaque revision.
  fastify.get('/api/chat/transcribe/stream', {
    websocket: true,
    async preValidation(request, reply) {
      if (speechStreamOriginMatches(request)) return;
      return reply.code(403).send({
        error: 'speech_stream_origin_forbidden',
        message: 'Origin live-распознавания не совпадает с GrigDesk.',
      });
    },
  }, (socket, request) => {
    let state = 'awaiting-start';
    let clientSessionId = '';
    let acceptedRevision = '';
    let stream: Awaited<ReturnType<SpeechRuntime['startStream']>> | null = null;
    let pendingReady: Record<string, unknown> | null = null;
    let terminalEventSent = false;
    let socketClosed = false;
    const startAbort = new AbortController();
    let startTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      startTimer = null;
      if (state === 'awaiting-start') publicError('speech_stream_timeout', 1008);
    }, speechStreamStartTimeoutMs);
    startTimer?.unref?.();

    const clearStartTimer = () => {
      if (startTimer) clearTimeout(startTimer);
      startTimer = null;
    };

    const sendJson = (payload: unknown) => {
      if (socketClosed || socket.readyState !== 1) return false;
      try {
        socket.send(JSON.stringify(payload));
        return true;
      } catch {
        return false;
      }
    };
    const closeSocket = (code: number, reason: string) => {
      if (socketClosed) return;
      try { socket.close(code, reason); } catch { /* сокет уже закрыт */ }
    };
    const cancelRuntime = () => {
      startAbort.abort();
      try { Promise.resolve(stream?.cancel?.()).catch(() => {}); }
      catch { /* runtime уже завершил cleanup */ }
    };
    const publicError = (rawCode: unknown, closeCode = 1011) => {
      if (terminalEventSent || state === 'cancelled' || state === 'done') return;
      clearStartTimer();
      const code = Object.hasOwn(SPEECH_STREAM_PUBLIC_ERRORS, rawCode as PropertyKey)
        ? rawCode as string : 'speech_unavailable';
      terminalEventSent = true;
      state = 'failed';
      sendJson({
        type: 'error',
        sessionId: clientSessionId || undefined,
        optionsRevision: acceptedRevision || undefined,
        code,
        message: SPEECH_STREAM_PUBLIC_ERRORS[code],
      });
      cancelRuntime();
      closeSocket(closeCode, code);
    };
    const protocolFailure = () => publicError('speech_stream_protocol', 1008);

    // Поля публичного события перечислены явно: traceback, argv и локальные пути
    // не могут случайно попасть в браузер даже при ошибке нижнего слоя.
    const forwardRuntimeEvent = (event: unknown) => {
      if (!isRecord(event) || typeof event.type !== 'string') {
        protocolFailure();
        return;
      }
      if (event.type === 'ready') {
        if (state !== 'starting') { protocolFailure(); return; }
        if (!stream) {
          pendingReady = event;
          return;
        }
        sendJson({
          type: 'ready',
          sessionId: clientSessionId,
          optionsRevision: acceptedRevision,
          protocolVersion: SPEECH_STREAM_PROTOCOL_VERSION,
          audio: SPEECH_STREAM_AUDIO,
        });
        return;
      }
      if (event.type === 'error') {
        publicError(event.code);
        return;
      }
      if (event.type === 'ack') {
        sendJson({
          type: 'ack', sessionId: clientSessionId, optionsRevision: acceptedRevision,
          seq: event.seq, ackSeq: event.ackSeq, receivedUntilMs: event.receivedUntilMs,
        });
        return;
      }
      if (event.type === 'partial' || event.type === 'final' || event.type === 'done') {
        const payload = {
          type: event.type,
          sessionId: clientSessionId,
          optionsRevision: acceptedRevision,
          text: typeof event.text === 'string' ? event.text : '',
          committed: typeof event.committed === 'string' ? event.committed : '',
          partial: typeof event.partial === 'string' ? event.partial : '',
          ackSeq: event.ackSeq,
          processedUntilMs: event.processedUntilMs,
          receivedUntilMs: event.receivedUntilMs,
          lagMs: event.lagMs,
        };
        sendJson(payload);
        if (event.type === 'done') {
          terminalEventSent = true;
          state = 'done';
          closeSocket(1000, 'done');
        }
        return;
      }
      protocolFailure();
    };

    const beginStream = async (message: SpeechStreamStart) => {
      clearStartTimer();
      clientSessionId = message.sessionId;
      let settings;
      let storedRevision = null;
      try {
        if (typeof prefs.readStored === 'function') {
          // Один синхронный снимок: settings A нельзя склеить с revision B даже
          // при внешней атомарной замене prefs.json между двумя чтениями.
          const stored = prefs.readStored();
          settings = normalizeSpeechSettings(stored?.speech);
          storedRevision = stored?.speech?._revision || null;
        } else {
          settings = normalizeSpeechSettings(prefs.read().speech);
        }
      }
      catch { publicError('speech_unavailable'); return; }
      acceptedRevision = speechSettingsRevision(settings, storedRevision);
      if (message.revision !== acceptedRevision) {
        publicError('stale_speech_settings', 1008);
        return;
      }
      if (settings.engine === 'browser'
        || !speechRegistry.selected(settings, 'dictation').description.streaming
        || typeof speechRuntime?.startStream !== 'function') {
        publicError('speech_unavailable');
        return;
      }
      state = 'starting';
      try {
        const started = await speechRuntime.startStream({
          settings,
          optionsRevision: acceptedRevision,
          clientSessionId,
          signal: startAbort.signal,
          onEvent: forwardRuntimeEvent,
        });
        if (socketClosed || state === 'cancelled' || startAbort.signal.aborted) {
          try { await started.cancel?.(); } catch { /* cleanup best-effort */ }
          return;
        }
        stream = started;
        state = 'recording';
        if (pendingReady) {
          const ready = pendingReady;
          pendingReady = null;
          // ready должен уйти только после публикации stream: клиент сразу следом
          // сбрасывает накопленные за cold start PCM frames.
          state = 'starting';
          forwardRuntimeEvent(ready);
          if (state === 'starting') state = 'recording';
        }
      } catch (errorValue) {
      const error = errorValue as ChatFailure;
        if (socketClosed || state === 'cancelled' || startAbort.signal.aborted) return;
        request.log.warn({ err: error }, 'speech stream: session start failed');
        // Session сама присылает санитизированный error. Если сбой случился раньше
        // её создания (busy/readiness), здесь формируем единственное публичное событие.
        if (!terminalEventSent) {
          publicError(error?.code, error?.code === 'speech_stream_busy' ? 1013 : 1011);
        }
      }
    };

    const handleBinary = (raw: RawData) => {
      if (state !== 'recording' || !stream) { protocolFailure(); return; }
      const packet = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
      if (packet.length < 6 || packet.length > 4 + 64 * 1024 || (packet.length - 4) % 2 !== 0) {
        protocolFailure();
        return;
      }
      const seq = packet.readUInt32LE(0);
      try {
        stream.pushFrame(seq, packet.subarray(4));
      } catch (errorValue) {
      const error = errorValue as ChatFailure;
        state = 'failed';
        request.log.warn({ err: error }, 'speech stream: rejected PCM frame');
        // pushFrame запускает собственный fail/cleanup и пришлёт ровно один
        // санитизированный event; подробности исключения остаются только в логе.
      }
    };

    const handleText = (raw: Buffer) => {
      if (state === 'awaiting-start') {
        const message = parseSpeechStreamStart(raw);
        if (!message) { protocolFailure(); return; }
        void beginStream(message);
        return;
      }
      const message = parseSpeechStreamControl(raw);
      if (!message) { protocolFailure(); return; }
      if (message.type === 'cancel') {
        clearStartTimer();
        state = 'cancelled';
        cancelRuntime();
        closeSocket(1000, 'cancelled');
        return;
      }
      if (state !== 'recording' || !stream || message.seq !== stream.snapshot().lastSeq) {
        protocolFailure();
        return;
      }
      state = 'stopping';
      Promise.resolve(stream.stop()).catch((error) => {
        if (state === 'cancelled' || state === 'done' || terminalEventSent) return;
        request.log.warn({ err: error }, 'speech stream: final drain failed');
        publicError(error?.code);
      });
    };

    socket.on('message', (raw, isBinary) => {
      if (socketClosed || state === 'done' || state === 'failed' || state === 'cancelled') return;
      if (isBinary) handleBinary(raw);
      else handleText(Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer));
    });
    socket.on('close', () => {
      clearStartTimer();
      socketClosed = true;
      if (state !== 'done') {
        state = 'cancelled';
        cancelRuntime();
      }
    });
    socket.on('error', () => {
      clearStartTimer();
      if (state === 'done' || state === 'cancelled') return;
      state = 'cancelled';
      cancelRuntime();
    });
  });

  fastify.post<ChatRoute>('/api/chat/transcribe', async (request, reply) => {
    if (!speechRuntime?.transcribe) {
      return reply.code(503).send({
        error: 'speech_unavailable',
        message: 'Локальное распознавание речи недоступно.',
      });
    }
    const data = await request.file();
    if (!data) return reply.code(400).send({ error: 'no_file' });
    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-dictate-'));
    const audioPath = path.join(workDir, safeName(data.filename || 'dictation.webm'));
    const abort = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, 120_000);
    const abortRequest = () => abort.abort();
    const abortResponse = () => {
      // После полного multipart request уже complete и событие `aborted` не приходит.
      // Закрытая клиентом response-сторона — единственный сигнал Esc/unmount в этот момент.
      if (!reply.raw.writableEnded) abort.abort();
    };
    request.raw.once('aborted', abortRequest);
    reply.raw.once('close', abortResponse);
    try {
      await pipeline(data.file, createWriteStream(audioPath));
      const streamSessionId = multipartValue(data.fields?.streamSessionId) || null;
      if (streamSessionId != null
        && (typeof streamSessionId !== 'string' || !SPEECH_STREAM_SESSION_RE.test(streamSessionId))) {
        return reply.code(400).send({
          error: 'bad_stream_session',
          message: 'Некорректный идентификатор live-сессии речи.',
        });
      }

      // Та же нормализация, что и в WS-потоке: резервный engine ответа не должен
      // зависеть от того, успели ли настройки пройти запись через новый каталог.
      const settings = normalizeSpeechSettings(prefs.read().speech);
      const result = await speechRuntime.transcribe({
        filePath: audioPath,
        workDir,
        settings,
        warmupId: multipartValue(data.fields?.warmupId) as string | null || null,
        streamSessionId,
        signal: abort.signal,
      });
      const transcript = result.transcript as {
        segments?: Array<{ text?: string }>;
        duration?: unknown;
        hotwordsTokens?: unknown;
        hotwordsTruncated?: unknown;
      };
      const text = (transcript.segments || []).map((s) => s.text).join(' ').trim();
      return {
        text,
        duration: transcript.duration ?? result.duration ?? null,
        diagnostics: result.diagnostics || {
          hotwordsTokens: transcript.hotwordsTokens ?? null,
          hotwordsTruncated: transcript.hotwordsTruncated ?? false,
        },
        execution: result.execution || {
          engine: selectedDriver(settings, 'dictation'),
          mode: 'one-shot',
        },
      };
    } catch (errValue) {
      const err = errValue as ChatFailure;
      const code = timedOut ? 'speech_timeout' : err.code;
      const status = code === 'speech_model_missing' ? 409
        : code === 'speech_unavailable' || code === 'speech_stream_busy' ? 503
          : code === 'speech_timeout' ? 504
            : 500;
      return reply.code(status).send({
        error: code || 'transcribe_failed',
        message: timedOut ? 'Распознавание речи превысило лимит времени.' : err.message,
      });
    } finally {
      clearTimeout(timeout);
      request.raw.off('aborted', abortRequest);
      reply.raw.off('close', abortResponse);
      try { rmSync(workDir, { recursive: true, force: true }); } catch { /* мусор в tmp не критичен */ }
    }
  });

  /**
   * Общий вход обоих маршрутов хода. Пустое сообщение без вложений — отказ; остальное
   * уходит в runChat ровно теми полями, которые знает контракт хода, — лишние поля тела
   * дальше не едут. id — задача чата (worktree) или null для свободного чата.
   */
  function startTurnRoute(reply: FastifyReply, request: ChatRequest, id: string | null) {
    const body = request.body || {};

    if (!(body.message || '').trim() && !body.attachments?.length) {
      return reply.code(400).send({ error: 'empty_message' });
    }

    // Директива остаётся обычным запросом с вложениями и контекстом.
    // Имя лишь запрещает тихий переход к тексту при потере поддержки.
    const command = body.userCommand;

    if (command != null && (body.slashCommand != null || typeof command !== 'string'
      || !/^\/\S{1,128}$/u.test(command) || body.message?.trim().split(/\s/u, 1)[0] !== command)) {
      return reply.code(400).send({ error: 'invalid_user_command' });
    }

    return runChat(reply, request, {
      id,
      message: body.message,
      model: body.model,
      modelRef: body.modelRef,
      effort: body.effort,
      mode: body.mode,
      modeSelection: body.modeSelection,
      sessionId: body.sessionId,
      context: body.context,
      attachments: body.attachments,
      chatKey: body.chatKey,
      requestTitle: body.requestTitle,
      provisionalTitle: typeof body.provisionalTitle === 'string'
        ? body.provisionalTitle.slice(0, 200) : undefined,
      sentAt: body.sentAt,
      slashCommand: body.slashCommand,
      userCommand: command,
      turnId: body.turnId,
      workdir: body.workdir,
      workspaceKey: body.workspaceKey,
    });
  }

  // Чат по задаче (worktree задачи).
  fastify.post<ChatRoute>('/api/tasks/:id/chat', async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');

    if (!id) {
      return reply.code(400).send({ error: 'bad_task_id' });
    }

    return startTurnRoute(reply, request, id);
  });

  // Свободный чат без задачи (корень фабрики).
  fastify.post<ChatRoute>('/api/chat', async (request, reply) => startTurnRoute(reply, request, null));

  /**
   * Состояние принятых ходов по их id: окно после F5 или долгого обрыва отличает
   * «сервер не получил» (null — можно отправить тем же id ещё раз) от «принят и идёт»
   * и «уже закончен» (итог записан в ленту).
   */
  fastify.get<ChatRoute>('/api/chat/turns', async (request, reply) => {
    const ids = String(request.query?.ids || '').split(',').map((id) => id.trim()).filter(Boolean);

    if (ids.length > 50 || ids.some((id) => !TURN_ID_RE.test(id))) {
      return reply.code(400).send({ error: 'bad_turn_ids', message: 'Нужно до 50 корректных id ходов.' });
    }

    await turnLedger.load();

    const turns: Record<string, unknown> = Object.create(null);

    for (const id of ids) {
      const visible = turnLedger.get(id);
      const entry = visible || (!acceptingTurns.has(id) && await turnLedger.lookup(id));

      if (entry && !entry.reservation) {
        turns[id] = {
          turnId: entry.turnId,
          chatKey: entry.chatKey,
          state: entry.state,
          acceptedAt: entry.acceptedAt,
          ...(entry.startedAt ? { startedAt: entry.startedAt } : {}),
          ...(entry.finishedAt ? { finishedAt: entry.finishedAt } : {}),
          ...(entry.outcome ? { outcome: entry.outcome } : {}),
        };
      } else {
        turns[id] = entry || acceptingTurns.has(id) ? { turnId: id, state: 'accepting' } : null;
      }
    }

    return { turns };
  });

  // ── Сжатие контекста чата (кнопка на кольце) ────────────────────────────────────
  // Идёт ТОЙ ЖЕ очередью, что обычные сообщения: два CLI на одну сессию не живут, а
  // сжатие — полноценный ход агента. Без sessionId сжимать нечего: разговора ещё нет.
  function compactBody(request: ChatRequest) {
    const { model, modelRef, effort, mode, sessionId, chatKey, workdir, workspaceKey } = request.body || {};

    return {
      model,
      modelRef,
      effort,
      mode,
      sessionId,
      chatKey,
      workdir,
      workspaceKey,
      compact: true
    };
  }

  fastify.post<ChatRoute>('/api/chat/compact', async (request, reply) => {
    const body = compactBody(request);
    if (!body.sessionId) return reply.code(400).send({ error: 'no_session' });
    return runChat(reply, request, { id: null, ...body });
  });

  fastify.post<ChatRoute>('/api/tasks/:id/compact', async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');
    if (!id) return reply.code(400).send({ error: 'bad_task_id' });
    const body = compactBody(request);
    if (!body.sessionId) return reply.code(400).send({ error: 'no_session' });
    return runChat(reply, request, { id, ...body });
  });

  // Вместе с историей отдаём порог сжатия из настроек: по нему кольцо контекста решает,
  // где желтеть и краснеть. Своего эндпоинта порогу не завели — клиент чата этот и так
  // тянет при загрузке, а меняется порог только в «Настройках» (оттуда же обновляется стор).
  /**
   * Настройки и возможности одинаковы для прежней выдачи и лёгкого каталога.
   * История подставляется вызывающим маршрутом без изменения прежних полей.
   */
  async function storeOptions() {
    const settings = prefs.read().speech;
    const storedRevision = prefs.readStored?.().speech?._revision || null;
    // История чата не должна ждать Python/CUDA diagnostics на cold start. Sync
    // snapshot содержит последний известный readiness; async оставлен только для
    // совместимых runtime, у которых нового шва ещё нет.
    const publicSpeech = speechRuntime?.publicSnapshot
      ? speechRuntime.publicSnapshot(settings)
      : await speechRuntime?.publicSnapshotAsync?.(settings);

    return {
      // Сервер принимает ходы по turnId: окно шлёт короткий приём с повтором вместо
      // POST, висящего весь ход. Старый сервер поля не знает, и окно остаётся на
      // синхронном запуске — повтор без идемпотентности там означал бы второй запуск.
      turnProtocol: 1,
      serverHistoryProtocol: 1,
      chatOptionsProtocol: fastify.supportsChatOptions ? 1 : undefined,
      // Канал уточнений внутри хода: старый сервер поля не знает, и окно остаётся
      // на прежней отправке следом — молчаливой поломки не будет.
      inTurnProtocol: IN_TURN_PROTOCOL,
      workdirProtocol: 1,
      compactWindow: Math.max(0, Number(prefs?.read()?.chatAutoCompactWindow) || 0),
      speech: {
        ...publicSpeech,
        revision: speechSettingsRevision(settings, storedRevision),
      },
    };
  }

  /**
   * Каталог и дельта имеют одну оболочку и возвращают только короткие проекции.
   * Отсутствующие known id передаются явно, без привязки к времени или процессу.
   */
  // «Работают» — живые ходы и фоновые запуски: каталог не читает ленты ради признака.
  const catalogPaging = new ChatCatalogPaging(history, () => new Set(
    [...pendingPerms.values()].map((entry) => String(entry.chatKey || '')).filter(Boolean),
  ), () => new Set([
    ...[...activeRuns.keys()].map((key) => String(key || '')),
    ...backgroundRuns.list().map((run) => String(run.chatKey || '')),
  ].filter(Boolean)));

  /**
   * Общая дельта оставляет прежний формат метаданных и версий голов.
   * onlyKnown ограничивает payload уже просмотренными id без полной выдачи каталога.
   */
  async function listStore(
    known?: Record<string, unknown>,
    onlyKnown = false,
    top?: Record<string, string | undefined>,
  ) {
    const { selected, summary, gone, topHeads } = await catalogPaging.changes(known || {}, onlyKnown, top);
    const meta = await history.readMetaRaw();

    return {
      ...meta,
      activeId: meta.activeId ?? null,
      ...(await storeOptions()),
      listProtocol: 1,
      filtersProtocol: 1,
      projectFiltersProtocol: 1,
      historyWindowProtocol: 1,
      summary,
      ...(topHeads ? { topHeads } : {}),
      sessions: selected.filter((head) => !head.archived),
      archived: selected.filter((head) => head.archived),
      ...(known ? { gone } : {}),
    };
  }

  fastify.get<ChatRoute>('/api/chat/store/list', async (request, reply) => {
    if (!request.query.page) {
      return listStore();
    }

    try {
      if (request.query.page !== '1') {
        return reply.code(400).send({ error: 'bad_chat_page' });
      }

      return {
        ...await history.readMetaRaw(),
        ...await storeOptions(),
        historyWindowProtocol: 1,
        ...await catalogPaging.page(request.query),
      };
    } catch (error) {
      return workdirFailure(reply, error);
    }
  });
  fastify.post<ChatRoute>('/api/chat/store/changes', async (request, reply) => {
    const known = request.body?.known;

    if (!known || typeof known !== 'object' || Array.isArray(known)
      || Object.values(known).some((version) => typeof version !== 'string')) {
      return reply.code(400).send({ error: 'bad_known' });
    }

    if ((request.body.onlyKnown !== undefined && typeof request.body.onlyKnown !== 'boolean')
      || (request.body.onlyKnown && Object.keys(known).length > 100)) {
      return reply.code(400).send({ error: 'bad_known' });
    }

    const top = request.body.top;

    if (top !== undefined && (!top || typeof top !== 'object' || Array.isArray(top)
      || Object.keys(top).some((key) => !['q', 'archived', 'unread', 'waiting', 'working',
        'task', 'provider', 'fresh', 'project'].includes(key))
      || (top.q !== undefined && (typeof top.q !== 'string' || top.q.length > 256))
      || (top.archived !== undefined && typeof top.archived !== 'boolean')
      || chatFilterQueryError(top))) {
      return reply.code(400).send({ error: 'bad_chat_page' });
    }

    try {
      return await listStore(known, request.body.onlyKnown === true, top ? {
        archived: top.archived ? '1' : '0',
        q: top.q || '',
        unread: typeof top.unread === 'string' ? top.unread : undefined,
        waiting: typeof top.waiting === 'string' ? top.waiting : undefined,
        working: typeof top.working === 'string' ? top.working : undefined,
        task: typeof top.task === 'string' ? top.task : undefined,
        provider: typeof top.provider === 'string' ? top.provider : undefined,
        fresh: typeof top.fresh === 'string' ? top.fresh : undefined,
        project: typeof top.project === 'string' ? top.project : undefined,
      } : undefined);
    } catch (error) {
      return workdirFailure(reply, error);
    }
  });
  fastify.get<ChatRoute>('/api/chat/store/head/:id', async (request, reply) => {
    const id = String(request.params.id);

    if (!catalogWorkdirsRecovered) {
      const entry = await readWebChat(id);

      return entry
        ? { head: await history.catalogHead(entry.head) }
        : reply.code(404).send({ error: 'no_chat' });
    }

    const head = await history.webHead(id);

    return head ? { head } : reply.code(404).send({ error: 'no_chat' });
  });
  fastify.get<ChatRoute>('/api/chat/store/search', async (request) => ({
    matches: await history.searchWeb(String(request.query?.q || ''), request.query?.archived === '1'),
  }));

  /**
   * View-состояние чата (контракт §7): черновик, прочтение, выбор модели. Единственная
   * запись клиента на сервер помимо своего сообщения. Per-field last-write-wins: общего
   * CAS ленты нет — сообщения отсюда не проходят никогда.
   */
  fastify.patch<ChatRoute>('/api/chat/store/chat/:id', async (request, reply) => {
    const id = String(request.params.id);
    const patch = request.body?.patch;
    const isString = (value: unknown) => typeof value === 'string';

    if (!isChatId(id)) {
      return reply.code(400).send({ error: 'bad_chat_id' });
    }

    const checks: Record<string, (value: unknown) => boolean> = {
      title: (value) => isString(value) && value.length <= 200,
      pinned: (value) => typeof value === 'boolean',
      unread: (value) => typeof value === 'boolean',
      archived: (value) => typeof value === 'boolean',
      closedAt: (value) => value === null
        || (typeof value === 'number' && Number.isFinite(value)),
      draft: (value) => value === null || (isString(value) && value.length <= 200_000),
      draftAttachments: (value) => value === null || (Array.isArray(value) && value.length <= 32),
      model: (value) => isString(value) && value.length <= 120,
      workdir: (value) => value === null || normalizeChatWorkdir(value) !== null,
      taskId: (value) => value === null || typeof value === 'string',
      boardTask: isBoardTask,
      effort: (value) => isString(value) && value.length <= 60,
      mode: (value) => isString(value) && value.length <= 60,
      speed: (value) => value === null || isChatSpeed(value),
      modelRefState: (value) => value === null
        || (isRecord(value) && typeof value.state === 'string' && value.state.length <= 40),
      modeSelection: (value) => value === null || isChatModeSelection(value),
    };

    if (!patch || typeof patch !== 'object' || Array.isArray(patch)
      || Object.keys(patch).some((key) => !(key in checks) && key !== 'modelRef')
      || Object.entries(patch).some(([key, value]) => key !== 'modelRef' && !checks[key]?.(value))) {
      return reply.code(400).send({ error: 'bad_patch' });
    }

    // Модель — только валидная ссылка каталога: view-поле не смеет портить server-owned modelRef.
    const requestedRef = 'modelRef' in patch ? normalizeModelRef(patch.modelRef) : undefined;

    if ('modelRef' in patch && patch.modelRef !== null && !requestedRef) {
      return reply.code(400).send({ error: 'bad_model_ref' });
    }

    // Новый клиент просит проверить параметры вместе с записью. Прежняя
    // форма PATCH и независимые изменения карточек не ждут каталог.
    if (request.body.verifyOptions && !await fastify.supportsChatOptions?.(patch)) {
      return reply.code(409).send({ error: 'chat_options_unavailable' });
    }
    if (clearingOrDeletingChats.has(id)) {
      return reply.code(409).send({ error: 'chat_busy' });
    }

    const requireIdle = request.body.requireIdle === true && 'archived' in patch;
    let reservedArchive = false;

    try {
      // Окно может создать пустую карточку до первого сообщения. Писатель проверяет
      // tombstone и текущий выбор папки под той же блокировкой, что и первый POST.
      const initializing = 'workdir' in patch || 'modelRef' in patch || 'taskId' in patch;
      const taskId = workdirTaskId(patch.taskId);
      const workdir = normalizeChatWorkdir(patch.workdir ?? undefined)!;

      // Ссылка из карточки добавляет контекст обычному чату проекта. Номер сам
      // по себе не даёт ему папку, тикет и права одноимённой попытки конвейера.
      if (isBoardTask(patch.boardTask)) {
        if (taskId || !initializing) {
          return reply.code(400).send({ error: 'bad_task_source' });
        }

        const { id: task, source, generation } = patch.boardTask;

        await resolveTaskTarget(config, opts.tracker, task, { source, generation });
      }

      const creating = initializing && !await history.readHead(id);
      const defaults = creating && !taskId && workdir.kind === 'grigdesk' ? await newChatHome() : {};

      /**
       * Сравниваем начальную привязку с актуальной записью под блокировкой чата.
       * Параллельный POST или переход могли поменять её после первого чтения.
       */
      const saveView = () => historyWriter.mutateChat(id, (current, exists, head) => {
        const next: Record<string, unknown> = exists ? {} : { ...defaults };

        // Писатель уже проверил удаление под блокировкой. Обычная отметка
        // прочтения не требует предварительного чтения всей истории.
        if (!exists && !initializing) {
          throw new ChatHistoryError('no_chat', 'Чат не найден.', { statusCode: 404 });
        }

        // Qt архивирует и восстанавливает только свободные чаты. Проверяем
        // внутри очереди писателя, когда предыдущая запись уже закончилась.
        // Веб может прислать архив вместе с независимой правкой черновика.
        if (requireIdle && (workdirTransitions.isBusy(id) || chatBusy(id))) {
          throw new ChatHistoryError('chat_busy', 'Сначала дождитесь окончания хода.', { statusCode: 409 });
        }

        // Настройки Qt относятся к просмотренной ревизии. Для создания ожидается
        // нулевая ревизия. Веб продолжает посылать независимые изменения полей.
        const expected = request.body.expectedRevision;

        if (expected !== undefined && (!Number.isSafeInteger(expected)
          || expected !== (exists ? current.revision : 0))) {
          throw new ChatHistoryError('chat_changed', 'Чат изменился.', { statusCode: 409 });
        }

        if (exists && ('boardTask' in patch
          || ('workdir' in patch && !sameChatWorkdir(workdir, current.workdir))
          || ('taskId' in patch && taskId !== (current.taskId || null)))) {
          throw new ChatWorkdirError('workdir_change_required', 'Измените папку или задачу через переход.');
        }

        for (const key of Object.keys(checks)) {
          if (key !== 'workdir' && key !== 'taskId' && patch[key] !== undefined) {
            next[key] = patch[key] === null && key === 'draft' ? '' : patch[key];
          }
        }

        if (typeof next.title === 'string') {
          const linked = exists ? current.taskId : taskId;
          const title = next.title.trim();

          if (!title || isChatTaskTitlePlaceholder(title, linked) || (!exists && isNewChatLabel(title))) {
            next.title = linked ? '' : current.autoTitle || '';
            next.manualTitle = undefined;
          } else if (exists) {
            next.manualTitle = true;
          }
        }

        // Старое прочтение не гасит ответ, появившийся между показом и записью.
        // Проверяем под очередью writer, остальные поля PATCH сохраняются независимо.
        if (next.unread === false && request.body.readReplyKey !== undefined
          && request.body.readReplyKey !== (head?.lastReply?.key || '')) {
          delete next.unread;
        }

        if (!exists && 'workdir' in patch) {
          next.workdir = workdir;
        }
        if (!exists && 'taskId' in patch) {
          next.taskId = taskId;
        }
        if ('modelRef' in patch) {
          next.modelRef = patch.modelRef === null ? null : requestedRef;
          next.model = patch.model !== undefined
            ? patch.model : String(requestedRef?.model || current.model || '');
        }
        if (patch.archived === true && patch.closedAt === undefined) {
          next.closedAt = Date.now();
        }
        if (patch.archived === false) {
          next.closedAt = null;
        }
        // null закрывающей отметки не существует: поле снимается с записи.
        if (next.closedAt === null) {
          delete (current as Record<string, unknown>).closedAt;
          next.closedAt = undefined;
        }

        // Per-field LWW: identical values are a no-op — no revision, no SSE.
        const unchanged = Object.keys(next).every((key) => JSON.stringify(
          (current as Record<string, unknown>)[key] ?? null,
        ) === JSON.stringify(next[key] ?? null));

        if (exists && unchanged) {
          return null;
        }

        // Резервируем чат под блокировкой писателя до первого await записи.
        // Иначе приём хода мог бы вклиниться между проверкой и rename.
        if (requireIdle) {
          archivingChats.add(id);
          reservedArchive = true;
        }

        return {
          archived: !!current.archived,
          ...next,
        };
      }, { keepOrder: true, metadataOnly: true });

      if (creating) {
        await history.withNewChatGuard(async () => {
          if ('workdir' in patch || taskId || defaults.windowsWorkspace) {
            await workspaceOf({ modelRef: requestedRef, ...defaults }, { taskId, workdir });
          }

          return saveView();
        }, { id, workdir });
      } else {
        await saveView();
      }

      if (typeof patch.title === 'string' && patch.title.trim()) {
        chatTitles.cancel(id);
      }

      const head = await history.webHead(id);

      // Адресное чтение обязано переживать параллельное удаление: честный 404,
      // а не 500 от TypeError на исчезнувшем файле.
      if (!head) {
        return reply.code(404).send({ error: 'no_chat' });
      }

      return { head };
    } catch (error) {
      if (error instanceof TrackerError) {
        return reply.code(error.status).send({ error: error.code, message: error.message });
      }
      if (error instanceof ChatHistoryError || error instanceof ChatWorkdirError) {
        return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      }

      throw error;
    } finally {
      if (reservedArchive) {
        archivingChats.delete(id);
      }
    }
  });

  // Атомарное создание или восстановление по логической идентичности, принадлежащей серверу. Тело намеренно
  // не является заготовкой записи чата: id/model/cwd/mode и details здесь не читаются.
  fastify.post<ChatRoute>('/api/chat/store/ensure', async (request, reply) => {
    const { purpose, taskId = null, profile, origin = '' } = request.body || {};

    try {
      // Назначение и каноническая область задачи проверяются до серверного резолвера: сырой
      // taskId, похожий на путь, не должен становиться аргументом поиска в файловой системе или трекере.
      if (purpose !== 'companion' && purpose !== ROUTE_CHAT_PURPOSE) {
        return reply.code(400).send({
          error: 'bad_chat_purpose',
          message: 'Неизвестное назначение чата.',
        });
      }
      if (purpose === ROUTE_CHAT_PURPOSE && (taskId !== null || !internalToken
        || !await routeProfileExists(profile))) {
        return reply.code(404).send({
          error: 'route_profile_not_found',
          message: 'Профиль не найден.',
        });
      }

      const canonicalTaskId = normalizeCompanionTaskId(taskId);

      if (canonicalTaskId && !await companionTaskExists(canonicalTaskId)) {
        return reply.code(404).send({
          error: 'companion_task_not_found',
          message: 'Задача не найдена в server-owned реестре.',
        });
      }

      const result = await history.ensureByPurpose({
        purpose,
        taskId: canonicalTaskId,
        profile: typeof profile === 'string' ? profile : undefined,
      });

      if (result.chat?.id && (result.created || result.restored)) {
        await broadcastChatStore(result.chat.id, {
          archived: false,
          origin: String(origin || ''),
          ensured: true,
        });
      }

      const fields = { created: result.created, restored: result.restored };

      if (request.query.metadata === '1' && result.chat) {
        const { messages: _messages, ...chat } = result.chat;

        return { ...fields, chat };
      }

      return result.chat?.id
        ? await clientHistory(reply, result.chat.id, request.query.window === '1', fields)
        : { ...fields, chat: result.chat };
    } catch (error) {
      if (!(error instanceof ChatHistoryError)) {
        throw error;
      }

      return reply.code(error.statusCode || 409).send({
        error: error.code,
        message: error.message,
        ...(error.conflicts?.length ? {
          conflicts: error.conflicts,
          chatIds: error.conflicts.map((chat) => (chat as StoredChat).id),
        } : {}),
      });
    }
  });

  // ── Клиентской ЗАПИСИ истории нет (контракт §1, §7) ────────────────────────────
  // PUT /api/chat/store, PUT /api/chat/store/chat, step-reuse и window-PUT удалены:
  // лента append-only и пишется только серверным автором. Окна читают GET-ом и SSE,
  // а свои изменения шлют POST сообщения и PATCH view-состояния.

  fastify.get<ChatRoute>('/api/chat/store/chat/:id', async (request, reply) => {
    if (clearingOrDeletingChats.has(String(request.params.id))) {
      return reply.code(404).send({ error: 'no_chat' });
    }

    const id = String(request.params.id);

    const windowed = request.query.window === '1';
    const limit = windowed ? Number(request.query.limit || 40) : undefined;

    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)) {
      return reply.code(400).send({ error: 'bad_chat_window' });
    }

    try {
      if (request.query.metadata === '1') {
        const entry = await readWebChat(id);

        return entry ? { chat: entry.chat, version: entry.version }
          : reply.code(404).send({ error: 'no_chat' });
      }

      if (!catalogWorkdirsRecovered) {
        await readWebChat(id);
      } else {
        await history.prepareWeb();
      }

      const page = await history.clientPage(id, request.query.before || '', limit);

      if (!page) {
        return reply.code(404).send({ error: 'no_chat' });
      }

      return await sendClientPage(reply, page, {
        version: page.version,
        ...(windowed ? {
          serverHistoryProtocol: 1,
          chatOptionsProtocol: fastify.supportsChatOptions ? 1 : undefined,
          commandCatalog: commandCatalogs.get(page.chat),
        } : {}),
      });
    } catch (error) {
      return workdirFailure(reply, error);
    }
  });

  fastify.delete<ChatRoute>('/api/chat/store/chat/:id', async (request, reply) => {
    const id = String(request.params.id);
    // Проверка и marker выполняются без await: ход либо уже принят и блокирует DELETE,
    // либо увидит clearingOrDeletingChats и не сможет стартовать по удаляемой durable identity.
    if (workdirTransitions.isBusy(id) || chatBusy(id)) {
      return reply.code(409).send({
        error: 'chat_busy',
        message: 'Нельзя удалить чат, пока идёт его сохранение, ожидание или ход.',
      });
    }

    clearingOrDeletingChats.add(id);
    storeBroadcasts.delete(id);

    try {
      // Живой процесс агента удалённого чата держать не за чем: разговора больше нет,
      // а он занимает память и свои MCP-серверы.
      await liveSessions.close(id, 'чат удалён');

      // tombstone пишется нижним слоем: удалённый чат не воскреснет поздней записью.
      const removed = await history.remove(id);

      // origin в query: DELETE у нас без тела (см. shared/api-client.js).
      if (removed) {
        chatTitles.cancel(id);
        fastify.sse.broadcast('chat-store', {
          id,
          gone: true,
          origin: String(request.query?.origin || ''),
          at: Date.now(),
        });
      }

      // До истечения срока хранения сессия принадлежит прежнему владельцу.
      // Доказательство удаления — постоянная памятка именно этого чата.
      if (removed) {
        try {
          await bindingStore.cleanupOne(id, (key) => history.isDeletedChat(key));
        } catch {
          fastify.log.warn('чат: проверка срока привязки отложена');
        }
      }

      return { ok: true, removed };
    } finally {
      clearingOrDeletingChats.delete(id);
    }
  });

  /**
   * «Очистить чат» из меню человека: ленту укорачивает серверный автор, память
   * сессии обнуляется вместе с ней — иначе следующий ход досылал бы стёртое.
   * Прежняя реализация («PUT пустой ленты») удалена вместе с клиентской записью.
   */
  fastify.post<ChatRoute>('/api/chat/store/chat/:id/clear', async (request, reply) => {
    const id = String(request.params.id);

    if (workdirTransitions.isBusy(id) || chatBusy(id)) {
      return reply.code(409).send({
        error: 'chat_busy',
        message: 'Нельзя очистить чат, пока идёт его ход или переход папки.',
      });
    }

    clearingOrDeletingChats.add(id);

    try {
      const record = await history.readMetadata(id);

      if (!record) {
        return reply.code(404).send({ error: 'no_chat' });
      }

      // Память исполнителя обнуляется тем же серверным сбросом, что и «reset»:
      // следующий ход начинается новой сессией, стёртая лента в неё не вернётся.
      await resetWorkspaceMemory(record);
      lastSession.delete(id);

      const receipt = await historyWriter.mutateChat(id, (current) => ({
        unread: false,
        historyClearId: randomUUID(),
        mobileHistoryEpoch: Number(current.mobileHistoryEpoch || 0) + 1,
        ...EMPTY_WORKDIR_MEMORY,
        workdirState: {
          ...current.workdirState,
          seed: '',
          seedClaim: null,
        },
      }), { clear: true });

      chatTitles.cancel(id);

      return { ok: true, revision: receipt.revision };
    } catch (error) {
      if (!(error instanceof ChatHistoryError)) {

        throw error;

      }

      return reply.code(error.statusCode || 409).send({ error: error.code, message: error.message });
    } finally {
      clearingOrDeletingChats.delete(id);
    }
  });

  // Мета отдельно: переключение вкладки не тащит за собой переписку.
  fastify.put<ChatRoute>('/api/chat/store/meta', async (request) => {
    const { origin, ...body } = request.body || {};
    const meta = await history.saveMeta(body);

    fastify.sse.broadcast('chat-store-meta', {
      meta,
      origin: origin || '',
      at: Date.now(),
    });

    return { ok: true, meta };
  });

  /**
   * Очистка меняет поколение атомарно с лентой. Даже если процесс остановился
   * до уборки резервов, прежний ход больше не дописывает ни ответ, ни ошибку.
   * Старые записи без поколения совместимы друг с другом до первой очистки.
   */
  async function skipClearedTurn(chat: StoredChat | null, entry: TurnEntry): Promise<boolean> {
    if (!chat || (chat.historyClearId === entry.historyClearId && !clearedBeforeUpgrade(chat, entry))) {
      return false;
    }

    if (entry.state !== 'done') {
      await turnLedger.update(entry.turnId, {
        state: 'done',
        finishedAt: Date.now(),
        outcome: 'interrupted',
      });
    }

    return true;
  }

  // В журнал попадают только числа. Старые файлы без надёжной связи с ходом
  // остаются на диске для отдельной проверки владельцем.
  const skipped = {
    missingTurn: 0,
    invalidResult: 0,
    missingChat: 0,
    invalidBlocks: 0,
  };

  /**
   * Лента может отставать от журнала на одну реплику. Не дописываем вопрос
   * после уже видимого ответа и не пытаемся воспроизвести сам запрос.
   */
  async function restoreQuestion(entry: TurnEntry, result?: Record<string, unknown>) {
    const source = await turnLedger.read(entry.turnId);
    const text = source?.chatKey === entry.chatKey ? source.userText ?? result?.userText : null;

    if (typeof text === 'string' && text.trim()) {
      await historyWriter.appendUser(entry.chatKey, {
        role: 'user',
        turnId: entry.turnId,
        text,
        sentAt: entry.userSentAt || Number(result?.userSentAt) || entry.acceptedAt,
        ...(source?.attachments?.length ? { attachments: source.attachments } : {}),
      }, entry.historyClearId || '');
    }
  }

  /**
   * Файлы итогов принадлежат одному принятому ходу. Перед импортом сверяем владельца
   * и запуск с журналом и лентой: устаревший результат не меняет другой разговор.
   */
  async function importTurnResults(dir: string, recovered: Set<string>) {
    const legacy = dir !== turnResultsDir;

    for await (const file of receiptFiles(dir)) {
      const turnId = file.slice(0, -5);
      const entry = TURN_ID_RE.test(turnId) ? await turnLedger.lookup(turnId) : null;

      if (!entry) {
        skipped.missingTurn += 1;
      }
      if (!entry || recovered.has(turnId)) {
        continue;
      }

      const source = path.join(dir, file);
      const result = await readReceipt(source);

      if (!isRecord(result) || result.id !== turnId || (result.turnId ?? result.id) !== turnId
        || result.chatKey !== entry.chatKey || typeof result.reply !== 'string'
        || (result.runId != null && typeof result.runId !== 'string')
        || (entry.runId && result.runId && entry.runId !== result.runId)) {
        skipped.invalidResult += 1;
        continue;
      }

      try {
        const chat = await history.request('evidence', { id: entry.chatKey, turnId: entry.turnId });

        if (!chat) {
          skipped.missingChat += 1;
          continue;
        }

        if (await skipClearedTurn(chat, entry)) {
          recovered.add(turnId);
          await fs.rm(source, { force: true });

          continue;
        }

        const existing = storedTurnFinal(chat, entry);
        const knownRunId = entry.runId || existing?.runId;

        if (result.runId && existing?.runId && existing.runId !== result.runId) {
          skipped.invalidResult += 1;
          continue;
        }

        recovered.add(turnId);

        const runId = result.runId || knownRunId;
        const restoreRows = async () => {
          if (legacy && typeof runId === 'string') {
            skipped.invalidBlocks += await recoverTurnHistory(
              config.chatsDir, historyWriter, inTurnLedger, { ...entry, runId },
            );
          }
        };

        if (existing && !existing.interruptedBy) {
          await restoreRows();
          await finishRecoveredTurn(entry, existing);
        } else {
          await restoreQuestion(entry, result);
          await restoreRows();

          const workdir = await restoredWorkspace(turnLedger, entry, result);

          await settleTurnToTape(entry.chatKey, turnId, {
            ...result,
            runId,
            assistantMessageId: result.finalAssistantMessageId || result.assistantMessageId,
          }, {
            workdir,
            updateChatMeta: !chat.executionRunId || chat.executionRunId === runId
              || chat.executionRunId === workdir?.previousRunId,
            importing: true,
            liveStepEnd: !legacy && entry.runId && entry.runId === result.runId
              && typeof result.historyLiveStepEnd === 'number' ? result.historyLiveStepEnd : undefined,
          });
        }

        await fs.rm(source, { force: true });
      } catch (error) {
        recovered.add(turnId);
        fastify.log.error({ err: error, turnId }, 'чат: сохранённый результат требует повторного импорта');
      }
    }
  }

  /**
   * Ищем видимый терминальный результат этого хода для сверки журнала.
   * Текстовый блок и уточнение сами по себе не свидетельствуют о завершении.
   */
  function storedTurnFinal(chat: StoredChat | null, entry: TurnEntry) {
    return chat?.messages?.findLast((message) => message.turnId === entry.turnId
      && (message.role === 'assistant' || message.role === 'error' || message.role === 'note')
      && message.kind !== 'in-turn' && message.kind !== 'assistant-block');
  }

  /**
   * Итог мог пережить падение между записью ленты и обновлением журнала.
   * Берём исход и время уже сохранённого сообщения, включая ошибку и прерывание.
   */
  async function finishRecoveredTurn(entry: TurnEntry, final: Record<string, unknown>) {
    await turnLedger.update(entry.turnId, {
      state: 'done',
      finishedAt: Number(final.at) || Date.now(),
      outcome: outcomeOf(final),
      ...(typeof final.runId === 'string' && final.runId ? { runId: final.runId } : {}),
    });
  }

  // Сначала восстанавливаем доставку уточнений и готовых результатов. Ходу без итога
  // выдаём ошибку только после этой сверки. Исполнителей при старте не перезапускаем.
  await inTurnLedger.load();
  await inTurnLedger.sweepDeadRuns(new Set([...activeRuns.keys()].filter((key): key is string => !!key)));

  const unfinished = await turnLedger.load();
  const recovered = new Set<string>();

  await importTurnResults(turnResultsDir, recovered);
  await importTurnResults(pendingDir, recovered);

  for (const entry of unfinished) {
    if (recovered.has(entry.turnId)) {
      continue;
    }

    const wasRunning = entry.state === 'running';

    try {
      const record = await history.request('evidence', { id: entry.chatKey, turnId: entry.turnId });

      if (await skipClearedTurn(record, entry)) {
        continue;
      }

      if (!record) {
        skipped.missingChat += 1;
        await turnLedger.update(entry.turnId, {
          state: 'done',
          finishedAt: Date.now(),
          outcome: 'interrupted',
        });
        continue;
      }

      const settled = storedTurnFinal(record, entry);

      if (!settled) {
        await restoreQuestion(entry);
      }

      skipped.invalidBlocks += await recoverTurnHistory(config.chatsDir, historyWriter, inTurnLedger, entry);

      if (settled) {
        await finishRecoveredTurn(entry, settled);
        continue;
      }

      await failTurn(
        entry,
        wasRunning ? CRASH_RUNNING_REPLY : CRASH_QUEUED_REPLY,
        wasRunning ? { interruptedBy: 'server_shutdown' } : {},
      );
      fastify.log.warn(
        { turnId: entry.turnId, state: entry.state },
        'чат: ход прошлого процесса остался без итога',
      );
    } catch (error) {
      fastify.log.error(
        { turnId: entry.turnId, err: (error as Error)?.message },
        'чат: итог хода прошлого процесса не записан',
      );
    }
  }

  await inTurnHistory.repair();

  if (Object.values(skipped).some(Boolean)) {
    fastify.log.warn(skipped, 'чат: при восстановлении пропущены несопоставленные записи');
  }

  if (artifactRuns) {
    // Только после восстановления ходов можно отличить прерванный запуск от живого.
    // Журнал со временем сокращается, вопрос и итог остаются в текущей ленте.
    artifactRuns.runOutcome = async (chatKey, runId) => {
      const outcome = await history.request('artifactOutcome', { id: chatKey, runId });

      if (!outcome || !TURN_ID_RE.test(outcome.turnId)) {
        return null;
      }

      const turn = await turnLedger.lookup(outcome.turnId);

      if (historyClosing || activeRuns.get(chatKey)?.runId === runId
        || backgroundRuns.runningIdentity(chatKey)?.runId === runId
        || turn && (turn.state !== 'done' || turn.chatKey !== chatKey || turn.runId !== runId)) {
        return null;
      }

      return { at: outcome.at, stamp: outcome.stamp };
    };

    const stopRotation = new AbortController();
    let rotation: Promise<void> | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const rotate = () => {
      if (stopRotation.signal.aborted) {
        return;
      }

      rotation ??= artifactRuns.sweep(Date.now(), stopRotation.signal).then((errors) => {
        if (errors) {
          fastify.log.warn({ errors }, 'чат: часть просроченных артефактов осталась до следующей ротации');
        }
      }).catch(() => {
        if (!stopRotation.signal.aborted) {
          fastify.log.warn('чат: не удалось проверить срок хранения артефактов');
        }
      }).finally(() => {
        rotation = undefined;
      });
    };

    // Серия коротких ходов требует одного замера. Плановая проверка сроков
    // нужна и машине, на которой давно не открывали чат.
    artifactRuns.onManagedFinish = () => {
      pending ??= setTimeout(() => {
        pending = undefined;
        rotate();
      }, 5 * 60 * 1000).unref();
    };
    setImmediate(rotate);

    fastify.addHook('onReady', async () => {
      rotate();
      timer = setInterval(rotate, 60 * 60 * 1000);
      timer.unref();
    });
    fastify.addHook('onClose', async () => {
      clearInterval(timer);
      clearTimeout(pending);
      artifactRuns.runOutcome = undefined;
      artifactRuns.onManagedFinish = undefined;
      stopRotation.abort();
      await rotation;
    });
  }

  const stopSweep = new AbortController();
  let bindingsTimer: NodeJS.Timeout | undefined;
  let sweeping: Promise<void> | undefined;
  const sweepBindings = () => {
    sweeping ??= bindingStore.sweep((key) => history.isDeletedChat(key), stopSweep.signal)
      .catch(() => fastify.log.warn('чат: уборка старых привязок отложена'))
      .finally(() => {
        sweeping = undefined;
      });
  };

  fastify.addHook('onReady', async () => {
    sweepBindings();
    bindingsTimer = setInterval(sweepBindings, 24 * 60 * 60 * 1000);
    bindingsTimer.unref();
  });
  fastify.addHook('onClose', async () => {
    clearInterval(bindingsTimer);
    stopSweep.abort();
    await sweeping;
  });

  // Первая сверка нормализует карточки и собирает реестр моделей с пробами всех
  // исполнителей — это дольше лимита старта модуля, и сервер падал по кругу. Поэтому старт
  // её не ждёт: сверки сериализованы, а сбой повторяется при первом обращении.
  const catalogPreparation = history.prepareWeb().then(recoverCatalogWorkdirs).catch((error) => {
    fastify.log.warn({ err: (error as Error).message }, 'чат: подготовка каталога требует повтора');
  }).finally(() => {
    catalogWorkdirsRecovered = true;
  });

  fastify.addHook('onClose', async () => {
    // Хуки выполняются в обратной последовательности. При остановке без
    // drainTurns незавершённый ход восстановит следующий владелец архива.
    historyClosing = true;
    draining = true;

    const settling = finalWrites.close();
    const unfinishedRuns = [...activeRuns.values()];

    activeRuns.clear();

    for (const run of unfinishedRuns) {
      run.ac.abort();
    }

    await Promise.all(unfinishedRuns.map((run) => run.historySteps?.flush()));
    await settling;
    await catalogPreparation;
  });
}

/**
 * Если регистрация оборвалась до запуска Fastify, штатный onClose может
 * не сработать. Снимаем владение только у успешно открытого нами каталога.
 */
async function chatModule(instance: FastifyInstance, opts: ChatModuleOptions) {
  let owner: ChatHistoryStore | undefined;

  try {
    await registerChat(instance, opts, (history) => {
      owner = history;
    });
  } catch (error) {
    await owner?.closeCatalog();

    throw error;
  }
}

export default fp(chatModule, { name: 'module-chat' });
