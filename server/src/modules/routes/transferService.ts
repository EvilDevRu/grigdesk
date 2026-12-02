import {
  parseRouteTransferBundle, RoutesEditorContractError,
} from '../../../../shared/pipeline/routesEditorContracts.ts';
import type {
  RouteDraft, RouteDraftContent, RouteTransferBundle,
} from '../../../../shared/pipeline/routesEditorContracts.ts';

import { RoutesEditorStoreError } from './draftStore.ts';

/** Собирает routeId, на которые ссылаются переходы и декларации эскалации. */
function referencedRoutes(content: RouteDraftContent): string[] {
  const references = new Set<string>();
  const machines = [content.bootstrap,
    ...Object.values(content.routes).map((bundle) => bundle.route)];
  for (const machine of machines) {
    for (const record of machine.escalation) {
      for (const routeId of record.allowedRoutes) references.add(routeId);
    }
    for (const node of machine.nodes) {
      for (const action of [
        ...Object.values(node.on ?? {}), ...Object.values(node.onFailure ?? {}),
      ]) {
        for (const routeId of action?.escalate?.routes ?? []) references.add(routeId);
      }
    }
  }
  return [...references].filter((id) => !Object.hasOwn(content.routes, id)).sort();
}

/** Выгружает полный каталог или один маршрут без служебных полей публикации. */
export function exportRouteTransfer(draft: RouteDraft,
  routeId: string | null = null): RouteTransferBundle {
  let content: RouteDraftContent = {
    routes: structuredClone(draft.routes),
    bootstrap: structuredClone(draft.bootstrap),
    bootstrapPrompts: structuredClone(draft.bootstrapPrompts),
    presentation: structuredClone(draft.presentation),
    provenance: structuredClone(draft.provenance),
  };
  if (routeId !== null) {
    const route = draft.routes[routeId];
    if (!route) {
      throw new RoutesEditorStoreError('routes_bad_request', 'Маршрут отсутствует');
    }
    content = {
      routes: { [routeId]: structuredClone(route) },
      bootstrap: {
        schema: 2, kind: 'bootstrap', profile: draft.profile, id: 'scout',
        entry: null, sequence: { bootstrap: [] }, nodes: [], escalation: [],
      },
      bootstrapPrompts: {},
      presentation: {},
      provenance: {},
    };
  }
  return {
    format: 'grigdesk-route-authoring', schema: 1,
    sourceProfile: draft.profile,
    content,
    dependencies: routeId === null ? [] : referencedRoutes(content),
  };
}

/** Проверяет закрытый формат и согласованность объявленного источника. */
export function decodeRouteTransfer(value: unknown): RouteTransferBundle {
  const bundle = parseRouteTransferBundle(value);
  const machines = [bundle.content.bootstrap,
    ...Object.values(bundle.content.routes).map((entry) => entry.route)];
  if (machines.some((machine) => machine.profile !== bundle.sourceProfile)) {
    throw new RoutesEditorContractError('routeTransfer.sourceProfile');
  }
  const actual = referencedRoutes(bundle.content);
  if (bundle.dependencies.length && (actual.length !== bundle.dependencies.length
    || actual.some((id, index) => id !== bundle.dependencies[index]))) {
    throw new RoutesEditorContractError('routeTransfer.dependencies');
  }
  return bundle;
}

/** Меняет только профиль машин; внешние команды остаются данными для новой проверки. */
export function rebindRouteTransfer(bundle: RouteTransferBundle,
  targetProfile: string): RouteDraftContent {
  const content = structuredClone(bundle.content);
  content.bootstrap.profile = targetProfile;
  for (const entry of Object.values(content.routes)) {
    entry.route.profile = targetProfile;
  }
  return content;
}

/** Показывает цели, которых не хватает для выбранного целевого черновика. */
export function unresolvedRouteDependencies(bundle: RouteTransferBundle,
  target: RouteDraftContent): string[] {
  return bundle.dependencies.filter((id) => !Object.hasOwn(target.routes, id));
}
