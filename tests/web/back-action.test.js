import assert from 'node:assert/strict';
import test from 'node:test';
import { installUiBrowser } from './helpers/ui-components.js';
import { compileModule, webFile } from './helpers/compile-vue.js';

test('Назад закрывает верхний слой, затем историю; корень возвращает false', async (t) => {
  await installUiBrowser(t);

  const stack = await import('../../web/src/services/layers/stack.ts');

  globalThis.__backStack = stack;

  const { installBackAction } = await compileModule(webFile('src/shared/backAction.ts'), {
    stubs: {
      '../ui.ts': 'export const closeTopLayer = (...args) => globalThis.__backStack.closeTopLayer(...args);\n'
        + 'export const setEscapeFallback = () => () => {};',
      './backSteps.ts': 'export const rootBackSteps = { run: () => false };',
    },
  });
  const router = {
    options: { history: { state: { back: null } } },
    back() {
      this.called = true;
    },
  };
  const dispose = installBackAction(router);
  let closed = false;
  const layer = stack.registerUiLayer('back-test', {
    name: 'dialog',
    close() {
      closed = true;
      layer.unregister();
    },
  });

  assert.equal(window.grigdeskBack(), true);
  assert.equal(closed, true);
  assert.equal(window.grigdeskBack(), false);
  router.options.history.state.back = '/board';
  assert.equal(window.grigdeskBack(), true);
  assert.equal(router.called, true);
  dispose();
  delete globalThis.__backStack;
  assert.equal(window.grigdeskBack, undefined);
});


test('W8: экран машин закрывается до перехода по истории', async (t) => {
  await installUiBrowser(t);

  const { installBackAction } = await compileModule(webFile('src/shared/backAction.ts'), {
    stubs: {
      '../ui.ts': 'export const closeTopLayer = () => false; export const setEscapeFallback = () => () => {};',
      './backSteps.ts': 'export const rootBackSteps = { run: () => false };',
    },
  });
  let machines = true;
  let backs = 0;
  const router = { options: { history: { state: { back: '/chats' } } }, back: () => backs += 1 };
  const dispose = installBackAction(router, () => {
    if (!machines) {
      return false;
    }

    machines = false;

    return true;
  });

  t.after(dispose);
  assert.equal(window.grigdeskBack(), true);
  assert.equal(machines, false);
  assert.equal(backs, 0);
  assert.equal(window.grigdeskBack(), true);
  assert.equal(backs, 1);
});

/**
 * Загружает политику Назад вместе с настоящим стеком шагов и собирает fallback Escape.
 * Стек и policy должны видеть один экземпляр, поэтому модуль шагов стабится глобально.
 */
async function installStepsBackAction(t) {
  await installUiBrowser(t);

  const steps = await compileModule(webFile('src/shared/backSteps.ts'));

  globalThis.__backSteps = steps;
  globalThis.__backFallback = [];

  const { installBackAction } = await compileModule(webFile('src/shared/backAction.ts'), {
    stubs: {
      '../ui.ts': 'export const closeTopLayer = () => false;\n'
        + 'export const setEscapeFallback = (handler) => { globalThis.__backFallback.push(handler); return () => {}; };',
      './backSteps.ts': 'export const rootBackSteps = globalThis.__backSteps.rootBackSteps;',
    },
  });
  const router = {
    options: { history: { state: { back: '/board' } } },
    backs: 0,
    back() {
      this.backs += 1;
    },
  };
  const dispose = installBackAction(router);

  t.after(() => {
    dispose();
    delete globalThis.__backSteps;
    delete globalThis.__backFallback;
  });

  return { steps: steps.rootBackSteps, router };
}

test('Внутренний шаг страницы закрывается до истории; неактивный и снятый шаг пропускается', async (t) => {
  const { steps, router } = await installStepsBackAction(t);
  let open = false;
  const remove = steps.push(() => open);

  assert.equal(window.grigdeskBack(), true);
  assert.equal(router.backs, 1);

  open = true;
  assert.equal(window.grigdeskBack(), true);
  assert.equal(router.backs, 1);

  remove();
  open = false;
  assert.equal(window.grigdeskBack(), true);
  assert.equal(router.backs, 2);
});

test('Шаги выполняются с вершины: последний открытый экран закрывается первым', async (t) => {
  const { steps, router } = await installStepsBackAction(t);
  const order = [];

  steps.push(() => {
    order.push('page');

    return false;
  });
  const removeTop = steps.push(() => {
    order.push('top');

    return true;
  });

  assert.equal(window.grigdeskBack(), true);
  assert.deepEqual(order, ['top']);
  assert.equal(router.backs, 0);

  removeTop();
  assert.equal(window.grigdeskBack(), true);
  assert.deepEqual(order, ['top', 'page']);
  assert.equal(router.backs, 1);
});

test('Escape без слоёв получает тот же стек шагов, что и системный Назад', async (t) => {
  const { steps, router } = await installStepsBackAction(t);
  let open = true;

  steps.push(() => open);
  assert.equal(globalThis.__backFallback.length, 1);
  assert.equal(globalThis.__backFallback[0](new KeyboardEvent('keydown', { key: 'Escape' })), true);
  assert.equal(router.backs, 0);

  open = false;
  assert.equal(globalThis.__backFallback[0](new KeyboardEvent('keydown', { key: 'Escape' })), false);
});
