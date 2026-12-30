import {
  ArbiterConversationError,
  decodeStopIdentity,
} from '../../../shared/pipeline/arbiterConversation.ts';
import type { ArbiterTarget } from '../../../shared/pipeline/arbiterConversation.ts';
import type { RouteNodeDoc } from '../../../shared/pipeline/routeDefinition.ts';
import { publicationSources } from './arbiterPublication.ts';
import { translate } from '../../../shared/i18n/catalogs.ts';
import { exhaustedCause, skippedReason } from './stall.ts';
import { readFactoryStageEvents } from './factoryAttemptLedger.ts';
import type { FactoryStageEvent, StageCursor } from './factoryAttemptLedger.ts';
import { ARBITER_ACTOR, ARBITER_MAX_PER_ATTEMPT } from './factoryArbiter.ts';
import { validateTicket } from './factoryTicket.ts';
import type { FactoryStateAdapter } from '../adapters/factoryState.ts';
import { RoutesStore } from '../modules/routes/store.ts';
import { resolveNode } from './stages.ts';

type TrustedAttempt = Awaited<ReturnType<FactoryStateAdapter['readTrustedAttempt']>>;
type StopAttempt = Pick<TrustedAttempt, 'task' | 'profile' | 'attempt' | 'terminal' | 'bootstrapStop'
  | 'cursor' | 'stageIdentity'>;

interface StopEvidence {
  sequence: number;
  kind: string;
  actor?: string;
  node: string;
  reason?: string | null;
  outcome?: string | null;
  action?: { stop?: string; rewind?: string };
  verdict?: {
    owner?: string | null; findings?: {
      summary?: string;
      anchor?: string;
      id?: string
    }[]
  };
}

/**
 * На каждом из трёх плановых решений арбитр работает с документом своего этапа.
 * Произвольный узел выбора или служебная пауза сюда не относятся.
 */
function gateDocument(node: string | null) {
  switch (node) {
    case 'gate_plan': return 'plan';
    case 'gate_cause': return 'diag';
    case 'gate_accept': return 'report';
    default: return null;
  }
}

/**
 * Ворота определяются подтверждённой паузой движка. Ожидание запуска,
 * служебная пауза и старый ключ GATE_* в реестре такого права не дают.
 */
export function plannedGateDocument(cursor?: StageCursor | null) {
  return cursor?.state === 'paused' && cursor.pauseReason === `human gate: ${cursor.node}`
    ? gateDocument(cursor.node) : null;
}

/**
 * Некоторые маршруты после отклонения ждут выбора этапа доработки.
 * Этот разбор возможен лишь для решения арбитра. Ручной отказ остаётся за человеком.
 */
export function isArbiterRejection(event: StopEvidence) {
  return event.kind === 'commit' && event.outcome === 'rejected' && event.action?.stop === 'human'
    && event.actor === ARBITER_ACTOR && Boolean(gateDocument(event.node) && event.reason?.trim());
}

interface StopRoute {
  sequence: string[] | { main: string[]; tail: string[] };
  nodes: (Pick<RouteNodeDoc, 'on' | 'onFailure'> & {
    id: string;
    executor: string;
    runKey?: string;
    label?: string;
    title?: string;
    policy?: unknown
  })[];
}

/**
 * Bootstrap, ворота ожидания и терминал сохраняют собственный порядок продолжения.
 * Ранний отбор также не требует route pin у ещё не выбравшей маршрут разведки.
 */
function hasArbiterStop(trusted: StopAttempt) {
  return !trusted.terminal && !trusted.bootstrapStop && trusted.cursor?.state === 'stopped'
    && ['human', 'no-progress', 'rewind-limit'].includes(trusted.cursor.stop || '');
}

/**
 * Самостоятельное решение требует исходного задания этой попытки.
 * Модели передаём только текст и критерии, без адреса трекера и служебных полей.
 */
export async function readArbiterAssignment(
  state: Pick<FactoryStateAdapter, 'readTrustedTicket'>,
  task: string,
) {
  try {
    const { trusted, ticket } = await state.readTrustedTicket(task);

    // Движок принимает также числовой taskId. После JSON.parse нельзя доверять
    // совпадению округлённых номеров, поэтому преобразуем лишь точные целые.
    const source = ticket && typeof ticket === 'object' && 'taskId' in ticket
      && Number.isSafeInteger(ticket.taskId) ? { ...ticket, taskId: String(ticket.taskId) } : ticket;
    const { title, description, acceptanceCriteria } = validateTicket(source, task);

    return {
      trusted,
      assignment: {
        title,
        description,
        acceptanceCriteria,
      },
    };
  } catch {
    throw new ArbiterConversationError('arbiter_task_unavailable',
      'Не удалось прочитать исходное задание попытки. Проверьте решение вручную.', 409);
  }
}

export type ArbiterAssignment = Awaited<ReturnType<typeof readArbiterAssignment>>['assignment'];

/**
 * Восстановление связываем с отказом только при прямом переходе между узлами.
 * Даже совпадение имён в двух визитах не заменяет соседства событий.
 */
function recoverySource(previous: StopEvidence | undefined, command: StopEvidence | undefined) {
  return command && previous?.kind === 'commit' && previous.outcome === 'failed'
    && previous.sequence + 1 === command.sequence && previous.node !== command.node
    && previous.action?.rewind === command.node ? previous : undefined;
}

/**
 * У проверки после возврата свой вердикт. Причину возврата берём отдельно,
 * только из непосредственно предшествующего перехода в эту команду.
 * Не переносим тексты старых указаний, полные события или изменяемый отчёт.
 */
function commandRecovery(events: readonly StopEvidence[], event: StopEvidence) {
  const previous = recoverySource(events.at(-2), event);
  const trigger = previous ? {
    sequence: previous.sequence,
    node: previous.node,
    owner: previous.verdict?.owner,
    reason: previous.reason?.slice(0, 600),
    findings: (previous.verdict?.findings || []).slice(0, 3).map((row) => row.summary?.slice(0, 400)),
  } : undefined;

  // Только последний возврат может объяснять текущий повтор. Не приписываем
  // арбитру ручной запуск или доработку с другого этапа.
  const index = events.findLastIndex((row) => row.kind === 'human-rewind');
  const rewind = events[index];
  const from = events[index - 1];
  const result = events[index + 1];
  const lastRetry = rewind?.actor === ARBITER_ACTOR && rewind.node === event.node
    && rewind.action?.rewind === event.node && from?.node === event.node && from.action?.stop === 'human'
    && result?.kind === 'commit' && result.node === event.node
    && (result === event || result.sequence + 1 === trigger?.sequence)
    ? { sequence: rewind.sequence, outcome: result.outcome } : undefined;

  // Проверка уже прошла, но следующий узел сразу вернул маршрут в неё же.
  // Доработка, ручной переход или другой источник отказа разрывают эту цепочку.
  const repeated = Boolean(trigger && lastRetry?.outcome === 'done'
    && recoverySource(events[index - 2], from)?.node === trigger.node);

  return trigger || lastRetry ? {
    trigger,
    lastRetry,
    repeated,
  } : undefined;
}

/**
 * Два возврата на одну проверку не отнимают у исполнителя возможность исправить код.
 * Считаем назначения по журналу всей попытки. Смена формулировки, исходного этапа
 * или перезапуск сервера не позволяют вернуть уже израсходованные повторы.
 */
function limitedTargets(events: readonly StopEvidence[], repeatedCommand?: string) {
  const counts = new Map<string, number>();
  const limited = new Set<string>();

  if (repeatedCommand) {
    limited.add(repeatedCommand);
  }

  for (const { kind, actor, node } of events) {
    if (kind !== 'human-rewind' || actor !== ARBITER_ACTOR) {
      continue;
    }

    const count = (counts.get(node) || 0) + 1;

    counts.set(node, count);

    if (count >= ARBITER_MAX_PER_ATTEMPT) {
      limited.add(node);
    }
  }

  return [...limited];
}

/**
 * Собирает источник из полного exact события, а цели — из закреплённого маршрута.
 * Mutable отчёт без существующей visit binding не приписывается новому визиту.
 */
export function buildArbiterStopContext(
  trusted: StopAttempt,
  events: readonly StopEvidence[],
  route: StopRoute,
) {
  const stop = trusted.cursor?.stop;
  const event = events.at(-1);
  const stage = event && route.nodes.find((row) => row.id === event.node);
  const rejection = event && isArbiterRejection(event);

  if (!hasArbiterStop(trusted)
    || !trusted.stageIdentity || !event || event.sequence !== trusted.stageIdentity.sequence
    || (event.action?.stop !== stop && event.kind !== stop)
    || !stage || (rejection ? stage.executor !== 'gate' : !['agent', 'command'].includes(stage.executor))) {
    throw new ArbiterConversationError(
      'not_arbitrable',
      'Эта остановка имеет отдельный порядок продолжения.',
      409
    );
  }

  const identity = decodeStopIdentity({
    task: trusted.task,
    profile: trusted.profile,
    attempt: trusted.attempt,
    node: event.node,
    stop,
    stageSequence: trusted.stageIdentity.sequence,
    stageHeadHash: trusted.stageIdentity.headEventHash,
  });
  const visited = new Set(events.map((row) => row.node));
  const sequence = Array.isArray(route.sequence) ? route.sequence
    : [...route.sequence.main, ...route.sequence.tail];
  const labelOf = (node: string) => {
    const definition = route.nodes.find((row) => row.id === node);

    return definition?.label || definition?.title || resolveNode(node)[1];
  };
  const gateIndex = rejection ? sequence.indexOf(event.node) : sequence.length;
  const targets: ArbiterTarget[] = sequence.flatMap((node, index) => {
    const definition = route.nodes.find((row) => row.id === node);

    if (!definition || !visited.has(node) || index >= gateIndex
      || !['agent', 'command'].includes(definition.executor)
      || (definition.executor === 'command' && node !== event.node)) {
      return [];
    }

    return [{
      node,
      label: labelOf(node),
      executorKind: definition.executor as 'agent' | 'command',
      acceptsInstruction: definition.executor === 'agent',
      canRetryUnchanged: definition.executor === 'command' && node === event.node,
      resetNodes: sequence.slice(index),
      resetLabels: sequence.slice(index).map(labelOf),
    }];
  });

  if (rejection && !targets.length) {
    throw new ArbiterConversationError('not_arbitrable', 'Нет пройденного этапа для доработки.', 409);
  }

  const command = stage.executor === 'command';
  const recovery = command && event.kind === 'commit' && event.outcome === 'failed'
    ? commandRecovery(events, event) : undefined;
  const findings = (event.verdict?.findings || []).map((finding) => [
    finding.summary || '', finding.anchor ? `(${finding.anchor})` : '',
  ].filter(Boolean).join(' '));
  // Пропуск и исчерпание повторов могут не иметь вердикта. В таком случае
  // передаём только пояснение из события остановки этого визита.
  const exhausted = event.outcome === 'exhausted';
  const skipped = event.outcome === 'skipped';
  const verdict = [
    event.reason,
    ...findings,
    'Исполнитель не оставил отдельного сообщения. Здесь показан вердикт текущего захода.',
  ].filter(Boolean).join('\n\n');
  const sourceText = rejection ? event.reason!
    : skipped ? skippedReason(event.reason) || translate('core.pipelineStageSkippedNoReason')
      : exhausted ? exhaustedCause(null, event.reason ?? null).title : verdict;
  const publishes = publicationSources(route.nodes);

  return {
    identity,
    targets,
    publicationTargets: targets.filter((target) => publishes.has(target.node)).map((target) => target.node),
    limitedTargets: limitedTargets(events, recovery?.repeated ? event.node : undefined),
    sourceText,
    sourceLabel: rejection ? 'Замечания арбитра на воротах'
      : exhausted || skipped ? translate('core.arbiterStopContext')
        : command ? 'Сообщение проверки' : 'Исполнитель этапа',
    reportPath: null,
    evidence: event,
    ...(stage.executor === 'agent' && stage.runKey ? { agentRunKey: stage.runKey } : {}),
    ...(recovery ? { recovery } : {}),
    policies: route.nodes.filter((row) => visited.has(row.id))
      .map((row) => ({ node: row.id, policy: row.policy })),
  };
}

export type ArbiterStopContext = ReturnType<typeof buildArbiterStopContext>;

/**
 * Автоматический переход опирается на проверенный бандл именно этой попытки.
 * Подсказка режима доставки в изменяемой проекции и текущий каталог права не дают.
 */
export async function readArbiterRoute(routesDir: string, trusted: TrustedAttempt) {
  const { route } = await new RoutesStore({ baseDir: routesDir }).readRoute(
    trusted.profile || '', trusted.route || '', trusted.routeHash || '',
  );

  return route;
}

/**
 * Читает graph authority и hash-chain для одной и той же trusted попытки.
 * Подмена каталога или новой остановки прерывает admission до вызова модели.
 */
export async function readArbiterStopContext(
  factoryState: FactoryStateAdapter,
  config: { factoryControlDir: string; routesDir: string },
  task: string,
): Promise<ArbiterStopContext> {
  const trusted = await factoryState.readTrustedAttempt(task);

  if (!hasArbiterStop(trusted)) {
    throw new ArbiterConversationError('not_arbitrable',
      'Эта остановка имеет отдельный порядок продолжения.', 409);
  }

  const route = await readArbiterRoute(config.routesDir, trusted);
  const events: FactoryStageEvent[] = await readFactoryStageEvents(config.factoryControlDir, trusted);

  return buildArbiterStopContext(trusted, events, route as unknown as StopRoute);
}
