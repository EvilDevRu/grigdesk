import { accessService } from '../../lib/accessProfiles/service.ts';
import { answerFactoryInteraction, factoryInteractionAnswer, listFactoryInteractions }
  from '../../lib/glm/factoryInteraction.ts';
import { randomUUID } from 'node:crypto';
import {
  decodeStageRunnerApply, decodeStageRunnerIdentity, StageRunnerSettingsInputError, STAGE_RUNNER_SPEED_ACCEPT,
} from '../../../../shared/pipeline/stageRunnerSettings.ts';
import type { StageRunnerIdentity } from '../../../../shared/pipeline/stageRunnerSettings.ts';
import {
  probeFactoryStageRunnerSettingsCapability, probeFactoryStageRunnerSpeedCapability,
} from '../../lib/factoryRuntimeCapabilities.ts';
import { hasPendingDarwinLaunch, retryUnreleasedDarwinLaunch } from '../../lib/factoryDarwinLaunch.ts';
import { verifyDarwinOwnershipRoots } from '../../lib/factoryDarwinOwnershipRoots.ts';
import { stopDarwinOrchestrator } from '../../lib/factoryDarwinStop.ts';
import { describeDarwinCleanup } from '../../lib/factoryDarwinInventory.ts';
import { FactoryLaunchAdmissionError, type FactoryLaunchAdmission }
  from '../../lib/factoryLaunchAdmission.ts';
import { FACTORY_TASK_ID } from '../../../../shared/runtime/factoryOwnership.ts';
import { runtimeKind } from '../../lib/runtimePaths.ts';
import { isLocalRequest } from '../../plugins/auth.ts';
import { StageRunnerCommandError } from '../../lib/runnerControl.ts';
import { FactoryTaskSources, factoryTicketHash } from '../../lib/factoryTaskSources.ts';
import { resolveTaskTarget, taskSource } from '../../lib/trackers/taskTarget.ts';
import type { TaskTargetOptions } from '../../lib/trackers/taskTarget.ts';
import { TrackerError } from '../../lib/trackers/contract.ts';
import type { TrackerFacade, TrackerContext } from '../../lib/trackers/facade.ts';
import type { TaskSourceId } from '../../../../shared/tasks/taskReference.ts';
import { isTaskSourceId } from '../../../../shared/tasks/taskReference.ts';
import { PrefsCorruptedError } from '../../lib/prefsStore.ts';
import { ArbiterConversationStore } from '../../lib/arbiterConversationStore.ts';
import { registerArbiterConversationRuntime } from './arbiterConversationRuntime.ts';
import { isProjectDeleted, deletedProjectIds } from '../../lib/projects/deletion.ts';
// Модуль factory (read-only, M0) — отдаёт состояние конвейера в чистом JSON,
// которого нет у Python-дашборда (там server-rendered HTML). Мутации (ворота/запуск)
// добавятся отдельным этапом через factory-cli.
import { setTimeout as pause } from 'node:timers/promises';

import fp from 'fastify-plugin';
import { execFile } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { config as runtimeConfig } from '../../config.ts';
import { dataPath } from '../../../../shared/runtime/dataHome.ts';
import { rejectPendingRuntimeMigration, unpinFactoryRuntimeAttempt } from '../../lib/factoryRuntimePins.ts';
import {
  factoryMobileIdentity, factoryPreludeIdentity, factorySnapshotHash, sameFactoryIdentity,
} from '../../lib/mobile/factoryIdentity.ts';
import { STAGES, StageKind } from '../../lib/stages.ts';
import { factoryWidgetCounters } from '../../lib/factoryWidget.ts';
import { readInstruction, readActivity, readAgentLive } from '../../lib/factoryCli.ts';
import { taskDiff } from '../../lib/git.ts';
import { refreshRepos } from '../../lib/gitRefresh.ts';
import { loadTriageProfile } from '../../lib/analysis/profile.ts';
import { CAP_CLARIFICATIONS } from '../../lib/analysis/prompt.ts';
import { resolveRoute } from '../../lib/analysis/routePolicy.ts';
import { questionKey } from '../../../../shared/pipeline/analysisContracts.ts';
import { DISCUSSION_SECTION_TITLE } from '../../lib/telegram/discussion.ts';
import {
  hasSlotReservation, reserveSlot, releaseSlot, slotsOverview, SlotsFullError,
  slotReservationRecord, RESERVATION_TTL_MS,
} from '../../lib/sandboxSlots.ts';
import { PROFILE_RE } from '../../lib/profiles.ts';
import { archivedProjectIds } from '../../lib/projects/archive.ts';
import {
  buildTicket, validateTicket, writeTicketFile, TicketError,
} from '../../lib/factoryTicket.ts';
import {
  diagnosisSuggestion,
  FactoryLaunchContractError,
  instrumentationSuggestions,
  loadFactoryLaunchProfile,
  normalizeFactoryLaunchInputs,
  profileMatchingTriage,
  scopeSuggestion,
} from '../../lib/factoryLaunchContract.ts';
import {
  confirmRouteResume, logLength, readLogSince,
  runRouteEngine, runRouteDecision, ROUTE_DECISION_TIMEOUT_MS, spawnRouteEngine, routeUnitState,
  routeUnitExitCode,
  routeFailure, startRegistryIdentity, heldRegistryIdentity, stopRouteOrchestrator,
  routeCheckArgs, routeStartArgs, routeResumeArgs, routeAbandonArgs, routeGateArgs, routeGotoArgs,
  routeFindingsArgs, routeStopCleanupArgs, routeAttemptPlatformCheckArgs,
  routeBootstrapAnswerArgs,
  stageAutoCompactEnv, runtimeLaunchFailure,
  EMPTY_HUMAN_REWIND_REASON,
} from '../../lib/factoryRouteCli.ts';
import {
  FactoryRunnerControl,
  legacyStageRunnerOptions,
  RunnerControlInputError,
} from '../../lib/runnerControl.ts';
import { listInstalledRunners } from '../../lib/runnersCatalog.ts';
import { loadRunnerConfig, resolveProjectRunnerState } from '../../lib/runnerState.ts';
import { parseSandboxRepositories } from '../../lib/sandboxEnv.ts';
import { restoreTaskStand } from '../../lib/factoryStandRestore.ts';
import {
  discardRunnerHandoff, logRunnerHandoffFailure, readRunnerHandoff, runnerHandoffTasks,
} from '../../lib/factoryRunnerHandoff.ts';
import { parsePipeline } from '../../lib/pipelineParse.ts';
import { archiveTaskFiles } from '../../lib/taskArtifacts.ts';
import { getExecutor } from '../../lib/executors/index.ts';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { FactoryStateAdapter } from '../../adapters/factoryState.ts';
import type { ArbiterCardsStore } from '../../lib/arbiterCards.ts';
import type { FactoryArbiterLive } from '../../lib/factoryArbiterLive.ts';
import type { PrefsStore } from '../../lib/prefsStore.ts';
import type { RouteConfig, RouteFailure } from '../../lib/factoryRouteCli.ts';
import type {
  LaunchConfig,
  NormalizedLaunchInputs,
  TriageAnalysis,
} from '../../lib/factoryLaunchContract.ts';
import type { RouteTicket } from '../../lib/factoryTicket.ts';
import type { ArbiterExecutor } from '../../lib/factoryArbiter.ts';
import type { SlotDecision } from '../../lib/sandboxSlots.ts';
import type { GrigDeskConfig } from '../../config.ts';
import type { RunnerState } from '../../lib/runnerState.ts';

// Проверенные входы запуска: ровно то, что уедет движку после preflight.
interface PreparedLaunch {
  profile: string;
  route: string;
  runnerPrimary: string;
  catalogHash: string;
  launchInputs: NormalizedLaunchInputs;
  ticket: RouteTicket;
  // Что не попало в тикет (например, комментарии трекера): уезжает в ответ запуска.
  warnings?: string[];
  source?: TaskSourceId;
  sourceContext?: TrackerContext;
  sourceTracker?: TrackerPort | null;
}

// Ответ HTTP, собранный до отправки: статус и тело.
interface RouteReply {
  status: number | null;
  body: Record<string, unknown>;
  launchNotStarted?: boolean;
}

// Сверка после срока сравнивает два доверенных снимка той же exact попытки.
type TrustedRouteAttempt = Awaited<ReturnType<FactoryStateAdapter['readTrustedAttempt']>>;

interface RouteDecisionTarget {
  kind: 'goto' | 'gate';
  node: string;
}

// Подготовка сохраняет отказ отдельно от входов, которые уже прошли все проверки.
type StartPreparation = RouteReply | {
  status: null;
  prepared: {
    options: LaunchOptions;
    routePreflight: Extract<PreflightResult, { ok: true }>;
  };
};

// Поля формы проверяет общий preflight перед первым побочным действием.
interface LaunchOptions {
  profile?: string;
  route?: string;
  title?: string;
  description?: string;
  acceptanceCriteria?: unknown;
  sourceUrl?: string;
  source?: TaskSourceId;
  reuseTicket?: boolean;
  runnerPrimary?: string;
  expectedCatalogHash?: string;
  deliveryTargets?: unknown[];
  instrumentationFiles?: unknown[];
  diagnosisKind?: string;
  diagnosisSignal?: string;
  // Явный отказ от автоматического старта: карточка задачи шлёт false, когда
  // глобальная настройка pipelineAutoStart выключена. Отсутствие поля = старт сразу,
  // поэтому CLI, мобильный фасад и автозапуски сохраняют прежнее поведение.
  autoStart?: boolean;
}

type HumanComment = { ok: true; value: string } | { ok: false; message: string };

// Вотчер пользуется тем же отказом, что HTTP, но ему не нужен полный FastifyReply.
interface RejectionReply {
  code(status: number): { send(body: Record<string, unknown>): unknown };
}

type SandboxDownResult =
  | { ok: true; output: string }
  | { ok: false; message: string };

// Итог preflight: либо готовый отказ для HTTP, либо проверенные входы запуска.
type PreflightResult =
  | { ok: false; result: RouteReply }
  | { ok: true; value: PreparedLaunch };

// Что инспектор знает о запуске задачи прямо сейчас.
interface LaunchInspection {
  kind: string;
  identity: Record<string, unknown> | null;
  origin: string | null;
  // Доказанная сирота: реестра нет, юнит вышел, резервация не свежая — запуск не произошёл.
  orphan?: boolean;
}

// Маршруты фабрики адресуются номером задачи, именем профиля, узла или решения —
// все параметры приходят строками, тело и строка запроса недоверенные.
interface FactoryRoute {
  Params: Record<string, string>;
  Querystring: Record<string, string | undefined>;
  Body: Record<string, unknown>;
}

// Реестр задачи — плоская провайдерская проекция `tNNNN.pipeline`.
type Registry = Record<string, string>;

// Соседи, которых модуль получает сборкой приложения. Их полные контракты живут
// в своих файлах; здесь перечислено ровно то, что использует раздел.
interface TrackerPort {
  forDriver?: (id: string) => TrackerFacade;
  context?: TrackerFacade['context'];
  captureContext?: () => TrackerContext;
  assertContext?: (context: TrackerContext) => void;
  accountIdentity?: () => Promise<import('../../lib/trackers/accountScope.ts').TrackerIdentity | null>;
  sourceUrl?: (id: string) => Promise<string> | string;
  capabilities?: () => { comments?: boolean } | undefined;
  taskPageData: (id: string) => Promise<unknown>;
}

interface AnalyzerPort {
  readClarifications: (id: string, options?: TaskTargetOptions) => Promise<string | null>;
  readOpenQuestions: (
    id: string, options?: TaskTargetOptions,
  ) => Promise<{ questions: string[]; unknowns: string[] } | null>;
  // Что по задаче уже решено: идентификаторы вопросов и ключи их текстов. Второй ключ
  // обязателен — заход триажа переписывает вопросы, и по одному id ответ теряется.
  answeredQuestions?: (
    id: string, options?: TaskTargetOptions,
  ) => Promise<{ ids: Set<string>; keys: Set<string> }>;
  get?: (id: string, options?: TaskTargetOptions) => Promise<{
    analysis: (TriageAnalysis & {
      route_catalog_hash?: string;
      route_guess?: string | null;
      route_depth?: string | null;
      route_reason?: string | null;
    }) | null;
  }>;
}

// Серверный config в объёме, который читает раздел: контракты движка запуска и
// маршрута плюс собственные каталоги. Полная его форма объявлена в config.ts.
type FactoryModuleConfig = RouteConfig & LaunchConfig & Pick<
  GrigDeskConfig, 'ticketsDir' | 'modelsPath' | 'factoryProfile' | 'sandboxDownCmd'
> & {
  factoryStandsDir?: string;
  factoryTaskSourcesPath?: string;
  arbiterConversationsDir?: string;
};

export interface FactoryModuleOptions {
  factoryState: FactoryStateAdapter;
  factoryAdmission?: FactoryLaunchAdmission;
  config: FactoryModuleConfig;
  prefs: PrefsStore;
  tracker?: TrackerPort | null;
  analyzer: AnalyzerPort;
  internalToken?: string;
  arbiterCards?: ArbiterCardsStore | null;
  arbiterLive?: FactoryArbiterLive | null;
  arbiterConversations?: ArbiterConversationStore;
  // Подмена инспектора очереди в тестах: та же форма ответа, что у собственного.
  inspectLaunchState?: (id: string) => Promise<LaunchInspection>;
}

const RUNNER_PRIMARY_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const registryIsMissing = (error: unknown) => (error as { code?: unknown } | null)?.code === 'ENOENT';

function errorMessage(error: unknown): string {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' ? message : String(error);
}

function errorStepCount(error: unknown): number | null {
  const steps = (error as { steps?: unknown } | null)?.steps;
  return Array.isArray(steps) ? steps.length : null;
}

/**
 * Адаптер сам собирает runner из resolveRunnerState. Здесь сужается только эта часть
 * открытого nodeMeta, остальные поля схемы принадлежат соседним читателям.
 */
function graphRunner(
  graph: Awaited<ReturnType<FactoryStateAdapter['getTaskGraph']>>,
  nodeId: string | undefined,
): RunnerState | null {
  const runner = nodeId ? graph.nodeMeta?.[nodeId]?.runner : null;
  return (runner as RunnerState | null | undefined) ?? null;
}

/**
 * Общий реестр динамически импортирует исполнителей. После проверки наличия run
 * арбитр использует узкий контракт одного читающего хода и сохраняет объект адаптера.
 */
async function arbiterExecutor(provider: string): Promise<ArbiterExecutor | null> {
  const executor = await getExecutor(provider);
  if (!executor || typeof executor.run !== 'function') {
    return null;
  }
  return executor as ArbiterExecutor;
}

// Потолок человеческого текста, уезжающего в журнал попытки и в промпт агента. Тот же
// предел стоит в движке (`_attempt_state_reason`): причина едет аргументом execFile и
// переменной окружения, обе упираются в MAX_ARG_STRLEN 128 КБ, а 20 000 символов
// кириллицы в UTF-8 — 40 КБ, то есть с троекратным запасом.
const HUMAN_COMMENT_LIMIT = 20000;

// Замечание человека — это ТЕКСТ ЗАДАНИЯ следующему агенту, а не подпись к клику.
// Прежние `.replace(/\n/g,' ').slice(0,500)` резали разбор на первом же абзаце, причём
// молча: человек видел «принято», а до узла доезжал обрубок. Теперь сохраняем разметку
// (переводы строки), убираем только то, что действительно ломает журнал: CR из CRLF
// браузерной textarea и прочие управляющие символы. Переполнение — отказ, а не тихая
// обрезка: пусть человек сам решит, что сокращать.
function humanComment(raw: unknown, { fallback = '' }: { fallback?: string } = {}): HumanComment {
  const text = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ')
    .replace(/[ \t]+$/gm, '')
    .trim();
  if (!text) return { ok: true, value: fallback };
  if (text.length > HUMAN_COMMENT_LIMIT) {
    return {
      ok: false,
      message: `комментарий ${text.length} символов, предел ${HUMAN_COMMENT_LIMIT}: развёрнутый разбор кладётся в файл, в комментарий идёт ссылка на него`,
    };
  }
  return { ok: true, value: text };
}

// Проекция runner.actual хранит последнего исполнителя этапа и после stop, поэтому
// сама по себе не означает живой процесс. Для live-switch нужны одновременно живой
// оркестратор и активный именно этот этап; остановленному этапу разрешаем stage override,
// который подхватит следующий resume.
function runnerStageIsLive(
  graph: { daemonAlive?: unknown; statuses?: Record<string, string> } | null | undefined,
  registry: Registry | null | undefined,
  nodeId: string,
  stage: string,
) {
  if (!graph?.daemonAlive) return false;
  return graph.statuses?.[nodeId] === 'run' || Boolean(registry?.[`ACTIVE_RUN_${stage}`]);
}

/**
 * Фабрика получает доступ к внешним задачам через нейтральный порт выбранного трекера.
 * Мутации конвейера и неизменяемый ticket по-прежнему принадлежат ядру.
 */
async function factoryModule(
  fastify: FastifyInstance,
  opts: FactoryModuleOptions,
): Promise<void> {
  const {
    factoryState, config, prefs, tracker, analyzer, internalToken = '', arbiterCards = null,
    arbiterLive = null, factoryAdmission,
  } = opts;
  const cfg = { factoryHome: config.factoryHome, stateDir: config.stateDir };
  const runnerControl = new FactoryRunnerControl(config);
  // Все start одной задачи проходят через один promise-tail.
  // Detached engine может не успеть опубликовать trusted identity до ответа HTTP, поэтому
  // одного хвоста недостаточно: для такого bootstrap сохраняем process-local fail-closed
  // marker. Следующий start разрешается только после появления проверяемого прогона.
  const taskLaunchTails = new Map<string, Promise<void>>();
  const taskLaunchPending = new Map<string, { systemd: boolean | null }>();
  const taskMutationContext = new AsyncLocalStorage<{ key: string; held: boolean }>();
  let ownershipGeneration = 0;

  factoryAdmission?.bindPending(() => taskLaunchPending.size > 0 || taskLaunchTails.size > 0);

  const darwinBundled = process.platform === 'darwin' && runtimeKind() === 'packaged'
    && process.env.GRIGDESK_ENGINE_MODE !== 'external';
  const ownershipPaths = { ...config, dataHome: config.dataHome ?? runtimeConfig.dataHome };
  const bootstrapInspection: LaunchInspection = {
    kind: 'bootstrap',
    identity: null,
    origin: null,
  };

  /**
   * Допуск охватывает все HTTP-мутации одной задачи, включая клики веба и пульта.
   * Повторный вход той же операции не создаёт deadlock у существующего launch/retry.
   */
  async function withTaskLaunchLock<Value>(task: unknown, operation: () => Promise<Value>) {
    const key = String(task);
    const current = taskMutationContext.getStore();

    if (current?.held && current.key === key) {
      return operation();
    }

    const previous: Promise<unknown> = taskLaunchTails.get(key) || Promise.resolve();
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.catch(() => {}).then(() => gate);
    taskLaunchTails.set(key, tail);
    ownershipGeneration += 1;
    await previous.catch(() => {});

    const lease = { key, held: true };

    try { return await taskMutationContext.run(lease, operation); }
    finally {
      lease.held = false;
      release();
      ownershipGeneration += 1;
      if (taskLaunchTails.get(key) === tail) taskLaunchTails.delete(key);
    }
  }

  fastify.addHook('onRoute', (route) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];

    if (!route.url.startsWith('/api/tasks/:id/') || !methods.some((method) => method === 'POST')) {
      return;
    }

    const handler = route.handler;

    // Сверка и эффект принадлежат одному допуску фабрики; внешнее окно не обходит его.
    // Engine gate дополнительно сравнивает sequence/head внутри своего durable task lock.
    route.handler = async function guardedTaskMutation(request, reply) {
      const params = request.params as { id?: string };
      const rawId = String(params.id || '');
      const id = darwinBundled ? rawId.replace(/[^0-9]/gu, '').replace(/^0+/u, '') : rawId;
      const body = request.body as Record<string, unknown> | undefined;

      if (darwinBundled) {
        if (!FACTORY_TASK_ID.test(id)) {
          return reply.code(400).send({ error: 'bad_task_id' });
        }

        params.id = id;
      }

      const operation = () => withTaskLaunchLock(id, async () => {
        if (body?.expectedMobile !== undefined) {
          const managed = await managedRegistry(id, reply);

          if (!managed) {
            return reply;
          }

          const current = factoryMobileIdentity(managed.trusted, managed.registry);

          if (!sameFactoryIdentity(body.expectedMobile, current)) {
            return reply.code(409).send({
              error: 'state_changed',
              message: 'Попытка или заход этапа изменились; обновите карточку.',
            });
          }
        }
        if (body?.expectedPrelude !== undefined) {
          const closing = route.url === '/api/tasks/:id/close'
            || route.url === '/api/tasks/:id/sandbox/down';

          if (body.expectedMobile !== undefined
            || (!closing && !['/api/tasks/:id/stop', '/api/tasks/:id/resume'].includes(route.url))
            || Object.keys(body).some((key) => key !== 'expectedPrelude'
              && !(closing && key === 'expectedFePort'))) {
            return reply.code(400).send({
              error: 'bad_prelude_action',
              message: 'Снимок подготовки не подходит для этой команды.',
            });
          }

          const managed = await managedRegistry(id, reply);

          if (!managed) {
            return reply;
          }

          // После завершения до основного курсора у подготовки нет активного визита.
          // Такой итог подтверждает только уборку этой попытки, даже если номер переиспользован.
          const { trusted, registry } = managed;
          const current = closing && trusted.terminal && !trusted.cursor
            ? {
              profile: trusted.profile,
              attempt: trusted.attempt,
              terminal: trusted.terminal,
            }
            : factoryPreludeIdentity(trusted, registry);

          if (!current || factorySnapshotHash(body.expectedPrelude) !== factorySnapshotHash(current)) {
            return reply.code(409).send({
              error: 'state_changed',
              message: 'Подготовительная фаза или попытка изменились; прочитайте состояние.',
            });
          }
        }

        if (body?.expectedBasis !== undefined) {
          const expected = body.expectedBasis as { name?: unknown; hash?: unknown };

          if (!expected || !['plan', 'report', 'diag'].includes(String(expected.name))) {
            return reply.code(400).send({ error: 'bad_request' });
          }

          const document = await fastify.inject({
            method: 'GET',
            url: `/api/tasks/${id}/doc/${expected.name}`,
            headers: request.headers,
          });

          if (document.statusCode !== 200 || factorySnapshotHash(document.json().text) !== expected.hash) {
            return reply.code(409).send({
              error: 'state_changed',
              message: 'Основание решения изменилось; прочитайте его заново.',
            });
          }
        }
        if (body?.expectedLaunch !== undefined) {
          const options = await fastify.inject({
            method: 'GET',
            url: `/api/tasks/${id}/launch-options?${new URLSearchParams({
              profile: String(body.profile || ''),
              ...(body.source !== undefined ? { source: String(body.source) } : {}),
            })}`,
            headers: request.headers,
          });

          if (options.statusCode !== 200 || factorySnapshotHash(options.json()) !== body.expectedLaunch) {
            return reply.code(409).send({
              error: 'state_changed',
              message: 'Варианты запуска изменились; выберите заново.',
            });
          }
        }

        return handler.call(this, request, reply);
      });

      if (!factoryAdmission || route.url === '/api/tasks/:id/stop'
        || route.url.startsWith('/api/tasks/:id/arbiter-conversations')) {
        return operation();
      }

      try {
        return await factoryAdmission.run(id, operation);
      } catch (error) {
        if (error instanceof FactoryLaunchAdmissionError) {
          return reply.code(error.status).send({ error: error.code });
        }

        throw error;
      }
    };
  });

  const hasRouteProjectionIdentity = (registry: Registry | null | undefined) => (
    typeof factoryState.hasRouteProjectionIdentity === 'function'
      ? factoryState.hasRouteProjectionIdentity(registry)
      : Boolean(registry?.CATALOG_PROTOCOL === 'route-v2'
        && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(registry.PROFILE || '')
        && /^[a-z0-9][a-z0-9_-]{0,40}$/.test(registry.ROUTE || '')
        && /^a_[a-f0-9]{32}$/.test(registry.ATTEMPT_ID || '')
        && /^[a-f0-9]{64}$/.test(registry.ROUTE_HASH || ''))
  );

  // Заголовок нужен списку конвейеров независимо от трекера. Каждый route-запуск
  // уже имеет валидный тикет в server-owned хранилище, поэтому ручные задачи без
  // Bitrix не должны навсегда оставаться с «загрузка названия…». Полный description
  // в список не кладём: один тикет может занимать до 256 КиБ.
  const storedTicketTitle = async (task: unknown) => {
    const id = String(task ?? '');
    if (!/^[1-9][0-9]{0,18}$/.test(id) || !config.ticketsDir) return null;
    try {
      const file = path.join(config.ticketsDir, `t${id}.ticket.json`);
      const ticket = validateTicket(JSON.parse(await fs.readFile(file, 'utf8')), id);
      return ticket.title;
    } catch {
      // У исторического реестра тикета может не быть. Это не делает сам реестр
      // нечитаемым: UI по-прежнему попробует получить название из Bitrix.
      return null;
    }
  };

  // Historical registry files remain readable, but never reach an executable, a
  // lifecycle script or a writer. Every mutation calls this guard first.
  const managedRegistry = async (id: string, reply: RejectionReply) => {
    let registry: Registry;
    try { ({ registry } = await factoryState.readRegistry(id)); }
    catch (err) {
      if (registryIsMissing(err)) {
        reply.code(404).send({ error: 'not_found', message: 'Прогон задачи не найден.' });
      } else {
        reply.code(409).send({
          error: 'attempt_integrity_failed',
          message: 'Реестр прогона недоступен; lifecycle mutation запрещена.',
        });
      }
      return null;
    }
    if (!hasRouteProjectionIdentity(registry)) {
      reply.code(409).send({
        error: 'legacy_task_read_only',
        message: 'Старый реестр доступен только для просмотра и не может быть запущен или продолжен.',
      });
      return null;
    }
    if (typeof factoryState.readTrustedAttempt !== 'function') {
      reply.code(409).send({
        error: 'attempt_integrity_failed',
        message: 'Trusted control ledger недоступен; lifecycle mutation запрещена.',
      });
      return null;
    }
    try {
      const trusted = await factoryState.readTrustedAttempt(id, registry);
      // Поле подтверждено ledger-reader, но его исторический тип ещё допускает отсутствие.
      if (typeof trusted.profile !== 'string') {
        throw new Error('trusted attempt не содержит профиль');
      }
      return { registry, trusted: { ...trusted, profile: trusted.profile } };
    } catch (err) {
      reply.code(409).send({
        error: 'attempt_integrity_failed',
        message: `Проекция прогона не совпадает с trusted control ledger: ${errorMessage(err)}`,
      });
      return null;
    }
  };

  /**
   * Движок мог записать решение до убийства по сроку и не успеть закрыть lifecycle-сессию.
   * Свежий trusted снимок подтверждает сдвиг курсора; без него запрещены resume и повтор команды.
   */
  async function reconcileRouteDecisionTimeout(
    id: string,
    before: TrustedRouteAttempt,
    { kind, node }: RouteDecisionTarget,
    reply: RejectionReply,
  ): Promise<boolean> {
    const timeoutMs = config.decisionTimeoutMs ?? ROUTE_DECISION_TIMEOUT_MS;
    let after: TrustedRouteAttempt | null = null;

    try {
      after = await factoryState.readTrustedAttempt(id);
    } catch {
      // Повреждение ledger или свежего реестра не позволяет подтвердить запись решения.
    }

    const sequenceAdvanced = before.stageIdentity && after?.stageIdentity
      && after.stageIdentity.sequence > before.stageIdentity.sequence;
    const cursor = after?.cursor;
    const recorded = after?.attempt === before.attempt && after?.profile === before.profile
      && sequenceAdvanced && cursor && (kind === 'goto'
        ? cursor.node === node && cursor.state === 'ready'
        : !(cursor.node === node && ['ready', 'paused'].includes(cursor.state)));

    if (!recorded) {
      reply.code(504).send({
        error: 'engine_timeout',
        message: `Движок не уложился за ${timeoutMs / 1000} с, `
          + 'решение в журнале не найдено — обнови карточку и повтори.',
      });

      return false;
    }

    fastify.log.warn(
      {
        task: id,
        timeoutMs,
        decision: kind,
        node,
      },
      'Движок не уложился в срок; решение подтверждено журналом, запускается обычное продолжение.',
    );

    return true;
  }

  // Перед удалением проверяем проекцию окружения и показанный человеку порт.
  // Владельца стенда и пути берём только из закреплённого контракта попытки.
  const managedLifecycle = async (id: string, reply: FastifyReply, expectedFePort?: unknown) => {
    const managed = await managedRegistry(id, reply);
    if (!managed) return null;
    const env = await factoryState.readEnv(id);

    // Подъём, упавший до записи t<номер>.env, оставляет проекцию ПУСТОЙ — сверять с
    // контрактом нечего. Отказ здесь запирал ровно тот случай, ради которого сделаны
    // «перезапустить стенд» и «закрыть задачу»: половинчатую песочницу не убирал ни один
    // путь интерфейса. Пути сноса и решение о нём берутся из trusted-контракта, а не из
    // env, поэтому пустую проекцию пропускаем; непустая проверяется как раньше.
    const envProjected = Object.keys(env || {}).length > 0;

    try {
      if (typeof factoryState.verifyTrustedEnvironment !== 'function') {
        throw new Error('trusted environment verifier недоступен');
      }
      if (envProjected) {
        factoryState.verifyTrustedEnvironment(managed.trusted, env);
      }
    } catch (err) {
      reply.code(409).send({
        error: 'attempt_integrity_failed',
        message: `Env прогона не совпадает с immutable profile contract: ${errorMessage(err)}`,
      });
      return null;
    }

    if (expectedFePort !== undefined && expectedFePort !== (env.FE_PORT || '')) {
      reply.code(409).send({
        error: 'sandbox_changed',
        message: 'Порт стенда изменился. Обновите карточку перед подтверждением.',
      });

      return null;
    }

    const sandbox = {
      kind: 'generic',
      workspaceMode: managed.trusted.workspaceMode,
      repos: managed.trusted.repositories.map((repo) => ({
        name: repo.name,
        path: repo.workspace,
        branch: repo.branch,
      })),
    };
    return { ...managed, env, sandbox };
  };

  const sourceIndex = config.factoryTaskSourcesPath
    ? new FactoryTaskSources(config.factoryTaskSourcesPath) : null;

  // Список всех задач с картой статусов этапов.
  fastify.get<FactoryRoute>('/api/tasks', async (request, reply) => {
    if (darwinBundled && request.query.updateOwnership === '1') {
      const localSession = request.authKind === 'session' && isLocalRequest(request);

      if (request.authKind !== 'cli' && !localSession) {
        return reply.code(403).send({ error: 'cli_token_required' });
      }

      return factoryState.readTaskOwnership(ownershipPaths, () => {
        const writers = factoryAdmission?.snapshot();

        return {
          generation: ownershipGeneration + (writers?.generation ?? 0),
          tasks: [...new Set([
            ...taskLaunchTails.keys(), ...taskLaunchPending.keys(), ...(writers?.tasks ?? []),
          ])].sort(),
        };
      });
    }

    const tasks = await factoryState.listTasks();
    const extended = request.query.sources === '1';
    let sourceRecords: Awaited<ReturnType<FactoryTaskSources['read']>>['entries'] = {};

    if (extended && sourceIndex) {
      try {
        sourceRecords = (await sourceIndex.read()).entries;
      } catch (error) {
        request.log.error({ err: error }, 'Не удалось прочитать источники конвейера');
      }
    }

    const titledTasks = await Promise.all(tasks.map(async (task) => {
      let source: TaskSourceId | undefined;

      if (extended && sourceRecords[String(task.task)]) {
        try {
          source = FactoryTaskSources.verified(sourceRecords[String(task.task)],
            await factoryState.readTrustedTicketProof(task.task));
        } catch {
          source = undefined;
        }
      }

      return {
        ...task,
        title: await storedTicketTitle(task.task),
        ...(source ? { source } : {}),
        // Пока идёт разбор, задача снаружи выглядит вставшей: тот же затык, та же кнопка.
        // Без этого признака человек берётся за неё руками параллельно с арбитром.
        arbitrating: arbiterLive?.read(task.task) || null,
      };
    }));
    // Порог молчания едет вместе со списком: «этот ход завис» обязаны считать одинаково
    // чип в навигации, оповещение и карточка задачи, а хранится он в настройках.
    return {
      tasks: titledTasks,
      ...(extended ? { sourcesVersion: 1 } : {}),
      silenceWindow: Math.max(0, Number(prefs.read().runSilenceWindow) || 0)
    };
  });

  // Компактная сводка конвейера для виджета главного экрана: только счётчики.
  // Текст задач не покидает сервер; виджет опрашивает сводку редко и по событиям.
  fastify.get<FactoryRoute>('/api/factory/widget-summary', async () => {
    const counters = factoryWidgetCounters(await factoryState.listTasks());

    return { ...counters, at: new Date().toISOString() };
  });

  // Деталь одной задачи: реестр + карта этапов + таймлайн.
  fastify.get<FactoryRoute>('/api/tasks/:id', async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');
    if (!id) return reply.code(400).send({ error: 'bad_task_id' });
    try {
      return await factoryState.getTaskDetail(id);
    } catch (err) {
      return reply.code(404).send({ error: 'not_found', message: errorMessage(err) });
    }
  });

  fastify.get<FactoryRoute>('/api/tasks/:id/mobile-state', async (request, reply) => {
    const id = request.params.id || '';

    if (!/^[1-9][0-9]{0,18}$/.test(id || '')) {
      return reply.code(400).send({ error: 'bad_task_id' });
    }

    const managed = await managedRegistry(id, reply);

    if (!managed) {
      return reply;
    }

    return {
      identity: factoryMobileIdentity(managed.trusted, managed.registry),
      running: factoryState.isDaemonAlive(managed.registry.ORCH_PID, id),
    };
  });

  fastify.get<FactoryRoute>('/api/tasks/:id/prelude-state', async (request, reply) => {
    const id = request.params.id || '';

    if (!/^[1-9][0-9]{0,18}$/u.test(id)) {
      return reply.code(400).send({ error: 'bad_task_id' });
    }

    const managed = await managedRegistry(id, reply);

    if (!managed) {
      return reply;
    }

    return {
      identity: factoryPreludeIdentity(managed.trusted, managed.registry),
      attempt: managed.trusted.attempt,
      profile: managed.trusted.profile,
      terminal: managed.trusted.terminal ?? null,
      running: factoryState.isDaemonAlive(managed.registry.ORCH_PID, id),
    };
  });

  // Документ этапа — человеку у ворот: план (утверждение), разведнота, диагноз,
  // шип-инструкция, отчёт браузерной проверки. Без него решение по воротам слепое.
  // `audit` — досье к приёмке, `review` — отчёт независимого ревью: второй
  // писался с первого дня, но в этом списке его не было, то есть открыть его
  // было нечем ни на одном узле.
  const STAGE_DOCS: Record<string, string> = {
    plan: 'plan.md',
    recon: 'recon.md',
    diag: 'diag.md',
    ship: 'ship.md',
    report: 'report.md',
    audit: 'audit.md',
    review: 'review.md',
  };
  /**
   * Файл отчёта исполнителя. У обычного маршрута — прежний `t<id>.report.md`. В режиме
   * «цикл» отчёт свой на каждый визит исполнителя, и движок называет в реестре последний
   * сданный (`LOOP_REPORT`): его и читают ворота приёмки. Общий `report.md` в цикле —
   * чужой, от прошлой попытки или маршрута, поэтому показать его вместо отчёта цикла
   * нельзя: нет сданного отчёта — пустой текст. Реестр без `LOOP_REPORT` писал движок
   * до пофайловых визитов — тогда отчёт круга `LOOP_ROUND`.
   */
  async function reportDocFile(dir: string, id: string): Promise<string | null> {
    let registry: Record<string, string> = {};
    try {
      registry = parsePipeline(await fs.readFile(path.join(dir, `t${id}.pipeline`), 'utf8'));
    } catch {
      return `t${id}.report.md`;
    }
    if (registry.LOOP_MODE !== '1') return `t${id}.report.md`;
    if (Object.hasOwn(registry, 'LOOP_REPORT')) {
      const named = registry.LOOP_REPORT || '';
      const valid = new RegExp(`^t${id}\\.report\\.r\\d{1,3}(?:\\.v\\d{1,4})?\\.md$`);
      return valid.test(named) ? named : null;
    }
    const round = registry.LOOP_ROUND || '';
    return /^\d{1,3}$/.test(round) ? `t${id}.report.r${round}.md` : null;
  }

  fastify.get<FactoryRoute>('/api/tasks/:id/doc/:name', async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');
    const name = String(request.params.name);
    const file = STAGE_DOCS[name];
    if (!id || !file) return reply.code(400).send({ error: 'bad_doc' });
    try {
      const dir = await factoryState.taskStateDir(id);
      const target = name === 'report' ? await reportDocFile(dir, id) : `t${id}.${file}`;
      if (!target) return { text: '' };
      return { text: await fs.readFile(path.join(dir, target), 'utf8') };
    } catch { return { text: '' }; }
  });

  // Список на приёмке читает exact immutable источники, а не устаревающий tN.deferred.md.
  // Ошибка чтения видима клиенту и не становится законным пустым списком.
  fastify.get<FactoryRoute>('/api/tasks/:id/findings', async (request, reply) => {
    const id = request.params.id || '';

    if (!/^[1-9][0-9]{0,18}$/.test(id)) {
      return reply.code(400).send({ error: 'bad_task' });
    }

    const managed = await managedRegistry(id, reply);

    if (!managed) {
      return reply;
    }

    const { trusted } = managed;

    if (request.query.profile !== trusted.profile || request.query.attempt !== trusted.attempt) {
      return reply.code(409).send({
        error: 'attempt_changed',
        message: 'Попытка изменилась — обнови карточку.',
      });
    }

    const exported = await runRouteEngine(config, routeFindingsArgs(config, {
      task: id,
      profile: trusted.profile,
      attempt: trusted.attempt,
    }));

    if (!exported.ok) {
      return reply.code(409).send({ error: 'findings_unavailable', message: exported.message });
    }

    try {
      const value = JSON.parse(exported.stdout);

      if (value.taskId !== id || value.profile !== trusted.profile || value.attemptId !== trusted.attempt
          || !Array.isArray(value.findings?.deferred)) {
        throw new Error('Движок вернул список другой попытки или неверную форму.');
      }

      return value;
    } catch (error) {
      return reply.code(409).send({ error: 'findings_unavailable', message: errorMessage(error) });
    }
  });

  // Воркдиры задачи — для кнопки «Открыть в VS Code». Исторический BE/FE env здесь
  // можно только прочитать; actionable пути (чат/lifecycle) требуют generic REPO_*.
  fastify.get<FactoryRoute>('/api/tasks/:id/workspace', async (request) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');
    const env = id ? await factoryState.readEnv(id) : {};
    const parsed = parseSandboxRepositories(env, { allowLegacy: true });
    return { repos: parsed.repos, workspaceMode: parsed.workspaceMode, readOnly: parsed.kind === 'legacy' };
  });

  // Диф задачи (несохранённые изменения всех worktree) — для приёмки.
  fastify.get<FactoryRoute>('/api/tasks/:id/diff', async (request) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');
    const env = id ? await factoryState.readEnv(id) : {};
    const repos: Array<Record<string, unknown>> = [];
    for (const repo of parseSandboxRepositories(env, { allowLegacy: true }).repos) {
      try { repos.push({ ...repo, ...(await taskDiff(repo.path)) }); }
      catch (e) { repos.push({ ...repo, error: errorMessage(e), stat: '', files: [] }); }
    }
    return { repos };
  });

  // Глобальный каталог стадий (enum) — для будущего редактора профилей.
  fastify.get<FactoryRoute>('/api/factory/stages', async () => ({ kinds: StageKind, stages: STAGES }));

  // Установленные исполнители (адаптеры движка) — для формы запуска и модалки этапа.
  fastify.get<FactoryRoute>('/api/factory/runners', async () => ({
    runners: await listInstalledRunners(config),
  }));

  // Правило GrigDesk: isolated-конвейер стартует со свежего кода (worktree задачи
  // создаётся от ветки origin после fetch). Безопасно: ff-only и только чистый master;
  // сбой обновления запуск не блокирует — фиксируется в ответе. Идущий fetch триажа
  // по тому же каталогу запуск ждёт, а не дублирует (lib/gitRefresh.ts).
  async function maybeRefreshRepos(id: string, profile: string) {
    if (!prefs?.read().gitRefreshBeforeRun) return null;
    try {
      const triageProfile = await loadTriageProfile(config, profile);
      const gitRefresh = await refreshRepos(triageProfile.repos);
      fastify.log.info({ task: id, gitRefresh }, 'репозитории обновлены перед конвейером');
      return gitRefresh;
    } catch (e) {
      fastify.log.warn(
        { task: id, err: errorMessage(e) },
        'обновление репозиториев перед конвейером не удалось',
      );
      return null;
    }
  }

  // Ссылка на задачу в трекере — обязательное поле immutable ticket (движок требует http(s) URL).
  // Адрес даёт сам драйвер: ядро не строит URL по правилам конкретного поставщика.
  async function taskSourceUrl(id: string, sourceTracker = tracker) {
    if (!sourceTracker?.sourceUrl) {
      return '';
    }

    try {
      return await sourceTracker.sourceUrl(id);
    } catch (e) {
      fastify.log.warn({ task: id, err: errorMessage(e) }, 'ссылка на задачу для тикета не получена');
      return '';
    }
  }

  // Контекст, которого нет в описании задачи: локальные уточнения человека и арбитра
  // (в трекер их НЕ публикуем — заказчик видит комментарии) и несистемные комментарии
  // из трекера. Без них конвейер стартует слепее триажа и переспрашивает отвеченное.
  // Уточнения режутся тем же пределом, что и в промпте триажа: описание тикета
  // вмещает на порядок больше, а разный объём у двух читателей — разная постановка.
  //
  // Возвращаемое предупреждение уезжает в ответ запуска: секции — не только подарок
  // агенту, по ним видно, чем запуск стартовал слепым.
  async function ticketSections(id: string, {
    profile = null, title = '', description = '', sourceTracker = tracker, source,
  }: {
    sourceTracker?: TrackerPort | null;
    source?: TaskSourceId;
    profile?: string | null;
    title?: string;
    description?: string;
  } = {}): Promise<{ sections: Array<{ title: string; text: string }>; warnings: string[] }> {
    const sections: Array<{ title: string; text: string }> = [];
    const warnings: string[] = [];
    const clarify = await analyzer.readClarifications(id, { source });
    if (clarify) {
      sections.push({
        title: '[Внутренние уточнения триажа — учитывай автора каждой записи; пометки «[приложено фото: /путь]» открывай инструментом Read]',
        text: clarify.slice(0, CAP_CLARIFICATIONS),
      });
    }

    const open = await analyzer.readOpenQuestions(id, { source });
    if (open) {
      const lines: string[] = [];
      if (open.questions.length) {
        lines.push('Открытые вопросы триажа:');
        open.questions.forEach((q: string, i: number) => lines.push(`${i + 1}. ${q}`));
      }
      if (open.unknowns.length) {
        if (lines.length) lines.push('');
        lines.push('Технические неизвестные (проверить по коду при планировании):');
        open.unknowns.forEach((u: string, i: number) => lines.push(`${i + 1}. ${u}`));
      }
      // Заголовок не зависит от маршрута: у лёгких маршрутов плана нет, и прежнее «отвечай
      // секцией плана» оставляло вопрос без хозяина — исполнитель закрывал его своей догадкой.
      sections.push({
        title: '[Открытые вопросы триажа — начинай с них. С планом — отвечай его первой секцией '
          + '«## Открытые решения». Без плана первый этап отвечает правилом продукта, кодом или '
          + 'историей с доказательством либо завершает этап вопросом человеку; пример из критериев '
          + 'приёмки ответом не считается. Закрытые уточнения выше снимают вопрос]',
        text: lines.join('\n').slice(0, 4000),
      });
    }
    // Комментарии трекера — единственный канал, которым ответ человека на вопросы PLAN
    // доходит до агента нового запуска, поэтому пустая секция обязана быть видимой.
    // Прежде три ветки молчали: трекер не выбран, comments=false и «драйвер вернул
    // пусто» — тикет без комментариев выглядел как задача без комментариев. Источник
    // читается из адресного контекста фасада без сетевого вызова.
    const commentsSource = sourceTracker?.captureContext?.().trackerId ?? null;

    if (!sourceTracker) {
      fastify.log.info(
        {
          task: id,
          source: commentsSource,
          reason: 'no_tracker',
        },
        'секция комментариев тикета пуста: трекер задачи не выбран',
      );
    } else if (sourceTracker.capabilities?.()?.comments === false) {
      fastify.log.info(
        {
          task: id,
          source: commentsSource,
          reason: 'comments_unsupported',
        },
        'секция комментариев тикета пуста: драйвер не поддерживает комментарии',
      );
    } else {
      try {
        const page = await sourceTracker.taskPageData(id) as { comments?: unknown };
        const comments = (page.comments || []) as Array<{
          isSystem?: unknown;
          text?: unknown;
          author?: unknown;
          time?: unknown;
        }>;
        const kept = comments.filter((c) => !c.isSystem && c.text);
        const comm = kept
          .map((c) => `— ${c.author}${c.time ? ` (${c.time})` : ''}: ${c.text}`)
          .join('\n');

        if (comm) {
          sections.push({ title: '[Комментарии к задаче из трекера]', text: comm });
        } else {
          fastify.log.info(
            {
              task: id,
              source: commentsSource,
              comments: comments.length,
              kept: 0,
              reason: comments.length ? 'all_filtered' : 'empty',
            },
            'секция комментариев тикета пуста: драйвер не вернул ни одного текста',
          );
        }
      } catch (e) {
        const reason = errorMessage(e);

        fastify.log.warn(
          {
            task: id,
            source: commentsSource,
            err: reason,
          },
          'комментарии для тикета не получены — конвейер стартует без них',
        );
        warnings.push(`комментарии из трекера не получены, агент их не увидит: ${reason}`);
      }
    }

    // Переписка по телеграм-ссылкам из постановки. Ищем её во ВСЁМ, что уже
    // собрано (заголовок, описание, уточнения, комментарии): ссылку на обсуждение
    // чаще вписывают комментарием в трекере, чем в описание. Дубли схлопывает
    // разбор текста, поэтому одна ссылка в двух местах даст один блок.
    //
    // Проект = профиль прогона: чат, привязанный к соседнему проекту, агенту не
    // показывается — иначе ссылка в описании вытягивала бы чужую переписку.
    // Ссылка на декоратор ленивая: модуль telegram регистрируется позже нас,
    // а выключенный плагин и любой сбой отдают пустоту (см. modules/telegram).
    if (typeof fastify.telegramDiscussion === 'function') {
      const source = [title, description, ...sections.map((s) => s.text)].filter(Boolean).join('\n');
      // Объём ограничен ЗДЕСЬ, а не подрезкой при сборке тикета: секции идут
      // в хвост описания, а `fitDescription` режет с конца — обсуждение
      // обрезалось бы первым и молча.
      const view = await fastify.telegramDiscussion(source, {
        project: profile,
      }) as { text?: string } | null;
      if (view?.text) {
        sections.push({ title: DISCUSSION_SECTION_TITLE, text: view.text });
      }
    }

    return { sections, warnings };
  }

  /**
   * Рекомендация маршрута с учётом ответов человека.
   *
   * Глубину политика считает в момент триажа, когда вопросы ещё открыты, и записывает
   * в файл оценки. Человек отвечает уже после — и форма запуска продолжала показывать
   * маршрут «с открытыми вопросами», хотя открытых не осталось. Пересчёт идёт ЗДЕСЬ и
   * только для показа и старта: файл оценки — снимок своего захода, и переписывать его
   * ответами нельзя. Отвечать нечем (ответов нет, профиль или каталог недоступны) —
   * возвращаем null, и форма берёт то, что записал триаж.
   */
  async function liveRouteDecision(
    id: string, profile: string, analysis: any, catalog: any, source?: TaskSourceId,
  ) {
    if (!analysis || typeof analyzer?.answeredQuestions !== 'function') {
      return null;
    }

    let answered;

    try {
      answered = await analyzer.answeredQuestions(id, { source });
    } catch {
      return null;
    }
    const questions = (Array.isArray(analysis.questions) ? analysis.questions : [])
      .filter((question: { id?: string; text?: string }) => (
        question?.id
        && !answered.ids.has(question.id)
        && !answered.keys.has(questionKey(question.text))
      ));
    if (questions.length === (analysis.questions?.length || 0)) {
      return null;
    }

    const triageProfile = await loadTriageProfile(config, profile).catch(() => null);
    const decision = resolveRoute({
      ...analysis,
      questions,
      // Признак «нужно уточнение» держится ровно до последнего открытого вопроса.
      needs_clarification: analysis.needs_clarification === true && questions.length > 0,
    }, { routeMap: triageProfile?.routeMap || '', routes: catalog?.routes || [] });

    return decision.route ? decision : null;
  }

  /**
   * Продолжить route-прогон после ворот, возврата или падения.
   *
   * Само решение (gate/goto) уже записано в журнал попытки, поэтому провал ЗАПУСКА
   * продолжения — не отказ операции, а состояние «записано, но не поехало»: его
   * возвращаем полем, чтобы человек нажал «Продолжить», а не гадал.
   *
   * Регистрации юнита мало: движок держит весь fail-closed преflight (pins, контракт
   * профиля, тикет) в первых секундах и выходит кодом 75/78, а `systemd-run` к тому
   * моменту давно вернул 0. Поэтому запуск ПОДТВЕРЖДАЕМ и причину берём из журнала
   * этапов — только то, что дописано после нашего запуска, без чужих строк.
   *
   * Стенд задачи поднимаем ДО движка: после перезагрузки машины процессов стенда нет,
   * а движок на resume их только проверяет и выходит кодом 73. Владелец стенда берётся
   * из закреплённой попытки — общий стенд GrigDesk не запускает.
   */
  async function launchRouteAttempt(id: string, {
    profile, attempt, why, standOwnership, runnerHandoffHead,
  }: {
    profile: string;
    attempt: string;
    why: string;
    standOwnership: string;
    runnerHandoffHead?: string;
  }) {
    if (!runnerHandoffHead) await discardRunnerHandoff(config.factoryControlDir, id);

    const stand = await restoreTaskStand(config, {
      profile,
      task: id,
      attempt,
      standOwnership,
    });

    if (!stand.ok) {
      const failure: RouteFailure = {
        error: stand.tool ? 'macos_engine_dependency_missing' : 'stand_unavailable',
        message: stand.message,
        ...(stand.tool ? { tool: stand.tool } : {}),
      };

      fastify.log.warn(
        { task: id, err: stand.message },
        `route resume ${why}: стенд не поднялся — прогон стоит`,
      );

      return {
        ok: false,
        message: stand.message,
        failure,
      };
    }
    if (stand.outcome === 'started') {
      fastify.log.info({ task: id }, `route resume ${why}: стенд задачи был остановлен — поднят заново`);
    }

    const stagesLog = path.join(config.stateDir, 'logs', `t${id}.stages.log`);

    /**
     * Один цикл «запуск движка + подтверждение поднятия». Отдельной функцией:
     * при несовместимости закреплённой поставки с фактическим раннером цикл
     * выполняется второй раз уже на перепривязанном рантайме, и метка журнала
     * stages.log для повтора берётся заново — первый запуск дописал туда свой отказ.
     */
    const launchOnce = async (): ReturnType<typeof spawnRouteEngine> => {
      const from = await logLength(stagesLog);
      const launch = await spawnRouteEngine(config, {
        task: id,
        args: routeResumeArgs(config, { task: id, profile, attempt }),
        runnerHandoffHead,
        extraEnv: stageAutoCompactEnv(prefs?.read()),
      });

      if (!launch.ok) {
        fastify.log.warn(
          { task: id, err: launch.message },
          `route resume ${why} не запустился — продолжить вручную`,
        );

        return launch;
      }

      const confirmed = await confirmRouteResume({
        attempt,
        identity: async () => {
          try {
            const { registry } = await factoryState.readRegistry(id);

            return {
              attempt: registry.ATTEMPT_ID || '',
              alive: factoryState.isDaemonAlive(registry.ORCH_PID, id),
            };
          } catch {
            return null;
          }
        },
        // Без systemd быстрый выход уже поймал сам spawn (он ждёт код 3 секунды),
        // поэтому здесь остаётся только финальная проверка identity.
        unitAlive: launch.unit ? async () => (await routeUnitState(id)) !== 'exited' : async () => true,
        reason: () => readLogSince(stagesLog, from),
      });

      if (!confirmed.ok) {
        // Короткий Go resume может завершить маршрут внутри окна запуска.
        // Успех подтверждает terminal ledger той же попытки.
        if (config.factoryEngineProtocol === 'go-v1' && confirmed.outcome === 'exited') {
          const terminal = await factoryState.readTrustedAttempt(id).catch(() => null);

          if (terminal?.attempt === attempt
            && terminal.terminal === 'completed' && terminal.cursor?.stop === 'done') {
            return { ...launch, ok: true };
          }
        }

        const failure = routeFailure(confirmed.message);

        fastify.log.warn(
          { task: id, outcome: confirmed.outcome, err: confirmed.message },
          `route resume ${why} не поднялся — прогон стоит`,
        );

        return {
          ...launch,
          ok: false,
          message: failure?.message || confirmed.message,
          failure,
        };
      }

      return { ...launch, ok: true };
    };

    let resumed = await launchOnce();

    // Несовместимость закреплённого рантайма с фактической поставкой исполнителя
    // лечится сменой закрепления, а не человеком: движок сам сообщил об этом кодом
    // runner_preflight_incompatible (маркер раннера), попытка сохраняет курсор,
    // каталог и ворота, а повторный запуск свободно закрепляет текущую поставку
    // сервера. Ровно одна перепривязка на нажатие: если несовместима и текущая
    // поставка, отказ уходит человеку как обычно.
    if (!resumed.ok && resumed.failure?.error === 'runner_preflight_incompatible') {
      let migrated = false;

      try {
        const unpinned = await unpinFactoryRuntimeAttempt({
          controlRoot: config.factoryControlDir,
          stateRoot: config.stateDir,
          profileRoot: config.profilesDir,
          cacheDir: config.runtime?.cacheDir
            ?? dataPath(config.dataHome ?? runtimeConfig.dataHome, 'serverRuntime'),
          task: id,
          attempt,
          profile,
        });

        migrated = unpinned.unpinned;
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === 'factory_runtime_pin_migration_pending') {
          const failure = runtimeLaunchFailure(error);

          return {
            ...resumed,
            failure,
            message: failure.message,
          };
        }

        fastify.log.warn(
          { task: id, err: (error as Error).message },
          'route resume: перепривязка рантайма попытки не выполнена',
        );
      }

      if (migrated) {
        const runnersList = resumed.failure.runners ?? [];

        fastify.log.warn(
          { task: id, runners: runnersList },
          `route resume ${why}: закрепление рантайма снято, повтор на текущей поставке`
            + ` (несовместимы исполнители: ${runnersList.join(', ')})`,
        );

        resumed = await launchOnce();
      }
    }

    return resumed;
  }

  /**
   * Общий side-effect-free preflight ручного запуска и enqueue. Он ничего не пишет,
   * не обновляет git, не резервирует слот и не создаёт attempt. Queue-вариант собирает
   * только базовый тикет: уточнения/комментарии/Telegram намеренно перечитываются при dispatch.
   */
  async function preflightRoutePipeline(id: string, {
    profile, route, title, description, acceptanceCriteria, sourceUrl, source, reuseTicket = false,
    runnerPrimary = '', expectedCatalogHash = '',
    deliveryTargets = [], instrumentationFiles = [], diagnosisKind = '', diagnosisSignal = '',
  }: LaunchOptions = {}, { dynamicSections = true }: {
    dynamicSections?: boolean;
  } = {}): Promise<PreflightResult> {
    const requestedSource = taskSource(source);
    let launchSource: TaskSourceId | undefined;
    let sourceContext: TrackerContext | undefined;
    let sourceTracker = tracker;

    if (reuseTicket) {
      if (sourceIndex) {
        const records = await sourceIndex.read();

        try {
          launchSource = FactoryTaskSources.verified(records.entries[id],
            await factoryState.readTrustedTicketProof(id));
        } catch {
          // Неизвестное происхождение старого тикета не подтверждается текущей доской.
        }
      }

      if (requestedSource !== undefined && requestedSource !== launchSource) {
        return { ok: false, result: { status: 409, body: { error: 'task_source_mismatch' } } };
      }
    } else {
      const target = await resolveTaskTarget(config, tracker as TrackerFacade | undefined, id, {
        source: requestedSource,
      });

      launchSource = target.source;
      sourceContext = target.context;
      sourceTracker = target.tracker || tracker;
    }

    const wanted = String(route || 'feature');
    const expected = String(expectedCatalogHash || '');
    if (expected && !/^[a-f0-9]{64}$/.test(expected)) {
      return {
        ok: false,
        result: { status: 400, body: { error: 'bad_launch_payload', message: 'expectedCatalogHash должен быть sha256' } },
      };
    }
    const catalog = await factoryState.catalog(profile);
    if (!catalog || profile === undefined) {
      return {
        ok: false,
        result: {
          status: 409,
          body: { error: 'no_catalog', message: 'каталог маршрутов профиля не опубликован или повреждён' },
        },
      };
    }
    if (!catalog.routes.includes(wanted)) {
      return {
        ok: false,
        result: {
          status: 409,
          body: { error: 'route_not_published', message: `маршрут ${wanted} отсутствует в опубликованном каталоге` },
        },
      };
    }
    if (expected && catalog.catalogHash !== expected) {
      return {
        ok: false,
        result: {
          status: 409,
          body: { error: 'catalog_changed', message: 'опубликованный каталог изменился после открытия формы' },
        },
      };
    }
    const pinnedCatalogHash = expected || catalog.catalogHash;
    const check = await runRouteEngine(config, routeCheckArgs(config, {
      profile,
      route: wanted,
      expectedCatalogHash: pinnedCatalogHash,
    }));

    if (!check.ok) {
      const failure = check.failure;
      const typed = failure?.error === 'catalog_changed' || failure?.error === 'unsupported_macos_profile'
        || failure?.error === 'macos_shared_restore_hook_required'
        || failure?.error === 'macos_engine_dependency_missing';

      return {
        ok: false,
        result: {
          status: 409,
          body: typed
            ? {
              error: failure.error,
              message: failure.message,
              ...(failure.tool ? { tool: failure.tool } : {}),
            }
            : { error: 'route_check_failed', message: check.message || 'профиль или маршрут не приняты движком' },
        },
      };
    }
    const deliveryMode = /\bdelivery=(publish|disabled)\b/.exec(check.stdout)?.[1] || null;
    const instrumentationMode = /\binstrumentation=(explicit|derived|disabled)\b/
      .exec(check.stdout)?.[1] || null;
    if (!deliveryMode || !instrumentationMode) {
      return {
        ok: false,
        result: {
          status: 409,
          body: { error: 'route_check_failed', message: 'движок не подтвердил launch contract маршрута' },
        },
      };
    }
    const catalogDelivery = catalog.routeOptions?.[wanted]?.deliveryMode;
    const catalogInstrumentation = catalog.routeOptions?.[wanted]?.instrumentationMode;
    if (!catalogDelivery || !catalogInstrumentation
        || catalogDelivery !== deliveryMode || catalogInstrumentation !== instrumentationMode) {
      return {
        ok: false,
        result: {
          status: 409,
          body: { error: 'route_check_failed', message: 'опубликованный маршрут и engine check расходятся по launch contract' },
        },
      };
    }

    let launchProfile;
    try {
      launchProfile = await loadFactoryLaunchProfile(config, profile, id);
    } catch (e) {
      return {
        ok: false,
        result: {
          status: 409,
          body: {
            error: 'launch_contract_unavailable',
            message: e instanceof FactoryLaunchContractError
              ? errorMessage(e)
              : 'profile launch contract недоступен',
          },
        },
      };
    }
    let launchInputs;
    try {
      launchInputs = normalizeFactoryLaunchInputs({
        deliveryMode,
        instrumentationMode,
        repositories: launchProfile.repositories,
        deliveryTargets,
        instrumentationFiles,
        diagnosisKind,
        diagnosisSignal,
        profileDeliveryActions: launchProfile.deliveryActions,
      });
    } catch (e) {
      if (e instanceof FactoryLaunchContractError) {
        return {
          ok: false,
          result: { status: 400, body: { error: 'bad_launch_contract', message: errorMessage(e) } },
        };
      }
      throw e;
    }

    const stored = path.join(config.ticketsDir, `t${id}.ticket.json`);
    let built;
    let ticketWarnings: string[] = [];
    if (reuseTicket) {
      // Перезапуск стенда идёт с ТОЙ ЖЕ постановкой. Пересобирать её нельзя: уточнения
      // и комментарии уже вклеены в описание, и второй проход приклеил бы их повторно.
      try {
        built = validateTicket(JSON.parse(await fs.readFile(stored, 'utf8')), id);
      } catch (e) {
        return {
          ok: false,
          result: {
            status: 409,
            body: {
              error: 'no_ticket',
              message: 'сохранённой постановки нет или она не проходит проверку'
                + ` (${errorMessage(e)}) — запусти задачу кнопкой «на конвейер»`,
            },
          },
        };
      }
    } else {
      try {
        const ticketTitle = title;
        const ticketDescription = description;
        // Порядок как в прежнем объектном литерале: ссылка читается у драйвера ДО
        // секций. Смена владельца посреди удержанного taskPageData обязана закрыться
        // 409 по sourceContext, а не превращаться в bad_ticket без ссылки.
        const ticketUrl = sourceUrl || (await taskSourceUrl(id, sourceTracker));
        const dynamic = dynamicSections
          ? await ticketSections(id, {
            profile,
            title: ticketTitle,
            description: ticketDescription,
            sourceTracker,
            source: source === undefined ? undefined : launchSource,
          })
          : { sections: [], warnings: [] as string[] };

        ticketWarnings = dynamic.warnings;
        built = buildTicket({
          task: id,
          title: ticketTitle,
          description: ticketDescription,
          acceptanceCriteria: Array.isArray(acceptanceCriteria) ? acceptanceCriteria : [],
          sourceUrl: ticketUrl,
          sections: dynamic.sections,
        });
      } catch (e) {
        if (e instanceof TicketError) {
          return {
            ok: false,
            result: { status: 400, body: { error: 'bad_ticket', message: errorMessage(e) } },
          };
        }
        throw e;
      }
    }

    return {
      ok: true,
      value: {
        profile: String(profile),
        route: wanted,
        runnerPrimary,
        catalogHash: pinnedCatalogHash,
        launchInputs,
        ticket: built,
        warnings: ticketWarnings,
        source: launchSource,
        sourceContext: !reuseTicket ? sourceContext : undefined,
        sourceTracker,
      },
    };
  }

  /**
   * Для повтора после отказа до передачи движку нужен свободный слот и отсутствие прогона.
   * Остаток control допустим только для доказанно закрытой архивной попытки другого запуска.
   */
  async function launchArtifactsAbsent(id: string, dispatchId?: string): Promise<boolean> {
    try {
      await factoryState.readRegistry(id);

      return false;
    } catch (error) {
      if (!registryIsMissing(error)) {
        return false;
      }
    }

    const taskRoot = path.join(config.factoryControlDir, 'protocol-v2', 'tasks', `t${id}`);

    for (const artifact of [path.join(config.stateDir, 'slots', `t${id}.json`), taskRoot]) {
      try {
        await fs.lstat(artifact);
      } catch (error) {
        if (registryIsMissing(error)) {
          continue;
        }

        return false;
      }

      if (artifact !== taskRoot || !dispatchId || !factoryState.readArchivedTerminal) {
        return false;
      }

      const previous = await factoryState.readArchivedTerminal(id).catch(() => null);

      if (!previous || previous.queueDispatchId === dispatchId) {
        return false;
      }
    }

    return !await pendingDarwinLaunch(id);
  }

  /**
   * Короткий запуск Go может закончить работу между опросами PID.
   * Только завершение или пауза на воротах в доверенном журнале того же
   * dispatch подтверждают старт после выхода процесса.
   */
  async function confirmedShortGoLaunch(
    id: string, registry: Registry | null, expected: Parameters<typeof startRegistryIdentity>[1],
  ): Promise<boolean> {
    if (config.factoryEngineProtocol !== 'go-v1' || registry?.ORCH_PID !== ''
      || typeof factoryState.readTrustedAttempt !== 'function') {
      return false;
    }

    const trusted = await factoryState.readTrustedAttempt(id, registry).catch(() => null);

    if (!trusted || trusted.queueDispatchId !== expected.queueDispatchId
      || trusted.profile !== expected.profile || trusted.route !== expected.route
      || trusted.catalogHash !== expected.expectedCatalogHash
      || (trusted.runnerPrimaryOverride ?? '') !== (expected.runnerPrimaryOverride ?? '')) {
      return false;
    }

    const cursor = trusted.cursor;

    return Boolean(cursor && (trusted.terminal === 'completed' && cursor.stop === 'done'
      || trusted.terminal === null && cursor.state === 'paused'
        && cursor.pauseReason === `human gate: ${cursor.node}`));
  }

  /**
   * Старт после общего preflight начинает git/slot/ticket/engine side effects.
   * Отказ подготовки до spawn допускает повтор только после сверки оставшихся артефактов.
   */
  async function startRoutePipeline(
    id: string,
    options: Parameters<typeof preflightRoutePipeline>[1] = {},
    preparedResult: PreflightResult | null = null,
  ): Promise<RouteReply> {
    const prepared = preparedResult
      || await preflightRoutePipeline(id, options, { dynamicSections: true });
    if (!prepared.ok) return prepared.result;

    const {
      profile, route: wanted, runnerPrimary, catalogHash, launchInputs, ticket: built, warnings,
    } = prepared.value;

    // Создание без старта решает только явное поле вызывающего: отсутствие = старт
    // сразу. Настройку читает веб-карточка, сервер не подмешивает её сам, чтобы
    // CLI, мобильный фасад и автозапуски не зависели от чужого prefs.
    const holdStart = options.autoStart === false;

    if (prepared.value.sourceContext) {
      prepared.value.sourceTracker?.assertContext?.(prepared.value.sourceContext);
    }

    const dispatchId = randomUUID();
    const pendingSource = prepared.value.source && sourceIndex ? {
      taskId: id,
      source: prepared.value.source,
      dispatchId,
      ticketHash: factoryTicketHash(built),
    } : null;
    const gitRefresh = await maybeRefreshRepos(id, profile);

    // Слот стенда резервируем до запуска, чтобы два provisioning не взяли один порт.
    let slot: SlotDecision = { k: null, source: 'none' };
    try {
      slot = await reserveSlot({
        factoryBin: config.factoryBin,
        stateDir: config.stateDir,
        profilesDir: config.profilesDir,
        profile,
        task: id,
      });
    } catch (e) {
      if (e instanceof SlotsFullError) {
        return { status: 409, body: { outcome: 'no_slot', message: errorMessage(e), slots: e.details } };
      }
      throw e;
    }
    const slotInfo = slot.k === null ? null : { k: slot.k, source: slot.source };

    let launch;
    try {
      const ticketFile = await writeTicketFile({ dir: config.ticketsDir, task: id, ticket: built });
      // Именно spawn — первая граница, после которой вызывающий уже не может доказать,
      // появился ли detached engine. До неё ошибки git/slot/ticket безопасно повторяемы.
      if (prepared.value.sourceContext) {
        prepared.value.sourceTracker?.assertContext?.(prepared.value.sourceContext);
      }
      if (pendingSource) {
        await sourceIndex!.put(pendingSource);
      }
      if (prepared.value.sourceContext) {
        prepared.value.sourceTracker?.assertContext?.(prepared.value.sourceContext);
      }

      const pending: { systemd: boolean | null } = { systemd: null };

      taskLaunchPending.set(id, pending);
      launch = await spawnRouteEngine(config, {
        task: id,
        args: routeStartArgs(config, {
          task: id,
          profile,
          route: wanted,
          ticketFile,
          queueDispatchId: dispatchId,
          runnerPrimary,
          expectedCatalogHash: catalogHash,
          holdStart,
          ...launchInputs,
        }),
        extraEnv: {
          ...stageAutoCompactEnv(prefs?.read()),
          ...((slot.k !== null && slot.source !== 'registry') ? { FACTORY_SB_K: String(slot.k) } : {}),
        },
      });
      pending.systemd = Boolean(launch.unit);
    } catch (err) {
      if (slot.source === 'new') releaseSlot({ stateDir: config.stateDir, task: id });
      throw err;
    }

    if (!launch.ok) {
      if (slot.source === 'new') releaseSlot({ stateDir: config.stateDir, task: id });

      if (launch.failedBeforeSpawn) {
        fastify.log.error({ task: id, reason: launch.message }, 'Отказ подготовки CLI конвейера');
      }

      const launchNotStarted = launch.failedBeforeSpawn === true
        && (slot.source === 'none' || slot.source === 'new')
        && await launchArtifactsAbsent(id, dispatchId);

      if (launch.failure?.error === 'catalog_changed') {
        return {
          status: 409,
          body: { error: 'catalog_changed', message: launch.failure.message },
        };
      }

      return {
        status: 500,
        launchNotStarted,
        body: {
          outcome: 'invalid',
          ...(launch.failure ? {
            error: launch.failure.error,
            runners: launch.failure.runners,
            ...(launch.failure.tool ? { tool: launch.failure.tool } : {}),
          } : {}),
          message: launch.message || 'прогон не запустился',
        },
      };
    }

    // Одного ORCH_PID недостаточно: движок пишет его в начальную проекцию ДО pin-а
    // attempt/route. Быстрый rc=75/78 раньше успевал выглядеть как «Запущено» — UI
    // видел живой bootstrap PID, хотя через долю секунды юнит уже умер. Подтверждаем
    // полную identity четыре последовательных опроса; это добавляет <1с штатному
    // старту и оставляет быстрый отказ видимым как отказ.
    let launchIdentity = '';
    let launchConfirmations = 0;
    const confirmDeadline = Date.now() + 10_000;

    while (Date.now() < confirmDeadline) {
      await pause(250);
      let registry: Registry | null = null;
      try { registry = (await factoryState.readRegistry(id)).registry; } catch { /* реестр ещё пишется */ }

      const identityArgs = {
        profile,
        route: wanted,
        expectedCatalogHash: catalogHash,
        queueDispatchId: dispatchId,
        runnerPrimaryOverride: runnerPrimary,
      };
      // Создание без старта не требует живого демона: движок пишет полную проекцию
      // попытки и штатно завершается, а маркер HELD_START доказывает режим захода.
      const identity = holdStart
        ? heldRegistryIdentity(registry, identityArgs)
        : startRegistryIdentity(registry, identityArgs);
      if (identity && registry && (holdStart || factoryState.isDaemonAlive(registry.ORCH_PID, id))) {
        if (identity === launchIdentity) launchConfirmations += 1;
        else { launchIdentity = identity; launchConfirmations = 1; }
      } else {
        launchIdentity = '';
        launchConfirmations = 0;
      }

      const unitExited = launchConfirmations < 4 && launch.unit && (await routeUnitState(id)) === 'exited';
      const shortLaunch = launchConfirmations < 4 && !holdStart && (unitExited || !launch.unit)
        && await confirmedShortGoLaunch(id, registry, identityArgs);

      if ((launchConfirmations >= 4 || shortLaunch) && registry) {
        await accessService({ stateDir: config.stateDir })?.sealPipeline(
          id, dispatchId, String(registry.ATTEMPT_ID),
        );

        if (pendingSource) {
          const proof = await factoryState.readTrustedTicketProof(id);

          if (!FactoryTaskSources.verified(pendingSource, proof)) {
            throw new Error('Источник запуска не совпал с trusted попыткой');
          }

          await sourceIndex!.put({ ...pendingSource, attempt: proof.attempt });
        }

        return {
          status: null,
          body: {
            outcome: holdStart ? 'created' : 'launched',
            profile,
            route: wanted,
            attempt: registry.ATTEMPT_ID || null,
            identity: {
              dispatchId: registry.QUEUE_DISPATCH_ID || null,
              profile,
              route: wanted,
              catalogHash,
              attempt: registry.ATTEMPT_ID || null,
              runnerPrimaryOverride: registry.RUNNER_OVERRIDE_PRIMARY || '',
            },
            gitRefresh,
            slot: slotInfo,
            ...(warnings?.length ? { warnings } : {}),
          },
        };
      }
      // Hold-юнит завершается штатно: мёртвый юнит с полной held-identity — не отказ,
      // а нормальный путь к подтверждению. Без identity быстрый выход = отказ создания.
      if (unitExited && !(holdStart && identity)) {
        const tail = await readLogSince(launch.logFile, launch.logOffset, { lines: 10, limit: 2000 });
        const failure = routeFailure(tail);
        const rc = await routeUnitExitCode(id);

        // Юнит умер, не подтвердив identity: движок доказуемо не дошёл до видимого
        // прогона, поэтому повторный запуск разрешён сразу. Прежде здесь снималась
        // только новая резервация, а маркер жил до перезапуска сервера — каждый
        // следующий launch отвечал run_exists, хотя реестра не было (30.11.2026:
        // отказ 73 «задача уже имеет активную попытку» запер задачу #1022).
        releaseSlot({ stateDir: config.stateDir, task: id });
        taskLaunchPending.delete(String(id));
        // Предварительные закрепления доступа того же dispatch снимаются вместе
        // с маркером: реестра нет, попытка не создана, закреплять нечего. Иначе
        // запись без attempt не имела пути освобождения и отказ 73 от занятого
        // стенда запирал задачу навсегда (05.12.2026: «Другая попытка уже
        // использует этот доступ» на каждом следующем запуске).
        await launch.discardAccess?.();
        fastify.log.warn(
          {
            task: id,
            rc,
            failure: failure?.error ?? null,
            registry: Boolean(registry),
            tail,
            markerCleared: true,
          },
          'юнит запуска конвейера вышел до подтверждения identity — прогон не стартовал, маркер снят',
        );

        if (failure?.error === 'catalog_changed') {
          return {
            status: 409,
            body: { error: 'catalog_changed', message: failure.message },
          };
        }
        return {
          status: 500,
          body: {
            outcome: 'invalid',
            ...(failure ? { error: failure.error, runners: failure.runners } : {}),
            message: failure?.message || `прогон не стартовал — ${tail || `смотри ${launch.logFile}`}`,
          },
        };
      }
    }

    return {
      status: null,
      body: {
        outcome: 'started',
        profile,
        route: wanted,
        gitRefresh,
        slot: slotInfo,
        ...(warnings?.length ? { warnings } : {}),
        note: holdStart
          ? 'конвейер ещё создаётся — статус появится в карточке'
          : 'демон не подтвердил PID за 10с — проверь конвейер',
      },
    };
  }

  function compactLaunchIdentity(trusted: {
    queueDispatchId?: unknown;
    profile?: unknown;
    route?: unknown;
    catalogHash?: unknown;
    attempt?: unknown;
    runnerPrimaryOverride?: unknown;
  } | null | undefined) {
    if (!trusted) return null;
    return {
      dispatchId: trusted.queueDispatchId || null,
      profile: trusted.profile,
      route: trusted.route,
      catalogHash: trusted.catalogHash,
      attempt: trusted.attempt,
      // v1 attempts не хранили override: null честно означает «trusted ledger не знает».
      runnerPrimaryOverride: trusted.runnerPrimaryOverride ?? null,
    };
  }

  /**
   * Проверяет durable границу после рестарта Darwin worker.
   * Нечитаемая или подменённая запись сохраняет bootstrap очереди.
   */
  async function pendingDarwinLaunch(id: string): Promise<boolean> {
    if (!darwinBundled) {
      return false;
    }

    try {
      await verifyDarwinOwnershipRoots(ownershipPaths);

      return await hasPendingDarwinLaunch(config.factoryControlDir, id);
    } catch {
      return true;
    }
  }

  /**
   * Даже при отсутствии реестра очередь удерживает ранее выданную резервацию.
   * Проверка читает process-local и записанную на диск границы запуска.
   */
  async function failClosedPendingInspection(id: string,
    inspection: LaunchInspection): Promise<LaunchInspection> {
    return inspection?.kind === 'absent' && (taskLaunchPending.has(id) || await pendingDarwinLaunch(id))
      ? bootstrapInspection : inspection;
  }

  /**
   * Признак остановленной сироты, когда реестра уже нет: юнит не жив, свежей резервации
   * нет и Darwin не держит передачу. Движок отказал или умер до записи реестра, поэтому
   * останавливать и закрывать нечего. Окно bootstrap профиля — срок жизни резервации
   * (RESERVATION_TTL_MS в sandboxSlots): пока она свежая, юнит мог ещё не
   * зарегистрироваться, и запуск считают идущим. Осиротевшую резервацию снимаем здесь же.
   */
  async function orphanWithoutRegistry(id: string): Promise<boolean> {
    const pending = taskLaunchPending.get(id);

    if (pending && pending.systemd !== true) {
      return false;
    }

    if (await pendingDarwinLaunch(id)) {
      return false;
    }
    if ((await routeUnitState(id)) !== 'exited') {
      return false;
    }

    const reservation = { stateDir: config.stateDir, task: id };

    // Во время ожидания systemd мог начаться новый запуск из другого запроса.
    if (taskLaunchPending.get(id) !== pending || hasSlotReservation(reservation)) {
      return false;
    }

    releaseSlot(reservation);
    taskLaunchPending.delete(String(id));
    fastify.log.info(
      { task: id, markerCleared: true },
      'остановленная сирота запуска: реестра нет, юнит вышел — резервация слота снята',
    );

    return true;
  }

  // Формы разрешения сироты: released — сняты резервация и pending той же эпохи;
  // closed — ledger-попытка погашена abandon; refusal — явный отказ с ledgerOpen.
  type OrphanResolution =
    | { kind: 'proceed' }
    | { kind: 'released' }
    | { kind: 'closed'; attempt: string }
    | {
      kind: 'refusal';
      status: number;
      body: Record<string, unknown>;
    };

  /** Снимает осиротевшую резервацию слота и pending-маркер той же эпохи запуска. */
  function releaseOrphanReservation(id: string): void {
    releaseSlot({ stateDir: config.stateDir, task: id });
    taskLaunchPending.delete(String(id));
    fastify.log.info(
      { task: id, markerCleared: true },
      'остановленная сирота запуска: реестра нет, юнит вышел — резервация слота снята',
    );
  }

  /**
   * Честное разрешение сироты для close/stop без реестра. Сирота признаётся только
   * когда у задачи РЕАЛЬНО что-то было: открытая попытка в control-ledger, pending-маркер
   * той же эпохи или резервация слота на диске. Открытую попытку гасит штатный abandon —
   * тот же путь вызова движка, что у обычного close: иначе следующий launch получает 73
   * «попытка уже активна» и задача запирается. Порча журнала или отказ abandon запрещают
   * чистый ok (ledgerOpen и причина уходят в карточку); «никогда не запускалась»
   * отвечает 404 как в базе.
   */
  async function resolveOrphanLifecycle(id: string): Promise<OrphanResolution> {
    // Сирота — только задача БЕЗ реестра. Существующий реестр и ошибка его чтения
    // идут обычным lifecycle-путём: managedRegistry сам ответит 404 или fail-closed.
    try {
      await factoryState.readRegistry(id);

      return { kind: 'proceed' };
    } catch (error) {
      if (!registryIsMissing(error)) {
        return { kind: 'proceed' };
      }
    }

    const pending = taskLaunchPending.get(id);

    // Живой detached-запуск и Darwin-передача — не сирота: у хода есть владелец.
    if (pending && pending.systemd !== true) {
      return { kind: 'proceed' };
    }
    if (await pendingDarwinLaunch(id)) {
      return { kind: 'proceed' };
    }
    if ((await routeUnitState(id)) !== 'exited') {
      return { kind: 'proceed' };
    }

    // Открытая попытка держит следующий запуск кодом 73, поэтому ищется раньше
    // резервации: гасить её нужно даже при чистой записи слота на диске.
    const ledger = typeof factoryState.readOrphanLedger === 'function'
      ? await factoryState.readOrphanLedger(id).catch((error: Error) => error)
      : null;

    if (ledger instanceof Error) {
      return {
        kind: 'refusal',
        status: 409,
        body: {
          error: 'attempt_integrity_failed',
          ledgerOpen: true,
          message: `Control-ledger задачи не читается: ${errorMessage(ledger)}. `
            + 'Ответ «закрыто» без погашения попытки запрещён.',
        },
      };
    }

    if (ledger && ledger.state === 'open') {
      const done = await runRouteDecision(config, routeAbandonArgs(config, {
        task: id,
        profile: ledger.profile,
        attempt: ledger.attempt,
        reason: 'задача закрыта из GrigDesk',
      }));

      // Код 73 также возвращается при занятом оркестраторе; повтор разрешён только
      // после успешного abandon — как у обычного close с реестром.
      if (!done.ok) {
        return {
          kind: 'refusal',
          status: 409,
          body: { ...darwinDecisionFailure(done, 'abandon_failed'), ledgerOpen: true },
        };
      }

      releaseOrphanReservation(id);
      fastify.log.info(
        {
          task: id,
          attempt: ledger.attempt,
          ledgerAbandoned: true,
        },
        'сирота запуска: открытая попытка control-ledger погашена штатным abandon',
      );

      return { kind: 'closed', attempt: ledger.attempt };
    }

    // Открытой попытки нет. Отвечаем ok только при реальном следе запуска: pending
    // той же эпохи или запись резервации. Свежая резервация — окно bootstrap, юнит
    // мог ещё не зарегистрироваться; неизвестно откуда взявшаяся задача — 404.
    if (taskLaunchPending.get(id) !== pending) {
      return { kind: 'proceed' };
    }

    const reservation = slotReservationRecord({ stateDir: config.stateDir, task: id });

    if (reservation && Date.now() - (reservation.at || 0) < RESERVATION_TTL_MS) {
      return { kind: 'proceed' };
    }
    if (!reservation && !pending) {
      return { kind: 'proceed' };
    }

    releaseOrphanReservation(id);

    return { kind: 'released' };
  }

  /**
   * Exact inspector очереди. Registry без подтверждённого ledger и промежуток между
   * slot reservation/unit registration и полным pin — bootstrap, а не доказательство
   * отсутствия запуска. Живость юнита проверяется всегда: мёртвый юнит со старой
   * резервацией — доказанная сирота, а не вечный bootstrap.
   */
  async function inspectLaunchState(id: string): Promise<LaunchInspection> {
    if (typeof opts.inspectLaunchState === 'function') {
      return failClosedPendingInspection(id, await opts.inspectLaunchState(id));
    }
    let registry: Registry | null = null;
    try { registry = (await factoryState.readRegistry(id)).registry; }
    catch (err) {
      if (!registryIsMissing(err)) {
        throw new Error('Реестр запуска временно недоступен; отсутствие прогона не доказано.');
      }
    }

    if (!registry) {
      if (await orphanWithoutRegistry(id)) {
        return {
          kind: 'absent',
          identity: null,
          origin: null,
          orphan: true,
        };
      }

      return bootstrapInspection;
    }
    if (!hasRouteProjectionIdentity(registry)
        || typeof factoryState.readTrustedAttempt !== 'function') {
      return bootstrapInspection;
    }
    let trusted;

    try { trusted = await factoryState.readTrustedAttempt(id, registry); }
    catch { return bootstrapInspection; }
    const identity = compactLaunchIdentity(trusted);
    if (trusted.terminal) {
      return { kind: 'terminal', identity, origin: trusted.origin || null };
    }
    if (factoryState.isDaemonAlive(registry.ORCH_PID, id)) {
      return { kind: 'active', identity, origin: trusted.origin || null };
    }
    return { kind: 'stopped', identity, origin: trusted.origin || null };
  }

  /**
   * Подсказка на карточке и действие запуска должны совпасть даже при одинаковых
   * номерах у разных трекеров. Без подтверждённого тикета владельца не угадываем.
   */
  async function launchSourceConflict(id: string, requested: TaskSourceId | undefined) {
    let verified: TaskSourceId | undefined;

    try {
      const records = await sourceIndex?.read();

      verified = FactoryTaskSources.verified(records?.entries[id],
        await factoryState.readTrustedTicketProof(id));
    } catch {
      // Само наличие номера в реестре не доказывает источник.
    }

    if (!verified) {
      return 'run_exists';
    }

    return verified === requested ? null : 'task_source_mismatch';
  }

  // Единственная стартовая поверхность. Любой существующий route-run продолжаетcя
  // только через resume; legacy registry не конвертируется в скрытый старый запуск.
  async function prepareStartPipeline(
    id: string,
    opts: Parameters<typeof preflightRoutePipeline>[1] = {},
    { dynamicSections = true }: { dynamicSections?: boolean } = {},
  ): Promise<StartPreparation> {
    const { profile: reqProfile } = opts;
    const profile = reqProfile || config.factoryProfile || (await factoryState.primaryProfile());
    if (!profile) return { status: 400, body: { error: 'no_profile', message: 'профиль конвейера не определён' } };
    const profiles = factoryState.discoverProfiles().filter((name) => PROFILE_RE.test(name));

    let deleted = false;

    try {
      deleted = profiles.includes(profile) && isProjectDeleted(prefs, profile);
    } catch (error) {
      if (!(error instanceof PrefsCorruptedError)) {
        throw error;
      }

      return { status: 500, body: { error: 'prefs_corrupted', message: error.message } };
    }

    if (deleted) {
      return { status: 409, body: { error: 'tombstoned',
        message: `Регистрация проекта «${profile}» удалена.` } };
    }

    // Архивный проект — не «сломанный», а убранный: уже бегущие попытки идут дальше,
    // а новую запускать некуда. Отказ до любых побочных эффектов, как и bad_profile.
    if (archivedProjectIds(prefs).has(profile)) {
      return {
        status: 409,
        body: {
          error: 'archived',
          message: `Проект «${profile}» в архиве: верните его из архива, чтобы запускать конвейер.`,
        },
      };
    }
    if (!PROFILE_RE.test(profile) || !profiles.includes(profile)) {
      return {
        status: 400,
        body: {
          error: 'bad_profile',
          message: 'профиль конвейера не установлен',
          profiles,
        },
      };
    }

    // Явный выбор исполнителя — только из установленных адаптеров движка и только
    // до любых побочных эффектов: проверка дешёвая (каталог *.sh на диске), а отказ
    // обязан прийти до check, слота и transient-юнита. Пусто/отсутствует — по профилю.
    const runnerPrimary = String(opts.runnerPrimary || '');
    if (runnerPrimary) {
      const runners = await listInstalledRunners(config);
      if (!RUNNER_PRIMARY_RE.test(runnerPrimary) || !runners.includes(runnerPrimary)) {
        return {
          status: 400,
          body: {
            error: 'bad_runner',
            message: `исполнитель ${runnerPrimary} не установлен или имя некорректно`,
            runners,
          },
        };
      }
    }

    let reg = null;
    try { reg = (await factoryState.readRegistry(id)).registry; }
    catch (err) {
      if (!registryIsMissing(err)) {
        return {
          status: 409,
          body: {
            error: 'attempt_integrity_failed',
            message: 'Реестр прогона недоступен; новый запуск запрещён до проверки состояния.',
          },
        };
      }
    }
    if (reg) {
      if (!hasRouteProjectionIdentity(reg)) {
        return {
          status: 409,
          body: {
            error: 'legacy_task_read_only',
            message: 'Старый реестр нельзя запускать или resume через текущий движок.',
          },
        };
      }
      if (typeof factoryState.readTrustedAttempt !== 'function') {
        return {
          status: 409,
          body: { error: 'attempt_integrity_failed', message: 'Trusted control ledger недоступен; запуск запрещён.' },
        };
      }
      let trusted;
      try { trusted = await factoryState.readTrustedAttempt(id, reg); }
      catch (err) {
        return {
          status: 409,
          body: {
            error: 'attempt_integrity_failed',
            message: `Проекция прогона не совпадает с trusted control ledger: ${errorMessage(err)}`,
          },
        };
      }

      if (opts.source !== undefined) {
        const conflict = await launchSourceConflict(id, taskSource(opts.source));

        if (conflict) {
          return { status: 409, body: { error: conflict } };
        }
      }
      if (factoryState.isDaemonAlive(reg.ORCH_PID, id)) {
        return {
          status: null,
          body: {
            outcome: 'already_running',
            profile: trusted.profile,
            identity: compactLaunchIdentity(trusted),
          },
        };
      }
      return {
        status: 409,
        body: { error: 'run_exists', message: 'Прогон уже открыт — используй «Продолжить».' },
      };
    }

    if (await pendingDarwinLaunch(id)) {
      return {
        status: 409,
        body: {
          error: 'release_activity_unknown',
          message: 'Состояние предыдущего запуска конвейера на macOS ещё не подтверждено.',
        },
      };
    }

    if (Object.prototype.hasOwnProperty.call(opts, 'ticket')) {
      return {
        status: 400,
        body: {
          error: 'bad_ticket_shape',
          message: 'Передай title, description, acceptanceCriteria и sourceUrl отдельными полями.',
        },
      };
    }
    const options = { ...opts, profile, runnerPrimary };
    const routePreflight = await preflightRoutePipeline(id, options, { dynamicSections });
    if (!routePreflight.ok) return routePreflight.result;
    return { status: null, prepared: { options, routePreflight } };
  }

  /**
   * Точный откат до permit можно досинхронизировать под тем же task lock.
   * Другой незакрытый запуск удерживает допуск до подтверждения движком.
   */
  async function startPipeline(
    id: string,
    opts: LaunchOptions = {},
    auth: { dynamicSections?: boolean } = {},
  ): Promise<RouteReply> {
    if (!factoryAdmission) {
      return launchNewPipeline(id, opts, auth);
    }

    try {
      return await factoryAdmission.run(id, () =>
        withTaskLaunchLock(id, () => launchNewPipeline(id, opts, auth)));
    } catch (error) {
      if (error instanceof FactoryLaunchAdmissionError) {
        return {
          status: error.status,
          body: { error: error.code },
        };
      }

      throw error;
    }
  }

  /**
   * Проверки и файловые эффекты нового старта выполняются в пределах task lock.
   * Повтор учитывает pending состояние предыдущей передачи движку.
   */
  async function launchNewPipeline(id: string, opts: LaunchOptions,
    auth: { dynamicSections?: boolean }): Promise<RouteReply> {
    if (darwinBundled && taskLaunchPending.has(id)) {
      const lock = taskMutationContext.getStore();

      if (lock?.held && lock.key === id) {
        const retired = await verifyDarwinOwnershipRoots(ownershipPaths)
          .then(() => retryUnreleasedDarwinLaunch(config.factoryControlDir, id)).catch(() => false);

        if (retired && await launchArtifactsAbsent(id)) {
          taskLaunchPending.delete(id);
        }
      }
    }

    if (taskLaunchPending.has(String(id))) {
      let inspection = null;
      try { inspection = await inspectLaunchState(id); } catch { /* marker остаётся fail-closed */ }
      // absent приходит только от доказанной сироты (мёртвый юнит без реестра): запуска
      // не было, и повтор разрешён. Подмена инспектора такой ответ не выдаёт — она
      // проходит fail-closed обёртку и превращает absent в bootstrap.
      if (inspection && ['absent', 'active', 'stopped', 'terminal'].includes(inspection.kind)) {
        taskLaunchPending.delete(String(id));
      } else {
        return {
          status: 409,
          body: {
            error: 'run_exists',
            message: 'Предыдущий запуск уже передан движку, но его trusted identity ещё не подтверждена.',
          },
        };
      }
    }
    const ready = await prepareStartPipeline(id, opts, auth);
    if (!('prepared' in ready)) return ready;
    const key = String(id);
    let result;
    try {
      result = await startRoutePipeline(id, ready.prepared.options, ready.prepared.routePreflight);
    } catch (err) {
      // Неизвестно, успел ли detached launcher пересечь границу side effect.
      // Marker остаётся до точного proof или явного lifecycle-разрешения человеком.
      throw err;
    }
    const provenVisible = result.status === null
      && (result.body?.outcome === 'launched' || result.body?.outcome === 'created');
    // `runner_preflight_unavailable` тоже доказан: движок печатает этот маркер в конце
    // ПОЛНОСТЬЮ отработавшего preflight, а создание попытки идёт строго после него —
    // ни attempt, ни реестра, ни занятых ресурсов не появляется (проверено: после такого
    // отказа на диске остаётся только `t<id>.launch.log` с причиной). Без этой ветки
    // маркер висел до перезапуска сервера, и задача запиралась ответом `run_exists`
    // из-за чужого CLI: `inspectLaunchState` видит `absent` и marker снять не может.
    // Отказ подготовки допускает повтор по отдельному proof: launcher не дошёл до
    // spawn, rollback завершён, следов нового прогона и резервации нет. Сам по себе
    // invalid или runner_preflight_failed этого не доказывает: после передачи движку
    // и при ошибке чтения артефактов pending сохраняется.
    const provenPreSideEffect = (result.status === 409 && result.body?.outcome === 'no_slot')
      || (result.status === 409 && result.body?.error === 'catalog_changed')
      || (result.status === 500 && result.body?.error === 'runner_preflight_unavailable')
      || result.launchNotStarted === true;
    if (provenVisible || provenPreSideEffect) taskLaunchPending.delete(key);
    return result;
  }

  // Чем заполнять модалку запуска: профиль и маршруты только опубликованного каталога.
  // Отсутствие/повреждение каталога — fail closed, а не выбор другого двигателя.
  fastify.get<FactoryRoute>('/api/tasks/:id/launch-options', {
    errorHandler: (error, _request, reply) => {
      if (error instanceof TrackerError) {
        return reply.code(error.status).send({ error: error.code, message: error.message });
      }

      return reply.send(error);
    },
  }, async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');
    if (!id) return reply.code(400).send({ error: 'bad_task_id' });

    const source = taskSource(request.query.source);

    if (source !== undefined) {
      await resolveTaskTarget(config, tracker as TrackerFacade | undefined, id, { source });
    }

    const installedProfiles = factoryState.discoverProfiles().filter((name) => PROFILE_RE.test(name));
    const requested = request.query?.profile;
    if (requested !== undefined
        && (typeof requested !== 'string' || !PROFILE_RE.test(requested)
          || !installedProfiles.includes(requested))) {
      return reply.code(400).send({
        error: 'bad_profile',
        message: 'запрошенный профиль конвейера не установлен',
        profiles: installedProfiles,
      });
    }

    // Архив — решение человека о том, что проектом больше не начинают работу.
    // Форма о нём говорит тем же кодом, что и запуск: иначе выбор архивного
    // профиля выглядел бы рабочим до самого нажатия «Запустить».
    let deleted = false;

    try {
      deleted = typeof requested === 'string' && isProjectDeleted(prefs, requested);
    } catch (error) {
      if (!(error instanceof PrefsCorruptedError)) {
        throw error;
      }

      return reply.code(500).send({ error: 'prefs_corrupted', message: error.message });
    }

    if (deleted) {
      return reply.code(409).send({ error: 'tombstoned',
        message: `Регистрация проекта «${requested}» удалена.` });
    }

    const archivedIds = new Set([...archivedProjectIds(prefs), ...deletedProjectIds(prefs)]);
    if (typeof requested === 'string' && archivedIds.has(requested)) {
      return reply.code(409).send({
        error: 'archived',
        message: `Проект «${requested}» в архиве: верните его из архива, чтобы запускать конвейер.`,
      });
    }
    // В обычной форме нет смысла предлагать выключенные профили без опубликованного
    // каталога. Если именно такой профиль выбран по умолчанию, оставляем его первым,
    // чтобы показать fail-closed причину и дать переключиться на реально доступный.
    const catalogEntries = await Promise.all(installedProfiles.map(async (name): Promise<[
      string, Awaited<ReturnType<FactoryStateAdapter['catalog']>>,
    ]> => {
      try { return [name, await factoryState.catalog(name)]; }
      catch { return [name, null]; }
    }));
    const catalogs = new Map(catalogEntries);
    const launchableProfiles = installedProfiles
      .filter((name) => catalogs.get(name) && !archivedIds.has(name));

    // Триаж читается ДО выбора профиля: одним снимком он подсказывает форме и профиль,
    // и маршрут, и файлы инструментации. Разъехавшись, они дают пустое поле scope у
    // explicit-маршрута — то есть форму, которую нечем отправить.
    let analysis = null;

    if (typeof analyzer?.get === 'function') {
      try { analysis = (await analyzer.get(id, { source }))?.analysis || null; }
      catch { /* триаж — только подсказка, запуск от него не зависит */ }
    }
    const suggested = requested
      || config.factoryProfile
      || (await profileMatchingTriage(config, id, analysis, launchableProfiles))
      || (await factoryState.primaryProfile());
    // Профиль по умолчанию приходит и от последнего прогона: он мог уйти в архив
    // уже после него. Форме нужен тот, которым можно работать, — иначе она
    // открывается на выборе, который сама же и отклонит.
    const profile = suggested && archivedIds.has(suggested)
      ? (launchableProfiles[0] || '')
      : suggested;
    if (!profile) return reply.code(400).send({ error: 'no_profile', message: 'профиль конвейера не определён' });
    if (!installedProfiles.includes(profile)) {
      return reply.code(400).send({
        error: 'bad_profile',
        message: 'профиль конвейера по умолчанию не установлен',
        profiles: installedProfiles,
      });
    }
    const profiles = catalogs.get(profile)
      ? launchableProfiles
      : [profile, ...launchableProfiles.filter((name) => name !== profile)];

    let registry = null;
    try { registry = (await factoryState.readRegistry(id)).registry; }
    catch (err) {
      if (!registryIsMissing(err)) {
        return reply.code(503).send({
          error: 'attempt_state_unavailable',
          message: 'Состояние прогона временно недоступно; запуск запрещён до успешного чтения.',
        });
      }
    }

    if (registry && source && request.query.stamp === '1') {
      const conflict = await launchSourceConflict(id, source);

      if (conflict) {
        return reply.code(409).send({ error: conflict });
      }
    }

    let trusted = null;
    if (registry && hasRouteProjectionIdentity(registry)
        && typeof factoryState.readTrustedAttempt === 'function') {
      try { trusted = await factoryState.readTrustedAttempt(id, registry); } catch { /* read-only */ }
    }
    // Исполнители не зависят от состояния задачи: каталог установленных адаптеров
    // плюс project primary выбранного профиля как дефолт формы.
    const runners = await listInstalledRunners(config);
    const defaultRunner = resolveProjectRunnerState(
      loadRunnerConfig(config.profilesDir, profile),
    ).primary;
    const body = {
      task: id,
      // Даже при одинаковых подсказках номер разных трекеров относится
      // к разным задачам. Включаем владельца в сравниваемый снимок.
      ...(source ? { source } : {}),
      profile,
      profiles,
      runners,
      defaultRunner,
      onConveyor: Boolean(registry),
      running: Boolean(registry && factoryState.isDaemonAlive(registry.ORCH_PID, id)),
      readOnly: Boolean(registry && !trusted),
      routes: [],
      defaultRoute: null,
      routeSuggestion: null,
      catalogHash: null,
      routeOptions: {},
      repositories: [],
      instrumentationSuggestions: [],
      diagnosisSuggestion: { kind: 'functional', signal: '' },
      // Объём из триажа не зависит от каталога: человеку он нужен и при fail-closed профиле
      scopeSuggestion: scopeSuggestion(analysis),
      profileContractError: null,
    };
    if (body.readOnly) {
      return {
        ...body,
        error: hasRouteProjectionIdentity(registry) ? 'attempt_integrity_failed' : 'legacy_task_read_only',
        message: hasRouteProjectionIdentity(registry)
          ? 'Проекция прогона не подтверждена trusted control ledger; start/resume запрещён.'
          : 'Старый реестр доступен только для просмотра; новый start/resume запрещён.',
      };
    }

    const catalog = catalogs.get(profile);
    if (!catalog) {
      return { ...body, error: 'no_catalog', message: 'каталог маршрутов профиля не опубликован — публикует его человек из «Маршрутов»' };
    }
    const routes = catalog.routes;
    let launchProfile = null;
    let profileContractError = null;
    try {
      launchProfile = await loadFactoryLaunchProfile(config, profile, id);
    } catch (e) {
      profileContractError = e instanceof FactoryLaunchContractError
        ? errorMessage(e)
        : 'profile launch contract недоступен';
    }
    const repositories = (launchProfile?.repositories || []).map((repo) => ({
      name: repo.name,
      targetBranch: repo.targetBranch,
    }));
    // Рекомендацию триажа принимаем только от ЭТОГО каталога: маршруты могли быть
    // переопубликованы после оценки, и подсказка на снятый маршрут ведёт в отказ движка.
    // Пересчёт по ответам человека считается уже по текущему каталогу, поэтому
    // протухание проверяем только у записанной оценки.
    const live = await liveRouteDecision(id, profile, analysis, catalog, source);
    const suggestionIsStale = !live && typeof analysis?.route_catalog_hash === 'string'
      && analysis.route_catalog_hash !== catalog.catalogHash;
    const routeGuess = live?.route || analysis?.route_guess;
    const suggestedRoute = !suggestionIsStale && typeof routeGuess === 'string'
      && routes.includes(routeGuess)
      ? routeGuess
      : null;
    const options = {
      ...body,
      routes,
      defaultRoute: suggestedRoute || (routes.includes('feature') ? 'feature' : (routes[0] || null)),
      // Почему предложен именно этот маршрут — человек видит основание, а не вердикт.
      routeSuggestion: suggestedRoute
        ? {
          route: suggestedRoute,
          depth: live?.depth || analysis?.route_depth || null,
          reason: live
            ? `${live.reason} — с учётом ответов человека`
            : analysis?.route_reason || '',
        }
        : null,
      catalogHash: catalog.catalogHash,
      routeOptions: Object.fromEntries(routes.map((routeId) => [routeId, {
        deliveryMode: catalog.routeOptions?.[routeId]?.deliveryMode || null,
        instrumentationMode: catalog.routeOptions?.[routeId]?.instrumentationMode || null,
        instrumentationRequired: catalog.routeOptions?.[routeId]?.instrumentationRequired === true,
        title: catalog.routeOptions?.[routeId]?.title || '',
      }])),
      repositories,
      taskComment: launchProfile?.deliveryActions.includes('task-comment') === true,
      instrumentationSuggestions: instrumentationSuggestions(
        analysis,
        launchProfile?.repositories || [],
      ),
      diagnosisSuggestion: diagnosisSuggestion(analysis),
      profileContractError,
    };

    // Отпечаток считает тот же сервер, который сравнит его под блокировкой.
    // Нативный клиент не воспроизводит localeCompare и сериализацию JavaScript.
    if (request.query.stamp === '1') {
      reply.header('cache-control', 'no-store');

      return {
        ...options,
        expectedLaunch: factorySnapshotHash(options),
      };
    }

    return options;
  });

  // Запуск задачи на конвейер через общий вход фабрики.
  fastify.post<FactoryRoute>('/api/tasks/:id/launch', async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');
    if (!id) return reply.code(400).send({ error: 'bad_task_id' });

    try {
      const r = await withTaskLaunchLock(id, () => startPipeline(id, request.body || {}));

      return r.status ? reply.code(r.status).send(r.body) : r.body;
    } catch (error) {
      if (error instanceof TrackerError) {
        return reply.code(error.status).send({ error: error.code, message: error.message });
      }
      if ((error as { status?: number }).status === 409) {
        return reply.code(409).send({ error: (error as { code: string }).code });
      }

      throw error;
    }
  });

  // Занятость слотов стенда: чем заняты, что зарезервировано, сколько свободно.
  // Нужна человеку, когда запуск отказал с no_slot — иначе непонятно, что освобождать.
  fastify.get<FactoryRoute>('/api/factory/slots', async (request, reply) => {
    const profile = request.query.profile || config.factoryProfile || (await factoryState.primaryProfile());
    if (!profile) return reply.code(400).send({ error: 'no_profile', message: 'профиль конвейера не определён' });
    return slotsOverview({
      factoryBin: config.factoryBin,
      stateDir: config.stateDir,
      profilesDir: config.profilesDir,
      profile,
    });
  });

  // Ответ отдельной разведке — короткий CAS exact stop; запуск остаётся отдельным resume.
  // Ошибка запуска продолжения не может потерять уже принятое решение человека.
  fastify.post<FactoryRoute>('/api/tasks/:id/bootstrap-answer', async (request, reply) => {
    const id = request.params.id || '';
    const body = request.body || {};

    if (!/^[1-9][0-9]{0,18}$/.test(id) || body.phase !== 'bootstrap' || body.node !== 'scout'
        || typeof body.visitId !== 'string' || !/^b_[a-f0-9]{32}$/.test(body.visitId)
        || typeof body.stopHash !== 'string' || !/^[a-f0-9]{64}$/.test(body.stopHash)
        || typeof body.answer !== 'string') {
      return reply.code(400).send({ error: 'bad_bootstrap_answer' });
    }

    const answer = body.answer;

    // Ответ адресует конкретный stop и сохраняет весь введённый текст.
    // Предел считаем по Unicode-символам, как CLI; неподдержанные controls отвергаем.
    if (!answer.trim() || [...answer].length > HUMAN_COMMENT_LIMIT
        || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(answer)) {
      return reply.code(400).send({
        error: 'bad_bootstrap_answer',
        message: `Нужен непустой ответ до ${HUMAN_COMMENT_LIMIT} символов без управляющих знаков.`,
      });
    }

    const managed = await managedRegistry(id, reply);

    if (!managed) {
      return reply;
    }

    const { trusted } = managed;
    const stop = trusted.bootstrapStop;

    if (trusted.terminal || body.profile !== trusted.profile || body.attempt !== trusted.attempt
        || !stop || stop.visitId !== body.visitId || stop.recordHash !== body.stopHash) {
      return reply.code(409).send({
        error: 'bootstrap_visit_changed',
        message: 'Визит изменился — обнови карточку.',
      });
    }

    const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-bootstrap-answer-'));

    try {
      const answerFile = path.join(temporary, 'answer.txt');

      await fs.writeFile(answerFile, answer, { mode: 0o600 });

      const recorded = await runRouteDecision(config, routeBootstrapAnswerArgs(config, {
        task: id,
        profile: trusted.profile || '',
        attempt: trusted.attempt,
        visitId: body.visitId,
        stopHash: body.stopHash,
        answerFile,
      }));

      if (!recorded.ok) {
        return reply.code(409).send(darwinDecisionFailure(recorded, 'bootstrap_answer_conflict'));
      }

      const decision = JSON.parse(recorded.stdout);

      if (decision.kind !== 'decision' || decision.visitId !== body.visitId
          || decision.stopHash !== body.stopHash || decision.taskId !== id
          || decision.attemptId !== trusted.attempt || decision.profile !== trusted.profile
          || decision.answer !== answer || !/^[a-f0-9]{64}$/.test(decision.recordHash)) {
        throw new Error('Движок не подтвердил exact решение.');
      }

      return {
        ok: true,
        outcome: 'recorded',
        decision,
      };
    } catch (error) {
      return reply.code(409).send({ error: 'bootstrap_answer_unconfirmed', message: errorMessage(error) });
    } finally {
      await fs.rm(temporary, { recursive: true, force: true });
    }
  });

  // Ворота: принять/отклонить (+ комментарий агенту при отклонении).
  fastify.post<FactoryRoute>('/api/tasks/:id/gate/:key/:decision', async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');
    const key = String(request.params.key).toUpperCase();
    const decision = request.params.decision;
    // Только GATE_*: других ворот у движка нет. DEMO_ASK был исключением, пока демо стояло
    // в цепочке; после удаления этого этапа возвращать ключ некуда.
    if (!id || !key.startsWith('GATE_')) return reply.code(400).send({ error: 'bad_gate' });
    if (decision !== 'approve' && decision !== 'reject') {
      return reply.code(400).send({ error: 'bad_decision' });
    }
    // Решение применяет единственный движок (immutable журнал попытки), а
    // продолжение уезжает в ОТВЯЗАННЫЙ systemd-юнит — он переживает рестарты
    // сервера, а фиксированное имя юнита не даёт двум resume бежать параллельно.
    // --commit-only тут обязателен: без него gate сам ведёт маршрут дальше и
    // висит столько, сколько работает следующий этап. Тогда execFile исчерпывает таймаут:
    // решение уже записано, TERM убивает оркестратор, TESTS
    // остался сиротой, а человек увидел «Command failed» на принятом плане.
    const managed = await managedRegistry(id, reply);
    if (!managed) return reply;
    const { trusted } = managed;
    if (trusted.terminal) {
      return reply.code(409).send({ error: 'attempt_terminal', message: `попытка закрыта (${trusted.terminal})` });
    }
    // CAS ворот в движке принимает решение только для узла, на котором стоит
    // курсор журнала (ready|paused). Реестровая проекция опережает журнал, когда
    // диспетчер встал fail-closed после захода узла: GrigDesk рисовал ворота, до
    // которых маршрут не дошёл, и клик уезжал в гарантированный отказ 75.
    // Проверяем сами — ответ «что сейчас делать» вместо голого кода движка.
    const gateNode = key.toLowerCase();
    const { cursor } = trusted;
    if (!cursor || cursor.node !== gateNode || !['ready', 'paused'].includes(cursor.state)) {
      return reply.code(409).send({
        error: 'gate_not_current',
        message: cursor
          ? `маршрут не стоит на этих воротах: журнал на узле ${cursor.node} (${cursor.state}) — сначала продолжи или верни прогон`
          : 'маршрут ещё не дошёл до ворот: курсор журнала не инициализирован — решение принять нельзя',
      });
    }
    if ((request.body?.attempt && request.body.attempt !== trusted.attempt)
        || (request.body?.profile && request.body.profile !== trusted.profile)) {
      return reply.code(409).send({
        error: 'attempt_changed',
        message: 'Попытка изменилась — обнови карточку.',
      });
    }
    const attempt = trusted.attempt;
    const value = decision === 'approve' ? 'approved' : 'rejected';
    const sanitized = humanComment((request.body || {}).comment);
    if (!sanitized.ok) {
      return reply.code(400).send({ error: 'comment_too_long', message: sanitized.message });
    }
    const comment = sanitized.value;
    // От записи решения до подхвата ORCH_PID продолжением демона нет — это передача хода,
    // а не обрыв (см. beginHandoff).
    const doneHandoff = factoryState.beginHandoff(id);

    try {
      const committed = await runRouteDecision(config, routeGateArgs(config, {
        task: id,
        profile: trusted.profile,
        attempt,
        node: gateNode,
        decision: value,
        comment,
        expectedStage: request.body?.expectedMobile as {
          sequence: number;
          headEventHash: string;
        } | undefined,
      }));

      if (committed.timedOut) {
        if (!(await reconcileRouteDecisionTimeout(id, trusted, { kind: 'gate', node: gateNode }, reply))) {
          return reply;
        }
      } else if (!committed.ok) {
        return reply.code(409).send(darwinDecisionFailure(committed, 'gate_rejected'));
      }

      const resumed = await resumeRouteAttempt(id, {
        profile: trusted.profile,
        attempt,
        why: 'после ворот',
        standOwnership: trusted.standOwnership,
      });

      return {
        ok: true,
        key,
        value,
        resumed: resumed.ok,
        resumeError: resumed.message || null,
        resumeFailure: resumed.failure || null,
        ...(committed.timedOut ? { engineTimedOut: true } : {}),
      };
    } finally {
      doneHandoff();
    }
  });

  // Доверенный человеческий возврат курсора. Произвольная запись статуса удалена.
  fastify.post<FactoryRoute>('/api/tasks/:id/stage/:key/:status', async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');
    const key = String(request.params.key).toUpperCase().replace(/[^A-Z0-9_]/g, '');
    const status = request.params.status;
    if (!id || !key) return reply.code(400).send({ error: 'bad_input' });
    if (status !== 'running') {
      return reply.code(409).send({
        error: 'engine_owned_state',
        message: 'Доступен только возврат на пройденный узел («перейти сюда»).',
      });
    }

    const managed = await managedRegistry(id, reply);
    if (!managed) return reply;
    const { trusted } = managed;
    if (trusted.terminal) {
      return reply.code(409).send({ error: 'attempt_terminal', message: `попытка закрыта (${trusted.terminal})` });
    }
    const graph = await factoryState.getTaskGraph(id).catch(() => null);
    const node = graph && Object.keys(graph.keys || {}).find((nid) => graph.keys[nid] === key);
    if (!node) {
      return reply.code(409).send({ error: 'node_unknown', message: `узел ${key} не найден в маршруте попытки` });
    }

    const sanitized = humanComment((request.body || {}).comment, { fallback: EMPTY_HUMAN_REWIND_REASON });
    if (!sanitized.ok) {
      return reply.code(400).send({ error: 'comment_too_long', message: sanitized.message });
    }
    const comment = sanitized.value;
    const doneHandoff = factoryState.beginHandoff(id);

    try {
      const rewound = await runRouteDecision(config, routeGotoArgs(config, {
        task: id,
        profile: trusted.profile,
        attempt: trusted.attempt,
        node,
        reason: comment,
        expectedStage: request.body?.expectedMobile as {
          sequence: number;
          headEventHash: string;
        } | undefined,
      }));

      if (rewound.timedOut) {
        if (!(await reconcileRouteDecisionTimeout(id, trusted, { kind: 'goto', node }, reply))) {
          return reply;
        }
      } else if (!rewound.ok) {
        const code = rewound.failure?.error;
        const typed = code === 'unsupported_macos_profile' || code === 'macos_shared_restore_hook_required'
          || code === 'release_task_cleanup_required';

        return reply.code(409).send(typed
          ? { error: code, message: rewound.message }
          : darwinDecisionFailure(rewound, 'goto_rejected'));
      }

      const resumed = await resumeRouteAttempt(id, {
        profile: trusted.profile,
        attempt: trusted.attempt,
        why: 'после возврата',
        standOwnership: trusted.standOwnership,
      });

      return {
        ok: true,
        key,
        status: 'running',
        node,
        resumed: resumed.ok,
        resumeError: resumed.message || null,
        resumeFailure: resumed.failure || null,
        ...(rewound.timedOut ? { engineTimedOut: true } : {}),
      };
    } finally {
      doneHandoff();
    }
  });

  // Ручная перепривязка рантайма остановленной попытки. Автоматическое снятие
  // закрепления получает только несовместимость поставки (маркер движка), поэтому
  // попытка, чей закреплённый движок исправен, но отстал от сервера, застревает
  // на старом helper-е навсегда: явное решение человека завершает этот класс отказов.
  fastify.post<FactoryRoute>('/api/tasks/:id/runtime-rebind', async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');

    if (!id) {
      return reply.code(400).send({ error: 'bad_input' });
    }

    const managed = await managedRegistry(id, reply);

    if (!managed) {
      return reply;
    }

    const { registry, trusted } = managed;

    if (trusted.terminal) {
      return reply.code(409).send({
        error: 'attempt_terminal',
        message: `попытка закрыта (${trusted.terminal})`,
      });
    }

    // Снятие пина живого прогона убирает защиту reservation у работающего движка:
    // действие осмысленно и безопасно только у остановленного прогона.
    if (factoryState.isDaemonAlive(registry.ORCH_PID, id)) {
      return reply.code(409).send({
        error: 'run_in_progress',
        message: 'Прогон выполняется: перепривязка доступна только остановленному прогону.',
      });
    }

    let outcome: { unpinned: boolean; packageId: string | null };

    try {
      outcome = await unpinFactoryRuntimeAttempt({
        controlRoot: config.factoryControlDir,
        stateRoot: config.stateDir,
        profileRoot: config.profilesDir,
        cacheDir: config.runtime?.cacheDir
          ?? dataPath(config.dataHome ?? runtimeConfig.dataHome, 'serverRuntime'),
        task: id,
        attempt: trusted.attempt,
        profile: trusted.profile,
      });
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === 'factory_runtime_pin_migration_pending') {
        return reply.code(409).send(runtimeLaunchFailure(error));
      }

      fastify.log.warn(
        { task: id, err: (error as Error).message },
        'runtime-rebind: закрепление не снято',
      );

      return reply.code(409).send({
        error: 'rebind_failed',
        message: 'Закрепление не снято: попытка расходится с trusted ledger или pin повреждён.',
      });
    }

    fastify.log.warn(
      { task: id, packageId: outcome.packageId },
      'runtime-rebind: закрепление снято, следующий запуск закрепит текущую поставку',
    );

    return {
      ok: true,
      unpinned: outcome.unpinned,
      packageId: outcome.packageId,
      note: outcome.unpinned
        ? 'Закрепление снято: следующий запуск попытки закрепит текущую поставку сервера.'
        : 'Закрепления не было — привязывать нечего.',
    };
  });

  // Читающий разбор и явное применение имеют одного владельца admission.
  // Старый адрес /arbitrate подтверждает запуск диалога, не двигая курсор.
  const conversationStore = opts.arbiterConversations || new ArbiterConversationStore(
    config.arbiterConversationsDir || path.join(path.dirname(config.stateDir), 'arbiter-conversations'),
    (doc) => fastify.sse?.broadcast?.('arbiter-conversation', {
      task: doc.identity.task,
      conversationId: doc.id,
      revision: doc.revision,
    }),
  );

  const conversationService = await registerArbiterConversationRuntime(
    fastify, opts, conversationStore, arbiterExecutor,
    (trusted) => resumeRouteAttempt(trusted.task, {
      profile: trusted.profile || '',
      attempt: trusted.attempt,
      why: 'после выбранного исправления',
      standOwnership: trusted.standOwnership,
    }));

  /**
   * Любой путь продолжения сначала останавливает арбитра той же задачи.
   * Подготовка стенда и запуск защищены от параллельного старта нового разбора.
   */
  function resumeRouteAttempt(id: string, params: Parameters<typeof launchRouteAttempt>[1]) {
    /**
     * Проверяет ABI именно закреплённой попытки до операций над стендом
     * и до передачи арбитру запроса на остановку чтения.
     */
    const operation = async () => {
      if (process.platform === 'darwin') {
        try {
          await rejectPendingRuntimeMigration({
            controlRoot: config.factoryControlDir,
            stateRoot: config.stateDir,
            profileRoot: config.profilesDir,
            cacheDir: config.runtime?.cacheDir
              ?? dataPath(config.dataHome ?? runtimeConfig.dataHome, 'serverRuntime'),
            task: id,
            attempt: params.attempt,
            profile: params.profile,
          });
        } catch (error) {
          const failure = runtimeLaunchFailure(error);

          return {
            ok: false,
            message: failure.message,
            failure,
          };
        }
      }

      if (darwinBundled) {
        const args = routeAttemptPlatformCheckArgs(config, { ...params, task: id });
        const check = await runRouteEngine(config, args);

        if (!check.ok) {
          return {
            ok: false,
            message: check.message,
            failure: check.failure,
          };
        }
      }

      return conversationService.withReadStopped(id, () => launchRouteAttempt(id, params));
    };

    return factoryAdmission ? factoryAdmission.run(id, () => withTaskLaunchLock(id, operation)) : operation();
  }

  /**
   * Exact API сверяет доверенную попытку до metadata discovery и передаёт запись CLI.
   * Факт текущего запуска возвращается отдельно от подтверждённой future selection.
   */
  async function stageSettingsAuthority(identity: StageRunnerIdentity, reply: FastifyReply) {
    const managed = await managedRegistry(identity.task, reply);

    if (!managed) {
      return false;
    }

    if (managed.trusted.terminal || managed.trusted.attempt !== identity.attempt
      || managed.trusted.profile !== identity.profile) {
      reply.code(409).send({ error: 'identity_conflict', message: 'Попытка или профиль уже изменились.' });

      return false;
    }

    const capability = await probeFactoryStageRunnerSettingsCapability(config, identity);

    if (capability.status !== 'supported') {
      reply.code(503).send({ error: 'settings_unavailable', message: capability.message });

      return false;
    }

    return true;
  }

  /**
   * Синтаксический отказ не запускает движок; конфликт CAS и каталога остаётся 409.
   * Metadata discovery можно повторить, поэтому недоступность явно получает 503.
   */
  function stageSettingsError(error: unknown, reply: FastifyReply) {
    if (error instanceof StageRunnerCommandError && error.failure?.tool) {
      return reply.code(409).send(error.failure);
    }
    const input = error instanceof StageRunnerSettingsInputError || error instanceof RunnerControlInputError;
    const unavailable = error instanceof StageRunnerCommandError && error.code === 69;
    const status = input ? 400 : unavailable ? 503 : 409;

    return reply.code(status).send({ error: input ? 'settings_input' : 'settings_rejected',
      message: errorMessage(error) });
  }

  fastify.get<{ Params: { id: string }; Querystring: Record<string, unknown> }>(
    '/api/tasks/:id/runner/options', async (request, reply) => {
      reply.header('Vary', 'Accept').header('Cache-Control', 'no-store');

      try {
        const query = request.query;

        const fieldsAllowed = ['profile', 'attempt', 'node', 'stage', 'provider'];

        if (Object.keys(query).some((key) => !fieldsAllowed.includes(key))) {
          throw new RunnerControlInputError('Лишние поля запроса каталога.');
        }

        const { provider, ...fields } = query;
        const identity = decodeStageRunnerIdentity({ task: request.params.id, ...fields });

        if (provider !== undefined
          && (typeof provider !== 'string' || !/^[a-z][a-z0-9_-]*$/u.test(provider))) {
          throw new RunnerControlInputError('Некорректный исполнитель.');
        }

        if (!await stageSettingsAuthority(identity, reply)) {
          return reply;
        }

        const capability = await probeFactoryStageRunnerSpeedCapability(config, identity);
        const speedWire = capability.status === 'supported';
        const options = await runnerControl.settingsOptions({
          identity,
          provider,
          speedWire,
        });

        return speedWire && request.headers.accept === STAGE_RUNNER_SPEED_ACCEPT
          ? options : legacyStageRunnerOptions(options);
      } catch (error) {
        return stageSettingsError(error, reply);
      }
    },
  );

  fastify.post<{ Params: { id: string }; Body: unknown }>(
    '/api/tasks/:id/runner/settings', async (request, reply) => {
      reply.header('Vary', 'Accept').header('Cache-Control', 'no-store');

      try {
        const payload = decodeStageRunnerApply(request.body);

        if (payload.identity.task !== request.params.id) {
          throw new RunnerControlInputError('Задача в URL и identity различаются.');
        }

        if (!await stageSettingsAuthority(payload.identity, reply)) {
          return reply;
        }

        const capability = await probeFactoryStageRunnerSpeedCapability(config, payload.identity);
        const speedWire = capability.status === 'supported';

        if (Object.hasOwn(payload.selection, 'speed') && !speedWire) {
          return reply.code(503).send({ error: 'settings_unavailable', message: capability.message });
        }

        const options = await runnerControl.applySettings(payload, speedWire);

        return speedWire && request.headers.accept === STAGE_RUNNER_SPEED_ACCEPT
          ? options : legacyStageRunnerOptions(options);
      } catch (error) {
        return stageSettingsError(error, reply);
      }
    },
  );

  async function currentGlmInteraction(task: string, stage: unknown, reply: FastifyReply) {
    if (!FACTORY_TASK_ID.test(task) || typeof stage !== 'string' || !/^[A-Z][A-Z0-9_]*$/u.test(stage)) {
      reply.code(400).send({ error: 'bad_glm_interaction' });

      return null;
    }

    if (process.platform !== 'linux' || process.env.GRIGDESK_GLM_FACTORY_INTERACTION !== '1') return null;

    const records = (await listFactoryInteractions(config.factoryControlDir, task))
      .filter((item) => item.owner.stage === stage);

    if (!records.length) return null;

    const managed = await managedRegistry(task, reply);

    if (!managed || managed.trusted.terminal) return null;

    const node = managed.trusted.cursor?.node;
    const matching = records.filter(({ owner }) => owner.attempt === managed.trusted.attempt && owner.node === node);

    if (!node || !matching.length) return null;

    const actual = await runnerControl.settingsCommand('show', {
      task, stage, node, attempt: managed.trusted.attempt, profile: managed.trusted.profile,
    }).then((options) => options.actual).catch(() => null);

    if (actual?.provider !== 'glm') return null;

    return matching.find(({ owner }) => owner.runId === actual.run.id && owner.epoch === String(actual.run.epoch))
      ?? null;
  }

  fastify.get<{ Params: { id: string }; Querystring: { stage?: string } }>(
    '/api/tasks/:id/runner/glm-question', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const pending = await currentGlmInteraction(request.params.id, request.query.stage, reply);

      return reply.sent ? reply : { question: pending?.question ?? null, approval: pending?.approval ?? null };
    },
  );

  fastify.post<{ Params: { id: string }; Body: { stage?: string; requestId?: string; answers?: unknown; allow?: unknown } }>(
    '/api/tasks/:id/runner/glm-question', async (request, reply) => {
      const body = request.body;
      const pending = await currentGlmInteraction(request.params.id, body?.stage, reply);

      if (reply.sent) return reply;

      if (!pending || body?.requestId !== pending.id) {
        return reply.code(409).send({ error: 'glm_interaction_stale' });
      }

      try {
        if (pending.approval) {
          if (typeof body.allow !== 'boolean') return reply.code(400).send({ error: 'bad_glm_interaction' });

          await answerFactoryInteraction(config.factoryControlDir, pending, { allow: body.allow });

          return { ok: true };
        }

        const answer = factoryInteractionAnswer(body.answers);

        if (answer.length && answer.length !== pending.question.questions.length) {
          return reply.code(400).send({ error: 'bad_glm_interaction' });
        }
        await answerFactoryInteraction(config.factoryControlDir, pending, answer);

        return { ok: true };
      } catch (error) {
        return reply.code(error instanceof TypeError ? 400 : 409).send({ error: 'glm_interaction_rejected' });
      }
    },
  );

  // Ручное переключение ТОЛЬКО активной попытки и ТОЛЬКО на provider из уже
  // разрешённой цепочки этого этапа. Сам engine применяет CAS к run/epoch и завершает
  // точную process group; GrigDesk не пишет control-файлы напрямую.
  fastify.post<FactoryRoute>('/api/tasks/:id/runner/switch', async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');
    const stage = String(request.body?.stage || '').toUpperCase();
    const target = String(request.body?.target || '');
    if (!id || !/^[A-Z][A-Z0-9_]*$/.test(stage) || !/^[a-z][a-z0-9_-]*$/.test(target)) {
      return reply.code(400).send({ error: 'bad_runner_switch' });
    }

    const managed = await managedRegistry(id, reply);
    if (!managed) return reply;
    if (managed.trusted.terminal) {
      return reply.code(409).send({
        error: 'attempt_terminal',
        message: `попытка закрыта (${managed.trusted.terminal})`,
      });
    }
    try {
      const graph = await factoryState.getTaskGraph(id);
      const nodeId = Object.keys(graph.runnerKeys || {}).find((nid) => graph.runnerKeys[nid] === stage)
        || Object.keys(graph.keys || {}).find((nid) => graph.keys[nid] === stage)
        || Object.keys(graph.nodes || {}).find((nid) => nid.toUpperCase() === stage);
      const runner = graphRunner(graph, nodeId);
      if (!nodeId || !runnerStageIsLive(graph, managed.registry, nodeId, stage) || !runner?.actual) {
        return reply.code(409).send({
          error: 'runner_not_active',
          message: graph.daemonAlive
            ? 'У этапа нет активного запуска для переключения.'
            : 'Прогон остановлен: выберите исполнителя этапа, затем нажмите «Продолжить прогон».',
        });
      }
      if (target === runner.actual || !runner.chain.includes(target)) {
        return reply.code(409).send({
          error: 'runner_not_allowed',
          message: 'Исполнитель не входит в разрешённую резервную цепочку этапа.',
        });
      }

      await accessService({ stateDir: config.stateDir })?.admitPipelineProvider(target, id,
        managed.trusted.attempt, graph.daemonAlive);

      const identity = {
        task: id,
        attempt: managed.trusted.attempt,
        profile: managed.trusted.profile,
        stage,
        node: nodeId,
      };
      const capability = await probeFactoryStageRunnerSettingsCapability(config, identity);

      if (capability.status !== 'supported') {
        return reply.code(503).send({ error: 'settings_unavailable', message: capability.message });
      }

      const speed = await probeFactoryStageRunnerSpeedCapability(config, identity);

      return await runnerControl.changeStageProvider(
        identity, target, 'restart', speed.status === 'supported',
      );
    } catch (err) {
      const failure = err instanceof StageRunnerCommandError ? err.failure : runtimeLaunchFailure(err);

      if (failure?.tool) {
        return reply.code(409).send(failure);
      }
      if (err instanceof RunnerControlInputError) {
        return reply.code(400).send({ error: 'bad_runner_switch', message: errorMessage(err) });
      }
      if (err instanceof StageRunnerCommandError) {
        return reply.code(409).send({ error: 'runner_switch_rejected', message: errorMessage(err) });
      }
      return reply.code(500).send({ error: 'runner_switch_failed', message: errorMessage(err) });
    }
  });

  // Настройка исполнителя относится к следующему запуску узла.
  // Активный этап перезапускается через runner/switch с точной identity.
  fastify.post<FactoryRoute>('/api/tasks/:id/runner/override', async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');
    const stage = String(request.body?.stage || '').toUpperCase();
    const primary = String(request.body?.primary || '');
    if (!id || !/^[A-Z][A-Z0-9_]*$/.test(stage)
        || (primary && !/^[a-z][a-z0-9_-]*$/.test(primary))) {
      return reply.code(400).send({ error: 'bad_runner_override' });
    }

    const managed = await managedRegistry(id, reply);
    if (!managed) return reply;
    if (managed.trusted.terminal) {
      return reply.code(409).send({
        error: 'attempt_terminal',
        message: `попытка закрыта (${managed.trusted.terminal})`,
      });
    }
    try {
      const graph = await factoryState.getTaskGraph(id);
      const nodeId = Object.keys(graph.runnerKeys || {}).find((nid) => graph.runnerKeys[nid] === stage)
        || Object.keys(graph.keys || {}).find((nid) => graph.keys[nid] === stage)
        || Object.keys(graph.nodes || {}).find((nid) => nid.toUpperCase() === stage);
      if (!nodeId) {
        return reply.code(409).send({
          error: 'stage_unknown',
          message: `этап ${stage} не найден в маршруте попытки`,
        });
      }
      if (runnerStageIsLive(graph, managed.registry, nodeId, stage)
          && graphRunner(graph, nodeId)?.actual) {
        return reply.code(409).send({
          error: 'runner_active_use_switch',
          message: 'Этап сейчас выполняется — меняйте исполнителя переключением активного запуска.',
        });
      }
      if (primary) {
        const runners = await listInstalledRunners(config);
        if (!runners.includes(primary)) {
          return reply.code(409).send({
            error: 'runner_unknown',
            message: `исполнитель ${primary} не установлен`,
          });
        }

        await accessService({ stateDir: config.stateDir })?.admitPipelineProvider(primary, id,
          managed.trusted.attempt, graph.daemonAlive);
      }

      const identity = {
        task: id,
        attempt: managed.trusted.attempt,
        profile: managed.trusted.profile,
        stage,
        node: nodeId,
      };
      const capability = await probeFactoryStageRunnerSettingsCapability(config, identity);

      if (capability.status !== 'supported') {
        return reply.code(503).send({ error: 'settings_unavailable', message: capability.message });
      }

      const speed = await probeFactoryStageRunnerSpeedCapability(config, identity);

      return await runnerControl.changeStageProvider(
        identity, primary || null, 'next', speed.status === 'supported',
      );
    } catch (err) {
      const failure = err instanceof StageRunnerCommandError ? err.failure : runtimeLaunchFailure(err);

      if (failure?.tool) {
        return reply.code(409).send(failure);
      }
      if (err instanceof RunnerControlInputError) {
        return reply.code(400).send({ error: 'bad_runner_override', message: errorMessage(err) });
      }
      if (err instanceof StageRunnerCommandError) {
        return reply.code(409).send({ error: 'runner_override_rejected', message: errorMessage(err) });
      }
      return reply.code(500).send({ error: 'runner_override_failed', message: errorMessage(err) });
    }
  });

  // Указание агенту (side-файл, читается на границе этапов). Пусто — снять.
  fastify.get<FactoryRoute>('/api/tasks/:id/instruction', async (request) => ({
    text: readInstruction({ ...cfg, task: String(request.params.id).replace(/[^0-9]/g, '') }),
  }));
  fastify.post<FactoryRoute>('/api/tasks/:id/instruction', async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');
    if (!id) return reply.code(400).send({ error: 'bad_task_id' });

    const managed = await managedRegistry(id, reply);
    if (!managed) return reply;
    return reply.code(409).send({
      error: 'engine_owned_instruction',
      message: 'Side-file instruction writer удалён; указание должно стать командой движка.',
    });
  });

  // Живая активность прогона (для поллинга в модалке).
  fastify.get<FactoryRoute>('/api/tasks/:id/activity', async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');
    if (!id) return reply.code(400).send({ error: 'bad_task_id' });
    try {
      const dir = await factoryState.taskStateDir(id);
      const { registry } = await factoryState.readRegistry(id);
      const running = factoryState.isDaemonAlive(registry.ORCH_PID, id);
      const paused = !running || Boolean(factoryState.manualStopStatus(id, registry, running));
      const journalSinceMs = factoryState.journalSinceMs(id, registry);
      const activity = readActivity({ stateDir: dir, task: id, registry, paused, journalSinceMs });
      const live = readAgentLive({ stateDir: dir, task: id, registry });
      return { ...activity, live };
    } catch (err) { return reply.code(404).send({ error: 'not_found', message: errorMessage(err) }); }
  });

  // Команда сноса стенда: GRIGDESK_SANDBOX_DOWN_CMD ({task} подставляется); без неё —
  // down.sh только из профиля, подтверждённого trusted attempt ledger. Нет ни того
  // ни другого → null.
  const NOT_CONFIGURED = 'снос не настроен: нет GRIGDESK_SANDBOX_DOWN_CMD и down.sh у профиля';
  async function sandboxDownCmd(id: string, trustedProfile: string) {
    if (config.sandboxDownCmd) return config.sandboxDownCmd.replaceAll('{task}', id);
    const script = trustedProfile && path.join(config.profilesDir, trustedProfile, 'down.sh');
    if (script && await fs.access(script).then(() => true).catch(() => false)) return `bash ${script} ${id}`;
    return null;
  }

  // Выполнить снос. Решение по ответу оставляем вызывающему: снос — это и отдельная
  // кнопка, и первый шаг перезапуска стенда, а реагируют они на отказ по-разному.
  //
  // STATE_DIR передаём явно: lifecycle script и server читают один runtime root.
  //
  // FACTORY_DOWN_WORKTREE=force — сносить worktree задачи вместе с незакоммиченным.
  // Оба вызывающих сначала закрывают попытку (abandon), то есть работа этапа уже
  // ничья, а бережно «оставленный» грязный worktree ровно ничего не спасал: сам он
  // из интерфейса не виден, зато следующий подъём упирается в гард частично
  // созданной песочницы (env реестра снесён, каталоги на месте) и задача встаёт
  // с кодом 75 ещё до первого агента. Работа при этом не пропадает — профиль перед
  // удалением кладёт патч в archive/ (t<id>.<репозиторий>-<worktree>.patch).
  function runSandboxDown(id: string, cmd: string, stateDir: string): Promise<SandboxDownResult> {
    return new Promise<SandboxDownResult>((resolve) => {
      execFile('sh', ['-c', cmd], {
        timeout: 120000,
        env: {
          ...process.env,
          STATE_DIR: stateDir,
          FACTORY_STATE: stateDir,
          FACTORY_DOWN_WORKTREE: 'force',
        },
      }, (err, stdout, stderr) => {
        if (err) resolve({ ok: false, message: (stderr || errorMessage(err)).slice(-500) });
        else {
          // Стенда больше нет — незачем держать за задачей резервацию до истечения TTL.
          releaseSlot({ stateDir: config.stateDir, task: id });
          resolve({ ok: true, output: (stdout || '').slice(-500) });
        }
      });
    });
  }

  // Снос стенда — терминальное действие для ТЕКУЩЕГО прогона: инфраструктуру удаляем,
  // проекцию реестра переносим в архив, и задача сразу снова доступна для отправки на
  // конвейер. Worktree задачи уходит вместе со стендом (незакоммиченное сохраняется
  // патчем в archive/), ветки не трогаем — коммиты в безопасности. Одной архивации
  // файлов недостаточно: открытую попытку сначала обязан терминализировать сам движок,
  // иначе следующий start получит 73 («попытка уже активна»).
  fastify.post<FactoryRoute>('/api/tasks/:id/sandbox/down', async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');
    if (!id) return reply.code(400).send({ error: 'bad_task_id' });

    return withTaskLaunchLock(id, async () => {
      const lifecycle = await managedLifecycle(id, reply, request.body?.expectedFePort);
      if (!lifecycle) return reply;
      const { registry, trusted } = lifecycle;

      if (await mustStopDarwinTask(id, trusted.attempt, reply)) {
        return reply;
      }

      if (trusted.workspaceMode === 'shared' || trusted.standOwnership === 'external') {
        return reply.code(409).send({
          error: 'shared_workspace_lifecycle_forbidden',
          message: 'Общий checkout и существующий стенд нельзя сносить из GrigDesk.',
        });
      }

      const stateDir = config.stateDir;
      // Архивировать реестр из-под живого процесса нельзя:
      // оркестратор продолжит писать в исчезнувшую проекцию и оставит полупрогон.
      if (registry && factoryState.isDaemonAlive(registry.ORCH_PID, id)) {
        return reply.code(409).send({ error: 'running', message: 'прогон идёт — сначала останови его' });
      }
      const cmd = await sandboxDownCmd(id, trusted.profile);
      if (!cmd) return reply.code(501).send({ error: 'not_configured', message: NOT_CONFIGURED });

      let attemptClosed = trusted.terminal;

      if (!attemptClosed) {
        const done = await runRouteDecision(config, routeAbandonArgs(config, {
          task: id,
          profile: trusted.profile,
          attempt: trusted.attempt,
          reason: 'стенд снесён из GrigDesk',
        }));

        if (!done.ok) {
          return reply.code(409).send(darwinDecisionFailure(done, 'abandon_failed'));
        }

        attemptClosed = 'abandoned';
      }

      const down = await runSandboxDown(id, cmd, stateDir);
      if (!down.ok) return reply.code(500).send({ error: 'sandbox_down_failed', message: down.message });
      try {
        const archived = await archiveTaskFiles(id, stateDir);
        taskLaunchPending.delete(String(id));
        return { ok: true, output: down.output, archived, attempt: attemptClosed };
      } catch (err) {
        fastify.log.error({ task: id, err: errorMessage(err) },
          'стенд снесён, но реестр не перенесён в архив');
        return reply.code(500).send({
          error: 'sandbox_archive_failed',
          message: `стенд снесён, но убрать прогон с экрана не удалось: ${errorMessage(err)}`,
        });
      }
    });
  });

  // Отдельное закрытие остаётся запасным действием для задачи БЕЗ живого стенда
  // (например, подъём оборвался до выдачи порта). В отличие от обычного сноса оно
  // дополнительно удаляет ПУСТУЮ ветку. Ветку с коммитами не трогаем никогда.
  fastify.post<FactoryRoute>('/api/tasks/:id/close', async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');
    if (!id) return reply.code(400).send({ error: 'bad_task_id' });

    return withTaskLaunchLock(id, async () => {
      // Сирота без реестра отвечает по честному правилу: открытая попытка ledger гасится
      // штатным abandon, осиротевшая резервация снимается, а задача без следов запуска
      // остаётся not_found — из-за неё мёртвый запуск когда-то не уходил с экрана.
      const orphan = await resolveOrphanLifecycle(id);

      if (orphan.kind === 'refusal') {
        return reply.code(orphan.status).send(orphan.body);
      }
      if (orphan.kind === 'released' || orphan.kind === 'closed') {
        return {
          ok: true,
          archived: [],
          branch: null,
          branches: [],
          attempt: orphan.kind === 'closed' ? 'abandoned' : null,
          orphan: true,
        };
      }

      const lifecycle = await managedLifecycle(id, reply, request.body?.expectedFePort);
      if (!lifecycle) return reply;
      const { registry, trusted, env, sandbox } = lifecycle;

      if (await mustStopDarwinTask(id, trusted.attempt, reply)) {
        return reply;
      }

      const stateDir = config.stateDir;
      if (factoryState.isDaemonAlive(registry.ORCH_PID, id)) {
        return reply.code(409).send({ error: 'running', message: 'конвейер идёт — сначала останови прогон' });
      }
      const shared = trusted.workspaceMode === 'shared' || trusted.standOwnership === 'external';

      if (!shared && env.FE_PORT) {
        return reply.code(409).send({
          error: 'sandbox_alive',
          message: 'стенд ещё жив — сначала снеси стенд',
        });
      }

      // Активную попытку обязан закрыть движок. Без этого следующий прогон той же
      // задачи упрётся в 73 («попытка уже активна»), а человек увидит отказ на пустом
      // месте. Судить о завершении по WF_STATUS нельзя: это только вторичная
      // проекция активности; точный terminal marker несёт trusted attempt-ledger.
      let attemptClosed = trusted.terminal;

      if (!attemptClosed) {
        const done = await runRouteDecision(config, routeAbandonArgs(config, {
          task: id,
          profile: trusted.profile,
          attempt: trusted.attempt,
          reason: 'задача закрыта из GrigDesk',
        }));

        // Код 73 также возвращается при занятом оркестраторе или shared lease.
        // Архивирование допустимо после успешного abandon или trusted terminal.
        if (!done.ok) {
          return reply.code(409).send(darwinDecisionFailure(done, 'abandon_failed'));
        }

        attemptClosed = 'abandoned';
      }

      // Ветки задачи ищем по worktree-путям из env прогона; репозиторий — их основной
      // checkout. Пустая (0 коммитов от базы) удаляется, непустая остаётся с отчётом.
      const branches = [];
      const sandboxRepos = sandbox.repos;
      const branch = trusted.sourceBranch;
      // Shared checkout никогда не участвует в branch lifecycle: даже read-only probe,
      // за которым следует `branch -D`, слишком опасен для основного рабочего дерева.
      const repos = shared
        ? []
        : trusted.repositories.map((repo) => ({ key: repo.name, name: repo.name, path: repo.source }));
      for (const repo of repos) {
        const repoBranch = sandboxRepos.find((item) => item.name === (repo.key || repo.name))?.branch
          || branch;
        if (!repoBranch || !repo?.path) continue;
        const kept = await new Promise((resolve) => {
          execFile('git', ['-C', repo.path, 'rev-list', '--count', `HEAD..refs/heads/${repoBranch}`],
            { timeout: 15000 }, (err, stdout) => {
              if (err) return resolve({ repo: repo.name || repo.path, state: 'нет ветки' });
              if (String(stdout).trim() !== '0') return resolve({ repo: repo.name || repo.path, state: `оставлена: коммитов ${String(stdout).trim()}` });
              execFile('git', ['-C', repo.path, 'branch', '-D', repoBranch], { timeout: 15000 }, (delErr) => {
                resolve({ repo: repo.name || repo.path, state: delErr ? `не удалена: ${delErr.message.slice(-120)}` : 'удалена (пустая)' });
              });
            });
        });
        branches.push(kept);
      }

      const moved = await archiveTaskFiles(id, stateDir);
      taskLaunchPending.delete(String(id));
      return {
        ok: true, archived: moved, branch: branch || null, branches, attempt: attemptClosed,
        workspaceMode: trusted.workspaceMode,
      };
    });
  });

  // Перезапуск стенда после провала подъёма.
  //
  // Кнопка «снести стенд» показывается только у ЖИВОГО стенда (её условие — известный
  // порт фронта), а когда подъём упал, порта нет — и вернуть задачу в работу из
  // интерфейса было нечем. Движок при этом ставит STALLED_HUMAN=1 и выходит, НИЧЕГО за
  // собой не убирая (намеренно: следы падения нужны для разбора). Первая попытка может
  // умереть на занятом порту, а вторая — на гарде «схема db_t<TASK> уже существует»,
  // потому что остатки первой никто не снёс. Поэтому кнопка делает ДВА
  // шага: сносит остатки (down.sh идемпотентен — дропает по точным именам, чего нет,
  // то и не трогает) и поднимает конвейер заново. Заново — это resume: разведка,
  // маршрут и пройденные этапы в реестре уцелеют, стенд соберётся фоном.
  //
  // Isolated-стенд принадлежит ПОПЫТКЕ: `resume` не строит его с нуля, а повторный
  // `start` упирается в гард уже существующего прогона. Поэтому порядок жёсткий:
  // закрыть попытку (`abandon`) → снести остатки → убрать проекцию реестра
  // в архив → новый `start` С ТОЙ ЖЕ постановкой. Журнал попытки при этом цел: он
  // живёт в доверенном control-каталоге и переживает и снос, и архив.
  fastify.post<FactoryRoute>('/api/tasks/:id/sandbox/retry', async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');
    if (!id) return reply.code(400).send({ error: 'bad_task_id' });

    return withTaskLaunchLock(id, async () => {

      const lifecycle = await managedLifecycle(id, reply);
      if (!lifecycle) return reply;
      const { registry: reg, trusted } = lifecycle;

      if (await mustStopDarwinTask(id, trusted.attempt, reply)) {
        return reply;
      }

      if (trusted.workspaceMode === 'shared' || trusted.standOwnership === 'external') {
        return reply.code(409).send({
          error: 'shared_workspace_lifecycle_forbidden',
          message: 'Общий checkout и существующий стенд нельзя сносить или пересобирать из GrigDesk.',
        });
      }
      // Сносить песочницу под работающим конвейером нельзя: агент этапа потеряет и код,
      // и базу под собой.
      if (factoryState.isDaemonAlive(reg.ORCH_PID, id)) {
        return reply.code(409).send({ error: 'running', message: 'конвейер идёт — перезапускать стенд нечего' });
      }
      // Прогон закрыт (или ещё не начинался): resume продолжать нечего, а start без тикета
      // ушёл бы работать вслепую. Для этого есть кнопка «на конвейер» — с описанием задачи.
      if (trusted.terminal === 'completed') {
        return reply.code(409).send({ error: 'not_running', message: 'прогон не открыт — запускай задачу кнопкой «на конвейер»' });
      }

      const stateDir = config.stateDir;

      if (trusted.terminal !== 'abandoned') {
        const done = await runRouteDecision(config, routeAbandonArgs(config, {
          task: id, profile: trusted.profile, attempt: trusted.attempt, reason: 'перезапуск стенда из GrigDesk',
        }));

        if (!done.ok) {
          return reply.code(409).send(darwinDecisionFailure(done, 'abandon_failed'));
        }
      }

      const cmd = await sandboxDownCmd(id, trusted.profile);
      if (!cmd) return reply.code(501).send({ error: 'not_configured', message: NOT_CONFIGURED });
      const down = await runSandboxDown(id, cmd, stateDir);
      if (!down.ok) return reply.code(500).send({ error: 'sandbox_down_failed', message: down.message });

      // Проекция реестра не даёт стартовать заново — убираем её в архив своего же
      // каталога (не удаляем: следы упавшего подъёма нужны для разбора). Этим человек
      // также явно разрешает старый uncertain bootstrap, если такой marker остался.
      await archiveTaskFiles(id, stateDir);
      taskLaunchPending.delete(String(id));

      const r = await startPipeline(id, {
        profile: trusted.profile,
        route: trusted.route,
        reuseTicket: true,
      });
      // Снос уже прошёл, поэтому его вывод отдаём в ЛЮБОМ случае: там видны отказы,
      // из-за которых новый подъём упадёт снова (например «worktree ОСТАВЛЕН как есть» —
      // не удалось снять патч, и гард частично созданной песочницы упрётся именно в это).
      if (r.status) return reply.code(r.status).send({ ...r.body, downOutput: down.output });
      return { ...r.body, retried: true, downOutput: down.output };
    });
  });

  // «Продолжить» — единственный способ поднять упавший прогон из интерфейса.
  // Автовосстановление отключено, `/launch` открытый прогон отбивает, а resume
  // до сих пор вызывался только из ворот и возврата: прогон, у которого умер
  // оркестратор (перезагрузка машины, OOM), продолжить было нечем.
  // Отдельный путь смены исполнителя продолжает только сохранённый переход.
  fastify.post<FactoryRoute>('/api/tasks/:id/resume', async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');
    if (!id) return reply.code(400).send({ error: 'bad_task_id' });

    const managed = await managedRegistry(id, reply);
    if (!managed) return reply;
    const { registry, trusted } = managed;

    if ((request.body?.attempt && request.body.attempt !== trusted.attempt)
        || (request.body?.profile && request.body.profile !== trusted.profile)) {
      return reply.code(409).send({
        error: 'attempt_changed',
        message: 'Попытка изменилась — обнови карточку.',
      });
    }
    if (trusted.bootstrapStop?.state === 'waiting') {
      return reply.code(409).send({
        error: 'bootstrap_answer_required',
        message: 'Сначала ответь на вопрос разведки SCOUT.',
      });
    }
    // Создание без старта ещё поднимает стенд: resume сейчас упёрся бы в частично
    // созданную песочницу. Полный маркер HELD_START=1 означает готовность к старту.
    if (registry.HELD_START === 'pending') {
      return reply.code(409).send({
        error: 'hold_pending',
        message: 'Конвейер ещё создаётся — стенд поднимается. Старт станет доступен после готовности.',
      });
    }
    if (factoryState.isDaemonAlive(registry.ORCH_PID, id)) {
      return conversationService.withReadStopped(id, async () => ({
        ok: true,
        outcome: 'already_running',
      }));
    }
    if (trusted.terminal) {
      return reply.code(409).send({ error: 'attempt_terminal', message: `попытка закрыта (${trusted.terminal}) — продолжать нечего` });
    }
    const attempt = trusted.attempt;
    factoryState.noteManualResume(id, attempt);
    const launch = await resumeRouteAttempt(id, {
      profile: trusted.profile,
      attempt,
      why: 'по кнопке',
      standOwnership: trusted.standOwnership,
    });

    if (!launch.ok) {
      const code = launch.failure?.error;
      const status = code === 'unsupported_macos_profile' || code === 'macos_shared_restore_hook_required'
        || code === 'release_task_cleanup_required' || code === 'release_drain_busy'
        || code === 'factory_runtime_pin_migration_pending'
        || code === 'macos_engine_dependency_missing' ? 409 : 500;

      return reply.code(status).send({
        error: launch.failure?.error || 'resume_failed',
        ...(launch.failure ? { runners: launch.failure.runners } : {}),
        ...(launch.failure?.tool ? { tool: launch.failure.tool } : {}),
        message: launch.message,
      });
    }
    return { ok: true, outcome: 'launched', attempt };
  });

  /**
   * Публикует ожидание до сигнала и перечитывает состояние после ответа команды.
   * Результат остановки подтверждает движок в реестре открытой попытки.
   */
  async function observeManualStop<T>(id: string, send: (accepted: (registry: Registry) => void) => Promise<T>) {
    let finish: (() => void) | undefined;

    try {
      return await send((registry) => {
        finish = factoryState.beginManualStop(id, registry);
        fastify.sse?.broadcast?.('state-change', { at: Date.now(), manualStopTask: id });
      });
    } finally {
      if (finish) {
        finish();
        fastify.sse?.broadcast?.('state-change', { at: Date.now() });
      }
    }
  }

  // «Стоп» — ручная остановка работающего конвейера. Движок получает TERM,
  // сам гасит runner и снимает инструментацию; попытка остаётся открытой,
  // поэтому после остановки карточка показывает обычное «продолжить прогон».
  fastify.post<FactoryRoute>('/api/tasks/:id/stop', async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');
    if (!id) return reply.code(400).send({ error: 'bad_task_id' });

    if (darwinBundled) {
      if (request.body?.expectedCleanup !== undefined) {
        const expected = request.body.expectedCleanup;

        if (Object.keys(request.body).join(',') !== 'expectedCleanup'
          || typeof expected !== 'string' || !/^[a-f0-9]{64}$/u.test(expected)) {
          return reply.code(400).send({ error: 'bad_cleanup_identity' });
        }

        return stopExpectedDarwinCleanup(id, expected, reply);
      }

      const snapshot = await factoryState.readRegistry(id).catch(() => null);
      const stop = await observeManualStop(id, (accepted) => stopDarwinOrchestrator(config.factoryControlDir, id,
        () => factoryState.inspectTaskRuntime(ownershipPaths, id),
        async (identity) => (await runRouteDecision(config,
          routeStopCleanupArgs(config, { ...identity, task: id }, !factoryAdmission?.isDraining()))).ok,
        (runtime) => {
          if (snapshot && runtime.identity?.attempt === snapshot.registry.ATTEMPT_ID) {
            accepted(snapshot.registry);
          }
        }));

      if (!stop.ok) {
        return reply.code(409).send({ error: stop.error });
      }

      await discardRunnerHandoff(config.factoryControlDir, id);

      return stop;
    }

    // Остановленная сирота без реестра: останавливать нечего, но контракт ответа держит
    // строгий декодер выхода приложения — ровно ключи ok,outcome и outcome not_running.
    const orphan = await resolveOrphanLifecycle(id);

    if (orphan.kind === 'refusal') {
      return reply.code(orphan.status).send(orphan.body);
    }
    if (orphan.kind === 'released' || orphan.kind === 'closed') {
      return {
        ok: true,
        outcome: 'not_running',
      };
    }

    const managed = await managedRegistry(id, reply);
    if (!managed) return reply;
    const { registry } = managed;
    const windows = process.platform === 'win32';

    const stop = await observeManualStop(id, (accepted) => stopRouteOrchestrator({
      task: id,
      orchPid: Number(registry.ORCH_PID),
      isAlive: () => factoryState.isDaemonAlive(registry.ORCH_PID, id),
      exactPid: windows || request.body?.expectedMobile !== undefined || request.body?.expectedPrelude !== undefined,
      onStopping: () => accepted(registry),
      kill: windows ? (pid) => {
        if (!factoryState.windowsOrchestrator('stop', pid, id)) {
          throw new Error('Событие остановки Windows недоступно.');
        }
      } : undefined,
    }));
    if (!stop.ok) return reply.code(500).send({ error: 'stop_failed', message: stop.message });
    await discardRunnerHandoff(config.factoryControlDir, id);

    return stop;
  });

  /** Сохраняет управляемый отказ Darwin для обычных API решений. */
  function darwinDecisionFailure(
    result: { failure: RouteFailure | null; message: string }, fallback: string,
  ) {
    const code = result.failure?.error ?? '';
    const safe = ['release_task_cleanup_required', 'release_drain_busy', 'release_activity_unknown',
      'macos_engine_dependency_missing',
      'factory_runtime_attempt_invalid', 'factory_runtime_pin_invalid', 'factory_runtime_pin_missing',
      'factory_runtime_pin_migration_pending'];

    return darwinBundled && result.failure && safe.includes(code)
      ? result.failure : { error: fallback, message: result.message };
  }

  /**
   * Проверяет обязательный Stop до операций с веткой и стендом.
   * Неизвестное владение закрывает операцию до изменения архива.
   */
  async function mustStopDarwinTask(task: string, attempt: string, reply: FastifyReply) {
    if (!darwinBundled) {
      return false;
    }

    try {
      await verifyDarwinOwnershipRoots(ownershipPaths);

      const action = await describeDarwinCleanup(config.factoryControlDir, task, attempt);

      if (action?.mode !== 'stop') {
        return false;
      }

      reply.code(409).send({ error: 'release_task_cleanup_required' });
    } catch {
      reply.code(409).send({ error: 'release_activity_unknown' });
    }

    return true;
  }

  /**
   * Привязывает завершение очистки к stopped записи точной попытки.
   * После команды заново проверяет владельцев и исход финализации.
   */
  async function stopExpectedDarwinCleanup(id: string, expected: string, reply: FastifyReply) {
    const managed = await managedRegistry(id, reply);

    if (!managed) {
      return reply;
    }

    const { attempt, profile, terminal } = managed.trusted;
    const stale = () => reply.code(409).send({ error: 'release_task_cleanup_required' });

    if (terminal || factoryAdmission?.isDraining()) {
      return stale();
    }

    try {
      await verifyDarwinOwnershipRoots(ownershipPaths);

      const current = await factoryState.inspectTaskRuntime(ownershipPaths, id);
      const action = await describeDarwinCleanup(config.factoryControlDir, id, attempt);

      if (current.identity?.attempt !== attempt || current.orchestrator !== 'dead'
        || current.runner !== 'dead' || current.finalization !== 'pending' || action?.identity !== expected) {
        return stale();
      }

      const args = routeStopCleanupArgs(config, {
        task: id,
        profile,
        attempt,
      }, true, expected);
      const result = await runRouteDecision(config, args);
      const after = await factoryState.inspectTaskRuntime(ownershipPaths, id);

      return result.ok && after.identity?.attempt === attempt && after.orchestrator === 'dead'
        && after.runner === 'dead' && after.finalization === 'done'
        ? { ok: true, outcome: 'stopped' } : stale();
    } catch {
      return stale();
    }
  }

  /**
   * Один переход использует тот же допуск, что кнопка «Продолжить».
   * Сверяем завершение прежнего оркестратора и exact cursor под блокировкой задачи.
   */
  async function continueRunnerHandoff(id: string) {
    const handoff = await readRunnerHandoff(config.factoryControlDir, id);

    if (!handoff || factoryState.isDaemonAlive(handoff.pid, id) || factoryAdmission?.isDraining()) return;

    const { registry } = await factoryState.readRegistry(id);
    const trusted = await factoryState.readTrustedAttempt(id, registry);

    if (trusted.terminal || trusted.attempt !== handoff.attempt || trusted.profile !== handoff.profile
      || trusted.cursor?.state !== 'ready' || trusted.cursor.node !== handoff.node
      || trusted.stageIdentity?.headEventHash !== handoff.head || registry.STOPPED_SIGNAL === '1') {
      await discardRunnerHandoff(config.factoryControlDir, id);

      return;
    }

    if (factoryState.isDaemonAlive(registry.ORCH_PID, id)
      || handoff.transport === 'systemd' && (await routeUnitState(id)) !== 'exited') return;

    if (!await discardRunnerHandoff(config.factoryControlDir, id)) return;

    const endHandoff = factoryState.beginHandoff(id);

    try {
      const launch = await resumeRouteAttempt(id, {
        profile: handoff.profile,
        attempt: handoff.attempt,
        why: 'после смены исполнителя',
        standOwnership: trusted.standOwnership,
        runnerHandoffHead: handoff.head,
      });

      if (!launch.ok) {
        await logRunnerHandoffFailure(config.stateDir, id, handoff.stage,
          launch.message || `Не удалось запустить ${handoff.provider}`);
      }
    } catch (error) {
      await logRunnerHandoffFailure(config.stateDir, id, handoff.stage, errorMessage(error));
      throw error;
    } finally {
      endHandoff();
      fastify.sse?.broadcast?.('state-change', { at: Date.now() });
    }
  }

  let handoffSweep: Promise<void> | null = null;
  let closing = false;

  /**
   * Один проход за раз, только по номерам с запросами из control.
   * Ошибка одной попытки оставляет остальные доступными для продолжения.
   */
  function scanRunnerHandoffs() {
    if (closing || handoffSweep) return;

    handoffSweep = runnerHandoffTasks(config.factoryControlDir).then(async (ids) => {
      await Promise.all(ids.map((id) => withTaskLaunchLock(id, () => continueRunnerHandoff(id))
        .catch((error: unknown) => fastify.log.warn({ task: id, err: error }, 'Смена исполнителя не завершена'))));
    }).catch((error: unknown) => {
      fastify.log.warn({ err: error }, 'Не удалось прочитать запросы смены исполнителя');
    }).finally(() => {
      handoffSweep = null;
    });
  }

  const handoffTimer = setInterval(scanRunnerHandoffs, 5000);
  handoffTimer.unref();
  fastify.addHook('onReady', async () => { scanRunnerHandoffs(); });

  // Чтения открытой задачи окном и наблюдателями делят только активное построение.
  // Событие состояния или завершение команды больше не допускает слияния со старым чтением.
  const graphReads = new Map<string, Promise<Awaited<ReturnType<FactoryStateAdapter['getTaskGraph']>>>>();
  const stopGraphUpdates = fastify.sse?.subscribe?.((name) => {
    if (name === 'state-change' || name === 'arbiter-live') {
      graphReads.clear();
    }
    if (name === 'state-change') scanRunnerHandoffs();
  });

  fastify.addHook('onClose', async () => {
    closing = true;
    clearInterval(handoffTimer);
    stopGraphUpdates?.();
    await handoffSweep;
  });

  fastify.get<FactoryRoute>('/api/tasks/:id/graph', async (request, reply) => {
    const id = String(request.params.id).replace(/[^0-9]/g, '');

    if (!id) {
      return reply.code(400).send({ error: 'bad_task_id' });
    }

    const key = `${id}:${ownershipGeneration}`;

    try {
      let pending = graphReads.get(key);

      if (!pending) {
        pending = factoryState.getTaskGraph(id).finally(() => {
          if (graphReads.get(key) === pending) {
            graphReads.delete(key);
          }
        });
        graphReads.set(key, pending);
      }

      return await pending;
    } catch (err) {
      return reply.code(404).send({ error: 'not_found', message: errorMessage(err) });
    }
  });
}

export default fp(factoryModule, { name: 'module-factory' });
