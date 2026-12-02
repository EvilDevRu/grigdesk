import { defineStore } from 'pinia';

import type {
  RouteDraft, RoutePromptPreviewResponse, RouteSimulationCursor,
  RouteSimulationCounters, RouteSimulationStepResponse,
} from '../../../shared/pipeline/routesEditorContracts.ts';

export interface OpenedRoutesDocument {
  profile: string;
  draftId?: string;
  catalogHash?: string;
  readOnly: boolean;
}

export interface RouteSimulationObservation {
  outcome: string;
  failureOwner: string | null;
  selectedRouteId: string | null;
  humanApproved: boolean;
}

export interface RouteSimulationState {
  cursor: RouteSimulationCursor;
  counters: RouteSimulationCounters;
  draftRevision: number;
  stepIndex: number;
  pinned: boolean;
  // Потолок кругов цикла для сценария маршрута с `loop`; у прочих — null.
  loopMaxRounds: number | null;
  busy: boolean;
  error: string;
  stale: boolean;
  pendingHuman: RouteSimulationObservation | null;
  last: RouteSimulationStepResponse | null;
}

export const useRoutesStore = defineStore('routes', {
  state: () => ({
    opened: null as OpenedRoutesDocument | null,
    serverSnapshot: null as RouteDraft | null,
    promptPreview: null as { nodeId: string; result: RoutePromptPreviewResponse } | null,
    promptPreviewBusy: false,
    promptPreviewError: '',
    simulation: null as RouteSimulationState | null,
    simulationError: '',
  }),
});
