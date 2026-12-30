import type { RouteNodeDoc, RouteTransitionDoc } from '../../../shared/pipeline/routeDefinition.ts';

type Node = Pick<RouteNodeDoc, 'id' | 'executor' | 'on' | 'onFailure'>;

/**
 * Собираем обратные дуги до ближайших ворот. Учитываем отказы и петли, потому что
 * перед запуском агента неизвестно, по какой из разрешённых веток он завершится.
 */
export function publicationSources(nodes: readonly Node[]) {
  const sources = new Set<string>();

  if (!nodes.some((node) => node.id === 'ship')) {
    return sources;
  }

  const parents = new Map<string, Set<string>>();

  for (const node of nodes) {
    if (node.executor === 'gate') {
      continue;
    }

    for (const action of [...Object.values(node.on ?? {}), ...Object.values(node.onFailure ?? {})]) {
      const target = action.next ?? action.rewind;

      if (target) {
        const previous = parents.get(target) ?? new Set<string>();

        previous.add(node.id);
        parents.set(target, previous);
      }
    }
  }

  // Итератор Set посещает и добавленных предков. Каждая вершина обходится один раз.
  sources.add('ship');

  for (const id of sources) {
    for (const parent of parents.get(id) ?? []) {
      sources.add(parent);
    }
  }

  return sources;
}

/**
 * На воротах известен выбранный исход. Его проверяем отдельно от остальных веток.
 * Следующая пауза потребует своего нового согласия даже в том же запуске.
 */
export function gatePublication(nodes: readonly Node[], id: string) {
  const gate = nodes.find((row) => row.id === id && row.executor === 'gate');
  const sources = publicationSources(nodes);

  if (!gate?.on?.approved || !gate.on.rejected) {
    throw new Error('В закреплённом маршруте отсутствуют переходы ворот.');
  }

  const leadsToShip = (action: RouteTransitionDoc) => sources.has(action.next ?? action.rewind ?? '');

  return {
    approved: leadsToShip(gate.on.approved),
    rejected: leadsToShip(gate.on.rejected),
  };
}
