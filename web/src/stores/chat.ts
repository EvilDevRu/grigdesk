import {
  CHAT_PAGE_SIZE, chatFiltersQuery, chatPageKey, EMPTY_CHAT_FILTERS, hasChatFilters, normalizeChatFilters,
} from '../../../shared/chat/chatPaging.ts';

import type { ChatListFilters } from '../../../shared/chat/chatPaging.ts';
import type { ChatCatalogPage } from '../../../shared/chat/chatPaging.ts';
import { messageKey } from '../../../shared/chat/chatMessageIdentity.ts';

import { isChatSpeed, chatSpeedModes } from '../../../shared/chat/chatSpeed.ts';
import { chatReplyKey, chatSearchSnippet, compareChatListRows, projectWebChatHead }
  from '../../../shared/chat/chatListProjection.ts';
import type { ChatListOrder } from '../../../shared/chat/chatListProjection.ts';
import { isChatTaskTitlePlaceholder } from '../../../shared/chat/chatTaskTitle.ts';
import { parseProjectsChange } from '../../../shared/runtime/projectsContracts.ts';
import { messageRef, t as tr } from '../ui.ts';
// Чат с агентами — МУЛЬТИСЕССИИ (вкладки, как в VS Code).
// Каждая сессия: своя задача (опционально), модель, усилие, история, sessionId (--resume),
// размер контекста. История хранится НА СЕРВЕРЕ (файл в .state GrigDesk) — общая для всех
// окон/устройств и переживает чистку браузера. Это единый источник истории для
// полноразмерной страницы «Чаты» и Telegram-пульта.
import { defineStore } from 'pinia';
import { measureChatPerformance, startChatPerformance } from '../shared/chatPerformance.ts';
import { shallowReactive, toRaw } from 'vue';
import { isRecord } from '../../../shared/lib/objects.ts';
import { errorMessage } from '../../../shared/lib/errors.ts';
import {
  decodeChatHead, decodeChatList, decodeChatPage, decodeChatWindow, decodeChatReconcile, isChatSession,
  decodeChatEnvelope, decodeChatEvent, decodeWorkdirPreview, decodeInTurnReceipt, decodeInTurnPage,
} from '../shared/chatContracts.ts';
import type {
  ChatAttachment, ChatEnvelope, ChatListRow, ChatMessage, ChatProjectActivity, ChatRecord, ChatRequest,
  ChatResult,
  ChatRunEvent, ChatSession, ChatStep, ChatState, ChatStoreData, ChatLoadError, ContextCache, SpeechSnapshot,
  WorkdirCandidate, WorkdirPreview, WorkdirProposal,
} from '../shared/chatContracts.ts';
import type { ChatHistorySnapshot } from '../shared/chatHistorySnapshot.ts';
import type { ChatInTurnRun } from './chatInTurn.ts';
import type { InTurnPage, InTurnAvailability, InTurnReceipt }
  from '../../../shared/chat/chatInTurnContracts.ts';

import { normalizeChatWorkdir, normalizeRecentWorkdirs, sameChatWorkdir }
  from '../../../shared/chat/chatWorkdir.ts';
import { api } from '../shared/apiClient.ts';
import { router } from '../router.ts';
import { useUiContextStore } from './uiContext.ts';
import { useProvidersStore } from './providers.ts';
import { useBoardStore } from './board.ts';
import { useTrackersStore } from './trackers.ts';
import { chatTaskBoards } from '../shared/chatTaskChoices.ts';
import { alertUser, dismissAlert, dismissAlertScope } from '../shared/alerts.ts';
import { quickPermission } from '../shared/quickPermission.ts';
import { sseSubscribe } from '../composables/useSse.ts';
import { mdToText } from '../shared/md.ts';
import { createChatListPreviewCache } from '../shared/chatListPreview.ts';
import { captureChatHistorySnapshot } from '../shared/chatHistorySnapshot.ts';
import {
  createChatPersistenceProjectionCache,
  stringifyChatStoreSnapshot,
} from '../shared/chatPersistenceProjection.ts';
import { createChatHistoryStepReuseState, isHistoryStepsChanged } from '../shared/chatHistoryStepReuse.ts';
import { createChatSelectionState, sameChatSelections } from '../shared/chatSelectionState.ts';
import { effectivePermissionMode, permissionModeRequest } from '../shared/chatPermissionMode.ts';
import { chatVisibility } from '../shared/chatVisibility.ts';
import { normalizeContextUsage } from '../../../shared/chat/chatContextUsage.ts';
import { normalizeChatRunSnapshot } from '../../../shared/chat/chatRun.ts';
import { IN_TURN_PROTOCOL, IN_TURN_TEXT_LIMIT_BYTES, utf8Bytes }
  from '../../../shared/chat/chatInTurnContracts.ts';
import {
  applyAssistantFinal,
  closeOpenDrafts,
  materializeInTurnMessages,
  mergeInTurnAvailability,
  mergeInTurnEntry,
  mergeInTurnPage,
  newChatInTurnRun,
} from './chatInTurn.ts';
import {
  applyGeneratedChatTitle,
  firstMessageTitle,
  provisionalChatTitle,
  shouldRequestChatTitle,
} from '../shared/chatTitle.ts';
import { uiLocalePort } from '../shared/uiLocalePort.ts';

// Оценочное окно контекста модели — для индикатора заполнения.
export const CONTEXT_WINDOW = 200000;
export const DEFAULT_SPEECH = Object.freeze<SpeechSnapshot>({
  engine: 'browser',
  browserProcessing: 'auto',
  browserAutoConsent: false,
  language: 'auto',
  dictionary: '',
  quality: 'balanced',
  videoQuality: 'balanced',
  model: null,
  videoModel: null,
  device: 'auto',
  computeType: null,
  beamSize: null,
  vadSilenceMs: 500,
  conditionOnPreviousText: true,
  resident: false,
  keepAliveMin: 5,
  local: Object.freeze({ ready: false, get reason() {
    return tr('core.chatLokalnyyDvizhokNeNastroen');
  } }),
  capabilities: Object.freeze({
    models: Object.freeze([]),
    cuda: Object.freeze({ state: 'probe_failed', reason: '' }),
    languages: Object.freeze(['ru', 'en', 'auto']),
    lastDictionaryMeasure: null,
    resident: null,
    benchmark: null,
  }),
  revision: '',
});

/**
 * Индекс читает только состав списка и id, поэтому текст и runtime чата его не инвалидируют.
 * При повторном id сохраняется первый объект, как у прежнего Array.find.
 */
function indexChats(sessions: ChatSession[]): Map<string, ChatSession> {
  const index = new Map<string, ChatSession>();

  for (const session of sessions) {
    if (!index.has(session.id)) {
      index.set(session.id, session);
    }
  }

  return index;
}

/**
 * Строка и индикатор берут проект из одной шапки, включая явное отсутствие привязки.
 * Рабочая папка подсказывает проект только до получения серверной метки.
 */
function catalogProject(session: ChatSession, head?: ChatSession): string | null {
  if (head && Object.hasOwn(head, 'catalogProjectId')) {
    return head.catalogProjectId ?? null;
  }

  return session.workdir?.kind === 'project' ? session.workdir.projectId : null;
}

type CatalogScope = [archived: boolean, query: string, filters?: ChatListFilters];

interface CatalogCard {
  id: string;
  archived: boolean;
  pinned: boolean;
  project: string | null | undefined;
  ts: number;
  title: string;
  model: string;
  task: string;
  unread: boolean;
  reply: string;
}

/**
 * Кандидат проекта следует подтверждённой метке задачи или явной папке свободного чата.
 * Архив и проект проверяются даже для выдачи, совпадения которой определяет сервер.
 */
function matchesCatalogScope(card: CatalogCard, scope: CatalogScope): boolean {
  const [archived, , filters] = scope;
  const project = filters?.project;

  return card.archived === archived
    && (!project || card.project !== undefined && (card.project ?? '@none') === project);
}

/**
 * Проект без дополнительных условий обслуживается теми же головами, что общий список.
 * Остальные выборки используют серверное решение о совпадении.
 */
function serverCatalogScope([, query, filters]: CatalogScope): boolean {
  return !!query || !!filters && hasChatFilters({ ...filters, project: undefined });
}

/**
 * Кольца строки и проекта показывают одну и ту же занятость.
 * При сжатии обычный ход не идёт, но агент продолжает работать.
 */
function isChatWorking(session: ChatSession): boolean {
  return !!session.sending || !!session.compacting;
}

/**
 * Собираем признаки работы, непрочитанного и ожидания независимо от выбранного проекта и поиска.
 * Для связанной задачи ждём подтверждённую метку, прежде чем отмечать конкретный проект.
 */
function collectProjectActivity(
  sessions: Map<string, ChatSession>,
  waiting: Set<string>,
  heads: Map<string, ChatSession>,
  cards: Map<string, CatalogCard>,
): Map<string, ChatProjectActivity> {
  const activity = new Map<string, ChatProjectActivity>();

  for (const session of sessions.values()) {
    const pending = waiting.has(session.id);
    const working = isChatWorking(session);

    if ((!working && !pending && !session.unread) || session.purpose === 'route-editor') {
      continue;
    }

    const card = cards.get(session.id);
    const project = card ? card.project : catalogProject(session, heads.get(session.id));

    for (const key of project === undefined ? [''] : ['', project ?? '@none']) {
      const status = activity.get(key) ?? {
        unread: false,
        waiting: false,
        working: false,
      };

      status.unread ||= !!session.unread;
      status.waiting ||= pending;
      status.working ||= working;
      activity.set(key, status);
    }
  }

  return activity;
}

/**
 * Речь приезжает и внутри chat-store snapshot, и отдельным settings/SSE-ответом.
 * Нормализуем в одном месте: старый/частичный сервер не должен включить облачный путь
 * невалидным значением или уронить композер отсутствующим `local`.
 */
export function normalizeSpeechSnapshot(
  payload: unknown, previous: SpeechSnapshot = DEFAULT_SPEECH,
): SpeechSnapshot {
  const source = isRecord(payload) ? payload : {};
  const candidate = source.speech || source.settings || source;
  const raw = isRecord(candidate) ? candidate : {};
  const givenPrevious = previous || {};
  const prev = {
    ...DEFAULT_SPEECH,
    ...givenPrevious,
    local: { ...DEFAULT_SPEECH.local, ...(givenPrevious.local || {}) },
    capabilities: { ...DEFAULT_SPEECH.capabilities, ...(givenPrevious.capabilities || {}) },
  };
  const engine = raw.engine === 'browser' || raw.engine === 'whisper'
    ? raw.engine
    : prev.engine;
  const browserProcessing = raw.browserProcessing === 'local' || raw.browserProcessing === 'auto'
    ? raw.browserProcessing
    : prev.browserProcessing;
  const language = ['ru', 'en', 'auto'].includes(String(raw.language))
    && typeof raw.language === 'string' ? raw.language : prev.language;
  const candidateCapabilities = source.capabilities || raw.capabilities || prev.capabilities;
  const capabilitiesRaw = isRecord(candidateCapabilities) ? candidateCapabilities : {};
  const capabilityLocal = capabilitiesRaw.local;
  const local = isRecord(raw.local)
    ? raw.local
    : (isRecord(capabilityLocal) ? capabilityLocal : prev.local);
  const capabilityLocalDetails: Record<string, unknown> = isRecord(capabilityLocal)
    ? capabilityLocal : local;
  const revision = raw.revision ?? source.revision;
  const nullableEnum = (value: unknown, allowed: string[], fallback: string | null) => (
    value === null || (typeof value === 'string' && allowed.includes(value)) ? value : fallback
  );
  const nullableInt = (value: unknown, min: number, max: number, fallback: number | null) => (
    value === null || (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max)
      ? value : fallback
  );

  return {
    engine,
    browserProcessing,
    browserAutoConsent: raw.browserAutoConsent === undefined
      ? !!prev.browserAutoConsent
      : raw.browserAutoConsent === true,
    language,
    dictionary: typeof raw.dictionary === 'string' ? raw.dictionary : (prev.dictionary || ''),
    quality: ['fast', 'balanced', 'accurate'].includes(String(raw.quality))
      && typeof raw.quality === 'string' ? raw.quality : prev.quality,
    videoQuality: ['fast', 'balanced', 'accurate'].includes(String(raw.videoQuality))
      && typeof raw.videoQuality === 'string'
      ? raw.videoQuality : prev.videoQuality,
    model: nullableEnum(raw.model, ['small', 'medium', 'large-v3', 'large-v3-turbo'], prev.model),
    videoModel: nullableEnum(
      raw.videoModel, ['small', 'medium', 'large-v3', 'large-v3-turbo'], prev.videoModel,
    ),
    device: ['auto', 'cpu', 'cuda'].includes(String(raw.device))
      && typeof raw.device === 'string' ? raw.device : prev.device,
    computeType: nullableEnum(
      raw.computeType, ['int8', 'int8_float16', 'float16', 'float32'], prev.computeType,
    ),
    beamSize: nullableInt(raw.beamSize, 1, 10, prev.beamSize),
    vadSilenceMs: typeof raw.vadSilenceMs === 'number' && Number.isInteger(raw.vadSilenceMs)
      && raw.vadSilenceMs >= 100 && raw.vadSilenceMs <= 5000
      ? raw.vadSilenceMs : prev.vadSilenceMs,
    conditionOnPreviousText: typeof raw.conditionOnPreviousText === 'boolean'
      ? raw.conditionOnPreviousText : prev.conditionOnPreviousText,
    resident: typeof raw.resident === 'boolean' ? raw.resident : prev.resident,
    keepAliveMin: typeof raw.keepAliveMin === 'number' && Number.isInteger(raw.keepAliveMin)
      && raw.keepAliveMin >= 0 && raw.keepAliveMin <= 60
      ? raw.keepAliveMin : prev.keepAliveMin,
    local: {
      ready: local?.ready === true,
      reason: typeof local?.reason === 'string' ? local.reason : '',
    },
    capabilities: {
      models: Array.isArray(capabilitiesRaw.models)
        ? capabilitiesRaw.models : (prev.capabilities?.models || []),
      cuda: isRecord(capabilitiesRaw.cuda)
        ? capabilitiesRaw.cuda : (prev.capabilities?.cuda || { state: 'probe_failed', reason: '' }),
      languages: Array.isArray(capabilitiesRaw.languages)
        ? capabilitiesRaw.languages : (prev.capabilities?.languages || ['ru', 'en', 'auto']),
      lastDictionaryMeasure: capabilitiesRaw.lastDictionaryMeasure
        ?? prev.capabilities?.lastDictionaryMeasure ?? null,
      resident: capabilitiesRaw.resident ?? prev.capabilities?.resident ?? null,
      benchmark: isRecord(capabilitiesRaw.benchmark)
        ? capabilitiesRaw.benchmark : (prev.capabilities?.benchmark || null),
      local: {
        ready: capabilityLocalDetails?.ready === true,
        reason: typeof capabilityLocalDetails?.reason === 'string' ? capabilityLocalDetails.reason : '',
        checks: Array.isArray(capabilityLocalDetails?.checks) ? capabilityLocalDetails.checks : [],
      },
    },
    // CAS revision выдаётся как opaque-токен: его нельзя
    // приводить к числу или получится fail-open consent из stale-окна.
    revision: typeof revision === 'string' && revision ? revision : (prev.revision || ''),
  };
}
// Старое браузерное хранилище — остаётся только как источник одноразовой миграции.
const LS_KEY = 'grigdesk-chat-v2';

/**
 * Ошибка HTTP сохраняет статус и тело для прежних ветвей CAS и восстановления сессии.
 * Чужой объект или брошенное значение не превращается в доверенный ответ сервера.
 */
function chatFailure(value: unknown) {
  const raw = value !== null && typeof value === 'object' ? value : {};
  const data = 'data' in raw && isRecord(raw.data) ? raw.data : {};
  let decoded: ChatEnvelope = {};

  try {
    decoded = decodeChatEnvelope(data);
  } catch {
    // Неверное тело не меняет контекст сессии; текст ошибки остаётся доступен.
  }

  return {
    status: 'status' in raw && typeof raw.status === 'number' ? raw.status : undefined,
    message: errorMessage(value, ''),
    data: {
      ...decoded,
      error: typeof data.error === 'string' ? data.error : '',
      message: typeof data.message === 'string' ? data.message : '',
    },
  };
}

/**
 * Так сервер отвечает на попытку записать чат, удалённый человеком: памятка об
 * удалении живёт на сервере и переживает рестарт. Единственная правильная реакция —
 * забыть чат целиком вместе со страховочной копией, а не показывать ошибку
 * сохранения и не повторять запрос: ретраи воскрешали удалённый разговор.
 */
function isChatDeletedFailure(failure: ReturnType<typeof chatFailure> | null): boolean {
  return failure?.data?.error === 'chat_deleted';
}

/**
 * Node-тесты могут вернуть объект таймера, браузер возвращает число.
 * Освобождаем удержание процесса только там, где такая возможность существует.
 */
function unrefTimer(timer: unknown): void {
  if (isRecord(timer) && typeof timer.unref === 'function') {
    timer.unref();
  }
}

function uid() {
  return `s${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
}


/**
 * Выбирает сохраняемую часть стора с прежними значениями по умолчанию.
 * Локальные runtime-поля не становятся частью загруженной истории.
 */
function pickStore(j: ChatStoreData | null) {
  return {
    sessions: Array.isArray(j?.sessions) ? j.sessions : [],
    archived: Array.isArray(j?.archived) ? j.archived : [],
    activeId: j?.activeId || null,
    // Пусто = «ещё не выбирали»: модель нового чата возьмётся из реестра (см. defaultModelId).
    defModel: j?.defModel || '',
    defModelRef: j?.defModelRef || null,
    defEffort: j?.defEffort || '',
    // Режим прав по умолчанию для новых чатов (пусто = как решит сервер по странице).
    defMode: j?.defMode || '',
    defWorkdir: normalizeChatWorkdir(j?.defWorkdir) || { kind: 'grigdesk' },
    recentWorkdirs: normalizeRecentWorkdirs(j?.recentWorkdirs),
  };
}

const deletedProjectChoices = new WeakMap<object, Set<string>>();
const workdirSyncEpochs = new WeakMap<object, number>();

/**
 * Поздняя мета не возвращает удалённую регистрацию в выбор нового разговора.
 * Сохранённые рабочие папки самих разговоров этим фильтром не меняются.
 */
function availableWorkdir(store: object, value: unknown) {
  const choice = normalizeChatWorkdir(value);

  return choice?.kind === 'project' && deletedProjectChoices.get(store)?.has(choice.projectId)
    ? { kind: 'grigdesk' as const } : choice;
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelay = 0;
// Ждёт ли записи страховочный снимок (см. _persist): изменилась переписка, а не черновик.
let needSnapshot = false;

interface ChatLoadRuntime {
  pageUsage?: Map<string, boolean>;
  pageJobs: Map<string, Promise<void>>;
  unreadHeadsJob?: Promise<void>;
  searchRefreshJob: Promise<void> | null;

  searchRefreshPending: boolean;
  pageEpochs: Map<string, number>;
  stalePages: Set<string>;
  catalogCards: Map<string, CatalogCard>;
  cardVersions: Map<string, number>;
  optimisticCards: Set<string>;
  pageTails: Map<string, ChatListOrder>;
  deferredPageIds: Map<string, Set<string>>;
  reconcilingCatalog: boolean;
  pageVersions: Map<string, number>;
  filtersEpoch: number;
  rebuildingPages?: Set<string>;
  pullQueue: Map<string, {
    archived: boolean;
    head: unknown;
    timer: ReturnType<typeof setTimeout> | null;
    running: boolean;
    pending: boolean;
  }>;
  olderJobs: Map<string, Promise<void>>;
  windowJobs: Map<string, Promise<void>>;
  candidates: Map<string, { chat: ChatSession; version: string }>;
  viewport: Map<string, boolean>;
  baseKeys: Map<string, string[]>;
  applyingPage: boolean;
  loadingRuns?: Map<string, ChatRunEvent>;
  catalogEpoch: number;
  catalogWrites: number;
  retiredSummaries: Set<string>;
  counterEdits: Map<string, {
    exists: boolean;
    archived: boolean;
    unread: boolean;
    sequence: number;
    confirmed: boolean;
  }>;
  summaryJob: { epoch: number; promise: Promise<void> } | null;
  summaryPending: boolean;
  heads: Map<string, ChatSession>;
  versions: Map<string, string>;
  headOnly: Set<string>;
  epochs: Map<string, number>;
  details: Map<string, Promise<void>>;
  snapshots: Map<string, ChatSession>;
  snapshotSources: Map<string, string>;
  snapshotJobs: Map<string, Promise<void>>;
  snapshotTimer: ReturnType<typeof setTimeout> | null;
  snapshotDelays: Map<string, number>;
  mergedSnapshots: Set<string>;
  importedLegacy: boolean;
  resync: Promise<void> | null;
  resyncedAt: number;
  deliverySeen: Map<string, { chatId: string; at: number }>;
  deleting: Set<string>;
  searchEpoch: number;
  patches: Map<string, Promise<ChatEnvelope | null>>;
  promise: Promise<void> | null;
  controller: AbortController | null;
  resyncControllers: Set<AbortController>;
  disposed: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  delay: number;
  listening: boolean;
  off: Array<() => void>;
  permOff: (() => void) | null;
  resyncTimer: ReturnType<typeof setTimeout> | null;
  resyncDelay: number;
}

const chatLoads = new WeakMap<object, ChatLoadRuntime>();

/**
 * Расхождение метки прочтения или принадлежности архиву с подтверждённой шапкой.
 * Чужая запись (материализация pending, PATCH другого окна) меняет unread молча, и тогда
 * отпечаток «уже отправлено» ложно глушит корректирующий PUT: сервер навсегда держит
 * точку «не прочитано» на ответе, который окно уже показало как прочитанное. Без
 * Архивность не входит в отпечаток ленты, поэтому восстановление тоже требует записи.
 * Без подтверждённой шапки правило не применяется — новый локальный чат ещё не имеет
 * серверного состояния, и сравнивать не с чем.
 */
function chatFlagsDivergedFromHead(
  store: { isArchived(id: string): boolean }, id: string, unread: unknown,
): boolean {
  const head = chatLoadRuntimeFor(store).heads.get(id);

  return !!head && (!!unread !== !!head.unread || store.isArchived(id) !== !!head.archived);
}

/**
 * Загрузка, отмена и повторы принадлежат экземпляру стора, вне сериализуемого state.
 * Сохраняем запись после dispose, чтобы поздний callback не создал новый runtime.
 */
function chatLoadRuntimeFor(store: object): ChatLoadRuntime {
  const key = toRaw(store);
  const existing = chatLoads.get(key);

  if (existing) {
    return existing;
  }

  const runtime: ChatLoadRuntime = {
    pageJobs: new Map(),
    searchRefreshJob: null,
    searchRefreshPending: false,
    pageEpochs: new Map(),
    stalePages: new Set(),
    catalogCards: shallowReactive(new Map<string, CatalogCard>()),
    cardVersions: new Map(),
    optimisticCards: new Set(),
    pageTails: new Map(),
    deferredPageIds: new Map(),
    reconcilingCatalog: false,
    pageVersions: new Map(),
    filtersEpoch: 0,
    pullQueue: new Map(),
    olderJobs: new Map(),
    windowJobs: new Map(),
    candidates: new Map(),
    viewport: new Map(),
    baseKeys: new Map(),
    applyingPage: false,
    catalogEpoch: 0,
    catalogWrites: 0,
    retiredSummaries: new Set(),
    counterEdits: new Map(),
    summaryJob: null,
    summaryPending: false,
    heads: shallowReactive(new Map<string, ChatSession>()),
    versions: new Map(),
    headOnly: new Set(),
    epochs: new Map(),
    details: new Map(),
    snapshots: new Map(),
    snapshotSources: new Map(),
    snapshotJobs: new Map(),
    snapshotTimer: null,
    snapshotDelays: new Map(),
    mergedSnapshots: new Set(),
    importedLegacy: false,
    resync: null,
    resyncedAt: 0,
    deliverySeen: new Map(),
    deleting: new Set(),
    searchEpoch: 0,
    patches: new Map(),
    promise: null,
    controller: null,
    resyncControllers: new Set(),
    disposed: false,
    timer: null,
    delay: 0,
    listening: false,
    off: [],
    permOff: null,
    resyncTimer: null,
    resyncDelay: 0,
  };

  chatLoads.set(key, runtime);

  if ('$dispose' in store && typeof store.$dispose === 'function') {
    const dispose = store.$dispose;

    store.$dispose = () => {
      runtime.disposed = true;
      runtime.heads.clear();
      clearTimeout(runtime.timer ?? undefined);
      clearTimeout(runtime.resyncTimer ?? undefined);
      clearTimeout(runtime.snapshotTimer ?? undefined);
      runtime.pullQueue.forEach((entry) => clearTimeout(entry.timer ?? undefined));
      runtime.pullQueue.clear();
      runtime.controller?.abort();
      runtime.resyncControllers.forEach((controller) => controller.abort());
      runtime.off.forEach((off) => off());
      runtime.permOff?.();
      runtime.off = [];
      runtime.permOff = null;
      dispose.call(store);
    };
  }

  return runtime;
}

/**
 * В UI хранится только категория отказа; сырой ответ сервера не становится подписью.
 * Локальные трубы сообщают потерю сервера через HTTP 503 с кодом состояния связи.
 */
function chatLoadFailure(error: unknown): ChatLoadError {
  const failure = chatFailure(error);

  if (failure.status === 401 || failure.status === 403) {
    return 'access';
  }
  if (failure.status === 503 && ['offline', 'disconnected', 'connecting', 'no_machine']
    .includes(String(failure.data?.error))) {
    return 'network';
  }
  if (error instanceof TypeError) {
    return 'network';
  }
  if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) {
    return 'timeout';
  }

  return 'server';
}

/**
 * Между неудачами ждём всё дольше, но ручные и сетевые события могут опередить паузу.
 * Успех и dispose гасят таймер; отказ доступа требует нового внешнего действия.
 */
function scheduleChatLoad(
  store: {
    loaded: boolean;
    loadError: ChatLoadError | null;
    ensure(): Promise<void>;
  },
  runtime: ChatLoadRuntime,
): void {
  if (runtime.disposed || store.loaded || store.loadError === 'access' || runtime.timer) {
    return;
  }

  runtime.delay = Math.min(runtime.delay ? runtime.delay * 2 : 1000, 30000);
  runtime.timer = setTimeout(() => {
    runtime.timer = null;

    const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';

    if (!runtime.disposed && !hidden) {
      void store.ensure();
    }
  }, runtime.delay);
  unrefTimer(runtime.timer);
}

/**
 * Сверка после переподключения запускается одним hello. Если чтение дельты отказало
 * (медленный сервер после работы с компьютера, обрыв), новый hello не придёт, пока поток
 * жив, и история оставалась бы прежней до F5. Пауза растёт до минуты; новый hello
 * отменяет таймер и возвращает паузу к двум секундам. Успех и dispose завершают повторы.
 */
function scheduleReconnectRetry(
  store: { _afterReconnect(): Promise<void> },
  runtime: ChatLoadRuntime,
): void {
  if (runtime.disposed || runtime.resyncTimer) {
    return;
  }

  runtime.resyncDelay = Math.min(runtime.resyncDelay ? runtime.resyncDelay * 2 : 2000, 60000);
  runtime.resyncTimer = setTimeout(() => {
    runtime.resyncTimer = null;

    if (!runtime.disposed) {
      void store._afterReconnect().catch(() => {});
    }
  }, runtime.resyncDelay);
  unrefTimer(runtime.resyncTimer);
}

// ── Что уже лежит на сервере ──────────────────────────────────────────────────
// id чата → его отпечаток (fingerprintOf) на момент последней УСПЕШНОЙ записи. По этой карте шлём только
// изменившееся: раньше каждое сохранение тащило весь стор одним телом, и когда история
// доросла до лимита запроса, сервер стал отвечать 413 — переписка перестала сохраняться
// совсем, а клиент молча ретраил. Теперь объём запроса не зависит от размера истории.
const historyPersistence = new WeakMap<object, ReturnType<typeof createChatHistoryStepReuseState>>();
const persistenceProjections = new WeakMap<object, ReturnType<typeof createChatPersistenceProjectionCache>>();
const selectionStates = new WeakMap<object, ReturnType<typeof createChatSelectionState>>();

/**
 * Подтверждения и dirty-сигнатуры принадлежат экземпляру стора, а не Pinia-снимку.
 * Поколение данных защищает от позднего ACK после принятого GET или удаления чата.
 * Devtools оборачивает каждый action новым Proxy; runtime использует общий raw-ключ.
 */
function historyPersistenceFor(store: object) {
  const key = toRaw(store);
  let state = historyPersistence.get(key);

  if (!state) {
    state = createChatHistoryStepReuseState();
    historyPersistence.set(key, state);
    selectionStates.set(key, createChatSelectionState());
    persistenceProjections.set(key, createChatPersistenceProjectionCache({
      active: slimOf,
      archived: archivedSlimOf,
      fingerprint: fingerprintOf,
      snapshot: (chat) => snapshotOf(store, chat),
    }));

    const dispose = '$dispose' in store && typeof store.$dispose === 'function' ? store.$dispose : null;

    if (dispose && '$dispose' in store) {
      store.$dispose = () => {
        state?.clear();
        selectionStates.get(key)?.clear();
        selectionStates.delete(key);
        previewCaches.get(key)?.clear();
        persistenceProjections.get(key)?.clear();
        persistenceProjections.delete(key);
        historyPersistence.delete(key);
        dispose.call(store);
      };
    }
  }

  return state;
}

/**
 * Выбор пользователя хранится отдельно от сериализуемого состояния Pinia.
 * Общий lifecycle сохранения освобождает его при загрузке и уничтожении стора.
 */
function selectionStateFor(store: object) {
  historyPersistenceFor(store);

  return selectionStates.get(toRaw(store))!;
}

const previewCaches = new WeakMap<object, ReturnType<typeof createChatListPreviewCache>>();
let sentMeta = '';
let saveWarned = false;

// Перед model POST история и выбранные настройки должны быть подтверждены сервером.
// Предел относится к реальному расхождению настроек: чужие черновики и ответы,
// повышающие общую revision, не требуют повторять уже подтверждённое сохранение.
const CHAT_SAVE_ATTEMPTS = 3;

// ── Доставка хода по протоколу приёма ─────────────────────────────────────────
// Сервер, объявивший turnProtocol, принимает ход коротким POST с устойчивым turnId и
// исполняет его без HTTP-соединения; итог приходит через chats/pending. Раньше POST
// висел весь ход: несколько чатов съедали лимит соединений браузера, а оборванный
// запрос оставлял реплику без исполнителя и без объяснения.
const TURN_PROTOCOL = 1;
// Сколько ждать подтверждения приёма. Дольше — исход неизвестен, и безопасен только
// повтор ТЕМ ЖЕ turnId: сервер узнает его и исполнителя второй раз не запустит.
const ACCEPT_TIMEOUT_MS = 20000;
// Паузы автоматических повторов доставки; когда они кончились — кнопка у реплики.
const REDELIVERY_DELAYS_MS = [1000, 2000, 4000, 8000, 15000, 15000, 15000, 15000];
// Сервер принимает не больше стольких id за один запрос статуса.
const TURN_STATUS_BATCH = 50;
// turnId → таймер следующей попытки доставки.
const redeliveryTimers = new Map<string, ReturnType<typeof setTimeout>>();
// turnId, по которым прямо сейчас летит POST приёма: второй параллельный не нужен.
const postingTurns = new Set<string>();
// turnId → контекст страницы на момент отправки: автоматический повтор несёт тот же.
// Отсутствие записи значит, что реплику отправляло другое окно или окно до F5.
const outgoing = new Map<string, { context: unknown }>();
// Подбор pending и сверка после переподключения — по одному за раз; просьба, пришедшая
// во время прохода, даёт ещё один проход после него (повторные hello, chat-orphan).
let collectJob: Promise<void> | null = null;
let collectAgain = false;
let reconnectJob: Promise<void> | null = null;
let reconnectAgain = false;
// Чужая реплика без подтверждения приёма (её отправляет другое окно): даём владельцу
// время получить ответ и только потом сверяемся с сервером сами — вдруг он умер.
const FOREIGN_DELIVERY_GRACE_MS = 15000;
let reconcileTimer: ReturnType<typeof setTimeout> | null = null;

// Запись истории по чатам: id → { tail, next, force }. Следующий PUT чата ждёт ответа
// на предыдущий, а все просьбы, пришедшие за время полёта, склеиваются в одну.
const chatSaves = new Map<string, {
  tail: Promise<ChatEnvelope | null> | null;
  next: Promise<ChatEnvelope | null> | null;
  force: boolean;
}>();

/**
 * Id отправки: 8–80 символов [A-Za-z0-9_-], как требует сервер. Время в начале
 * упорядочивает id по созданию, случайный хвост делает их уникальными между окнами.
 */
function newTurnId() {
  const random = globalThis.crypto?.randomUUID?.().replace(/-/g, '')
    || `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;

  return `t${Date.now().toString(36)}${random.slice(0, 16)}`;
}

// Запись о доставке реплики для рендера этого окна: чей чат, стадия и номер попытки.
function deliveryOf(chatId: string, state: string, attempt: number) {
  return {
    chatId,
    state,
    attempt,
  };
}

function chatRevisionConflict() {
  const error = new Error(tr('core.chatSelectionConflict'));

  Object.assign(error, { code: 'chat_revision_conflict' });

  return error;
}


/**
 * Распознаёт прежние сетевые отказы и отмену запроса по имени ошибки.
 * Остальные ошибки остаются обычным неуспешным ходом.
 */
function isConnectionError(error: unknown) {
  return error instanceof TypeError
    || (isRecord(error) ? error.name : '') === 'TimeoutError'
    || (isRecord(error) ? error.name : '') === 'AbortError';
}

// Время отправки хранится у самой реплики, а не вычисляется из updatedAt чата:
// последний меняется и после ответа агента, переименования и синхронизации окон.
function messageSentAt(value: unknown) {
  const sentAt = Number(value);

  return Number.isSafeInteger(sentAt) && sentAt > 0 ? sentAt : 0;
}

// Ответ может приехать тремя путями: прямо в send(), из chats/pending после обрыва
// вкладки или синхронизацией истории с другого устройства. Ключи не дают одному ответу
// зазвонить дважды, если пути пересеклись. Set ограничиваем, чтобы долгая вкладка не росла.
const notifiedReplies = new Set<string>();


/**
 * Запоминает ключ уже показанного оповещения независимо от пути доставки.
 * Ограниченный набор не удерживает историю всей долгоживущей вкладки.
 */
function rememberReplyNotice(key: string) {
  if (!key || notifiedReplies.has(key)) {
    return false;
  }

  notifiedReplies.add(key);

  if (notifiedReplies.size > 500) {
    notifiedReplies.delete(notifiedReplies.values().next().value!);
  }

  return true;
}

const historyMessageIndices = new WeakMap<object, number>();

/**
 * Абсолютная позиция legacy-реплики не меняется при prepend старой порции.
 * Сами сообщения не получают сохраняемых служебных полей окна.
 */
function setHistoryMessageIndices(chat: ChatSession): void {
  chat.messages.forEach((message, index) => {
    historyMessageIndices.set(toRaw(message), (chat.historyWindow?.offset || 0) + index);
  });
}

function messageNoticeKey(chatId: string, message: ChatMessage, index: number) {
  return chatReplyKey(chatId, message, historyMessageIndices.get(toRaw(message)) ?? index);
}

/**
 * Свежесть меняется от SSE и не является локальной правкой переписки.
 * В страховке остаются только доказанная граница и подтверждённые ключи.
 */
function savedWindow(window: import('../../../shared/chat/chatPaging.ts').ChatHistoryWindow) {
  const { stale, ...saved } = window;

  return saved;
}

/**
 * В запрос не попадают cursor, local keys и runtime-признаки свежести.
 * Содержимое базы подтверждается сервером под существующей блокировкой чата.
 */
function windowRequestBase(window: import('../../../shared/chat/chatPaging.ts').ChatHistoryWindow) {
  return {
    offset: window.offset,
    prefixHash: window.prefixHash,
    historyEpoch: window.historyEpoch,
    baseEnd: window.baseEnd,
    baseHash: window.baseHash,
  };
}

/**
 * ACK относится к конкретному поколению местной optimistic-правки.
 * Отдельная summary-сверка не ждёт задержанного ответа общего resync.
 */
async function catalogMutation<T>(
  store: { _syncCatalogSummary(): Promise<void> }, id: string, operation: () => Promise<T>,
): Promise<T> {
  const runtime = chatLoadRuntimeFor(store);
  const sequence = runtime.counterEdits.get(id)?.sequence;

  runtime.catalogWrites += 1;
  runtime.catalogEpoch += 1;

  try {
    const result = await operation();
    const entry = runtime.counterEdits.get(id);

    if (entry && entry.sequence === sequence) {
      entry.confirmed = true;
    }

    return result;
  } finally {
    runtime.catalogWrites -= 1;

    if (!runtime.disposed) {
      void store._syncCatalogSummary();
    }
  }
}

// Промежуточная реплика идущего хода — блок без итога: ни ленты шагов, ни прикреплённого финала.
// Оповещение и «непрочитано» относятся к итогу хода; агент, который пишет реплику на каждом
// шаге (GLM, DeepSeek), иначе звонил бы весь ход. Правило то же, что у ленты чата.
function isIntermediateReply(message: ChatMessage) {
  return message?.kind === 'assistant-block'
    && !message.finalAssistantMessageId && !Array.isArray(message.steps);
}

// EventSource может прислать несколько hello подряд. Пропущенный за время
// разрыва speech-settings восстанавливаем одним shared GET, а не по запросу на hello.
let speechSyncPromise: Promise<SpeechSnapshot | null> | null = null;
// GET сверки и SSE идут по разным соединениям. Если за время GET уже применился
// новый снимок (SSE, save или consent), поздний HTTP-ответ не имеет права откатить его.
let speechSnapshotEpoch = 0;

// Чаты, по которым прямо из ЭТОГО окна висит незакрытый запрос сжатия. Нужны, чтобы
// сверка активных ходов (_loadActive) не сняла заморозку под своим же запросом: у сжатия
// нет счётчика inflight, а сервер попадает в список активных не мгновенно.
const compactInflight = new Set<string>();

// Явный reset исполнителя с server-owned binding меняет серверную сессию и потому
// является асинхронным.
// Карта не даёт отправить сообщение в коротком окне между нажатием «сбросить» и
// подтверждением сервера, а повторный reset того же чата присоединяется к первому.
const sessionResetJobs = new Map<string, Promise<boolean>>();

// Кто именно пишет — чтобы не принимать собственное эхо. Своё изменение уже в сторе,
// а серверная копия по нему прилетает тем же событием, что и чужая (см. `chat-store`).
const WINDOW_ID = `w${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

// Лента живёт скользящим окном, как и её копия на сервере: длинный ход даёт тысячи
// шагов, и без вытеснения окно (а с ним и DOM списка) растёт весь ход. Держим хвост —
// начало давно уехало за экран, а свежее и есть признак, что агент жив.
const MAX_STEPS = 400;

// Вытеснение не молчит: место самого старого шага занимает строка-счётчик, иначе живая
// лента выглядит полным отчётом о ходе, из которого начало уже выброшено. Копия
// серверной арифметики (`lib/chat/streamSteps.ts` → `pushChatStep`): стор грузят
// офлайн-тесты подменой импортов в исходнике, поэтому общий модуль сюда не завезёшь.
function pushStep(steps: ChatStep[], step: ChatStep) {
  steps.push(step);

  if (steps.length <= MAX_STEPS) {
    return;
  }

  const removed = steps.splice(0, steps.length - (MAX_STEPS - 1));
  // Прежняя метка уехала вместе с вытесненными шагами — её счётчик продолжаем.
  const dropped = (removed.find((s) => s.truncated)?.dropped || 0)
    + removed.filter((s) => !s.truncated).length;

  steps.unshift({
    k: 'note',
    level: 'warn',
    truncated: true,
    dropped,
    text: tr('core.coreRannieShagiHodaSkryty', { dropped }),
    at: Date.now(),
  });
}

// Выжимка после сжатия едет агенту первым блоком следующего сообщения. Формат блока
// знает только это окно, поэтому и снимать его — здесь же: сервер запоминает в pending
// весь текст запроса как «вопрос пользователя», а в переписке блоку не место — там уже
// есть и вся история, и плашка о сжатии.
const SEED_OPEN = '[Выжимка предыдущего разговора — продолжаем с этого места]';
const SEED_CLOSE = '[/Выжимка]';

function withSeed(seed: string, text: string) {
  return seed ? `${SEED_OPEN}\n${seed}\n${SEED_CLOSE}\n\n${text}` : text;
}


/**
 * Убирает только служебный префикс сжатого контекста из текста человека.
 * Обычный текст и незакрытый префикс остаются по прежним правилам.
 */
function stripSeed(userText: unknown) {
  const text = String(userText || '');

  if (!text.startsWith(SEED_OPEN)) {
    return text;
  }

  const end = text.indexOf(`\n${SEED_CLOSE}\n\n`);

  return end < 0 ? text : text.slice(end + SEED_CLOSE.length + 3);
}
// Сама выжимка из текста запроса: итог принятого хода, сбросившего сессию, обязан
// вернуть её в ожидание — окно, отправлявшее ход, могло уже перезагрузиться.
function seedOf(userText: unknown) {
  const text = String(userText || '');

  if (!text.startsWith(SEED_OPEN)) {
    return '';
  }

  const end = text.indexOf(`\n${SEED_CLOSE}\n\n`);

  return end < 0 ? '' : text.slice(SEED_OPEN.length + 1, end);
}

// Рантайм-поля чата: живут только в окне и на сервер не едут (см. slimOf). При замене
// чата серверной копией их надо сохранить — иначе принятое чужое изменение погасило бы
// «думает…»/кольцо и стёрло ленту шагов идущего прямо сейчас хода.
const RUNTIME_KEYS = [
  'workdirChanging', 'workdirProposal', 'workdirPreview', 'workdirInitializing',
  'workdirImplicit', 'sending', 'compacting', 'stopping', 'progressTokens', 'progressTokensEstimate',
  'turnStartedAt', 'steps', 'error', 'inflight', 'offline',
  'sessionResetting', 'sessionResetFailed', 'liveContext', 'liveContextUsage', 'liveContextCache',
] as const;


/**
 * Выбирает только runtime-поля сессии перед объединением с историей.
 * Отсутствующее поле не подменяется явным undefined.
 */
function runtimeOf(s: ChatSession) {
  const out: Record<string, unknown> = {};

  for (const k of RUNTIME_KEYS) {
    if (s?.[k] !== undefined) {
      out[k] = s[k];
    }
  }

  return out;
}

/**
 * Начало идущего хода по часам ЭТОГО окна из длительности, которую назвал сервер.
 * Ноль — длительности нет (старый сервер или мусор): таймер молчит, а не выдумывает.
 */
function turnStartFromElapsed(elapsedMs: unknown, now = Date.now()) {
  if (typeof elapsedMs !== 'number' || !Number.isFinite(elapsedMs) || elapsedMs < 0) {
    return 0;
  }

  return now - Math.floor(elapsedMs);
}

// Порядок чатов в сторе — как у сервера (по времени создания): иначе вкладки прыгали бы
// в зависимости от того, каким путём чат попал в окно — загрузкой или досинхронизацией.
function insertByCreated(list: ChatSession[], chat: ChatSession) {
  const at = chat.createdAt || 0;
  const i = list.findIndex((c) => (c.createdAt || 0) > at);

  if (i < 0) {
    list.push(chat);
  } else {
    list.splice(i, 0, chat);
  }
}

const CONTEXT_CACHE_STATUSES = new Set(['reported', 'unavailable', 'not-applicable']);

/**
 * Кэш контекста — снимок одного model request, а не накопительный счётчик сессии.
 * Границу provider-а держим строгой: неизвестный статус и кривые числа не должны
 * превращаться в нулевой cache miss или выдуманную экономию.
 */
export function normalizeContextCache(input: unknown): ContextCache {
  const value = isRecord(input) ? input : {};
  const status = value?.scope === 'request' && CONTEXT_CACHE_STATUSES.has(String(value?.status))
    ? value.status
    : 'unavailable';
  const normalized: ContextCache = { scope: 'request', status: String(status) };

  if (status !== 'reported') {
    return normalized;
  }

  for (const key of ['readTokens', 'writeTokens', 'uncachedTokens'] as const) {
    if (typeof value[key] === 'number' && Number.isSafeInteger(value[key]) && value[key] >= 0) {
      normalized[key] = value[key];
    }
  }

  return Object.keys(normalized).length > 2
    ? normalized
    : { scope: 'request', status: 'unavailable' };
}

/**
 * Неотправленные вложения черновика — те же ссылки на серверные файлы, что уходят в
 * историю вместе с сообщением. Абсолютный путь с диска, который отдаёт загрузка,
 * в JSON чата не кладём; мусорные записи старых или чужих копий отбрасываем.
 */
function draftAttachmentsOf(value: unknown) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter((a): a is Record<string, unknown> & { file: string } => (
      isRecord(a) && typeof a.file === 'string' && !!a.file
    ))
    .map((a) => ({
      file: a.file,
      name: String(a.name || a.file),
      url: String(a.url || ''),
      mime: String(a.mime || ''),
    }));
}

/**
 * Чат в том виде, в каком он едет на сервер: без рантайм-полей (sending/error/steps).
 * Пустые вложения черновика не пишем — запись чата без черновика не меняется.
 */
function slimOf(s: ChatRecord) {
  return {

    workdir: s.workdir,
    workdirState: s.workdirState,

    id: s.id,
    taskId: s.taskId,
    title: s.title,
    model: s.model,
    modelRef: s.modelRef || null,
    // Служебные рабочие чаты (например Debug) остаются обычными пользовательскими
    // чатами, но эта устойчивая метка позволяет повторной кнопке открыть тот же
    // разговор вместо размножения сессий. По заголовку связывать нельзя — он редактируемый.

    purpose: s.purpose || '',
    sourceChatId: s.sourceChatId || null,

    ...(s.logicalIdentity ? { logicalIdentity: s.logicalIdentity } : {}),

    schema: s.schema,
    surface: s.surface,
    revision: s.revision,

    effort: s.effort,
    ...(s.speed !== undefined ? { speed: s.speed } : {}),
    mode: s.mode || '',
    modeSelection: s.modeSelection,

    messages: s.messages,
    ...(s.historyWindow ? { historyWindow: savedWindow(s.historyWindow), windowRefs: s.windowRefs } : {}),
    ...(s.clearHistory ? { clearHistory: true } : {}),
    sessionId: s.sessionId,
    contextTokens: s.contextTokens,

    contextWindow: s.contextWindow || 0,
    contextMetric: s.contextMetric || '',

    contextIsEstimate: !!s.contextIsEstimate,

    totalInputTokens: s.totalInputTokens || 0,
    cachedInputTokens: s.cachedInputTokens || 0,

    contextCache: normalizeContextCache(s.contextCache),
    // Выжимка после сжатия у исполнителя без родного компакта: ждёт следующего
    // сообщения, чтобы уехать первой в новую сессию. Обязана переживать F5 — иначе
    // сжатие превратилось бы в потерю памяти агента.

    pendingSeed: s.pendingSeed || '',

    compactedAt: s.compactedAt || 0,

    draft: s.draft || '',
    ...(s.draftAttachments?.length ? { draftAttachments: s.draftAttachments } : {}),
    unread: !!s.unread,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,

  };
}

// Лента шагов хода, переехавшая в сообщение (`msg.steps`), занимает основную часть
// большой истории. Всё, что сериализуется на каждое сохранение, обязано считаться
// БЕЗ неё, иначе главный поток встаёт на сотни
// миллисекунд — в том числе прямо во время набора текста (черновик сохраняется тем же
// путём). На сервер шаги при этом едут как обычно: экономим на служебных копиях, не на
// самих данных.
function stripSteps(chat: ChatHistorySnapshot) {
  const messages = (chat.messages || []).map((m) => {
    if (!m?.steps) {
      return m;
    }

    const { steps, ...rest } = m;

    return rest;
  });

  return { ...chat, messages };
}

/**
 * Подтверждённые steps представлены refs, а новые сохраняются целиком.
 * Потерянный ACK не превращает единственную новую ленту в пустую страховку.
 */
function snapshotOf(store: object, chat: ChatHistorySnapshot): ChatHistorySnapshot {
  if (!chat.historyWindow) {
    return stripSteps(chat);
  }

  const request = historyPersistenceFor(store).request(chat, 1, null);

  return { ...request.chat, windowRefs: request.reuseSteps || chat.windowRefs };
}

/**
 * Отпечаток чата — ответ на единственный вопрос: «эта версия уже уехала на сервер?».
 * Шаги заменены своим числом; замены массивов ловит отдельная dirty-сигнатура ссылок и версий.
 * Неизменяемые исторические тела не обходятся при служебном сравнении. Полный
 * `JSON.stringify` большой истории заметно блокировал КАЖДОЕ сохранение и держал вторую
 * копию тех же строк в карте `sentChats`.
 */
function fingerprintOf(chat: ChatHistorySnapshot) {
  const finish = startChatPerformance('chat.fingerprint', () => ({ messages: chat.messages?.length || 0 }));
  const messages = (chat.messages || []).map((m) => (Array.isArray(m.steps) && m.steps.length
    ? { ...m, steps: m.steps.length }
    : m));

  const result = JSON.stringify({ ...chat, messages });

  finish();

  return result;
}


/**
 * Применяет подтверждённые метаданные записи к тому же объекту чата.
 * Optional-поля меняются только при собственном ключе ответа сервера.
 */
function applySaveAck(
  session: ChatRecord | null,
  response: Pick<ChatEnvelope,
    'revision' | 'schema' | 'surface' | 'modelRef' | 'modelRefState'
    | 'workdir' | 'taskId' | 'workdirState' | 'sessionId' | 'pendingSeed' | 'pinned'> | null,
  { runtimeOnly = false, preserveModel = false } = {},
) {
  if (!session || !response) {
    return;
  }
  if (!runtimeOnly && Number.isSafeInteger(response.revision)) {
    session.revision = response.revision;
  }
  if (!runtimeOnly && typeof response.pinned === 'boolean') {
    session.pinned = response.pinned;
  }
  if (!runtimeOnly && Number.isSafeInteger(response.schema)) {
    session.schema = response.schema;
  }
  if (!runtimeOnly && response.surface) {
    session.surface = response.surface;
  }
  if (!runtimeOnly && !preserveModel && response.modelRef) {
    session.modelRef = response.modelRef;
  }
  if (!runtimeOnly && !preserveModel && response.modelRefState) {
    session.modelRefState = response.modelRefState;
  }

  if (Object.hasOwn(response, 'taskId')) {
    clearPreviousTaskTitle(session, response.taskId);
  }

  for (const key of ['workdir', 'taskId', 'workdirState', 'sessionId', 'pendingSeed'] as const) {
    if (Object.hasOwn(response, key)) {
      Object.assign(session, { [key]: response[key] });
    }
  }
}

/**
 * Ответ о новой привязке может прийти в окно с черновиком до полной сверки истории.
 * Исторический номер прежней задачи при этом перестаёт быть подписью чата.
 */
function clearPreviousTaskTitle(session: ChatRecord, taskId: ChatRecord['taskId']): void {
  if (String(session.taskId || '') !== String(taskId || '')
    && isChatTaskTitlePlaceholder(session.title, session.taskId)) {
    session.title = '';
  }
}

function selectedModel(session: ChatRecord | null) {
  return session?.modelRef || session?.model || '';
}

/**
 * Пустой снимок при старте не доказывает отсутствие выбранной модели.
 * После ожидания читаем текущий выбор заново: человек мог изменить его за это время.
 */
async function requestModel(session: ChatRecord) {
  const providers = useProvidersStore();
  let resolved = providers.modelOf(selectedModel(session));

  if (!resolved.provider || !resolved.model) {
    await providers.ensureModel(selectedModel(session));
    resolved = providers.modelOf(selectedModel(session));
  }

  if (!resolved.provider || !resolved.model) {
    throw new Error(tr('core.coreVybrannayaModelNedostupnaV'));
  }

  return {
    ...resolved,
    provider: resolved.provider,
    model: resolved.model,
  };
}

const CODEX_CONTEXT_METRIC = 'active-input-v1';

function metricNumber(value: unknown, { positive = false } = {}) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)
    || value < 0 || (positive && value <= 0)) {
    return null;
  }

  return value;
}

/**
 * Живые поля не записываем в историю. Цифра, окно и достоверность меняются вместе,
 * а событие только со счётчиком вывода оставляет снимок последнего запроса на месте.
 */
function applyLiveContextUsage(session: ChatSession, payload: ChatResult | ChatRunEvent) {
  const usage = normalizeContextUsage(payload);

  if (Object.keys(usage).length) {
    session.liveContextUsage = { ...session.liveContextUsage, ...usage };

    if (usage.contextTokens !== undefined) {
      session.liveContext = usage.contextTokens;
    }
  }
  if (Object.hasOwn(payload, 'contextCache')) {
    session.liveContextCache = normalizeContextCache(payload.contextCache);
  }
}

function isCodexChat(session: ChatRecord) {
  return session?.modelRef?.provider === 'codex'
    || /^(?:gpt-|codex-)/i.test(String(session?.model || ''));
}

/** Одна точка применения метрик: обычный ответ и orphan после обрыва не расходятся. */

/**
 * Применяет метрики ответа одинаково для прямого и восстановленного хода.
 * Отсутствующие счётчики не стирают уже известные значения.
 */
function applyContextUsage(session: ChatSession, payload: ChatResult | null | undefined) {
  if (!session || !payload) {
    return;
  }

  Object.assign(session, normalizeContextUsage(payload));

  const total = metricNumber(payload.totalInputTokens);

  if (total !== null) {
    session.totalInputTokens = total;
  }

  const cached = metricNumber(payload.cachedInputTokens);

  if (cached !== null) {
    session.cachedInputTokens = cached;
  }
  if (Object.hasOwn(payload, 'contextCache')) {
    session.contextCache = normalizeContextCache(payload.contextCache);
  }
}

// Итог удавшегося сжатия — один и тот же, откуда бы он ни приехал: ответом на свой
// запрос или через pending, если окно перезагрузили посреди сжатия. Два пути (какой —
// решает исполнитель на сервере):
//   native  — CLI сжал разговор сам, сессия та же, ничего больше делать не надо;
//   summary — сервер вернул выжимку; сессию обнуляем, выжимка ждёт в pendingSeed и
//             уедет первой в новую сессию вместе со следующим сообщением.
// Точный размер контекста после сжатия не знает никто: ход сжатия читал ещё СТАРУЮ
// переписку. Поэтому обнуляем счётчик и ждём следующего обычного хода — он измерит.
function applyCompactResult(session: ChatSession, result: ChatResult, before: number) {
  if (result.compact?.kind === 'summary') {
    if (!result.compact.seed) {
      throw new Error(tr('core.coreServerNeVernulVyzhimku'));
    }

    session.pendingSeed = result.compact.seed;
    session.sessionId = null;
  }

  session.contextTokens = 0;
  session.contextWindow = 0;
  session.contextMetric = '';
  session.contextIsEstimate = false;
  session.totalInputTokens = 0;
  session.cachedInputTokens = 0;
  session.contextCache = normalizeContextCache(null);
  session.liveContextUsage = null;
  session.liveContextCache = null;
  session.compactedAt = Date.now();
  session.messages.push({
    role: 'note',
    text: tr(
      'core.coreKontekstSzhatByloTolocalestringru',
      { toLocaleStringru: before.toLocaleString(uiLocalePort.value) },
    ),
  });
}

/** Обнулить provider session и её метрики. Выжимку выбрасываем только при явном reset:
 * после аварийного сброса/stop она всё ещё нужна следующей чистой сессии. */
function clearSessionContext(session: ChatSession | null, { discardSeed = false } = {}) {
  if (!session) {
    return;
  }

  session.sessionId = null;
  session.contextTokens = 0;
  session.contextWindow = 0;
  session.contextMetric = '';
  session.contextIsEstimate = false;
  session.totalInputTokens = 0;
  session.cachedInputTokens = 0;
  session.contextCache = normalizeContextCache(null);
  session.liveContext = 0;
  session.liveContextUsage = null;
  session.liveContextCache = null;

  if (discardSeed) {
    session.pendingSeed = '';
    session.compactedAt = 0;
  }
}

// Архив сохраняем тем же узким снимком, что и активный чат, плюс момент закрытия.
// Сам объект в памяти может продолжать получать ответ агента уже после архивирования,
// но рантайм-поля (sending/error/steps) в файл истории попадать не должны.
function archivedSlimOf(s: ChatRecord) {
  return { ...slimOf(s), closedAt: s.closedAt || s.updatedAt || s.createdAt || Date.now() };
}

// ── Страховочный снимок истории в браузере ────────────────────────────────────
// Сервер пишет историю в файлы, но между «ответ пришёл» и «PUT долетел» есть окно:
// если в него попадает рестарт сервера, последний ответ пропадает. Снимок закрывает
// именно это окно — при загрузке берём его, если он свежее серверного.
const SNAP_KEY = 'grigdesk-chat-snapshot';
// Сколько последних чатов оставляем, когда снимок целиком не влез в квоту.
const SNAP_FALLBACK_CHATS = 20;

// Снимок страхует ПОСЛЕДНИЙ ОТВЕТ, а не архив лент шагов, поэтому шаги в него не идут:
// без них большая история уменьшается на порядок и помещается в квоту localStorage.
// До этой правки обе попытки записи падали с QuotaExceededError — то есть страховки не
// существовало вовсе, а платили за неё сотнями миллисекунд блокировки главного потока.
/**
 * Полный страховочный снимок переиспользует JSON неизменённых чатов без обхода их сообщений.
 * При нехватке квоты сохраняется прежний fallback: двадцать последних разговоров целиком.
 */
function writeSnapshot(payload: Record<string, unknown> & { sessions: ChatHistorySnapshot[] },
  projections: {
    sessions: Array<{ snapshot: { value: string } }>;
    archived: Array<{ snapshot: { value: string } }>;
  }) {
  const finish = startChatPerformance('chat.snapshot', () => ({
    chats: projections.sessions.length + projections.archived.length,
    chars: [...sessions, ...archived].reduce((sum, json) => sum + json.length, 0),
  }));
  const sessions = projections.sessions.map((entry) => entry.snapshot.value);
  const archived = projections.archived.map((entry) => entry.snapshot.value);

  try {
    localStorage.setItem(SNAP_KEY, stringifyChatStoreSnapshot(payload, sessions, archived));
  } catch {
    // Не влезло — оставляем последние чаты целиком. По СООБЩЕНИЯМ резать бесполезно:
    // типичная история короче такого лимита, поэтому прежний `slice(-30)` почти не
    // уменьшал снимок и вторая попытка падала ровно там же, где первая.
    try {
      const recent = (payload.sessions || []).map((chat, index) => ({ chat, index }))
        .sort((a, b) => Number(b.chat.updatedAt || 0) - Number(a.chat.updatedAt || 0))
        .slice(0, SNAP_FALLBACK_CHATS);
      const json = stringifyChatStoreSnapshot(payload, recent.map(({ index }) => sessions[index]!), []);

      localStorage.setItem(SNAP_KEY, json);
    } catch {
      // localStorage недоступен — работаем без страховки.
    }
  }

  finish();
}


/**
 * Читает страховочный снимок через общую проверку оболочки истории.
 * Повреждение JSON или отказ storage возвращают прежний пустой fallback.
 */
function readSnapshot() {
  try {
    return decodeChatEnvelope(JSON.parse(localStorage.getItem(SNAP_KEY) || 'null'));
  } catch {
    return null;
  }
}

/**
 * Выбрасывает один чат из страховочного снимка навсегда — чат удалён на сервере.
 * Без этого удалённая копия пережидала удаление в localStorage, и следующая
 * загрузка ставила её в очередь восстановления, воскрешая разговор на всех устройствах.
 */
function dropSnapshotEntry(id: string) {
  try {
    const stored = readSnapshot();

    if (!stored) {
      return;
    }

    const sessions = (stored.sessions || []).filter((entry) => entry.id !== id);
    const archived = (stored.archived || []).filter((entry) => entry.id !== id);

    if (sessions.length === (stored.sessions || []).length
      && archived.length === (stored.archived || []).length) {
      return;
    }

    stored.sessions = sessions;
    stored.archived = archived;
    localStorage.setItem(SNAP_KEY, JSON.stringify(stored));
  } catch {
    // Недоступный storage не мешает остальной уборке: снимок перезапишет следующая запись.
  }
}

/**
 * «Возраст» состояния — самое свежее изменение среди чатов. По нему решаем,
 * кто новее: серверная копия или локальный снимок (в другом окне могли писать).
 */
function stampOf(store: ChatStoreData | null) {
  return Math.max(0, ...(store?.sessions || []).map((s) => s.updatedAt || 0));
}

// «Разрешать до конца сессии»: chatKey → Set(инструментов). Только в памяти —
// умирает с перезагрузкой страницы, в allowlist навсегда ничего не попадает.
const permAutoAllow: Record<string, Set<string>> = {};

/** Внешняя страница всегда требует отдельного ручного завершения и не запоминается. */
function canRememberPermission(req: ChatRequest) {
  return req?.canRemember !== false && req?.input?.kind !== 'external_url';
}

export const useChatStore = defineStore('chat', {
  // pending — ВСЕ висящие спросы агентов, pid → запрос: `kind: 'perm'` (разрешение на
  // действие) либо `kind: 'question'` (вопрос по существу, AskUserQuestion). Карта, а не
  // одно поле: агенты работают в нескольких чатах сразу, и новый спрос не должен затирать
  // предыдущий — каждый висит, пока на него не ответят.
  // saveError — история не пишется на сервер (см. _saveFailed). В чате НЕ рисуется:
  // состояние общее, а плашка в открытом чате висела бы в каждом. Наружу идёт разовым
  // оповещением, текст ошибки хранится здесь.
  // compactWindow — порог сжатия контекста из настроек сервера (0 = «не вмешиваться»).
  // Держим в сторе, а не в компоненте: по нему кольцо контекста красится в каждом чате.
  // turnProtocol — сервер принимает ходы по turnId (0 — старый синхронный запуск).
  // deliveries — turnId → { chatId, state, attempt }: доставка реплик, приём которых сервер
  // ещё не подтвердил. posting — POST летит, retrying — связи нет, повторяем тем же id,
  // lost — сервер этот ход не знает (F5 до приёма, повторы кончились): нужна кнопка.
  // Только для рендера этого окна: в историю едет лишь `delivery` у самой реплики.
  state: (): ChatState => ({
    ...pickStore(null),
    pagingEnabled: false,
    filtersProtocol: 0,
    projectFiltersProtocol: 0,
    catalogMutationVersion: 0,
    catalogPages: {},
    catalogSummary: {
      active: 0,
      archived: 0,
      unread: 0,
      waiting: 0,
      epoch: '',
      sequence: 0
    },
    openedChatIds: [],
    historyPaging: {},
    messageLoads: {},
    search: {
      query: '',
      archived: false,
      filters: { ...EMPTY_CHAT_FILTERS },
      loading: false,
      error: '',
      matches: {},
    },
    loaded: false,
    loading: false,
    loadError: null,
    revealRequest: '',
    pending: {},
    saveError: null,
    snapshotRecovery: {},
    compactWindow: 0,
    speech: normalizeSpeechSnapshot(null),
    turnProtocol: 0,
    workdirProtocol: 0,
    historyStepReuseProtocol: 0,
    deliveries: {},
    inTurnProtocol: 0,
    inTurnRuns: {},
    runtimeRuns: {},
    runRevisions: {},
    activeRequest: 0,
    inTurnAttempts: {},
    inTurnError: '',
  }),
  getters: {
    _sessionsById: (s) => indexChats(s.sessions),
    _archivedById: (s) => indexChats(s.archived || []),
    loadErrorMessage: (s) => {
      const messages = {
        network: messageRef('core.chatListLoadNetwork'),
        timeout: messageRef('core.chatListLoadTimeout'),
        server: messageRef('core.chatListLoadServer'),
        access: messageRef('core.chatListLoadAccess'),
      };

      return s.loadError ? messages[s.loadError] : null;
    },
    // На странице «Чаты» можно открыть архивный разговор для чтения, не возвращая
    // его в активные. Поэтому выбранный чат и поиск по id смотрят в оба списка;
    // принадлежность к архиву по-прежнему задаётся только самим списком.
    active(): ChatSession | null {
      const session = this.session(this.activeId || '');

      return session?.purpose === 'route-editor' ? null : session;
    },
    session(): (id: string) => ChatSession | null {
      return (id) => this._sessionsById.get(id) || this._archivedById.get(id) || null;
    },
    inTurnFor: (s) => (id: string) => s.inTurnRuns[id] || null,
    runtimeFor: (s) => (id: string) => s.runtimeRuns[id] || null,
    isArchived(): (id: string) => boolean {
      return (id) => this._archivedById.has(id);
    },
    /**
     * Индекс строится один раз на снимок доски и порядок включённых трекеров.
     * Как в селекте, при совпадении номера используется первая доска с этим номером.
     */
    _taskTitles(): ReadonlyMap<string, string> {
      const titles = new Map<string, string>();
      const boards = chatTaskBoards(useBoardStore().data?.tasks, useTrackersStore().catalog, '');

      for (const board of boards) {
        for (const option of board.options) {
          if (!titles.has(option.task)) {
            titles.set(option.task, option.title);
          }
        }
      }

      return titles;
    },
    /**
     * Шапка, список и уведомления показывают одно имя. Доска обновляет имя по умолчанию
     * реактивно, поэтому её загрузка и переименование задачи не требуют записи истории.
     */
    tabLabel(): (sess: ChatRecord) => string {
      return (sess) => {
        if (sess.title?.trim() && !isChatTaskTitlePlaceholder(sess.title, sess.taskId)) {
          return sess.title;
        }

        return sess.taskId ? this._taskTitles.get(String(sess.taskId))
          || tr('core.chatId', { id: sess.taskId }) : tr('core.chatNovyyChat');
      };
    },
    knownUnreadCount(): number {
      const unread = (chat: ChatSession) => chat.unread && chat.purpose !== 'route-editor';

      return this.sessions.filter(unread).length + this.archived.filter(unread).length;
    },
    /**
     * Ответ мог прийти после архивирования чата, поэтому сводка включает обе области.
     * До подтверждения сервера применяем к сводке локальные отметки прочтения.
     */
    unreadCount(): number {
      void this.catalogMutationVersion;

      if (!this.pagingEnabled) {
        return this.knownUnreadCount;
      }

      let count = this.catalogSummary.unread;

      for (const [id, base] of chatLoadRuntimeFor(this).counterEdits) {
        count += Number(!!this.session(id)?.unread) - Number(base.exists && base.unread);
      }

      return Math.max(0, count);
    },
    /**
     * Число активных берётся из глобальной сводки и явных местных переносов.
     * Незагруженные карточки учитываются, пока их нет в массиве sessions.
     */
    activeChatCount(): number {
      void this.catalogMutationVersion;

      let count = this.pagingEnabled ? this.catalogSummary.active
        : this.sessions.filter((chat) => chat.purpose !== 'route-editor').length;

      if (this.pagingEnabled) {
        for (const [id, base] of chatLoadRuntimeFor(this).counterEdits) {
          count += Number(this.sessions.some((chat) => chat.id === id))
            - Number(base.exists && !base.archived);
        }
      }

      return Math.max(0, count);
    },
    /**
     * Архивный счётчик учитывает также ещё не открытые серверные страницы.
     * Местный перенос сохраняется до свежей подтверждённой сводки.
     */
    archivedChatCount(): number {
      void this.catalogMutationVersion;

      let count = this.pagingEnabled ? this.catalogSummary.archived
        : this.archived.filter((chat) => chat.purpose !== 'route-editor').length;

      if (this.pagingEnabled) {
        for (const [id, base] of chatLoadRuntimeFor(this).counterEdits) {
          count += Number(this.isArchived(id)) - Number(base.exists && base.archived);
        }
      }

      return Math.max(0, count);
    },
    // ── «Требуют вмешательства» ──
    // Агент стоит и ждёт человека: без ответа ход не двинется. Это сильнее «непрочитанного»
    // (там просто не смотрели), поэтому считается и показывается отдельно.
    waitingChats: (s) => new Set(Object.values(s.pending).map((p) => p.chatKey || '')),
    activeProjectActivity(): Map<string, ChatProjectActivity> {
      const { heads, catalogCards } = chatLoadRuntimeFor(this);

      return collectProjectActivity(this._sessionsById, this.waitingChats, heads, catalogCards);
    },
    archivedProjectActivity(): Map<string, ChatProjectActivity> {
      const { heads, catalogCards } = chatLoadRuntimeFor(this);

      return collectProjectActivity(this._archivedById, this.waitingChats, heads, catalogCards);
    },
    // Сколько чатов ждут меня — цифра для чипа в навигации и на кнопке чата.
    waitingCount(): number {
      return [...this.waitingChats].filter((id) => this.session(id)?.purpose !== 'route-editor').length;
    },
    // Спрос, адресованный конкретному чату. Запрос без chatKey (старый сервер) показываем
    // в любом открытом чате — иначе он не показался бы нигде.
    permFor: (s) => (chatKey: string) => Object.values(s.pending)
      .find((p) => p.kind === 'perm' && (!p.chatKey || p.chatKey === chatKey)) || null,
    questionFor: (s) => (chatKey: string) => Object.values(s.pending)
      .find((p) => p.kind === 'question' && (!p.chatKey || p.chatKey === chatKey)) || null,
    // Список чатов для телеграм-сайдбара: обычный режим показывает открытые чаты,
    // режим архива — только архивные. Без запроса показываем сниппет последнего
    // сообщения; с запросом фильтруем по названию и тексту переписки.
    list(s): (q: string, showArchived?: boolean, filters?: ChatListFilters) => ChatListRow[] {
      return (q, showArchived = false, filters = EMPTY_CHAT_FILTERS) => {
      const finish = startChatPerformance('chat.list', () => ({ chats: source.length }));

      historyPersistenceFor(this);

      let previews = previewCaches.get(toRaw(this));

      if (!previews) {
        previews = createChatListPreviewCache(mdToText);
        previewCaches.set(toRaw(this), previews);
      }

      const t = q.trim().toLowerCase();
      const waiting = this.waitingChats;
      const runtime = chatLoadRuntimeFor(this);
      const page = s.catalogPages[chatPageKey(q, showArchived, filters)];

      /**
       *       Собирает строку списка из названия, черновика или последней реплики.
       *       Поиск и архив сохраняют прежние приоритеты текста и времени.
       */
      const row = (sess: ChatSession, archived: boolean) => {
        const title = this.tabLabel(sess);
        const msgs = sess.messages || [];
        const head = runtime.heads.get(sess.id);
        const card = runtime.catalogCards.get(sess.id);
        const headOnly = runtime.headOnly.has(sess.id);
        const newerHead = !!head && (headOnly || Number(head.revision) > Number(sess.revision));
        let snippet = '';

        if (t) {
          const remote = s.pagingEnabled ? page?.matches?.[sess.id]
            : this.search.query.trim().toLowerCase() === t && this.search.archived === archived
              ? this.search.matches[sess.id] : undefined;
          const local = !headOnly
            && !historyPersistenceFor(this).isSent(sess,
              fingerprintOf(archived ? archivedSlimOf(sess) : slimOf(sess)))
            ? chatSearchSnippet({
              title: sess.title,
              taskId: sess.taskId,
              messages: sess.messages,
            }, t) : null;

          if (remote === undefined && local === null) {
            return null;
          }

          snippet = local ?? remote ?? '';
        } else if (headOnly) {
          snippet = sess.previewSource || '';
        } else if ((sess.draft || '').trim()) {
          // Неотправленный текст показываем вместо последнего сообщения — как в телеграме.
          snippet = sess.draft || '';
        } else if (sess.draftAttachments?.length) {
          snippet = `📎 ${sess.draftAttachments.map((a) => a.name).join(', ')}`;
        } else if (msgs.length) {
          const last = msgs[msgs.length - 1]!;

          snippet = (last.role === 'user'
            ? tr('core.chatTy')
            : last.role === 'error' ? '⚠ ' : '') + last.text;
        }

        return {
          id: sess.id,
          catalogProjectId: card ? card.project ?? null : catalogProject(sess, head),
          title,
          snippet: previews.get(sess.id, snippet),
          archived,
          pinned: sess.pinned === true,
          draft: !t && (headOnly ? !!sess.hasDraft
            : !!(sess.draft || '').trim() || !!sess.draftAttachments?.length || newerHead && !!head.hasDraft),
          // Модель чата — для текста и цвета чипа в строке списка.
          model: sess.model || sess.modelRef?.model || '',
          modelRef: sess.modelRef || null,
          taskId: sess.taskId,
          sending: isChatWorking(sess),
          compacting: !!sess.compacting,
          unread: !!sess.unread,
          // Агент в этом чате упёрся в вопрос и стоит — строке нужен чип «ждёт ответа».
          waiting: waiting.has(sess.id),
          // В архиве важнее момент архивирования: только что убранный старый разговор
          // должен оказаться сверху, а не провалиться к дате последнего сообщения.
          ts: archived ? sess.closedAt || card?.ts || sess.updatedAt || 0
            : Math.max(card?.ts || 0, sess.updatedAt || 0),
        };
      };
      const out: ChatListRow[] = [];
      const group = showArchived ? this._archivedById : this._sessionsById;
      const ids = new Set([...(page?.ids || []), ...(page?.overlayIds || [])]);
      const source = (s.pagingEnabled
        ? [...ids].map((id) => group.get(id)) : [...group.values()])
        .filter((chat): chat is ChatSession => !!chat && chat.purpose !== 'route-editor');

      previews.retain(source.map((chat) => chat.id));
      source.forEach((x) => {
        const h = row(x, showArchived);

        if (h) {
          out.push(h);
        }
      });
      out.sort(compareChatListRows);

      finish();

      return out;
    }; },
  },
  actions: {
    /**
     * Новая часть фильтра отправляется только после явного подтверждения сервера.
     * Отсутствие project capability сохраняет остальные уже поддерживаемые фильтры.
     */
    _effectiveChatFilters(filters: ChatListFilters): ChatListFilters {
      if (this.filtersProtocol !== 1) {
        return EMPTY_CHAT_FILTERS;
      }

      const normalized = normalizeChatFilters(filters);

      if (this.projectFiltersProtocol !== 1) {
        delete normalized.project;
      }

      return normalized;
    },

    /**
     * Изменение любой capability инвалидирует все ответы прежнего поколения фильтров.
     * Поздний старый ответ не может вернуть поддержку уже откатившегося сервера.
     */
    _acceptChatFilterProtocols(data: { filtersProtocol?: number; projectFiltersProtocol?: number }): void {
      const filters = data.filtersProtocol === 1 ? 1 : 0;
      const projects = filters === 1 && data.projectFiltersProtocol === 1 ? 1 : 0;

      if (this.filtersProtocol !== filters || this.projectFiltersProtocol !== projects) {
        chatLoadRuntimeFor(this).filtersEpoch += 1;
      }

      this.filtersProtocol = filters;
      this.projectFiltersProtocol = projects;
    },
    /**
     * Scope списка создаётся без запроса и живёт дольше его компонента.
     * Непросмотренный архив не считается пустым подтверждённым каталогом.
     */
    pageFor(
      query = '',
      archived = false,
      filters: ChatListFilters = EMPTY_CHAT_FILTERS,
    ): ChatCatalogPage {
      const key = chatPageKey(query, archived, filters);
      const runtime = chatLoadRuntimeFor(this);

      runtime.pageUsage ||= new Map();
      runtime.pageUsage.delete(key);
      runtime.pageUsage.set(key, true);

      // Фильтрованная страница стареет как поисковая: иначе наборы фильтров копятся без предела.
      const searches = [...runtime.pageUsage.keys()].filter((entry) => {
        const [, scopeQuery, scopeFilters] = JSON.parse(entry) as [boolean, string, ChatListFilters?];

        return scopeQuery || (scopeFilters && hasChatFilters(scopeFilters));
      });

      for (const oldest of searches.slice(0, Math.max(0, searches.length - 8))) {
        if (!runtime.pageJobs.has(oldest)) {
          delete this.catalogPages[oldest];
          runtime.pageUsage.delete(oldest);
          runtime.stalePages.delete(oldest);
          runtime.pageTails.delete(oldest);
          runtime.deferredPageIds.delete(oldest);
          runtime.pageVersions.delete(oldest);
          runtime.pageEpochs.delete(oldest);
        }
      }

      this.catalogPages[key] ||= {
        ids: [],
        overlayIds: [],
        matches: {},
        depth: 0,
        nextCursor: null,
        hasMore: true,
        loaded: false,
        loading: false,
        error: '',
        needsRefresh: false,
        scrollTop: 0,
      };

      if (!this.pagingEnabled && this.loaded) {
        this.catalogPages[key].loaded = true;
        this.catalogPages[key].hasMore = false;
      }

      return this.catalogPages[key];
    },
    /**
     * Первая активная порция принадлежит только _load и его promise.
     * Mount списка и родителя присоединяются к тому же началу загрузки.
     */
    async ensureChatPage(
      query = '',
      archived = false,
      filters: ChatListFilters = EMPTY_CHAT_FILTERS,
    ): Promise<void> {
      if (!this.loaded) {
        await this.ensure();
      }

      const activeFilters = this._effectiveChatFilters(filters);

      if (!this.loaded || !this.pagingEnabled) {
        return;
      }

      const page = this.pageFor(query, archived, activeFilters);
      const key = chatPageKey(query, archived, activeFilters);
      const stale = chatLoadRuntimeFor(this).stalePages.has(key);

      if (!page.loaded || stale || activeFilters.fresh) {
        await this.loadChatPage(query, archived, page.loaded, activeFilters);
      }

    },
    /**
     * Если часть непрочитанных чатов вне загруженных страниц, добираем только их шапки.
     * Отдельные курсоры сохраняют глубину пользовательской выдачи.
     */
    async ensureUnreadHeads(): Promise<void> {
      const runtime = chatLoadRuntimeFor(this);

      if (runtime.unreadHeadsJob) {
        return runtime.unreadHeadsJob;
      }

      const filterEpoch = runtime.filtersEpoch;
      const current = () => this.loaded && this.pagingEnabled
        && !runtime.disposed && filterEpoch === runtime.filtersEpoch;
      const missing = () => current() && this.knownUnreadCount < this.unreadCount;
      const controller = new AbortController();

      runtime.resyncControllers.add(controller);

      const job = Promise.resolve().then(async () => {
        for (const archived of [false, true]) {
          const query = new URLSearchParams({
            page: '1',
            archived: archived ? '1' : '0',
            ...(this.filtersProtocol === 1 ? { unread: '1' } : {}),
          });

          while (missing()) {
            const epochs = new Map(runtime.epochs);
            const data = decodeChatPage(await api.get(`/api/chat/store/list?${query}`, {
              signal: controller.signal,
              retry: false,
              idleTimeoutMs: 30000,
            }));

            if (!current()) {
              return;
            }

            this._applyPageHeads([...data.sessions, ...data.archived].filter((head) => (
              head.unread && epochs.get(head.id) === runtime.epochs.get(head.id)
              && runtime.heads.get(head.id)?.version !== head.version
            )));

            const cursor = data.page.nextCursor;

            if (!cursor || cursor === query.get('cursor')) {
              break;
            }

            query.set('cursor', cursor);
          }
        }
      }).finally(() => {
        runtime.resyncControllers.delete(controller);
        delete runtime.unreadHeadsJob;
      });

      runtime.unreadHeadsJob = job;

      return job;
    },
    /**
     * Следующая порция объединяется по scope, не скрывая уже показанные карточки.
     * Cursor меняется только после принятого ответа текущего поколения.
     */
    async loadChatPage(
      query = '',
      archived = false,
      replace = false,
      filters: ChatListFilters = EMPTY_CHAT_FILTERS,
    ): Promise<void> {
      if (!this.loaded) {
        await this.ensure();
      }
      if (!this.loaded || !this.pagingEnabled) {
        return;
      }

      const runtime = chatLoadRuntimeFor(this);
      const filtersEpoch = runtime.filtersEpoch;
      const activeFilters = this._effectiveChatFilters(filters);
      const key = chatPageKey(query, archived, activeFilters);
      const page = this.pageFor(query, archived, activeFilters);
      const active = runtime.pageJobs.get(key);

      if (active) {
        return active;
      }
      if (runtime.disposed || (!replace && page.loaded && (!page.hasMore || page.needsRefresh))) {
        return;
      }

      const epoch = (runtime.pageEpochs.get(key) || 0) + 1;
      const mutation = runtime.catalogEpoch;
      const chatEpochs = new Map(runtime.epochs);
      const cardVersions = new Map(runtime.cardVersions);
      const pageVersion = runtime.pageVersions.get(key) || 0;
      const scope: CatalogScope = [archived, query, activeFilters];
      const current = () => !runtime.disposed && runtime.pageEpochs.get(key) === epoch
        && runtime.filtersEpoch === filtersEpoch;
      const targetDepth = replace ? Math.max(1, page.depth) : 1;
      const controller = new AbortController();
      const params = new URLSearchParams({
        page: '1',
        archived: archived ? '1' : '0',
        limit: '40'
      });

      if (query.trim()) {
        params.set('q', query.trim());
      }

      for (const [name, value] of Object.entries(chatFiltersQuery(activeFilters))) {
        params.set(name, value);
      }

      if (!replace && page.nextCursor) {
        params.set('cursor', page.nextCursor);
      }

      runtime.pageEpochs.set(key, epoch);
      runtime.resyncControllers.add(controller);
      page.loading = true;
      page.error = '';

      const job = (async () => {
        try {
          const responseHeads: ChatSession[] = [];
          let depth = 0;
          let data: ReturnType<typeof decodeChatPage>;

          // Сначала собираем нужную глубину. Строки, сниппеты и cursor заменяются
          // вместе, поэтому промежуточная первая порция не сдвигает прокрутку.
          do {
            data = decodeChatPage(await api.get(`/api/chat/store/list?${params}`, {
              signal: controller.signal,
              retry: false,
              idleTimeoutMs: 30000,
            }));

            if (!current()) {
              return;
            }

            responseHeads.push(...data.sessions, ...data.archived);
            depth += 1;

            if (!data.page.nextCursor) {
              break;
            }

            params.set('cursor', data.page.nextCursor);
          } while (depth < targetDepth);

          const isCurrentCard = (id: string) => (
            (runtime.epochs.get(id) || 0) === (chatEpochs.get(id) || 0)
          );
          const membershipChanged = (id: string) => runtime.cardVersions.get(id) !== cardVersions.get(id);
          const checkAgain = (runtime.pageVersions.get(key) || 0) !== pageVersion;
          const retained = replace ? page.ids.filter(membershipChanged) : page.ids;
          const known = new Set([...page.ids, ...page.overlayIds]);
          const fresh = responseHeads.filter((head) => isCurrentCard(head.id)
            && Number(head.revision || 0) >= Number(runtime.heads.get(head.id)?.revision || 0));

          const freshIds = new Set(fresh.map((head) => head.id));

          this._applyPageHeads(fresh);

          const members = responseHeads.filter((head) => {
            const card = runtime.catalogCards.get(head.id);

            return card && matchesCatalogScope(card, scope)
              && (!checkAgain || !serverCatalogScope(scope) || freshIds.has(head.id) || known.has(head.id));
          });

          const retainedIds = retained.filter((id) => {
            const card = runtime.catalogCards.get(id);

            return card && matchesCatalogScope(card, scope);
          });

          page.ids = [...new Set([...retainedIds, ...members.map((head) => head.id)])];
          page.overlayIds = page.overlayIds.filter((id) => !page.ids.includes(id));
          page.matches = {
            ...Object.fromEntries([...retainedIds, ...page.overlayIds].map((id) => [
              id, page.matches[id] || '',
            ])),
            ...Object.fromEntries(members.map((head) => [
              head.id, !freshIds.has(head.id) && page.matches[head.id] !== undefined
                ? page.matches[head.id]! : String(head.snippetSource || ''),
            ])),
          };
          page.nextCursor = data.page.nextCursor;
          page.hasMore = data.page.hasMore;
          page.depth = (replace ? 0 : page.depth) + depth;
          page.loaded = true;
          page.needsRefresh = false;

          this._setCatalogPageTail(key, archived, responseHeads.at(-1));

          this._admitDeferredChatCards(key, page);

          if (!checkAgain && (replace || !page.nextCursor || page.depth === 1)) {
            runtime.stalePages.delete(key);
          }

          this._acceptChatFilterProtocols(data);
          this._acceptCatalogSummary(data.summary, mutation);
          this._syncSearchMatches(key, page);
        } catch (caught) {
          if (!runtime.disposed && runtime.pageEpochs.get(key) === epoch
            && runtime.filtersEpoch === filtersEpoch) {
            const failure = chatFailure(caught);

            page.error = failure.message;

            if (replace && page.loaded) {
              page.needsRefresh = true;
            }

            if (failure.status === 400 && hasChatFilters(activeFilters)) {
              const probeParams = new URLSearchParams({
                page: '1',
                archived: archived ? '1' : '0',
                limit: '40',
              });

              if (query.trim()) {
                probeParams.set('q', query.trim());
              }

              let probe: ReturnType<typeof decodeChatPage> | null = null;

              try {
                probe = decodeChatPage(await api.get(`/api/chat/store/list?${probeParams}`, {
                  signal: controller.signal,
                  retry: false,
                  idleTimeoutMs: 30000,
                }));
              } catch {
                // Отказ пробы не доказывает откат: исходная ошибка остаётся видимой.
              }

              const rolledBack = probe && (probe.filtersProtocol !== 1
                || Boolean(activeFilters.project) && probe.projectFiltersProtocol !== 1);

              if (rolledBack && probe && !runtime.disposed && runtime.filtersEpoch === filtersEpoch
                && runtime.pageEpochs.get(key) === epoch) {
                this._acceptChatFilterProtocols(probe);
                page.error = '';

                const currentQuery = this.search.query;
                const currentArchived = this.search.archived;
                const supported = this._effectiveChatFilters(this.search.filters);
                const supportedKey = chatPageKey(currentQuery, currentArchived, supported);

                this.beginChatSearch(currentQuery, currentArchived, supported);
                await runtime.pageJobs.get(supportedKey);

                if (!runtime.disposed && this.loaded) {
                  await this.refreshChatPage(currentQuery, currentArchived, supported);
                }

                return;
              }
            }

            if (failure.status === 410) {
              // Истёкший снимок курсора — обычная жизнь долго открытой вкладки, а не
              // ошибка человека: список перечитывается сам, без ручной кнопки.
              page.needsRefresh = true;

              void this._rebuildExpiredChatPage(query, archived, activeFilters);
            }
          }
        } finally {
          page.loading = false;
          runtime.resyncControllers.delete(controller);
          runtime.pageJobs.delete(key);
        }
      })();

      runtime.pageJobs.set(key, job);

      return job;
    },
    /**
     * Истёкший снимок заменяется новой первой страницей только после успеха.
     * До этого прежние строки и их cursor остаются доступными для чтения.
     */
    refreshChatPage(
      query = '',
      archived = false,
      filters: ChatListFilters = EMPTY_CHAT_FILTERS,
    ): Promise<void> {
      return this.loadChatPage(query, archived, true, filters);
    },
    /**
     * Повтор различает отказ первой страницы и обычного продолжения.
     * Пересбор сохраняет уже показанную глубину и тот же набор фильтров.
     */
    retryChatPage(
      query = '',
      archived = false,
      filters: ChatListFilters = EMPTY_CHAT_FILTERS,
    ): Promise<void> {
      const page = this.pageFor(query, archived, filters);

      return page.needsRefresh
        ? this._rebuildExpiredChatPage(query, archived, filters)
        : this.loadChatPage(query, archived, false, filters);
    },
    /**
     * Автовосстановление после 410: сервер забыл cursor страницы, и без этого прохода
     * продолжение списка ждало бы ручной кнопки «Обновить». Первая страница перечитывается
     * с заменой, затем обычными продолжениями возвращается прежняя глубина показанных
     * карточек — человек листал туда не зря. Очередь pageJobs сериализует проход, поэтому
     * параллельные запросы продолжения не соревнуются с восстановлением.
     */
    async _rebuildExpiredChatPage(
      query = '',
      archived = false,
      filters: ChatListFilters = EMPTY_CHAT_FILTERS,
    ): Promise<void> {
      const runtime = chatLoadRuntimeFor(this);

      if (runtime.disposed || !this.loaded) {
        return;
      }

      const key = chatPageKey(query, archived, filters);
      const page = this.pageFor(query, archived, filters);

      if (runtime.rebuildingPages?.has(key)) {
        return;
      }

      runtime.rebuildingPages ||= new Set();
      runtime.rebuildingPages.add(key);

      try {
        // Исходный запрос ещё держит очередь страниц: даём ей освободиться, иначе
        // refresh присоединится к нему и не перечитает первую страницу.
        await Promise.resolve();

        await this.refreshChatPage(query, archived, filters);

        if (!runtime.disposed && !page.error) {
          page.needsRefresh = false;
        }
      } finally {
        runtime.rebuildingPages.delete(key);
      }
    },
    /**
     * Меняет членство всех уже известных страниц после одной карточки.
     * Простой список сохраняет снимок курсора, сложный ждёт серверной проверки совпадения.
     */
    _updateCatalogCard(
      id: string,
      { head, project, optimistic = false, contentChanged = false }: {
        head?: ChatSession;
        project?: string | null;
        optimistic?: boolean;
        contentChanged?: boolean;
      } = {},
    ) {
      const runtime = chatLoadRuntimeFor(this);
      const chat = this._find(id);

      if (!this.pagingEnabled || runtime.disposed || chat?.purpose === 'route-editor') {
        return;
      }

      const previous = runtime.catalogCards.get(id);
      const archived = this.isArchived(id);
      const source = head || chat;
      const oldHead = runtime.heads.get(id);
      const task = String(source?.taskId || '');
      const confirmedProject = head?.catalogProjectId !== undefined ? head.catalogProjectId
        : project !== undefined ? project
          : task && String(oldHead?.taskId || '') === task ? oldHead?.catalogProjectId
            : undefined;
      const ts = archived ? chat?.closedAt || source?.closedAt || source?.updatedAt : source?.updatedAt;
      const card = chat && source ? {
        id,
        archived,
        pinned: chat.pinned === true,
        project: confirmedProject !== undefined ? confirmedProject
          : task ? previous?.task === task ? previous.project : undefined
            : catalogProject(chat, Number(oldHead?.revision) > Number(chat.revision) ? oldHead : undefined),
        ts: archived ? ts || 0 : Math.max(ts || 0, chat.updatedAt || 0),
        title: source.title || '',
        model: source.modelRef?.provider || source.model || '',
        task,
        unread: !!chat.unread,
        reply: head?.lastReply?.key || oldHead?.lastReply?.key || '',
      } : null;

      const pinChanged = !!card && (previous?.pinned ?? false) !== card.pinned;
      const changed = !previous || !card || previous.archived !== card.archived || pinChanged
        || previous.project !== card.project || previous.title !== card.title
        || previous.task !== card.task || previous.model !== card.model
        || previous.unread !== card.unread || previous.reply !== card.reply;
      const moved = changed || previous?.ts !== card?.ts || optimistic;

      if (card && moved) {
        runtime.catalogCards.set(id, card);
      } else if (!card) {
        runtime.catalogCards.delete(id);
        runtime.optimisticCards.delete(id);
      }

      if (!moved && !contentChanged) {
        return;
      }

      if (optimistic && card) {
        runtime.optimisticCards.add(id);
      }

      runtime.cardVersions.set(id, (runtime.cardVersions.get(id) || 0) + 1);

      if (!runtime.applyingPage && this.loaded) {
        runtime.epochs.set(id, (runtime.epochs.get(id) || 0) + 1);
      }

      const waiting = this.waitingChats;
      let refreshPage = false;
      const simple = card && chatPageKey('', card.archived);

      if (card && simple && !runtime.applyingPage && this.loaded && !this.catalogPages[simple]) {
        this.pageFor('', card.archived);
      }

      for (const [key, page] of Object.entries(this.catalogPages)) {
        const scope = JSON.parse(key) as CatalogScope;
        const matches = !!card && matchesCatalogScope(card, scope);
        const member = page.ids.includes(id) || page.overlayIds.includes(id);
        const deferred = runtime.deferredPageIds.get(key);
        const server = serverCatalogScope(scope);

        if (!matches || member) {
          deferred?.delete(id);
        }
        if (!matches && member) {
          page.ids = page.ids.filter((entry) => entry !== id);
          page.overlayIds = page.overlayIds.filter((entry) => entry !== id);
          delete page.matches[id];
          this._syncSearchMatches(key, page);
        }

        if (!this.loaded || runtime.applyingPage && !previous) {
          continue;
        }
        if (server) {
          const inScope = matches || !!previous && matchesCatalogScope(previous, scope);
          const settling = !chat?.sending && !chat?.compacting;

          if (!runtime.applyingPage && (!optimistic || !card) && inScope
            && (changed || contentChanged || settling && moved) && (page.loaded || page.loading)) {
            this._markCatalogPageStale(key);
            refreshPage = true;
          }

          continue;
        }
        if (matches && card && !member) {
          this._admitCatalogCard(key, page, card, waiting, optimistic);
        }
        if (pinChanged && matches && !runtime.applyingPage && (page.loaded || page.loading)) {
          this._markCatalogPageStale(key);
          refreshPage = true;
        }
      }

      if (refreshPage) {
        this._refreshStaleChatPage();
      }
    },

    /**
     * Граница берётся из последней серверной порции. Обновлённая отдельно карточка
     * может уйти намного выше и поэтому не задаёт положение исходного курсора.
     */
    _setCatalogPageTail(key: string, archived: boolean, head?: ChatSession) {
      if (!head) {
        return;
      }

      chatLoadRuntimeFor(this).pageTails.set(key, {
        id: head.id,
        ts: (archived ? head.closedAt || head.updatedAt : head.updatedAt) || 0,
        pinned: head.pinned,
        waiting: this.waitingChats.has(head.id),
      });
    },

    /**
     * Изменившаяся карточка за границей порции ждёт продвижения курсора.
     * Старый снимок мог вообще не знать этот id, например после переноса из другого проекта.
     */
    _admitCatalogCard(
      key: string, page: ChatCatalogPage, card: CatalogCard, waiting: Set<string>, force = false,
    ) {
      const runtime = chatLoadRuntimeFor(this);
      const tail = runtime.pageTails.get(key);
      const withinPage = !tail || !page.hasMore || compareChatListRows(
        { ...card, waiting: waiting.has(card.id) },
        tail,
      ) <= 0;
      const deferred = runtime.deferredPageIds.get(key) || new Set<string>();

      if (force || withinPage) {
        page.overlayIds.push(card.id);
        deferred.delete(card.id);
      } else {
        deferred.add(card.id);
        runtime.deferredPageIds.set(key, deferred);
      }
    },

    /**
     * Новая граница порции выпускает накопленные переходы, дубли удаляются по id.
     * Прежний снимок сервера продолжает определять, откуда читается следующая порция.
     */
    _admitDeferredChatCards(key: string, page: ChatCatalogPage) {
      const runtime = chatLoadRuntimeFor(this);
      const deferred = runtime.deferredPageIds.get(key);

      if (!deferred?.size) {
        return;
      }

      const known = new Set([...page.ids, ...page.overlayIds]);
      const scope = JSON.parse(key) as CatalogScope;
      const waiting = this.waitingChats;

      for (const id of deferred) {
        const card = runtime.catalogCards.get(id);

        if (known.has(id) || !card || !matchesCatalogScope(card, scope)) {
          deferred.delete(id);
        } else {
          this._admitCatalogCard(key, page, card, waiting);
        }
      }
    },

    /**
     * Запоминает инвалидацию отдельно от ошибки страницы и её курсора.
     * Поколение различает запрос, уже ушедший до изменения, и следующий проход.
     */
    _markCatalogPageStale(key: string) {
      const runtime = chatLoadRuntimeFor(this);

      runtime.stalePages.add(key);
      runtime.pageVersions.set(key, (runtime.pageVersions.get(key) || 0) + 1);
    },

    /**
     * Служебная правка помечает только затронутые выборки. Летящий ответ сохраняет
     * своё поколение и оставляет пометку для очередной сверки при необходимости.
     */
    _invalidateCatalogPages(test: (key: string, scope: CatalogScope) => boolean, refresh = true) {
      for (const [key, page] of Object.entries(this.catalogPages)) {
        if ((page.loaded || page.loading) && test(key, JSON.parse(key) as CatalogScope)) {
          this._markCatalogPageStale(key);
        }
      }

      if (refresh) {
        this._refreshStaleChatPage();
      }
    },

    /**
     * Фоновая сверка запускается только для активной уже прочитанной выдачи.
     * Остальные области проверяются при возврате к ним.
     */
    _refreshStaleChatPage() {
      const { query, archived, filters } = this.search;
      const key = chatPageKey(query, archived, this._effectiveChatFilters(filters));

      const runtime = chatLoadRuntimeFor(this);

      if (!runtime.reconcilingCatalog && runtime.stalePages.has(key) && this.catalogPages[key]?.loaded) {
        void this._refreshChatSearch(true);
      }
    },

    /**
     * Фрагменты хранятся вместе со своей страницей. Активная копия нужна
     * состояниям строки поиска и прежнему непостраничному протоколу.
     */
    _syncSearchMatches(key: string, page: ChatCatalogPage) {
      if (chatPageKey(this.search.query, this.search.archived, this.search.filters) === key) {
        this.search.matches = Object.fromEntries([...page.ids, ...page.overlayIds].map((id) => [
          id, page.matches[id] || '',
        ]));
      }
    },
    /**
     * Поправка сравнивается с последней принятой суммой, а не произвольным ACK головы.
     * Сохраняем её до новой подтверждённой aggregate-базы после всех местных записей.
     */
    _noteCatalogEdit(id: string, creating = false) {
      if (!this.pagingEnabled || this._find(id)?.purpose === 'route-editor') {
        return;
      }

      const runtime = chatLoadRuntimeFor(this);
      const chat = this._find(id);
      const sequence = ++runtime.catalogEpoch;

      this.catalogMutationVersion += 1;

      const existing = runtime.counterEdits.get(id);

      runtime.counterEdits.set(id, {
        exists: existing?.exists ?? (!creating && !!chat),
        archived: existing?.archived ?? this.isArchived(id),
        unread: existing?.unread ?? !!chat?.unread,
        sequence,
        confirmed: false,
      });
    },
    /**
     * Summary обновляется отдельно от каталоговой сверки, даже если её ответ задержан.
     * Новая мутация отменяет право старого запроса очистить optimistic ledger.
     */
    _acceptCatalogSummary(value: unknown, mutation: number, confirmed = false) {
      const runtime = chatLoadRuntimeFor(this);

      if (!isRecord(value) || runtime.disposed || mutation !== runtime.catalogEpoch
        || runtime.catalogWrites || [...runtime.counterEdits.values()].some((entry) => !entry.confirmed)
        || (runtime.counterEdits.size && !confirmed)
        || typeof value.epoch !== 'string' || !Number.isSafeInteger(value.sequence)
        || !['active', 'archived', 'unread', 'waiting'].every((key) => (
          Number.isSafeInteger(value[key]) && Number(value[key]) >= 0
        ))) {
        return;
      }
      if (runtime.retiredSummaries.has(value.epoch)
        || (this.catalogSummary.epoch === value.epoch
          && this.catalogSummary.sequence > Number(value.sequence))) {
        return;
      }
      if (this.catalogSummary.epoch && this.catalogSummary.epoch !== value.epoch) {
        runtime.retiredSummaries.add(this.catalogSummary.epoch);
      }

      this.catalogSummary = {
        active: Number(value.active),
        archived: Number(value.archived),
        unread: Number(value.unread),
        waiting: Number(value.waiting),
        epoch: value.epoch,
        sequence: Number(value.sequence),
      };
      runtime.counterEdits.clear();
    },
    /**
     * Пустой known запрашивает только агрегат, не все непросмотренные головы.
     * Singleflight действует в одном поколении местных мутаций.
     */
    _syncCatalogSummary(): Promise<void> {
      const runtime = chatLoadRuntimeFor(this);
      const mutation = runtime.catalogEpoch;

      if (!this.pagingEnabled || runtime.disposed) {
        return Promise.resolve();
      }
      if (runtime.catalogWrites) {
        runtime.summaryPending = true;

        return Promise.resolve();
      }
      if (runtime.summaryJob?.epoch === mutation) {
        return runtime.summaryJob.promise;
      }

      const controller = new AbortController();

      runtime.resyncControllers.add(controller);
      runtime.summaryPending = false;

      let promise: Promise<void> = Promise.resolve();

      promise = (async () => {
        try {
          const raw = await api.post('/api/chat/store/changes', { known: {}, onlyKnown: true }, {
            signal: controller.signal,
            retry: false,
            idleTimeoutMs: 30000,
          });

          if (mutation === runtime.catalogEpoch && !runtime.catalogWrites) {
            this._acceptCatalogSummary(isRecord(raw) ? raw.summary : null, mutation, true);
          } else if (!runtime.disposed && runtime.summaryJob?.promise === promise) {
            runtime.summaryPending = true;
          }
        } catch {
          // Локальные поправки остаются до следующего успешного восстановления связи.
        } finally {
          runtime.resyncControllers.delete(controller);

          if (runtime.summaryJob?.promise === promise) {
            runtime.summaryJob = null;

            if (runtime.summaryPending && !runtime.catalogWrites && !runtime.disposed) {
              void this._syncCatalogSummary();
            }
          }
        }
      })();

      runtime.summaryJob = { epoch: mutation, promise };

      return promise;
    },

    /**
     * Полноту подтверждает только адресный ответ сервера или локальное создание чата.
     * Placeholder и число сообщений не участвуют в решении о допустимости записи.
     */
    /**
     * Положение чтения принадлежит поверхности, а не сериализуемой истории.
     * Фоновое обновление не уводит читающего старые сообщения к новому хвосту.
     */
    setChatViewport(id: string, atBottom: boolean) {
      chatLoadRuntimeFor(this).viewport.set(id, atBottom);
    },
    hasNewerMessages(id: string): boolean {
      return !!this.historyPaging[id]?.newer;
    },
    /**
     * Явный переход принимает целиком свежую порцию другой версии.
     * Старые абсолютные индексы не используются для склейки неизвестных историй.
     */
    async showLatestMessages(id: string): Promise<void> {
      const runtime = chatLoadRuntimeFor(this);
      const candidate = runtime.candidates.get(id);

      if (!candidate || candidate.version !== runtime.versions.get(id)) {
        runtime.candidates.delete(id);
        await this._refreshChatWindow(id, true);

        return;
      }

      const local = this._find(id);

      if (local && this._dirty(local)) {
        await this._writeChat(id);
        await this._refreshChatWindow(id, true);

        return;
      }

      runtime.candidates.delete(id);
      this._acceptHistoryWindow(candidate.chat, candidate.version);
      this.markRead(id);
    },
    /**
     * Принятый GET подтверждает только собственное окно и его массивы шагов.
     * Подтверждения, черновики и поколения соседних диалогов не очищаются.
     */
    _acceptHistoryWindow(chat: ChatSession, version: string) {
      const runtime = chatLoadRuntimeFor(this);

      if (runtime.disposed || !this._find(chat.id)) {
        return;
      }

      const keys = chat.messages.map(messageKey);

      if (chat.historyWindow) {
        chat.historyWindow = {
          ...chat.historyWindow,
          stale: false,
          confirmedKeys: keys
        };
      }

      runtime.headOnly.delete(chat.id);
      runtime.baseKeys.set(chat.id, keys);
      this._applyRemoteChat(chat, this.isArchived(chat.id), { notifyReply: false });
      runtime.versions.set(chat.id, version);
      this.messageLoads[chat.id] = { state: 'loaded', error: '' };
      this.historyPaging[chat.id] = {
        loading: false,
        error: '',
        newer: false
      };
      runtime.candidates.delete(chat.id);
    },
    /**
     * Latest-ответ заменяет окно атомарно либо ждёт явного перехода в candidate.
     * Даже пересекающиеся числа индексов не доказывают общую серверную базу.
     */
    async _refreshChatWindow(id: string, jumpToLatest = false): Promise<void> {
      const runtime = chatLoadRuntimeFor(this);
      const active = runtime.windowJobs.get(id);

      if (active) {
        await active;

        // Фоновое чтение могло оставить candidate ради прежней позиции читателя.
        // Новый head во время чтения требует нового GET и при обычном SSE; готовый
        // candidate текущей версии сохраняет положение читателя без лишних повторов.
        const candidate = runtime.candidates.get(id);

        if (!runtime.disposed && this._find(id)?.historyWindow?.stale
          && (jumpToLatest || !candidate || candidate.version !== runtime.versions.get(id))) {
          await this._refreshChatWindow(id, jumpToLatest);
        }

        return;
      }
      if (runtime.disposed || !this._find(id)) {
        return;
      }

      const controller = new AbortController();

      runtime.resyncControllers.add(controller);
      this.historyPaging[id] ||= {
        loading: false,
        error: '',
        newer: false
      };
      this.historyPaging[id]!.loading = true;

      const job = (async () => {
        try {
          if (jumpToLatest && this._dirty(this._find(id)!)) {
            await this._writeChat(id);
          }
          if (runtime.disposed || !this._find(id)) {
            return;
          }

          const epoch = runtime.epochs.get(id) || 0;
          const raw = await api.get(`/api/chat/store/chat/${id}?window=1`, {

            signal: controller.signal,
            retry: false,
            idleTimeoutMs: 30000,

          });
          const data = decodeChatEnvelope(raw);

          if (!data.chat || data.chat.id !== id || !isRecord(raw) || typeof raw.version !== 'string') {
            throw new Error(tr('core.chatHistoryWindowFailed'));
          }

          data.chat.historyWindow = decodeChatWindow(raw.window, data.chat.messages.length);

          if (runtime.disposed || !this._find(id) || (runtime.epochs.get(id) || 0) !== epoch) {
            return;
          }

          const local = this._find(id)!;
          const preserve = this._dirty(local) || (!jumpToLatest && runtime.viewport.get(id) === false);

          if (preserve) {
            runtime.candidates.set(id, { chat: data.chat, version: raw.version });
            this.historyPaging[id]!.newer = true;

            if (local.historyWindow) {
              local.historyWindow.stale = true;
            }
          } else {
            this._acceptHistoryWindow(data.chat, raw.version);
            this.markRead(id);
          }
        } catch (error) {
          if (!runtime.disposed && this.historyPaging[id]) {
            this.historyPaging[id]!.error = errorMessage(error, tr('core.chatHistoryRefreshFailed'));
          }

          throw error;
        } finally {
          if (!runtime.disposed && this.historyPaging[id]) {
            this.historyPaging[id]!.loading = false;
          }

          runtime.resyncControllers.delete(controller);
          runtime.windowJobs.delete(id);
        }
      })();

      runtime.windowJobs.set(id, job);

      return job;
    },
    /**
     * Older проверяет общую верхнюю базу на сервере и текущий fingerprint в окне.
     * Прочитанная порция не становится изменением, требующим обратного PUT.
     */
    async loadOlderMessages(id: string): Promise<void> {
      const runtime = chatLoadRuntimeFor(this);
      const pending = runtime.olderJobs.get(id);

      if (pending) {
        return pending;
      }
      if (runtime.disposed) {
        return;
      }

      const job = (async () => {
        const local = this._find(id);

        if (!local?.historyWindow?.before) {
          return;
        }

        // Новый хвост не меняет доказанную верхнюю границу older-cursor.
        // Сам сервер отвергнет cursor, если прежняя база действительно изменилась.
        await this._writeChat(id);

        const window = local.historyWindow;
        const fingerprint = fingerprintOf(slimOf(local));
        const epoch = runtime.epochs.get(id) || 0;
        const controller = new AbortController();

        runtime.resyncControllers.add(controller);
        this.historyPaging[id] ||= {
          loading: false,
          error: '',
          newer: false
        };
        this.historyPaging[id]!.loading = true;
        this.historyPaging[id]!.error = '';

        try {
          const url = `/api/chat/store/chat/${id}?window=1&before=${encodeURIComponent(window.before!)}`;
          const raw = await api.get(url, {

            signal: controller.signal,
            retry: false,
            idleTimeoutMs: 30000,

          });
          const data = decodeChatEnvelope(raw);

          if (!data.chat || data.chat.id !== id || !isRecord(raw)) {
            throw new Error(tr('core.chatHistoryWindowInvalid'));
          }

          const older = decodeChatWindow(raw.window, data.chat.messages.length);

          if (older.end !== window.offset || runtime.disposed || this._find(id) !== local
            || (runtime.epochs.get(id) || 0) !== epoch || fingerprintOf(slimOf(local)) !== fingerprint) {
            return;
          }

          local.messages = [...data.chat.messages, ...local.messages];
          local.historyWindow = {
            ...window,
            offset: older.offset,
            prefixHash: older.prefixHash,
            before: older.before,
            hasOlder: older.hasOlder,
            confirmedKeys: local.messages.map(messageKey),
          };
          runtime.baseKeys.set(id, local.messages.map(messageKey));
          setHistoryMessageIndices(local);

          const state = historyPersistenceFor(this);
          const snapshot = captureChatHistorySnapshot(slimOf(local));

          state.acceptLoaded(local);
          state.markSent(snapshot, fingerprintOf(snapshot));
        } catch (error) {
          if (!runtime.disposed) {
            this.historyPaging[id]!.error = errorMessage(error, tr('core.chatHistoryOlderFailed'));

            if (chatFailure(error).data?.error === 'chat_window_changed') {
              local.historyWindow.stale = true;
            }
          }
        } finally {
          runtime.resyncControllers.delete(controller);

          if (!runtime.disposed && this.historyPaging[id]) {
            this.historyPaging[id]!.loading = false;
          }
        }
      })().finally(() => runtime.olderJobs.delete(id));

      runtime.olderJobs.set(id, job);

      return job;
    },
    /**
     * При смене базы перечитываем только прежний размер окна ограниченными порциями.
     * Из старой копии переносим лишь неподтверждённые добавления, а не удалённую историю.
     */
    async _rebaseHistoryWindow(id: string): Promise<void> {
      const runtime = chatLoadRuntimeFor(this);
      const local = this._find(id);

      if (!local) {
        return;
      }

      const captured = captureChatHistorySnapshot(slimOf(local));
      const counts = new Map<string, number>();

      for (const key of runtime.baseKeys.get(id) || local.historyWindow?.confirmedKeys || []) {
        counts.set(key, (counts.get(key) || 0) + 1);
      }

      const additions = (captured.messages || []).filter((message) => {
        const key = messageKey(message);
        const count = counts.get(key) || 0;

        if (count) {
          counts.set(key, count - 1);

          return false;
        }

        return true;
      });
      const controller = new AbortController();
      const generation = historyPersistenceFor(this).generation(id);
      const fingerprint = fingerprintOf(slimOf(local));

      runtime.resyncControllers.add(controller);

      try {
        const raw = await api.get(`/api/chat/store/chat/${id}?window=1`, {
          signal: controller.signal, retry: false,
        });
        const data = decodeChatEnvelope(raw);

        if (!data.chat || !isRecord(raw) || typeof raw.version !== 'string') {
          throw new Error(tr('core.chatHistoryBaseFailed'));
        }

        data.chat.historyWindow = decodeChatWindow(raw.window, data.chat.messages.length);

        const wanted = (captured.messages?.length || 0) - additions.length;
        let cursor = data.chat.historyWindow.before;
        let boundary = data.chat.historyWindow;

        while (cursor && data.chat.messages.length < wanted) {
          const url = `/api/chat/store/chat/${id}?window=1&before=${encodeURIComponent(cursor)}`;
          const page = await api.get(url, {
            signal: controller.signal, retry: false,
          });
          const older = decodeChatEnvelope(page);

          if (!older.chat || !isRecord(page)) {
            throw new Error(tr('core.chatHistoryOlderFailed'));
          }

          boundary = decodeChatWindow(page.window, older.chat.messages.length);
          data.chat.messages.unshift(...older.chat.messages);
          cursor = boundary.before;
        }

        if (runtime.disposed || this._find(id) !== local
          || historyPersistenceFor(this).generation(id) !== generation
          || fingerprintOf(slimOf(local)) !== fingerprint) {
          throw new Error(tr('core.chatHistoryChanged'));
        }

        data.chat.historyWindow = {
          ...data.chat.historyWindow,
          offset: boundary.offset,
          prefixHash: boundary.prefixHash,
          before: boundary.before,
          hasOlder: boundary.hasOlder,
        };
        this._acceptHistoryWindow(data.chat, raw.version);

        const keys = new Set(local.messages.map(messageKey));

        for (const message of additions) {
          if (!keys.has(messageKey(message))) {
            local.messages.push(message as ChatMessage);
          }
        }

        local.draft = String(captured.draft || '');
        local.draftAttachments = captured.draftAttachments as ChatAttachment[] || [];

        if (captured.clearHistory) {
          local.messages = [];
          local.clearHistory = true;
        }
      } finally {
        runtime.resyncControllers.delete(controller);
      }
    },
    /**
     * Частичная запись всегда использует отдельный URI, включая refs fallback.
     * Старый сервер не может принять её за полный разговор при откате версии.
     */
    async _putWindowChat(id: string, force: boolean, attempt = 0): Promise<ChatEnvelope | null> {
      const runtime = chatLoadRuntimeFor(this);
      const live = this._find(id);

      if (!live?.historyWindow || runtime.disposed) {
        return null;
      }

      const state = historyPersistenceFor(this);
      const archived = this.isArchived(id);
      const snapshot = captureChatHistorySnapshot(archived ? archivedSlimOf(live) : slimOf(live));
      const fingerprint = fingerprintOf(snapshot);
      const steps = state.signature(snapshot);
      const generation = state.generation(id);

      // Расхождение unread с подтверждённой шапкой пишется принудительно: точка
      // «не прочитано» на сервере может держаться только на молчаливой чужой записи.
      if (!force && !chatFlagsDivergedFromHead(this, id, live.unread)
        && state.isSent(snapshot, fingerprint)) {
        return null;
      }

      const selected = selectionStateFor(this).capture(id);
      const confirmedReply = state.replyKey(id);
      const request = state.request(snapshot, this.historyStepReuseProtocol, live.steps);
      const base = { ...live.historyWindow };
      const edit = runtime.counterEdits.get(id)?.sequence;

      runtime.catalogWrites += 1;
      runtime.catalogEpoch += 1;

      let response: ChatEnvelope;

      try {
        const raw = await api.put('/api/chat/store/chat/window', {
          chat: Object.fromEntries(Object.entries(request.chat).filter(([key]) => (
            !['historyWindow', 'windowRefs', 'clearHistory'].includes(key)
          ))),
          archived,
          origin: WINDOW_ID,
          window: windowRequestBase(base),
          ...(snapshot.clearHistory ? { clearHistory: true } : {}),
          ...(request.reuseSteps || snapshot.windowRefs
            ? { reuseSteps: request.reuseSteps || snapshot.windowRefs } : {}),
        });

        response = decodeChatEnvelope(raw);

        if (!isRecord(raw) || !isRecord(raw.window)
          || !Number.isSafeInteger(raw.window.offset) || Number(raw.window.offset) < 0
          || typeof raw.window.prefixHash !== 'string' || !/^[a-f0-9]{64}$/.test(raw.window.prefixHash)
          || !Number.isSafeInteger(raw.window.baseEnd)
          || typeof raw.window.baseHash !== 'string' || !/^[a-f0-9]{64}$/.test(raw.window.baseHash)) {
          throw new Error(tr('core.chatHistoryWindowAckMissing'));
        }
        if (runtime.disposed || this._find(id) !== live || state.generation(id) !== generation) {
          return response;
        }

        const confirmedHead = runtime.heads.get(id);
        const newerHead = Number(confirmedHead?.revision || 0) > Number(response.revision || 0);

        const acknowledged = { ...snapshot };

        if (!newerHead) {
          applySaveAck(live, response, {
            preserveModel: selectionStateFor(this).newerModel(id, selected),
          });
        }

        applySaveAck(acknowledged, response);
        live.historyWindow = {
          ...base,
          ...raw.window,
          end: base.offset + (snapshot.messages?.length || 0),
          total: Math.max(Number(raw.window.baseEnd || 0), base.offset + (snapshot.messages?.length || 0)),
          confirmedKeys: (snapshot.messages || []).map(messageKey),
          // ACK подтверждает запись, но не возвращает тела steps из страховочных refs.
          // Такое окно остаётся неполным до адресного GET с самими шагами.
          stale: newerHead || !!live.windowRefs || !!response.restored || !!response.dropped,
        };

        if (snapshot.clearHistory) {
          live.historyWindow.end = 0;
          live.historyWindow.hasOlder = false;
          live.historyWindow.before = null;
          delete live.clearHistory;
        }

        acknowledged.historyWindow = savedWindow(live.historyWindow);
        delete acknowledged.clearHistory;

        // Подтверждение сравнивается с той же проекцией, что следующий снимок.
        // Runtime-свежесть и дополнительные поля ACK не являются местными правками.
        for (const key of Object.keys(acknowledged)) {
          if (!Object.hasOwn(snapshot, key)) {
            delete acknowledged[key];
          }
        }

        state.acceptAck(snapshot, response, steps);
        state.markSent(acknowledged, fingerprintOf(acknowledged), steps);

        // ACK подтверждает последний финал и steps даже при stale. Полный отпечаток
        // снимаем отдельно: непринятые настройки и прочтение остаются для следующей записи.
        if (response.stale) {
          state.sentChats.delete(id);
        }

        runtime.baseKeys.set(id, (snapshot.messages || []).map(messageKey));

        // Наша запись — новая правда о прочтении: гасим расхождение с подтверждённой
        // шапкой, чтобы принудительный обход отпечатка не повторялся на каждом persist.
        if (confirmedHead && !response.stale && !newerHead) {
          confirmedHead.unread = !!snapshot.unread;
          confirmedHead.archived = archived;
        }

        if (!response.stale && edit !== undefined && runtime.counterEdits.get(id)?.sequence === edit) {
          runtime.counterEdits.get(id)!.confirmed = true;
        }

        runtime.epochs.set(id, (runtime.epochs.get(id) || 0) + 1);

        if (!response.stale && !newerHead) {
          const optimistic = runtime.optimisticCards.delete(id);

          this._updateCatalogCard(id, { contentChanged: optimistic || !!snapshot.clearHistory });
        }

        if (response.stale) {
          const rawHead = await api.get(`/api/chat/store/head/${id}`, { retry: false });
          const responseHead = decodeChatHead(isRecord(rawHead) ? rawHead.head : null);

          if (runtime.disposed || this._find(id) !== live || state.generation(id) !== generation) {
            return response;
          }

          const currentHead = runtime.heads.get(id);
          const head = currentHead && Number(currentHead.revision || 0) > Number(responseHead.revision || 0)
            ? currentHead : responseHead;

          const localReply = projectWebChatHead({ ...live }, '').lastReply?.key || '';
          const remoteReply = head.lastReply?.key || '';
          const newLocalReply = !!localReply && localReply !== confirmedReply
            && localReply === remoteReply && head.revision === response.revision;

          live.unread = newLocalReply ? !!live.unread
            : localReply === remoteReply ? !!live.unread && !!head.unread : !!head.unread;
          live.pinned = head.pinned === true;
          selectionStateFor(this).rebase(id, live, head, selected);
          live.revision = head.revision;
          this._updateCatalogCard(id);

          if (attempt < 1 && !force) {
            return this._putWindowChat(id, true, attempt + 1);
          }

          // Несколько приложений могут опередить обе записи. История уже принята:
          // следующий проход с паузой согласует метаданные, не объявляя потерю истории.
          this._persist(false, { delayMs: 1000 });

          return response;
        }
        if (!response.stale) {
          selectionStateFor(this).acknowledge(id, selected, acknowledged);
        }

        return response;
      } catch (caught) {
        const error = chatFailure(caught);

        // Чат удалён на сервере: это не ошибка сохранения и не повод для повтора.
        // Забываем чат вместе со страховкой — иначе восстановление воскрешало
        // удалённый разговор, а окно продолжало писать в стёртую переписку.
        if (isChatDeletedFailure(error)) {
          this._dropRemoteChat(id);

          return null;
        }

        if (error.status === 409
          && ['chat_window_changed', 'chat_steps_changed'].includes(String(error.data?.error))
          && attempt < 1 && !runtime.disposed) {
          if (selectionStateFor(this).newer(id, selected)) {
            throw chatRevisionConflict();
          }

          await this._rebaseHistoryWindow(id);

          return this._putWindowChat(id, true, attempt + 1);
        }

        this._saveFailed(true, error.message);
        this.messageLoads[id] = { state: 'loaded', error: error.message };

        throw caught;
      } finally {
        runtime.catalogWrites -= 1;

        if (!runtime.disposed && (runtime.summaryPending || runtime.counterEdits.size)) {
          void this._syncCatalogSummary();
        }
      }
    },
    isChatMessagesLoaded(id: string): boolean {
      return !!this._find(id) && (this.messageLoads[id]?.state === 'loaded'
        || !chatLoadRuntimeFor(this).headOnly.has(id));
    },
    /**
     * Видимость проверяется для каждого exact id после регистрации и загрузки каталога.
     * Ошибка остаётся в реактивном состоянии ленты для явного повтора пользователем.
     */
    _loadVisibleChats() {
      if (!this.loaded) {
        return;
      }

      for (const chat of [...this.sessions, ...this.archived]) {
        if (this._visible(chat.id) && (!this.pagingEnabled || this.openedChatIds.includes(chat.id))
          && (!this.isChatMessagesLoaded(chat.id) || chat.historyWindow?.stale)) {
          void this.ensureChatMessages(chat.id, { jumpToLatest: true }).catch(() => {});
        }
      }
    },
    /**
     * Удаление инвалидирует поздние ответы, не отменяя чужие запросы и процессы.
     * Контроллеры освобождаются общим dispose экземпляра стора.
     */
    _invalidateChatDetail(id: string) {
      const runtime = chatLoadRuntimeFor(this);

      clearTimeout(runtime.pullQueue.get(id)?.timer ?? undefined);
      runtime.pullQueue.delete(id);
      runtime.epochs.set(id, (runtime.epochs.get(id) || 0) + 1);
      runtime.snapshots.delete(id);
      runtime.snapshotDelays.delete(id);
      runtime.mergedSnapshots.delete(id);
      delete this.snapshotRecovery[id];
      delete this.messageLoads[id];
    },
    /**
     * Метаданные отделены от полной истории и сравниваются с подтверждённой шапкой.
     * Принадлежность архиву определяется списком, null явно удаляет closedAt.
     */
    _headMetadata(id: string, head?: ChatSession) {
      const chat = head || this._find(id);

      return {
        title: chat?.title || '',
        unread: !!chat?.unread,
        archived: head ? !!head.archived : this.isArchived(id),
        closedAt: chat?.closedAt ?? null,
      };
    },
    /**
     * Локальные метаданные сравниваются с последней подтверждённой шапкой.
     * Разница нужна и для PATCH, и для сохранения правок поверх загруженной ленты.
     */
    _headMetadataPatch(id: string, head?: ChatSession) {
      const next = this._headMetadata(id);
      const before = this._headMetadata(id, head || chatLoadRuntimeFor(this).heads.get(id));

      return Object.fromEntries(Object.entries(next)
        .filter(([key, value]) => value !== before[key as keyof typeof before]));
    },
    /**
     * Состав страницы уже известен из ответа. Приём карточек не должен дополнительно
     * добавлять их в общий список или запускать повторное чтение фильтрованной выдачи.
     */
    _applyPageHeads(heads: ChatSession[]) {
      const runtime = chatLoadRuntimeFor(this);

      runtime.applyingPage = true;

      try {
        heads.forEach((head) => this._applyChatHead(head, false));
      } finally {
        runtime.applyingPage = false;
      }
    },
    /**
     * Шапка обновляет строку на месте, сохраняя runtime и локальную правку метаданных.
     * Она никогда не подтверждает steps и не превращает placeholder в полную ленту.
     */
    _applyChatHead(head: ChatSession, notify = true, confirmed = false) {
      const runtime = chatLoadRuntimeFor(this);
      const previous = runtime.heads.get(head.id);
      const local = this._find(head.id);
      const full = !!local && !runtime.headOnly.has(head.id);
      const dirty = !!local && this._dirty(local);
      const revision = Math.max(previous?.revision || 0, local?.revision || 0);

      if (typeof head.revision === 'number' && head.revision < revision) {
        return false;
      }

      // Чужое прочтение применяем и поверх несохранённого названия головы.
      // Местное прочтение относится лишь к прежнему ответу, новый финал оно не скрывает.
      if (local && dirty && !full) {
        const sameReply = (previous?.lastReply?.key || '') === (head.lastReply?.key || '');

        local.unread = sameReply ? !!local.unread && !!head.unread : !!head.unread;
      }

      if (local) {
        local.pinned = head.pinned === true;
      }

      runtime.heads.set(head.id, { ...head });
      runtime.versions.set(head.id, head.version!);
      runtime.epochs.set(head.id, (runtime.epochs.get(head.id) || 0) + 1);

      if (local && this.isArchived(head.id) !== !!head.archived
        && !runtime.counterEdits.get(head.id)?.confirmed
        && !runtime.counterEdits.has(head.id)) {
        const source = head.archived ? this.sessions : this.archived;
        const target = head.archived ? this.archived : this.sessions;
        const position = source.indexOf(local);

        if (position >= 0) {
          source.splice(position, 1);
          insertByCreated(target, local);
        }
      }

      const contentChanged = confirmed && runtime.optimisticCards.delete(head.id);

      if (full || dirty) {
        // Метка прочтения — состояние сервера, а не местная правка ленты. Загруженная
        // лента применяет её тем же правилом, что и лёгкая шапка: местное прочтение
        // не отменяет новый серверный ответ, но и не держит метку, которую сервер
        // уже погасил (материализация pending, PATCH другого окна).
        if (full && local && !dirty) {
          const sameReply = (previous?.lastReply?.key || '') === (head.lastReply?.key || '');

          local.unread = sameReply ? !!local.unread && !!head.unread : !!head.unread;
          local.title = head.title;
          local.closedAt = head.closedAt;

          // Принятые серверные метаданные не являются местной правкой сообщений.
          // Иначе latest оставлял бы новый ответ в candidate даже у чистого окна внизу.
          const snapshot = this.isArchived(head.id) ? archivedSlimOf(local) : slimOf(local);

          historyPersistenceFor(this).markSent(snapshot, fingerprintOf(snapshot));
        }

        this._updateCatalogCard(head.id, { head, contentChanged });

        return true;
      }

      const target = head.archived ? this.archived : this.sessions;
      const source = head.archived ? this.sessions : this.archived;
      const position = source.findIndex((chat) => chat.id === head.id);

      if (position >= 0) {
        source.splice(position, 1);
      }

      const live = local || { ...head, messages: [] };

      Object.assign(live, head, runtimeOf(live));
      delete live.archived;
      runtime.headOnly.add(head.id);

      if (!target.some((chat) => chat.id === head.id)) {
        insertByCreated(target, live);
      }
      if (notify && head.lastReply && head.lastReply.key !== previous?.lastReply?.key) {
        this._notifyReply(live, head.lastReply.text, head.lastReply.key, { markUnread: false });
      }

      this._updateCatalogCard(head.id, { head, contentChanged });

      return true;
    },
    /**
     * Одна очередь PATCH сохраняет только изменённые разрешённые метаданные головы.
     * Подтверждение не откатывает правки, набранные во время сетевого запроса.
     */
    _patchChatHead(id: string): Promise<ChatEnvelope | null> {
      const runtime = chatLoadRuntimeFor(this);
      const prior = runtime.patches.get(id) || Promise.resolve(null);
      const job = prior.catch(() => null).then(async () => {
        const live = this._find(id);
        const base = runtime.heads.get(id);

        if (!live || !base || runtime.disposed) {
          return null;
        }

        const patch = this._headMetadataPatch(id);
        const sent = this._headMetadata(id);
        const edit = runtime.counterEdits.get(id)?.sequence;

        if (!Object.keys(patch).length) {
          return null;
        }

        const response = await catalogMutation(this, id, () => (
          api.patch(`/api/chat/store/chat/${id}`, { patch, origin: WINDOW_ID })
        ));
        const responseHead = decodeChatHead(isRecord(response) ? response.head : null);

        if (runtime.disposed || this._find(id) !== live) {
          return null;
        }

        const current = runtime.heads.get(id);
        const head = current && (current.revision || 0) > (responseHead.revision || 0)
          ? current : responseHead;
        const local = this._headMetadata(id);
        const metadata = this._headMetadata(id, head);
        const laterEdit = runtime.counterEdits.get(id)?.sequence;
        const sameReply = ((current || base).lastReply?.key || '') === (head.lastReply?.key || '');

        // ACK подтверждает отправленные поля, но мог принести и чужое изменение.
        // Сохраняем только правки, сделанные после отправки; старый ответ не откатывает SSE.
        for (const key of ['title', 'unread', 'closedAt'] as const) {
          if ((key === 'unread' && !sameReply) || (local[key] === sent[key]
            && !(key === 'unread' && laterEdit !== undefined && laterEdit !== edit))) {
            Object.assign(live, { [key]: metadata[key] });
          }
        }

        if (live.closedAt === null) {
          delete live.closedAt;
        }
        if (local.archived === sent.archived && local.archived !== metadata.archived) {
          const source = local.archived ? this.archived : this.sessions;
          const target = metadata.archived ? this.archived : this.sessions;

          source.splice(source.indexOf(live), 1);
          insertByCreated(target, live);
        }

        runtime.heads.set(id, head);
        this._applyChatHead(head, false, true);

        const epoch = (runtime.epochs.get(id) || 0) + 1;

        runtime.epochs.set(id, epoch);
        live.revision = head.revision;

        return {};
      }).finally(() => {
        if (runtime.patches.get(id) === job) {
          runtime.patches.delete(id);
        }
      });

      runtime.patches.set(id, job);

      return job;
    },
    /**
     * Адресная загрузка делится между потребителями и проверяет сырую полноту ответа.
     * Поздний ответ после удаления, dispose или новой шапки не становится базой записи.
     */
    ensureChatMessages(id: string, options: { jumpToLatest?: boolean } = {}): Promise<void> {
      const runtime = chatLoadRuntimeFor(this);
      const local = this._find(id);

      if (local?.historyWindow?.stale) {
        return this._refreshChatWindow(id, options.jumpToLatest === true);
      }

      if (runtime.details.has(id)) {
        return runtime.details.get(id)!;
      }
      if (runtime.disposed || !this._find(id) || this.isChatMessagesLoaded(id)) {
        return Promise.resolve();
      }

      let epoch = runtime.epochs.get(id) || 0;
      let reloadedAfterHead = false;
      const controller = new AbortController();

      runtime.resyncControllers.add(controller);
      this.messageLoads[id] = { state: 'loading', error: '' };

      const job = (async () => {
        try {
          // Частые чужие записи на медленной сети не должны удерживать loading бесконечно.
          // После трёх согласований остаётся явный повтор с сохранёнными местными данными.
          for (let attempt = 0; attempt < 3; attempt += 1) {
            const raw = await api.get(`/api/chat/store/chat/${id}${this.pagingEnabled ? '?window=1' : ''}`, {
              idleTimeoutMs: 30000,
              retry: false,
              signal: controller.signal,
            });

            if (!isRecord(raw) || !isRecord(raw.chat) || !Array.isArray(raw.chat.messages)
              || raw.chat.id !== id || typeof raw.version !== 'string' || !isChatSession(raw.chat)) {
              throw new Error(tr('core.coreOtvetNeSoderzhitPolnuyu'));
            }

            const patch = runtime.patches.get(id);

            if (patch) {
              await patch.catch(() => null);
            }
            if (runtime.disposed || this._find(id) !== local) {
              return;
            }

            const currentEpoch = runtime.epochs.get(id) || 0;

            // PATCH и SSE могут обновить голову во время GET. Совпавшая версия уже
            // доказывает актуальность, а новая версия перечитывается в том же singleflight.
            if (currentEpoch !== epoch) {
              epoch = currentEpoch;
              reloadedAfterHead = true;

              if (raw.version !== runtime.versions.get(id)) {
                continue;
              }
            }

            const metadataBase = runtime.heads.get(id);

            if ((runtime.epochs.get(id) || 0) === epoch
              && raw.version !== runtime.versions.get(id)) {
              // Detail мог увидеть свежий PUT, событие которого ещё не пришло в окно.
              // Проверяем короткую голову, не скачивая полную историю второй раз.
              const response = await api.get(`/api/chat/store/head/${id}`);
              const head = decodeChatHead(isRecord(response) ? response.head : null);
              const confirmed = runtime.heads.get(id);

              if (!runtime.disposed && this._find(id) === local && (runtime.epochs.get(id) || 0) === epoch
                && head.version === raw.version
                && (!reloadedAfterHead || (head.revision || 0) > (confirmed?.revision || 0))) {
                runtime.heads.set(id, head);
                runtime.versions.set(id, raw.version);
              }
            }
            if (runtime.disposed || this._find(id) !== local) {
              return;
            }
            if ((runtime.epochs.get(id) || 0) !== epoch) {
              epoch = runtime.epochs.get(id) || 0;
              reloadedAfterHead = true;

              continue;
            }
            if (raw.version !== runtime.versions.get(id)) {
              this.messageLoads[id] = {
                state: 'error',
                error: tr('core.coreChatIzmenilsyaPovtoriteZagruzku'),
              };

              return;
            }

            const metadata = this._headMetadataPatch(id, metadataBase);

            if (this.pagingEnabled) {
              raw.chat.historyWindow = {
                ...decodeChatWindow(raw.window, raw.chat.messages.length),
                confirmedKeys: raw.chat.messages.map(messageKey),
              };
              runtime.baseKeys.set(id, raw.chat.messages.map(messageKey));
            }

            runtime.headOnly.delete(id);
            this._applyRemoteChat(raw.chat, this.isArchived(id), { notifyReply: false });

            const live = this._find(id)!;

            Object.assign(live, metadata);
            delete live.archived;

            if (metadata.closedAt === null) {
              delete live.closedAt;
            }

            runtime.versions.set(id, raw.version);
            this.messageLoads[id] = { state: 'loaded', error: '' };

            const run = this.inTurnRuns[id];

            if (run) {
              this._materializeInTurn(run);
              await this._reconcileInTurn(id, run.runId);
            }

            await this._reconcileDeliveries();

            return;
          }

          this.messageLoads[id] = { state: 'error', error: tr('core.coreChatIzmenilsyaPovtoriteZagruzku') };
        } catch (error) {
          if (!runtime.disposed && this._find(id)) {
            this.messageLoads[id] = {
              state: 'error',
              error: errorMessage(error, tr('core.chatNeZagruzilisSoobscheniya')),
            };
          }

          throw error;
        } finally {
          runtime.resyncControllers.delete(controller);
          runtime.details.delete(id);
        }
      })();

      runtime.details.set(id, job);

      return job;
    },
    /**
     * Страховка каждого чата восстанавливает ответ и черновик поверх серверной ленты.
     * До успешного PUT единственная копия остаётся в карте и прежнем localStorage.
     */
    async _restoreChatSnapshot(id: string) {
      const runtime = chatLoadRuntimeFor(this);
      const copy = runtime.snapshots.get(id);

      if (!copy || runtime.disposed) {
        return;
      }

      this.snapshotRecovery[id] = {
        state: 'restoring',
        error: '',
        retryAt: 0,
      };

      try {
        if (copy.historyWindow) {
          const local = this._find(id);

          if (!local) {
            this._normalize([copy]);
            (copy.archived ? this.archived : this.sessions).push(copy);
          } else {
            Object.assign(local, copy, runtimeOf(local));
          }

          runtime.headOnly.delete(id);
          this.messageLoads[id] = { state: 'loaded', error: '' };
          runtime.baseKeys.set(id, copy.historyWindow.confirmedKeys || []);

          const restored = this._find(id);

          await this._putWindowChat(id, true);

          if (runtime.disposed || runtime.snapshots.get(id) !== copy || this._find(id) !== restored) {
            return;
          }

          runtime.snapshots.delete(id);

          try {
            const stored = readSnapshot();
            const source = runtime.snapshotSources.get(id);

            if (stored && source) {
              stored.sessions = (stored.sessions || []).filter((entry) => (
                entry.id !== id || JSON.stringify(entry) !== source
              ));
              stored.archived = (stored.archived || []).filter((entry) => (
                entry.id !== id || JSON.stringify(entry) !== source
              ));
              localStorage.setItem(SNAP_KEY, JSON.stringify(stored));
            }
          } catch {
            // Сервер уже подтвердил данные, оставшаяся страховка повторяется безопасно.
          }

          runtime.snapshotSources.delete(id);
          runtime.snapshotDelays.delete(id);
          delete this.snapshotRecovery[id];

          const raw = await api.get(`/api/chat/store/head/${id}`, { retry: false });
          const live = this._find(id);

          if (runtime.disposed || !live || live !== restored) {
            return;
          }

          const head = decodeChatHead(isRecord(raw) ? raw.head : null);
          const keepHistory = this.openedChatIds.includes(id) || this._visible(id) || this._dirty(live);

          // Пока шла страховка, человек мог открыть ленту или внести новые правки.
          // Сохраняем её вместе с границей окна до успешной сверки; очистка нужна
          // только скрытой нетронутой копии, которая ещё не была показана человеку.
          if (keepHistory) {
            if (live.historyWindow) {
              live.historyWindow.stale = true;
            }
          } else {
            live.messages = [];
            delete live.historyWindow;
            delete live.windowRefs;
            runtime.headOnly.add(id);
            delete this.messageLoads[id];
          }

          this._applyChatHead(head, false);
          this._persist(true);

          if (keepHistory && this._visible(id)) {
            await this._writeChat(id);
            await this._refreshChatWindow(id);
          }

          return;
        }
        if (this._find(id) && !runtime.mergedSnapshots.has(id)) {
          await this.ensureChatMessages(id);

          if (!this.isChatMessagesLoaded(id)) {
            throw new Error(this.messageLoads[id]?.error || tr('core.coreNeZagruzilasIstoriyaDlya'));
          }
          if (runtime.disposed || runtime.snapshots.get(id) !== copy) {
            return;
          }

          const live = this._find(id)!;
          const messages = live.messages.slice();
          const keys = new Set(messages.map((message, index) => messageNoticeKey(id, message, index)));

          for (const [index, message] of copy.messages.entries()) {
            const key = messageNoticeKey(id, message, index);

            if (!keys.has(key)) {
              messages.push(message);
              keys.add(key);
            }
          }

          live.messages = messages;
          live.draft = copy.draft;
          live.draftAttachments = copy.draftAttachments;
          live.updatedAt = Math.max(live.updatedAt || 0, copy.updatedAt || 0);
        } else if (!this._find(id)) {
          this._normalize([copy]);
          (copy.archived ? this.archived : this.sessions).push(copy);
        }

        runtime.mergedSnapshots.add(id);
        historyPersistenceFor(this).resetBase(id);

        const response = await this._writeChat(id, { force: true });

        if (runtime.disposed || runtime.snapshots.get(id) !== copy) {
          return;
        }
        if (!response) {
          throw new Error(tr('core.coreServerNePodtverdilVosstanovlenie'));
        }

        runtime.snapshots.delete(id);
        runtime.snapshotDelays.delete(id);
        runtime.mergedSnapshots.delete(id);
        delete this.snapshotRecovery[id];
      } catch (error) {
        if (runtime.disposed || runtime.snapshots.get(id) !== copy) {
          return;
        }

        const delay = Math.min((runtime.snapshotDelays.get(id) || 500) * 2, 30000);

        runtime.snapshotDelays.set(id, delay);
        this.snapshotRecovery[id] = {
          state: 'error',
          error: errorMessage(error, tr('core.chatNeUdalosVosstanovitStrahovochnuyu')),
          retryAt: Date.now() + delay,
        };
      }
    },
    /**
     * Страховки восстанавливаются отдельно от первого списка, максимум по две сразу.
     * Неуспех сохраняет исходную копию и повторяется с паузой; dispose выключает очередь.
     */
    _restoreChatSnapshots() {
      const runtime = chatLoadRuntimeFor(this);

      if (runtime.disposed) {
        return;
      }

      clearTimeout(runtime.snapshotTimer ?? undefined);
      runtime.snapshotTimer = null;

      for (const id of runtime.snapshots.keys()) {
        if (runtime.snapshotJobs.size >= 2) {
          break;
        }
        if (runtime.snapshotJobs.has(id) || (this.snapshotRecovery[id]?.retryAt || 0) > Date.now()) {
          continue;
        }

        const job = this._restoreChatSnapshot(id).finally(() => {
          runtime.snapshotJobs.delete(id);
          this._restoreChatSnapshots();
        });

        runtime.snapshotJobs.set(id, job);
      }

      const retries = [...runtime.snapshots.keys()]
        .filter((id) => !runtime.snapshotJobs.has(id))
        .map((id) => this.snapshotRecovery[id]?.retryAt || 0)
        .filter((at) => at > Date.now());

      if (retries.length) {
        runtime.snapshotTimer = setTimeout(() => {
          this._restoreChatSnapshots();
        }, Math.max(1, Math.min(...retries) - Date.now()));
        unrefTimer(runtime.snapshotTimer);
      }
      if (runtime.importedLegacy && !runtime.snapshots.size) {
        localStorage.removeItem(LS_KEY);
        runtime.importedLegacy = false;
      }
    },
    /**
     * Поиск работает по всему серверному каталогу, даже когда сообщения не открывали.
     * Поколение запроса защищает результат от старого текста и архивного scope.
     */
    /**
     * Смена поля сразу отменяет право старого поиска обновить текущую выдачу.
     * Сам запрос может ждать debounce компонента, не сохраняя прошлое поколение.
     */
    beginChatSearch(query: string, archived = false, filters: ChatListFilters = EMPTY_CHAT_FILTERS) {
      chatLoadRuntimeFor(this).searchEpoch += 1;
      this.search = {
        query: query.trim(),
        archived,
        filters: normalizeChatFilters(filters),
        loading: !!query.trim(),
        error: '',
        matches: {}
      };
    },
    /**
     * Поисковая порция имеет собственный cursor и поколение запроса.
     * Поздний ответ прежнего scope не подменяет текущие совпадения.
     */
    async searchChats(
      query: string,
      archived = false,
      filters: ChatListFilters = EMPTY_CHAT_FILTERS,
    ) {
      const runtime = chatLoadRuntimeFor(this);
      const epoch = ++runtime.searchEpoch;

      if (!this.loaded) {
        await this.ensure();
      }
      if (!this.loaded || runtime.disposed || epoch !== runtime.searchEpoch) {
        return;
      }

      const value = query.trim();
      const activeFilters = this._effectiveChatFilters(filters);

      this.search = {
        query: value,
        archived,
        filters: activeFilters,
        loading: !!value,
        error: '',
        matches: {},
      };

      if (this.pagingEnabled) {
        await this.ensureChatPage(value, archived, activeFilters);

        const page = this.pageFor(value, archived, activeFilters);

        if (epoch === runtime.searchEpoch) {
          this.search.loading = page.loading;
          this.search.error = page.error;
          this._syncSearchMatches(chatPageKey(value, archived, activeFilters), page);
          this._refreshStaleChatPage();
        }

        return;
      }
      if (!value) {
        return;
      }

      try {
        const result = await api.get(`/api/chat/store/search?q=${encodeURIComponent(value)}`
          + `&archived=${archived ? 1 : 0}`);

        if (!isRecord(result) || !Array.isArray(result.matches)
          || !result.matches.every((match) => isRecord(match) && typeof match.id === 'string'
            && typeof match.snippetSource === 'string')) {
          throw new Error(tr('core.coreNekorrektnyyOtvetPoiska'));
        }
        if (!runtime.disposed && epoch === runtime.searchEpoch) {
          this.search.matches = Object.fromEntries(result.matches.map((match) => [
            (match as Record<string, unknown>).id, (match as Record<string, unknown>).snippetSource,
          ]));
        }
      } catch (error) {
        if (epoch === runtime.searchEpoch) {
          this.search.error = errorMessage(error, tr('core.chatNeZagruzilisRezultatyPoiska'));
        }
      } finally {
        if (epoch === runtime.searchEpoch) {
          this.search.loading = false;
        }
      }
    },
    /**
     * Принятое изменение каталога обновляет действующий серверный поиск.
     * Пустой запрос не создаёт фоновых чтений истории.
     */
    async _refreshChatSearch(staleOnly = false): Promise<void> {
      const runtime = chatLoadRuntimeFor(this);

      if (runtime.applyingPage || runtime.disposed || !this.loaded
        || (!staleOnly && !this.search.query && !hasChatFilters(this.search.filters))) {
        return;
      }
      if (!this.pagingEnabled) {
        await this.searchChats(this.search.query, this.search.archived);

        return;
      }

      runtime.searchRefreshPending = true;

      if (runtime.searchRefreshJob) {
        return runtime.searchRefreshJob;
      }

      // Запись job выполняется до первого запроса; события во время запроса
      // ставят pending и объединяются в один следующий проход.
      const job = (async () => {
        await Promise.resolve();

        try {
          while (runtime.searchRefreshPending && !runtime.disposed && this.loaded) {
            runtime.searchRefreshPending = false;

            const { query, archived, filters } = this.search;
            const epoch = runtime.searchEpoch;
            const key = chatPageKey(query, archived, filters);
            const current = () => !runtime.disposed && this.loaded
              && runtime.searchEpoch === epoch;

            if (!staleOnly && !query && !hasChatFilters(filters)) {
              break;
            }

            await runtime.pageJobs.get(key);

            if (!current()) {
              continue;
            }

            if (!staleOnly || runtime.stalePages.has(key)) {
              await this.refreshChatPage(query, archived, filters);
            }

          }
        } finally {
          runtime.searchRefreshJob = null;
        }
      })();

      runtime.searchRefreshJob = job;

      return job;
    },

    /**
     * Любое принятое изменение запуска инвалидирует летящий снимок active.
     * Счётчик живёт вне истории и не запускает её сохранение.
     */
    _touchRun(chatKey: string) {
      this.runRevisions[chatKey] = (this.runRevisions[chatKey] || 0) + 1;

      return this.runRevisions[chatKey];
    },
    /**
     * Старт и восстановление хранят параметры конкретного исполнения целиком.
     * Старый API остаётся активностью с неизвестными параметрами, без догадок по селекту.
     */
    _setRuntimeRun(chatKey: string, data: ChatRunEvent) {
      const snapshot = normalizeChatRunSnapshot(data.snapshot);

      this.runtimeRuns[chatKey] = {
        runId: data.runId || '',
        turnId: data.turnId || '',
        active: true,
        compact: !!data.compact,
        source: data.source === 'background' ? 'background' : 'managed',
        snapshot: snapshot?.chatKey === chatKey && snapshot.runId === data.runId ? snapshot : null,
      };
      this._touchRun(chatKey);
    },
    /**
     * События управляемого запуска относятся только к текущему активному run.
     * Без runId сохраняется совместимость фонового потока и старого сервера.
     */
    _ownsRunEvent(data: ChatRunEvent) {
      const current = this.runtimeRuns[data.chatKey];

      if (data.runId) {
        return current?.active && current.runId === data.runId;
      }

      return !current?.active || !current.runId;
    },
    /**
     * Запуск окончен: его недописанные черновики помечаются оборванными в этом окне.
     * Без runId ничего не делаем — чужой или старый chat-done не трогает идущий ход.
     */
    _closeInTurnDrafts(chatKey: string, runId?: string) {
      const run = this.inTurnRuns[chatKey];

      if (runId && run?.runId === runId) {
        closeOpenDrafts(run);
      }
    },
    /**
     * Канал привязан к запуску, поэтому новый run заменяет прежний целиком.
     * Поздние события сверяются с runId и не переоткрывают старый канал.
     */
    _ensureInTurn(chatKey: string, runId: string, parentTurnId = ''): ChatInTurnRun | null {
      if (!chatKey || !runId) {
        return null;
      }

      const old = this.inTurnRuns[chatKey];

      if (old?.runId === runId) {
        return old;
      }
      if (old) {
        old.active = false;
      }

      const run = newChatInTurnRun(chatKey, runId);

      run.parentTurnId = parentTurnId;
      this.inTurnRuns[chatKey] = run;

      return run;
    },
    /**
     * Снимок активного хода объединяет готовность канала и первую страницу сообщений.
     * Ревизии защищают оба вида данных от отката поздним ответом другого запроса.
     */
    _mergeInTurnSnapshot(
      chatKey: string, runId: string,
      snapshot: (InTurnPage & InTurnAvailability) | null | undefined, parentTurnId = '',
    ) {
      const run = this._ensureInTurn(chatKey, runId, parentTurnId);

      if (!run || !snapshot) {
        return;
      }
      if (parentTurnId) {
        run.parentTurnId = parentTurnId;
      }

      mergeInTurnAvailability(run, snapshot);
      mergeInTurnPage(run, snapshot);
      this._materializeInTurn(run);
    },
    /**
     * Проекция канонических записей отделена от побочных эффектов Pinia.
     * Сохраняем историю только после изменения видимой группы запуска.
     */
    _materializeInTurn(run: ChatInTurnRun) {
      const session = this._find(run.chatKey);

      if (!session || !this.isChatMessagesLoaded(run.chatKey)) {
        return;
      }

      const previous = session.messages || [];
      const messages = measureChatPerformance('chat.materialize',
        () => materializeInTurnMessages(previous, run), () => ({ messages: previous.length }));

      if (messages === previous) {
        return;
      }

      session.messages = messages;
      session.updatedAt = Date.now();
      this._persist();
    },
    /**
     * Первая страница восстанавливает проекцию даже при уже известном запуске.
     * Повторные страницы пропускают только неизменённую историю, но не чтение и ACK-барьер.
     */
    async _reconcileInTurn(chatKey: string, runId: string): Promise<boolean> {
      if (!chatKey || !runId || !this.isChatMessagesLoaded(chatKey)) {
        return false;
      }

      const current = this.inTurnRuns[chatKey];
      const historical = current && current.runId !== runId;
      const run = historical ? newChatInTurnRun(chatKey, runId) : this._ensureInTurn(chatKey, runId);

      if (!run) {
        return false;
      }
      if (historical) {
        run.active = false;
      }

      let afterSequence = 0;
      let throughSequence = 0;
      let projectedMessages: ChatMessage[] | undefined;
      let projectedLength = -1;
      let projectedParentTurnId = run.parentTurnId;

      for (let pages = 0; pages < 100; pages += 1) {
        let page;

        try {
          page = decodeInTurnPage(await api.get(`/api/chat/in-turn?chatKey=${encodeURIComponent(chatKey)}`
            + `&runId=${encodeURIComponent(runId)}&afterSequence=${afterSequence}`
            + (throughSequence ? `&throughSequence=${throughSequence}` : '')));
        } catch (caught) {
          const error = chatFailure(caught);

          return error?.status === 404 && !run.entries.length;
        }

        if (!throughSequence) {
          throughSequence = page.throughSequence || 0;
        }

        mergeInTurnAvailability(run, page.availability);

        const changed = mergeInTurnPage(run, page);
        const messages = this._find(chatKey)?.messages;
        const historyChanged = messages !== projectedMessages
          || (messages?.length || 0) !== projectedLength
          || run.parentTurnId !== projectedParentTurnId;

        if (pages === 0 || changed || historyChanged) {
          this._materializeInTurn(run);
          projectedMessages = this._find(chatKey)?.messages;
          projectedLength = projectedMessages?.length || 0;
          projectedParentTurnId = run.parentTurnId;
        }

        if (page.nextAfterSequence === null) {
          return true;
        }
        if (!Number.isSafeInteger(page.nextAfterSequence)
          || page.nextAfterSequence <= afterSequence) {
          return false;
        }

        afterSequence = page.nextAfterSequence;
      }

      return false;
    },
    /**
     * Обычный POST и восстановление его потерянного ответа завершают одну попытку.
     * Полученный receipt материализуется до удаления сохранённого id отправки.
     */
    _confirmInTurnReceipt(run: ChatInTurnRun, receipt: InTurnReceipt) {
      mergeInTurnEntry(run, receipt);
      this._materializeInTurn(run);
      delete this.inTurnAttempts[run.chatKey];

      return receipt;
    },
    async sendInTurn(chatKey: string, text: string, attachments: ChatAttachment[] = []) {
      return Boolean(await this.sendInTurnReceipt(chatKey, text, attachments));
    },
    /**
     * Повтор текста в том же запуске использует прежний id, пока исход не подтверждён.
     * При потере ответа POST сначала ищем receipt, чтобы не отправить второй экземпляр.
     * Картинки входят в отпечаток попытки: тот же текст с другим файлом — новая реплика.
     * Подтверждение также даёт композеру точную реплику для перехода в ленте.
     */
    async sendInTurnReceipt(
      chatKey: string, text: string, attachments: ChatAttachment[] = [],
    ): Promise<InTurnReceipt | null> {
      const run = this.inTurnRuns[chatKey];
      const value = String(text || '').trim();
      const files = attachments.map((a) => ({ file: a.file, name: a.name }));
      const filesKey = files.map((a) => a.file).join('\n');

      if (this.inTurnProtocol !== IN_TURN_PROTOCOL || !run?.active
        || !run.availability?.available || (!value && !files.length)
        || utf8Bytes(value) > IN_TURN_TEXT_LIMIT_BYTES) {
        return null;
      }

      const prior = this.inTurnAttempts[chatKey];
      const attempt = prior?.runId === run.runId && prior?.text === value
        && (prior.filesKey || '') === filesKey
        ? prior
        : {
          runId: run.runId,
          text: value,
          filesKey,
          messageId: newTurnId(),
          sentAt: Date.now(),
        };

      this.inTurnAttempts[chatKey] = attempt;

      try {
        const receipt = decodeInTurnReceipt(await api.post('/api/chat/in-turn', {
          chatKey,
          targetRunId: run.runId,
          messageId: attempt.messageId,
          text: value,
          ...(files.length ? { attachments: files } : {}),
          sentAt: attempt.sentAt,
        }));

        return this._confirmInTurnReceipt(run, receipt);
      } catch (caught) {
          const error = chatFailure(caught);
        // POST мог дойти, а ответ потеряться. Сверяем тот же id; новую реплику не создаём.
        try {
          const found = decodeChatEnvelope(await api.get(
            `/api/chat/in-turn?chatKey=${encodeURIComponent(chatKey)}`
            + `&ids=${encodeURIComponent(attempt.messageId)}`));
          const receipt = found?.messages?.[attempt.messageId];

          if (receipt) {
            return this._confirmInTurnReceipt(run, receipt);
          }
        } catch {
          // Исход передачи всё ещё неизвестен; тот же id сохранён для ручного повтора.
        }

        this.inTurnError = error?.data?.message || error?.message || tr(
          'core.chatNeUdalosOtpravitUtochnenie',
        );

        return null;
      }
    },
    /**
     * Только подтверждённый ответ разрешает применять копию и записывать историю.
     * Параллельные читатели ждут один проход, а отказ освобождает его для новой попытки.
     */
    async _load(): Promise<void> {
      const runtime = chatLoadRuntimeFor(this);

      if (runtime.promise) {
        return runtime.promise;
      }
      if (runtime.disposed || this.loaded) {
        return;
      }

      clearTimeout(runtime.timer ?? undefined);
      runtime.timer = null;
      runtime.controller = new AbortController();
      this.loading = true;
      historyPersistenceFor(this).clear();
      selectionStateFor(this).clear();
      persistenceProjections.get(toRaw(this))?.clear();
      previewCaches.get(toRaw(this))?.clear();

      const job = (async () => {
        let j;

        try {
          j = decodeChatPage(await api.get('/api/chat/store/list?page=1&archived=0&limit=40', {
            idleTimeoutMs: 30000,
            retry: false,
            signal: runtime.controller!.signal,
          }));
        } catch (error) {
          if (!runtime.disposed) {
            this.loadError = chatLoadFailure(error);
          }

          return;
        }

        if (runtime.disposed) {
          return;
        }

        this.pagingEnabled = true;
        this._acceptChatFilterProtocols(j);
        Object.assign(this.pageFor('', false), j.page, {

          ids: j.sessions.map((head) => head.id),
          depth: 1,
          loaded: true,
          error: '',

        });
        this.catalogSummary = j.summary;
        this.compactWindow = Math.max(0, Number(j.compactWindow) || 0);
        this.turnProtocol = Number(j.turnProtocol) === TURN_PROTOCOL ? TURN_PROTOCOL : 0;
        this.workdirProtocol = Number(j.workdirProtocol) === 1 ? 1 : 0;
        this.historyStepReuseProtocol = j.historyStepReuseProtocol === 1 ? 1 : 0;

        const picked = pickStore({
          ...j,
          sessions: [],
          archived: [],
        });

        Object.assign(this, picked);
        this.speech = normalizeSpeechSnapshot(j.speech, this.speech);

        this._applyPageHeads([...j.sessions, ...j.archived]);

        this._setCatalogPageTail(chatPageKey(), false, j.sessions.at(-1));

        this.loaded = true;
        this.loadError = null;
        runtime.delay = 0;
        this._markSent({ fromServer: true });

        const snapshot = readSnapshot();

        for (const copy of [...(snapshot?.sessions || []), ...(snapshot?.archived || [])]) {
          const current = this._find(copy.id);

          if (copy.historyWindow || !current || (copy.updatedAt || 0) > (current.updatedAt || 0)) {
            runtime.snapshots.set(copy.id, copy);
            runtime.snapshotSources.set(copy.id, JSON.stringify(copy));
          }
        }

        if (!j.summary.active && !j.summary.archived && !runtime.snapshots.size) {
          try {
            const legacy = decodeChatEnvelope(JSON.parse(localStorage.getItem(LS_KEY) || 'null'));

            for (const copy of [...(legacy.sessions || []), ...(legacy.archived || [])]) {
              runtime.snapshots.set(copy.id, copy);
              runtime.importedLegacy = true;
            }
          } catch { /* Повреждённая прежняя копия не заменяет каталог. */ }
        }

        this._loadVisibleChats();

        /**
         * Pending ждёт первую попытку восстановления, сохраняя порядок записи и ACK.
         * Наличие страховок отделяет эту работу от готовности списка и завершения ensure.
         */
        const recover = async () => {
          this._restoreChatSnapshots();

          while (runtime.snapshotJobs.size && !runtime.disposed) {
            await Promise.all([...runtime.snapshotJobs.values()]);
          }

          if (runtime.disposed) {
            return;
          }

          await this._collectPending();
          await this._loadWaiting();
          await this._loadActive();
          await this._reconcileDeliveries();
        };

        if (runtime.snapshots.size) {
          void recover().catch((error) => {
            if (!runtime.disposed) {
              this._saveFailed(true, errorMessage(error, tr('core.chatNeUdalosSveritIstoriyu')));
            }
          });
        } else {
          await recover();
        }
      })().finally(() => {
        if (runtime.promise === job) {
          runtime.promise = null;
          runtime.controller = null;
          this.loading = false;
          scheduleChatLoad(this, runtime);
        }
      });

      runtime.promise = job;

      await job;
    },
    /**
     * Ручной повтор и события восстановления опережают ожидающую паузу.
     * Уже начатая загрузка сохраняет single-flight и не отменяется новым нажатием.
     */
    async retryLoad(): Promise<void> {
      const runtime = chatLoadRuntimeFor(this);

      if (runtime.disposed || this.loaded) {
        return;
      }
      if (runtime.promise) {
        return runtime.promise;
      }

      clearTimeout(runtime.timer ?? undefined);
      runtime.timer = null;
      await this.ensure();
    },
    /**
     * Слушатели восстановления ставятся до первого ожидания и снимаются при dispose.
     * Возврат на экран использует общий стор и единственный SSE вкладки.
     */
    _initLoadRecovery() {
      const runtime = chatLoadRuntimeFor(this);

      if (runtime.listening || runtime.disposed) {
        return;
      }

      runtime.listening = true;

      const retry = () => {
        void this.retryLoad();
      };

      if (typeof window !== 'undefined') {
        const browser = window;

        browser.addEventListener('online', retry);
        runtime.off.push(() => browser.removeEventListener('online', retry));
      }
      if (typeof document !== 'undefined') {
        const page = document;
        const visible = () => {
          if (page.visibilityState === 'visible') {
            retry();
            this._loadVisibleChats();
          }
        };

        page.addEventListener('visibilitychange', visible);
        runtime.off.push(() => page.removeEventListener('visibilitychange', visible));
      }
    },
    /**
     * Недоставленные ответы (chats/pending на сервере): раскладываем по чатам, dedup по
     * pid в сообщении, подтверждаем удалением. Проход один за раз: повторные hello и
     * chat-orphan во время прохода дают ещё один проход после него, а не гонку двух.
     */
    _collectPending(): Promise<void> {
      if (collectJob) {
        collectAgain = true;

        return collectJob;
      }

      collectJob = (async () => {
        do {
          collectAgain = false;
          await this._collectPendingOnce();
        } while (collectAgain);
      })().finally(() => {
        collectJob = null;
      });

      return collectJob;
    },
    /**
     * Один проход по pending. Запись подтверждается (DELETE) только после того, как
     * ответ устойчиво лёг в историю на сервере: раньше подтверждение уходило сразу, а
     * запись — дебаунсом, и закрытие вкладки между ними теряло ответ насовсем. Запись
     * чата, которого в окне нет, не удаляется: её подберёт окно, где этот чат есть.
     */
    async _collectPendingOnce() {
      if (!this.loaded) {
        return;
      }

      const runtime = chatLoadRuntimeFor(this);
      const epochs = new Map(runtime.epochs);
      const catalogMutation = runtime.catalogEpoch;
      const isCurrent = (id: string) => !runtime.disposed
        && (runtime.epochs.get(id) || 0) === (epochs.get(id) || 0);
      let j = null;

      try {
        j = decodeChatReconcile(await api.post('/api/chat/store/reconcile', {
          ...(this.pagingEnabled ? { knownIds: [...chatLoadRuntimeFor(this).versions.keys()] } : {}),
          loadedIds: [...this.sessions, ...this.archived]
            .filter((chat) => this.isChatMessagesLoaded(chat.id)).map((chat) => chat.id),
          deliveryIds: [...chatLoadRuntimeFor(this).heads.values()]
            .filter((head) => head.pendingDelivery && !this.isChatMessagesLoaded(head.id))
            .map((head) => head.id),
        }));

        this._acceptCatalogSummary(j.summary, catalogMutation);

        for (const head of j.heads) {
          if (!isCurrent(head.id)) {
            continue;
          }

          this._applyChatHead(head);

          // Принятая шапка сама меняет поколение; receipt относится к ней же.
          // Более позднее открытие или запись по-прежнему отменяет этот ответ.
          epochs.set(head.id, runtime.epochs.get(head.id)!);

          if (!head.pendingDelivery && !this.isChatMessagesLoaded(head.id)) {
            for (const [turnId, entry] of runtime.deliverySeen) {
              if (entry.chatId === head.id) {
                runtime.deliverySeen.delete(turnId);
                this._forgetDelivery(turnId);
              }
            }
          }
        }
        for (const id of j.gone) {
          if (isCurrent(id)) {
            this._dropRemoteChat(id);
          }
        }
        for (const receipt of j.deliveries) {
          if (!isCurrent(receipt.chatId) || !this._find(receipt.chatId)
            || this.isChatMessagesLoaded(receipt.chatId)) {
            continue;
          }

          const firstSeen = runtime.deliverySeen.get(receipt.turnId)?.at || Date.now();
          const at = receipt.sentAt || firstSeen;

          runtime.deliverySeen.set(receipt.turnId, { chatId: receipt.chatId, at });

          if (receipt.state !== 'unknown') {
            continue;
          }

          const remaining = FOREIGN_DELIVERY_GRACE_MS - (Date.now() - at);

          if (remaining <= 0) {
            this.deliveries[receipt.turnId] = deliveryOf(receipt.chatId, 'lost', 0);
          } else if (!reconcileTimer) {
            reconcileTimer = setTimeout(() => {
              reconcileTimer = null;
              void this._reconcileDeliveries();
            }, remaining);
            unrefTimer(reconcileTimer);
          }
        }
      } catch {
        return;
      }

      if (runtime.disposed) {
        return;
      }

      const entries = Array.isArray(j?.pending) ? j.pending : [];

      if (!entries.length) {
        return;
      }

      const settled = new Map();

      for (const p of entries) {
        if (!p?.id) {
          continue;
        }

        const place = p.chatKey && this.isChatMessagesLoaded(p.chatKey) ? this._find(p.chatKey) : null;

        if (!place) {
          continue;
        }

        // Даже уже видимый pid не доказывает, что страницы уточнений этого run записаны.
        // Пока сверка не закончилась, pending остаётся на сервере как страховка.
        if (p.runId && p.source !== 'background' && !await this._reconcileInTurn(place.id, p.runId)) {
          continue;
        }

        this._applyPending(place, p);

        if (!settled.has(place.id)) {
          settled.set(place.id, []);
        }

        settled.get(place.id).push(p.id);
      }
      for (const [chatId, ids] of settled) {
        try {
          await this._writeChat(chatId);
        } catch {
          // Запись истории не прошла — подтверждать нечем, pending подождёт.
          this._persist();
          continue;
        }

        for (const id of ids) {
          await api.del(`/api/chat/pending/${id}`).catch(() => { /* подберём в следующий раз */ });
        }
      }
    },
    /**
     * Чат для записи pending. Если в окне его нет, он мог появиться на другом устройстве
     * за время разрыва — тянем с сервера. 'gone' — сервер такого чата не знает.
     */
    async _chatForPending(chatKey?: string) {
      const local = this._find(chatKey);

      if (!chatKey || !this.isChatMessagesLoaded(chatKey)) {
        return null;
      }

      if (local) {
        return local;
      }
      if (!chatKey) {
        return 'gone';
      }

      try {
        const raw = await api.get(
          `/api/chat/store/chat/${chatKey}${this.pagingEnabled ? '?window=1' : ''}`,
        );
        const { chat } = decodeChatEnvelope(raw);

        if (this.pagingEnabled && chat && isRecord(raw)) {
          chat.historyWindow = decodeChatWindow(raw.window, chat.messages.length);
        }

        if (!chat?.id) {
          return 'gone';
        }

        this._applyRemoteChat(chat, !!chat.archived, { notifyReply: false });

        return this._find(chatKey);
      } catch (caught) {
          const error = chatFailure(caught);

        return error?.status === 404 ? 'gone' : null;
      }
    },
    /**
     * Разложить одну запись pending в чат. Повторный вызов с той же записью ничего не
     * меняет (dedup по pid), поэтому проход можно безопасно повторять.
     */
    _applyPending(s: ChatSession, p: ChatResult) {
      // Ответ мог прийти после F5: применяем семантическое имя, только если человек
      // не заменил временный заголовок вручную, пока агент работал.
      // Сервер помнит весь текст запроса, а человек писал только то, что после
      // блока выжимки: сравниваем и восстанавливаем видимую часть, иначе выжимка
      // всплывала бы в переписке отдельным «сообщением пользователя».
      const userText = stripSeed(p.userText);
      const current = this.runtimeRuns[s.id];
      // Старый сервер мог восстановить ошибку без runId. Связываем её с видимой
      // лентой только по точному совпадению принятого хода, чтобы не задеть следующий.
      const interruptedRun = p.role === 'error' && p.interruptedBy === 'server_shutdown'
        && p.turnId && current?.turnId === p.turnId && (!p.runId || p.runId === current.runId)
        ? current : null;
      const runId = p.runId || interruptedRun?.runId;
      const ownsRuntime = !current?.active || (!!runId && runId === current.runId);

      if (p.title) {
        const provisional = provisionalChatTitle(userText, { hasAttachments: !!p.hadAttachments });

        applyGeneratedChatTitle(s, p.title, provisional);
      }
      // Итог принятого хода: его реплика больше не ждёт ни приёма, ни очереди.
      if (p.turnId) {
        this._settleTurnMessage(s, p.turnId, { finished: true });
      }
      if (interruptedRun?.active) {
        interruptedRun.active = false;
        delete interruptedRun.finishing;
        this._touchRun(s.id);
        this._closeInTurnDrafts(s.id, runId);

        const inTurn = this.inTurnRuns[s.id];

        if (inTurn && inTurn.runId === runId) {
          inTurn.active = false;
        }

        if (!s.inflight) {
          s.sending = s.messages.some((message) => message.role === 'user' && message.queued);
          s.stopping = false;
        }
      }

      const seen = (s.messages || []).some((m) => m.pid === p.id);

      if (seen) {
        return;
      }
      if (p.compact && !ownsRuntime) {
        return;
      }
      if (p.compact) {
        // Окно перезагрузили посреди сжатия: его итог — не ответ агента, а семя новой
        // сессии. Потерять его — значит потерять память после сжатия, а старый id
        // сессии увёл бы следующий ход обратно в полный контекст.
        try {
          applyCompactResult(s, p, s.contextTokens || 0);
        } catch (caught) {
          const e = chatFailure(caught);

          s.messages.push({
            role: 'error',
            text: tr('core.coreSzhatKontekstNeUdalos', { message: e.message }),
          });
        }

        s.messages.at(-1)!.pid = p.id;
        s.compacting = false;
        s.sending = false;
        s.offline = false;
        s.updatedAt = p.at || Date.now();

        return;
      }
      // Гонка last-write-wins могла затереть сам вопрос — восстанавливаем его перед ответом.
      const restored = p.turnId
        ? (s.messages || []).some((m) => m.role === 'user' && m.turnId === p.turnId)
        : (s.messages || []).slice(-12).some((m) => m.role === 'user' && m.text === userText);
      // Видимый хвост запуска доказывает, что вопрос уже находится в старшей части ленты.
      // Частичная загрузка не должна восстанавливать его копию после финального ответа.
      const representedRun = (s.messages || []).some((m) =>
        !!runId && m.runId === runId || !!p.turnId && m.parentTurnId === p.turnId);

      if (userText && !restored && !representedRun) {
        const sentAt = messageSentAt(p.userSentAt);

        s.messages.push({
          role: 'user',
          text: userText,
          pid: `${p.id}:u`,
          ...(p.turnId ? { turnId: p.turnId } : {}),
          ...(sentAt ? { sentAt } : {}),
        });
      }

      const role = p.role || 'assistant';

      applyAssistantFinal(s.messages, { ...p, runId }, {
        role,
        text: p.reply || tr('core.corePusto'),
        cost: p.cost ?? null,
        pid: p.id,
        steps: p.steps?.length ? p.steps : interruptedRun ? s.steps || [] : [],
        model: p.model || '',
        actualModel: p.actualModel || '',
        effort: p.effort || '',
        // Как и в send(): остановленный ход помечаем для серверного досье.
        ...(p.stopped ? { stopped: true } : {}),
        // Прерван перезапуском сервера или обрывом CLI: по метке чат предложит продолжить ход.
        ...(p.interruptedBy ? { interruptedBy: p.interruptedBy } : {}),
      });
      // Выжимка ушла вместе с этим ходом. Если он её не донёс (сессия сброшена, ход
      // упал), она снова ждёт следующего сообщения — как это делал send() в своём окне.
      const seed = p.turnId && (p.sessionReset || role === 'error') ? seedOf(p.userText) : '';

      if (seed && !s.pendingSeed) {
        s.pendingSeed = seed;
      }
      if (ownsRuntime && p.sessionReset) {
        clearSessionContext(s);
        s.sessionResetFailed = false;
      } else if (ownsRuntime) {
        if (p.sessionId) {
          s.sessionId = p.sessionId;
        }

        applyContextUsage(s, p);

        if (p.sessionResetFailed) {
          s.sessionResetFailed = true;
        }
      }
      if (role === 'error' && p.turnId) {
        s.error = p.reply || '';
      }
      // Строку хода старого синхронного запуска снимаем здесь. У принятого хода её
      // снимает chat-done или сверка активных ходов: в очереди чата мог стартовать
      // следующий ход, и ответ предыдущего не должен гасить его «думает…».
      if (!p.turnId && p.source !== 'background' && ownsRuntime) {
        s.sending = false;
      }
      // Ответ оборванного хода забран — плашка «связь прервалась» своё отслужила.
      s.offline = false;
      s.updatedAt = p.at || Date.now();
      this._notifyReply(s, p.reply || tr('core.corePusto'), `${p.chatKey}:pid:${p.id}`);
    },
    // Сохранение на сервер с дебаунсом — вызовы дискретные, но склеиваем всплески.
    // flush=true — писать немедленно (критичные моменты: только что добавленное
    // сообщение пользователя не должно потеряться из-за гонки окон/перезагрузки).
    // snapshot=false — сохранение, ради которого страховочный снимок не нужен (черновик:
    // он не ответ агента, терять при рестарте сервера там нечего). Флаг накапливается, а не
    // берётся у последнего вызова: иначе правка черновика, пришедшая в те же 300 мс дебаунса,
    // отменила бы снимок только что полученного ответа.
    _persist(flush = false, { snapshot = true, delayMs = 300 } = {}) {
      if (!this.loaded || chatLoadRuntimeFor(this).disposed) {
        return;
      }

      clearTimeout(persistTimer ?? undefined);

      if (snapshot) {
        needSnapshot = true;
      }

      /**
       * Снимок и dirty-проверка переиспользуют проекции неизменённых реактивных чатов.
       * Очереди берут свежие данные отдельно, а страховка сохраняется до отправки запросов.
       */
      const write = () => {
        if (!this.loaded || chatLoadRuntimeFor(this).disposed) {
          return;
        }

        const finish = startChatPerformance('chat.persist', () => ({
          chats: this.sessions.length + (this.archived?.length || 0),
        }));
        const state = historyPersistenceFor(this);

        const cache = persistenceProjections.get(toRaw(this))!;
        const loadedSessions = this.sessions.filter((chat) => this.isChatMessagesLoaded(chat.id));
        const loadedArchived = (this.archived || [])
          .filter((chat) => this.isChatMessagesLoaded(chat.id));
        const allChats = [...this.sessions, ...(this.archived || [])];
        const projections = {
          sessions: loadedSessions.map((chat) => cache.get(chat)),
          archived: loadedArchived.map((chat) => cache.get(chat, true)),
        };
        const meta = {
          activeId: this.activeId,
          defModel: this.defModel,
          defModelRef: this.defModelRef,
          defEffort: this.defEffort,
          defMode: this.defMode,
          defWorkdir: this.defWorkdir,
          recentWorkdirs: this.recentWorkdirs,
        };
        // Страховочный снимок в браузере: переживает падение и перезапуск сервера.
        // Без него ответ, пришедший последним, терялся насовсем — «следующего изменения»,
        // на котором он бы сохранился, могло и не быть.
        if (needSnapshot && !chatLoadRuntimeFor(this).snapshots.size) {
          writeSnapshot({
            ...meta,
            sessions: loadedSessions.map(slimOf),
            archived: loadedArchived.map(archivedSlimOf),
          }, projections);
          needSnapshot = false;
        }
        // Каждый чат — свой запрос, и только если он реально изменился.
        const jobs = [];
        const alive = new Set(allChats.map((chat) => chat.id));

        for (const id of chatLoadRuntimeFor(this).headOnly) {
          const head = this._find(id);

          if (head && this._dirty(head)) {
            jobs.push(this._writeChat(id));
          }
        }
        // Чат, которого нет на сервере в этом виде, ставится в очередь записи; чаты,
        // попавшие в alive, переживут сверку удалённых ниже.
        const push = (c: ChatRecord, projection: { fingerprint: { value: string } }) => {
          if (!c?.id) {
            return;
          }

          alive.add(c.id);

          // Расхождение unread с подтверждённой шапкой требует записи даже при
          // неизменном отпечатке: сервер мог сменить флаги молча (см. chatFlagsDivergedFromHead).
          if (state.isSent(c, projection.fingerprint.value)
            && !chatFlagsDivergedFromHead(this, c.id, c.unread)) {
            return;
          }
          // Очередь чата сама возьмёт свежий снимок в момент отправки и не пошлёт
          // тот же снимок второй раз, пока предыдущий PUT ждёт ответа.
          if (flush) {
            jobs.push(this._writeChat(c.id));

            return;
          }

          // Страховка уже записана: обычный PUT получает отдельную задачу браузера.
          // Очередь заново читает чат; dispose отменяет ещё не начатую запись этого экземпляра.
          const send = new Promise((resolve) => setTimeout(resolve, 0)).then(() => (
            historyPersistence.get(toRaw(this)) === state ? this._writeChat(c.id!) : null
          ));

          jobs.push(send);
        };

        // Dirty-сигнатуре нужны только id и messages; JSON-отпечаток уже есть в проекции.
        loadedSessions.forEach((c, index) => push(c, projections.sessions[index]!));
        loadedArchived.forEach((c, index) => push(c, projections.archived[index]!));
        cache.prune(allChats);
        // Чат исчез из стора (удалили, вытеснили из архива) — убираем и на сервере.
        for (const id of new Set([
          ...historyPersistenceFor(this).sentChats.keys(), ...chatLoadRuntimeFor(this).versions.keys(),
        ])) {
          if (alive.has(id) || chatLoadRuntimeFor(this).deleting.has(id)) {
          continue;
        }

          chatLoadRuntimeFor(this).deleting.add(id);
          jobs.push(catalogMutation(this, id, () => api.del(`/api/chat/store/chat/${id}?origin=${WINDOW_ID}`))
            .then(() => {
              chatLoadRuntimeFor(this).versions.delete(id);
              chatLoadRuntimeFor(this).heads.delete(id);
              chatLoadRuntimeFor(this).headOnly.delete(id);
              historyPersistenceFor(this).forget(id);
              selectionStateFor(this).forget(id);
            }).finally(() => chatLoadRuntimeFor(this).deleting.delete(id)));
        }

        const metaJson = JSON.stringify(meta);

        if (metaJson !== sentMeta) {
          jobs.push(api.put('/api/chat/store/meta', { ...meta, origin: WINDOW_ID })
            .then(() => {
            sentMeta = metaJson;
          }));
        }
        if (!jobs.length) {
          finish();

          return;
        }

        Promise.all(jobs)
          .then(() => {
          if (chatLoadRuntimeFor(this).disposed) {
            return;
          }

          retryDelay = 0;
          this._saveFailed(false);
        })
          .catch((e) => {
            if (chatLoadRuntimeFor(this).disposed) {
              return;
            }

            // Сервер недоступен (перезапускается) — повторяем с нарастающей паузой.
            // Успевшие запросы уже отметились в sentChats, повтор их не тронет.
            retryDelay = Math.min(retryDelay ? retryDelay * 2 : 1000, 15000);
            clearTimeout(retryTimer ?? undefined);
            retryTimer = setTimeout(write, retryDelay);
            this._saveFailed(true, e?.message || '');
          });

        finish();
      };

      if (flush) {
        write();
      } else {
        persistTimer = setTimeout(write, delayMs);
      }
    },
    /**
     * Барьер перед запуском executor-а: server-owned record с modelRef должен быть
     * durable раньше POST /api/chat. Иначе быстрый запрос мог обогнать debounce истории.
     * Пишет через общую очередь чата: летящий PUT того же чата сначала получает ответ,
     * и CAS-база барьера — уже его ревизия, а не устаревшая копия.
     */
    async _saveChatNow(session: ChatSession): Promise<ChatEnvelope | null> {
      if (!session?.id) {
        throw new Error(tr('core.telegramChatNeVybran'));
      }

      clearTimeout(persistTimer ?? undefined);
      // Именно эту модель человек видел в отправляющем окне. stale-ack сообщает
      // server-owned модель чужой ревизии; принять её и продолжить означало бы
      // незаметно запустить не того исполнителя. На повторном CAS сохраняем свой выбор.
      const intendedWorkdir = session.workdir;
      const intendedTask = session.taskId || null;
      const intendedEpoch = session.workdirState?.epoch || 0;
      const intendedSelection = {
        model: session.model,
        modelRef: session.modelRef ? { ...session.modelRef } : session.modelRef,
        effort: session.effort,
        mode: session.mode,
        modeSelection: session.modeSelection ? { ...session.modeSelection } : undefined,
        speed: session.speed,
      };
      const runtime = chatLoadRuntimeFor(this);
      const selections = selectionStateFor(this);
      const selected = selections.capture(session.id);

      for (let attempt = 0; attempt < CHAT_SAVE_ATTEMPTS; attempt += 1) {
        const response = await this._writeChat(session.id, { force: true });

        if (runtime.disposed || this._find(session.id) !== session) {
          throw new Error(tr('core.chatHistoryChanged'));
        }
        if (selections.newer(session.id, selected)) {
          throw chatRevisionConflict();
        }

        let confirmed = !response?.stale && sameChatSelections(intendedSelection, session);

        if (response?.stale) {
          const rawHead = await api.get(`/api/chat/store/head/${session.id}`, { retry: false });
          const responseHead = decodeChatHead(isRecord(rawHead) ? rawHead.head : null);

          if (runtime.disposed || this._find(session.id) !== session) {
            throw new Error(tr('core.chatHistoryChanged'));
          }
          if (selections.newer(session.id, selected)) {
            throw chatRevisionConflict();
          }

          const currentHead = runtime.heads.get(session.id);
          const head = currentHead && Number(currentHead.revision || 0) > Number(responseHead.revision || 0)
            ? currentHead : responseHead;

          // stale не отменяет durable-историю. Если настройки запуска совпадают,
          // чужие черновики и ответы не требуют ещё одной общей CAS-победы.
          confirmed = head.id === session.id && Number(head.revision || 0) >= Number(response.revision || 0)
            && (head.taskId || null) === intendedTask && sameChatSelections(intendedSelection, head);
        }
        if (!sameChatWorkdir(intendedWorkdir, session.workdir)
          || intendedTask !== (session.taskId || null)
          || intendedEpoch !== (session.workdirState?.epoch || 0)) {
          throw new Error(tr('core.coreRabochayaPapkaIzmenenaV'));
        }
        if (confirmed) {
          // Дополнительная шапка могла подтвердить исходный выбор после чужого.
          // Запуск читает живой чат, поэтому его настройки должны совпасть с проверенными.
          Object.assign(session, intendedSelection, {
            modelRef: intendedSelection.modelRef ? { ...intendedSelection.modelRef } : null,
          });

          return response;
        }

        // Даже успешный ACK мог прийти после внутреннего восстановления базы 409.
        // Повторяем запись с исходными настройками, сохраняя уже подтверждённую историю.
        Object.assign(session, intendedSelection, {
          modelRef: intendedSelection.modelRef ? { ...intendedSelection.modelRef } : null,
        });
      }

      throw chatRevisionConflict();
    },
    /**
     * Запись одного чата по очереди. Пока летит PUT, новые просьбы о записи этого чата
     * склеиваются в одну следующую, и снимок для неё берётся в момент отправки: правка,
     * сделанная во время полёта, не теряется, а одинаковый снимок второй раз не уходит.
     * force — барьер перед запуском хода: писать, даже если сервер уже видел этот
     * снимок, потому что нужен сам ответ (stale и ревизия для CAS).
     */
    _writeChat(id: string, { force = false } = {}): Promise<ChatEnvelope | null> {
      if (!this.isChatMessagesLoaded(id) && this.loaded) {
        return this._patchChatHead(id);
      }
      if (!this.loaded) {
        return Promise.reject(new Error(tr('core.chatStoreNotLoaded')));
      }

      let slot = chatSaves.get(id);
      const release = (run: Promise<ChatEnvelope | null>) => {
        run.catch(() => {}).then(() => {
          if (chatSaves.get(id) === slot && slot?.tail === run && !slot.next) {
            chatSaves.delete(id);
          }
        });
      };

      if (!slot) {
        // Записи этого чата нет в полёте — PUT уходит сразу, без круга по очереди.
        slot = {
          tail: null,
          next: null,
          force: false,
        };
        chatSaves.set(id, slot);

        const run = this._putChat(id, force);

        slot.tail = run;
        release(run);

        return run;
      }
      if (force) {
        slot.force = true;
      }
      if (slot.next) {
        return slot.next;
      }

      const run = slot.tail!.catch(() => {}).then(() => {
        slot.next = null;

        const forced = slot.force;

        slot.force = false;

        return this._putChat(id, forced);
      });

      slot.next = run;
      slot.tail = run;
      release(run);

      return run;
    },
    /**
     * Один PUT чата: снимок берётся в момент отправки, уже записанный без force не
     * уходит. Ответ сервера (ревизия, модель) применяется и к живому чату, и к отпечатку:
     * иначе следующий снимок считался бы отличным от сервера и уехал бы повторно.
     */
    async _putChat(id: string, force: boolean, attempt = 0): Promise<ChatEnvelope | null> {
      if (!this.loaded) {
        throw new Error(tr('core.chatStoreNotLoaded'));
      }

      if (!this.isChatMessagesLoaded(id)) {
        throw new Error(tr('core.coreSoobscheniyaChataEscheNe'));
      }

      const live = this._find(id);

      if (!live) {
        return null;
      }
      if (live.historyWindow) {
        return this._putWindowChat(id, force, attempt);
      }

      if (this.workdirProtocol && live.workdirInitializing) {
        await this._initializeWorkdir(live);
      }

      if (!this.loaded) {
        throw new Error(tr('core.chatStoreNotLoaded'));
      }

      const archived = (this.archived || []).some((item) => item.id === id);
      const state = historyPersistenceFor(this);
      const snapshot = measureChatPerformance('chat.put.prepare', () => (
        captureChatHistorySnapshot(archived ? archivedSlimOf(live) : slimOf(live))
      ), () => ({ messages: live.messages?.length || 0, steps: live.steps?.length || 0 }));

      if (live.revision && !normalizeChatWorkdir(snapshot.workdir)) {
        delete snapshot.workdir;
      }

      const fingerprint = fingerprintOf(snapshot);
      const steps = state.signature(snapshot);
      const generation = state.generation(id);
      const confirmedReplyKey = state.replyKey(id);
      const selections = selectionStateFor(this);
      const selected = selections.capture(id);

      // Расхождение unread с подтверждённой шапкой пишется принудительно: точка
      // «не прочитано» на сервере может держаться только на молчаливой чужой записи.
      if (!force && !chatFlagsDivergedFromHead(this, id, live.unread)
        && state.isSent(snapshot, fingerprint)) {
        return null;
      }

      const request = state.request(snapshot, this.historyStepReuseProtocol, live.steps);
      let response;
      const put = (url: string, body: Record<string, unknown>) => catalogMutation(
        this, id, () => api.put(url, body),
      );

      try {
        response = decodeChatEnvelope(await put(request.route, {
          chat: request.chat,
          archived,
          origin: WINDOW_ID,
          ...(request.reuseSteps ? { reuseSteps: request.reuseSteps } : {}),
        }));
      } catch (caught) {
        let error: ReturnType<typeof chatFailure> | null = chatFailure(caught);

        // Чат удалён на сервере: не показываем ошибку сохранения и не повторяем
        // запрос — чат и его страховка забываются совсем, как при событии gone.
        if (isChatDeletedFailure(error)) {
          this._dropRemoteChat(id);

          return null;
        }

        if (!request.reuseSteps || (!isHistoryStepsChanged(error)
          && error.status !== 404 && error.status !== 405)) {
          throw error;
        }

        if (isHistoryStepsChanged(error)) {
          const result = await api.get(`/api/chat/store/head/${id}`, { retry: false });
          const head = decodeChatHead(isRecord(result) ? result.head : null);

          if (head.id !== id || !Number.isSafeInteger(head.revision) || !head.revision) {
            throw chatRevisionConflict();
          }
          if (chatLoadRuntimeFor(this).disposed || this._find(id) !== live
            || state.generation(id) !== generation) {
            return null;
          }

          try {
            response = decodeChatEnvelope(await put(request.route, {
              chat: request.chat,
              archived,
              origin: WINDOW_ID,
              reuseSteps: { ...request.reuseSteps, baseRevision: head.revision },
            }));
            error = null;
          } catch (retryError) {
            error = chatFailure(retryError);

            if (!isHistoryStepsChanged(error) && error.status !== 404 && error.status !== 405) {
              throw error;
            }
          }
        }

        if (error) {
          if (chatLoadRuntimeFor(this).disposed || this._find(id) !== live
            || state.generation(id) !== generation) {
            return null;
          }

          state.resetBase(id);

          if (error.status === 404 || error.status === 405) {
            this.historyStepReuseProtocol = 0;
            state.clearBases();
          }

          // Повторный named409 подтверждает несовпадение refs после свежей головы.
          // Полный retry сохраняет исходный снимок и CAS; поздние правки остаются для следующей записи.
          response = decodeChatEnvelope(await put('/api/chat/store/chat', {
            chat: snapshot,
            archived,
            origin: WINDOW_ID
          }));
        }
      }

      if (!response) {
        throw chatRevisionConflict();
      }

      const current = this._find(id);

      if (chatLoadRuntimeFor(this).disposed || current !== live || state.generation(id) !== generation
        || (typeof response?.revision === 'number' && Number.isSafeInteger(response.revision)
          && (current.revision || 0) > response.revision)) {
        return response;
      }

      if (this.historyStepReuseProtocol === 1) {
        state.acceptAck(snapshot, response, steps);
      } else {
        state.resetBase(id);
      }

      const acknowledged = { ...snapshot };

      applySaveAck(acknowledged, response);

      if (!response?.stale) {
        selections.acknowledge(id, selected, acknowledged);
      }

      // Отпечаток — только полей снимка. Поле ответа, которого снимок не несёт (например,
      // modelRefState), навсегда делало чат «несохранённым», и каждая следующая запись
      // отправляла его целиком заново.
      for (const key of Object.keys(acknowledged)) {
        if (!Object.hasOwn(snapshot, key)) {
          delete acknowledged[key];
        }
      }

      state.markSent(acknowledged, fingerprintOf(acknowledged), steps);

      if (response.stale) {
        state.sentChats.delete(id);
      }

      if (response?.stale && !force) {
        // До GET нельзя выдавать старым настройкам свежую CAS-базу или менять селект.
        // Служебные поля памяти и папки по прежнему принадлежат серверу.
        applySaveAck(current, response, { runtimeOnly: true });

        const raw = await api.get(this.historyStepReuseProtocol === 1
          ? `/api/chat/store/head/${id}` : `/api/chat/store/chat/${id}`);
        let remote = this.historyStepReuseProtocol === 1
          ? decodeChatHead(isRecord(raw) ? raw.head : null) : decodeChatEnvelope(raw).chat;

        // Старые серверы с protocol 1 не включали effort/mode/speed в head.
        // Их отсутствие не доказывает default: полный GET нужен только для такого контракта.
        if (remote && this.historyStepReuseProtocol === 1
          && (!Object.hasOwn(remote, 'effort') || !Object.hasOwn(remote, 'mode')
            || !Object.hasOwn(remote, 'speed'))) {
          remote = decodeChatEnvelope(await api.get(`/api/chat/store/chat/${id}`)).chat;
        }

        const latest = this._find(id);

        if (chatLoadRuntimeFor(this).disposed || latest !== live || state.generation(id) !== generation) {
          return response;
        }
        if (!remote || remote.id !== id || !Number.isSafeInteger(remote.revision)) {
          throw chatRevisionConflict();
        }
        if ((latest.revision || 0) > (remote.revision || 0)) {
          return response;
        }

        const localReplyKey = projectWebChatHead({ ...latest }, '').lastReply?.key || '';
        const remoteReplyKey = (Object.hasOwn(remote, 'lastReply')
          ? remote.lastReply?.key : projectWebChatHead({ ...remote }, '').lastReply?.key) || '';
        // Сервер мог добавить новый локальный итог при первом stale PUT, сохранив
        // старый unread. Отличаем его от снимка уже прочитанного в другом окне ответа.
        const newLocalReply = !!localReplyKey && localReplyKey !== confirmedReplyKey
          && (localReplyKey === remoteReplyKey ? remote.revision === response.revision
            : !remoteReplyKey || latest.messages.some((message, index) => (
              messageNoticeKey(id, message, index) === remoteReplyKey
            )));

        latest.unread = newLocalReply ? !!latest.unread
          : localReplyKey === remoteReplyKey ? !!latest.unread && !!remote.unread : !!remote.unread;
        latest.pinned = remote.pinned === true;
        selections.rebase(id, latest, remote, selected);
        applySaveAck(latest, remote, { runtimeOnly: true });
        latest.revision = remote.revision;
        this._updateCatalogCard(id);

        if (attempt < 1) {
          return this._putChat(id, false, attempt + 1);
        }

        this._persist(false, { delayMs: 1000 });

        return response;
      }

      const confirmed = chatLoadRuntimeFor(this).heads.get(id);
      const newerHead = Number(confirmed?.revision || 0) > Number(response?.revision || 0);

      if (!newerHead) {
        applySaveAck(current, response, { preserveModel: selections.newerModel(id, selected) });
      }

      if (response.stale) {
        this._persist(false, { delayMs: 1000 });
      }

      // Наша запись — новая правда о прочтении: гасим расхождение с подтверждённой
      // шапкой, чтобы принудительный обход отпечатка не повторялся на каждом persist.
      if (confirmed && !response?.stale && !newerHead) {
        confirmed.unread = !!snapshot.unread;
        confirmed.archived = archived;
      }

      chatLoadRuntimeFor(this).epochs.set(id, (chatLoadRuntimeFor(this).epochs.get(id) || 0) + 1);

      if (!response?.stale && !newerHead) {
        const contentChanged = chatLoadRuntimeFor(this).optimisticCards.delete(id);

        this._updateCatalogCard(id, { contentChanged });
      }

      return response;
    },
    /**
     * Стор совпал с серверным — запоминаем слепки, чтобы первое же сохранение
     * не гнало всю историю заново.
     */
    _markSent({ fromServer = false } = {}) {
      const state = historyPersistenceFor(this);

      state.clear();
      selectionStateFor(this).clear();

      for (const [sessions, archived] of [[this.sessions, false], [this.archived || [], true]] as const) {
        for (const session of sessions) {
          if (!this.isChatMessagesLoaded(session.id)) {
            continue;
          }

          const snapshot = archived ? archivedSlimOf(session) : slimOf(session);

          state.markSent(snapshot, fingerprintOf(snapshot));

          if (fromServer) {
            state.acceptLoaded(session);
          }
        }
      }

      sentMeta = JSON.stringify({

        activeId: this.activeId,
        defModel: this.defModel,
        defModelRef: this.defModelRef,

        defEffort: this.defEffort,
        defMode: this.defMode,

        defWorkdir: this.defWorkdir,
        recentWorkdirs: this.recentWorkdirs,

      });
    },
    /**
     * История не сохраняется. Раньше клиент ретраил молча, и человек узнавал о потере
     * только после перезагрузки страницы — уже пустой. Поэтому о беде сообщаем —
     * но РОВНО ОДИН РАЗ, оповещением, пока не восстановится: постоянная плашка в чате
     * ходила за человеком по всем чатам и превращалась в шум.
     */
    _saveFailed(bad: unknown, msg = '') {
      if (!bad) {
        this.saveError = null;
        saveWarned = false;
        dismissAlert('chat-save-error');

        return;
      }

      this.saveError = msg || tr('core.chatServerNePrinyalZapis');

      if (saveWarned) {
        return;
      }

      saveWarned = true;
      alertUser({
        id: 'chat-save-error',
        tone: 'danger',
        sticky: true,
        title: messageRef('core.saveChatTitle'),
        body: messageRef('core.saveChatBody', { error: this.saveError }),
      });
    },
    _get(id?: string | null): ChatSession | null {
      return this._sessionsById.get(id ?? '') || null;
    },
    _find(id?: string | null): ChatSession | null {
      return this.session(id ?? '');
    },

    /**
     * Чат из истории мог прийти без части полей (запись старой версии, ручная правка
     * файла, чужой источник) — дозаполняем, иначе рендер падает на первом же обращении.
     */
    _normalize(list: ChatSession[]) {
      for (const s of list || []) {
        s.messages ||= [];
        s.pinned = s.pinned === true;
        s.modelRef ||= null;
        s.revision ??= 0;
        s.contextTokens ??= 0;
        s.contextWindow ??= 0;
        s.contextMetric ??= '';
        s.contextIsEstimate ??= false;
        s.totalInputTokens ??= 0;
        s.cachedInputTokens ??= 0;
        s.contextCache = normalizeContextCache(s.contextCache);
        // До active-input-v1 GrigDesk сохранял cumulative input как «контекст».
        // Старые миллионы переносим в расход и гасим кольцо до следующего точного хода.
        if (s.sessionId && isCodexChat(s) && s.contextMetric !== CODEX_CONTEXT_METRIC) {
          s.totalInputTokens = Math.max(s.totalInputTokens, s.contextTokens);
          s.contextTokens = 0;
          s.contextWindow = 0;
          s.contextMetric = 'legacy-unavailable';
          s.contextIsEstimate = true;
        }

        s.sending = false;
        s.error ??= null;
        s.steps ||= [];
        s.draft ??= '';
        s.draftAttachments = draftAttachmentsOf(s.draftAttachments);
        s.pendingSeed ??= '';

        if (s.workdir === undefined) {
          s.workdir = { kind: 'grigdesk' };
        }

        s.compactedAt ??= 0;
        s.compacting = false;
        s.sessionResetting = false;
        s.sessionResetFailed ??= false;
      }

      return list;
    },
    /** Один exact-контракт для page/bubble и уведомлений; route/CSS здесь не угадываем. */
    _visible(id?: string) {
      return chatVisibility.isVisible(id);
    },
    /**
     * Поверхность сообщает реальную видимость, включая скрытую телефонную колонку.
     * Выбор activeId сам по себе не разрешает загрузку истории.
     */
    registerSurface(owner: unknown, initial: { chatId?: unknown; visible?: unknown } = {}) {
      const surface = chatVisibility.register(owner, initial);

      this._loadVisibleChats();

      return {
        update: (next: { chatId?: unknown; visible?: unknown } = {}) => {
          const updated = surface.update(next);

          this._loadVisibleChats();

          return updated;
        },
        dispose: () => surface.dispose(),
      };
    },
    /**
     * Видимая поверхность гасит оповещения чата даже без метки непрочитанного.
     * Скрытый, но смонтированный чат не меняет ни тосты, ни unread.
     */
    markRead(id: string) {
      if (!this._visible(id) || this._find(id)?.historyWindow?.stale) {
        return;
      }

      dismissAlertScope(`chat:${id}`);

      const s = this._get(id) || this.archived.find((x) => x.id === id);

      if (!s?.unread) {
        return;
      }

      this._clearUnread(s);
      this._persist();
    },
    _clearUnread(session: ChatSession) {
      this._noteCatalogEdit(session.id);
      session.unread = false;
    },
    /**
     * Явное прочтение охватывает весь каталог, включая архив и шапки за первой страницей.
     * Гасим оповещения об ответах, сохраняя вопросы агента и ожидающие разрешения.
     */
    async markAllRead() {
      if (this.pagingEnabled && this.knownUnreadCount < this.unreadCount) {
        await this.ensureUnreadHeads();
      }

      if (!this.loaded || chatLoadRuntimeFor(this).disposed) {
        return;
      }

      const unread = [...this.sessions, ...this.archived]
        .filter((s) => s.unread && s.purpose !== 'route-editor');

      for (const session of unread) {
        this._clearUnread(session);
        dismissAlert(`chat-${session.id}`);
      }

      if (unread.length) {
        this._persist();
      }
    },

    /**
     * Единая точка оповещения об ответе. Нужна не только send(): мобильная PWA часто
     * теряет длинный HTTP-запрос в фоне, а готовый ответ потом забирает из pending или
     * общей истории. Раньше эти два пути обновляли сообщения, но вообще не звонили.
     *
     * markUnread=false у путей синхронизации с сервером: метка непрочитанного — состояние
     * сервера, и ответ, прочитанный на другом устройстве, не должен снова становиться
     * точкой в окне, где чат просто не открыт. Оповещение при этом остаётся.
     */
    _notifyReply(s: ChatSession, text: string, noticeKey = '', { markUnread = true } = {}) {
      if (!s || s.purpose === 'route-editor' || this._visible(s.id)) {
        return false;
      }

      const key = noticeKey
        || messageNoticeKey(s.id, { role: 'assistant', text }, (s.messages || []).length - 1);

      if (!rememberReplyNotice(key)) {
        return false;
      }

      if (markUnread && !s.unread) {
        this._noteCatalogEdit(s.id);
        s.unread = true;
      }

      alertUser({
        id: `chat-${s.id}`,
        scope: `chat:${s.id}`,
        tone: 'accent',
        title: messageRef('core.agentReplied', { name: this.tabLabel(s) }),
        body: String(text || '').slice(0, 120),
        target: { kind: 'chat', chatId: s.id },
      });

      return true;
    },


    /**
     * Создаёт локальный разговор с прежними настройками по умолчанию.
     * Рабочая папка подтверждается отдельно. Чаты компаньона и маршрутов создаёт сервер.
     */
    newSession(opts: {
      explicitOpen?: boolean;
      purpose?: string;
      taskId?: string | number | null;
      title?: string;
      workdir?: ChatRecord['workdir'];
      sourceChatId?: string | null;
      draft?: string;
    } = {}) {
      if (opts.purpose === 'companion' || opts.purpose === 'route-editor') {
        throw new Error(tr('core.chatServerOwnedCreation'));
      }
      if (!this.loaded) {
        return null;
      }

      const defaultProvider = useProvidersStore().modelOf(this.defModelRef || this.defModel).provider;
      const initialMode = defaultProvider
        ? effectivePermissionMode(this.defMode, defaultProvider.modes || [], defaultProvider)
        : this.defMode;
      const s: ChatSession = {

        id: uid(),
        taskId: opts.taskId ? String(opts.taskId) : null,
        title: opts.title || '',

        workdir: opts.workdir === undefined ? this.defWorkdir || { kind: 'grigdesk' } : opts.workdir,

        workdirInitializing: true,

        workdirImplicit: opts.workdir === undefined,

        purpose: opts.purpose || '',
        sourceChatId: opts.sourceChatId || null,
        // Пустая модель = «по умолчанию»: конкретный id подставится из реестра при показе
        // и отправке. Фиксировать здесь нельзя — реестр к этому моменту может не загрузиться.

        model: this.defModel,
        modelRef: this.defModelRef,
        effort: this.defEffort,
        speed: 'standard',
        mode: initialMode,

        schema: 2,
        revision: 0,

        createdAt: Date.now(),
        updatedAt: Date.now(),

        messages: [],
        sessionId: null,
        contextTokens: 0,
        contextWindow: 0,

        contextMetric: '',
        contextIsEstimate: false,
        totalInputTokens: 0,
        cachedInputTokens: 0,

        contextCache: normalizeContextCache(null),

        sending: false,
        error: null,
        draft: opts.draft || '',
        draftAttachments: [],
        pendingSeed: '',
        compactedAt: 0,

      };

      this._noteCatalogEdit(s.id, true);
      this.sessions.push(s);
      this._updateCatalogCard(s.id, { optimistic: true });

      if (opts.explicitOpen !== false) {
        this.openedChatIds.push(s.id);
      }

      this.activeId = s.id;
      this._persist();

      return s.id;
    },
    // ── Всплывашка разрешений: агент просит выполнить действие (Bash/правка) ──
    // Сервер шлёт SSE `chat-permission`, ответ уходит POST'ом; `chat-permission-done`
    // (ответили в другом окне, «стоп», конец хода) закрывает всплывашку везде.
    // Таймаута у спроса нет: без ответа человека агент стоит и ждёт.
    initPerms() {
      const runtime = chatLoadRuntimeFor(this);

      if (runtime.permOff || runtime.disposed) {
        return;
      }
      // Общий EventSource вкладки (useSse) — свой открывать НЕЛЬЗЯ: лимит браузера
      // 6 соединений на хост, лишние SSE душат все fetch (см. composables/useSse.js).
      runtime.permOff = sseSubscribe((name, payload) => {
        if (runtime.disposed) {
          return;
        }

        if (name === 'projects-changed') {
          try {
            const change = parseProjectsChange(payload);

            if (change.kind === 'deleted') {
              workdirSyncEpochs.set(this, (workdirSyncEpochs.get(this) ?? 0) + 1);

              const deleted = deletedProjectChoices.get(this) ?? new Set<string>();

              deleted.add(change.id);
              deletedProjectChoices.set(this, deleted);
              this.defWorkdir = availableWorkdir(this, this.defWorkdir);
              this.recentWorkdirs = this.recentWorkdirs.filter((choice) => (
                choice.kind !== 'project' || !deleted.has(choice.projectId)
              ));
            }
          } catch {
            // Неизвестное событие не меняет мету разговора.
          }

          return;
        }

        const d = decodeChatEvent(name, payload);

        if (!d) {
          return;
        }
        if (!d && name !== 'chat-orphan') {
          return;
        }

        const waitingChanged = ['chat-question', 'chat-permission', 'chat-permission-done',
          'ssh-permission', 'db-permission'].includes(name);
        const workingChanged = ['chat-turn-start', 'chat-done'].includes(name);

        if (waitingChanged || workingChanged) {
          this._invalidateCatalogPages((_, [, query, filters]) => (
            waitingChanged && !!filters?.waiting
            || workingChanged && (!!filters?.working || name === 'chat-done' && !!query)
          ));
        }

        if (name === 'chat-permission') {
          // «Разрешать до конца сессии»: инструмент уже одобрен — отвечаем сами, без всплывашки.
          if (canRememberPermission(d) && d.chatKey && permAutoAllow[d.chatKey]?.has(d.tool || '')) {
            api.post(`/api/chat/permission/${d.pid}`, { allow: true }).catch(() => {});

            return;
          }

          this._addPending({ ...d, kind: 'perm' });
        } else if (name === 'ssh-permission' || name === 'db-permission') {
          // Надзорные запросы всегда решает человек. Событие — лишь сигнал перечитать единую
          // серверную очередь; DTO команды не размножаем по двум источникам.
          this._loadWaiting();
        } else if (name === 'chat-question') {
          // Вопрос агента (AskUserQuestion): не разрешение, а диалог с вариантами ответа.
          this._addPending({ ...d, kind: 'question' });
        } else if (name === 'chat-permission-done') {
          this._dropPending(d.pid);
        } else if (name === 'hello') {
          // Связь восстановилась (в т.ч. после рестарта сервера) — пока её не было,
          // спросы и ходы могли и появиться, и умереть: сверяем списки целиком.
          // Точечные `chat-store` за время разрыва прошли мимо, поэтому историю тоже
          // сверяем — но не сразу после загрузки: первое `hello` приходит следом за ней.
          // Заодно снимаем плашки «связь прервалась»: раз событие дошло — связь есть,
          // а что стало с самими ходами, сейчас расскажет _loadActive().
          for (const c of [...this.sessions, ...(this.archived || [])]) if (c.offline) {
                c.offline = false;
              }

          if (this.loaded) {
            this._loadWaiting();
            this._resyncSpeech();
            // История, pending, живые ходы и доставки — строго по порядку (см. _afterReconnect).
            runtime.resyncDelay = 0;
            this._afterReconnect();
          } else {
            void this.retryLoad();
          }
        } else if (name === 'chat-store') {
          // Чужая шапка обновляет каталог и при необходимости ленту.
          // Из своего эха берём серверную привязку задачи, не перечитывая историю.
          if (!this.loaded) {
            return;
          }
          if (d.origin === WINDOW_ID) {
            this._acceptOwnCatalogProject(d.id!, d.head);

            return;
          }
          if (d.gone) {
            runtime.catalogEpoch += 1;
            this._dropRemoteChat(d.id!);
            void this._syncCatalogSummary();
          } else {
            // Активный ход сохраняет чат каждые пару секунд: пачка событий идёт подряд,
            // и без склейки каждое превращается в свой GET и пересборку строки списка.
            this._scheduleChatPull(d.id!, !!d.archived, d.head);
          }
        } else if (name === 'chat-store-meta') {
          // Дефолты новых чатов общие, а вот activeId НЕ применяем: у каждого устройства
          // своя открытая вкладка, и подменять её на чужую — забрать разговор из-под рук.
          if (d.origin === WINDOW_ID || !this.loaded) {
            return;
          }

          const m = d.meta || {};

          if (m.defWorkdir !== undefined || m.recentWorkdirs !== undefined) {
            workdirSyncEpochs.set(this, (workdirSyncEpochs.get(this) ?? 0) + 1);
          }

          if (m.defModel !== undefined) {
            this.defModel = m.defModel || '';
          }
          if (m.defModelRef !== undefined) {
            this.defModelRef = m.defModelRef || null;
          }
          if (m.defEffort !== undefined) {
            this.defEffort = m.defEffort || '';
          }
          if (m.defMode !== undefined) {
            this.defMode = m.defMode || '';
          }
          if (m.defWorkdir !== undefined) {
            this.defWorkdir = availableWorkdir(this, m.defWorkdir);
          }
          if (m.recentWorkdirs !== undefined) {
            this.recentWorkdirs = normalizeRecentWorkdirs(m.recentWorkdirs).filter((choice) => (
              choice.kind !== 'project' || !deletedProjectChoices.get(this)?.has(choice.projectId)
            ));
          }

          // Полученный от сервера выбор уже сохранён: следующая сверка не должна
          // принять его отличие от прежней отправки этого окна за локальный черновик.
          const acknowledged = JSON.parse(sentMeta || '{}');

          for (const field of ['defWorkdir', 'recentWorkdirs'] as const) {
            if (m[field] !== undefined) {
              acknowledged[field] = this[field];
            }
          }

          sentMeta = JSON.stringify(acknowledged);
        } else if (name === 'speech-settings') {
          // Настройка общая для всех окон/устройств. Revision позволяет компоненту
          // отличить реальную смену от собственного SSE-эха, но snapshot применяем весь.
          this.setSpeechSnapshot(d);
        } else if (name === 'chat-step') {
          // Шаг хода агента (инструмент/размышление/результат) — живая лента в чате.
          const s = this._find(d.chatKey);

          if (s && d.step && this._ownsRunEvent(d)) {
            this._touchRun(d.chatKey);
            pushStep((s.steps ||= []), d.step);
          }
        } else if (name === 'chat-in-turn') {
          if (d.kind === 'ready') {
            const run = this.inTurnRuns[d.chatKey];

            if (run?.runId === d.runId) {
              this._reconcileInTurn(d.chatKey, d.runId!);
            }
          } else if (d.chatKey && d.runId) {
            this._reconcileInTurn(d.chatKey, d.runId!);
          }
        } else if (name === 'chat-assistant-message') {
          const run = this.inTurnRuns[d.chatKey];

          if (run?.runId === d.runId && d.block) {
            const changed = mergeInTurnEntry(run!, d.block);

            if (changed && d.block.complete) {
              this._materializeInTurn(run!);
            }
          } else if (d.chatKey && d.runId) {
            this._reconcileInTurn(d.chatKey, d.runId!);
          }
        } else if (name === 'chat-orphan') {
          // Ответ остался без адресата (то окно умерло) — подбираем в этом окне.
          this._collectPending();
        } else if (name === 'chat-progress') {
          // Живой расход хода «Думаю… · N ток.». Прогресс = агент точно работает:
          // восстанавливаем и sending (окно могло перезагрузиться посреди хода).
          // Кроме сжатия: там работу показывает кольцо, а счётчик только спорил бы с ним.
          const s = this._find(d.chatKey);

          if (s && !s.compacting && this._ownsRunEvent(d)) {
            if (!d.runId) {
              this.runtimeRuns[d.chatKey] = {
                runId: '',
                active: true,
                source: 'background',
                snapshot: null,
              };
            }

            this._touchRun(d.chatKey);
            s.sending = true;
            s.progressTokens = d.tokens;
            // «≈» — только для оценки (Claude и DeepSeek считают вывод по символам);
            // отсутствие флага значит замер.
            s.progressTokensEstimate = d.tokensIsEstimate === true;
            // Заполненность контекста ПРЯМО СЕЙЧАС (её сообщает не каждый исполнитель).
            // В историю не пишем: это рантайм-поле, а иначе каждое обращение к модели
            // стоило бы записи всего чата на сервер (см. slimOf и дебаунс _persist).
            applyLiveContextUsage(s, d);
          }
        } else if (name === 'chat-run-metadata') {
          const current = this.runtimeRuns[d.chatKey];
          const snapshot = normalizeChatRunSnapshot(d.snapshot);

          if (current?.active && current.runId === d.runId
            && snapshot?.chatKey === d.chatKey && snapshot.runId === d.runId) {
            current.snapshot = snapshot;
            this._touchRun(d.chatKey);
          }
        } else if (name === 'chat-turn-start') {
          // Со дна очереди пошёл следующий ход: снимаем «ждёт очереди» с самого раннего
          // ожидающего сообщения — теперь оно в работе, а не в списке ожидания.
          const s = this._find(d.chatKey);

          const previousRunId = this.runtimeRuns[d.chatKey]?.runId;

          this._setRuntimeRun(d.chatKey, d);

          if (d.source === 'background') {
            if (this.inTurnRuns[d.chatKey]) {
              this.inTurnRuns[d.chatKey]!.active = false;
            }
            if (!s) {
              this._pullChat(d.chatKey, false);

              return;
            }

            s.compacting = false;
            // «Стоп» относился к прошлому ходу: фоновый ход начинается со свободной кнопкой,
            // иначе она висела бы в «Останавливаю…» до его конца.
            s.stopping = false;
            this._hydrateLiveRun(s, d, previousRunId);
            s.turnStartedAt = typeof d.elapsedMs === 'number'
              ? turnStartFromElapsed(d.elapsedMs)
              : Date.now();

            return;
          }

          if (d.runId) {
            this._mergeInTurnSnapshot(d.chatKey, d.runId, d.inTurn, d.turnId);
            this._reconcileInTurn(d.chatKey, d.runId!);
          }
          // Чат завели в другом окне и сразу отправили — его копия к нам ещё едет.
          // Тянем сейчас, чтобы разговор появился с работающим агентом, а не после F5.

          if (!s) {
            this._pullChat(d.chatKey, false);

            return;
          }
          // Принятый ход называет себя turnId: метку снимаем ровно с его реплики. Старый
          // синхронный — с самой ранней ожидающей, как раньше.
          const m = d.turnId
            ? (s.messages || []).find((x) => x.role === 'user' && x.turnId === d.turnId)
            : (s.messages || []).find((x) => x.queued);

          if (m) {
              delete m.queued;
            }
          // Ход стартовал — значит сервер его принял, даже если ответ на приём ещё в пути.
          if (d.turnId) {
            this._settleTurnMessage(s, d.turnId);
          }
          // Сжатие — служебный ход: во ВСЕХ окнах это вертящееся кольцо и заморозка ввода,
          // а не живая строка хода. Раньше признак жил только в затеявшем окне, и на втором
          // устройстве сжатие не отображалось ничем.
          if (d.compact) {
            s.compacting = true;
            s.sending = false;
            s.progressTokens = 0;
            s.progressTokensEstimate = false;
            s.turnStartedAt = 0;
          } else {
            // Стоп относился к прошлому ходу: очередь сразу пускает следующий, и кнопка
            // обязана освободиться уже здесь. В chat-done её держит queued-гвардия (работа
            // ведь продолжается), и без этого сброса она висела бы в «Останавливаю…»
            // весь новый ход — как у фоновых ходов, для которых тот же сброс ниже.
            s.stopping = false;
            s.sending = true;
            s.steps = [];
            s.progressTokens = 0;
            s.progressTokensEstimate = false;
            // Начало хода — по ЧАСАМ ЭТОГО ОКНА: серверное `at` приходит с другой машины,
            // и разница часов превратила бы «сколько идёт ход» в выдуманное число.
            s.turnStartedAt = Date.now();
            s.liveContext = 0;
            s.liveContextUsage = null;
            s.liveContextCache = null;
          }
        } else if (name === 'chat-session') {
          // Id сессии известен с первого события хода — сохраняем сразу, а не по ответу:
          // иначе перезапуск сервера посреди первого хода оставлял чат без сессии, и
          // следующее сообщение начинало разговор с нуля. Только идущему ходу: поздний
          // id завершённого хода не должен перебить сброс сессии после сжатия.
          const s = this._find(d.chatKey);

          if (s && d.sessionId && this._ownsRunEvent(d)
            && (s.sending || s.compacting) && s.sessionId !== d.sessionId) {
            s.sessionId = d.sessionId;
            this._persist();
          }
        } else if (name === 'chat-done') {
          // Ход завершён — снять живую строку/кольцо во всех окнах (ответ доставляется
          // ожидавшему окну или через pending). Но если из этого окна ушли ещё сообщения
          // и они ждут очереди, агент продолжит работу: индикатор оставляем.
          const s = this._find(d.chatKey);
          const current = this.runtimeRuns[d.chatKey];
          const inTurn = this.inTurnRuns[d.chatKey];

          // Пока приходит карточка, снимок active ещё не стал текущим запуском.
          // Убираем из него только завершённый ход, сохраняя возможный следующий.
          if (d.runId && runtime.loadingRuns?.get(d.chatKey)?.runId === d.runId) {
            runtime.loadingRuns.delete(d.chatKey);
          }

          // Отказ подготовки имеет turnId, но ещё не имеет runId. Прежний запуск может
          // всё ещё забирать итог: сначала ждём pending, затем сверяем работу с сервером,
          // чтобы не оставить «работает» и не погасить уже начавшийся следующий ход.
          if (d.turnId && !d.runId) {
            this._collectPending().finally(() => this._loadActive());

            return;
          }

          // Конец своего запуска закрывает его черновики раньше ранних выходов: сверка
          // страницей может не пройти, а повторного chat-done не будет.
          this._closeInTurnDrafts(d.chatKey, d.runId);

          if (current?.active && (d.runId ? current.runId !== d.runId : !!current.runId)) {
            if (d.turnId) {
              this._collectPending();
            }

            return;
          }
          if (d.runId && current?.runId !== d.runId) {
            return;
          }

          if (current?.finishing) {
            return;
          }

          const delayed = !!d.turnId || d.source === 'background';
          const revision = this._touchRun(d.chatKey);

          if (current) {
            if (delayed) {
              current.finishing = true;
            } else {
              current.active = false;
            }

            current.queuedCount = Number(d.queued) || 0;
          }
          if (inTurn?.active && (!d.runId || inTurn.runId === d.runId)) {
            inTurn.active = false;
            this._reconcileInTurn(d.chatKey, inTurn.runId);
          }
          // Событие дошло — связь с сервером есть, даже если рвался длинный POST хода.
          if (s?.offline) {
              s.offline = false;
            }

          // Снять строку хода и кольцо. queued — принятые ходы этого чата, ещё ждущие
          // очереди: пока они есть, работа продолжается и «думает…» остаётся.
          const finish = () => {
            if (delayed && current) {
              if (this.runtimeRuns[d.chatKey] !== current || !current.finishing) {
                return;
              }

              current.active = false;
              delete current.finishing;
              this._touchRun(d.chatKey);
            } else if (this.runRevisions[d.chatKey] !== revision) {
              return;
            }

            if (s && !s.inflight && !(Number(d.queued) > 0)) {
              s.sending = false;
              s.stopping = false;
              s.liveContextCache = null;
              s.progressTokens = 0;
              s.progressTokensEstimate = false;
              s.turnStartedAt = 0;
            }
            // Своё сжатие разморозит его собственный ответ (он ещё едет и правит счётчики);
            // чужому окну ждать нечего — снимаем кольцо здесь.
            if (s && !compactInflight.has(s.id)) {
              s.compacting = false;
            }
          };
          // Итог принятого хода уже лежит в pending: строку хода снимаем, когда ответ
          // встал в переписку, иначе между ними мелькала бы пустота.
          if (delayed) {
            this._collectPending().finally(finish);
          }
          else {
            finish();
          }
        }
      });
    },
    /**
     * Снимает общий запрос и связанное оповещение одним действием.
     * Этот путь одинаков для своего ответа и события из другого окна.
     */
    _dropPending(pid: string) {
      delete this.pending[pid];
      dismissAlert(`chat-ask-${pid}`);
    },
    /**
     * Новый спрос агента. Оповещаем, если на этот чат сейчас не смотрят: агент СТОИТ,
     * пока не ответят, — пропустить такое дороже, чем пропустить обычный ответ.
     */
    _addPending(req: ChatRequest) {
      this.pending[req.pid] = req;

      if (req.chatKey && !this.session(req.chatKey)) {
        void this._loadActivityHeads([req.chatKey]);
      }

      if (this._visible(req.chatKey)) {
        return;
      }

      const s = this._find(req.chatKey);
      const who = s ? this.tabLabel(s) : tr('core.chatChat');
      const what = req.kind === 'question'
        ? (req.prompt || req.questions?.[0]?.question || messageRef('core.agentQuestion'))
        : (req.input?.kind === 'external_url'
          ? (req.input?.description || messageRef('core.externalAction'))
          : req.tool ? messageRef('core.agentPermission', { tool: req.tool })
            : messageRef('core.agentPermissionDefault'));
      const quick = quickPermission(req);
      const actions = quick ? [
        {
          id: 'allow',
          label: messageRef('core.allow'),
          tone: 'success' as const,
          variant: 'solid' as const,
          run: () => this.answerPerm(req.pid, true),
        },
        {
          id: 'deny',
          label: messageRef('core.deny'),
          tone: 'danger' as const,
          variant: 'outline' as const,
          run: () => this.answerPerm(req.pid, false),
        },
      ] : [];

      alertUser({
        id: `chat-ask-${req.pid}`,
        scope: req.chatKey ? `chat:${req.chatKey}` : '',
        tone: 'warning',
        sticky: true,
        title: s ? messageRef('core.answerNeeded', { name: who }) : messageRef('core.answerNeededChat'),
        body: typeof what === 'string' ? what.slice(0, 120) : what,
        detail: quick?.detail || '',
        target: req.chatKey ? { kind: 'chat', chatId: req.chatKey } : undefined,
        actions,
      });
    },
    /**
     * Спросы, которые уже висели: SSE доставляет событие один раз, поэтому после F5
     * (и во втором окне) поднимаем их отдельным запросом — иначе агент ждёт ответа,
     * а показать его некому.
     */
    async _loadWaiting() {
      let waiting;

      try {
        ({ waiting } = decodeChatEnvelope(await api.get('/api/chat/waiting?include=ssh,db')));
      } catch {
        // Сервер старый или недоступен — обойдёмся SSE.
        return;
      }
      // Сверяемся ПОЛНОСТЬЮ, а не дозаливаем: после рестарта сервера запросы умирают
      // вместе с процессами агентов, и наши всплывашки стали бы фантомами.
      const fresh: Record<string, ChatRequest> = {};

      for (const w of waiting || []) {
        fresh[w.pid] = this.pending[w.pid] || { ...w, kind: w.questions ? 'question' : 'perm' };
      }
      for (const pid of Object.keys(this.pending)) {
        if (!fresh[pid]) {
          dismissAlert(`chat-ask-${pid}`);
        }
      }

      this.pending = fresh;
      await this._loadActivityHeads(this.waitingChats);
    },
    /**
     * Живые ходы и запросы могут относиться к чатам за пределами первой страницы.
     * Запрашиваем только недостающие шапки, не меняя выдачу, курсоры и открытые ленты.
     */
    async _loadActivityHeads(ids: Iterable<string>) {
      if (this.projectFiltersProtocol !== 1) {
        return;
      }

      const runtime = chatLoadRuntimeFor(this);
      const missing = [...ids].filter((id) => id && !this.session(id));

      for (let offset = 0; offset < missing.length && !runtime.disposed; offset += CHAT_PAGE_SIZE) {
        const batch = missing.slice(offset, offset + CHAT_PAGE_SIZE);
        const epochs = new Map(batch.map((id) => [id, runtime.epochs.get(id)]));
        let data;

        try {
          data = decodeChatList(await api.post('/api/chat/store/changes', {
            known: Object.fromEntries(batch.map((id) => [id, ''])),
            onlyKnown: true,
          }, { retry: false, signal: runtime.controller?.signal }), true);
        } catch {
          // Отказ чтения шапок не должен мешать сверке известных ходов.
          return;
        }

        if (runtime.disposed || this.projectFiltersProtocol !== 1) {
          return;
        }

        this._applyPageHeads([...data.sessions, ...data.archived].filter((head) => (
          epochs.has(head.id) && epochs.get(head.id) === runtime.epochs.get(head.id)
          && !this.session(head.id) && head.purpose !== 'route-editor'
        )));
      }
    },
    /**
     * SSE и сверка active восстанавливают одинаковые метрики живого запуска.
     * Новый run заменяет ленту целиком, прежний принимает лишь более полный или свежий снимок.
     */
    _hydrateLiveRun(s: ChatSession, a: ChatRunEvent, previousRunId?: string) {
      s.compacting = false;
      s.sending = true;
      s.progressTokens = a.tokens || 0;
      s.progressTokensEstimate = a.tokensIsEstimate === true;
      s.liveContext = 0;
      s.liveContextUsage = null;
      s.liveContextCache = null;
      applyLiveContextUsage(s, a);

      if (a.runId && a.runId !== previousRunId) {
        s.steps = Array.isArray(a.steps) ? a.steps : [];

        return;
      }

      const mine = s.steps?.length || 0;
      const theirs = a.steps?.length || 0;
      const myLast = s.steps?.[mine - 1]?.at || 0;
      const theirLast = a.steps?.[theirs - 1]?.at || 0;

      if (theirs > mine || theirLast > myLast) {
        s.steps = a.steps;
      }
    },
    /**
     * Ходы, идущие ПРЯМО СЕЙЧАС, — по данным сервера. Правда о работе агента живёт в
     * процессе сервера (activeRuns), а не в окне: иначе второе устройство не знает ни
     * что чат занят, ни чем именно. Зовём при загрузке (после F5) и на восстановление
     * связи (SSE доставляет `chat-turn-start` один раз — кто в этот момент был в офлайне
     * или ещё не открыт, тот его не увидит; у сжатия догнать нечем — ни шагов, ни
     * прогресса по нему не идёт).
     * Сверяемся ПОЛНОСТЬЮ, как со спросами: после рестарта сервера ходы умирают, и
     * оставленное «думает…»/кольцо крутились бы вечно. Не трогаем только то, по чему
     * из этого окна висит свой незакрытый запрос: его судьбу решит его же ответ.
     */
    async _loadActive() {
      if (!this.loaded) {
        return;
      }

      const request = ++this.activeRequest;
      const revisions = { ...this.runRevisions };
      let active;
      let queued;
      let protocol;

      try {
        const response = decodeChatEnvelope(await api.get('/api/chat/active'));

        active = response.active;
        queued = response.queued;
        protocol = response.protocol;
      } catch {
        return; // Сервер старый или недоступен — обойдёмся SSE.
      }

      if (request !== this.activeRequest) {
        return;
      }

      const runtime = chatLoadRuntimeFor(this);
      const byKey = new Map((active || []).map((a) => [a.chatKey, a]));

      runtime.loadingRuns = byKey;

      try {
        await this._loadActivityHeads(byKey.keys());
      } finally {
        if (runtime.loadingRuns === byKey) {
          delete runtime.loadingRuns;
        }
      }

      if (request !== this.activeRequest || runtime.disposed) {
        return;
      }

      this.inTurnProtocol = protocol || 0;

      // Принятые ходы, ждущие очереди: их чат занят, а реплики честно «ждут очереди».
      const waitingTurns = new Map();

      for (const item of Array.isArray(queued) ? queued : []) {
        if (!item?.chatKey || !item.turnId) {
          continue;
        }
        if (!waitingTurns.has(item.chatKey)) {
          waitingTurns.set(item.chatKey, []);
        }

        waitingTurns.get(item.chatKey).push(item.turnId);
      }

      const accepted = [];
      // Запуски, пропавшие из ответа сервера: их черновики сверяются страницей журнала.
      const vanished: Array<[string, string]> = [];

      for (const s of [...this.sessions, ...(this.archived || [])]) {
        if ((this.runRevisions[s.id] || 0) !== (revisions[s.id] || 0)) {
          continue;
        }

        const a = byKey.get(s.id);
        const previous = this.runtimeRuns[s.id];
        const previousRunId = previous?.runId;

        if (previous?.finishing && (!a || a.runId === previous.runId)) {
          continue;
        }

        const waiting = waitingTurns.get(s.id) || [];

        if (a) {
          this._setRuntimeRun(s.id, a);
          accepted.push(a);
        } else if (this.runtimeRuns[s.id]) {
          this.runtimeRuns[s.id]!.active = false;
          this._touchRun(s.id);
        }

        if (a?.runId && a.source !== 'background') {
          this._mergeInTurnSnapshot(s.id, a.runId, a.inTurn, a.turnId);
        } else if (this.inTurnRuns[s.id]) {
          if (this.inTurnRuns[s.id]!.active) {
            vanished.push([s.id, this.inTurnRuns[s.id]!.runId]);
          }

          this.inTurnRuns[s.id]!.active = false;
        }

        for (const turnId of waiting) {
          const m = (s.messages || []).find((x) => x.role === 'user' && x.turnId === turnId);

          this._settleTurnMessage(s, turnId);

          if (m) {
            m.queued = true;
          }
        }

        if (a?.turnId) {
          const m = (s.messages || []).find((x) => x.role === 'user' && x.turnId === a.turnId);

          this._settleTurnMessage(s, a.turnId);

          if (m) {
            delete m.queued;
          }
        }
        if (a?.compact) {
          // Сжатие: живой строки хода нет — её место занимает вертящееся кольцо.
          s.compacting = true;
            s.sending = false;
          s.progressTokens = 0;
            s.progressTokensEstimate = false;
            s.turnStartedAt = 0;
        } else if (a) {
          this._hydrateLiveRun(s, a, previousRunId);
          // Длительность сервера переносим на часы окна, не сравнивая абсолютные даты.
          s.turnStartedAt = turnStartFromElapsed(a.elapsedMs);
        } else if (waiting.length) {
          // Предыдущий ход только что кончился, следующий вот-вот стартует: чат занят.
          s.sending = true;
        } else if (!s.inflight && !compactInflight.has(s.id)) {
          s.sending = false;
          s.stopping = false;
          s.compacting = false;
          s.progressTokens = 0;
            s.progressTokensEstimate = false;
            s.turnStartedAt = 0;
          s.liveContext = 0;
          s.liveContextUsage = null;
          s.liveContextCache = null;
        }
      }

      // Пропавший запуск сервер больше не ведёт: правду о черновиках даёт страница журнала.
      // Локальная отметка обрыва — только если сверка не удалась, иначе она спорила бы с ответом.
      await Promise.all(vanished.map(async ([chatKey, runId]) => {
        if (!await this._reconcileInTurn(chatKey, runId)) {
          this._closeInTurnDrafts(chatKey, runId);
        }
      }));

      await Promise.all(accepted.filter((a) => a?.runId && a.source !== 'background')
        .map((a) => this._reconcileInTurn(a.chatKey, a.runId!)));
    },
    /**
     * В окне есть изменения, которых сервер ещё не видел (дебаунс `_persist`, неудачная
     * запись). Такой чат чужой копией НЕ перетираем: наша запись всё равно уедет следом
     * и победит, а принятая сейчас серверная версия стёрла бы набранное.
     */
    _dirty(chat: ChatSession) {
      if (!this.isChatMessagesLoaded(chat.id)) {
        const next = this._headMetadata(chat.id);
        const before = this._headMetadata(chat.id, chatLoadRuntimeFor(this).heads.get(chat.id));

        return next.title !== before.title || next.unread !== before.unread
          || next.archived !== before.archived || next.closedAt !== before.closedAt;
      }

      const archived = this.isArchived(chat.id);
      const snapshot = archived ? archivedSlimOf(chat) : slimOf(chat);

      return !historyPersistenceFor(this).isSent(snapshot, fingerprintOf(snapshot))
        || chatFlagsDivergedFromHead(this, chat.id, chat.unread);
    },
    /**
     * Чат изменили в другом окне (в т.ч. на другом устройстве) — забираем именно его.
     * Тянем по одному чату, а не всю историю: меняется всегда один, а история растёт.
     *
     * Первое событие применяется сразу — редкое изменение не ждёт таймера. Повторы
     * в ближайшие 300 мс (активный ход сохраняет чат каждые пару секунд, и SSE идёт
     * пачкой) схлопываются в одно применение последней шапки: без этого каждое событие
     * превращалось в собственный GET и пересборку строки списка, и окно захлёбывалось.
     */
    _scheduleChatPull(id: string, archived: boolean, head: unknown) {
      const runtime = chatLoadRuntimeFor(this);

      if (runtime.disposed) {
        return;
      }

      const pending = runtime.pullQueue.get(id);

      if (pending) {
        pending.archived = archived;
        pending.head = head;
        pending.pending = true;

        return;
      }

      runtime.pullQueue.set(id, {
        archived,
        head,
        timer: null,
        running: false,
        pending: true,
      });

      void this._flushChatPull(id);
    },
    /**
     * Своя запись подтверждает вычисленный на сервере проект задачи из того же SSE.
     * История, её поколения записи и остальная шапка остаются на пути обычного ACK.
     */
    _acceptOwnCatalogProject(id: string, value: unknown) {
      const local = this._find(id);

      if (!local?.taskId || !isRecord(value) || value.catalogProjectId === undefined) {
        return;
      }

      try {
        const head = decodeChatHead(value);
        const previous = chatLoadRuntimeFor(this).heads.get(id);
        const revision = Math.max(local.revision || 0, previous?.revision || 0);

        if (head.id === id && String(head.taskId) === String(local.taskId)
          && Number(head.revision || 0) >= revision) {
          this._updateCatalogCard(id, { project: head.catalogProjectId });
        }
      } catch {
        // Шапка следующей серверной выборки восстановит проект при неполном событии.
      }
    },

    /**
     * Один чат имеет не более одного чтения и одного отложенного обновления.
     * Таймер ограничивает частоту, но не запускает конкурента медленному запросу.
     * Удаление очереди отменяет продолжение, а отказ сети освобождает её для нового SSE.
     */
    async _flushChatPull(id: string): Promise<void> {
      const runtime = chatLoadRuntimeFor(this);
      const entry = runtime.pullQueue.get(id);

      if (!entry || runtime.disposed || entry.running) {
        return;
      }
      if (!entry.pending) {
        runtime.pullQueue.delete(id);

        return;
      }

      entry.running = true;
      entry.pending = false;
      entry.timer = setTimeout(() => {
        entry.timer = null;

        if (runtime.pullQueue.get(id) === entry) {
          void this._flushChatPull(id);
        }
      }, 300);

      try {
        await this._pullChat(id, entry.archived, entry.head);
      } catch {
        // Ошибка ленты уже видна в historyPaging; reconnect повторит адресную сверку.
      } finally {
        entry.running = false;

        if (runtime.pullQueue.get(id) === entry && entry.timer === null) {
          void this._flushChatPull(id);
        }
      }
    },
    /**
     * Забрать изменение чужого чата. Шапка из самого события применяется без чтения:
     * карточке списка этого достаточно, загруженная лента лишь помечается устаревшей
     * и обновляется своим обычным путём (окно или полная лента старого протокола).
     * Без шапки событие превращается в адресную сверку — GET head или ленты.
     */
    async _pullChat(id: string, archived = false, headValue?: unknown) {
      if (!id) {
        return;
      }

      const local = this._find(id);
      const runtime = chatLoadRuntimeFor(this);

      if (runtime.disposed) {
        return;
      }

      let eventHead: ChatSession | null = null;

      if (headValue) {
        try {
          eventHead = decodeChatHead(headValue);
        } catch { /* Повреждённая шапка требует обычной адресной сверки. */ }
      }

      if (eventHead?.purpose === 'route-editor' && !local) {
        return;
      }

      if (eventHead?.id === id) {
        const before = runtime.heads.get(id);

        if (!this._applyChatHead(eventHead)) {
          return;
        }

        archived = !!eventHead.archived;

        if (!before || !!before.unread !== !!eventHead.unread || !!before.archived !== archived) {
          runtime.catalogEpoch += 1;
          void this._syncCatalogSummary();
        }

        if (!this.isChatMessagesLoaded(id)) {
          if (!local && this._find(id)) {
            await this._loadActive();
          }

          return;
        }
      } else {
        eventHead = null;
        runtime.catalogEpoch += 1;
      }

      const epoch = (runtime.epochs.get(id) || 0) + 1;

      runtime.epochs.set(id, epoch);

      if (!this.isChatMessagesLoaded(id)) {
        try {
          const response = await api.get(`/api/chat/store/head/${id}`);

          if (!runtime.disposed && runtime.epochs.get(id) === epoch && isRecord(response)) {
            if (this._applyChatHead(decodeChatHead(response.head))) {
              void this._syncCatalogSummary();
            }
            if (!local && this._find(id)) {
              await this._loadActive();
            }
          }
        } catch { /* Следующая сверка восстановит строку без скачивания сообщений. */ }

        return;
      }

      if (this.pagingEnabled && local?.historyWindow) {
        local.historyWindow.stale = true;

        if (this._visible(id)) {
          await this._refreshChatWindow(id);
        } else if (!eventHead) {
          const raw = await api.get(`/api/chat/store/head/${id}`);

          if (!runtime.disposed && runtime.epochs.get(id) === epoch && this._find(id) === local) {
            this._applyChatHead(decodeChatHead(isRecord(raw) ? raw.head : null));
          }
        }

        if (!eventHead) {
          void this._syncCatalogSummary();
        }

        return;
      }

      let chat = null;
      let version: string | null = null;

      try {
        const response = await api.get(`/api/chat/store/chat/${id}`);

        ({ chat } = decodeChatEnvelope(response));
        version = isRecord(response) && typeof response.version === 'string' ? response.version : null;
      } catch {
        // Чат уже успели удалить — придёт отдельным событием.
        return;
      }

      if (!chat?.id || chat.id !== id || runtime.disposed || runtime.epochs.get(id) !== epoch
        || this._find(id) !== local) {
        return;
      }
      if (local && this._dirty(local)) {
        const previousReply = projectWebChatHead({ ...local }, '').lastReply?.key || '';
        const remoteReply = projectWebChatHead({ ...chat }, '').lastReply?.key || '';

        // Серверная сверка головы могла уже записать и подтвердить pending другого окна.
        // Его окончательный ответ дополняет dirty-ленту, не подменяя локальный черновик.
        for (const message of chat.messages) {
          if (!message.pid || local.messages.some((item) => item.pid === message.pid)) {
            continue;
          }

          applyAssistantFinal(local.messages, message, message);

          if (message.role === 'assistant') {
            this._notifyReply(local, message.text || '',
              messageNoticeKey(id, message, local.messages.indexOf(message)), { markUnread: false });
          }
        }
        for (const message of local.messages) {
          const confirmed = chat.messages.find((item) => item.turnId && item.turnId === message.turnId);

          if (confirmed && !confirmed.delivery) {
            delete message.delivery;
            delete message.outbox;
          }
        }

        // Добавленный чужой финал не является новым локальным ответом при stale PUT.
        // Переносим его unread, а прочтение сохраняем только для уже известного финала.
        if ((projectWebChatHead({ ...local }, '').lastReply?.key || '') === remoteReply) {
          local.unread = previousReply === remoteReply
            ? !!local.unread && !!chat.unread : !!chat.unread;
        }

        // Набранный текст остаётся локальным, но server-owned execution-состояние
        // нельзя откладывать: другая вкладка могла уже перенести разговор.
        if (Object.hasOwn(chat, 'taskId')) {
          clearPreviousTaskTitle(local, chat.taskId);
        }

        for (const key of ['workdir', 'taskId', 'workdirState'] as const) {
          if (Object.hasOwn(chat, key)) {
            Object.assign(local, { [key]: chat[key] });
          }
        }

        return;
      }

      this._applyRemoteChat(chat, archived);

      if (version) {
        runtime.versions.set(id, version);
      }
      // Чат появился в окне впервые — в нём может уже идти ход (его завели и сразу
      // отправили сообщение на другом устройстве). Своих SSE-событий мы не видели,
      // поэтому живое состояние берём у сервера.
      if (!local) {
          await this._loadActive();
        }
    },
    /**
     * Серверная копия чата встаёт на место своей: поля переписки берём у неё, рантайм —
     * у окна (идущий ход не должен погаснуть от чужой правки). Чат мог и переехать между
     * открытыми и архивом — тогда переносим его между списками.
     */
    _applyRemoteChat(chat: ChatSession, archived: boolean, { notifyReply = true } = {}) {
      this.archived ||= [];

      const runtime = chatLoadRuntimeFor(this);

      runtime.epochs.set(chat.id, (runtime.epochs.get(chat.id) || 0) + 1);

      const localBefore = this._find(chat.id);
      const knownMessages = new Set((localBefore?.messages || [])
        .map((message, index) => messageNoticeKey(chat.id, message, index)));
      const target = archived ? this.archived : this.sessions;
      const source = archived ? this.sessions : this.archived;
      const next = { ...chat };

      delete next.archived; // принадлежность к архиву — это список, а не поле чата
      this._normalize([next]);

      const si = source.findIndex((c) => c.id === chat.id);
      const moved = si >= 0 ? source.splice(si, 1)[0] : null;
      const i = target.findIndex((c) => c.id === chat.id);
      // Объект чата НЕ подменяем, а обновляем на месте: ссылку на него держат и
      // компоненты, и идущий прямо сейчас send() — подмена оставила бы ход писать
      // ответ в отцепленный объект, то есть потеряла бы его целиком.
      const live = i >= 0 ? target[i] : moved;

      if (live) {
        Object.assign(live, next, runtimeOf(live));

        if (i < 0) {
          insertByCreated(target, live);
        }
      } else {
        insertByCreated(target, next);
      }
      if (next.historyWindow) {
        next.historyWindow.confirmedKeys = next.messages.map(messageKey);
        runtime.baseKeys.set(next.id, next.messages.map(messageKey));
        delete (live || next).windowRefs;
      }
      // Копия пришла с сервера — значит она там и лежит: помечаем отправленной, иначе
      // ближайший persist погнал бы её обратно и разбудил остальные окна вхолостую.
      const applied = live || next;

      setHistoryMessageIndices(applied);
      // В чужой копии мог появиться готовый ответ. Берём только последний НОВЫЙ ответ:
      // при восстановлении связи несколько старых сообщений не должны высыпаться пачкой.
      const freshReply = (applied.messages || [])
        .map((message, index) => ({ message, key: messageNoticeKey(applied.id, message, index) }))
        .filter(({ message, key }) => message.role === 'assistant' && !isIntermediateReply(message)
          && !knownMessages.has(key))
        .at(-1);

      if (freshReply && notifyReply) {
          this._notifyReply(applied, freshReply.message.text || '', freshReply.key, { markUnread: false });
        }

      const appliedSnapshot = archived ? archivedSlimOf(applied) : slimOf(applied);
      const state = historyPersistenceFor(this);

      selectionStateFor(this).reset(chat.id);
      state.markSent(appliedSnapshot, fingerprintOf(appliedSnapshot));
      state.acceptLoaded(applied);
      // Реплику с неподтверждённым приёмом отправляет другое окно. Если оно умерло до
      // подтверждения, это окно само покажет «не доставлено» — после паузы на ответ.
      const foreign = (applied.messages || [])
        .some((m) => m?.role === 'user' && m.turnId && m.delivery === 'sending' && !outgoing.has(m.turnId));

      if (foreign && this.turnProtocol === TURN_PROTOCOL && !reconcileTimer) {
        reconcileTimer = setTimeout(() => {
          reconcileTimer = null;
          this._reconcileDeliveries();
        }, FOREIGN_DELIVERY_GRACE_MS);
        unrefTimer(reconcileTimer);
      }
    },
    /**
     * Чат удалили в другом окне: освобождаем историю, превью и подтверждения записи.
     * Поздний ACK удалённого чата не должен создать подтверждённую базу заново.
     */
    _dropRemoteChat(id: string) {
      this.openedChatIds = this.openedChatIds.filter((entry) => entry !== id);
      chatLoadRuntimeFor(this).candidates.delete(id);
      chatLoadRuntimeFor(this).baseKeys.delete(id);
      delete this.historyPaging[id];

      if (!id) {
        return;
      }

      // Удалённый чат выбывает и из очереди восстановления, и из страховочной
      // копии localStorage: иначе копия пережидала удаление, и следующая загрузка
      // возвращала стёртый разговор на сервер и во все окна.
      const runtime = chatLoadRuntimeFor(this);

      runtime.snapshots.delete(id);
      runtime.snapshotSources.delete(id);
      runtime.snapshotDelays.delete(id);
      runtime.mergedSnapshots.delete(id);
      delete this.snapshotRecovery[id];
      dropSnapshotEntry(id);

      for (const list of [this.sessions, this.archived || []]) {
        const i = list.findIndex((c) => c.id === id);

        if (i >= 0) {
          list.splice(i, 1);
        }
      }

      this._invalidateChatDetail(id);
      this._updateCatalogCard(id);
      chatLoadRuntimeFor(this).versions.delete(id);
      chatLoadRuntimeFor(this).heads.delete(id);
      chatLoadRuntimeFor(this).headOnly.delete(id);

      for (const [turnId, entry] of chatLoadRuntimeFor(this).deliverySeen) {
        if (entry.chatId === id) {
          chatLoadRuntimeFor(this).deliverySeen.delete(turnId);
          this._forgetDelivery(turnId);
        }
      }

      historyPersistenceFor(this).forget(id);
      selectionStateFor(this).forget(id);
      persistenceProjections.get(toRaw(this))?.remove(id);
      previewCaches.get(toRaw(this))?.remove(id);

      if (this.activeId === id) {
        this.activeId = this.sessions.find((chat) => chat.purpose !== 'route-editor')?.id
          || this.archived.find((chat) => chat.purpose !== 'route-editor')?.id || null;
      }
    },
    /**
     * Документ карточки сверяет только речь без загрузки истории и подписок чата.
     * Общая сверка сохраняет дедупликацию и защиту от позднего ответа.
     */
    syncSpeech() {
      return this._resyncSpeech();
    },

    /**
     * Speech SSE не имеет replay-буфера: после reconnect всегда сверяем
     * полный server-owned snapshot. Ошибка не ломает остальной reconnect.
     */
    _resyncSpeech(): Promise<SpeechSnapshot | null> {
      if (speechSyncPromise) {
        return speechSyncPromise!;
      }

      const requestedAtEpoch = speechSnapshotEpoch;

      speechSyncPromise = api.get('/api/settings/speech')
        .then((snapshot) => (
          requestedAtEpoch === speechSnapshotEpoch
            ? this.setSpeechSnapshot(snapshot)
            : this.speech
        ))
        .catch(() => null)
        .finally(() => {
        speechSyncPromise = null;
      });

      return speechSyncPromise!;
    },
    /**
     * Полная сверка истории с сервером — на восстановление связи. Точечные `chat-store`
     * закрывают обычную жизнь, но пока планшет спал (или пока сервер перезапускали),
     * событий никто не слышал: без сверки чат, заведённый в это время, снова ждал бы F5.
     */
    /**
     * После reconnect сверяются только уже известные id порциями до сорока.
     * Текущая верхушка обновляется без создания нового cursor snapshot.
     */
    async _resyncPagedStore(): Promise<void> {
      const runtime = chatLoadRuntimeFor(this);
      const mutation = runtime.catalogEpoch;
      const filtersEpoch = runtime.filtersEpoch;
      const query = this.search.query;

      const archived = this.search.archived;

      const filters = this._effectiveChatFilters(this.search.filters);

      const page = this.pageFor(query, archived, filters);
      const activeKey = chatPageKey(query, archived, filters);
      const activeScope: CatalogScope = [archived, query, filters];
      const firstIds = this.list(query, archived, filters).slice(0, CHAT_PAGE_SIZE).map((row) => row.id);

      runtime.reconcilingCatalog = true;

      this._invalidateCatalogPages((key) => key !== activeKey || serverCatalogScope(activeScope), false);

      const controller = new AbortController();

      // Сверка после обрыва нужна показанным строкам и открытым лентам: шапки вне экрана
      // всё равно не видны, а их свежесть вернётся доразгрузкой страницы и поиском.
      // Ограничение держит reconnect лёгким у вкладки с большим каталогом — включая
      // мобильные браузеры, где SSE рвётся часто и каждый hello раньше гонял все
      // накопленные версии сотнями id.
      const relevant = new Set<string>(this.openedChatIds);

      for (const known of Object.values(this.catalogPages)) {
        for (const id of [...known.ids, ...known.overlayIds]) {
          relevant.add(id);
        }
      }

      const entries = [...runtime.versions].filter(([id]) => relevant.has(id));

      const workdirEpoch = (workdirSyncEpochs.get(this) || 0) + 1;
      const choices = {
        defWorkdir: JSON.stringify(this.defWorkdir),
        recentWorkdirs: JSON.stringify(this.recentWorkdirs),
      };
      const acknowledged = JSON.parse(sentMeta || '{}');

      workdirSyncEpochs.set(this, workdirEpoch);

      runtime.resyncControllers.add(controller);

      try {
        for (let offset = 0; offset < Math.max(1, entries.length); offset += 40) {
          if (runtime.disposed || runtime.filtersEpoch !== filtersEpoch) {
            return;
          }

          const chatEpochs = new Map(runtime.epochs);
          const raw = await api.post('/api/chat/store/changes', {
            known: Object.fromEntries(entries.slice(offset, offset + 40)),
            onlyKnown: true,
            ...(offset === 0 ? { top: {
              q: query,
              archived,
              ...chatFiltersQuery(filters),
            } } : {}),
          }, {
            signal: controller.signal,
            retry: false,
            idleTimeoutMs: 30000
          });
          const data = decodeChatList(raw, true);

          if (runtime.disposed || runtime.filtersEpoch !== filtersEpoch || !isRecord(raw)) {
            return;
          }

          if (offset === 0 && workdirSyncEpochs.get(this) === workdirEpoch) {
            for (const field of ['defWorkdir', 'recentWorkdirs'] as const) {
              if (data[field] === undefined || JSON.stringify(this[field]) !== choices[field]
                || (acknowledged[field] !== undefined
                  && JSON.stringify(acknowledged[field]) !== choices[field])) {
                continue;
              }

              if (field === 'defWorkdir') {
                this.defWorkdir = availableWorkdir(this, data.defWorkdir);
              } else {
                this.recentWorkdirs = normalizeRecentWorkdirs(data.recentWorkdirs).filter((choice) => (
                  choice.kind !== 'project' || !deletedProjectChoices.get(this)?.has(choice.projectId)
                ));
              }

              const sent = JSON.parse(sentMeta || '{}');

              sent[field] = this[field];
              sentMeta = JSON.stringify(sent);
            }

            this._acceptChatFilterProtocols({
              filtersProtocol: raw.filtersProtocol === undefined
                ? this.filtersProtocol : Number(raw.filtersProtocol),
              projectFiltersProtocol: raw.projectFiltersProtocol === undefined
                ? this.projectFiltersProtocol : Number(raw.projectFiltersProtocol),
            });

            if (runtime.filtersEpoch !== filtersEpoch) {
              const query = this.search.query;
              const archived = this.search.archived;
              const supported = this._effectiveChatFilters(this.search.filters);

              this.beginChatSearch(query, archived, supported);
              await this.refreshChatPage(query, archived, supported);

              return;
            }

            this.turnProtocol = Number(data.turnProtocol) === TURN_PROTOCOL ? TURN_PROTOCOL : 0;
            this.workdirProtocol = Number(data.workdirProtocol) === 1 ? 1 : 0;
            this.historyStepReuseProtocol = Number(data.historyStepReuseProtocol) === 1 ? 1 : 0;

            if (!this.historyStepReuseProtocol) {
              historyPersistenceFor(this).clearBases();
            }
          }

          const top = (Array.isArray(raw.topHeads) ? raw.topHeads.map(decodeChatHead) : [])
            .filter((head) => (runtime.epochs.get(head.id) || 0) === (chatEpochs.get(head.id) || 0));

          if (Array.isArray(raw.topHeads) && page.loaded && !serverCatalogScope(activeScope)
            && firstIds.join() !== top.map((head) => head.id).join()) {
            this._markCatalogPageStale(activeKey);
          }

          const heads = new Map<string, { head: ChatSession; notify: boolean }>();
          const refresh = new Set<string>();

          for (const head of [...data.sessions, ...data.archived]) {
            if ((runtime.epochs.get(head.id) || 0) === (chatEpochs.get(head.id) || 0)) {
              heads.set(head.id, { head, notify: true });
            }
          }
          for (const head of top) {
            heads.set(head.id, { head, notify: heads.get(head.id)?.notify || false });
          }

          // Применяем одну серверную голову на id без await между головами и gone.
          // Чтение ленты не даёт старому top воскресить удаление, пришедшее во время GET.
          runtime.applyingPage = true;

          try {
            for (const { head, notify } of heads.values()) {
              const local = this._find(head.id);
              const changed = runtime.versions.get(head.id) !== head.version;

              runtime.applyingPage = !notify;

              if (!this._applyChatHead(head, notify)) {
                continue;
              }
              if (local?.historyWindow && (changed || local.historyWindow.stale)) {
                local.historyWindow.stale = true;

                if (this._visible(head.id)) {
                  refresh.add(head.id);
                }
              }
            }

            const accepted = top.filter((head) => {
              const card = runtime.catalogCards.get(head.id);

              return card && matchesCatalogScope(card, activeScope);
            });

            for (const head of accepted) {
              if (!page.ids.includes(head.id) && !page.overlayIds.includes(head.id)) {
                page.overlayIds.push(head.id);
              }

              page.matches[head.id] = String(head.snippetSource || '');
            }

            this._syncSearchMatches(activeKey, page);

            for (const id of data.gone) {
              const local = this._find(id);

              if ((runtime.epochs.get(id) || 0) === (chatEpochs.get(id) || 0)
                && (!local || !this._dirty(local))) {
                this._dropRemoteChat(id);
              }
            }
          } finally {
            runtime.applyingPage = false;
          }

          for (const id of refresh) {
            if (this._find(id) && this._visible(id)) {
              await this._refreshChatWindow(id);
            }
          }

          this._acceptCatalogSummary(raw.summary, mutation);
        }

        runtime.reconcilingCatalog = false;

        const currentKey = chatPageKey(this.search.query, this.search.archived, this.search.filters);

        if (runtime.stalePages.has(currentKey)) {
          await this._refreshChatSearch(true);
        }

        runtime.resyncedAt = Date.now();
      } catch (caught) {
        const failure = chatFailure(caught);

        if (runtime.disposed || failure.status !== 400 || !hasChatFilters(filters)) {
          throw caught;
        }

        // Старый top может отказать раньше любого page GET. Проверка страницы
        // использует ту же ограниченную пробу и актуальный пользовательский scope.
        await this.refreshChatPage(this.search.query, this.search.archived, this.search.filters);

        if (chatPageKey('', false, this._effectiveChatFilters(filters)) === chatPageKey('', false, filters)) {
          // Новый сервер или недоступная проба: исходный отказ не превращаем в успех.
          throw caught;
        }
      } finally {
        runtime.reconcilingCatalog = false;
        runtime.resyncControllers.delete(controller);
      }
    },
    _resyncStore(): Promise<void> {
      const runtime = chatLoadRuntimeFor(this);

      if (!runtime.resync) {
        runtime.resync = this._resyncStoreOnce().finally(() => {
          runtime.resync = null;
        });
      }

      return runtime.resync;
    },
    /**
     * Один проход передаёт версии, а не историю, и сохраняет локальные dirty-правки.
     * Неизменившаяся полная лента остаётся тем же объектом и массивом сообщений.
     */
    async _resyncStoreOnce() {
      if (this.loaded && this.pagingEnabled) {
        return this._resyncPagedStore();
      }

      if (!this.loaded) {
        await this.ensure();

        return;
      }

      const runtime = chatLoadRuntimeFor(this);

      if (runtime.disposed) {
        return;
      }

      const controller = new AbortController();

      runtime.resyncControllers.add(controller);

      const epoch = (workdirSyncEpochs.get(this) ?? 0) + 1;
      const choices = {
        defWorkdir: JSON.stringify(this.defWorkdir),
        recentWorkdirs: JSON.stringify(this.recentWorkdirs),
      };
      const acknowledged = JSON.parse(sentMeta || '{}');

      workdirSyncEpochs.set(this, epoch);

      let j = null;

      try {
        j = decodeChatList(await api.post('/api/chat/store/changes', {
          known: Object.fromEntries([...runtime.versions]
            .filter(([id]) => this._find(id)?.purpose !== 'route-editor')),
        }, {
          idleTimeoutMs: 30000,
          retry: false,
          signal: controller.signal,
        }), true);
      } catch {
        return;
      } finally {
        runtime.resyncControllers.delete(controller);
      }

      if (runtime.disposed || (!j?.sessions && !j?.archived)) {
        return;
      }

      // Метаданные сверяются отдельно от разговоров: их папки остаются прежними.
      // Несохранённый выбор, SSE и более новый GET имеют приоритет над этим ответом.
      if (workdirSyncEpochs.get(this) === epoch) {
        for (const field of ['defWorkdir', 'recentWorkdirs'] as const) {
          if (j[field] === undefined || JSON.stringify(this[field]) !== choices[field]
            || (acknowledged[field] !== undefined
              && JSON.stringify(acknowledged[field]) !== choices[field])) {
            continue;
          }

          if (field === 'defWorkdir') {
            this.defWorkdir = availableWorkdir(this, j.defWorkdir);
          } else {
            this.recentWorkdirs = normalizeRecentWorkdirs(j.recentWorkdirs).filter((choice) => (
              choice.kind !== 'project' || !deletedProjectChoices.get(this)?.has(choice.projectId)
            ));
          }

          const sent = JSON.parse(sentMeta || '{}');

          sent[field] = this[field];
          sentMeta = JSON.stringify(sent);
        }
      }

      runtime.resyncedAt = Date.now();
      // Сервер мог смениться за время разрыва (перезапуск с новой версией).
      this.turnProtocol = Number(j?.turnProtocol) === TURN_PROTOCOL ? TURN_PROTOCOL : 0;
      this.workdirProtocol = Number(j?.workdirProtocol) === 1 ? 1 : 0;
      this.historyStepReuseProtocol = j?.historyStepReuseProtocol === 1 ? 1 : 0;

      if (!this.historyStepReuseProtocol) {
        historyPersistenceFor(this).clearBases();
      }

      for (const head of [...j.sessions, ...j.archived]) {
        const local = this._find(head.id);
        const full = this.isChatMessagesLoaded(head.id);

        if (local && this._dirty(local)) {
          this._applyChatHead(head);

          continue;
        }

        this._applyChatHead(head);

        if (full) {
          await this._pullChat(head.id, !!head.archived);
        }
      }
      for (const id of j.gone) {
        const local = this._find(id);

        if (!local || !this._dirty(local)) {
          this._dropRemoteChat(id);
        }
      }
    },

    /**
     * Отправляет решение по запросу его исходному каналу SSH, DB или чата.
     * Недоставленный текст отказа досылается только по прежнему признаку сервера.
     */
    async answerPerm(pid: string, allow: boolean, remember = false, comment = '', choice = '') {
      const p = this.pending[pid];

      if (!p) {
        return;
      }
      if (p.origin === 'ssh') {
        try {
          await api.post(`/api/ssh/approvals/${p.pid}`, { allow, comment: String(comment || '') });
          this._dropPending(pid);
        } catch {
          // Ответ мог принять другое окно. Истина — общая очередь сервера; при
          // сетевой ошибке _loadWaiting оставит карточку на месте.
          await this._loadWaiting();
        }

        return;
      }
      if (p.origin === 'db') {
        try {
          await api.post(`/api/db/approvals/${p.pid}`, { allow });
          this._dropPending(pid);
        } catch {
          await this._loadWaiting();
        }

        return;
      }

      this._dropPending(pid);

      const mayRemember = canRememberPermission(p);

      if (allow && remember && mayRemember && p.chatKey && p.tool) {
        (permAutoAllow[p.chatKey] ||= new Set()).add(p.tool);
      }
      // План оставляем в переписке: всплывашка закроется, а решение принималось по нему —
      // потом нужно видеть, что именно утвердили (или что ушло на доработку и с каким пояснением).
      // Признак — сам план в запросе, а не имя инструмента: у Claude это ExitPlanMode,
      // у Kimi — обычный запрос разрешения с вариантами plan_*.
      if (p.input?.plan) {
        const s = this._find(p.chatKey);

        if (s) {
          s.messages.push({
            role: 'assistant',
            text: tr('core.corePlanAllowPlanAllowcommentnncomment', {
              allow: allow ? tr('core.chatUtverzhden') : tr('core.chatNaDorabotku'),
              plan: p.input.plan,
              allowcommentnncomment: (!allow && comment
                ? tr('core.chatPoyasnenieComment', { comment: comment })
                : ''),
            }),
          });
          s.updatedAt = Date.now();
          this._persist();
        }
      }

      let res = null;

      try {
        res = decodeChatEnvelope(await api.post(`/api/chat/permission/${p.pid}`, {
          allow,
          // «до конца сессии» — не только политика вкладки: у ACP это отдельный
          // вариант ответа (allow_always), и без передачи Kimi спрашивал снова.
          ...(remember && mayRemember ? { remember: true } : {}),
          // Кнопка плана: у Kimi вариантов ответа больше двух (доработать, выйти).
          ...(choice ? { choice } : {}),
          ...(comment ? { comment } : {}),
        }));
      } catch { /* запрос уже протух (таймаут/другое окно) */ }
      // Канал эскалации текст отказа не несёт: сервер отвечает commentDelivered:false.
      // Пояснение обязано догнать агента сразу — он только что получил голый отказ и без
      // причины действует вслепую. У прямых исполнителей (GLM, DeepSeek) есть ввод в
      // активный ход: отправляем туда с префиксом-связкой. Фолбэк — прежняя очередь:
      // канал не готов (Kimi/ACP, ход уже кончился) или текст не приняли.
      if (!allow && comment && res?.commentDelivered === false) {
        const key = p.chatKey || '';
        const text = tr('core.corePoyasnenieKOtkazuTool', {
          tool: p.tool || tr('core.chatActionWord'),
          comment,
        });
        const delivered = await this.sendInTurn(key, text);

        if (!delivered) {
          await this.send(key, comment);
        }
      }
    },
    // Legacy-вопрос получает массив, structured-форма — `{ action, answers }` с raw values.

    /**
     * Передаёт ответы legacy и structured-вопросов в прежнем формате.
     * При неоднозначном отказе structured-канала сверяет общую очередь сервера.
     */
    async answerQuestion(pid: string, payload: unknown) {
      const p = this.pending[pid];

      if (!p) {
        return;
      }

      const structured = p.structured === true;
      const answers = Array.isArray(payload)
        ? payload
        : (isRecord(payload) && Array.isArray(payload.answers) ? payload.answers : []);
      const action = isRecord(payload) && typeof payload.action === 'string' ? payload.action : '';
      const body = {
        answers,
        ...(structured && action ? { action } : {}),
      };
      let res = null;

      if (structured) {
        // Невалидную форму сервер не снимает. При сетевой неоднозначности перечитываем
        // общую очередь, чтобы не потерять карточку принятого или непринятого ответа.
        try {
          res = decodeChatEnvelope(await api.post(`/api/chat/permission/${pid}`, body));
          this._dropPending(pid);
        } catch {
          await this._loadWaiting();
        }
      } else {
        this._dropPending(pid);

        try {
          res = decodeChatEnvelope(await api.post(`/api/chat/permission/${pid}`, body));
        }
        catch { /* запрос уже снят (стоп/конец хода/другое окно) */ }
      }
      // Свой текст доезжает не по всякому каналу (ACP-мост Kimi несёт только выбранный
      // вариант). Сервер честно говорит textDelivered:false — досылаем обычным
      // сообщением, как и пояснение к отказу.
      const text = (answers as unknown[])
        .map((a) => isRecord(a) && typeof a.text === 'string' ? a.text : '')
        .find(Boolean) || '';

      if (!structured && text && res?.textDelivered === false) {
        await this.send(p.chatKey || '', text);
      }
    },


    /**
     * Поднимает историю, подписки и локальные runtime-значения стора.
     * Порядок сверки речи, миграции модели и выбора активного чата сохраняется.
     */
    async ensure() {
      if (chatLoadRuntimeFor(this).disposed) {
        return;
      }

      this.initPerms();
      this._initLoadRecovery();
      await this._load();

      if (!this.loaded || chatLoadRuntimeFor(this).disposed) {
        return;
      }
      // AppShell мог открыть общий EventSource и получить initial hello, пока _load()
      // ещё читал историю. Не полагаемся на повторный hello: сразу сверяем cold
      // publicSnapshot с полной runtime readiness, не задерживая показ чатов.
      void this._resyncSpeech();
      // sending/error не персистятся — восстанавливаем поля.
      this.sessions.forEach((s) => {
        if (s.sending === undefined) {
          s.sending = false;
        }
        if (s.error === undefined) {
          s.error = null;
        }
      });
      // Миграция: алиаса «fable» в CLI нет — только полный ID.
      this.sessions.forEach((s) => {
        if (this.isChatMessagesLoaded(s.id) && s.model === 'fable') {
          s.model = 'claude-fable-5';
        }
      });

      if (this.defModel === 'fable') {
        this.defModel = 'claude-fable-5';
      }
      if (!this.sessions.length && !this.archived.length
        && (!this.pagingEnabled || (!this.activeChatCount && !this.archivedChatCount))) {
        this.newSession({ explicitOpen: false });
      } else if (!this._find(this.activeId)) {
        this.activeId = this.sessions.find((chat) => chat.purpose !== 'route-editor')?.id
          || this.archived.find((chat) => chat.purpose !== 'route-editor')?.id || null;
      }
    },
    setSpeechSnapshot(payload: unknown) {
      this.speech = normalizeSpeechSnapshot(payload, this.speech);
      speechSnapshotEpoch += 1;

      return this.speech;
    },
    /**
     * Унести активный чат в архив. keepEmpty=true используется явным действием
     * «удалить»: пользователь попросил сохранить в архиве даже пустой разговор.
     * Обычное закрытие пустой вкладки по-прежнему просто убирает её.
     */
    _archiveSession(id: string, keepEmpty = false) {
      const i = this.sessions.findIndex((s) => s.id === id);

      if (i < 0) {
        return false;
      }

      this._noteCatalogEdit(id);

      const s = this.sessions.splice(i, 1)[0]!;
      // Черновик — тоже содержимое: закрытие вкладки не должно молча его терять.
      if (keepEmpty || chatLoadRuntimeFor(this).heads.get(id)?.hasContent || s.messages?.length
        || (s.draft || '').trim() || s.draftAttachments?.length) {
        delete s.archived;
        s.closedAt = Date.now();
        this.archived.unshift(s);
      }

      this._updateCatalogCard(id, { optimistic: true });

      if (this.activeId === id) {
        this.activeId = this.sessions[Math.max(0, i - 1)]?.id || null;
      }
      if (!this.sessions.length && (!this.pagingEnabled || !this.activeChatCount)) {
        this.newSession();
      }

      this._persist();

      return true;
    },
    closeSession(id: string) {
      this._archiveSession(id);
    },
    // Вернуть чат из архива в открытые вкладки.

    /**
     * Возвращает тот же объект архивного разговора в активный список.
     * Порядок по времени создания и сохранение истории остаются прежними.
     */
    restoreArchived(id: string) {
      const i = this.archived.findIndex((s) => s.id === id);

      if (i < 0) {
        return;
      }

      this._noteCatalogEdit(id);

      const a = this.archived.splice(i, 1)[0]!;

      delete a.archived;
      delete a.closedAt;
      a.sending ??= false;
      a.error ??= null;
      this.sessions.push(a);
      this._updateCatalogCard(a.id, { optimistic: true });
      this.activeId = a.id;
      this._persist();
    },
    setActive(id: string) {
      if (this._get(id) && this._get(id)?.purpose !== 'route-editor') {
        this.activeId = id;
        this._persist();
      }
    },


    /**
     * Меняет название найденного активного или архивного разговора.
     * Ручная правка сохраняется обычным путём истории.
     */
    setTitle(id: string, title: string) {
      const s = this._find(id);

      if (!s) {
        return;
      }

      s.title = title || (s.taskId ? `#${s.taskId}` : '');
      this._persist();
    },
    // Выбор чата из сайдбара ничего не говорит о его месте хранения: архивный
    // открываем для чтения на месте. Вернуть его можно явной кнопкой или отправкой.
    /**
     * Сначала загружает историю, затем выбирает существующий чат по ссылке.
     * Запрос показа отделён от activeId: на телефоне выбранный чат может быть скрыт списком.
     */
    async revealChat(id: string) {
      await this._load();

      if (!this.loaded) {
        return false;
      }
      if (!this._find(id)) {
        const runtime = chatLoadRuntimeFor(this);
        const epoch = runtime.epochs.get(id);

        try {
          const raw = await api.get(`/api/chat/store/head/${encodeURIComponent(id)}`);

          if (!runtime.disposed && runtime.epochs.get(id) === epoch) {
            this._applyChatHead(decodeChatHead(isRecord(raw) ? raw.head : null), false);
          }
        } catch {
          return false;
        }
      }

      const chat = this._find(id);

      if (!chat || chat.purpose === 'route-editor') {
        return false;
      }

      this.selectChat(id);
      this.revealRequest = id;

      return true;
    },
    consumeReveal() {
      this.revealRequest = '';
    },
    /**
     * Запрашивает одну серверную историю профиля и загружает её штатным путём чата.
     * Выбор на странице «Чаты» остаётся независимым от раздела «Маршруты».
     */
    async ensureRouteChat(profile: string): Promise<string> {
      await this.ensure();

      const result = decodeChatEnvelope(await api.post('/api/chat/store/ensure', {
        purpose: 'route-editor',
        profile,
      }));
      const record = result.chat;

      if (!record || record.purpose !== 'route-editor'
        || record.logicalIdentity !== `route-editor:${profile}`) {
        throw new Error(tr('core.chatHistoryWindowFailed'));
      }
      if (!this._find(record.id) || this.isArchived(record.id)) {
        this._applyRemoteChat(record, false, { notifyReply: false });
      }

      await this.ensureChatMessages(record.id, { jumpToLatest: true });

      return record.id;
    },
    /**
     * Явный выбор разрешает загрузку истории даже для восстановленного activeId.
     * Видимая поверхность присоединяется к одному адресному запросу.
     */
    selectChat(id: string) {
      const session = this._find(id);

      if (!session || session.purpose === 'route-editor') {
        return;
      }

      if (!this.openedChatIds.includes(id)) {
        this.openedChatIds.push(id);
      }

      this.activeId = id;
      this._loadVisibleChats();
      this._persist();
    },
    // Переименование из сайдбара — работает и для открытых, и для архивных.

    /**
     * Карточка списка переименовывает тот же разговор, что и редактор в шапке.
     * Правила сохранения имени общие для активных и архивных чатов.
     */
    renameChat(id: string, title: string) {
      this.setTitle(id, title);
    },

    /**
     * Закрепление сохраняется отдельно от ленты и применяется после подтверждения.
     * Поздний ответ не заменяет более свежую шапку и не возвращает удалённый чат.
     */
    async setChatPinned(id: string, pinned: boolean) {
      const runtime = chatLoadRuntimeFor(this);
      const live = this._find(id);

      if (runtime.disposed || !live) {
        return;
      }

      if (!live.revision && !runtime.heads.has(id)) {
        await this._writeChat(id);
      }
      if (runtime.disposed || this._find(id) !== live) {
        return;
      }

      const response = await api.patch(`/api/chat/store/chat/${encodeURIComponent(id)}`, {
        patch: { pinned },
        origin: WINDOW_ID,
      });

      if (!runtime.disposed && this._find(id) === live) {
        const head = decodeChatHead(isRecord(response) ? response.head : null);

        this._applyChatHead(head, false);
      }
    },
    // Двухступенчатое удаление: активный чат сначала уходит в архив; только повторное
    // удаление из архива стирает его безвозвратно (и серверный файл — через _persist).
    deleteChat(id: string) {
      this._noteCatalogEdit(id);

      if (this._get(id)) {
        return this._archiveSession(id, true) ? 'archived' : null;
      }

      const j = this.archived.findIndex((x) => x.id === id);

      if (j < 0) {
        return null;
      }

      this.archived.splice(j, 1);
      this._invalidateChatDetail(id);
      this._updateCatalogCard(id);
      previewCaches.get(toRaw(this))?.remove(id);
      historyPersistenceFor(this).resetBase(id);

      if (this.activeId === id) {
        this.activeId = this.sessions.find((chat) => chat.purpose !== 'route-editor')?.id
          || this.archived.find((chat) => chat.purpose !== 'route-editor')?.id || null;
      }

      this._persist();

      return 'deleted';
    },

    /**
     * Задача меняет эффективную папку и проходит переход памяти. Имя по умолчанию
     * определяется подтверждённой привязкой. Отказ без окна выбора виден в разговоре.
     */
    setTask(id: string, taskId: string | null) {
      const session = this._find(id);

      if (!session || session.purpose === 'companion') {
        return false;
      }
      if (!this.workdirProtocol) {
        clearPreviousTaskTitle(session, taskId);
        session.taskId = taskId;
        this._persist();

        return true;
      }

      const candidate = {
        taskId: taskId ? String(taskId) : null,
        workdir: session.workdir,
      };

      session.error = null;

      return this.proposeWorkdir(id, candidate).then((done) => {
        const live = this._find(id);

        if (!done && live?.error && !live.workdirProposal) {
          live.messages.push({
            role: 'error',
            text: tr('core.coreSmenitZadachuNeUdalos', { error: live.error }),
          });
          this._persist();
        }

        return done;
      });
    },
    /**
     * Пропавшая папка по умолчанию заменяется до первого сохранения нового чата.
     * Явный выбор и уже сохранённые разговоры не получают молчаливого fallback.
     */
    async _initializeWorkdir(session: ChatSession) {
      if (!this.workdirProtocol || !session.workdirInitializing) {
        return;
      }

      try {
        await api.post('/api/chat/workdir/preview', {
          modelRef: session.modelRef,
          candidate: { taskId: session.taskId || null, workdir: session.workdir },
        });
      } catch (caught) {
        const error = chatFailure(caught);
        const unavailableDefault = [
          'workdir_missing', 'workdir_unavailable', 'workdir_archived_project',
          'workdir_unknown_project', 'workdir_unknown_repo', 'workdir_unknown_worktree',
          'workdir_no_repositories', 'bad_workdir',
        ].includes(error.data?.error);

        if (!session.workdirImplicit || !unavailableDefault || session.taskId) {
          throw caught;
        }

        session.workdir = { kind: 'grigdesk' };
        session.error = tr('core.corePapkaPoUmolchaniyuNedostupna');
      }

      session.workdirInitializing = false;
      this._updateCatalogCard(session.id);
    },
    /**
     * Предпросмотр читает запись сервера, поэтому до него уходят только несохранённые
     * правки этого чата: чистый чат повторно целиком не отправляется. Данные пути и
     * способ переноса приходят только от сервера.
     */
    async previewWorkdir(id: string, candidate?: WorkdirCandidate): Promise<WorkdirPreview | null> {
      const session = this._find(id);

      if (!session || !this.workdirProtocol) {
        return null;
      }

      await this._writeChat(id);

      const preview = decodeWorkdirPreview(await api.post('/api/chat/workdir/preview', {
        chatKey: id,
        ...(candidate ? { candidate } : {}),
      }));

      if (!candidate) {
        session.workdirPreview = preview;
      }

      return preview;
    },
    /**
     * Выбор задачи и папки проходят один поток переноса памяти. Окно выбора открывается,
     * только когда исполнитель требует решения человека (выжимка или сброс памяти):
     * resume и чат без памяти переходят сразу. Та же папка без переноса — не переход.
     */
    async proposeWorkdir(
      id: string, candidate: WorkdirCandidate, remember = false,
    ): Promise<boolean> {
      const session = this._find(id);

      const companionRebind = session?.purpose === 'companion'
        && ((candidate.taskId || null) !== (session.taskId || null)
          || !sameChatWorkdir(candidate.workdir, session.workdir));

      if (!session || companionRebind || session.sending || session.compacting
        || session.sessionResetting || session.workdirChanging || session.workdirProposal
        || Object.values(this.deliveries).some((item) => item.chatId === id && item.state !== 'lost')) {
        return false;
      }

      session.workdirChanging = true;
      session.error = null;

      try {
        const preview = await this.previewWorkdir(id, candidate);

        if (!preview) {
          throw new Error(tr('core.coreServerEscheNePodderzhivaet'));
        }

        const proposal = {
          candidate,
          remember,
          preview,
          operationId: newTurnId(),
        };

        if (preview.transfer === 'reseed' || preview.transfer === 'unavailable') {
          session.workdirProposal = proposal;

          return false;
        }
        if (preview.transfer === 'none' && (candidate.taskId || null) === (session.taskId || null)
          && sameChatWorkdir(candidate.workdir, session.workdir)) {
          this._rememberWorkdir(session, proposal);
          this._persist();

          return true;
        }

        return await this.commitWorkdir(id, 'resume', proposal);
      } catch (caught) {
          const error = chatFailure(caught);

        session.error = error.message;

        return false;
      } finally {
        session.workdirChanging = false;
      }
    },
    /**
     * Явный выбор папки свободного чата становится умолчанием новых чатов и первой
     * строкой недавних. Папка задачи и снятие задачи предпочтений не меняют.
     */
    _rememberWorkdir(session: ChatSession, proposal: WorkdirProposal) {
      if (!proposal.remember || session.taskId) {
        return;
      }

      this.defWorkdir = session.workdir ?? null;
      this.recentWorkdirs = normalizeRecentWorkdirs([session.workdir, ...this.recentWorkdirs]);
    },
    /**
     * Новый выбор применяется после серверного commit, вместе с плашкой и памятью.
     * Черновик, набранный пока сервер делал выжимку, остаётся в этом окне. Прямой переход
     * без окна выбора (`direct`) открывает окно только после сбоя — для повтора.
     */
    async commitWorkdir(
      id: string, transfer: string, direct: WorkdirProposal | null = null,
    ): Promise<boolean> {
      const session = this._find(id);
      const proposal = direct || session?.workdirProposal;

      if (!session || !proposal) {
        return false;
      }

      session.workdirChanging = true;
      session.error = null;

      try {
        proposal.transfer ||= transfer;

        const raw = await api.post(`/api/chat/workdir/change${this.pagingEnabled ? '?window=1' : ''}`, {
          chatKey: id,
          operationId: proposal.operationId,
          expectedRevision: proposal.preview.revision,
          expectedWorkspaceKey: proposal.preview.workspaceKey,
          ...proposal.candidate,
          transfer: proposal.transfer,
        });
        const result = decodeChatEnvelope(raw);

        if (this.pagingEnabled && result.chat && isRecord(raw)) {
          result.chat.historyWindow = decodeChatWindow(raw.window, result.chat.messages.length);
        }

        const runtime = chatLoadRuntimeFor(this);

        if (runtime.disposed || this._find(id) !== session) {
          return false;
        }
        if (Number(runtime.heads.get(id)?.revision || 0) > Number(result.chat?.revision || 0)) {
          return false;
        }

        const transition = result.chat?.workdirState?.transition;
        const draft = session.draft;
        const draftAttachments = session.draftAttachments;

        this._applyRemoteChat(result.chat!, false, { notifyReply: false });
        session.draft = draft;
        session.draftAttachments = draftAttachments;
        this._updateCatalogCard(id);
        session.workdirPreview = null;
        session.workdirProposal = null;

        if (transition?.phase !== 'done') {
          session.error = transition?.error || tr('core.corePerenosNeZavershen');

          return false;
        }

        this._rememberWorkdir(session, proposal);
        this._persist(true);

        return true;
      } catch (caught) {
          const error = chatFailure(caught);

        session.error = error.message;
        session.workdirProposal = await this._workdirRetry(id, proposal, error);

        return false;
      } finally {
        session.workdirChanging = false;
      }
    },
    /**
     * Потерянный ответ сохраняет прежний operationId для идемпотентного повтора.
     * После несовместимости прежней сессии оставляем причину и явный выход без выжимки.
     * Для нового решения нужен свежий предпросмотр: сервер уже записал исход операции.
     */
    async _workdirRetry(
      id: string, proposal: WorkdirProposal, caught: unknown,
    ): Promise<WorkdirProposal | null> {
      const error = chatFailure(caught);
      const originChanged = error.data.error === 'workdir_origin_changed';

      if (!originChanged && (error.status === 409 || error.data.error === 'stale_chat_workdir')) {
        return null;
      }
      if (!error.status) {
        return proposal;
      }

      try {
        if (!originChanged) {
          const remote = decodeChatEnvelope(await api.get(
            `/api/chat/store/chat/${id}${this.pagingEnabled ? '?window=1' : ''}`,
          ));
          const transition = remote.chat?.workdirState?.transition;

          if (transition?.id !== proposal.operationId || transition.phase !== 'failed') {
            return proposal;
          }
        }
        if (!['reseed', 'unavailable'].includes(proposal.preview.transfer)) {
          return null;
        }

        const preview = await this.previewWorkdir(id, proposal.candidate);

        if (!preview) {
          return proposal;
        }

        return {
          ...proposal,
          operationId: newTurnId(),
          transfer: null,
          preview: originChanged ? { ...preview, summaryAvailable: false } : preview,
        };
      } catch {
        // Исход пока неизвестен: повтор тем же operationId остаётся идемпотентным.
        return proposal;
      }
    },
    /**
     * Отправка закрепляет workspace в outbox, чтобы F5 не поменял цель повтора.
     * Внешняя смена корней требует отдельного явного переноса, а не запуска по новому preview.
     */
    async prepareWorkdirSend(session: ChatSession, message?: ChatMessage) {
      if (!this.workdirProtocol) {
        return;
      }

      const preview = decodeWorkdirPreview(await api.post(
        '/api/chat/workdir/preview', { chatKey: session.id },
      ));

      session.workdirPreview = preview;

      if (preview.transfer === 'reseed' || preview.transfer === 'unavailable') {
        throw new Error(tr('core.coreRabochiePapkiIzmenilisOtkroyte'));
      }
      if (message) {
        message.outbox ||= {};
        message.outbox.workspaceKey = preview.workspaceKey;
        message.outbox.workdir = session.workdir;
        message.outbox.taskId = session.taskId || null;
        await this._saveChatNow(session);
      }
    },
    /**
     * Режим прав чата (вручную / авто / план …). Запоминаем и как дефолт новых чатов —
     * выбор режима обычно про привычку работы, а не про конкретный разговор.
     */

    setMode(id: string, m: string) {
      if (!this.isChatMessagesLoaded(id)) {
        return;
      }

      const s = this._find(id);

      if (!s) {
        return;
      }

      const provider = useProvidersStore().modelOf(selectedModel(s)).provider;
      const descriptor = provider?.modes?.find((entry) => entry.id === m);

      if (provider?.permissionModeSelectionPolicy === 'preserve-explicit' && !descriptor) {
        return;
      }

      const modeSelection = descriptor?.requiresExplicitSelection && provider
        ? {
          provider: provider.id,
          id: m,
          revision: 1,
          chatId: id
        } : undefined;

      selectionStateFor(this).change(id, 'mode', s, {
        ...s,
        mode: m,
        modeSelection
      });
      s.mode = m;
      s.modeSelection = modeSelection;

      for (const message of s.messages) {
        if (message.delivery === 'sending' && message.outbox?.modeSelection) {
          message.outbox.modeSelectionRevoked = true;
        }
      }

      if (descriptor?.persistAsDefault !== false) {
        this.defMode = m;
      }

      this._persist();
    },

    /**
     * Разрешает выбранную модель через актуальный реестр исполнителей.
     * В историю уходит согласованная пара model и modelRef.
     */
    setModel(id: string, m: string) {
      if (!this.isChatMessagesLoaded(id)) {
        return;
      }


      const s = this._find(id);

      if (!s) {
        return;
      }

      const previousProvider = useProvidersStore().modelOf(selectedModel(s)).provider?.id;
      const resolved = useProvidersStore().modelOf(m);
      const before = {
        model: s.model,
        modelRef: s.modelRef,
        effort: s.effort,
        speed: s.speed,
      };

      s.model = resolved.id || m;
      s.modelRef = resolved.provider && resolved.model
        ? { provider: resolved.provider.id, model: resolved.model.id }
        : null;

      if (s.modeSelection && s.modeSelection.provider !== resolved.provider?.id) {
        const nextMode = resolved.provider?.defaultPermissionMode || '';

        selectionStateFor(this).change(id, 'mode', s,
          {
            ...s,
            mode: nextMode,
            modeSelection: undefined
          });
        s.mode = nextMode;
        s.modeSelection = undefined;
      }

      const modelGeneration = selectionStateFor(this).change(id, 'model', before, s);

      if (s.speed != null && s.speed !== 'standard' && resolved.model
        && (previousProvider !== resolved.provider?.id
        || !chatSpeedModes(resolved.provider?.chatSpeed, resolved.model).includes(s.speed))) {
        selectionStateFor(this).change(id, 'speed', before,
          { ...before, speed: 'standard' }, modelGeneration);
        s.speed = 'standard';
      }

      if (resolved.model && s.effort && !(resolved.model.efforts || []).includes(s.effort)) {
        selectionStateFor(this).change(id, 'effort', before, { ...before, effort: '' }, modelGeneration);
        s.effort = '';

        if (s.purpose !== 'route-editor') {
          this.defEffort = '';
        }
      }

      if (s.purpose !== 'route-editor') {
        this.defModel = s.model;
        this.defModelRef = s.modelRef;
      }

      this._persist();
    },
    /**
     * Черновик неотправленного сообщения. Живёт в чате (и на сервере), поэтому
     * переключение чатов и перезагрузка страницы его не теряют — как в телеграме.
     * updatedAt НЕ трогаем: набор текста не должен поднимать чат в списке.
     */
    setDraft(id: string, text: string) {
      if (!this.isChatMessagesLoaded(id)) {
        return;
      }

      const s = this._find(id);

      if (!s || (s.draft || '') === text) {
        return;
      }

      s.draft = text;
      // Черновик сохраняется на каждую паузу в наборе, поэтому этот путь обязан быть
      // дешёвым: снимок здесь не нужен (терять при рестарте сервера нечего — текст
      // на экране и так перед глазами), а именно он и подвешивал ввод.
      this._persist(false, { snapshot: false });
    },
    /**
     * Вложения черновика живут в чате рядом с его текстом: компонент чата пересоздаётся
     * при переключении, и локальный список пропадал вместе с ним. Сохраняются тем же
     * дешёвым путём без снимка, что и текст.
     */
    setDraftAttachments(id: string, list: unknown) {
      if (!this.isChatMessagesLoaded(id)) {
        return;
      }

      const s = this._find(id);

      if (!s) {
        return;
      }

      s.draftAttachments = draftAttachmentsOf(list);
      this._persist(false, { snapshot: false });
    },
    /**
     * Загрузка файла заканчивается асинхронно: к этому моменту человек мог уйти в другой
     * чат. Вложение дописывается туда, где его начали прикладывать, а не в открытый чат.
     */
    addDraftAttachment(id: string, attachment: ChatAttachment) {
      if (!this.isChatMessagesLoaded(id)) {
        return;
      }

      const s = this._find(id);

      if (!s) {
        return;
      }

      this.setDraftAttachments(id, [...(s.draftAttachments || []), attachment]);
    },

    /**
     * Скорость принадлежит одному чату и не меняет defaults остальных разговоров.
     * Неподтверждённое ускорение нельзя выбрать через окно, выключение доступно всегда.
     */
    setSpeed(id: string, value: unknown) {
      if (!this.isChatMessagesLoaded(id) || !isChatSpeed(value)) {
        return;
      }

      const session = this._find(id);

      if (!session) {
        return;
      }

      const resolved = useProvidersStore().modelOf(selectedModel(session));
      const modes = chatSpeedModes(resolved.provider?.chatSpeed, resolved.model);

      if (!resolved.provider?.chatSpeed
        || (value != null && value !== 'standard' && !modes.includes(value))) {
        return;
      }

      selectionStateFor(this).change(id, 'speed', session, { ...session, speed: value ?? null });
      session.speed = value ?? null;
      this._persist();
    },

    /**
     * Сохраняет выбранный effort и, если нужно, значение по умолчанию новых разговоров.
     * Выключение тумблера — выбор одного чата, поэтому общий default не переписывает.
     */
    setEffort(id: string, e: string, { rememberDefault = true }: { rememberDefault?: boolean } = {}) {
      if (!this.isChatMessagesLoaded(id)) {
        return;
      }


      const s = this._find(id);

      if (!s) {
        return;
      }

      selectionStateFor(this).change(id, 'effort', s, { ...s, effort: e });
      s.effort = e;

      if (rememberDefault && s.purpose !== 'route-editor') {
        this.defEffort = e;
      }

      this._persist();
    },
    /**
     * Осознанная очистка записывается полным PUT с прежними правилами CAS.
     * Подтверждения старых лент больше не принадлежат пустой истории.
     */
    clearChat(id: string) {
      if (!this.isChatMessagesLoaded(id)) {
        return;
      }

      const session = this._find(id);

      if (!session) {
        return;
      }

      session.messages = [];

      if (session.historyWindow) {
        session.clearHistory = true;
      }

      session.error = null;
      historyPersistenceFor(this).resetBase(id);
      this._persist();
    },
    /**
     * Сброс памяти агента: следующее сообщение уйдёт БЕЗ --resume, то есть в чистую
     * сессию. Переписка на экране остаётся (история GrigDesk к сессии CLI не привязана),
     * поэтому визуально «ничего не произошло» — это ловушка, из-за которой сброс легко
     * спутать со сжатием. Ждущую выжимку тоже гасим: раз память сбрасывают осознанно,
     * подсовывать агенту старое состояние нельзя.
     * note: false — не оставлять плашку (зовёт `/clear`, где историю только что вычистили
     * и единственной записью осталось бы наше же сообщение о сбросе).
     */
    resetContext(id: string, { note = true } = {}) {
      const s = this._find(id);

      if (!s) {
        return Promise.resolve(false);
      }

      const inflight = sessionResetJobs.get(id);

      if (inflight) {
        return inflight;
      }

      // Важен ref ДО возможной смены provider в селекте. Для executor-а с server-owned
      // binding сначала инвалидируем старую provider-session, затем меняем модель.
      const modelRef = s.modelRef ? { ...s.modelRef } : null;
      const bindingProvider = modelRef
        ? useProvidersStore().modelOf(modelRef).provider?.sessionBinding === true
        : false;
      // Сброс подтверждает сервер, а не только окно — для любого исполнителя. Живая
      // сессия помнит разговор внутри своего процесса, и одного `sessionId = null` в окне
      // мало: следующий ход поднял бы тот же процесс, и агент помнил бы всё, что окно
      // «забыло». Несохранённому чату (revision 0) гасить на сервере нечего.
      const resetOnServer = (s.revision || 0) > 0 || (bindingProvider && !!s.sessionId);

      s.sessionResetting = true;
      s.sessionResetFailed = false;
      s.error = null;

      const job = (async () => {
        // Даём положить Promise в карту до любого синхронного локального reset.
        await Promise.resolve();

        try {
          if (resetOnServer) {
            await api.post('/api/chat/session/reset', { chatKey: id, modelRef });
          }

          const live = this._get(id) || s;

          clearSessionContext(live, { discardSeed: true });
          live.sessionResetFailed = false;

          if (note) {
            live.messages.push({
              role: 'note',
              text: tr('core.corePamyatAgentaSbroshenaSleduyuschee'),
            });
          }

          return true;
        } catch (caught) {
          const error = chatFailure(caught);
          const live = this._get(id) || s;

          live.sessionResetFailed = true;
          live.error = error.message;
          live.messages.push({
            role: 'error',
            text: tr('core.coreSbrositPamyatAgentaNe', { message: error.message }),
          });

          return false;
        } finally {
          const live = this._get(id) || s;

          live.sessionResetting = false;
          live.updatedAt = Date.now();
          sessionResetJobs.delete(id);
          this._persist();
        }
      })();

      sessionResetJobs.set(id, job);

      return job;
    },

    /**
     * Сжатие контекста: полноценный ход агента, поэтому идёт той же серверной очередью,
     * что и сообщения, и так же занимает индикатор хода. Итог применяет
     * applyCompactResult — он же подбирает сжатие, доехавшее через pending.
     */
    async compact(id: string) {
      const s = this._find(id);

      if (!s || s.compacting || s.sending || !s.sessionId) {
        return;
      }
      // Сообщение этого чата ещё доставляется: сжатие обогнало бы его в очереди сервера.
      if (Object.values(this.deliveries).some((d) => d.chatId === id && d.state !== 'lost')) {
        return;
      }

      const before = s.contextTokens || 0;

      s.compacting = true;
      s.error = null;
      // Пометка «сжатие затеяли здесь»: пока свой запрос не вернулся, ни `chat-done`,
      // ни сверка активных ходов заморозку не снимают — её снимет ответ ниже.
      compactInflight.add(id);

      try {
        const url = s.taskId ? `/api/tasks/${s.taskId}/compact` : '/api/chat/compact';
        const resolvedModel = await requestModel(s);
        const effortLevels = resolvedModel.model?.efforts || [];

        s.model = resolvedModel.id;
        s.modelRef = { provider: resolvedModel.provider.id, model: resolvedModel.model.id };

        const permissionRequest = permissionModeRequest(s, resolvedModel.provider);

        await this._saveChatNow(s);
        await this.prepareWorkdirSend(s);

        const r = decodeChatEnvelope(await api.post(url, {

          model: resolvedModel.id,
          modelRef: s.modelRef,

          effort: effortLevels.includes(s.effort || '') ? s.effort || '' : '',

          ...permissionRequest,
          sessionId: s.sessionId,
          chatKey: id,

          ...(this.workdirProtocol ? {
            workdir: s.workdir,
            workspaceKey: s.workdirPreview!.workspaceKey,
          } : {}),

        }));
        // Сжатие оборвали кнопкой «стоп»: ход вернулся обычным ответом, но контекст
        // остался прежним. Обнулить счётчик здесь значило бы соврать кольцу и человеку.
        if (r.stopped) {
          if (r.sessionReset) {
            clearSessionContext(s);
            s.sessionResetFailed = false;
            s.messages.push({
              role: 'note',
              text: tr('core.coreSzhatiePrervanoSessiyaKimi'),
            });
          } else {
            s.messages.push({ role: 'note', text: tr('core.coreSzhatiePrervanoKontekstOstalsya') });
          }

          return;
        }

        applyCompactResult(s, r, before);
      } catch (caught) {
          const e = chatFailure(caught);

        if (e.data?.sessionReset) {
          clearSessionContext(s);
          s.sessionResetFailed = false;
        }
        if (e.data?.sessionResetFailed) {
          s.sessionResetFailed = true;
        }

        s.error = e.message;
        s.messages.push(
          { role: 'error', text: tr('core.coreSzhatKontekstNeUdalos', { message: e.message }) },
        );
      } finally {
        compactInflight.delete(id);
        s.compacting = false;
        s.updatedAt = Date.now();
        this._persist();
      }
    },

    /**
     * Стоп работающего (или зависшего) агента: сервер убивает процесс CLI, ход
     * возвращается как обычный ответ «⏹ Ход остановлен» с уже показанной лентой.
     * Флаг sending снимет сам ответ запроса send(), поэтому здесь его не трогаем.
     */
    async stop(id: string) {
      const s = this._find(id);
      // Сжатие останавливается так же, как обычный ход: это тот же процесс CLI в activeRuns.
      if (!s?.sending && !s?.compacting) {
        return;
      }

      s.stopping = true;

      try {
        await api.post('/api/chat/stop', { chatKey: id });
      } catch { /* ход мог уже кончиться */ }
    },


    /**
     * Передаёт сообщение в прежний протокол приёма либо очередь legacy-запроса.
     * Сброс сессии, вложения, история и поздние ответы сохраняют прежний порядок.
     */
    async send(
      id: string, text: string, attachments: ChatAttachment[] = [], opts: { slashCommand?: string } = {},
    ): Promise<boolean | undefined> {

      await this.ensureChatMessages(id, { jumpToLatest: true });

      if (!this.isChatMessagesLoaded(id) || this._find(id)?.historyWindow?.stale) {
        return false;
      }

      let s = this._find(id);

      if (!s) {
        return;
      }
      if (!text.trim() && !attachments.length) {
        return;
      }

      const resetJob = sessionResetJobs.get(id);

      if (resetJob && !await resetJob) {
        return false;
      }
      // После отклонённого reset нельзя молча продолжить старую Kimi session: UI уже
      // обещал чистый разговор. Текст остаётся в поле ввода (см. ChatSession.submit).
      if (s.sessionResetFailed) {
        return false;
      }
      // Само открытие архивного разговора — только просмотр. Новое сообщение является
      // осознанным продолжением: перед durable save переносим тот же объект в активные,
      // чтобы запрос и последующие SSE уже однозначно относились к открытому чату.
      if (this.isArchived(id)) {
        this.restoreArchived(id);
        s = this._get(id);

        if (!s) {
          return false;
        }
      }
      // Служебный ход провайдерской слэш-команды (меню «/»): исполняется CLI локально,
      // автоназвание по её тексту не нужно — ни серверный хук, ни provisional-заголовок.
      const slashCommand = typeof opts.slashCommand === 'string' && opts.slashCommand.startsWith('/')
        ? opts.slashCommand
        : '';
      // GrigDesk просит семантическое имя только в первом ходе безымянного чата.
      // Пока агент работает, мгновенно показываем локальный запасной вариант.
      const requestTitle = slashCommand ? false : shouldRequestChatTitle(s);
      const autoTitle = slashCommand ? '' : firstMessageTitle(s, text, attachments);

      if (autoTitle) {
        s.title = autoTitle;
      }
      // Писать во время хода МОЖНО: человек готовит следующее сообщение, пока агент работает.
      // Сервер выстроит ходы в очередь (см. modules/chat: два CLI на одну сессию не живут),
      // а здесь помечаем сообщение «ждёт очереди», чтобы было видно — оно принято, но ещё не в работе.
      const queued = !!s.sending;
      // Вложения в истории — только ссылки на серверные файлы (file/name/url/mime).
      const atts = attachments.map((a) => ({
        file: a.file,
        name: a.name,
        url: a.url,
        mime: a.mime,
      }));
      // Фиксируем именно момент отправки запроса. updatedAt всего чата для этого не
      // годится: он ещё несколько раз изменится, пока агент ответит и история сохранится.
      const sentAt = Date.now();
      // Сервер принимает ходы по turnId — короткий приём вместо POST на весь ход.
      if (this.turnProtocol === TURN_PROTOCOL) {
        return this._sendTurn(s, {
          text,
          atts,
          sentAt,
          queued,
          slashCommand,
          requestTitle,
        });
      }

      s.messages.push({
        role: 'user',
        text,
        sentAt,
        ...(atts.length ? { attachments: atts } : {}),
        ...(queued ? { queued: true } : {}),
      });
      // Счётчик незакрытых отправок: «думает…» гасим, только когда закончилась ПОСЛЕДНЯЯ,
      // иначе ответ первого хода снимал бы индикатор у ещё работающего второго.
      s.inflight = (s.inflight || 0) + 1;
      s.sending = true;
      s.error = null;
      s.offline = false;
      // лента предыдущего хода уже уехала в своё сообщение, а живой размер контекста
      // прошлого хода к новому отношения не имеет: до первого замера кольцо показывает
      // сохранённую цифру.
      if (!queued) {
        s.progressTokens = 0;
        s.progressTokensEstimate = false;
        // Ход начинается прямо сейчас, в этом окне: от этой отметки считается «сколько идёт».
        s.turnStartedAt = sentAt;
        s.steps = [];
        s.liveContext = 0;
        s.liveContextUsage = null;
        s.liveContextCache = null;
      }

      s.updatedAt = sentAt;
      this._updateCatalogCard(id, { optimistic: true });
      // После сжатия «выжимкой» сессии ещё нет: агент увидит состояние работы первым
      // блоком этого сообщения. В переписку на экране блок не попадает — там уже есть и
      // вся история, и плашка о сжатии. Снимаем семя ДО запроса (иначе гонка со вторым
      // окном засеяла бы сессию дважды), при провале возвращаем на место.
      const seed = this.workdirProtocol ? '' : s.pendingSeed || '';

      if (seed) {
          s.pendingSeed = '';
        }
      // До этой границы любой сбой означает «агент точно НЕ стартовал». После начала
      // POST сетевой исход неоднозначен: сервер мог принять запрос и продолжить ход уже
      // без окна — только тогда уместна плашка offline и ожидание chats/pending.
      let modelRequestStarted = false;
      // Durable save выполняется ниже после разрешения modelRef и до запуска executor-а.
      try {
        const url = s.taskId ? `/api/tasks/${s.taskId}/chat` : '/api/chat';
        // Контекст страницы фиксируется здесь ровно один раз перед durable save/model POST.
        const context = useUiContextStore().capture(router.currentRoute.value).promptContext;
        // Модель: сохранённый алиас резолвим в конкретную (что показано в селекте, то и считает),
        // пустое значение — модель по умолчанию из реестра.
        const resolvedModel = await requestModel(s);
        const effortLevels = resolvedModel.model?.efforts || [];

        s.model = resolvedModel.id;
        s.modelRef = { provider: resolvedModel.provider.id, model: resolvedModel.model.id };

        const permissionRequest = permissionModeRequest(s, resolvedModel.provider);
        // Пока реестр не сообщил уровни или старый выбор исчез из свежего каталога,
        // явный effort не отправляем: CLI применит собственный актуальный дефолт.
        const requestEffort = effortLevels.includes(s.effort || '') ? s.effort || '' : '';

        await this._saveChatNow(s);
        await this.prepareWorkdirSend(s);
        modelRequestStarted = true;

        const r = decodeChatEnvelope(await api.post(url, {

          ...(this.workdirProtocol ? {
            workdir: s.workdir, workspaceKey: s.workdirPreview?.workspaceKey,
          } : {}),

          message: withSeed(seed, text),

          model: resolvedModel.id,
          modelRef: s.modelRef,

          effort: requestEffort,

          ...permissionRequest,

          sessionId: s.sessionId,
          context,
          chatKey: id,
          requestTitle,
          sentAt,

          ...(slashCommand ? { slashCommand } : {}),

          ...(atts.length ? { attachments: atts.map((a) => ({ file: a.file, name: a.name })) } : {}),

        }));
        // Сервер вырезал служебный маркер из ответа и вернул готовое трёхсловное имя.
        // Ручное переименование, сделанное во время хода, не перетираем.
        if (requestTitle) {
          applyGeneratedChatTitle(s, r.title, autoTitle);
        }
        // Пустой id не затираем: у оборванного хода («стоп», лимит) его может не быть,
        // а прежняя сессия жива — иначе следующий вопрос уйдёт без --resume и агент
        // не вспомнит ничего из разговора.
        if (r.sessionReset) {
          if (seed && !s.pendingSeed) {
          s.pendingSeed = seed;
        }

          clearSessionContext(s);
          s.sessionResetFailed = false;
        } else {
          if (r.sessionId) {
            s.sessionId = r.sessionId;
          }

          applyContextUsage(s, r);
        }
        // Лента хода переезжает в сообщение (серверная копия полнее: SSE мог что-то не донести),
        // actualModel/effort — чем CLI отработал на самом деле (алиасы он резолвит сам).
        // Плашка note — подтверждение служебной команды без вывода: не ответ агента,
        // ленту шагов и подпись модели ей не приклеиваем.
        if (r.note) {
          s.messages.push({ role: 'note', text: r.reply });
        } else {
          const responseSteps = (r.steps?.length ? r.steps : s.steps) || [];

          applyAssistantFinal(s.messages, r, {
            // Сбой доставки (CLI не достучался до API) — не ответ агента: показываем
            // плашкой ошибки, но с лентой и сессией, чтобы ход можно было продолжить.
            role: r.deliveryFailure ? 'error' : 'assistant',
            text: r.reply || tr('core.corePusto'),
            cost: r.cost,
            steps: responseSteps,
            model: r.model || s.model,
            actualModel: r.actualModel || '',
            effort: Object.hasOwn(r, 'effort') ? (r.effort || '') : requestEffort,
            // Метка остановленного хода: по ней сервер соберёт досье для новой
            // Kimi-сессии, чтобы агент знал, что успел сделать оборванный ход.
            ...(r.stopped ? { stopped: true } : {}),
            // Прерван перезапуском сервера или обрывом CLI: по метке чат предложит продолжить ход.
            ...(r.interruptedBy ? { interruptedBy: r.interruptedBy } : {}),
          });
        }

        s.steps = [];
        // Пользователь не смотрит на этот exact chat на зарегистрированной поверхности —
        // ставим метку «непрочитано» и показываем оповещение.
        this._notifyReply(s, r.reply || tr('core.corePusto'));
      } catch (caught) {
          const e = chatFailure(caught);

        if (e.data?.sessionReset) {
          if (seed && !s.pendingSeed) {
          s.pendingSeed = seed;
        }

          clearSessionContext(s);
          s.sessionResetFailed = false;
        }
        if (e.data?.sessionResetFailed) {
          s.sessionResetFailed = true;
        }
        if (!e.data?.sessionReset) {
          applyContextUsage(s, e.data);
        }

        s.error = e.message;
        // Сетевой обрыв ПОСЛЕ начала model POST — не провал хода: сервер мог принять
        // запрос, агент живёт в его процессе, а ответ доедет через chats/pending.
        // Ошибка до POST (включая stale/CAS и сеть на durable save) однозначна: агент
        // не стартовал. Её показываем как обычную ошибку и не оставляем вечное «думает…».
        if (modelRequestStarted && isConnectionError(caught)) {
          s.offline = true;
        } else {
          s.offline = false;
          // Упавший ход всё равно нёс работу: агент успел прочитать файлы и что-то
          // поправить, и это уже на диске. Раньше лента такого хода пропадала целиком
          // (сервер шлёт при ошибке только текст), и разобраться, докуда он дошёл,
          // было не по чему. Переносим в сообщение то, что доехало по SSE.
          const failedSteps = s.steps?.length ? [...s.steps] : [];

          s.messages.push({
            role: 'error',
            text: e.message,
            ...(failedSteps.length ? { steps: failedSteps } : {}),
          });
          s.steps = [];
        }
        // Ход не дошёл — выжимку возвращаем в ожидание, иначе повтор сообщения ушёл бы
        // в пустую сессию и агент потерял бы всё, что помнил до сжатия.
        if (seed && !s.pendingSeed) {
          s.pendingSeed = seed;
        }
      } finally {
        s.inflight = Math.max(0, (s.inflight || 1) - 1);
        // Ещё есть незакрытые отправки этого чата — ход продолжается, «думает…» не снимаем.
        // Оборванная связь — тоже не повод его снимать: агент работает дальше, а правду о
        // нём вернут SSE (`chat-done`) и сверка активных ходов при восстановлении связи.
        if (!s.inflight && !s.offline && !this.runtimeRuns[s.id]?.active) {
          s.sending = false;
          s.stopping = false;
          s.progressTokens = 0;
            s.progressTokensEstimate = false;
            s.turnStartedAt = 0;
        }

        s.updatedAt = Date.now();
        this._persist();
      }

      return true;
    },

    /**
     * Отправка по протоколу приёма. Реплика уходит в историю вместе с turnId и отметкой
     * «приём не подтверждён» ДО запроса: F5 в любой момент оставляет честный след, по
     * которому окно сверится с сервером. Сам POST короткий — сервер подтверждает приём,
     * итог хода приходит через pending, а повтор тем же turnId исполнителя не будит.
     */
    async _sendTurn(s: ChatSession, {
      text, atts, sentAt, queued, slashCommand, requestTitle,
    }: {
      text: string;
      atts: ChatAttachment[];
      sentAt: number;
      queued: boolean;
      slashCommand: string;
      requestTitle: boolean;
    }) {
      const turnId = newTurnId();
      const seed = this.workdirProtocol ? '' : s.pendingSeed || '';
      // Всё, без чего повтор после F5 не совпал бы с исходной отправкой, лежит у самой
      // реплики до подтверждения приёма и снимается вместе с отметкой доставки.
      const outbox = {
        ...(seed ? { seed } : {}),
        ...(slashCommand ? { slashCommand } : {}),
        ...(requestTitle ? { requestTitle: true } : {}),
      };
      const message = {
        role: 'user',
        text,
        sentAt,
        turnId,
        delivery: 'sending',
        ...(Object.keys(outbox).length ? { outbox } : {}),
        ...(atts.length ? { attachments: atts } : {}),
        ...(queued ? { queued: true } : {}),
      };
      // Выжимка уезжает вместе с репликой: второе окно её уже не возьмёт, а F5 до приёма
      // её не потеряет — повтор отправки возьмёт её из outbox.
      if (seed) {
        s.pendingSeed = '';
      }

      s.messages.push(message);
      s.error = null;
      s.offline = false;
      s.updatedAt = sentAt;
      this._updateCatalogCard(s.id, { optimistic: true });
      this.deliveries[turnId] = deliveryOf(s.id, 'posting', 0);
      // Контекст страницы фиксируется один раз: автоматический повтор несёт тот же.
      outgoing.set(turnId, {
        context: useUiContextStore().capture(router.currentRoute.value).promptContext,
      });

      try {
        // Модель: что показано в селекте, то и считает; пустое значение — модель по
        // умолчанию из реестра. Сохраняется в чат ДО durable save.
        const resolvedModel = await requestModel(s);

        s.model = resolvedModel.id;
        s.modelRef = { provider: resolvedModel.provider.id, model: resolvedModel.model.id };
        Object.assign(outbox, permissionModeRequest(s, resolvedModel.provider));
        message.outbox = outbox;
        await this._saveChatNow(s);
        await this.prepareWorkdirSend(s, message);
      } catch (caught) {
          const e = chatFailure(caught);
        // Реплика не записана или модель не разрешилась — агент точно не стартовал.
        this._refuseTurn(s, message, e);

        return true;
      }

      await this._deliverTurn(s.id, turnId);

      return true;
    },
    /**
     * Тело POST приёма по реплике — и для первой попытки, и для повтора после F5. Текст,
     * выжимка, слэш-команда и вложения берутся у самой реплики, модель и режим — у чата.
     */
    _turnRequest(s: ChatSession, m: ChatMessage) {
      if (m.outbox?.modeSelectionRevoked || (m.outbox?.modeSelection && JSON.stringify(m.outbox.modeSelection)
        !== JSON.stringify(s.modeSelection))) {
        throw new Error(tr('core.chatModeSelectionRevoked'));
      }

      const resolvedModel = useProvidersStore().modelOf(selectedModel(s));

      if (!resolvedModel.provider || !resolvedModel.model) {
        throw new Error(tr('core.coreVybrannayaModelNedostupnaV'));
      }
      // Пока реестр не сообщил уровни или старый выбор исчез из свежего каталога,
      // явный effort не отправляем: CLI применит собственный актуальный дефолт.
      const effortLevels = resolvedModel.model?.efforts || [];
      const context = outgoing.get(m.turnId || '')?.context
        || useUiContextStore().capture(router.currentRoute.value).promptContext;

      return {
        url: (Object.hasOwn(m.outbox || {}, 'taskId') ? m.outbox!.taskId : s.taskId)
          ? `/api/tasks/${Object.hasOwn(m.outbox || {}, 'taskId') ? m.outbox!.taskId : s.taskId}/chat`
          : '/api/chat',
        body: {
          ...(m.outbox?.workspaceKey ? {
            workspaceKey: m.outbox.workspaceKey, workdir: m.outbox.workdir,
          } : {}),
          message: withSeed(m.outbox?.seed || '', m.text || ''),
          model: resolvedModel.id,
          modelRef: { provider: resolvedModel.provider.id, model: resolvedModel.model.id },
          effort: effortLevels.includes(s.effort || '') ? s.effort || '' : '',
          ...permissionModeRequest({
            id: s.id,
            mode: m.outbox?.mode ?? s.mode,
            modeSelection: m.outbox?.mode !== undefined ? m.outbox.modeSelection : s.modeSelection
          },
          resolvedModel.provider),
          sessionId: s.sessionId,
          context,
          chatKey: s.id,
          requestTitle: !!m.outbox?.requestTitle,
          sentAt: m.sentAt,
          turnId: m.turnId,
          ...(m.outbox?.slashCommand ? { slashCommand: m.outbox.slashCommand } : {}),
          ...(m.attachments?.length
            ? { attachments: m.attachments.map((a) => ({ file: a.file, name: a.name })) }
            : {}),
        },
      };
    },
    /**
     * Одна попытка доставить приём хода. Однозначных исходов два: сервер подтвердил приём
     * (в том числе повтор — duplicate) или явно отказал. Обрыв и таймаут неоднозначны:
     * запрос мог дойти, поэтому повторяем ТЕМ ЖЕ turnId — старый POST вслепую не шлём.
     */
    async _deliverTurn(chatId: string, turnId: string) {
      clearTimeout(redeliveryTimers.get(turnId));
      redeliveryTimers.delete(turnId);

      const s = this._find(chatId);
      const m = (s?.messages || []).find((x) => x.role === 'user' && x.turnId === turnId);

      if (!s || !m || m.delivery !== 'sending') {
        this._forgetDelivery(turnId);

        return 'settled';
      }
      if (postingTurns.has(turnId)) {
        return 'posting';
      }

      const attempt = (this.deliveries[turnId]?.attempt || 0) + 1;

      this.deliveries[turnId] = deliveryOf(chatId, 'posting', attempt);

      let request;

      postingTurns.add(turnId);

      try {
        await requestModel(s);

        if (m.delivery !== 'sending') {
          postingTurns.delete(turnId);

          return 'settled';
        }

        request = this._turnRequest(s, m);
      } catch (caught) {
          const e = chatFailure(caught);

        postingTurns.delete(turnId);
        this._refuseTurn(s, m, e);

        return 'refused';
      }

      try {
        const r = decodeChatEnvelope(await api.post(
          request.url, request.body, { timeoutMs: ACCEPT_TIMEOUT_MS },
        ));

        postingTurns.delete(turnId);
        this._markAccepted(s, m, r);

        return 'accepted';
      } catch (caught) {
          const e = chatFailure(caught);

        postingTurns.delete(turnId);

        if (isConnectionError(caught)) {
          this._scheduleRedelivery(chatId, turnId, attempt);

          return 'retrying';
        }

        this._refuseTurn(s, m, e);

        return 'refused';
      }
    },
    /**
     * Сервер подтвердил приём. started — ход пошёл сразу, queued — ждёт очереди чата,
     * running/done — это повтор уже принятого хода (итог придёт или уже лежит в pending).
     */
    _markAccepted(s: ChatSession, m: ChatMessage, r: ChatEnvelope) {
      const state = String(r?.state || '');
      // Ответ на приём и события SSE идут разными соединениями. Если сервер уже сообщил о
      // ходе (старт, конец, итог), отметку доставки сняли они, и живым состоянием дальше
      // управляют события: запоздавший ответ не вернёт «думает…» законченному ходу.
      const observed = m.delivery !== 'sending';

      this._settleTurnMessage(s, m.turnId!);

      if (observed) {
        return;
      }
      if (state === 'queued') {
        m.queued = true;
      } else {
        delete m.queued;
      }
      if (state === 'done') {
        // Ход закончился, пока окно не знало о приёме: ответ ждёт в pending.
        this._collectPending();
      } else {
        s.sending = true;
        // Строку хода начинаем здесь: chat-turn-start сюда ещё не дошёл.
        if (state === 'started') {
          s.progressTokens = 0;
          s.progressTokensEstimate = false;
          s.turnStartedAt = Date.now();
          s.steps = [];
          s.liveContext = 0;
          s.liveContextUsage = null;
          s.liveContextCache = null;
        }
      }

      s.updatedAt = Date.now();
      this._persist();
    },
    /**
     * Сервер явно отказал (или отправка не дошла до записи истории): агент точно не
     * стартовал. Реплика остаётся с ошибкой рядом, выжимка возвращается в ожидание.
     */
    _refuseTurn(s: ChatSession, m: ChatMessage, caught: unknown) {
      const e = chatFailure(caught);
      const seed = m.outbox?.seed || '';

      this._forgetDelivery(m.turnId!);
      delete m.delivery;
      delete m.outbox;
      delete m.queued;

      if (seed && !s.pendingSeed) {
        s.pendingSeed = seed;
      }
      if (e?.data?.sessionReset) {
        clearSessionContext(s);
        s.sessionResetFailed = false;
      }
      if (e?.data?.sessionResetFailed) {
        s.sessionResetFailed = true;
      }

      s.error = e?.message || tr('core.coreServerNePrinyalSoobschenie');
      s.messages.push({ role: 'error', text: s.error || '' });
      s.updatedAt = Date.now();
      this._persist();
    },
    /**
     * Следующая автоматическая попытка того же turnId. Паузы растут до 15 с; когда они
     * кончились, реплика становится «не доставлено» и ждёт кнопки или связи (hello).
     */
    _scheduleRedelivery(chatId: string, turnId: string, attempt: number) {
      const delay = REDELIVERY_DELAYS_MS[attempt - 1];

      if (delay === undefined) {
        this.deliveries[turnId] = deliveryOf(chatId, 'lost', attempt);

        return;
      }

      this.deliveries[turnId] = deliveryOf(chatId, 'retrying', attempt);

      const timer = setTimeout(() => {
        this._deliverTurn(chatId, turnId);
      }, delay);

      unrefTimer(timer);
      redeliveryTimers.set(turnId, timer);
    },
    /**
     * Приём хода подтверждён любым путём (ответ на POST, chat-turn-start, журнал сервера,
     * итог в pending): снимаем с реплики отметку доставки и то, что ждало повтора.
     */
    _settleTurnMessage(s: ChatSession, turnId: string, { finished = false } = {}) {
      this._forgetDelivery(turnId);

      const m = (s?.messages || []).find((x) => x.role === 'user' && x.turnId === turnId);
      // Итог хода (даже отказ из очереди при остановке сервера) снимает и «ждёт очереди».
      const queued = finished && !!m?.queued;

      if (!m?.delivery && !m?.outbox && !queued) {
        return;
      }

      delete m.delivery;
      delete m.outbox;

      if (queued) {
        delete m.queued;
      }

      this._persist();
    },
    /**
     * Забыть доставку в этом окне: таймер повтора, контекст отправки и строку состояния.
     * Отметку `delivery` у самой реплики не трогает — её снимает только подтверждение.
     */
    _forgetDelivery(turnId: string) {
      clearTimeout(redeliveryTimers.get(turnId));
      redeliveryTimers.delete(turnId);
      outgoing.delete(turnId);

      if (this.deliveries[turnId]) {
        delete this.deliveries[turnId];
      }
    },
    /**
     * «Отправить ещё раз» у реплики, приём которой сервер не подтвердил. Тот же turnId:
     * если прежний запрос всё-таки дошёл, сервер узнает его и второго запуска не будет.
     */
    async retryDelivery(chatId: string, turnId: string) {
      const s = this._find(chatId);
      const m = (s?.messages || []).find((x) => x.role === 'user' && x.turnId === turnId);

      if (!m || m.delivery !== 'sending' || postingTurns.has(turnId)) {
        return false;
      }
      if (this.deliveries[turnId]) {
        delete this.deliveries[turnId];
      }

      return (await this._deliverTurn(chatId, turnId)) === 'accepted';
    },
    /**
     * Реплики с неподтверждённым приёмом, которые не отправляет это окно (F5, другое
     * устройство, долгий обрыв): сверяем с журналом сервера. Известный ход — снимаем
     * отметку; неизвестный — «не доставлено» с кнопкой повтора того же turnId.
     */
    async _reconcileDeliveries() {
      if (!this.loaded || this.turnProtocol !== TURN_PROTOCOL) {
        return;
      }

      const runtime = chatLoadRuntimeFor(this);
      const receipts = [...runtime.deliverySeen.entries()];
      const needsHeads = [...runtime.heads.values()].some((head) => head.pendingDelivery
        && !this.isChatMessagesLoaded(head.id) && (!receipts.some(([, entry]) => entry.chatId === head.id)
          || receipts.some(([turnId, entry]) => entry.chatId === head.id && !this.deliveries[turnId]
            && Date.now() - entry.at >= FOREIGN_DELIVERY_GRACE_MS)));

      if (needsHeads) {
        await this._collectPending();
      }

      const open = [];

      for (const s of [...this.sessions, ...(this.archived || [])]) {
        for (const m of s.messages || []) {
          if (m?.role !== 'user' || !m.turnId || m.delivery !== 'sending') {
            continue;
          }
          if (postingTurns.has(m.turnId!) || redeliveryTimers.has(m.turnId)) {
            continue;
          }
          // Ответ уже в переписке — ход точно был принят.
          if ((s.messages || []).some((x) => x.pid === m.turnId)) {
            this._settleTurnMessage(s, m.turnId!);
            continue;
          }

          open.push({ s, m });
        }
      }
      for (let index = 0; index < open.length; index += TURN_STATUS_BATCH) {
        const batch = open.slice(index, index + TURN_STATUS_BATCH);
        let turns;

        try {
          ({ turns } = decodeChatEnvelope(await api.get(
            `/api/chat/turns?ids=${batch.map(({ m }) => m.turnId).join(',')}`,
          )));
        } catch {
          return;
        }

        for (const { s, m } of batch) {
          // За время запроса реплику могли подтвердить или начать повтор.
          if (runtime.disposed || this._find(s.id) !== s || !s.messages.includes(m)
            || m.delivery !== 'sending' || postingTurns.has(m.turnId!)) {
            continue;
          }

          const known = turns?.[m.turnId!];

          if (known?.state === 'accepting') {
            continue;
          }
          if (known) {
            this._settleTurnMessage(s, m.turnId!);
            continue;
          }

          this.deliveries[m.turnId!] = deliveryOf(s.id, 'lost', this.deliveries[m.turnId!]?.attempt || 0);
        }
      }
    },
    /**
     * Связь вернулась: свои повторы доставки уходят сразу, не дожидаясь таймера. Свои —
     * это отправленные из этого окна; чужие «не доставлено» ждут кнопки человека.
     */
    _redeliverNow() {
      for (const [turnId, delivery] of Object.entries(this.deliveries)) {
        const own = outgoing.has(turnId);

        if (delivery.state === 'retrying' || (delivery.state === 'lost' && own)) {
          this._deliverTurn(delivery.chatId, turnId);
        }
      }
    },
    /**
     * Восстановление связи. Порядок существенен: сначала история (за время разрыва мог
     * появиться сам чат), затем pending (ответ кладётся в известный чат и пишется в
     * историю до подтверждения), затем живые ходы и сверка неподтверждённых отправок;
     * свои повторы доставки уходят сразу. Повторный hello во время прохода — ещё проход.
     * Отказ сверки не обрывает проход и получает собственный повтор: живой поток больше
     * не пришлёт hello, а прежний код оставлял историю без сверки до перезагрузки.
     */
    _afterReconnect(): Promise<void> {
      if (!this.loaded) {
        return this.ensure();
      }

      const runtime = chatLoadRuntimeFor(this);

      clearTimeout(runtime.resyncTimer ?? undefined);
      runtime.resyncTimer = null;

      if (reconnectJob) {
        reconnectAgain = true;

        return reconnectJob;
      }

      reconnectJob = (async () => {
        do {
          reconnectAgain = false;

          // Повторный hello сразу после успешной дельты разделяет свежий каталог.
          // После первой загрузки сверка всё равно ловит правки за время её передачи.
          if (Date.now() - runtime.resyncedAt > 2000) {
            try {
              await this._resyncStore();
              runtime.resyncDelay = 0;
            } catch {
              // Уже запрошенный проход сам назначит повтор, если сверка снова откажет.
              if (!reconnectAgain) {
                scheduleReconnectRetry(this, runtime);
              }
            }
          }

          await this._collectPending();
          await this._loadActive();
          await this._reconcileDeliveries();
          this._redeliverNow();
        } while (reconnectAgain);
      })().finally(() => {
        reconnectJob = null;
      });

      return reconnectJob;
    },
  },
});
