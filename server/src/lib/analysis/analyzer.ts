import { objectOrEmpty } from '../../../../shared/lib/objects.ts';
import { resolveTaskTarget } from '../trackers/taskTarget.ts';
import type { TaskTargetOptions } from '../trackers/taskTarget.ts';
import { isTaskSourceId, taskReferenceKey } from '../../../../shared/tasks/taskReference.ts';
import { FactoryTaskSources } from '../factoryTaskSources.ts';
// Триаж задач: очередь + одиночный headless-запуск выбранной модели (read-only разведка
// кода, без стенда). Агент сам пишет результат в каталог анализа (t<ID>.analysis.json +
// t<ID>.md), раннер валидирует и обогащает (SHA репозиториев, стоимость, время).
// Очередь in-process (конкуренция 1): анализ идёт минуты, при рестарте сервера
// незавершённые помечаются failed — кнопка «Оценить» запускает заново.
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { loadTriageProfile } from './profile.ts';
import type { TriageProfile } from './profile.ts';
import { buildTriagePrompt, type TriageAnsweredQuestion } from './prompt.ts';
import { parseRouteMap, resolveRoute } from './routePolicy.ts';
import { createRepoHistoryTools } from './repoHistory.ts';
import { TriageSources } from './triageSource.ts';
import type { TriageSourceLease, TriageSourceRepo } from './triageSource.ts';
import { supportsScopedWorkspace } from '../executors/index.ts';
import { createWorkIpc } from '../executors/workIpc.ts';
import { git, refreshRepos } from '../gitRefresh.ts';
import type { RepoRefreshResult } from '../gitRefresh.ts';
import {
  resolveChatAttachment,
  resolveLegacyChatAttachment,
} from '../chat/attachments.ts';
import { resolveLegacyModel, resolveModelRef } from '../chat/modelRef.ts';
import { stripDiscussionSection } from '../telegram/discussion.ts';
import { questionKey } from '../../../../shared/pipeline/analysisContracts.ts';
import type {
  Analysis,
  AnalysisArbiterAnswerInput,
  AnalysisClarificationEntry,
  AnalysisDetail,
  AnalysisQuestion,
  AnalysisQueueOutcome,
  AnalysisRow,
  AnalysisScope,
  AnalysisState,
  AnalysisStatus,
} from '../../../../shared/pipeline/analysisContracts.ts';

// Собеседники анализатора живут в соседних модулях на JavaScript: он объявляет ровно
// то, что от них зовёт, и не выводит их формы из подсказок редактора.
export interface AnalyzerConfig extends Record<string, unknown> {
  analysisDir: string;
  factoryHome?: string;
  profilesDir?: string;
  factoryProfile?: string;
  chatsDir?: string;
}

// Итог постановки в очередь. Позиция есть только у принятой задачи: у дедупа и у
// выключенного плагина её попросту нет.
export interface QueueResult {
  outcome: AnalysisQueueOutcome;
  position?: number;
}

export interface AnalyzerOptions {
  config: AnalyzerConfig;
  claudeAuth?: unknown;
  tracker?: unknown;
  factoryState?: unknown;
  prefs?: unknown;
  log?: unknown;
  discussion?: unknown;
  pluginEnabled?: (id: string) => boolean;
  pluginSettings?: (id: string) => Record<string, unknown>;
  providerRegistry?: () => Promise<unknown>;
  executorFor?: (provider: string) => Promise<unknown>;
}

// Пакет ответов приходит из сети, поэтому каждое значение проверяется ниже и типом
// не считается. Имена полей при этом берутся у общего контракта: разойтись с клиентом
// они больше не могут, а разбор всё равно начинается с `unknown`.
export type ClarificationAnswer = { [Field in keyof AnalysisArbiterAnswerInput]?: unknown };

export interface ClarificationBatchResult {
  ok: boolean;
  error?: string;
  text?: string;
  entries?: AnalysisClarificationEntry[];
}

const CLARIFICATION_MARKER_RE = /<!-- grigdesk-clarification:v1 ([A-Za-z0-9_-]+) -->/g;
// Сколько живёт посчитанный diff sha..ref: анализы одной волны делят одну ревизию.
const DIFF_CACHE_MS = 120_000;
// Насколько свежим должно быть обновление репозиториев перед заходом: волна задач
// переиспользует один fetch, а не дёргает его на каждую задачу.
const REFRESH_MAX_AGE_MS = 10 * 60_000;

// Запись оценки о репозитории. dir — рабочая копия из профиля: по ней форма запуска
// узнаёт профиль оценки; ref — ветка снимка, от неё считается протухание; note —
// почему оценка шла не по снимку.
interface AnalysisRepoRecord {
  dir: string;
  sha: string | null;
  ref?: string;
  note?: string;
}

function boundedText(value: unknown, limit = 4000): string {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

// Текст отказа: до сюда доезжают и ошибки Node, и брошенные строки соседних модулей.
function failureText(value: unknown): string {
  const message = value !== null && typeof value === 'object'
    ? (value as { message?: unknown }).message
    : value;

  return String(message ?? '');
}

// Имя профиля живёт рядом с его переменными, но приходит из состояния фабрики.
function profileName(profile: TriageProfile): string {
  return String((profile as { name?: unknown }).name ?? '');
}

function stableId(prefix: string, value: unknown): string {
  return `${prefix}-${createHash('sha256').update(String(value)).digest('hex').slice(0, 12)}`;
}

/**
 * Объём задачи из оценки: два списка строк без пустых и дублей. Модель может отдать
 * объект не той формы или не отдать вовсе (старые оценки) — тогда оба списка пусты,
 * и форма запуска просто ничего не предзаполняет.
 */
export function normalizeAnalysisScope(value: unknown): AnalysisScope {
  const source = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const lines = (raw: unknown): string[] => {
    const result: string[] = [];
    for (const item of Array.isArray(raw) ? raw : []) {
      const line = typeof item === 'string' ? boundedText(item, 2000) : '';
      if (line && !result.includes(line)) result.push(line);
    }
    return result.slice(0, 100);
  };
  return { do: lines(source.do), skip: lines(source.skip) };
}

/**
 * Старые строки и новый объектный контракт приводятся к одному представлению только
 * в памяти. Чтение старого файла при этом не является миграцией и не меняет байты.
 */
export function normalizeAnalysisQuestions(values: unknown): AnalysisQuestion[] {
  const result: AnalysisQuestion[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(values) ? values : []) {
    const text = boundedText(typeof raw === 'string' ? raw : raw?.text, 1000);
    if (!text || seen.has(text)) {
      continue;
    }
    seen.add(text);

    const questionId = boundedText(raw?.id, 80) || stableId('q', text);
    const options = [];
    const optionLabels = new Set();
    for (const option of Array.isArray(raw?.options) ? raw.options : []) {
      const label = boundedText(typeof option === 'string' ? option : option?.label, 300);
      if (!label || optionLabels.has(label)) {
        continue;
      }
      optionLabels.add(label);
      options.push({
        id: boundedText(option?.id, 80) || stableId('o', `${questionId}\0${label}`),
        label,
        description: boundedText(option?.description, 600) || null,
      });
    }

    const recommendation = raw?.recommendation && typeof raw.recommendation === 'object'
      ? {
        option: boundedText(raw.recommendation.option, 300),
        reason: boundedText(raw.recommendation.reason, 800),
      }
      : null;
    result.push({
      id: questionId,
      text,
      options,
      recommendation: recommendation?.option || recommendation?.reason ? recommendation : null,
    });
  }
  return result;
}

function clarificationEntries(markdown: unknown): AnalysisClarificationEntry[] {
  const entries: AnalysisClarificationEntry[] = [];
  for (const match of String(markdown || '').matchAll(CLARIFICATION_MARKER_RE)) {
    try {
      const parsed = JSON.parse(Buffer.from(String(match[1] || ''), 'base64url').toString('utf8'));

      const actors: readonly unknown[] = ['human', 'grigdesk-arbiter'];

      if (!parsed?.questionId || !actors.includes(parsed.actor)) {
        continue;
      }
      entries.push({
        id: boundedText(parsed.id, 100),
        questionId: boundedText(parsed.questionId, 100),
        // Текст вопроса и подписи вариантов записаны в самой записи: оценка триажа
        // перезаписывается следующим заходом, и без копии ответ теряет свой вопрос.
        questionText: boundedText(parsed.questionText, 1000),
        actor: parsed.actor === 'human' ? 'human' : 'grigdesk-arbiter',
        status: parsed.status === 'human_required' ? 'human_required' : 'answered',
        selection: Array.isArray(parsed.selection)
          ? parsed.selection.map((value: unknown) => boundedText(value, 100)).filter(Boolean)
          : [],
        selectionLabels: Array.isArray(parsed.selectionLabels)
          ? parsed.selectionLabels.map((value: unknown) => boundedText(value, 300)).filter(Boolean)
          : [],
        text: boundedText(parsed.text, 6000),
        attachments: Array.isArray(parsed.attachments)
          ? parsed.attachments.map((item: { file?: unknown; name?: unknown }) => ({
            file: boundedText(item?.file, 180),
            name: boundedText(item?.name, 180),
          })).filter((item: { file: string }) => item.file)
          : [],
        proof: Array.isArray(parsed.proof)
          ? parsed.proof.map((value: unknown) => boundedText(value, 500)).filter(Boolean)
          : [],
      });
    } catch {
      // Старый или повреждённый комментарий остаётся видимым markdown-текстом.
    }
  }
  return entries;
}

/**
 * Видимая часть записи уточнения. Её читают не только глазами: этот markdown целиком
 * уезжает в промпт следующего триажа и в описание тикета конвейера. Пока в блок попадал
 * только свободный текст, ответ выбором варианта выглядел там заглушкой «нужно решение
 * человека» — и триаж, и арбитр, и планировщик переспрашивали уже решённое.
 */
function clarificationBlock(entry: AnalysisClarificationEntry, heading: string): string {
  const lines = [entry.questionText ? `## ${heading} — ${entry.questionText}` : `## ${heading}`];

  if (entry.status === 'human_required') {
    lines.push('Нужно решение человека.');
  }
  if (entry.selectionLabels.length) {
    lines.push(`Выбрано: ${entry.selectionLabels.join('; ')}`);
  }
  if (entry.text) {
    lines.push(entry.text);
  }
  if (entry.proof.length) {
    lines.push(`Основание: ${entry.proof.join('; ')}`);
  }
  if (lines.length === 1) {
    lines.push('Ответ без текста и выбранного варианта.');
  }

  return lines.join('\n');
}

export class Analyzer {
  config: AnalyzerConfig;

  claudeAuth: any;

  tracker: any;

  factoryState: any;

  prefs: any;

  log: any;

  // Разворот телеграм-ссылок. Ссылка ЛЕНИВАЯ: анализатор создаётся в `app.js` раньше,
  // чем регистрируется модуль telegram с его декоратором, — функция обязана искать
  // декоратор в момент вызова, а не при сборке.
  discussion: any;

  pluginEnabled: (id: string) => boolean;

  pluginSettings: (id: string) => Record<string, unknown>;

  providerRegistry: () => Promise<any>;

  executorFor: (provider: string) => Promise<any>;

  dir: string;

  _queue: string[];

  _references = new Map<string, { id: string; options: TaskTargetOptions }>();

  _jobs: Map<string, 'queued' | 'running'>;

  _profile: (TriageProfile & { name: string }) | null;

  _started: boolean;

  _ready: Promise<void>;

  private starting: Promise<{ ok: boolean }> | null = null;

  // Код, который читают заходы: снимки isolated-профиля или рабочие копии.
  _sources: TriageSources;

  _legacyMigrationUnavailable?: boolean;

  _diffCache?: Map<string, { at: number; files: Set<string> | null }>;

  _active?: number;

  onAnalyzed?: ((id: string, options?: TaskTargetOptions) => unknown) | null;

  constructor({
    config, claudeAuth, tracker, factoryState, prefs, log, discussion,
    pluginEnabled, pluginSettings, providerRegistry, executorFor,
  }: AnalyzerOptions) {
    this.config = config;
    this.claudeAuth = claudeAuth;
    this.tracker = tracker;
    this.factoryState = factoryState;
    this.prefs = prefs;
    this.log = log;
    this.discussion = discussion || null;
    this.pluginEnabled = pluginEnabled || (() => true);
    this.pluginSettings = pluginSettings || (() => ({
      triageModel: null,
      autoArbitrate: false,
    }));
    this.providerRegistry = providerRegistry || (async () => ({}));
    this.executorFor = executorFor || (async () => null);
    this.dir = config.analysisDir;
    this._queue = [];
    this._jobs = new Map(); // id → 'queued' | 'running'
    this._profile = null;   // кеш профиля триажа
    this._sources = new TriageSources(path.join(config.analysisDir, '.source'));
    this._started = false;
    this._ready = this._init();
    // Подготовка может закончиться раньше регистрации HTTP-модуля. Исходный
    // отказ остаётся в барьере и будет обработан при запуске анализатора.
    void this._ready.catch(() => {});
  }

  async _init() {
    await fs.mkdir(this.dir, { recursive: true });
    // Осиротевшие .tmp атомарной записи (умерли между write и rename) — мусор.
    for (const f of await fs.readdir(this.dir)) {
      if (f.endsWith('.json.tmp')) await fs.rm(path.join(this.dir, f), { force: true }).catch(() => {});
    }
    await this._sweepOrphans();
  }

  /**
   * Завершает одноразовую миграцию старого env-алиаса и только после неё разрешает
   * восстановленной очереди запускать модели через живые зависимости приложения.
   */
  start(): Promise<{ ok: boolean }> {
    this.starting ??= this._ready.then(async () => {
      await this._migrateLegacyModel();
      this._started = true;
      this._pump();

      return { ok: true };
    });

    return this.starting;
  }

  async _migrateLegacyModel() {
    if (!this.prefs?.write) {
      return;
    }
    const stored = this.prefs.readStored?.() || this.prefs.read?.() || {};
    const analysis = stored.pluginSettings?.analysis || {};
    if (Object.hasOwn(analysis, 'triageModel')) {
      return;
    }

    const registry = await this.providerRegistry();
    const current = this.prefs.readStored?.() || this.prefs.read?.() || {};
    const currentAnalysis = current.pluginSettings?.analysis || {};

    if (Object.hasOwn(currentAnalysis, 'triageModel')) {
      return;
    }

    const legacy = process.env.GRIGDESK_ANALYSIS_MODEL || 'sonnet';
    const resolved = resolveLegacyModel(legacy, { claude: registry?.claude || [] });
    this._legacyMigrationUnavailable = !resolved.ok;

    const next = {
      ...currentAnalysis,
      triageModel: resolved.ok ? (resolved as { modelRef?: unknown }).modelRef ?? null : null,
    };

    this.prefs.write({
      pluginSettings: {
        ...(current.pluginSettings || {}),
        analysis: next,
      },
    });
  }

  /**
   * Незавершённые статусы прошлой жизни сервера. Агент — отдельный процесс: рестарт
   * сервера его не убивает, и результат он мог дописать. Файл анализа свежее старта
   * прогона → done (без обогащения), иначе:
   *   • queued  → ВОССТАНАВЛИВАЕМ в очередь (задачи ставили осознанно, рестарт
   *     сервера не повод терять их и заставлять перезапускать 70 штук руками);
   *   • running → interrupted (агент реально прерван — перезапуск вручную из топбара).
   */
  async _sweepOrphans() {
    const requeue = [];

    for (const { dir, source } of await this._packageDirs()) {
      for (const file of await fs.readdir(dir)) {
        if (file.endsWith('.json.tmp')) {
          await fs.rm(path.join(dir, file), { force: true });
        }
        if (!/^t\d+\.status\.json$/.test(file)) {
          continue;
        }

        const status = await this._readJson(path.join(dir, file));

        if (!status || !['queued', 'running'].includes(status.state)) {
          continue;
        }

        const options: TaskTargetOptions = { source, legacyFallback: status.legacyFallback };
        const id = String(status.task);
        const json = await fs.stat(this._paths(id, options).json).catch(() => null);

        if (json && status.startedAt && json.mtimeMs > status.startedAt) {
          await this._writeStatus(id, {
            ...status,
            state: 'done',
            finishedAt: Date.now(),
          }, options);
        } else if (status.state === 'queued') {
          requeue.push({
            id,
            options,
            at: status.queuedAt || 0,
          });
        } else {
          await this._writeStatus(id, {
            ...status,
            state: 'interrupted',
            error: 'агент прерван рестартом сервера',
            finishedAt: Date.now(),
          }, options);
        }
      }
    }

    requeue.sort((a, b) => a.at - b.at);

    for (const reference of requeue) {
      const key = taskReferenceKey({ id: reference.id, source: reference.options.source });

      this._references.set(key, reference);
      this._jobs.set(key, 'queued');
      this._queue.push(key);
    }
  }

  /**
   * Каталог источника назначает сервер по полному владельцу, не по ответу модели.
   * Метаданные позволяют восстановить очередь без выбора новой основной доски.
   */
  async _packageDirs() {
    const result: Array<{ dir: string; source?: TaskTargetOptions['source'] }> = [{ dir: this.dir }];
    const root = path.join(this.dir, 'by-source');
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }

      const dir = path.join(root, entry.name);
      const metadata = await this._readJson(path.join(dir, 'source.json'));

      if (isTaskSourceId(metadata?.source)
        && createHash('sha256').update(metadata.source).digest('hex') === entry.name) {
        result.push({ dir, source: metadata.source });
      }
    }

    return result;
  }

  _paths(id: string | number, options: TaskTargetOptions = {}) {
    const source = options.source;
    const dir = source
      ? path.join(this.dir, 'by-source', createHash('sha256').update(source).digest('hex'))
      : this.dir;

    return {
      json: path.join(dir, `t${id}.analysis.json`),
      note: path.join(dir, `t${id}.md`),
      status: path.join(dir, `t${id}.status.json`),
      log: path.join(dir, `t${id}.log`),
      clarify: path.join(dir, `t${id}.clarify.md`),
    };
  }

  /**
   * Старый числовой вход читает пакет текущего default, затем безымянный legacy.
   * При недоступном трекере старые файлы остаются доступны без миграции.
   */
  async _readOptions(id: string | number, options: TaskTargetOptions = {}): Promise<TaskTargetOptions> {
    if (options.source !== undefined || options.rootOnly) {
      return options;
    }

    try {
      const target = await resolveTaskTarget(this.config, this.tracker, id);
      const candidate = { source: target.source, legacyFallback: true };
      const files = this._paths(id, candidate);
      const exists = await Promise.all(Object.values(files).map((file) => fs.stat(file).catch(() => null)));

      if (exists.some(Boolean)) {
        return candidate;
      }
    } catch {
      // Чтение legacy не требует доступного подключения доски.
    }

    return {};
  }

  /**
   * Только исходно числовой вызов может читать безымянный файл при отсутствии нового.
   * Проверка выполняется для каждого материала, чтобы старая история не исчезла из очереди.
   */
  async _readPath(
    id: string | number, field: keyof ReturnType<Analyzer['_paths']>, options: TaskTargetOptions,
  ): Promise<string> {
    const file = this._paths(id, options)[field];

    if (options.legacyFallback && options.source
      && !await fs.stat(file).catch(() => null)) {
      return this._paths(id)[field];
    }

    return file;
  }

  /**
   * Локальные уточнения человека к задаче. НЕ комментарии B24: те видит заказчик,
   * а рабочие пояснения (ответы на вопросы триажа, скрины) — внутренняя кухня.
   * Файл накапливается append'ом; его читают триаж и запуск конвейера.
   */
  async readClarifications(id: string | number, options: TaskTargetOptions = {}): Promise<string> {
    options = await this._readOptions(id, options);

    try {
      return await fs.readFile(await this._readPath(id, 'clarify', options), 'utf8');
    } catch {
      return '';
    }
  }

  async readClarificationEntries(
    id: string | number, options: TaskTargetOptions = {},
  ): Promise<AnalysisClarificationEntry[]> {
    options = await this._readOptions(id, options);

    return clarificationEntries(await this.readClarifications(id, options));
  }

  /**
   * Открытые вопросы (questions) и технические неизвестные (unknowns) последнего
   * триажа. Это мост «триаж → конвейер»: запуск вклеивает их в тикет, и планировщик
   * начинает с них (секция «## Открытые решения»), а не переспрашивает человека с нуля.
   */
  async readOpenQuestions(id: string | number, options: TaskTargetOptions = {}) {
    options = await this._readOptions(id, options);

    const analysis = await this._readJson(await this._readPath(id, 'json', options));
    if (!analysis) return null;
    const clean = (v: unknown) => (Array.isArray(v) ? v.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()) : []);
    const answered = await this.answeredQuestions(id, options);
    const questions = normalizeAnalysisQuestions(analysis.questions)
      .filter((question) => !answered.ids.has(question.id) && !answered.keys.has(questionKey(question.text)))
      .map((question) => question.text);
    const unknowns = clean(analysis.unknowns);
    return questions.length || unknowns.length ? { questions, unknowns } : null;
  }

  /**
   * Что по задаче уже решено. Отвеченным вопрос считается и по идентификатору, и по
   * смыслу текста: заход триажа переписывает questions[] целиком, и без второго ключа
   * тот же вопрос в новой формулировке снова открыт, а ответ человека потерян.
   */
  async answeredQuestions(
    id: string | number, options: TaskTargetOptions = {},
  ): Promise<{ ids: Set<string>; keys: Set<string> }> {
    options = await this._readOptions(id, options);

    const entries = (await this.readClarificationEntries(id, options))
      .filter((entry) => entry.status === 'answered');

    return {
      ids: new Set(entries.map((entry) => entry.questionId)),
      keys: new Set(entries.map((entry) => questionKey(entry.questionText)).filter(Boolean)),
    };
  }

  /**
   * Закрытые вопросы прошлых заходов парами «вопрос → ответ» для промпта триажа.
   * Без них разведчик видит в уточнениях только реплики без вопросов и штатно задаёт
   * те же вопросы снова. Записи без сохранённого текста вопроса (старые файлы) сюда
   * не попадают: пара без вопроса промпту бесполезна.
   */
  async readAnsweredQuestions(
    id: string | number, options: TaskTargetOptions = {},
  ): Promise<TriageAnsweredQuestion[]> {
    options = await this._readOptions(id, options);

    const answers: TriageAnsweredQuestion[] = [];

    for (const entry of await this.readClarificationEntries(id, options)) {
      if (entry.status !== 'answered' || !entry.questionText) {
        continue;
      }
      const answer = [
        entry.selectionLabels.length ? `Выбрано: ${entry.selectionLabels.join('; ')}` : '',
        entry.text,
        entry.proof.length ? `Основание: ${entry.proof.join('; ')}` : '',
      ].filter(Boolean).join('. ');
      if (!answer) {
        continue;
      }
      answers.push({ question: entry.questionText, answer, actor: entry.actor });
    }
    return answers;
  }

  /**
   * Свободное уточнение остаётся в пакете выбранной задачи.
   * Числовой вызов сохраняет прежнее чтение истории без переноса файлов.
   */
  async appendClarification(
    id: string | number, text: string, options: TaskTargetOptions = {},
  ): Promise<string> {
    options = await this._readOptions(id, options);

    const stamp = new Date().toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
    const cur = await this.readClarifications(id, options);

    await fs.mkdir(path.dirname(this._paths(id, options).clarify), { recursive: true });
    await fs.writeFile(
      this._paths(id, options).clarify,
      `${cur}${cur ? '\n' : ''}## ${stamp}\n${text.trim()}\n`,
    );

    return this.readClarifications(id, options);
  }

  /**
   * Сервер сверяет вопрос, варианты и token вложения с текущей оценкой, сам назначает
   * actor/status и дописывает единственный локальный clarification markdown.
   */
  async appendClarificationBatch(
    id: string | number,
    answers: ClarificationAnswer[],
    { actor = 'human', ...options }: TaskTargetOptions & { actor?: 'human' | 'grigdesk-arbiter' } = {},
  ): Promise<ClarificationBatchResult> {
    options = await this._readOptions(id, options);

    const analysis = await this._readJson(await this._readPath(id, 'json', options));
    const questions = new Map(
      normalizeAnalysisQuestions(analysis?.questions).map((question) => [question.id, question]),
    );
    if (!Array.isArray(answers) || !answers.length) {
      return { ok: false, error: 'empty_answers' };
    }

    const entries: AnalysisClarificationEntry[] = [];
    for (const answer of answers) {
      const question = questions.get(boundedText(answer?.questionId, 100));
      if (!question) {
        return { ok: false, error: 'invalid_question' };
      }
      const allowedOptions = new Set(question.options.map((option) => option.id));
      const selection = Array.isArray(answer?.optionIds)
        ? answer.optionIds.map((value) => boundedText(value, 100)).filter(Boolean)
        : [];
      if (selection.some((optionId) => !allowedOptions.has(optionId))) {
        return { ok: false, error: 'invalid_option' };
      }

      const attachments = [];
      for (const attachment of Array.isArray(answer?.attachments) ? answer.attachments : []) {
        if (Object.hasOwn(attachment || {}, 'path')) {
          return { ok: false, error: 'invalid_attachment' };
        }
        const resolved = await resolveChatAttachment(
          path.join(this.config.chatsDir || '', 'attachments'),
          attachment?.file,
        );
        if (!resolved) {
          return { ok: false, error: 'invalid_attachment' };
        }
        attachments.push({
          file: resolved.file,
          name: boundedText(attachment?.name, 180) || resolved.file,
        });
      }

      const machine = actor === 'grigdesk-arbiter';
      const status = machine && answer?.status === 'human_required'
        ? 'human_required'
        : 'answered';
      const selectionLabels = selection
        .map((optionId) => question.options.find((option) => option.id === optionId)?.label || '')
        .filter(Boolean);
      entries.push({
        id: boundedText(answer?.id, 100) || `answer-${randomUUID()}`,
        questionId: question.id,
        questionText: question.text,
        actor: machine ? 'grigdesk-arbiter' : 'human',
        status,
        selection,
        selectionLabels,
        text: status === 'human_required' ? '' : boundedText(answer?.text, 6000),
        attachments,
        proof: machine && Array.isArray(answer?.proof)
          ? answer.proof.map((value: unknown) => boundedText(value, 500)).filter(Boolean)
          : [],
      });
    }

    const current = await this.readClarifications(id, options);
    const blocks = entries.map((entry: AnalysisClarificationEntry) => {
      const heading = entry.actor === 'grigdesk-arbiter'
        ? 'Разбор арбитра — машинный'
        : 'Ответ человека';
      const marker = Buffer.from(JSON.stringify(entry)).toString('base64url');
      return `${clarificationBlock(entry, heading)}\n<!-- grigdesk-clarification:v1 ${marker} -->`;
    });
    const next = `${current}${current ? '\n' : ''}${blocks.join('\n\n')}\n`;

    await fs.mkdir(path.dirname(this._paths(id, options).clarify), { recursive: true });
    await fs.writeFile(this._paths(id, options).clarify, next);
    return { ok: true, text: next, entries };
  }

  /**
   * Статус и серверная принадлежность каталога переживают рестарт очереди.
   * Атомарная публикация не оставляет читаемый наполовину JSON.
   */
  async _writeStatus(
    id: string | number, st: Record<string, unknown>, options: TaskTargetOptions = {},
  ): Promise<void> {
    const p = this._paths(id, options).status;

    await fs.mkdir(path.dirname(p), { recursive: true });

    if (options.source) {
      const metadata = path.join(path.dirname(p), 'source.json');
      const temporary = path.join(path.dirname(p), `source.${randomUUID()}.json.tmp`);

      try {
        await fs.writeFile(temporary, JSON.stringify({ source: options.source }));
        await fs.rename(temporary, metadata);
      } finally {
        await fs.rm(temporary, { force: true });
      }
    }

    await fs.writeFile(p + '.tmp', JSON.stringify({
      task: Number(id),
      ...st,
      source: options.source,
      legacyFallback: options.legacyFallback,
    }, null, 2));
    await fs.rename(p + '.tmp', p);
  }

  async _readJson(p: string): Promise<any> {
    try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return null; }
  }

  /**
   * Оценка внешней задачи использует профиль машины и общий кеш профиля.
   * Старые задачи и вызовы без номера сохраняют прежний выбор глобального профиля.
   */
  async profile(_id?: string | number, _options: TaskTargetOptions = {}) {
    if (!this._profile) {
      const name = this.config.factoryProfile
        || (await this.factoryState.primaryProfile().catch(() => '')) || '';
      this._profile = { name, ...await loadTriageProfile(this.config, name) };
    }
    return this._profile;
  }

  /**
   * Опубликованный каталог маршрутов профиля. Он нужен дважды: промпту — чтобы триаж
   * не называл род работы, которого у профиля нет, и политике — чтобы не рекомендовать
   * маршрут, которого движок не примет. Каталога нет — просто работаем без рекомендации.
   */
  async _routeCatalog(profileName: string): Promise<any> {
    if (!profileName || typeof this.factoryState?.catalog !== 'function') {
      return null;
    }
    try {
      return await this.factoryState.catalog(profileName);
    } catch {
      return null;
    }
  }

  /**
   * Расширенная сводка сохраняет пары, а старый вход проецирует только дефолтную доску.
   * Безымянные файлы остаются отдельными строками до явной новой оценки.
   */
  async list({ sources = false }: { sources?: boolean } = {}): Promise<AnalysisRow[]> {
    await this._ready;

    const rows: AnalysisRow[] = [];
    let defaultSource: string | undefined;

    if (!sources) {
      try {
        defaultSource = (await this.tracker?.context?.())?.source;
      } catch {
        // Без трекера доступна прежняя числовая сводка.
      }
    }

    for (const { dir, source } of await this._packageDirs()) {
      if (!sources && source && source !== defaultSource) {
        continue;
      }

      const ids = new Set((await fs.readdir(dir))
        .map((file) => file.match(/^t(\d+)\.(analysis|status)\.json$/)?.[1]).filter(Boolean));

      for (const id of ids) {
        const detail = await this.get(id!, { source, rootOnly: source === undefined });
        const row: AnalysisRow = {
          task: Number(id),
          analysis: detail.analysis,
          status: detail.status,
          ...(sources && source ? { source } : {}),
        };

        if (!sources) {
          if (row.status) {
            const { source: _source, ...status } = row.status;

            row.status = status;
          }

          const previous = rows.findIndex((entry) => entry.task === row.task);

          if (previous >= 0) {
            rows.splice(previous, 1);
          }
        }

        rows.push(row);
      }
    }

    return rows.sort((a, b) => b.task - a.task);
  }

  /**
   * Деталь объединяет оценку, разведноту и статус только выбранной пары.
   * Старые вызовы сохраняют чтение числового пакета без миграции.
   */
  async get(id: string | number, options: TaskTargetOptions = {}): Promise<AnalysisDetail> {
    await this._ready;
    options = await this._readOptions(id, options);

    const [analysis, storedStatus] = await Promise.all([
      this._readJson(await this._readPath(id, 'json', options)),
      this._readJson(await this._readPath(id, 'status', options)),
    ]);
    const { legacyFallback: _legacy, ...publicStatus } = storedStatus || {};
    const status = storedStatus ? publicStatus : null;
    let note = null;

    try {
      note = await fs.readFile(await this._readPath(id, 'note', options), 'utf8');
    } catch {
      // Разведноты может не быть.
    }

    const live = this._jobs.get(taskReferenceKey({ id, source: options.source }));
    const normalizedAnalysis = analysis ? {
      ...analysis,
      questions: normalizeAnalysisQuestions(analysis.questions),
      scope: normalizeAnalysisScope(analysis.scope),
    } : analysis;

    return {
      task: Number(id),
      ...(options.source ? { source: options.source } : {}),
      analysis: normalizedAnalysis,
      note,
      stale: normalizedAnalysis ? await this._staleFiles(normalizedAnalysis) : null,
      status: live ? { ...(status || {}), task: Number(id), state: live } : status,
    };
  }

  /**
   * Протухание анализа: какие из его files[] изменились в репо с момента оценки.
   * Движение master само по себе не сигнал (коммиты летят часто) — сигнал только
   * пересечение диффа с файлами, на которые опирается оценка. Оценку по снимку
   * сверяем с той же веткой origin, по рабочей копии — с её HEAD.
   */
  async _staleFiles(analysis: any): Promise<string[]> {
    const repos: Record<string, Partial<AnalysisRepoRecord>> = analysis.repos || {};
    const files: string[] = (analysis.files || []).map(String);
    const perRepo = await Promise.all(Object.entries(repos).map(async ([key, r]) => {
      const changed = r?.sha && r?.dir ? await this._changedSince(r.dir, r.sha, r.ref) : null;
      const prefix = `${key}:`;

      return changed
        ? files.filter((f) => f.startsWith(prefix) && changed.has(f.slice(prefix.length)))
        : [];
    }));

    return perRepo.flat();
  }

  /**
   * Изменённые файлы sha..ref (по умолчанию HEAD) с кешем: анализы одной волны делят
   * ревизию. Переименование считается удалением старого пути — для протухания так
   * точнее, а git не тратит время на поиск переименований.
   */
  async _changedSince(dir: string, sha: string, ref = 'HEAD'): Promise<Set<string> | null> {
    const key = `${dir}|${sha}|${ref}`;
    const now = Date.now();
    const cache = this._diffCache ??= new Map();
    const hit = cache.get(key);

    if (hit && now - hit.at < DIFF_CACHE_MS) {
      return hit.files;
    }

    const diff = await git(dir, ['diff', '--no-renames', '--name-only', `${sha}..${ref}`], 10000);
    const files = diff.ok ? new Set(diff.out.split('\n').filter(Boolean)) : null;

    // Просроченные записи вычищаются здесь же: иначе ревизия каждой волны жила бы до рестарта.
    for (const [stale, entry] of cache) {
      if (now - entry.at >= DIFF_CACHE_MS) {
        cache.delete(stale);
      }
    }

    cache.set(key, { at: now, files });

    return files;
  }

  /**
   * Человек скрывает неудачный статус конкретной пары, сохраняя оценку.
   * Живая очередь той же пары защищена от удаления статуса.
   */
  async dismiss(id: string | number, options: TaskTargetOptions = {}): Promise<QueueResult> {
    await this._ready;
    id = String(id);
    options = await this._readOptions(id, options);

    const key = taskReferenceKey({ id, source: options.source });

    if (this._jobs.has(key)) {
      return { outcome: 'busy' };
    }

    await fs.rm(this._paths(id, options).status, { force: true });
    return { outcome: 'dismissed' };
  }

  /**
   * Постановка подтверждает источник до записи durable статуса и запуска worker.
   * Дедуп учитывает пару: одинаковые номера разных досок имеют отдельные задания.
   */
  async enqueue(id: string | number, options: TaskTargetOptions = {}): Promise<QueueResult> {
    await this._ready;
    id = String(id);
    if (!this.pluginEnabled('analysis')) {
      return { outcome: 'plugin_disabled' };
    }

    const target = await resolveTaskTarget(this.config, this.tracker, id, options);

    options = {
      source: target.source,
      legacyFallback: options.legacyFallback ?? options.source === undefined,
    };

    const key = taskReferenceKey({ id, source: options.source });

    if (this._jobs.has(key)) {
      return {
        outcome: this._jobs.get(key) === 'running' ? 'already_running' : 'already_queued',
      };
    }

    this._references.set(key, { id, options });
    this._jobs.set(key, 'queued');
    await this._writeStatus(id, { state: 'queued', queuedAt: Date.now() }, options);
    this._queue.push(key);
    this._pump();
    return { outcome: 'queued', position: this._queue.length };
  }

  /**
   * Восстановленные задачи получают доступ к исполнителям после миграции модели.
   * На каждом запуске очередь проверяет состояние плагина и свободные места.
   */
  _pump() {
    if ((this.starting && !this._started) || !this.pluginEnabled('analysis')) {
      return;
    }
    // Конкуренция настраиваемая: большая очередь при одном воркере обрабатывается часами.
    const max = Math.max(1, Number(this.config.analysisConcurrency) || 1);
    this._active = this._active || 0;

    while (this._active < max && this._queue.length) {
      const key = this._queue.shift()!;
      const { id, options } = this._references.get(key)!;
      this._active += 1;

      let result: { ok: boolean } | null = null;

      this.analyze(id, options)
        .then((value) => {
          result = value;
        })
        .catch((e: unknown) => this.log?.error(
          { task: id, err: failureText(e) },
          'триаж упал вне раннера',
        ))
        .finally(() => {
          const reference = this._references.get(key)?.options || options;

          this._jobs.delete(key);
          this._references.delete(key);
          this._active = (this._active ?? 1) - 1;
          this._pump();

          if (result?.ok) {
            Promise.resolve(this.onAnalyzed?.(id, reference)).catch((error: unknown) => {
              this.log?.warn(
                { task: id, err: failureText(error) },
                'авторазбор вопросов не запущен',
              );
            });
          }
        });
    }
  }

  pluginToggled(enabled: boolean): void {
    if (enabled) {
      this._pump();
    }
  }

  /**
   * Worker повторно подтверждает принятого владельца до модели и публикации.
   * Ошибка остаётся в пакете этой пары и не запускает поиск на другой доске.
   */
  async analyze(
    id: string | number, options: TaskTargetOptions = {},
  ): Promise<{ ok: boolean; error?: unknown }> {
    await this._ready;
    id = String(id);

    let p = this._paths(id, options);
    const startedAt = Date.now();
    if (!this.pluginEnabled('analysis')) {
      return { ok: false, error: 'plugin_disabled' };
    }

    const key = taskReferenceKey({ id, source: options.source });
    const managed = this._jobs.has(key);
    const original = options;
    const originalStatus = p.status;
    let staging = null;
    let lease: TriageSourceLease | null = null;

    try {
      const target = await resolveTaskTarget(this.config, this.tracker, id, options);

      options = {
        ...options,
        source: target.source,
        legacyFallback: options.legacyFallback ?? options.source === undefined,
      };
      p = this._paths(id, options);

      if (managed) {
        this._jobs.set(key, 'running');
        this._references.set(key, { id, options });
      }

      await this._writeStatus(id, { state: 'running', startedAt }, options);

      const selected = await this._resolveRunSelection();
      if (!selected.ok) {
        throw Object.assign(new Error(selected.error), { analysisCode: selected.error });
      }

      const profile = await this.profile(id, options);
      const gitRefresh = await this._refreshBeforeRun(id, profile);
      // Оцениваем тот код, с которого начнёт конвейер: у isolated-профиля это снимок
      // интеграционной ветки, а не рабочая копия человека (lib/analysis/triageSource.ts).
      lease = await this._sources.acquire(profile);

      const { repos: sources, roots } = lease;
      const ticket = await this._fetchTicket(id, options);
      staging = await fs.mkdtemp(path.join(this.dir, `.t${id}.run-`));
      const inputDir = path.join(staging, 'input');
      const outputDir = path.join(staging, 'output');
      await Promise.all([
        fs.mkdir(inputDir),
        fs.mkdir(outputDir),
      ]);

      const clarifications = await this._materializeClarifications(id, inputDir, options);
      const outputJson = path.join(outputDir, `t${id}.analysis.json`);
      const outputNote = path.join(outputDir, `t${id}.md`);
      const catalog = await this._routeCatalog(profile.name);
      const prompt = buildTriagePrompt({
        task: id,
        title: ticket.title,
        description: ticket.description,
        comments: ticket.comments,
        clarifications,
        answered: await this.readAnsweredQuestions(id, options),
        discussion: await this._discussion(id, ticket, options),
        profile,
        sources,
        routeChoice: {
          kinds: parseRouteMap(profile.routeMap).kinds,
          routes: (catalog?.routes || []).map((routeId: string) => ({
            id: routeId,
            title: catalog.routeOptions?.[routeId]?.title || '',
          })),
        },
        jsonPath: outputJson,
        notePath: outputNote,
      });
      const readableRoots = await this._readableRoots([...roots, inputDir]);
      const workspaceAccess = {
        readableRoots,
        writableRoots: [await fs.realpath(outputDir)],
        networkAccess: false,
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true,
        allowExternalMcp: false,
        allowBash: false,
        tools: ['Read', 'Glob', 'Grep', 'Write', 'Edit', 'repo_history'],
      };
      const workTools = createRepoHistoryTools(sources);
      const workIpc = selected.executor.workToolsTransport === 'mcp'
        ? await createWorkIpc({ workTools, root: staging })
        : null;
      let run;

      if (target.context) {
        target.tracker?.assertContext(target.context);
      }

      try {
        run = await selected.executor.run({
          config: this.config,
          env: this.claudeAuth ? this.claudeAuth.env() : process.env,
          message: prompt,
          prompt,
          cwd: outputDir,
          model: selected.model,
          effort: selected.effort,
          sessionId: null,
          permissionMode: 'acceptEdits',
          providerSettings: this.prefs?.read?.().providerSettings?.[String(selected.provider)] || {},
          workspaceAccess,
          workTools,
          ...(workIpc ? { mcpConfig: { mcpServers: { 'grigdesk-work': workIpc.mcpServer } } } : {}),
        });
      } finally {
        await workIpc?.close().catch(() => {});
      }
      const analysis = await this._readJson(outputJson);
      if (!analysis || Number(analysis.task) !== Number(id)) {
        throw new Error(`агент не записал валидный ${path.basename(outputJson)}`);
      }
      const normalized = {
        ...analysis,
        task: Number(id),
        questions: normalizeAnalysisQuestions(analysis.questions),
        scope: normalizeAnalysisScope(analysis.scope),
      };

      await this._enrich(outputJson, normalized, {
        ticket,
        profile,
        catalog,
        run,
        startedAt,
        selected,
        sources,
        gitRefresh,
      });

      if (target.context) {
        target.tracker?.assertContext(target.context);
      }

      await fs.rename(outputJson, p.json);
      if (await fs.stat(outputNote).then(() => true, () => false)) {
        await fs.rename(outputNote, p.note);
      }

      const status = {
        state: 'done',
        startedAt,
        finishedAt: Date.now(),
        durationMs: Date.now() - startedAt,
      };

      await this._writeStatus(id, status, options);

      if (managed && originalStatus !== p.status) {
        await this._writeStatus(id, status, original);
      }

      this.log?.info({ task: id, ms: Date.now() - startedAt, cost: run.cost }, 'триаж готов');

      return { ok: true };
    } catch (e) {
      const failure = e !== null && typeof e === 'object' ? e as { analysisCode?: unknown } : {};
      const error = failure.analysisCode || failureText(e).slice(0, 600);

      const status = {
        state: 'failed',
        startedAt,
        finishedAt: Date.now(),
        error,
      };

      await this._writeStatus(id, status, options);

      if (managed && originalStatus !== p.status) {
        await this._writeStatus(id, status, original);
      }

      this.log?.warn({ task: id, err: failureText(e) }, 'триаж упал');
      return { ok: false, error };
    } finally {
      lease?.release();

      if (staging) {
        await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  /**
   * Обновление репозиториев перед заходом — правило GrigDesk, выключается в настройках.
   * Итог не старше REFRESH_MAX_AGE_MS переиспользуется, идущий fetch ждут, а не читают
   * код посреди него (общий механизм в lib/gitRefresh.ts).
   */
  async _refreshBeforeRun(id: string, profile: TriageProfile): Promise<RepoRefreshResult[] | null> {
    if (!this.prefs?.read().gitRefreshBeforeRun) {
      return null;
    }

    const result = await refreshRepos(profile.repos, { maxAgeMs: REFRESH_MAX_AGE_MS });

    this.log?.info({ task: id, gitRefresh: result }, 'репозитории обновлены перед триажем');

    return result;
  }

  async _resolveRunSelection() {
    const setting = this.pluginSettings('analysis')?.triageModel;
    if (!setting) {
      return {
        ok: false,
        error: this._legacyMigrationUnavailable
          ? 'analysis_model_unavailable'
          : 'analysis_model_unset',
      };
    }

    const registry = await this.providerRegistry();
    const resolved = resolveModelRef(setting, registry) as {
      ok: boolean;
      modelRef?: { provider: string; model: string };
      model?: { efforts?: unknown };
    };
    if (!resolved.ok || !resolved.modelRef) {
      return { ok: false, error: 'analysis_model_unavailable' };
    }
    const executor = await this.executorFor(resolved.modelRef.provider);
    if (!await supportsScopedWorkspace(executor, this.config)) {
      return { ok: false, error: 'analysis_model_unsafe' };
    }

    const efforts: unknown[] | null = Array.isArray(resolved.model?.efforts)
      ? resolved.model.efforts
      : null;
    const requestedEffort = boundedText((setting as { effort?: unknown }).effort, 80) || null;
    const effort = requestedEffort && efforts?.includes(requestedEffort) ? requestedEffort : null;
    return {
      ok: true,
      provider: resolved.modelRef.provider,
      model: resolved.modelRef.model,
      effort,
      warning: requestedEffort && effort === null ? 'analysis_effort_unavailable' : null,
      executor,
    };
  }

  /**
   * Канонические каталоги, открытые агенту на чтение: код захода из аренды и его входные
   * файлы. Несуществующие пропускаются, дубли по realpath схлопываются.
   */
  async _readableRoots(paths: readonly string[]): Promise<string[]> {
    const roots: string[] = [];

    for (const value of paths.filter(Boolean)) {
      const canonical = await fs.realpath(value).catch(() => null);

      if (canonical && !roots.includes(canonical)) {
        roots.push(canonical);
      }
    }

    return roots;
  }

  /**
   * К конкретному запуску копируются только token-ы из локальных server-owned marker-ов.
   * В prompt попадает путь копии; общий каталог вложений исполнителю не раскрывается.
   */
  async _materializeClarifications(
    id: string | number, inputDir: string, options: TaskTargetOptions = {},
  ): Promise<string> {
    const markdown = await this.readClarifications(id, options);
    const lines = [];
    const root = path.join(this.config.chatsDir || '', 'attachments');

    /**
     * Копирует проверенный файл во входную папку запуска. Запасное имя берётся с диска,
     * чтобы служебный префикс месяца из идентификатора не попадал в имя копии.
     */
    const copyResolved = async (sourcePath: string, requestedName?: unknown) => {
      const storedName = path.basename(sourcePath);
      const name = path.basename(String(requestedName || storedName));
      const safeName = name && name !== '.' && name !== '..' ? name : storedName;
      let target = path.join(inputDir, safeName);

      if (await fs.stat(target).then(() => true, () => false)) {
        target = path.join(inputDir, `${lines.length + 1}-${safeName}`);
      }

      await fs.copyFile(sourcePath, target);
      lines.push(`[приложено фото: ${target}]`);
    };

    for (const entry of clarificationEntries(markdown)) {
      for (const attachment of entry.attachments) {
        const resolved = await resolveChatAttachment(root, attachment.file);

        if (!resolved) {
          lines.push('[вложение недоступно]');
          continue;
        }

        await copyResolved(resolved.path, attachment.name);
      }
    }

    const legacy = /\[приложено фото:\s*([^\]\n]+)\]/g;
    let sanitized = '';
    let cursor = 0;
    for (const match of String(markdown || '').matchAll(legacy)) {
      sanitized += String(markdown).slice(cursor, match.index);
      const resolved = await resolveLegacyChatAttachment(root, match[1]);

      if (resolved) {
        await copyResolved(resolved.path, resolved.file);
        sanitized += `[старое вложение: ${resolved.file}]`;
      } else {
        sanitized += '[вложение недоступно]';
      }
      cursor = match.index + match[0].length;
    }
    sanitized += String(markdown || '').slice(cursor);
    if (lines.length) {
      sanitized += `${sanitized ? '\n' : ''}${lines.join('\n')}`;
    }
    return sanitized;
  }

  /**
   * Постановка читается у внешнего трекера и нормализуется в обычный текст.
   * Для Б24 сохраняются прежние детали и несистемные комментарии с best effort чтением.
   */
  async _fetchTicket(id: string | number, options: TaskTargetOptions = {}): Promise<any> {
    const target = await resolveTaskTarget(this.config, this.tracker, id, options);
    const detail = objectOrEmpty(await target.tracker!.taskDetail(id));
    let comments = [];

    try {
      const page = objectOrEmpty(await target.tracker!.taskPageData(id));

      comments = (Array.isArray(page.comments) ? page.comments : [])
        .filter((c: any) => !c.isSystem && c.text);
    } catch (e) {
      this.log?.warn(
        { task: id, err: failureText(e) },
        'комментарии задачи не получены — триаж без них',
      );
    }
    return {
      title: detail?.title || `Задача ${id}`,
      description: htmlToText(detail?.description || ''),
      comments,
    };
  }

  /**
   * Переписка по телеграм-ссылкам из тикета — отдельным блоком промпта.
   *
   * Ради этого места разворот и затевался: в рубрике прямым текстом сказано
   * «есть недоступные ссылки t.me — ставь confidence low», то есть задача, вся
   * суть которой лежит в чате, приезжала оценщику заведомо мутной.
   *
   * Оценка задачи не зависит от исправности телеграма: любой отказ здесь — это
   * триаж без переписки, а не упавший триаж.
   */
  async _discussion(id: string | number, ticket: any, options: TaskTargetOptions = {}): Promise<string> {
    if (typeof this.discussion !== 'function') return '';
    const source = [
      ticket.title,
      // Снимаем уже вставленную секцию: цитаты в ней несут те же ссылки, и без
      // этого разворот пережёвывал бы собственный вывод.
      stripDiscussionSection(String(ticket.description || '')),
      ...(ticket.comments || []).map((c: any) => String(c.text || '')),
    ].filter(Boolean).join('\n');
    if (!source.trim()) return '';

    try {
      const view = await this.discussion(source, { project: await this._taskProject(id, options) });
      return view?.text || '';
    } catch (e) {
      this.log?.warn(
        { task: id, err: failureText(e) },
        'триаж: разворот телеграм-ссылок не удался',
      );
      return '';
    }
  }

  /**
   * Проект задачи для allowlist — профиль её ПРОГОНА, как в чате и в тикете.
   *
   * В триаже реестра обычно ещё нет: задачу оценивают до запуска. Это значит
   * «проект неизвестен» — остаётся голый allowlist, и чат обязан быть привязан
   * хоть к чему-то. Брать сюда профиль триажа нельзя: он выводится из активных
   * задач (`primaryProfile`), то есть граница безопасности зависела бы от того,
   * что сейчас бежит на конвейере.
   */
  async _taskProject(id: string | number, options: TaskTargetOptions = {}): Promise<any> {
    try {
      if (options.source && !options.legacyFallback) {
        const index = new FactoryTaskSources(String(this.config.factoryTaskSourcesPath || ''));
        const record = (await index.read()).entries[String(id)];
        const proof = await this.factoryState.readTrustedTicketProof(id);

        if (FactoryTaskSources.verified(record, proof) !== options.source) {
          return null;
        }
      }

      const { registry } = await this.factoryState.readRegistry(id);
      return String(registry?.PROFILE || '').trim() || null;
    } catch {
      return null;
    }
  }

  /**
   * Дописывает в analysis.json то, что агенту знать неоткуда: SHA репо, стоимость, время
   * и рекомендацию маршрута. Маршрут именно здесь, а не в промпте: род работы называет
   * модель, глубину считает политика по её же оценкам, а имена маршрутов знает профиль.
   * Профиль и hash каталога уезжают в файл, чтобы устаревшая рекомендация не применялась
   * к другому каталогу молча.
   */
  async _enrich(
    jsonPath: string,
    analysis: any,
    { ticket, profile, catalog, run, startedAt, selected, sources, gitRefresh }: {
      ticket: any;
      profile: TriageProfile;
      catalog: any;
      run: any;
      startedAt: number;
      selected: any;
      sources: readonly TriageSourceRepo[];
      gitRefresh: RepoRefreshResult[] | null;
    },
  ): Promise<void> {
    const repos: Record<string, AnalysisRepoRecord> = {};

    for (const r of sources) {
      repos[r.key] = {
        dir: r.source,
        sha: r.sha,
        ...(r.ref ? { ref: r.ref } : {}),
        ...(r.note ? { note: r.note } : {}),
      };
    }

    const decision = resolveRoute(analysis, {
      routeMap: profile.routeMap,
      routes: catalog?.routes || [],
    });
    const enriched = {
      ...analysis,
      ...(decision.kind ? { route_kind: decision.kind } : {}),
      // route_guess остаётся именем поля для формы запуска и старых оценок, но теперь
      // это результат политики, а не свободная догадка модели.
      ...(decision.route ? { route_guess: decision.route } : {}),
      route_depth: decision.depth,
      route_reason: decision.reason,
      ...(catalog
        ? { route_profile: profileName(profile), route_catalog_hash: catalog.catalogHash }
        : {}),
      title: ticket.title,
      generated_at: new Date().toISOString(),
      repos,
      meta: {
        provider: selected.provider,
        model: run.actualModel || selected.model,
        effort: selected.effort,
        ...(run.actualModel && run.actualModel !== selected.model
          ? { requestedModel: selected.model }
          : {}),
        ...(selected.warning ? { warning: selected.warning } : {}),
        duration_ms: Date.now() - startedAt,
        cost_usd: run.cost ?? run.costUsd ?? null,
        context_tokens: run.contextTokens ?? null,
        git_refresh: gitRefresh,
      },
    };
    await fs.writeFile(jsonPath, JSON.stringify(enriched, null, 2));
  }
}

/** Описание задачи приходит HTML'ом Битрикса — сводим к тексту для промпта. */
function htmlToText(s: unknown): string {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
