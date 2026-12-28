import { isRecord } from '../../../../shared/lib/objects.ts';
import { buildRouteGraph } from '../../../../shared/pipeline/routeGraphView.ts';
import type { RouteMachine } from '../../../../shared/pipeline/routeGraphView.ts';
import type { DraftMachine } from '../../../../shared/pipeline/routeDefinition.ts';
import type {
  RouteDraft,
  RouteDraftContent,
  RouteMap,
  RouteMapStep,
} from '../../../../shared/pipeline/routesEditorContracts.ts';

import { compareCatalogDocuments } from './compare.ts';
import { RoutesEditorStoreError } from './draftStore.ts';
import type { RoutesEditorService } from './editorService.ts';

/**
 * Не подставляем первый этап вместо пустого входа незаконченного черновика.
 * Разведка и маршрут используют разные части sequence, но одну раскладку.
 */
function machine(value: DraftMachine): RouteMachine {
  return {
    entry: value.entry ?? '',
    nodes: value.nodes,
    bootstrap: value.bootstrap,
    loop: value.loop,
    sequence: {
      bootstrap: value.sequence.bootstrap,
      main: value.sequence.main ?? [],
      tail: value.sequence.tail ?? [],
    },
  };
}

/**
 * Учитываем сохранённые координаты старого редактора только целиком.
 * Совпадающие или неполные точки должны оставить этапы доступными по порядку.
 */
function placeNodes(
  document: RouteDraftContent,
  id: string,
  nodes: Array<{
    scope: string;
    origin: string;
    point: [number, number];
  }>,
): void {
  const points = nodes.map((node) => {
    const prefix = node.scope === 'bootstrap' ? 'b:' : `r:${id}:`;
    const item = document.presentation[prefix + node.origin];

    if (isRecord(item) && typeof item.x === 'number' && typeof item.y === 'number'
      && Number.isFinite(item.x) && Number.isFinite(item.y)) {
      return [item.x, item.y] as [number, number];
    }

    return node.point;
  });

  if (new Set(points.map((point) => point.join(','))).size === points.length) {
    nodes.forEach((node, index) => {
      node.point = points[index]!;
    });
  }
}

/**
 * Берём переходы из того же построителя, что живая попытка. В обзор попадают
 * роли и разрешения, но не промпты, параметры стенда, пути и содержимое файлов.
 */
function routeMap(document: RouteDraftContent, id: string) {
  const route = document.routes[id]!.route;
  const graph = buildRouteGraph(machine(route), id, {
    bootstrap: machine(document.bootstrap),
    includeSandbox: false,
  });
  const byScope = {
    route: new Map(route.nodes.map((item) => [item.id, item])),
    bootstrap: new Map(document.bootstrap.nodes.map((item) => [item.id, item])),
  };
  const nodes = Object.entries(graph.pos).map(([key, point]): RouteMapStep => {
    const origin = graph.nodeOrigins[key]!;

    if (!origin.executable || origin.scope === 'synthetic' || !origin.originId) {
      throw new RoutesEditorStoreError('routes_bad_request', 'Этап схемы не найден');
    }

    const node = byScope[origin.scope].get(origin.originId)!;

    return {
      id: key,
      origin: node.id,
      scope: origin.scope,
      kind: graph.nodes[key]![0],
      key: graph.keys[key] ?? '',
      label: node.label ?? '',
      description: node.description ?? '',
      command: node.commandId ?? '',
      browser: node.policy?.browser === 'allow',
      filesystem: node.policy?.filesystem ?? '',
      point,
    };
  });

  placeNodes(document, id, nodes);

  const first = graph.edges.find(([source]) => source === '_start');

  return {
    id,
    title: route.title || id,
    entry: first?.[1] ?? '',
    nodes,
    edges: graph.edges.filter(([source]) => source !== '_start'),
    transitions: graph.transitions,
    loop: graph.loop,
  };
}

/**
 * Публикуется весь каталог. Для подтверждения перечисляем и затронутые
 * соседние маршруты, и отличия этапов, даже если изменились только инструкции.
 */
function differences(current: RouteDraftContent | null, draft: RouteDraft) {
  return compareCatalogDocuments(current, draft).map((change) => {
    const id = change.routeId;
    const before = id ? current?.routes[id]?.route : current?.bootstrap;
    const after = id ? draft.routes[id]?.route : draft.bootstrap;
    const oldIds = new Set(before?.nodes.map((node) => node.id));
    const newIds = new Set(after?.nodes.map((node) => node.id));

    return {
      id: id ?? '',
      title: after?.title || before?.title || id || '',
      kind: change.kind,
      added: [...newIds].filter((key) => !oldIds.has(key)),
      removed: [...oldIds].filter((key) => !newIds.has(key)),
      instructions: change.fields.some((field) => field.path.startsWith('/prompts')),
      transitions: change.fields.some((field) => /\/(on|onFailure|entry|sequence)(\/|$)/.test(field.path)),
    };
  });
}

/**
 * Один ответ относится к точному current либо к одной версии открытого черновика.
 * Смена current или документа во время проверки отсекается повторно на публикации.
 */
export async function readRouteMap(
  service: RoutesEditorService,
  profile: string,
  query: unknown,
): Promise<RouteMap> {
  if (!isRecord(query) || Object.keys(query).some((key) => !['draftId', 'catalogHash'].includes(key))
    || (query.draftId !== undefined && (typeof query.draftId !== 'string' || !query.draftId))
    || (query.catalogHash !== undefined && (typeof query.catalogHash !== 'string' || !query.catalogHash))
    || (query.draftId && query.catalogHash)) {
    throw new RoutesEditorStoreError('routes_bad_request', 'Нужен один источник схемы');
  }

  const info = await service.info(profile);

  if (query.catalogHash && query.catalogHash !== info.currentCatalogHash) {
    throw new RoutesEditorStoreError('routes_draft_conflict', 'Каталог изменился');
  }

  const current = info.currentCatalogHash
    ? await service.fromCatalog(profile, info.currentCatalogHash) : null;
  const draft = query.draftId ? await service.draftStore.read(profile, query.draftId) : null;

  if (draft && draft.state !== 'editing') {
    throw new RoutesEditorStoreError('routes_draft_conflict', 'Черновик закрыт');
  }

  const document = draft ?? current;
  const latest = query.catalogHash ? null
    : (await service.draftStore.list(profile)).drafts.find((item) => item.state === 'editing');

  return {
    profile,
    source: info.source,
    currentCatalogHash: info.currentCatalogHash,
    capabilitiesHash: info.capabilitiesHash,
    commands: info.capabilities.commands.map(({ id, label }) => ({ id, label })),
    issues: info.issues,
    latest: latest ?? null,
    draft: draft ? {
      id: draft.id,
      revision: draft.revision,
      baseCatalogHash: draft.baseCatalogHash,
      baseSourceRevision: draft.baseSourceRevision,
    } : null,
    changes: draft ? differences(current, draft) : [],
    rows: document ? Object.keys(document.routes).sort().map((id) => routeMap(document, id)) : [],
  };
}
