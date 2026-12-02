import type { useRoutesStore } from '../../stores/routes.ts';
import { routesApi } from '../../shared/routesApi.ts';

export type RoutesStore = ReturnType<typeof useRoutesStore>;

interface RoutesRuntime {
  api: typeof routesApi;
}

const runtimes = new WeakMap<object, RoutesRuntime>();

/**
 * Возвращает или создаёт служебное состояние конкретного store.
 * Временные таймеры и запросы живут вне сериализуемого Pinia-состояния.
 */
export function runtimeOf(store: RoutesStore): RoutesRuntime {
  let runtime = runtimes.get(store);

  if (!runtime) {
    runtime = { api: routesApi };
    runtimes.set(store, runtime);
  }

  return runtime;
}

/**
 * Подменяет транспорт предпросмотра и симуляции в изолированной проверке.
 * Запросы остальных экземпляров стора используют штатный API.
 */
export function configureRoutesRuntime(store: RoutesStore,
  options: { api: Partial<typeof routesApi> }): void {
  const runtime = runtimeOf(store);

  runtime.api = { ...runtime.api, ...options.api };
}
