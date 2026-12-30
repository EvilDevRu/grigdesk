// Почему конвейер стоит.
//
// Движок умеет останавливаться САМ: три попытки этапа без результата, два возврата
// в сборку без толку, упавший стенд, нехватка прав на запись статуса. В каждом из
// этих случаев он ставит STALLED_HUMAN=1 и пишет причину строкой в
// logs/tNNNN.stages.log — и на этом всё. GrigDesk флаг читал (`stalledHuman` в сводке
// задачи), но не показывал нигде: единственным индикатором оставалось «○ стоит» по
// живости демона, одинаковое и для доделанной задачи, и для той, что ждёт человека.
//
// REPRO может не воспроизвести баг, движок корректно встанет и позовёт человека,
// но без отдельного признака человек об этом не узнает. Этот модуль достаёт причину из журнала и
// формулирует её так, чтобы по ней было понятно, что делать.
import { stallFailureLabel } from '../../../shared/pipeline/stallPresentation.ts';
import { translate } from '../../../shared/i18n/catalogs.ts';
import type { StallDetails, StallPresentation } from '../../../shared/pipeline/stallPresentation.ts';
import type { FactoryCleanupAction } from '../../../shared/runtime/factoryOwnership.ts';

import { parseStagesLog } from './stagesParse.ts';
import { runnerPreflightDetail } from './factoryRunnerHandoff.ts';
import type { BootstrapStop } from './factoryBootstrapLedger.ts';
import type { NodeVerdictEntry } from './factoryNodeVerdicts.ts';

// Событие журнала в том минимуме, который нужен разбору: когда и что напечатал движок.
export interface StallEvent {
  ts: string;
  event: string;
}

// Что правило вычитало из строки: узел, машинный вид остановки и тексты человеку.
// `outcome` — исход узла, с которым маршрут встал, когда он важен читателю отдельно от
// вида остановки: `exhausted` — тот же объявленный `human`, но без вердикта агента.
interface HaltMatch {
  stage: string | null;
  stop?: string;
  outcome?: 'exhausted' | 'failed' | 'skipped';
  title: string;
  hint: string;
  presentation?: StallPresentation;
}

/**
 * Короткая подпись и полки создаются вместе с правилом остановки.
 * Полный текст остаётся отдельным контрактом для окна этапа и уведомлений.
 */
function presentation(
  reason: string,
  what: string,
  action: string,
  extra: Partial<Omit<StallDetails, 'what' | 'action'>> = {},
): StallPresentation {
  return {
    reason,
    summary: action,
    details: {
      what,
      ...extra,
      action,
    },
  };
}

// Приставка комментария узла, которым route-runtime называет исчерпание бюджета заходов.
// Она же — единственный признак этой остановки в журналах, написанных до 22.09.2026:
// движок дописывал причину в строку остановки не всегда, а комментарий писал всегда.
const EXHAUSTED_COMMENT = 'исчерпан бюджет повторов';
const EXHAUSTED_FAILURE_KEYS = new Map([
  ['no_result', 'core.runnerFailureMissingStageResult'],
  ['limited', 'core.runnerFailureLimitExhausted'],
  ['provider_unavailable', 'core.runnerFailureProviderUnavailable'],
]);

/**
 * Причина остановки, у которой нет вердикта агента: узел исчерпал бюджет заходов, и ни один
 * из них результата не зафиксировал (таймаут, упавший процесс, лежащий провайдер).
 *
 * Собирается в одном месте, потому что источника у неё два: строка журнала (её пишет
 * движок) и комментарий узла в реестре (его пишет route-runtime). Вторым читаются уже
 * остановленные задачи, чья строка написана прежним движком: до этого правила такая
 * остановка попадала в «узел вернул решение человеку» и звала читать замечание, которого
 * агент не писал (t7989: три захода по 30 минут, план записан за 50 секунд до обрыва
 * третьего). Черновик хода при этом лежит в state и достанется следующему заходу.
 */
export function exhaustedCause(stage: string | null, reason: string | null): HaltMatch {
  const named = stage ? `${stage}: ` : '';
  // Приставка в заголовке лишняя: «раннер не получил результат» уже сказало то же самое,
  // а место в строке нужно цифрам. В комментарии узла она остаётся — там свой контекст.
  // Прежняя формулировка движка («раннер не зафиксировал результат», без цифр) — тоже
  // пересказ заголовка: в таком заголовке одна и та же мысль стояла бы дважды.
  const rawDetail = (reason || '')
    .replace(new RegExp(`^${EXHAUSTED_COMMENT}:?\\s*`), '')
    .replace(/^раннер не зафиксировал результат$/, '')
    .trim();
  const failure = rawDetail.match(/последний — (.+)$/u)?.[1];
  const failureKey = failure && EXHAUSTED_FAILURE_KEYS.get(failure);
  const lastFailure = failureKey ? translate(failureKey) : failure ? stallFailureLabel(failure) : undefined;
  const detail = failure ? rawDetail.replace(/последний — .+$/u, () => `последний — ${lastFailure}`)
    : rawDetail;
  const attempts = rawDetail.match(/(\d+) заход(?:а|ов)? без результата/u)?.[1];
  const missingResult = failure === 'no_result';
  const returnToNode = translate('core.runnerFailureReturnForStageResult');
  const genericHint = translate('core.runnerFailureRetryHint');
  const genericAction = translate('core.runnerFailureRetryAction');
  const cause = missingResult
    ? lastFailure
    : 'Агент мог исчерпать время этапа или столкнуться с отказом провайдера.';

  return {
    stage,
    stop: 'human',
    outcome: 'exhausted',
    title: `${named}раннер не получил результат — ${detail || EXHAUSTED_COMMENT}`,
    hint: missingResult ? returnToNode : genericHint,
    presentation: {
      ...presentation(
        'агент не вернул результат',
        detail || 'Бюджет заходов исчерпан, результат узла не получен.',
        missingResult ? returnToNode : genericAction,
        {
          cause,
          retained: 'Если черновик хода записан, он сохраняется и передаётся следующему заходу.',
        },
      ),
      ...(attempts ? { attempts: Number(attempts) } : {}),
      ...(lastFailure ? { lastFailure } : {}),
    },
  };
}

// Правило разбора: регулярка формулировки движка и сборка причины по её группам.
// `weak` — итоговая строка диспетчера («fail-closed (код N)»): она печатается ПОСЛЕ
// строки с настоящей причиной, поэтому первой с конца попадается всегда она. Слабое
// правило не закрывает поиск — точная причина выше в окне выигрывает, а слабое остаётся
// ответом только когда назвать больше нечего.
interface HaltRule {
  re: RegExp;
  build: (m: RegExpExecArray) => HaltMatch;
  weak?: true;
}

// Найденная причина: разобранное правило плюс сама строка журнала и её время.
type StallCause = HaltMatch & { detail: string | null; since: string | null };

// Вход классификатора: реестр задачи, журнал (готовым списком или текстом) и живость демона.
export interface StallInput {
  registry?: Record<string, string | undefined>;
  timeline?: StallEvent[];
  logText?: string;
  daemonAlive: boolean;
  cleanupAction?: FactoryCleanupAction | null;
  skipped?: {
    stage: string;
    attempt: string;
    reason: string | null;
    at: string;
  } | null;
  failure?: {
    stage: string;
    verdict: NodeVerdictEntry;
    rejection: string | null;
  } | null;
  exhausted?: {
    stage: string;
    reason: string | null;
    at: string;
  } | null;
}

// Ответ классификатора. `kind` отделяет объявленную остановку от молчаливого обрыва.
export interface StallInfo extends StallCause {
  kind: 'human' | 'crashed';
  owner?: string | null;
  fails: number | null;
  comment: string | null;
}

/**
 * Диалог и карточка используют одно пояснение текущего события. Прежние движки
 * могли оставить причину только в изменяемой проекции, недоступной арбитру.
 */
export function skippedReason(value: string | null | undefined) {
  return typeof value === 'string' ? value.trim().slice(0, 4000) || null : null;
}

/**
 * В старой карточке пояснение может относиться к другому заходу на этот этап.
 * Показываем его с оговоркой только при совпадении попытки и исхода этапа.
 */
function skippedStage(
  { stage, reason, attempt, at }: NonNullable<StallInput['skipped']>,
  registry: NonNullable<StallInput['registry']>,
): StallInfo {
  const confirmed = skippedReason(reason);
  const fallback = !confirmed && registry.ATTEMPT_ID === attempt && registry[stage] === 'skipped'
    ? skippedReason(registry[`${stage}_COMMENT`]) : null;
  const comment = fallback
    ? translate('core.pipelineStageSkippedRegistry', { comment: fallback }) : confirmed;
  const title = translate('core.pipelineStageSkipped', { stage });
  const hint = translate('core.pipelineStageSkippedHint');
  const detail = comment || translate('core.pipelineStageSkippedNoReason');

  return {
    kind: 'human',
    stop: 'human',
    outcome: 'skipped',
    stage,
    title,
    hint,
    comment,
    detail,
    since: at,
    fails: null,
    presentation: presentation(title, detail, hint),
  };
}

/**
 * Показываем только блокирующие замечания этого захода. Комментарий из реестра
 * может принадлежать прошлому запуску или описывать отвергнутую хостом сдачу.
 */
function submittedFailure({ stage, verdict, rejection }: NonNullable<StallInput['failure']>): StallInfo {
  const environment = verdict.owner === 'environment';
  const findings = verdict.findings.filter((row) => row.severity === 'blocking');
  const comment = rejection || findings.map((row) => row.summary).join('\n').slice(0, 4000) || null;
  const title = rejection ? translate('core.pipelineStageRejected', { stage })
    : environment ? translate('core.pipelineStageEnvironment', { stage })
      : translate('core.pipelineStageFailed', { stage });
  const hint = environment ? translate('core.pipelineStageEnvironmentHint')
    : translate('core.pipelineStageReviewHint');
  const reason = environment ? translate('core.pipelineStageEnvironmentReason') : title;

  return {
    kind: 'human',
    stop: 'human',
    outcome: 'failed',
    stage,
    title,
    hint,
    owner: verdict.owner,
    comment,
    detail: comment,
    since: verdict.at,
    fails: null,
    presentation: presentation(reason, comment || title, hint),
  };
}

/**
 * Вопрос разведки берётся из trusted stop, даже если stdout или pipeline не обновились.
 * Арбитр main cursor не получает эту остановку; ответ привязан к bootstrap visit.
 */
export function bootstrapStall(stop: BootstrapStop | null | undefined, environmentError = '') {
  if (!stop || stop.state === 'running') {
    return null;
  }

  return {
    kind: 'human' as const,
    phase: 'bootstrap' as const,
    stage: 'SCOUT',
    node: 'scout',
    stop: 'human',
    outcome: stop.outcome,
    title: stop.state === 'answered'
      ? 'SCOUT: ответ сохранён, можно продолжить'
      : 'SCOUT: нужен ответ человека',
    hint: environmentError || 'Ответь на вопрос разведки; основной маршрут начнётся после успешного SCOUT.',
    detail: stop.reason,
    since: stop.at,
    fails: null,
    comment: stop.reason,
    arbitrable: false,
    arbiter: null,
    bootstrap: stop,
    environmentError: environmentError || null,
    presentation: presentation(
      stop.state === 'answered' ? 'ответ сохранён' : 'нужен ответ человека',
      stop.reason,
      stop.state === 'answered' ? 'Продолжите прогон с записанным ответом.' : 'Ответьте на вопрос разведки.',
      {
        ...(environmentError ? { cause: environmentError } : {}),
        ...(stop.state === 'answered' && stop.decision ? { retained: 'Ответ человека записан.' } : {}),
      },
    ),
  };
}

// Формулировки движка (lib/core.sh) → человеческая причина и что с ней делать.
// Порядок не важен: ищем с конца журнала, берём первое совпадение.
const HALT_RULES: readonly HaltRule[] = [
  {
    re: /^([A-Z][A-Z0-9_]*): runner_selection_unavailable — (.+)$/u,
    build: (match) => {
      const [, stage, reason = ''] = match;
      const hint = translate('core.runnerSelectionResumeHint');
      const detail = runnerPreflightDetail(reason) || reason;

      return {
        stage: stage ?? null,
        title: `${stage}: смена исполнителя`,
        hint,
        presentation: presentation('смена исполнителя', detail, hint),
      };
    },
  },
  {
    re: /^([A-Z][A-Z0-9_]*): runner_control_(start_failed|unconfirmed) — (.+)$/u,
    build: (match) => {
      const [, stage, outcome, reason = ''] = match;
      const hint = outcome === 'start_failed'
        ? 'Исправьте профильный канал и продолжите прогон.'
        : 'Проверьте завершение профильного канала по журналу запуска.';

      return {
        stage: stage ?? null,
        stop: 'human',
        title: `${stage}: не запущен профильный канал исполнителя`,
        hint,
        presentation: presentation('сбой подготовки исполнителя', reason, hint),
      };
    },
  },
  {
    re: /^([A-Z][A-Z0-9_]*): runner_(?:idle_timeout|timeout_ceiling) — (.+)$/u,
    build: (match) => {
      const [, stage, reason = ''] = match;
      const hint = translate('core.runnerFailureInspectLog');

      return {
        stage: stage ?? null,
        stop: 'human',
        title: `${stage}: ${reason}`,
        hint,
        presentation: presentation(translate('core.runnerActivityTimeout'), reason, hint),
      };
    },
  },
  {
    re: /^([A-Z][A-Z0-9_]*): браузерный транспорт не запущен — (browser_[a-z_]+)$/u,
    build: (m) => ({
      stage: m[1] ?? null,
      stop: 'browser-transport',
      title: `${m[1]}: браузерный транспорт не запущен — ${m[2]}`,
      hint: 'исправь браузерный транспорт и повтори resume; агент ещё не запускался',
      presentation: presentation(
        'не запущен браузерный транспорт',
        `Подготовка браузерного транспорта остановилась: ${m[2]}.`,
        'Исправьте транспорт и продолжите прогон.',
        { retained: 'Агент ещё не запускался, бюджет повторов узла сохранён.' },
      ),
    }),
  },
  // Причина после тире — та самая, что движок вычислил в no_progress_reason
  // (повтор набора / осцилляция / расширение области). Раньше она оседала только
  // в immutable ledger, и человек читал generic-подсказку про «повтор ИЛИ
  // осцилляцию» в момент, когда движок точно знал, что именно произошло.
  {
    re: /^([A-Z][A-Z0-9_]*): маршрут остановлен: no-progress(?: — (.+))?$/,
    build: (m) => ({
      stage: m[1] ?? null,
      // Машинный вид остановки. Заголовок и подсказка — человеку, а решение «можно ли
      // отдать это арбитру» обязано приниматься по типу, а не по разбору русского текста.
      stop: 'no-progress',
      presentation: presentation(
        'исправления не сняли замечания',
        m[2] || 'Блокирующие замечания пережили ремонт.',
        'Разберите замечания или верните узел с указанием, что считать отложенным.',
      ),
      title: m[2]
        ? `${m[1]}: ${m[2]}`
        : `${m[1]}: исправления не меняют набор замечаний`,
      hint: 'блокирующие замечания пережили ремонт — либо реши их вручную, либо верни узел с указанием, что считать отложенным',
    }),
  },
  {
    re: /^([A-Z][A-Z0-9_]*): маршрут остановлен: rewind-limit(?: — (.+))?$/,
    build: (m) => ({
      stage: m[1] ?? null,
      stop: 'rewind-limit',
      presentation: presentation(
        'исчерпан лимит возвратов',
        m[2] || 'Достигнут защитный лимит возвратов.',
        'Посмотрите комментарий и выберите точку возврата вручную.',
        { cause: 'Старый этап мог не передать типизированные замечания.' },
      ),
      title: m[2]
        ? `${m[1]}: ${m[2]}`
        : `${m[1]}: исчерпан защитный лимит возвратов`,
      hint: 'старый этап не передал typed findings — посмотри комментарий и выбери точку возврата вручную',
    }),
  },
  // Режим «цикл»: кандидат ведущего прошёл сторожа, но потолок кругов профиля исчерпан.
  // Это не авария и не вопрос о задаче: владелец поднимает PROFILE_LOOP_MAX_ROUNDS и
  // жмёт «продолжить» — движок исполнит тот же кандидат и спишет круг.
  {
    re: /^([A-Z][A-Z0-9_]*): маршрут остановлен: loop-ceiling(?: — (.+))?$/,
    build: (m) => ({
      stage: m[1] ?? null,
      stop: 'loop-ceiling',
      presentation: presentation(
        'исчерпан лимит кругов',
        m[2] || 'Достигнут потолок кругов цикла.',
        'Поднимите лимит PROFILE_LOOP_MAX_ROUNDS в профиле и продолжите прогон.',
      ),
      title: m[2]
        ? `${m[1]}: ${m[2]}`
        : `${m[1]}: исчерпан потолок кругов цикла`,
      hint: 'подними PROFILE_LOOP_MAX_ROUNDS в профиле и нажми «продолжить» — цикл пойдёт с того же места',
    }),
  },
  // Узел сам вернул решение человеку: маршрут объявил `stop: human` в `on`/`onFailure`
  // по классу провала, который назвал агент (`verdict.owner`). Это САМАЯ частая
  // объявленная остановка — 2785 переходов против 184 `done` по всем опубликованным
  // каталогам, — и до 28.08.2026 её не ловило ни одно правило: движок писал её голой
  // строкой без узла. Человек видел «причина не нашлась в журнале» ровно там, где узел
  // и его развёрнутое замечание уже лежали в журнале попытки.
  //
  // Арбитру такая остановка не отдаётся намеренно: `ARBITRABLE_STOPS` держит только
  // `no-progress`, а класс `human` означает, что решение не выводится из вердиктов дуги.
  // Поле `stop` заполняется всё равно — вид остановки нужен и тому, кто её показывает.
  // Та же остановка `human`, но развилку отдал не агент, а хост: агент сдал `done`, сторож
  // доказательств (evidence-хук профиля) сдачу отверг. Повтор зависит от версии движка.
  // Подсказка «прочитай замечание узла» здесь вредна — замечание агента рапортует об успехе.
  // Движок кладёт причину в саму строку остановки (t8702: в manifest тестов попал файл,
  // который VERIFY не исполняет, а человек собирал причину по route-v2.log).
  {
    re: /^([A-Z][A-Z0-9_]*): маршрут остановлен: human — сторож отверг сдачу — (.+)$/,
    build: (m) => ({
      stage: m[1] ?? null,
      stop: 'human',
      title: `${m[1]}: сторож отверг сдачу — ${m[2]}`,
      presentation: presentation(
        'проверка не приняла результат', m[2] || 'Сторож отверг сдачу.',
        'Разберите отказ и верните узел с указанием.',
        { cause: 'Возможна ошибка сдачи, охвата проверки или самого сторожа.' },
      ),
      hint: 'хост отклонил сдачу агента. Разберите причину и верните узел через «Перейти сюда» с указанием.',
    }),
  },
  // Та же остановка `human`, но развилки нет вовсе: узел исчерпал бюджет заходов, и ни один
  // из них результата не зафиксировал (таймаут, упавший процесс, лежащий провайдер).
  // Причину с цифрами — сколько заходов и чем кончился последний — пишет route-runtime в
  // комментарий узла, а движок повторяет её в строке остановки. До этого такая строка
  // была голой, попадала в правило ниже, и карточка отправляла «читать замечание узла»,
  // которого агент не писал (t7989: три захода по 30 минут, план записан за 50 секунд до
  // обрыва третьего). Черновик хода при этом лежит в state: «продолжить» переиграет узел
  // с него, а не с нуля.
  {
    re: /^([A-Z][A-Z0-9_]*): маршрут остановлен: human — (исчерпан бюджет повторов.*)$/,
    build: (m) => exhaustedCause(m[1] ?? null, m[2] ?? null),
  },
  // Совместимость с текстовыми журналами без подтверждённого события.
  // Узел отчитался failed/environment, и движок НЕ стал повторять заход: тот же
  // исполнитель в той же среде даст тот же отказ (инцидент 07.11.2026: пять заходов
  // xhigh подряд на SHIP с codex, ни один повтор ничего не вылечил — песочница не
  // пишет git-метаданные linked worktree). Причину движок кладёт в строку остановки
  // суффиксом «отказ среды: …» и в комментарий узла поверх отчёта агента.
  // Возможность разбора устанавливает отдельно адаптер по журналу попытки.
  {
    re: /^([A-Z][A-Z0-9_]*): маршрут остановлен: human — (отказ среды.*)$/,
    build: (m) => ({
      stage: m[1] ?? null,
      stop: 'human',
      outcome: 'failed',
      title: `${m[1]}: отказ среды исполнителя`,
      hint: 'агент доказал, что этап блокирует среда, и движок не стал повторять обречённый'
        + ' заход; смени исполнителя узла (вкладка «Исполнители») или исправь среду,'
        + ' затем вернись «перейти сюда»',
      presentation: presentation(
        'среда исполнителя блокирует этап',
        m[2] || 'Исполнитель назвал отказ среды.',
        'Смени исполнителя узла или исправь среду, затем вернись на узел «перейти сюда».',
        { cause: 'Отказ среды детерминирован: повтор с тем же исполнителем даст тот же отказ.' },
      ),
    }),
  },
  // Ранняя проверка resume удержала failed до lifecycle: повтор без goto невозможен.
  // Явный исход сохраняет подсказку даже при старом комментарии об исчерпании бюджета.
  {
    re: /^([A-Z][A-Z0-9_]*): маршрут остановлен: human — (сначала вернись на узел.*\(goto\).*)$/,
    build: (m) => ({
      stage: m[1] ?? null,
      stop: 'human',
      outcome: 'failed',
      title: `${m[1]}: для продолжения нужен возврат на узел`,
      hint: m[2] || 'Вернись на узел через «перейти сюда» (goto) с новой гипотезой.',
      presentation: presentation(
        'нужен возврат на узел',
        'Узел завершился провалом; продолжение без возврата удержано.',
        m[2] || 'Вернись на узел через «перейти сюда» (goto) с новой гипотезой.',
      ),
    }),
  },
  {
    re: /^([A-Z][A-Z0-9_]*): маршрут остановлен: human$/,
    build: (m) => ({
      stage: m[1] ?? null,
      stop: 'human',
      title: `${m[1]}: узел вернул решение человеку`,
      presentation: presentation(
        'нужно решение человека', 'Узел передал решение человеку.',
        'Откройте замечание узла и ответьте на вопрос.',
      ),
      hint: 'агент отдал развилку человеку — открой узел и прочитай его замечание: там сказано, чего не хватает',
    }),
  },
  // Тот же случай в журналах, написанных до 28.08.2026: узла в строке нет, и взять его
  // неоткуда. Тип остановки при этом известен точно, а он и есть главное: «ждёт
  // человека» вместо «причина не нашлась».
  {
    re: /^маршрут остановлен: human$/,
    build: () => ({
      // Узел назвать нечем, но поле контракта пустым быть обязано, а не отсутствовать:
      // его читают и DTO графа, и подстановка `<STAGE>_FAILS`/`_COMMENT` ниже.
      stage: null,
      stop: 'human',
      title: 'маршрут вернул решение человеку',
      presentation: presentation(
        'нужно решение человека', 'Маршрут передал решение человеку; узел в записи не указан.',
        'Откройте последний исполненный узел на схеме и прочитайте замечание.',
      ),
      hint: 'узел отдал развилку человеку — какой именно, journal этой записи не называет: смотри последний исполненный узел на схеме',
    }),
  },
  {
    re: /^([A-Z_]+): (\d+) возврата не помогли/,
    build: (m) => ({
      stage: m[1] ?? null,
      title: `${m[1]}: ${m[2]} возврата не помогли`,
      presentation: {
        ...presentation(
          'повторные возвраты не помогли', `${m[2]} возврата не помогли.`,
          'Посмотрите отчёт: исправить результат, изменить план или вести задачу вручную.',
        ),
        returns: Number(m[2]),
      },
      hint: 'этап падает раз за разом — посмотри его отчёт: чинить, менять план или вести руками',
    }),
  },
  {
    re: /^([A-Z_]+): 3 попытки без результата/,
    build: (m) => ({
      stage: m[1] ?? null,
      title: `${m[1]}: агент трижды не отчитался о результате`,
      presentation: {
        ...presentation(
          'агент не вернул результат', 'Три попытки завершились без результата.',
          'Проверьте ограничения времени, права и доступность инструментов.',
          { cause: 'Возможна нехватка времени, прав или недоступность инструмента.' },
        ),
        attempts: 3,
      },
      hint: 'этап не выставил статус — обычно упирается в бюджет времени, права или недоступный инструмент',
    }),
  },
  {
    re: /^([A-Z_]+): агенту не дали записать результат/,
    build: (m) => ({
      stage: m[1] ?? null,
      title: `${m[1]}: агенту не хватило прав записать статус`,
      presentation: presentation(
        'не хватило прав записать результат', 'Агенту не дали записать результат этапа.',
        'Исправьте права или настройки этапа; повтор без этого бесполезен.',
      ),
      hint: 'повтор бесполезен — нужны права на запись в реестр (песочница/settings этапа)',
    }),
  },
  {
    re: /^sandbox_up упал/,
    build: () => ({
      stage: 'SANDBOX',
      title: 'стенд не поднялся',
      presentation: presentation(
        'стенд не запустился', 'Подъём стенда завершился ошибкой.',
        'Проверьте журнал запуска и перезапустите стенд.',
        { cause: 'Возможен занятый порт или остатки песочницы.' },
      ),
      hint: 'смотри журнал запуска — чаще всего занятый порт или недоснесённая песочница',
    }),
  },
  {
    // Первая форма — текущая нейтральная; вторая нужна только для чтения
    // архивных журналов, созданных до operational cutover.
    re: /^(?:(?:v2: )?свежая v2-песочница|(?:v2: )?среда профиля) не готова \(код (\d+)\)/,
    build: (m) => ({
      stage: 'SANDBOX',
      title: `среда профиля не готова (код ${m[1]})`,
      presentation: presentation(
        'среда не готова', `Среда профиля не готова (код ${m[1]}).`,
        m[1] === '75'
          ? 'Проверьте рабочую копию и ветку; shared-ресурсы не удаляйте.'
          : 'Проверьте журнал запуска; shared-стенд восстанавливает его внешний владелец.',
      ),
      hint: m[1] === '75'
        ? 'проверь exact checkout/ветку; для isolated-режима отдельно проверь остатки песочницы, shared-ресурсы не удаляй'
        : 'смотри журнал запуска; shared-стенд должен восстановить его внешний владелец',
    }),
  },
  {
    re: /^([A-Z_]+): агент убит по таймауту/,
    build: (m) => ({
      stage: m[1] ?? null,
      title: `${m[1]}: агент убит по таймауту`,
      presentation: presentation(
        'агент остановлен по времени', 'Агент остановлен после истечения времени этапа.',
        'Увеличьте лимит времени этапа в профиле.',
      ),
      hint: 'агент остановлен по времени — поднимай лимит времени этапа в профиле',
    }),
  },
  // Сторож state-only: проверяющий узел оставил после себя изменённое рабочее дерево.
  // Самый частый живой случай — не правка агента, а runtime-артефакт его же проверки:
  // Playwright переписывал storage state в untracked-файл, который проект не игнорирует,
  // и три задачи подряд вставали голым «код 75». Движок теперь называет вид записи и
  // каталог; здесь — что с этим делать. Арбитру не отдаётся: решение о том, артефакт это
  // или правка, из вердиктов дуги не выводится.
  {
    re: /^([A-Z][A-Z0-9_]*): сторож state-only: узел [a-z0-9_]+ изменил рабочее дерево — (.+)$/,
    build: (m) => ({
      stage: m[1] ?? null,
      stop: 'guard',
      presentation: presentation(
        'проверка изменила рабочие файлы', m[2] || 'Проверяющий узел изменил рабочее дерево.',
        'Для артефакта проверки объявите временный путь; правку агента верните с указанием не менять файлы.',
        { cause: 'Это может быть временный артефакт проверки или правка агента.' },
      ),
      title: `${m[1]}: узел изменил рабочее дерево — ${m[2]}`,
      hint: 'проверяющий узел не пишет в дерево: runtime-артефакт тестов (storage state, скриншоты)'
        + ' — объяви путь в profile_route_volatile_paths профиля или в .gitignore проекта и продолжи;'
        + ' правку агента — верни узел с указанием не трогать файлы',
    }),
  },
  // Итог любого fail-closed выхода диспетчера. Своей причины у строки нет — она стоит
  // строкой ниже настоящей, поэтому правило слабое: перекрывается любым точным совпадением
  // выше в окне и отвечает только там, где движок причину не назвал.
  {
    re: /^dispatcher остановлен fail-closed \(код (\d+)\)$/,
    weak: true,
    build: (m) => ({
      stage: null,
      stop: 'fail-closed',
      presentation: presentation(
        'движок остановился с ошибкой', `Диспетчер остановился с кодом ${m[1]}.`,
        'Проверьте журнал этапов, исправьте причину и продолжите прогон.',
      ),
      title: `диспетчер остановлен fail-closed (код ${m[1]})`,
      hint: 'узел не закоммичен: смотри журнал этапов; после исправления resume продолжит с этого узла',
    }),
  },
];

// Журнал задачи ведётся МЕСЯЦАМИ и переживает любое число прогонов, поэтому причину
// остановки нельзя искать по всей его длине: найдётся первая попавшаяся с конца, даже
// если после неё маршрут прошёл десяток узлов. Живые случаи 28.08.2026: задача ждала у
// ворот приёмки, а карточка показывала «среда профиля не готова (код 73)» из строки №5
// журнала, написанной за 25 дней до того; соседняя ждала там же, а показывала снятый
// три часа назад `no-progress` — и по этому же полю гейтится арбитр, то есть автомат
// пошёл бы двигать курсор назад по уже принятой работе.
//
// Граница окна — последнее событие, доказывающее, что маршрут ПОЕХАЛ дальше. Всё, что
// раньше него, принадлежит прошлым заходам и текущей причиной быть не может. Событий
// продвижения три, и все они печатаются самим движком:
//   - заход в узел (`узел X: подготовка к исполнению`);
//   - зафиксированное решение ворот (`gate X=... зафиксирован`);
//   - возврат курсора — человеком (`курсор возвращён человеком на узел X`) либо
//     движком при восстановлении инструментации (`восстановление: ... курсор возвращён`).
// Нет ни одного такого события — окном остаётся весь журнал: сузить его нечем, а прежнее
// поведение здесь безопасно (единственный прогон, единственная причина).
const PROGRESS_RE = /^(?:узел [a-z0-9_]+: подготовка к исполнению|gate [a-z0-9_]+=[a-z-]+ зафиксирован|курсор возвращён человеком на узел |восстановление: .*курсор возвращён)/;

// Последняя строка нормально доведённого прогона. Формулировок две: движок v2 пишет
// «маршрут завершён; хвост маршрута подтверждён» (`bin/factory`; до снятия узла ретро
// хвост фразы был «SHIP и RETRO подтверждены», и такие журналы лежат в архиве),
// «конвейер завершён» осталось только в архивных журналах v1. Пока здесь стояла одна
// v1-форма, КАЖДЫЙ доведённый до конца маршрут показывался как «✖ оборвалась»:
// терминальная попытка, RESULT=completed и совет «запусти заново» одновременно.
//
// Точка с запятой обязательна: у движка есть близкая строка «маршрут завершён, но
// shared lease не освобождён (код N)». Она под правило НЕ подпадает намеренно —
// занятая лиза блокирует следующий прогон, и человек должен её увидеть.
const FINISHED = /маршрут завершён;|конвейер завершён/;

// Хвост, который движок дописывает ПОСЛЕ строки финала: выгрузка отложенных находок
// (`v2_publish_deferred_tail` в bin/factory) идёт следом за «маршрут завершён;». Пока
// финал искался строго в последней строке, доведённый маршрут с отложенными находками
// читался как «✖ оборвалась» в каждом окне, где демон уже вышел, а реестр ещё не убран.
const AFTER_FINISH = /^(?:route:\s+)?(?:отложено находок: |выгрузка замечаний не создана)/;

/**
 * Классифицирует остановку конвейера.
 * null — конвейер не стоит: идёт, доделан или ждёт решения на воротах.
 */
export function detectStall(
  { registry = {}, timeline, logText, daemonAlive, cleanupAction, exhausted, skipped, failure }: StallInput,
): StallInfo | null {
  if (cleanupAction) {
    const title = 'Очистка остановки ещё не подтверждена';
    const hint = cleanupAction.mode === 'stop'
      ? 'Восстановите исходные файлы и Git index, затем повторите «Стоп».'
      : 'Повторите «Стоп» или продолжите попытку для восстановления.';

    return {
      kind: 'human',
      stage: null,
      title,
      hint,
      detail: null,
      since: null,
      fails: null,
      comment: null,
      presentation: presentation(title, title, hint),
    };
  }

  if (skipped) {
    return skippedStage(skipped, registry);
  }

  if (failure) {
    return submittedFailure(failure);
  }

  const events = timeline || (logText ? parseStagesLog(logText) : []);
  const stalled = Boolean(exhausted) || registry.STALLED_HUMAN === '1';

  // Демон жив — конвейер работает или стоит на воротах (у ворот своя кнопка, это не затык).
  if (daemonAlive && !stalled) return null;

  // Ниже какого индекса смотреть бесполезно: там прошлые заходы этой же задачи.
  let windowStart = 0;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const entry = events[i];

    if (entry && PROGRESS_RE.test(entry.event.replace(/^route:\s+/, ''))) {
      windowStart = i + 1;
      break;
    }
  }

  let found: StallCause | null = null;
  let fallback: StallCause | null = null;
  for (let i = events.length - 1; i >= windowStart && !found; i -= 1) {
    const entry = events[i];

    if (!entry) continue;
    // Оркестратор v2 префиксует КАЖДУЮ свою строку журнала словом `route: `
    // (`v2_log` в engine/bin/factory). Правила ниже писались по форме v1 и якорятся
    // на начало строки, поэтому с переходом на v2 не совпадало ни одно из них: любой
    // затык показывался общим «причина не нашлась в журнале», хотя точная строка в
    // журнале была. Снимаем префикс здесь, в одном месте, а не дублируем его в
    // восьми регулярных выражениях.
    const event = entry.event.replace(/^route:\s+/, '');
    for (const rule of HALT_RULES) {
      const m = rule.re.exec(event);
      if (!m) continue;
      const cause: StallCause = { ...rule.build(m), detail: event, since: entry.ts };
      if (rule.weak) {
        fallback ??= cause;
      } else {
        found = cause;
      }
      break;
    }
  }
  found ??= fallback;

  if (exhausted) {
    const { stage, at } = exhausted;
    const reason = typeof exhausted.reason === 'string'
      && exhausted.reason.startsWith(EXHAUSTED_COMMENT + ': ') ? exhausted.reason : null;
    const sameStageLog = found?.outcome === 'exhausted' && found.stage === stage ? found : null;
    const cause = reason || !sameStageLog ? exhaustedCause(stage, reason) : sameStageLog;

    return {
      kind: 'human',
      ...cause,
      fails: null,
      comment: reason || (sameStageLog ? registry[`${stage}_COMMENT`] || null : null),
      detail: reason || sameStageLog?.detail || null,
      since: at,
    };
  }

  if (stalled) {
    // Пауза у ворот — НЕ затык: «у ворот своя кнопка» (жёлтая плашка «ждёт тебя»
    // + чип). Единый launcher на гейте ставит STALLED_HUMAN=1 и выходит — без этой
    // ветки штатная пауза красила узел в stall, убивала waitingReason и рисовала
    // красное «причина не нашлась в журнале».
    const gate = Object.keys(registry)
      .find((k) => /^GATE_[A-Z_]+$/.test(k) && registry[k] === 'waiting');
    if (gate && !found) return null;

    const base: StallCause = found || {
      stage: null,
      title: 'конвейер остановлен и ждёт человека',
      hint: 'причина не нашлась в журнале — смотри журнал этапов',
      presentation: presentation(
        'нужно выяснить причину остановки', 'Конвейер остановлен и ждёт человека.',
        'Посмотрите журнал этапов и выясните причину остановки.',
      ),
      detail: null,
      since: events.at(-1)?.ts ?? null,
    };
    const fails = base.stage && registry[`${base.stage}_FAILS`] ? Number(registry[`${base.stage}_FAILS`]) : null;
    const comment = base.stage ? (registry[`${base.stage}_COMMENT`] || null) : null;
    // Журналы, написанные до 22.09.2026, несут голое `human` без причины: суффикс движок
    // дописывать ещё не умел. Комментарий узла при этом писался всегда, и по нему видно,
    // что вердикта агента не было вовсе. Без этой ветки уже остановленная задача
    // продолжала бы звать читать замечание, которого нет, до самого перезапуска.
    if (base.stop === 'human' && !base.outcome && comment?.startsWith(EXHAUSTED_COMMENT)) {
      const cause = exhaustedCause(base.stage, comment);
      return { kind: 'human', fails, comment, ...base, ...cause };
    }
    return { kind: 'human', fails, comment, ...base };
  }

  // Штатная остановка по сигналу: движок получил TERM/INT и завершился сам, метку
  // ставит v2_on_signal после доказанной остановки раннера и снятия инструментации.
  // Попытка остаётся открытой и продолжается обычным «продолжить прогон» — это
  // решение человека, а не сбой: без метки каждая остановка кнопкой попадала в
  // crashed, и вотчер звонил красным «Конвейер оборвался» на собственное действие.
  if (registry.STOPPED_SIGNAL === '1') {
    return null;
  }

  // Создание без старта: движок штатно завершился, оставив готовую попытку ждать
  // ручного запуска. Мёртвый демон здесь — решение человека, а не обрыв; фаза
  // подъёма стенда (pending) живёт под живым демоном и сюда не попадает.
  if (registry.HELD_START === '1') {
    return null;
  }

  // Флага нет, а демона тоже нет: конвейер оборвался молча — упал, был убит или
  // зачищен вместе с cgroup. Отличаем от нормального финала по последней строке прогона,
  // пропуская служебный хвост выгрузки находок.
  const last = events.findLast((entry) => !AFTER_FINISH.test(entry.event)) ?? null;
  if (!last || FINISHED.test(last.event)) return null;

  return {
    kind: 'crashed',
    presentation: presentation(
      'прогон оборвался', found?.title || 'Конвейер оборвался, не дойдя до конца.',
      'Продолжите ту же попытку с места остановки.',
      { cause: 'Процесса демона нет, а маршрут не завершён.' },
    ),
    stage: found?.stage || null,
    title: found?.title || 'конвейер оборвался, не дойдя до конца',
    detail: found?.detail || last.event,
    since: found?.since || last.ts,
    hint: 'демона нет, а конвейер не закрыт — запусти заново (resume продолжит с этого места)',
    fails: null,
    comment: null,
  };
}
