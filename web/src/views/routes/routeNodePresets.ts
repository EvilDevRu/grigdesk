import type {
  DraftNode, RouteFanout, RouteLoopDoc, RoutePolicy, RouteTransitionDoc,
} from '../../../../shared/pipeline/routeDefinition.ts';

export type RightsPreset = 'read' | 'write' | 'stand';
export type FailurePreset = 'ask' | 'return' | 'self-fix' | 'stop';

export interface StageRights {
  preset: RightsPreset;
  executors: number;
}

export interface StageFailure {
  preset: FailurePreset;
  targetId?: string;
}

const failureOwners = ['build', 'tests', 'environment', 'plan', 'human'] as const;
const humanOwners = new Set<string>(['environment', 'human']);

const policies: Record<RightsPreset, RoutePolicy> = {
  read: {
    filesystem: 'state-only',
    browser: 'forbid',
    timeoutClass: 'standard',
    budgetClass: 'standard',
  },
  write: {
    filesystem: 'workspace-write',
    browser: 'forbid',
    timeoutClass: 'standard',
    budgetClass: 'standard',
  },
  stand: {
    filesystem: 'state-only',
    browser: 'allow',
    timeoutClass: 'browser',
    budgetClass: 'standard',
  },
};

/**
 * Определяет пару с обязательными переходами при отказе.
 * Остальные этапы маршрута сохраняют доступные пресеты.
 */
export function stageFailureManagedByLoop(loop: RouteLoopDoc | undefined, nodeId: string): boolean {
  return Boolean(loop && (loop.lead === nodeId || loop.worker === nodeId));
}

/**
 * Готовит права и число исполнителей, сохраняя настроенные классы запуска.
 * Запись использует одного исполнителя, а стенд требует браузерного класса времени.
 */
export function stageRightsFields(
  preset: RightsPreset, count = 1, previous?: RoutePolicy,
): { policy: RoutePolicy; fanout: RouteFanout } {
  const executors = preset === 'write' ? 1 : Math.min(16, Math.max(1, Math.round(count) || 1));
  const defaults = policies[preset];

  return {
    policy: {
      ...defaults,
      timeoutClass: preset === 'stand'
        ? defaults.timeoutClass : previous?.timeoutClass ?? defaults.timeoutClass,
      budgetClass: previous?.budgetClass ?? defaults.budgetClass,
    },
    fanout: {
      mode: executors > 1 ? 'parallel' : 'single',
      maxExecutors: executors,
      degrade: 'forbid',
    },
  };
}

/**
 * Распознаёт только права, для которых визуальный редактор знает обратное преобразование.
 * Классы времени и бюджета не описывают права и не влияют на распознавание.
 */
export function stageRightsPreset(policy?: RoutePolicy, fanout?: RouteFanout): StageRights | null {
  if (!policy || !fanout || fanout.degrade !== 'forbid'
    || !Number.isInteger(fanout.maxExecutors) || fanout.maxExecutors < 1 || fanout.maxExecutors > 16
    || fanout.mode !== (fanout.maxExecutors > 1 ? 'parallel' : 'single')
    || (fanout.mode === 'parallel' && policy.filesystem !== 'state-only')) {
    return null;
  }

  const preset = (Object.keys(policies) as RightsPreset[]).find((key) => {
    const expected = policies[key];

    return expected.filesystem === policy.filesystem
      && expected.browser === (policy.browser ?? 'forbid');
  });

  return preset ? { preset, executors: fanout.maxExecutors } : null;
}

/**
 * Вычисляет непрерывную область сброса по порядку исполняемых этапов.
 * Цель должна находиться строго раньше исходного этапа.
 */
export function stageRewind(order: string[], fromId: string, targetId: string): RouteTransitionDoc | null {
  const from = order.indexOf(fromId);
  const to = order.indexOf(targetId);

  return to >= 0 && to < from ? { rewind: targetId, reset: order.slice(to, from + 1) } : null;
}

/**
 * Строит полное правило для отказов. Ошибки человека и окружения требуют человека.
 * Для ворот действие применяется только к исходу «Отклонено».
 */
export function stageFailureFields(rule: StageFailure, order: string[], node: DraftNode) {
  const stop = { stop: rule.preset === 'stop' ? 'failed' : 'human' };
  const action = rule.preset === 'return' ? stageRewind(order, node.id, rule.targetId ?? '') : stop;

  if (!action) {
    return null;
  }

  return {
    action,
    onFailure: node.executor === 'gate' ? undefined : Object.fromEntries(failureOwners
      .map((owner) => [owner, humanOwners.has(owner) ? { stop: 'human' } : { ...action }])),
    productFailure: rule.preset === 'self-fix' ? 1 : 0,
  };
}

function stopIs(action: RouteTransitionDoc | null | undefined, kind: string): boolean {
  return action?.stop === kind && Object.keys(action).length === 1;
}

function rewindIs(action: RouteTransitionDoc | null | undefined, expected: RouteTransitionDoc): boolean {
  return !!action && action.rewind === expected.rewind && Object.keys(action).length === 2
    && action.reset?.length === expected.reset?.length
    && action.reset?.every((id, index) => id === expected.reset?.[index]) === true;
}

/**
 * Восстанавливает один вариант поведения из однородных отказов.
 * Разные маршруты по причинам, особые повторы и чужой reset остаются ручной настройкой.
 */
export function stageFailurePreset(node: DraftNode, order: string[]): StageFailure | null {
  const gate = node.executor === 'gate';
  const fallback = node.on?.[gate ? 'rejected' : 'failed'];
  const retries = node.retry?.productFailure ?? 0;

  if (node.onFailure && (gate || Object.keys(node.onFailure).length !== failureOwners.length
    || ![...humanOwners].every((owner) => stopIs(node.onFailure?.[owner], 'human')))) {
    return null;
  }

  const actions = node.onFailure
    ? failureOwners.filter((owner) => !humanOwners.has(owner)).map((owner) => node.onFailure?.[owner])
    : [fallback];
  const targetId = actions[0]?.rewind;
  const rewind = targetId && stageRewind(order, node.id, targetId);

  if (rewind && retries === 0 && actions.every((action) => rewindIs(action, rewind))
    && (stopIs(fallback, 'human') || rewindIs(fallback, rewind))) {
    return { preset: 'return', targetId };
  }
  if (actions.every((action) => stopIs(action, 'human')) && stopIs(fallback, 'human')) {
    if (retries === 1 && node.executor === 'agent' && node.policy?.filesystem === 'workspace-write') {
      return { preset: 'self-fix' };
    }

    return retries === 0 ? { preset: 'ask' } : null;
  }
  if (retries === 0 && actions.every((action) => stopIs(action, 'failed')) && stopIs(fallback, 'failed')) {
    return { preset: 'stop' };
  }

  return null;
}
