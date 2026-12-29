import type { ProjectRepoInput } from '../../shared/runtime/projectsContracts.ts';
import type { RouteRevision } from '../../shared/pipeline/routesContracts.ts';
import type { FactoryGraphData } from '../../shared/pipeline/factoryGraphContracts.ts';

type IsUnchecked<Value> = 0 extends (1 & Value) ? true : false;
type Checked<Value extends false> = Value;

export type ProjectIsChecked = Checked<IsUnchecked<ProjectRepoInput>>;
export type RevisionIsChecked = Checked<IsUnchecked<RouteRevision>>;

/**
 * Эти примеры выполняет только компилятор. Каждое ожидаемое нарушение обязано
 * оставаться ошибкой: ослабление контракта сломает обязательный typecheck.
 */
function checkPipelineContracts(
  input: unknown,
  revision: RouteRevision,
  graph: FactoryGraphData,
): void {
  // @ts-expect-error Ответ сети — unknown: превращать его в модель обязан декодер.
  const rawRevisions: RouteRevision[] = input;

  const badRepo: ProjectRepoInput = {
    key: 'be',
    dir: '/srv/be',
    // @ts-expect-error Источник пути назначает сервер: клиент его не присылает.
    from: 'grigdesk',
  };

  // @ts-expect-error Каталог повреждённой ревизии может отсутствовать целиком.
  revision.routes.length;

  // @ts-expect-error Схема опубликованного маршрута не обещает статусов: их даёт прогон.
  const statuses: Record<string, string> = graph.statuses;

  void rawRevisions;
  void badRepo;
  void statuses;
}

void checkPipelineContracts;
