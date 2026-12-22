import type { ComputedRef, InjectionKey } from 'vue';

type OpenStorage = (id: string, changed?: () => void) => void;

// Обе точки входа открывают одно окно текущей машины. Старый сервер или
// отключение машины убирают действие вместе с доступом к её хранилищу.
export const projectStorageAction: InjectionKey<ComputedRef<OpenStorage | null>> = Symbol();
