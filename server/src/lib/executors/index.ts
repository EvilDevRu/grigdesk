import type {
  ProviderDistribution, ProviderDistributionRequest, ProviderDistributionResult,
} from '../../../../shared/chat/providersContracts.ts';

// Загрузчик исполнителей (LLM-движков) — МОДУЛЬНОЕ подключение:
// один файл в этой папке = один ИИ. Файл экспортирует default-объект контракта:
//   id       — стабильный ключ (на него ссылаются схемы/чаты)
//   name     — человекочитаемое имя ('GPT (Codex)')
//   vendor   — производитель ('OpenAI')
//   color    — фирменный цвет иконки
//   order    — порядок в списках (меньше = выше)
//   install? — команда установки CLI для setup-карточки
//   login?   — отдельная команда авторизации уже установленного CLI; если её нет,
//              карточка использует install как совместимый запасной вариант
//   bin(config)              — какой бинарь пробовать
//   probe(config)            — { ok, version } — установлен ли
//   auth(config, deps)       — { mode, label } — авторизован ли
//   efforts?(config)         — динамическое обнаружение уровней эффорта (или null)
//   modes?(config)           — режимы прав: [{ id, label, hint }] (или null)
//   seedModels()             — стартовый список моделей для models.json
//   catalog?(config)         — полный список моделей, поддерживаемых установленным CLI
//                              (обновляется при смене версии; см. models-registry)
//   catalogLive?             — каталог зависит от rollout/аккаунта, опрашивать каждый кэш-цикл
//   catalogCacheKey?(config) — persisted fingerprint env/policy помимо версии CLI;
//                              сменился → локальный каталог пересобирается после рестарта
//   modelFamily?(model)      — стабильное семейство записи каталога для model policy
//   familyClass?(family)     — класс семейства (reasoning|balanced|cheap) для сверки
//                              рекомендаций шаблонов агентов с политикой профиля.
//                              Не объявлен → сверка для этого ИИ не проводится
//   statusPage?              — URL официальной страницы состояния вендора. Когда лимиты
//                              не пришли по причине на его стороне, GrigDesk читает её сам
//                              (`lib/provider-status.js`, формат Atlassian Statuspage) и
//                              кладёт разобранное состояние в `usage.vendorStatus`;
//                              незнакомый движок страницы даёт `unknown`, и остаётся
//                              одна ссылка. Локальный исполнитель поля не объявляет: его
//                              сбой на внешней странице не виден
//   usage?()                 — состояние лимитов + provider-neutral account resources.
//                              У ручки ресурса (`controls[]`) есть `scope`: по умолчанию
//                              её меняют ТОЛЬКО в плашке настроек, а всплывашка топбара
//                              показывает значение текстом. `scope: 'live'` — операция
//                              над рантаймом (выгрузить модель, использовать сброс
//                              лимита): такую ручку видно и во всплывашке
//   onProviderUsage?         — callback opts разового запуска и hooks живого процесса:
//                              (patch: ProviderUsagePatch) => boolean. Живёт вместе с
//                              процессом, работает между ходами; не привязан к runId.
//   usageActions?            — явная Map-подобная таблица разрешённых действий ресурсов
//   studio3d?                — исполнитель раздела «3D» (тип 3d): действия, цены,
//                              заказы; см. lib/studio3d/provider.ts
//   mcpStatus?(config)       — состояние MCP-серверов этого CLI для его плашки:
//                              { state: 'ok'|'error', error?, note?, emptyText?, groups?, servers:
//                              [{ name, target, scope: 'user'|'project'|'account',
//                              state: 'ok'|'failed'|'needs-auth'|'configured'|'disabled'|
//                              'remote'|'unknown', detail, hint? }] }. groups переименовывает
//                              scope для конкретного CLI. Метод ЛЕНИВЫЙ: его зовёт только
//                              `GET /api/providers/:id/mcp`, потому что живой health-check
//                              может стоить секунд. emptyText задаёт подпись пустого списка.
//                              Не объявлен — UI скрывает блок и не запрашивает список
//   updateCmd?               — команда обновления CLI (кнопка «Обновить» в настройках)
//   settings?                — СВОИ настройки исполнителя для его плашки в
//                              «Настройках → Исполнители»: [{ id, kind, label, hint?,
//                              value, disabled?, note?, min?, max?, step?, confirm? }]
//                              ЛИБО
//                              async-функция (config) → такой же массив — для деклараций,
//                              зависящих от окружения исполнителя. kind: 'toggle' |
//                              'text' | 'number' | 'range' (ползунок, обязаны min/max/step;
//                              значение приводится к числу, как у 'number'). Ручки у разных
//                              ИИ разные, поэтому список объявляет сам executor, а UI только
//                              рисует его по kind. `disabled: true` + `note` — ручка
//                              объявлена, но ещё не подключена к ходу (тумблер показан и
//                              не работает). `confirm.on/off` — направленное подтверждение
//                              `{ text, label?, danger? }`; сервер принимает такую смену
//                              только с точным `confirmed: true`.
//   credentials?             — ключи доступа, которые человек задаёт окном «Ключи доступа»
//                              в карточке исполнителя: [{ env, kind, label, hint?,
//                              options? }] либо async-функция (config) → такой же массив.
//                              env — имя переменной корневого .env (A-Z, 0-9, _);
//                              kind: 'secret' (значение наружу не отдаётся, видны только
//                              «задан» и хвост) | 'choice' (options: [{ value, label }]).
//                              Сервер пишет только объявленные имена общим писателем
//                              lib/envFile.ts и сразу переносит их в process.env, поэтому
//                              адаптер продолжает читать ключ из окружения без перезапуска
//   directSshPolicy?         — как адаптер обеспечивает запрет прямого SSH: объект
//                              либо `(config) => object`, где enforcement — один из
//                              command-hook|command-broker|network-sandbox|fail-closed|
//                              unsupported, note? — честная режимная граница для UI.
//                              Не объявлен или сломан → unsupported.
//   workdir?                 — { switch: 'resume'|'reseed', roots: 'multi'|'single' }
//                              либо `(config) => capability`, если возможности зависят
//                              от режима запуска. Нет/сломана → перенос не обещается.
//   validateWorkdir?         — чистая проверка cwd/extraDirs до переноса и запуска:
//                              { error?, extraDirs, rejected?: [{ path, reason }] }.
//                              Признак уезжает в `/api/providers`, чтобы UI называл
//                              поддерживающих исполнителей без списка вендоров в клиенте.
//   autoCompactEnv?          — имя переменной окружения, которой CLI задаётся ПОРОГ
//                              автокомпакта в токенах. Есть → GrigDesk подставляет туда
//                              значение из «Настроек → Запуски». Нет → у этого CLI
//                              может быть свой transport через opts.compactWindow.
//   chatAutoCompact?         — адаптер применяет opts.compactWindow своим transport.
//                              Вместе с autoCompactEnv объявляет поддержку порога UI.
//   session?                 — умеет ли исполнитель ЖИТЬ между ходами:
//                              { mode: 'persistent'|'per-turn', unsolicited: boolean,
//                                restartOn?: string[], open(spec) -> handle }.
//                              Не объявлен → процесс поднимается на каждый ход, как раньше.
//                              `mode: 'persistent'` означает, что handle обслуживает много
//                              ходов подряд: handle.send({message, onStep, onProgress})
//                              возвращает то же, что run(), handle.interrupt() прерывает
//                              ХОД (не сессию), handle.close() гасит процесс.
//                              `unsolicited: true` — исполнитель может выдать ход БЕЗ
//                              запроса (у claude так отчитываются фоновые задачи и
//                              субагенты); такой ход уезжает в hooks.onBackground и дальше
//                              в историю чата, а не в ответ HTTP.
//                              `restartOn` — поля spec, которые задаются при запуске
//                              процесса и потому требуют переоткрытия сессии (модель,
//                              усилие, режим прав, cwd, дополнительные рабочие корни).
//                              `limitExempt: true` исключает процессы из потолка пула
//                              и вытеснения по числу сессий, сохраняя явное закрытие.
//                              Владелец времени жизни — lib/chat/liveSessions.ts.
//   compaction?              — как сжимать контекст по кнопке на кольце:
//                              { kind: 'native', message } — CLI понимает слэш-команду
//                              и в неинтерактивном режиме, сессия сохраняется;
//                              { kind: 'summary' } — выжимка текстом для новой сессии.
//                              При preferNativeCompact адаптер может подтвердить нативное
//                              сжатие текущей сессии через nativeCompact в результате.
//                              Поле не объявлено = 'summary' (безопасный дефолт).
//   commands?(config)        — команды CLI/навыки для меню чата:
//                              [{ cmd, desc, run, kind?, hint?, args?, userMessage? }]. cmd — '/name'
//                              либо нативное '$name' Codex, без аргументов;
//                              desc — однострочное описание
//                              (сервер режет до 120); run: 'prompt' — исполняется отправкой
//                              текста ходом (доказано гейтом исполняемости), 'none' — только
//                              информационный показ (в GrigDesk не исполняется, живёт в TUI),
//                              тогда hint — короткая пометка («только в TUI»);
//                              kind: 'skill' — обычный ход с контекстом и вложениями даже
//                              при /имени; раскрытие инструкций выполняет runtime;
//                              userMessage: true — директива адаптера в исходной реплике,
//                              также без признака служебного хода slashCommand;
//                              args: true — обязательный аргумент: команда вставляется
//                              в композер, а не отправляется. Не объявлен → нет секции в меню.
//   run(opts)                — выполнить сообщение → { reply, sessionId, contextTokens,
//                              contextWindow?, contextMetric?, contextIsEstimate?, cost,
//                              contextCache? }. contextCache — метрики КОНКРЕТНОГО
//                              последнего обращения к модели:
//                              { scope:'request', status:'reported'|'unavailable'|
//                              'not-applicable', readTokens?, writeTokens?, uncachedTokens? }.
//                              Числа — только известные неотрицательные целые; отсутствие
//                              поля не приравнивается к нулю.
//                              opts.extraDirs — дополнительные корни проекта/задачи и вложений
//                              opts.attachmentsDir — каталог вложений чата: адаптер может заранее
//                              открыть его агенту только на чтение — картинку из уточнения
//                              посреди хода агент откроет по пути без вопроса человеку
//                              opts.pluginDocsDirs — каталоги документации включённых
//                              плагинов: подсказка хода называет их оглавления, адаптер
//                              может так же заранее открыть их только на чтение
//                              opts.workspaceAccess — строгие readable/writable roots для
//                              adapter-ов с capability scopedWorkspace; сеть и temp roots
//                              задаются там же и не выводятся из cwd
//                              opts.workTools — server-owned структурные инструменты; adapter
//                              передаёт только их descriptors/invoke, без внешних MCP
//                              opts.providerSettings — выбор из настроек этого исполнителя
//                              opts.compactWindow — порог автокомпакта из общих настроек
//                              opts.onStep — колбэк нейтральных шагов хода:
//                              start/think/text/tool/res/note. Каждый executor сам
//                              разбирает свой CLI-поток и показывает только
//                              опубликованное provider-ом резюме рассуждений.
//   untrustedInput?          — capability отдельного model-only transport для текста
//                              и изображений, пришедших извне:
//                              { text, images, maxImages, mediaTypes }.
//   runUntrusted?(opts)      — одноразовый ход без coding tools, cwd, project rules,
//                              MCP, сессии и файловых путей. Изображения приходят как
//                              [{ mediaType, data: base64 }]. Обычный run() НЕ является
//                              fallback: permission mode не изолирует prompt injection.
//                              opts.timeoutMs — срок хода; без него исполнитель берёт
//                              свой (пять минут), и длинный сценарий в него не влезает.
//   scopedWorkspace?         — boolean либо async (config) => boolean: adapter и текущая
//                              версия CLI действительно разводят readable/writable roots;
//                              одного permission mode для этой capability недостаточно.
// Карточка установки может не иметь run(): такой адаптер виден в настройках, но не
// попадает в runtime-реестр и потому физически не может получить ход чата. Это нужно
// для поэтапного подключения нового CLI: сначала обычная установка/авторизация, затем
// отдельным изменением transport и модели.
// Папка сканируется при старте: новый исполнитель = новый файл, код ядра не трогаем.
import type { ChatSpeed, ChatSpeedCapability } from '../../../../shared/chat/chatSpeed.ts';
import type { CommandOptions } from '../chat/commandCatalog.ts';
import path from 'node:path';
import { accessProfileAdapter } from '../accessProfiles/adapter.ts';
import type { AccessCapability } from '../accessProfiles/types.ts';
import type { BrowserCredentialCapability } from '../executorCredentials.ts';

import type { WorkdirCapability } from '../../../../shared/chat/chatWorkdir.ts';
import type { WorkdirValidator } from '../chat/workdir.ts';

import type { GrigDeskConfig } from '../../config.ts';
import type {
  InTurnAssistantEvent,
  InTurnCapability,
  InTurnPort,
  InTurnReceiptEvent,
  InTurnUnavailableReason,
} from '../../../../shared/chat/chatInTurnContracts.ts';
import type { ProviderUsagePatch } from '../providerUsage.ts';
import type {
  ProviderTurnTokens, ProviderUsagePresentation,
} from '../../../../shared/chat/providersContracts.ts';
import type { ChatStep } from '../chat/streamSteps.ts';
import type { ChatRunMetadata } from '../../../../shared/chat/chatRun.ts';
import type {
  TurnFailureRule,
  TurnFailureSignal,
  TurnRecovery,
} from '../chat/turnFailures.ts';
import type {
  NativeSettingsCapability,
  PreparedNativeSettings,
  PreparedExecutorRuntime,
} from '../executorSettings/types.ts';
import type { Studio3dProvider } from '../studio3d/provider.ts';
import type { ExternalCliDefinition } from '../providerInstall/inventoryTypes.ts';

import type { MediaAccess, MediaPort } from './work-tools/media.ts';
import { createWorkToolRegistry } from './work-tools/index.ts';
import { createExecutorVisionInvoke } from './work-tools/vision.ts';
import type { VisionExecutorResolver, VisionInvoke } from './work-tools/vision.ts';

export {
  withBrowserToolPolicy, withHelpToolPolicy, withReadToolPolicy,
} from './work-tools/index.ts';

import { executorLoaders, type ExecutorLoader } from './registryTable.ts';
import { externalCliAdapter } from '../providerInstall/externalCliAdapter.ts';
import { normalizeExecutorType } from '../../../../shared/chat/executorTypes.ts';

// Ответ проверки установки: найден ли бинарь и какую версию он назвал сам.
export interface ExecutorProbe {
  ok: boolean;
  requirement?: 'linux-bwrap';
  version: string | null;
  code?: string;
  error?: string;
  buildId?: string;
  runtimeVersion?: string;
  packageId?: string;
  binaryVersion?: string;
  pendingJobId?: string;
}

export type ExecutorDistributionProbe = Partial<ExecutorProbe> & { ok: boolean };

// Ответ проверки авторизации: способ входа, подпись для карточки и готовность к ходу.
export interface ExecutorAuth {
  mode: string;
  label: string;
  available: boolean;
}

// Общая часть запуска: её используют и чат, и арбитр. Дополнительные каналы
// взаимодействия описывает вызывающая подсистема, а не имя конкретного провайдера.
export interface ExecutorRunInput extends CommandOptions {
  systemInstructions?: string;
  userMessage?: string;
  config: Partial<GrigDeskConfig>;
  message?: string;
  model?: string;
  cwd?: string;
  extraDirs?: readonly string[];
  pluginDocsDirs?: readonly string[];
  effort?: string;
  sessionId?: string | null;
  permissionMode?: string;
  modeSelection?: import('../../../../shared/chat/chatPermissionModes.ts').ChatModeSelection;
  runtimeProfileFingerprint?: string;
  signal?: AbortSignal;
  nativeSettings?: PreparedNativeSettings;
  preparedRuntime?: PreparedExecutorRuntime;
  nativeSettingsFingerprint?: string;
  env?: NodeJS.ProcessEnv;
  onProviderUsage?: (patch: ProviderUsagePatch) => boolean;
  onProgress?: (tokens: number, info?: Record<string, unknown>) => void;
  onStep?: (step: ChatStep) => void;
  onSessionCreated?: (sessionId: string) => void | Promise<void>;
  // Только модель, названная основным исполнителем; fallback сюда не передаётся.
  onRunMetadata?: (metadata: ChatRunMetadata) => void;
  // Канал ввода в активный ход: адаптер отдаёт порт, когда транспорт действительно готов,
  // сообщает о смене готовности и о позднем подтверждении потребления.
  onInTurnReady?: (port: InTurnPort) => void;
  onInTurnAvailability?: (status: { available: boolean; reason?: InTurnUnavailableReason }) => void;
  onInTurnReceipt?: (event: InTurnReceiptEvent) => void | Promise<void>;
  // Видимый ответ агента: адаптер даёт id и текст, сервер назначает sequence и revision.
  onAssistantMessage?: (event: InTurnAssistantEvent) => void | Promise<void>;
  [field: string]: unknown;
}

// Лента уже приведена адаптером к общему виду. Текст модели и данные кэша остаются
// недоверенными до разбора потребителем; дополнительные метрики не теряются.
//
// `deliveryFailure` без явного `turnRecovery` автоматику НЕ включает: адаптер обязан
// подтвердить, что попытка принята в сохранённый разговор, окончательно завершена и
// разговор можно продолжить. `turnRecovery.madeProgress` — признак работы текущей
// попытки, и он никогда не выводится из ленты UI или общего счётчика шагов.
export interface ExecutorRunResult {
  nativeCompact?: boolean;
  reply?: unknown;
  sessionId?: string | null;
  steps?: ChatStep[];
  contextCache?: unknown;
  emptyRun?: boolean;
  subtype?: unknown;
  note?: boolean;
  deliveryFailure?: boolean;
  turnFailure?: TurnFailureSignal;
  turnRecovery?: TurnRecovery;
  turnTokens?: ProviderTurnTokens;
  [field: string]: unknown;
}

export interface ExecutorSessionBinding {
  legacySecurityProfiles?: (
    config: unknown,
    providerSettings?: Record<string, unknown>,
    preparedRuntime?: PreparedExecutorRuntime,
  ) => readonly string[] | Promise<readonly string[]>;
  authProfileId: (
    config: unknown,
    providerSettings?: Record<string, unknown>,
  ) => string | Promise<string>;
  securityProfile: (
    config: unknown,
    providerSettings?: Record<string, unknown>,
    preparedRuntime?: PreparedExecutorRuntime,
  ) => string | Promise<string>;
}

// Контракт адаптера исполнителя — ровно то, что перечислено в шапке файла. Обязательны
// только идентичность, бинарь и две проверки установки; всё остальное объявляет сам
// адаптер, и ядро спрашивает наличие метода, а не вендора.
export interface ProviderInstallCommand {
  executable: string;
  args: string[];
  command: string;
  fallbackCommand: string;
  npmBinding?: {
    packageId: string;
    binName: string;
    configKey: string;
    envKey: string;
  };
}

export interface ProviderInstallation {
  install: ProviderInstallCommand;
  update: ProviderInstallCommand | null;
  loginCommand: string;
  nativeBinDirs?: string[];
  // Ручная установка подходит и при отсутствии внешнего npm.
  manualInstallCommand?: string;
  // Аргументы входа объявлены списком: shell-строка loginCommand не разбирается.
  loginArgs?: string[];
}

export interface ProviderInstallationContext {
  npm: string | null;
}

export interface PermissionModeContext {
  mode: string;
  modeSelection?: unknown;
  provider: string;
  chatId: string;
  cwd: string;
  extraDirs: readonly string[];
  workspaceAccess?: unknown;
  providerSettings?: unknown;
  settingsRevision?: unknown;
  workToolPolicy?: import('../../../../shared/chat/chatPermissionModes.ts').WorkToolPolicy;
}

export interface ExecutorAdapter {
  acceptsSystemInstructions?: boolean;
  writeAdditionalFolders?: (settings: Record<string, unknown>) => boolean;
  chatAccess?: (input: { cwd: string; model: string; settings?: Record<string, unknown> }) =>
    Promise<import('../../../../shared/chat/chatAccess.ts').ExecutorChatAccess>;
  catalogAccessScope?: (config: unknown) => string | Promise<string>;
  accessProfiles?: AccessCapability;
  chatSpeed?: ChatSpeedCapability & {
    apply(settings: Record<string, unknown>, speed: ChatSpeed): Record<string, unknown>;
  };
  defaultPermissionMode?: string;
  permissionModeSelectionPolicy?: 'preserve-explicit';
  permissionModesRequiringExplicitSelection?: readonly string[];
  // Поддержка адресного черновика для звукового плагина в чате. Это не
  // подтверждение установки плагина или наличия квоты конкретного аккаунта.
  soundDraft?: boolean;
  mediaAccess?: (config: unknown) => MediaAccess | undefined;
  workToolPolicy?: (mode: string) =>
    import('../../../../shared/chat/chatPermissionModes.ts').WorkToolPolicy | undefined;
  runtimeProfileFingerprint?: (preparedRuntime: PreparedExecutorRuntime) => string;
  externalCli?: (config: unknown, home: string) => ExternalCliDefinition | null;
  usagePresentation?: ProviderUsagePresentation;
  usageRequiresRuntime?: boolean;
  installation?: (config: unknown, context?: ProviderInstallationContext) => ProviderInstallation;
  studio3d?: Studio3dProvider;
  type?: string;
  kind?: string;
  id: string;
  name?: string;
  vendor?: string;
  color?: string;
  order?: number;
  install?: string;
  login?: string;
  // Сборку, входящую в GrigDesk, описывает адаптер; probe передаётся, чтобы причина отказа
  // проверки версии тоже дошла до карточки. problem — текст и команда исправления.
  distribution?: (
    config: unknown, probe?: ExecutorDistributionProbe,
  ) => Omit<ProviderDistribution, 'ready'> & {
    kind: 'embedded' | 'binary';
    managed: boolean;
    label: string;
    authHint?: string;
    buildId?: string;
    runtimeVersion?: string;
    canInstall?: boolean;
    packageId?: string;
    binaryVersion?: string;
    error?: string;
    problem?: { message: string; command?: string };
  } | null;
  distributionInstallGroup?: string;
  prepareDistribution?: (config: unknown,
    request: ProviderDistributionRequest,
    environment: import('../providerInstall/distributionPlan.ts').DistributionEnvironment)
    => Promise<import('../providerInstall/distributionPlan.ts').DistributionPlan>;
  distributionActions?: (config: unknown) => Promise<Pick<ProviderDistribution,
    'canUninstall' | 'canRollback' | 'rollbackVersion' | 'rollbackTag' | 'packageUnavailable'>>;
  refreshDistribution?: (config: unknown, signal?: AbortSignal, force?: boolean) => Promise<void>;
  installDistribution?: (plan: import('../providerInstall/distributionPlan.ts').DistributionPlan,
    signal: AbortSignal, progress: import('../providerInstall/distributionPlan.ts').DistributionProgress)
    => Promise<ProviderDistributionResult>;
  statusPage?: string;
  updateCmd?: readonly string[];
  catalogLive?: boolean;
  // При холодном старте разрешён снимок текущего доступа или явная стартовая модель.
  catalogInBackground?: boolean;
  catalogOmissionGraceMs?: number;
  autoCompactEnv?: string;
  chatAutoCompact?: boolean;
  scheduledTurnsEnabled?: (settings: Record<string, unknown>) => boolean;
  // Вендорные коды и статусы сбоя хода объявляет сам адаптер; ядро читает таблицу
  // и не ветвится по id исполнителя. Нет поля — работают только общие признаки.
  turnFailureRules?: readonly TurnFailureRule[];
  retryContract?: string;
  scopedWorkspace?: boolean | ((config: unknown) => unknown);
  workdir?: WorkdirCapability | ((config: unknown) => unknown);
  validateWorkdir?: WorkdirValidator;
  // Каталоги, куда исполнитель сам сохраняет картинки вне рабочей папки (генерация).
  // Маршрут картинок чата читает из них растр так же строго, как из рабочей папки.
  imageRoots?: (config: unknown) => string[];
  directSshPolicy?: unknown;
  settings?: unknown;
  credentials?: unknown;
  credentialConnection?: boolean;
  browserCredentials?: BrowserCredentialCapability;
  nativeSettings?: NativeSettingsCapability;
  prepareRuntime?: (
    config: unknown,
    options: { signal: AbortSignal; permissionModeContext?: PermissionModeContext },
  ) => Promise<PreparedExecutorRuntime>;
  sessionBinding?: ExecutorSessionBinding;
  session?: Record<string, unknown>;
  compaction?: Record<string, unknown>;
  usageActions?: Record<string, (input: Record<string, unknown>) => Promise<unknown>>;
  untrustedInput?: {
    text?: boolean;
    images?: boolean;
    maxImages?: number;
    mediaTypes?: readonly string[];
  };
  // Старые ленты адаптера содержат текстовые дельты без id вместо готовых блоков.
  // Окно склеивает только такие соседние шаги, сохраняя новые блоки с id отдельно.
  legacyTextStepDeltas?: boolean;
  // Подробный контракт канала ввода в активный ход; отсутствие поля — честное «не умею».
  inTurnInput?: InTurnCapability;
  bin: (config: unknown) => unknown;
  probe: (config: unknown) => Promise<ExecutorProbe> | ExecutorProbe;
  auth: (config: unknown, deps?: unknown) => Promise<ExecutorAuth> | ExecutorAuth;
  latestVersion?: (config: unknown) => unknown;
  efforts?: (config: unknown) => unknown;
  // Краткие русские объяснения уровней; состав доступных ступеней задаёт каталог модели.
  effortHints?: Record<string, string>;
  modes?: (config: unknown) => unknown;
  normalizePermissionMode?: (value: unknown) =>
    { ok: true; mode: string } | { ok: false; message: string };
  seedModels?: () => unknown[];
  catalog?: (config: unknown) => unknown;
  catalogCacheKey?: (config: unknown) => unknown;
  discoverModels?: (config: unknown) => unknown;
  modelFamily?: (model: unknown) => unknown;
  // Третий аргумент — свежий discovery до fallback на сохранённые ступени.
  // null/undefined не подтверждает поддержку CLI; custom обходит фильтр.
  modelEfforts?: (
    model: unknown,
    efforts: string[],
    discoveredEfforts?: readonly string[] | null,
  ) => unknown;
  familyClass?: (family: unknown) => unknown;
  usage?: (...args: never[]) => unknown;
  mcpStatus?: (config: unknown, deps?: unknown) => unknown;
  commands?: (config: unknown) => unknown;
  run?: (input: ExecutorRunInput) => Promise<ExecutorRunResult>;
  runUntrusted?: (...args: never[]) => unknown;
  [field: string]: unknown;
}

/**
 * Все рабочие порты принимаются и передаются registry явно, включая чтение справки
 * и разбор изображения. Аргументы модели не назначают проект, чат, живую сессию,
 * провайдера vision или scope SSH/БД/browser.
 */
export function createWorkTools({
  projectId = null,
  chatKey = '',
  permissionMode = '',
  invoke,
  pluginEnabled,
  dbInvoke,
  workToolPolicy,
  browserOwner,
  browserInvoke,
  helpInvoke,
  visionProvider,
  visionRoots,
  resolveVisionModel,
  visionConfig,
  visionProviderSettings,
  visionInvoke,
  visionExecutorResolver,
  visionTimeoutMs,
  media,
}: Record<string, unknown> = {}) {
  const visionSettings = visionProviderSettings as (() => Record<string, unknown>) | undefined;
  const invokeVision = (visionInvoke as VisionInvoke | undefined)
    ?? createExecutorVisionInvoke({
      executorResolver: (visionExecutorResolver as VisionExecutorResolver | undefined)
        ?? getExecutor as unknown as VisionExecutorResolver,
      config: visionConfig,
      providerSettings: visionSettings,
    });

  return createWorkToolRegistry({
    projectId,
    chatKey,
    permissionMode,
    invoke,
    pluginEnabled,
    dbInvoke,
    browserOwner,
    browserInvoke,
    helpInvoke,
    visionProvider,
    visionRoots,
    resolveVisionModel,
    visionInvoke: invokeVision,
    visionTimeoutMs,
    media: media as MediaPort | undefined,
    workToolPolicy: workToolPolicy as import('../../../../shared/chat/chatPermissionModes.ts').WorkToolPolicy,
  });
}

export const workTools = createWorkTools;

let loadedAdapters: Map<string, ExecutorAdapter> | null = null; // Map id → provider adapter
let loadedExecutors: Map<string, ExecutorAdapter> | null = null; // Map id → adapter с run()

/**
 * Все карточки CLI для «Настройки → Исполнители». Адаптер без run() остаётся
 * setup-only: probe/auth/update работают, а выбрать его модель и запустить чат нельзя.
 */
export async function getProviderAdapters(): Promise<Map<string, ExecutorAdapter>> {
  if (loadedAdapters) return loadedAdapters;
  const map = new Map<string, ExecutorAdapter>();
  const seenNames = new Set<string>();

  for (const loader of executorLoaders()) {
    // Таблица исходников проверяет дубли имён; собранная проверяет это в генераторе.
    // Повторная сверка здесь не даёт незамеченной паре .js/.ts из ручной правки.
    if (seenNames.has(loader.name)) {
      throw new Error(`Исполнитель ${loader.name} объявлен дважды: убери лишний файл в `
        + path.dirname(loader.file));
    }

    seenNames.add(loader.name);

    const adapter = await loadExecutorAdapter(loader);

    if (adapter) {
      map.set(adapter.id, adapter);
    }
  }
  loadedAdapters = new Map(
    [...map.entries()].sort((a, b) => (a[1].order || 99) - (b[1].order || 99)),
  );
  return loadedAdapters;
}

/**
 * Проверяет адаптер перед добавлением в серверный реестр.
 * Для каждого исполнителя применяет общий выбор CLI и профиля доступа.
 */
async function loadExecutorAdapter(loader: ExecutorLoader): Promise<ExecutorAdapter | null> {
  const adapter = (await loader.load()).default as ExecutorAdapter | undefined;

  if (!adapter?.id || typeof adapter.probe !== 'function' || typeof adapter.auth !== 'function') {
    return null;
  }

  return accessProfileAdapter(externalCliAdapter(adapter));
}

/**
 * Только реально подключённые исполнители. Setup-only карточки намеренно отфильтрованы:
 * наличие CLI на машине не означает, что GrigDesk уже умеет безопасно передать ему ход.
 */
export async function getExecutors(): Promise<Map<string, ExecutorAdapter>> {
  if (loadedExecutors) {
    return loadedExecutors;
  }

  loadedExecutors = new Map(
    [...(await getProviderAdapters()).entries()].filter(([, adapter]) => isChatExecutor(adapter)),
  );

  return loadedExecutors;
}

/**
 * Чатовый transport допускается только у универсального исполнителя.
 * Объявленный run узкого адаптера не открывает модели и запуск чата.
 */
export function isChatExecutor(adapter: { type?: unknown; run?: unknown }): boolean {
  return typeof adapter.run === 'function' && normalizeExecutorType(adapter.type) === 'universal';
}

/**
 * Один исполнитель по id (null — нет такого).
 */
export async function getExecutor(id: string): Promise<ExecutorAdapter | null> {
  return (await getExecutors()).get(id) || null;
}

/** Capability может зависеть от версии установленного CLI и всегда проверяется fail-closed. */
export async function supportsScopedWorkspace(
  executor: ExecutorAdapter | null | undefined,
  config: unknown,
): Promise<boolean> {
  if (!executor || typeof executor.run !== 'function') return false;
  try {
    const declared = typeof executor.scopedWorkspace === 'function'
      ? await executor.scopedWorkspace(config)
      : executor.scopedWorkspace;
    return declared === true;
  } catch {
    return false;
  }
}
