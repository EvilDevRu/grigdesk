import {

  ROUTES_EDITOR_LIMITS, ROUTES_LOOP_DEFAULT_MAX_ROUNDS, routeSimulationStepLimit,
} from '../../../../shared/pipeline/routesEditorContracts.ts';
import { failureText } from '../../shared/apiClient.ts';
import { useRoutesStore } from '../../stores/routes.ts';
import type { RouteSimulationObservation } from '../../stores/routes.ts';
import { runtimeOf } from './routesRuntime.ts';
import { localeTranslator } from '../../../../shared/i18n/catalogs.ts';
import { uiLocalePort } from '../../shared/uiLocalePort.ts';

const t = localeTranslator(uiLocalePort);


/**
 * Создаёт пробный проход по маршруту или bootstrap.
 * Симуляция читает снимок каталога и не выполняет агентские команды.
 */
export function startRouteSimulation(
  scope: 'route' | 'bootstrap', routeId: string | null, pinned: boolean,
  loopMaxRounds: number | null = null,
): void {
  const store = useRoutesStore();
  const draft = store.serverSnapshot;

  store.simulationError = '';

  if (!store.opened || !draft) {
    store.simulationError = t('core.routeSnachalaSohraniteChernovikI');

    return;
  }

  const machine = scope === 'bootstrap' ? draft.bootstrap
    : routeId ? draft.routes[routeId]?.route : null;

  if (!machine?.entry) {
    store.simulationError = t('core.routeVyberiteMarshrutSNachalnym');

    return;
  }

  // Потолок кругов живёт в профиле, а не в маршруте: сценарий цикла несёт свой.
  const rounds = machine.loop ? loopMaxRounds ?? ROUTES_LOOP_DEFAULT_MAX_ROUNDS : null;

  if (rounds !== null && (!Number.isSafeInteger(rounds) || rounds < 1
    || rounds > ROUTES_EDITOR_LIMITS.loopMaxRounds)) {
    store.simulationError =
       t('core.routePotolokKrugovTseloeOt', { loopMaxRounds: ROUTES_EDITOR_LIMITS.loopMaxRounds });

    return;
  }

  store.simulation = {
    cursor: {
      scope,
      routeId: scope === 'bootstrap' ? null : routeId,
      nodeId: machine.entry,
      terminal: false
    },
    counters: {
      noResult: {},
      productFailure: {},
      rewinds: {}
    },
    draftRevision: draft.revision,
    stepIndex: 1,
    pinned,
    loopMaxRounds: rounds,
    busy: false,
    error: '',
    stale: false,
    pendingHuman: null,
    last: null,
  };
}

/**
 * Передаёт наблюдаемый исход и получает следующий шаг пробного прохода.
 * Симуляция читает снимок каталога и не выполняет агентские команды.
 */
export async function stepRouteSimulation(observation: RouteSimulationObservation): Promise<void> {
  const store = useRoutesStore();
  const state = store.simulation;
  const opened = store.opened;
  const id = opened?.draftId ?? opened?.catalogHash;

  if (!state || !opened || !id || state.busy) {
    return;
  }
  if (state.cursor.terminal) {
    state.error = t('core.routeStsenariyOstanovlenNachniteNovyy');

    return;
  }

  const limit = routeSimulationStepLimit(state.loopMaxRounds);

  if (state.stepIndex > limit) {
    state.error = t('core.routeDostignutPredelLimitShagov', { limit });

    return;
  }
  if (state.stale || state.draftRevision !== store.serverSnapshot?.revision) {
    state.stale = true;
    state.error = t('core.routeChernovikIzmenilsyaNachniteStsenariy');

    return;
  }

  const runtime = runtimeOf(store);

  state.busy = true;
  state.error = '';

  try {
    const result = await runtime.api.stepDraftSimulation(opened.profile, id, {
      expectedRevision: state.draftRevision,
      cursor: state.cursor,
      counters: state.counters,
      ...observation,
      pinned: state.pinned,
      stepIndex: state.stepIndex,
      ...(state.loopMaxRounds === null ? {} : { loopMaxRounds: state.loopMaxRounds }),
    }, Boolean(opened.catalogHash));

    if (store.opened !== opened || store.simulation !== state) {
      return;
    }
    if (result.draftRevision !== state.draftRevision) {
      state.stale = true;

      return;
    }

    state.last = result;

    if (!result.ok || !result.cursor || !result.counters) {
      state.error = result.issues.map((issue) => issue.message).join(' · ')
        || t('core.routeDvizhokOtklonilShagStsenariya');

      return;
    }

    state.cursor = result.cursor;
    state.counters = result.counters;
    state.pendingHuman = result.requiresHuman ? observation : null;
    state.stepIndex += 1;
  } catch (error) {
    if (store.opened === opened && store.simulation === state) {
      state.error = failureText(error, t('core.routeNeUdalosVypolnitProbnyy'));
    }
  } finally {
    if (store.opened === opened && store.simulation === state) {
      state.busy = false;
    }
  }
}

/**
 * Продолжает остановленную на решении человека симуляцию.
 * Симуляция читает снимок каталога и не выполняет агентские команды.
 */
export async function approveRouteSimulation(): Promise<void> {
  const observation = useRoutesStore().simulation?.pendingHuman;

  if (!observation) {
    return;
  }

  await stepRouteSimulation({ ...observation, humanApproved: true });
}
