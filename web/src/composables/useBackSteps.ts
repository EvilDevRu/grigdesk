import {
  getCurrentScope,
  inject,
  onScopeDispose,
  provide,
  toValue,
  type InjectionKey,
  type MaybeRefOrGetter,
} from 'vue';
import { createBackSteps, rootBackSteps, type BackSteps } from '../shared/backSteps.ts';

const BACK_STEPS_KEY: InjectionKey<BackSteps> = Symbol('grigdesk-back-steps');

/**
 * Диалог с собственной навигацией (Настройки) владеет отдельным стеком шагов: Escape
 * и системный Назад внутри него закрывают внутренний экран диалога и не трогают ни
 * страницу под диалогом, ни историю маршрута. Дочерние страницы, вызвавшие useBackStep,
 * попадают в этот контейнер, пока он есть в цепочке provide/inject.
 */
export function provideBackSteps(): BackSteps {
  const steps = createBackSteps();

  provide(BACK_STEPS_KEY, steps);

  return steps;
}

/**
 * Внутренний шаг «Назад» живёт вместе с компонентом: активен, пока active истинно,
 * и снимается при размонтировании. Шаг попадает в ближайший контейнер диалога, а без
 * него — в корневой стек страниц. На широком экране шаг просто неактивен.
 */
export function useBackStep(active: MaybeRefOrGetter<boolean>, handler: () => void): void {
  const steps = inject(BACK_STEPS_KEY, rootBackSteps);
  const dispose = steps.push(() => {
    if (!toValue(active)) {
      return false;
    }

    handler();

    return true;
  });

  if (getCurrentScope()) {
    onScopeDispose(dispose);
  }
}
