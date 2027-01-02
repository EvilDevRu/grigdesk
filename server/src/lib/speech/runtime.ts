import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
} from 'node:fs';
import path from 'node:path';

import { ingestRecording, readIngestJob, startIngestJob } from '../media/ingest.ts';
import { preflightAsync, probeMediaTools } from '../media/preflight.ts';
import {
  CUDA_STATES,
  probeSpeechModelCache,
  residentUnavailable,
  runCudaCanary,
} from './capabilities.ts';
import type { CudaState } from './capabilities.ts';
import {
  speechRegistry,
  whisperDescription,
  normalizeFileSpeech,
  type DriverOptions,
  type FileSpeech,
  type SpeechDriver,
  type SpeechScenario,
} from './driverCatalog.ts';
import {
  driverStatus,
  localCapability,
  type SpeechReadiness,
} from './driverStatus.ts';
import {
  isCudaRuntimeFailure,
  speechModelMissing,
  speechStreamBusy,
  speechUnavailable,
  speechWarmupBusy,
} from './errors.ts';
import type { SpeechOptions } from './options.ts';
import { pythonEnv } from './transport.ts';
import { createSpeechStreamSession } from './stream.ts';
import type { SpeechStreamSession, StreamEvent } from './stream.ts';
import {
  createWarmupProcess,
  speechOptionsRevision,
} from './warmup.ts';
import type { WarmupController } from './warmup.ts';
import type { ModelJobManager } from './modelJobs.ts';

export type { LocalCapability, SpeechReadiness } from './driverStatus.ts';

// Запись живого прогрева: процесс, его параметры и срок годности.
interface WarmupRecord {
  warmupId: string;
  state: string;
  expiresAt: number;
  optionsRevision: string;
  requestedSpeech: SpeechOptions;
  executionSpeech: SpeechOptions;
  identity: unknown;
  controller: WarmupController;
  timer: { unref?: () => void } | null;
}

// Запись живого потока диктовки: слот, его сессия и буфер событий до подписки.
interface StreamRecord {
  streamId: string;
  clientSessionId: string | null;
  state: string;
  optionsRevision: string;
  onEvent: ((event: unknown) => void) | null;
  signal: AbortSignal | null;
  abortHandler: (() => void) | null;
  workDir: string | null;
  session: SpeechStreamSession | null;
  sessionListener: ((event: StreamEvent) => void) | null;
  bufferedEvents: StreamEvent[];
  bufferingEvents: boolean;
  execution: Record<string, unknown> | null;
  cancelPromise: Promise<boolean> | null;
  deathPromise: Promise<boolean> | null;
  released: boolean;
}

// Подменяемые в тестах зависимости runtime.
type RuntimeDeps = Record<string, any>;

function abortError(): Error {
  const error = new Error('Распознавание отменено');
  error.name = 'AbortError';
  return error;
}

function awaitWithSignal<Value>(
  promise: Promise<Value> | Value,
  signal: AbortSignal | null | undefined,
): Promise<Value> {
  if (!signal) return Promise.resolve(promise);
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<Value>((resolve, reject) => {
    const abort = () => {
      cleanup();
      reject(abortError());
    };
    const cleanup = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
}

function isResolvedOptions(value: unknown): boolean {
  const source = value as Record<string, unknown> | null;
  return Boolean(source
    && typeof source === 'object'
    && source.model
    && (source.language || source.lang)
    && source.device
    && source.computeType
    && Number.isInteger(source.beamSize));
}

function assertLocalReady(readiness: SpeechReadiness, modelId: string): void {
  if (!readiness.environmentReady) {
    const failed = readiness.environmentChecks.find((check) => !check.ok);
    throw speechUnavailable(
      `Локальное распознавание недоступно: ${failed?.name || 'media runtime не готов'}`,
    );
  }
  const selected = readiness.models.find((model) => model.modelId === modelId);
  if (!selected?.cached) {
    throw speechModelMissing(`Локальная модель ${modelId} не найдена в кэше`);
  }
}

function normalizeCuda(
  value: { state?: unknown; reason?: unknown; device?: unknown } | null,
): CudaState {
  if (!value || !CUDA_STATES.includes(String(value.state))) {
    return Object.freeze({ state: 'probe_failed', reason: 'CUDA probe вернул некорректный ответ' });
  }
  return Object.freeze({
    state: String(value.state),
    reason: value.reason ? String(value.reason) : null,
    ...(value.device != null ? { device: value.device } : {}),
  });
}

const EMPTY_LOCAL = Object.freeze({
  ready: false,
  reason: 'Диагностика локальной речи ещё не завершена',
  checks: Object.freeze([]),
});

/** Единый runtime для локальной диктовки и detached video jobs. */
export class SpeechRuntime {
  private readonly windowsWhisper?: import('./windowsWhisper.ts').WindowsWhisper;

  readonly mediaDir: string;

  readonly jobsDir: string;

  readonly mediaHfDir: string;

  readonly pythonPath: string;

  readonly transcribePath: string | undefined;

  readonly baseEnv: NodeJS.ProcessEnv;

  settings: Record<string, unknown>;

  lastDictionaryMeasure: Record<string, unknown> | null;

  readonly warmupTtlMs: number;

  readonly maxWarmups: number;

  readonly maxStreams: number;

  readonly autoCudaProbeTimeoutMs: number;

  readonly deps: RuntimeDeps;

  private pendingWarmups: number;

  private diagnosticGeneration: number;

  private readonly readinessCache = new Map<string, SpeechReadiness>();

  private readonly readinessSnapshot = new Map<string, SpeechReadiness>();

  private readonly readinessInflight = new Map<string, {
    generation: number;
    promise: Promise<SpeechReadiness>;
  }>();

  private readonly abort = new AbortController();

  private readonly fileRequests = new Set<Promise<Record<string, unknown>>>();

  private capabilitiesCache: { generation: number; value: Record<string, unknown> } | null;

  private capabilitiesSnapshot: Record<string, unknown> | null;

  private capabilitiesInflight:
  { generation: number; promise: Promise<Record<string, unknown>> } | null;

  private cudaDecisionCache: { generation: number; value: CudaState } | null;

  private cudaDecisionInflight: { generation: number; promise: Promise<CudaState> } | null;

  private warmups: Map<string, WarmupRecord>;

  private streams: Map<string, StreamRecord>;

  modelJobs: ModelJobManager | null;

  private closed: boolean;

  private maintenance = false;

  private transcriptions = 0;

  constructor({
    windowsWhisper,
    mediaDir,
    jobsDir = path.join(mediaDir, 'jobs'),
    mediaHfDir = process.env.GRIGDESK_MEDIA_HF_DIR || path.join(path.dirname(mediaDir), 'hf'),
    pythonPath = process.env.GRIGDESK_MEDIA_PYTHON || '',
    transcribePath = process.env.GRIGDESK_TRANSCRIBE_PY || undefined,
    baseEnv = process.env,
    settings = {},
    lastDictionaryMeasure = null,
    warmupTtlMs = 120_000,
    maxWarmups = 4,
    maxStreams = 2,
    autoCudaProbeTimeoutMs = 5_000,
    deps = {},
  }: {
    windowsWhisper?: import('./windowsWhisper.ts').WindowsWhisper;
    mediaDir: string;
    jobsDir?: string;
    mediaHfDir?: string;
    pythonPath?: string;
    transcribePath?: string;
    baseEnv?: NodeJS.ProcessEnv;
    settings?: Record<string, unknown>;
    lastDictionaryMeasure?: Record<string, unknown> | null;
    warmupTtlMs?: number;
    maxWarmups?: number;
    maxStreams?: number;
    autoCudaProbeTimeoutMs?: number;
    deps?: RuntimeDeps;
  }) {
    if (!mediaDir) throw new TypeError('SpeechRuntime требует mediaDir');
    if (!Number.isInteger(maxWarmups) || maxWarmups < 1) {
      throw new TypeError('SpeechRuntime maxWarmups должен быть положительным целым');
    }
    if (!Number.isInteger(maxStreams) || maxStreams < 1) {
      throw new TypeError('SpeechRuntime maxStreams должен быть положительным целым');
    }
    if (!Number.isFinite(warmupTtlMs) || warmupTtlMs <= 0) {
      throw new TypeError('SpeechRuntime warmupTtlMs должен быть положительным');
    }

    this.windowsWhisper = windowsWhisper;
    this.mediaDir = mediaDir;
    this.jobsDir = jobsDir;
    this.mediaHfDir = mediaHfDir;
    this.pythonPath = pythonPath;
    this.transcribePath = transcribePath;
    this.baseEnv = baseEnv;
    this.settings = (settings?.speech && typeof settings.speech === 'object'
      ? settings.speech
      : settings) as Record<string, unknown>;
    this.lastDictionaryMeasure = lastDictionaryMeasure;
    this.warmupTtlMs = warmupTtlMs;
    this.maxWarmups = maxWarmups;
    this.maxStreams = maxStreams;
    this.pendingWarmups = 0;
    this.autoCudaProbeTimeoutMs = autoCudaProbeTimeoutMs;
    this.diagnosticGeneration = 0;
    this.capabilitiesCache = null;
    this.capabilitiesSnapshot = null;
    this.capabilitiesInflight = null;
    this.cudaDecisionCache = null;
    this.cudaDecisionInflight = null;
    this.warmups = new Map();
    this.streams = new Map();
    this.modelJobs = null;
    this.closed = false;
    this.deps = {
      ingestRecording,
      startIngestJob,
      readIngestJob,
      preflight: preflightAsync,
      probeMediaTools,
      probeSpeechModelCache,
      runCudaCanary,
      createWarmupProcess,
      createSpeechStreamSession,
      mkdirSync,
      mkdtempSync,
      rmSync,
      statSync,
      randomUUID,
      now: Date.now,
      setTimeout,
      clearTimeout,
      ...deps,
    };
    if (deps.inspectSpeechModelCache && !deps.probeSpeechModelCache) {
      this.deps.probeSpeechModelCache = deps.inspectSpeechModelCache;
    }
  }

  attachModelJobs(modelJobs: ModelJobManager | null): ModelJobManager | null {
    if (!modelJobs || typeof modelJobs !== 'object') {
      throw new TypeError('SpeechRuntime требует ModelJobManager');
    }
    if (this.modelJobs && this.modelJobs !== modelJobs) {
      throw new Error('ModelJobManager уже прикреплён к SpeechRuntime');
    }
    this.modelJobs = modelJobs;
    return modelJobs;
  }

  reconcileModelJobs(): Promise<number> | number {
    return this.modelJobs?.reconcileCompleted?.() ?? 0;
  }

  startModelDownload(modelId: string) {
    return this.modelJobs?.startDownload(modelId);
  }

  startModelCopy(modelId: string) {
    return this.modelJobs?.startCopy(modelId);
  }

  startModelBenchmark(options: unknown) {
    return this.modelJobs?.startBenchmark(options);
  }

  readModelJob(jobId: string) {
    return this.modelJobs?.readJob(jobId);
  }

  cancelModelJob(jobId: string) {
    return this.modelJobs?.cancelJob(jobId);
  }

  /**
   * Все новые операции проходят общий допуск до разрешения параметров и запуска worker.
   * Обслуживание окружения не допускает старта Python даже при готовом кэше capabilities.
   */
  #options(settings: unknown, options: unknown, scenario: SpeechScenario): FileSpeech {
    if (this.closed || this.maintenance) {
      throw speechUnavailable('Окружение речи обслуживается. Повторите после завершения операции.');
    }

    if (isResolvedOptions(options) || options && typeof options === 'object' && 'driverId' in options) {
      return normalizeFileSpeech(options, scenario);
    }

    const source = settings ?? this.settings;
    const driver = speechRegistry.selected(source, scenario);

    return driver.resolve(options ?? source, scenario);
  }

  /**
   * Старые клиенты могут запросить прогрев или живой поток после смены движка.
   * У файлового драйвера такой запрос не должен запускать процесс Whisper.
   */
  #streamOptions(settings: unknown, options: unknown): SpeechOptions {
    const speech = this.#options(settings, options, 'dictation');

    if ('driverId' in speech || !speechRegistry.forJob(speech).description.streaming) {
      throw speechUnavailable('Движок поддерживает только распознавание готовой записи.');
    }

    return speech;
  }

  #pythonEnv(): NodeJS.ProcessEnv {
    return pythonEnv({
      mediaHfDir: this.mediaHfDir,
      pythonPath: this.pythonPath,
      baseEnv: this.baseEnv,
    });
  }

  /**
   * Старые результаты позволяют синхронно отрисовать окно при сохранении.
   * Новые запросы получают независимые проверки для изменившихся настроек.
   */
  #invalidateDiagnostics(): void {
    this.diagnosticGeneration += 1;
    this.readinessCache.clear();
    this.capabilitiesCache = null;
    this.cudaDecisionCache = null;
  }

  /**
   * Проба принадлежит одному поколению настроек и одному движку.
   * Устаревший ответ не должен заменять результат завершившейся установки.
   */
  async #probeReadiness(generation: number, driver: SpeechDriver): Promise<SpeechReadiness> {
    const { id, label } = driver.description;
    let readiness: SpeechReadiness;

    try {
      readiness = this.windowsWhisper && id === whisperDescription.id
        ? await this.windowsWhisper.readiness()
        : await driver.probe({
          mediaHfDir: this.mediaHfDir,
          pythonPath: this.pythonPath,
          pythonEnv: () => this.#pythonEnv(),
          preflight: this.deps.preflight,
          probeSpeechModelCache: this.deps.probeSpeechModelCache,
        });
    } catch {
      // Ошибка одного драйвера не должна скрывать все остальные из настроек.
      readiness = {
        environmentReady: false,
        environmentChecks: [{
          name: 'Проверка движка ' + label,
          ok: false,
          fix: 'Повторите проверку установки.',
        }],
        models: [],
        venvPython: '',
      };
    }

    if (generation === this.diagnosticGeneration) {
      this.readinessCache.set(id, readiness);
      this.readinessSnapshot.set(id, readiness);
    }

    return readiness;
  }

  /**
   * Запросы одного драйвера разделяют проверку, отдельные драйверы друг друга
   * не блокируют. После установки старый запрос может завершиться позже нового.
   */
  #readinessForGeneration(generation: number, driver: SpeechDriver): Promise<SpeechReadiness> {
    const { id } = driver.description;
    const cached = this.readinessCache.get(id);
    const pending = this.readinessInflight.get(id);

    if (cached && generation === this.diagnosticGeneration) {
      return Promise.resolve(cached);
    }

    if (pending?.generation === generation) {
      return pending.promise;
    }

    const promise = this.#probeReadiness(generation, driver);
    const entry = {
      generation,
      promise,
    };

    this.readinessInflight.set(id, entry);
    promise.finally(() => {
      if (this.readinessInflight.get(id) === entry) {
        this.readinessInflight.delete(id);
      }
    }).catch(() => {});

    return promise;
  }

  #readiness(driver = speechRegistry.get(whisperDescription.id, 'dictation')): Promise<SpeechReadiness> {
    return this.#readinessForGeneration(this.diagnosticGeneration, driver);
  }

  /**
   * Для вкладки моделей опрашиваем все драйверы. Отдельная проверка CUDA нужна
   * только драйверу Whisper и не блокирует обычную диктовку через другой движок.
   */
  async #probeCapabilities(generation: number): Promise<Record<string, unknown>> {
    const settings = this.settings;
    const dictation = speechRegistry.selected(settings, 'dictation');
    const meeting = speechRegistry.selected(settings, 'video');
    const drivers = speechRegistry.list();
    const probes = new Map(drivers.map((driver) => [
      driver.description.id,
      this.#readinessForGeneration(generation, driver),
    ]));
    const readiness = await probes.get(whisperDescription.id)!;
    const canaryModel = readiness.models.find((model) => model.cached) || null;
    let cuda: CudaState;

    try {
      cuda = this.windowsWhisper ? {
        state: 'no_device',
        reason: 'cpu_only',
      } : normalizeCuda(await this.deps.runCudaCanary({
        pythonPath: this.pythonPath,
        env: this.#pythonEnv(),
        model: canaryModel,
      }));
    } catch (error) {
      cuda = normalizeCuda({
        state: 'probe_failed',
        reason: (error as Error).message,
      });
    }

    const dictationModel = dictation.resolve(settings, 'dictation').model;
    const videoModel = meeting.resolve(settings, 'video').model;
    const current = await probes.get(dictation.description.id)!;
    const videoStatus = await probes.get(meeting.description.id)!;
    const local = localCapability(current, dictationModel);
    const video = await this.#meetingCapability(meeting, videoStatus, videoModel);
    const catalog = await Promise.all(drivers.map(async (driver) => driverStatus(
      driver,
      await probes.get(driver.description.id)!,
      settings,
      Boolean(this.windowsWhisper && driver.description.id === whisperDescription.id),
    )));
    const snapshot: Record<string, unknown> = Object.freeze({
      ok: local.ready,
      ready: local.ready,
      dictationEngine: dictation.description.id,
      dictationModel,
      videoEngine: meeting.description.id,
      videoModel,
      video,
      drivers: catalog,
      ...this.#platformInfo(dictation),
      checks: current.environmentChecks,
      ...current,
      local,
      cuda,
      languages: dictation.description.languages,
      lastDictionaryMeasure: this.lastDictionaryMeasure,
      resident: residentUnavailable(),
    });

    if (generation === this.diagnosticGeneration) {
      this.capabilitiesCache = {
        generation,
        value: snapshot,
      };
      this.capabilitiesSnapshot = snapshot;
      this.cudaDecisionCache = {
        generation,
        value: cuda,
      };
    }

    return snapshot;
  }

  /**
   * Готовая запись Qt уже содержит PCM. Для видео дополнительно проверяем
   * наличие инструментов извлечения звука даже у автономного декодера.
   */
  async #meetingCapability(driver: SpeechDriver, readiness: SpeechReadiness, model: string) {
    let environment = readiness;

    if (driver.description.id !== whisperDescription.id) {
      const tools = await this.deps.probeMediaTools({ env: this.baseEnv });

      environment = {
        ...readiness,
        environmentReady: readiness.environmentReady && tools.every((check: { ok: boolean }) => check.ok),
        environmentChecks: [...readiness.environmentChecks, ...tools],
      };
    } else if (this.windowsWhisper) {
      environment = {
        ...readiness,
        environmentReady: false,
        environmentChecks: [{
          name: 'В комплекте Windows Whisper поддерживает только диктовку.',
          ok: false,
        }],
      };
    }

    return {
      ...environment,
      ...localCapability(environment, model),
      languages: driver.description.languages,
    };
  }

  /**
   * Наличие встроенного Whisper ограничивает только его собственные возможности.
   * Старым клиентам имя декодера сообщаем лишь при выборе этого пути диктовки.
   */
  #platformInfo(dictation: SpeechDriver) {
    if (!this.windowsWhisper) {
      return {};
    }

    return {
      windowsWhisper: true,
      ...(dictation.description.id === whisperDescription.id ? { dictationBackend: 'windows-whisper' } : {}),
    };
  }

  #capabilitiesForGeneration(generation: number): Promise<Record<string, unknown>> {
    if (this.capabilitiesCache?.generation === generation) {
      return Promise.resolve(this.capabilitiesCache.value);
    }
    if (this.capabilitiesInflight?.generation === generation) return this.capabilitiesInflight.promise;
    const promise = this.#probeCapabilities(generation);
    const entry = { generation, promise };
    this.capabilitiesInflight = entry;
    promise.finally(() => {
      if (this.capabilitiesInflight === entry) this.capabilitiesInflight = null;
    }).catch(() => {});
    return promise;
  }

  async capabilities({ refresh = false } = {}): Promise<Record<string, unknown>> {
    if (refresh) this.#invalidateDiagnostics();
    // Model worker detached: завершение возможно без открытого polling. Reconcile
    // принадлежит runtime, чтобы settings и media/doctor не видели разные кэши.
    await this.reconcileModelJobs();
    return this.#capabilitiesForGeneration(this.diagnosticGeneration);
  }

  /**
   * Для проверки встречи с автономным движком достаточно только его пакета
   * и инструментов звука. Медленная диагностика Python и CUDA остаётся в настройках.
   */
  async meetingCapabilities(): Promise<Record<string, unknown>> {
    const settings = this.settings;
    const driver = speechRegistry.selected(settings, 'video');

    if (driver.description.id === whisperDescription.id) {
      return this.capabilities();
    }

    const videoModel = driver.resolve(settings, 'video').model;
    const readiness = await this.#readiness(driver);

    return {
      videoEngine: driver.description.id,
      videoModel,
      video: await this.#meetingCapability(driver, readiness, videoModel),
    };
  }

  invalidateCapabilities(): void {
    this.#invalidateDiagnostics();
  }

  refreshCapabilities(): Promise<Record<string, unknown>> {
    return this.capabilities({ refresh: true });
  }

  publicSnapshot(settings: Record<string, unknown> = this.settings) {
    const source = (settings?.speech && typeof settings.speech === 'object'
      ? settings.speech
      : settings) as Record<string, unknown> | null;
    const driver = speechRegistry.selected(source, 'dictation');
    const readiness = this.readinessSnapshot.get(driver.description.id);
    const local = readiness
      ? localCapability(readiness, driver.resolve(source, 'dictation').model)
      : EMPTY_LOCAL;

    return {
      engine: source?.engine ?? 'browser',
      browserProcessing: source?.browserProcessing ?? 'auto',
      browserAutoConsent: source?.browserAutoConsent ?? false,
      language: source?.language ?? 'ru',
      dictionary: source?.dictionary ?? '',
      local,
      resident: this.capabilitiesSnapshot?.resident || residentUnavailable(),
    };
  }

  /**
   * Сохранение формы возвращает те же варианты движков и уже проверенные модели.
   * Пересчитываем выбор из пресетов синхронно, без повторного запуска CUDA.
   */
  driverSnapshot(settings: Record<string, unknown> = this.settings) {
    const drivers = speechRegistry.list().map((driver) => driverStatus(
      driver,
      this.readinessSnapshot.get(driver.description.id),
      settings,
      Boolean(this.windowsWhisper && driver.description.id === whisperDescription.id),
    ));

    return {
      drivers,
      cuda: this.#knownCuda(),
      ...this.#platformInfo(speechRegistry.selected(settings, 'dictation')),
    };
  }

  /**
   * При запросе снимка для чата проверяется только выбранный драйвер диктовки.
   * Длинная диагностика других моделей этому запросу не нужна.
   */
  async publicSnapshotAsync(settings: Record<string, unknown> = this.settings) {
    const source = (settings?.speech && typeof settings.speech === 'object'
      ? settings.speech
      : settings) as Record<string, unknown> | null;
    const driver = speechRegistry.selected(source, 'dictation');
    const readiness = await this.#readiness(driver);

    return {
      engine: source?.engine ?? 'browser',
      browserProcessing: source?.browserProcessing ?? 'auto',
      browserAutoConsent: source?.browserAutoConsent ?? false,
      language: source?.language ?? 'ru',
      dictionary: source?.dictionary ?? '',
      local: localCapability(readiness, driver.resolve(source, 'dictation').model),
      resident: this.capabilitiesSnapshot?.resident || residentUnavailable(),
    };
  }

  applyRuntimeSettings(settings: Record<string, unknown> = {}) {
    this.settings = (settings?.speech && typeof settings.speech === 'object'
      ? settings.speech
      : settings) as Record<string, unknown>;
    this.#invalidateDiagnostics();
    // Startup/save прогревает только readiness. CUDA-canary нужен settings GET, но не
    // browser-default startup и не синхронный publicSnapshot.
    void this.#readiness(speechRegistry.selected(this.settings, 'dictation')).catch(() => {});
    return this.publicSnapshot(this.settings);
  }

  #knownCuda(): CudaState | null {
    const current = this.capabilitiesCache?.generation === this.diagnosticGeneration
      ? this.capabilitiesCache.value
      : this.capabilitiesSnapshot;
    return (current?.cuda as CudaState | undefined)
      || (this.cudaDecisionCache?.generation === this.diagnosticGeneration
        ? this.cudaDecisionCache.value
        : null);
  }

  #probeAutoCuda(): Promise<CudaState> {
    const generation = this.diagnosticGeneration;
    if (this.cudaDecisionCache?.generation === generation) {
      return Promise.resolve(this.cudaDecisionCache.value);
    }
    if (this.cudaDecisionInflight?.generation === generation) {
      return this.cudaDecisionInflight.promise;
    }
    const probe = Promise.resolve().then(() => this.deps.runCudaCanary({
      pythonPath: this.pythonPath,
      env: this.#pythonEnv(),
      model: null,
      timeoutMs: this.autoCudaProbeTimeoutMs,
    })).then(normalizeCuda, (error: unknown) => normalizeCuda({
      state: 'probe_failed',
      reason: (error as Error).message,
    }));
    let timer: { unref?: () => void } | null = null;
    const timeout = new Promise<CudaState>((resolve) => {
      timer = this.deps.setTimeout(() => resolve(normalizeCuda({
        state: 'probe_failed',
        reason: `CUDA probe превысил ${this.autoCudaProbeTimeoutMs} мс`,
      })), this.autoCudaProbeTimeoutMs);
      timer?.unref?.();
    });
    const promise = Promise.race([probe, timeout]).then((cuda) => {
      this.deps.clearTimeout(timer);
      if (generation === this.diagnosticGeneration) {
        this.cudaDecisionCache = { generation, value: cuda };
      }
      return cuda;
    });
    const entry = { generation, promise };
    this.cudaDecisionInflight = entry;
    promise.finally(() => {
      if (this.cudaDecisionInflight === entry) this.cudaDecisionInflight = null;
    }).catch(() => {});
    return promise;
  }

  async #executionSpeech(speech: SpeechOptions): Promise<SpeechOptions> {
    if (speech.device === 'cpu') {
      return Object.freeze({
        ...speech,
        device: 'cpu',
        computeType: speech.computeType === 'auto' ? 'int8' : speech.computeType,
      });
    }
    if (speech.device === 'auto') {
      const cuda = this.#knownCuda() || await this.#probeAutoCuda();
      if (cuda?.state === 'ready') {
        return Object.freeze({
          ...speech,
          device: 'cuda',
          computeType: speech.computeType === 'auto' ? 'float16' : speech.computeType,
        });
      }
      return Object.freeze({ ...speech, device: 'cpu', computeType: 'int8' });
    }

    let cuda = this.#knownCuda();
    if (!cuda) cuda = (await this.capabilities()).cuda as CudaState;
    if (cuda?.state !== 'ready') {
      throw speechUnavailable(`CUDA недоступна: ${cuda?.reason || cuda?.state}`);
    }
    return Object.freeze({
      ...speech,
      device: 'cuda',
      computeType: speech.computeType === 'auto' ? 'float16' : speech.computeType,
    });
  }

  #cpuFallback(speech: SpeechOptions): SpeechOptions {
    return Object.freeze({ ...speech, device: 'cpu', computeType: 'int8' });
  }

  #recordDictionaryMeasure(result: Record<string, unknown> | null): void {
    const measure = (result?.transcript || result) as Record<string, unknown> | null;
    if (!Number.isInteger(measure?.hotwordsTokens)) return;
    this.lastDictionaryMeasure = Object.freeze({
      tokens: measure?.hotwordsTokens,
      truncated: Boolean(measure?.hotwordsTruncated),
      measuredAt: this.deps.now(),
    });
    if (this.capabilitiesCache?.value) {
      const updated = Object.freeze({
        ...this.capabilitiesCache.value,
        lastDictionaryMeasure: this.lastDictionaryMeasure,
      });
      this.capabilitiesCache = { ...this.capabilitiesCache, value: updated };
      this.capabilitiesSnapshot = updated;
    } else if (this.capabilitiesSnapshot) {
      this.capabilitiesSnapshot = Object.freeze({
        ...this.capabilitiesSnapshot,
        lastDictionaryMeasure: this.lastDictionaryMeasure,
      });
    }
  }

  /**
   * Обычная диктовка и повтор на CPU используют один файловый контракт.
   * Отсутствие сигнала передаём как undefined, как ожидает запуск процесса.
   */
  #runRecording(filePath: string, workDir: string, speech: FileSpeech, signal?: AbortSignal | null) {
    return this.deps.ingestRecording({
      filePath,
      workDir,
      speech,
      frames: 0,
      pythonPath: this.pythonPath,
      transcribePath: this.transcribePath,
      mediaHfDir: this.mediaHfDir,
      baseEnv: this.baseEnv,
      signal: signal ?? undefined,
    });
  }

  /**
   * Файловые декодеры выполняются в изолированных воркерах и получают общий
   * сигнал закрытия. Срок жизни временного звука ограничен одним запросом.
   */
  async #fileTranscription(
    filePath: string,
    workDir: string | null,
    speech: DriverOptions,
    signal: AbortSignal | null,
  ): Promise<Record<string, unknown>> {
    const stop = this.abort.signal;
    const cancellation = signal ? AbortSignal.any([signal, stop]) : stop;

    cancellation.throwIfAborted();

    if (!workDir) {
      this.deps.mkdirSync(this.mediaDir, { recursive: true });
    }

    const directory = workDir || String(this.deps.mkdtempSync(path.join(this.mediaDir, 'speech-')));

    try {
      const result = await this.#runRecording(filePath, directory, speech, cancellation);

      return {
        ...result,
        execution: result.execution ?? {
          engine: speech.driverId,
          mode: 'one-shot',
        },
      };
    } finally {
      if (!workDir) {
        this.deps.rmSync(directory, {
          recursive: true,
          force: true,
        });
      }
    }
  }

  async #oneShot({ filePath, workDir, signal, requestedSpeech, forceCpu = false }: {
    filePath: string;
    workDir: string;
    signal?: AbortSignal | null;
    requestedSpeech: SpeechOptions;
    forceCpu?: boolean;
  }): Promise<Record<string, unknown>> {
    if (signal?.aborted) throw abortError();
    let speech = forceCpu
      ? this.#cpuFallback(requestedSpeech)
      : await awaitWithSignal(this.#executionSpeech(requestedSpeech), signal);
    let fallback: string | null = forceCpu ? 'warmup_cuda_failed' : null;
    let result: Record<string, unknown>;

    try {
      result = await this.#runRecording(filePath, workDir, speech, signal);
    } catch (error) {
      if (requestedSpeech.device !== 'auto' || speech.device !== 'cuda' || !isCudaRuntimeFailure(error)) {
        throw error;
      }
      speech = this.#cpuFallback(requestedSpeech);
      fallback = 'cuda_failed';
      result = await this.#runRecording(filePath, workDir, speech, signal);
    }
    const value = {
      ...result,
      execution: {
        engine: 'whisper',
        mode: 'one-shot',
        device: speech.device,
        ...(fallback ? { fallback } : {}),
      },
    };
    this.#recordDictionaryMeasure(value);
    return value;
  }

  #claimWarmup(warmupId: string | null): WarmupRecord | null {
    const record = warmupId ? this.warmups.get(warmupId) : null;
    if (!record || record.state !== 'available') return null;
    if (this.deps.now() >= record.expiresAt) {
      record.state = 'expired';
      this.warmups.delete(String(warmupId));
      this.deps.clearTimeout(record.timer);
      void record.controller.cancel().catch(() => {});
      return null;
    }
    // Map mutation происходит до первого await — claim атомарен для конкурирующих uploads.
    record.state = 'claimed';
    this.deps.clearTimeout(record.timer);
    return record;
  }

  async #finishWarmup(record: WarmupRecord | null): Promise<void> {
    if (!record) return;
    this.warmups.delete(record.warmupId);
    try { await record.controller.cancel(); } catch { /* процесс уже мог выйти после result */ }
  }

  #reserveWarmupSlot(): void {
    const now = this.deps.now();
    for (const [warmupId, record] of this.warmups) {
      if (record.state !== 'available' || now < record.expiresAt) continue;
      record.state = 'expired';
      this.warmups.delete(warmupId);
      this.deps.clearTimeout(record.timer);
      void record.controller.cancel().catch(() => {});
    }
    if (this.warmups.size + this.pendingWarmups >= this.maxWarmups) {
      throw speechWarmupBusy();
    }
    this.pendingWarmups += 1;
  }

  async warmup({ settings = null, options = null, optionsRevision = null }: {
    settings?: Record<string, unknown> | null;
    options?: unknown;
    optionsRevision?: string | null;
  } = {}): Promise<{ warmupId: string; expiresAt: number; optionsRevision: string }> {
    if (this.closed) throw speechUnavailable('SpeechRuntime уже остановлен');
    if (this.windowsWhisper) {
      throw speechUnavailable('В Windows доступно распознавание готовой записи.');
    }

    // Detached download может закончиться без polling/settings GET. Подбираем его
    // до cached readiness, иначе реально появившаяся модель останется missing.
    await this.reconcileModelJobs();
    if (this.closed) throw speechUnavailable('SpeechRuntime уже остановлен');
    this.#reserveWarmupSlot();
    let controller: WarmupController | null = null;
    let registered = false;

    try {
      const requestedSpeech = this.#streamOptions(settings, options);
      const readiness = await this.#readiness();
      assertLocalReady(readiness, requestedSpeech.model);
      const executionSpeech = await this.#executionSpeech(requestedSpeech);
      const warmupId = this.deps.randomUUID();
      const nonce = this.deps.randomUUID();
      const expiresAt = this.deps.now() + this.warmupTtlMs;
      const revision = speechOptionsRevision(
        requestedSpeech,
        (optionsRevision ?? settings?._revision ?? settings?.revision ?? null) as string | null,
      );
      controller = await this.deps.createWarmupProcess({
        pythonPath: this.pythonPath,
        env: this.#pythonEnv(),
        options: executionSpeech,
        nonce,
        expiresAt,
      });
      const identity = controller?.identity;
      if (!Number.isInteger(identity?.pid)
        || Number(identity?.pid) <= 0
        || typeof identity?.starttime !== 'string'
        || identity.starttime.length === 0
        || !Array.isArray(identity.cmdline)
        || !identity.cmdline.includes(nonce)
        || identity.nonce !== nonce) {
        throw new Error('Warmup process не предоставил полную process identity');
      }
      if (this.closed) {
        throw speechUnavailable('SpeechRuntime уже остановлен');
      }
      const record: WarmupRecord = {
        warmupId,
        state: 'available',
        expiresAt,
        optionsRevision: revision,
        requestedSpeech,
        executionSpeech,
        identity,
        controller: controller as WarmupController,
        timer: null,
      };
      record.timer = this.deps.setTimeout(() => {
        if (record.state !== 'available') return;
        record.state = 'expired';
        this.warmups.delete(warmupId);
        void record.controller.cancel().catch(() => {});
      }, this.warmupTtlMs);
      record.timer?.unref?.();
      this.warmups.set(warmupId, record);
      registered = true;
      return { warmupId, expiresAt, optionsRevision: revision };
    } catch (error) {
      if (controller && !registered) {
        try { await controller.cancel(); } catch { /* не оставляем частично созданный процесс */ }
      }
      throw error;
    } finally {
      this.pendingWarmups -= 1;
    }
  }

  async cancelWarmup(warmupId: string): Promise<boolean> {
    const record = this.warmups.get(warmupId);
    if (!record || record.state !== 'available') return false;
    record.state = 'cancelled';
    this.warmups.delete(warmupId);
    this.deps.clearTimeout(record.timer);
    await record.controller.cancel();
    return true;
  }

  #reserveStreamSlot({ optionsRevision, clientSessionId, onEvent, signal }: {
    optionsRevision: string;
    clientSessionId: string | null;
    onEvent: ((event: unknown) => void) | null;
    signal: AbortSignal | null;
  }): StreamRecord {
    if (this.closed) throw speechUnavailable('SpeechRuntime уже остановлен');
    if (this.streams.size >= this.maxStreams) throw speechStreamBusy();
    if (clientSessionId && [...this.streams.values()].some(
      (record) => !record.released && record.clientSessionId === clientSessionId,
    )) {
      throw speechStreamBusy('Speech stream с таким client session id уже существует');
    }
    const streamId = this.deps.randomUUID();
    if (this.streams.has(streamId)) {
      throw speechUnavailable('Не удалось выделить уникальный speech stream id');
    }
    const record: StreamRecord = {
      streamId,
      clientSessionId,
      state: 'pending',
      optionsRevision,
      onEvent,
      signal,
      abortHandler: null,
      workDir: null,
      session: null,
      sessionListener: null,
      bufferedEvents: [],
      bufferingEvents: true,
      execution: null,
      cancelPromise: null,
      deathPromise: null,
      released: false,
    };
    this.streams.set(streamId, record);
    return record;
  }

  #releaseStream(record: StreamRecord | null): boolean {
    if (!record || record.released) return false;
    record.released = true;
    if (record.abortHandler) record.signal?.removeEventListener('abort', record.abortHandler);
    if (record.sessionListener) {
      record.session?.off?.('event', record.sessionListener);
      record.sessionListener = null;
    }
    if (this.streams.get(record.streamId) === record) this.streams.delete(record.streamId);
    if (record.workDir) {
      try { this.deps.rmSync(record.workDir, { recursive: true, force: true }); } catch { /* best-effort */ }
      record.workDir = null;
    }
    return true;
  }

  #forwardStreamEvent(record: StreamRecord, event: StreamEvent): void {
    const enriched = Object.freeze({
      ...event,
      sessionId: record.streamId,
      optionsRevision: record.optionsRevision,
      ...(record.execution ? { execution: record.execution } : {}),
    });
    try { record.onEvent?.(enriched); } catch { /* UI transport не управляет lifecycle worker */ }
    if (event.type === 'done' || event.type === 'error') {
      void this.#releaseStreamAfterDeath(record).catch(() => {});
    }
  }

  #releaseStreamAfterDeath(record: StreamRecord | null): Promise<boolean> {
    if (!record || record.released) return Promise.resolve(true);
    const session = record.session;
    // Старые/fake sessions не объявляют новый barrier API; для них сохраняем прежний
    // контракт: terminal event уже означает завершённый cleanup.
    if (!session || typeof session.waitForDeath !== 'function') {
      this.#releaseStream(record);
      return Promise.resolve(true);
    }
    if (session.deathConfirmed === true) {
      this.#releaseStream(record);
      return Promise.resolve(true);
    }
    record.state = 'quarantined';
    if (!record.deathPromise) {
      record.deathPromise = Promise.resolve(session.waitForDeath()).then(() => {
        this.#releaseStream(record);
        return true;
      });
      // Ошибка barrier не означает смерть процесса и поэтому не выпускает slot.
      // Отдельный catch нужен лишь против unhandled rejection при ушедшем transport.
      record.deathPromise.catch(() => {});
    }
    return record.deathPromise;
  }

  #attachStreamSession(record: StreamRecord, session: SpeechStreamSession): void {
    record.session = session;
    record.bufferedEvents = [];
    record.bufferingEvents = true;
    record.sessionListener = (event) => {
      if (record.bufferingEvents) record.bufferedEvents.push(event);
      else this.#forwardStreamEvent(record, event);
    };
    session.on('event', record.sessionListener);
  }

  #flushStreamEvents(record: StreamRecord): void {
    const events = record.bufferedEvents.splice(0);
    record.bufferingEvents = false;
    for (const event of events) this.#forwardStreamEvent(record, event);
  }

  async #discardStreamAttempt(record: StreamRecord): Promise<void> {
    const session = record.session;
    if (!session) return;
    if (record.sessionListener) session.off?.('event', record.sessionListener);
    record.sessionListener = null;
    record.bufferedEvents = [];
    await session.cancel();
    if (typeof session.waitForDeath === 'function' && session.deathConfirmed !== true) {
      await session.waitForDeath();
    }
    if (record.session === session) record.session = null;
  }

  #cancelStream(record: StreamRecord | null): Promise<boolean> {
    if (!record || record.released) return Promise.resolve(false);
    if (record.cancelPromise) return record.cancelPromise;
    record.state = 'cancelling';
    record.cancelPromise = (async () => {
      try {
        if (!record.session) {
          this.#releaseStream(record);
          return false;
        }
        const result = await record.session.cancel();
        await this.#releaseStreamAfterDeath(record);
        return result;
      } catch (error) {
        // Bounded TERM/KILL исчерпан, но child close не подтверждён. Не выдаём slot
        // и не удаляем workDir: asynchronous quarantine watcher подберёт реальный exit.
        this.#releaseStreamAfterDeath(record);
        throw error;
      }
    })();
    return record.cancelPromise;
  }

  async #waitForCancellingStreams(signal: AbortSignal | null | undefined): Promise<void> {
    const barriers = [...this.streams.values()]
      .filter((record) => record.state === 'cancelling' && record.cancelPromise)
      .map((record) => record.cancelPromise);
    if (barriers.length) {
      // Batch fallback может прийти сразу после закрытия WebSocket. Ждём только
      // уже отменяемые sessions (не чужие активные диктовки), чтобы новая one-shot
      // модель не пересеклась с process death barrier старого worker.
      await awaitWithSignal(Promise.allSettled(barriers), signal);
    }
    if ([...this.streams.values()].some((record) => (
      !record.released && record.state === 'quarantined'
    ))) {
      // Без correlation id нельзя доказать, какой quarantine относится к upload.
      // Fail-closed безопаснее второй копии модели рядом с неподтверждённым child.
      throw speechStreamBusy('Предыдущий speech stream ещё завершает worker');
    }
  }

  async #cancelCorrelatedStream(
    clientSessionId: unknown,
    signal: AbortSignal | null | undefined,
  ): Promise<boolean> {
    if (typeof clientSessionId !== 'string' || !clientSessionId) return false;
    const record = [...this.streams.values()].find(
      (candidate) => !candidate.released && candidate.clientSessionId === clientSessionId,
    );
    if (!record) return false;
    try {
      await awaitWithSignal(this.#cancelStream(record), signal);
    } catch (error) {
      // cancel() имеет bounded TERM/KILL и вправе вернуть ошибку, пока child ещё жив.
      // One-shot ждёт именно его quarantine barrier, а HTTP AbortSignal ограничивает
      // это ожидание снаружи; запускать вторую модель до close запрещено.
      if (!record.deathPromise) throw error;
      await awaitWithSignal(record.deathPromise, signal);
    }
    return true;
  }

  /**
   * Запускает session worker для PCM16/16k mono. Слот резервируется синхронно
   * до первого await; callback подключается до session.start(), поэтому ready
   * и terminal error не теряются даже у мгновенного fake/worker.
   */
  async startStream({
    settings = null,
    options = null,
    optionsRevision = null,
    clientSessionId = null,
    signal = null,
    onEvent = null,
  }: {
    settings?: Record<string, unknown> | null;
    options?: unknown;
    optionsRevision?: string | null;
    clientSessionId?: string | null;
    signal?: AbortSignal | null;
    onEvent?: ((event: unknown) => void) | null;
  } = {}) {
    if (signal?.aborted) throw abortError();
    if (this.windowsWhisper) {
      throw speechUnavailable('В Windows доступно распознавание готовой записи.');
    }

    if (onEvent != null && typeof onEvent !== 'function') {
      throw new TypeError('Speech stream onEvent должен быть функцией');
    }

    const requestedSpeech = this.#streamOptions(settings, options);
    const revision = speechOptionsRevision(
      requestedSpeech,
      (optionsRevision ?? settings?._revision ?? settings?.revision ?? null) as string | null,
    );
    const correlation = typeof clientSessionId === 'string' && clientSessionId
      ? clientSessionId : null;
    const record = this.#reserveStreamSlot({
      optionsRevision: revision,
      clientSessionId: correlation,
      onEvent,
      signal,
    });
    record.abortHandler = () => {
      if (record.session) void this.#cancelStream(record).catch(() => {});
      else this.#releaseStream(record);
    };
    signal?.addEventListener('abort', record.abortHandler, { once: true });

    const assertOpen = () => {
      if (signal?.aborted) throw abortError();
      if (this.closed) throw speechUnavailable('SpeechRuntime уже остановлен');
      if (record.released) throw abortError();
    };
    const launch = async (executionSpeech: SpeechOptions) => {
      assertOpen();
      const session = this.deps.createSpeechStreamSession({
        pythonPath: this.pythonPath,
        env: this.#pythonEnv(),
        options: executionSpeech,
        filePath: path.join(String(record.workDir), 'audio.pcm'),
      });
      if (!session || typeof session.on !== 'function' || typeof session.start !== 'function') {
        try { await session?.cancel?.(); } catch { /* некорректный factory всё равно надо погасить */ }
        throw new TypeError('Speech stream factory вернул некорректную session');
      }
      record.execution = Object.freeze({
        engine: 'whisper',
        mode: 'stream',
        device: executionSpeech.device,
      });
      this.#attachStreamSession(record, session);
      await awaitWithSignal(session.start(), signal);
      assertOpen();
      return session;
    };

    try {
      await awaitWithSignal(Promise.resolve(this.reconcileModelJobs()), signal);
      assertOpen();
      const readiness = await awaitWithSignal(this.#readiness(), signal);
      assertOpen();
      assertLocalReady(readiness, requestedSpeech.model);
      let executionSpeech = await awaitWithSignal(this.#executionSpeech(requestedSpeech), signal);
      assertOpen();
      this.deps.mkdirSync(this.mediaDir, { recursive: true });
      record.workDir = this.deps.mkdtempSync(path.join(this.mediaDir, 'speech-stream-'));

      try {
        await launch(executionSpeech);
      } catch (error) {
        const canFallback = requestedSpeech.device === 'auto'
          && executionSpeech.device === 'cuda'
          && !signal?.aborted
          && !this.closed
          && isCudaRuntimeFailure(error);
        if (!canFallback) throw error;
        await this.#discardStreamAttempt(record);
        assertOpen();
        executionSpeech = this.#cpuFallback(requestedSpeech);
        await launch(executionSpeech);
        record.execution = Object.freeze({
          ...record.execution,
          fallback: 'cuda_failed',
        });
      }

      record.state = 'active';
      this.#flushStreamEvents(record);
      assertOpen();
      const session = record.session as SpeechStreamSession;
      const handle = {
        streamId: record.streamId,
        optionsRevision: revision,
        execution: record.execution,
        pushFrame: (seq: number, pcm: unknown) => session.pushFrame(seq, pcm),
        stop: (optionsValue?: { drainTimeoutMs?: number }) => session.stop(optionsValue),
        cancel: () => this.#cancelStream(record),
        snapshot: () => session.snapshot(),
      };
      Object.defineProperty(handle, 'state', {
        enumerable: true,
        get: () => session.snapshot().state,
      });
      return Object.freeze(handle);
    } catch (error) {
      if (record.bufferingEvents) {
        if (signal?.aborted || this.closed || record.state === 'cancelling' || record.released) {
          record.bufferedEvents = [];
        } else {
          this.#flushStreamEvents(record);
        }
      }
      await this.#cancelStream(record).catch(() => {});
      throw error;
    }
  }

  /**
   * Счётчик охватывает подготовку и внешние процессы до очистки рабочего каталога.
   * Установщик не меняет venv между проверкой готовности и запуском Python.
   */
  async transcribe(input: Parameters<SpeechRuntime['transcribeInternal']>[0]) {
    if (this.maintenance) {
      throw speechUnavailable('Окружение речи обслуживается. Повторите после завершения операции.');
    }

    this.transcriptions += 1;

    try {
      return await this.transcribeInternal(input);
    } finally {
      this.transcriptions -= 1;
    }
  }

  /**
   * Распознаёт запись через подходящий прогрев либо отдельный процесс.
   * Рабочий каталог и прогрев освобождаются только после завершения распознавания.
   */
  private async transcribeInternal({
    filePath,
    workDir = null,
    settings = null,
    options = null,
    warmupId = null,
    streamSessionId = null,
    signal = null,
  }: {
    filePath: string;
    workDir?: string | null;
    settings?: Record<string, unknown> | null;
    options?: unknown;
    warmupId?: string | null;
    streamSessionId?: string | null;
    signal?: AbortSignal | null;
  }): Promise<Record<string, unknown>> {
    if (this.closed) throw speechUnavailable('SpeechRuntime уже остановлен');
    if (signal?.aborted) throw abortError();
    await this.#cancelCorrelatedStream(streamSessionId, signal);
    await this.#waitForCancellingStreams(signal);
    if (this.closed) throw speechUnavailable('SpeechRuntime уже остановлен');
    const currentSpeech = this.#options(settings, options, 'dictation');

    if ('driverId' in currentSpeech) {
      if (warmupId) {
        await this.cancelWarmup(warmupId);
      }

      if (this.fileRequests.size >= this.maxStreams) {
        throw speechStreamBusy();
      }

      const task = this.#fileTranscription(filePath, workDir, currentSpeech, signal);

      this.fileRequests.add(task);

      try {
        return await task;
      } finally {
        this.fileRequests.delete(task);
      }
    }

    await awaitWithSignal(Promise.resolve(this.reconcileModelJobs()), signal);
    if (this.closed) throw speechUnavailable('SpeechRuntime уже остановлен');
    const warmup = this.#claimWarmup(warmupId);
    const requestedSpeech = warmup?.requestedSpeech || currentSpeech;
    let readiness: SpeechReadiness;
    try {
      readiness = await awaitWithSignal(this.#readiness(), signal);
    } catch (error) {
      await this.#finishWarmup(warmup);
      throw error;
    }
    try {
      assertLocalReady(readiness, requestedSpeech.model);
    } catch (error) {
      await this.#finishWarmup(warmup);
      throw error;
    }

    if (this.windowsWhisper) {
      return this.windowsWhisper.transcribe(filePath, requestedSpeech, signal);
    }

    let ownedWorkDir = false;
    if (!workDir) {
      this.deps.mkdirSync(this.mediaDir, { recursive: true });
      workDir = String(this.deps.mkdtempSync(path.join(this.mediaDir, 'speech-')));
      ownedWorkDir = true;
    }
    const jobDir: string = workDir;
    try {
      if (warmup) {
        try {
          const transcript = await warmup.controller.transcribe({
            filePath,
            progressFile: path.join(jobDir, 'progress.json'),
            wordTimestamps: requestedSpeech.wordTimestamps,
            signal,
          });
          const result = {
            sizeBytes: this.deps.statSync(filePath).size,
            duration: transcript.duration || 0,
            transcript,
            frameFiles: [],
            execution: {
              engine: 'whisper',
              mode: 'warmup',
              device: warmup.executionSpeech.device,
              warmupId,
              optionsRevision: warmup.optionsRevision,
            },
          };
          this.#recordDictionaryMeasure(result);
          return result;
        } catch (error) {
          if (signal?.aborted || (error as Error)?.name === 'AbortError') throw error;
          return await this.#oneShot({
            filePath,
            workDir: jobDir,
            signal,
            requestedSpeech,
            forceCpu: requestedSpeech.device === 'auto'
              && warmup.executionSpeech.device === 'cuda'
              && isCudaRuntimeFailure(error),
          });
        }
      }
      // Именно `return await`: без await блок finally срабатывает до конца разбора и
      // сносит свой рабочий каталог, пока ffmpeg ещё пишет в него wav, — так пропадала
      // самопроверка речи презентаций («audio.wav: No such file or directory»).
      return await this.#oneShot({
        filePath, workDir: jobDir, signal, requestedSpeech,
      });
    } finally {
      await this.#finishWarmup(warmup);
      if (ownedWorkDir) {
        try { this.deps.rmSync(jobDir, { recursive: true, force: true }); } catch { /* best-effort */ }
      }
    }
  }

  /**
   * Разрешаем настройки встречи до запуска фонового процесса. Воркеры не
   * перечитывают пользовательские настройки при возобновлении или повторе.
   */
  startVideoJob({ filePath, frames = 0, workDir = null, settings = null, options = null }: {
    filePath: string;
    frames?: number;
    workDir?: string | null;
    settings?: Record<string, unknown> | null;
    options?: unknown;
  }): { jobId: string } {
    const speech = this.#options(settings, options, 'video');

    if (this.windowsWhisper && !('driverId' in speech)) {
      throw speechUnavailable('В комплекте Windows Whisper поддерживает только диктовку.');
    }

    if (!workDir) {
      this.deps.mkdirSync(this.mediaDir, { recursive: true });
      workDir = this.deps.mkdtempSync(path.join(this.mediaDir, 'ingest-'));
    }
    return this.deps.startIngestJob({
      filePath,
      workDir,
      jobsDir: this.jobsDir,
      frames,
      speech,
      pythonPath: this.pythonPath,
      transcribePath: this.transcribePath,
      mediaHfDir: this.mediaHfDir,
      baseEnv: this.baseEnv,
    });
  }

  readVideoJob(jobId: string) {
    return this.deps.readIngestJob(jobId, this.jobsDir);
  }

  residentStatus() {
    return residentUnavailable();
  }

  /**
   * Допуск запрещает новые старты до первой асинхронной проверки и не прерывает текущие.
   * Detached video и model jobs проверяются отдельно от живых диктовок этого процесса.
   */
  async prepareMaintenance(): Promise<() => void> {
    if (this.maintenance || this.transcriptions || this.streams.size
      || this.warmups.size || this.pendingWarmups) {
      throw speechStreamBusy('Речь сейчас используется. Дождитесь окончания распознавания.');
    }

    this.maintenance = true;

    let releaseModels: (() => void) | undefined;

    try {
      releaseModels = await this.modelJobs?.prepareMaintenance();

      const entries = await fs.readdir(this.jobsDir).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
          return [];
        }

        throw error;
      });

      for (const entry of entries) {
        if (!entry.endsWith('.json') || entry.endsWith('.worker.json')) {
          continue;
        }

        const job = this.readVideoJob(entry.slice(0, -5));

        if (job?.status === 'running') {
          throw speechStreamBusy('Сейчас идёт расшифровка видео. Дождитесь её окончания.');
        }
      }
    } catch (error) {
      this.maintenance = false;
      releaseModels?.();

      throw error;
    }

    return () => {
      releaseModels?.();
      this.maintenance = false;
    };
  }

  /**
   * После закрытия прекращаем активные распознавания вместе с прогревами.
   * Владение дочерними процессами остаётся у соответствующего движка.
   */
  async shutdown(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.abort.abort();
    await Promise.allSettled(this.fileRequests);
    this.windowsWhisper?.close();
    const streams = [...this.streams.values()];
    const records = [...this.warmups.values()];
    this.warmups.clear();
    await Promise.all([
      ...streams.map(async (record) => {
        try { await this.#cancelStream(record); } catch { /* best-effort shutdown */ }
      }),
      ...records.map(async (record) => {
        this.deps.clearTimeout(record.timer);
        record.state = 'shutdown';
        try { await record.controller.cancel(); } catch { /* best-effort shutdown */ }
      }),
    ]);
  }
}
