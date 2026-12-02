import type { RouteDraftContent } from '../../../../shared/pipeline/routesEditorContracts.ts';

import type { RoutesStore } from './store.ts';

/**
 * Собирает полный авторский снимок неизменяемого каталога и его инструкций по точному хешу.
 * Используется просмотром current и переносом в черновик после проверки файлового профиля.
 */
export async function readRouteAuthoringSnapshot(store: RoutesStore, profile: string,
  hash: string): Promise<RouteDraftContent> {
  const { catalog, bootstrap, prompts } = await store.readCatalog(profile, hash);
  const routes = await Promise.all(Object.entries(catalog.routes).map(async ([id, routeHash]) => {
    const bundle = await store.readRoute(profile, id, routeHash);

    return [id, { route: bundle.route, prompts: bundle.prompts }] as const;
  }));

  return {
    routes: Object.fromEntries(routes) as RouteDraftContent['routes'],
    bootstrap: bootstrap as RouteDraftContent['bootstrap'],
    bootstrapPrompts: prompts,
    presentation: {},
    provenance: {},
  };
}
