import assert from 'node:assert/strict';
import test from 'node:test';

import { validateRoute } from '../../server/src/modules/routes/schema.ts';
import { makeDraft } from '../fixtures/routes-editor.mjs';
import { compileModule, compileVue, webFile } from './helpers/compile-vue.js';
import { installUiBrowser } from './helpers/ui-components.js';

process.env.NODE_ENV = 'test';

const policy = {
  runKey: 'BUILD',
  primary: 'claude',
  failover: ['codex'],
  source: 'profile-stage',
  models: { claude: { exact: 'synthetic-model', effort: 'high' } },
};

const capabilities = {
  schema: 1,
  commands: [{ id: 'project-check', label: 'Проверка', filesystem: ['state-only'] }],
  contextSections: [],
  filesystem: ['state-only', 'workspace-write'],
  timeoutClasses: ['standard', 'browser'],
  retryStrategies: ['none', 'runner-failover'],
};

/**
 * Монтирует инспектор со штатными контролами и записывает каждый присланный снимок.
 * Родитель применяет снимок сразу, как при записи одного шага истории редактора.
 */
async function fixture(t, document = makeDraft(), nodeId = 'build') {
  const browser = await installUiBrowser(t, 'http://grigdesk.test/#/routes');
  const Component = await compileVue(webFile('src/views/routes/RouteNodeInspector.vue'), {
    stubs: {
      '../../shared/routesApi.ts': `export const routesApi = {
        effectivePolicy: async () => (${JSON.stringify(policy)})
      };`,
    },
  });
  const { mount, flushPromises } = await import(
    '../../web/node_modules/@vue/test-utils/dist/vue-test-utils.esm-bundler.mjs'
  );
  const snapshots = [];
  const wrapper = mount(Component, {
    attachTo: browser.document.querySelector('#mount'),
    props: {
      document,
      nodeId,
      scope: { kind: 'route', routeId: 'quick' },
      capabilities,
      onChange: (next) => {
        snapshots.push(next);
        void wrapper.setProps({ document: next });
      },
    },
  });

  t.after(() => wrapper.unmount());

  return {
    wrapper,
    flushPromises,
    snapshots,
    node: () => (snapshots.at(-1) ?? document).routes.quick.route.nodes.find((item) => item.id === nodeId),
  };
}

async function select(wrapper, id, value) {
  await wrapper.get(`select[data-test="${id}"]`).setValue(value);
}

test('Название применяется по blur и Ctrl+Enter. При повторном blur снимок не создаётся', async (t) => {
  const { wrapper, snapshots, node } = await fixture(t);
  const label = wrapper.get('[data-test="node-label"]');

  await label.setValue('Исправление');
  assert.equal(snapshots.length, 0);
  await label.trigger('blur');
  assert.equal(node().label, 'Исправление');

  await label.setValue('Проверка');
  await label.trigger('keydown', { key: 'Enter', ctrlKey: true });
  await label.trigger('blur');
  assert.equal(node().label, 'Проверка');
  assert.equal(snapshots.length, 2);
});

test('Права и число исполнителей сохраняются отдельно от переходов', async (t) => {
  const draft = makeDraft();
  const original = draft.routes.quick.route.nodes[0];

  original.policy.timeoutClass = 'delivery';
  original.policy.budgetClass = 'project-budget';

  const { wrapper, snapshots, node } = await fixture(t, draft);

  await wrapper.get('[data-test="stage-parallel"]').setValue(true);
  assert.equal(node().fanout.maxExecutors, 2);
  await wrapper.get('[data-test="stage-executor-count"]').setValue('4');
  assert.equal(node().fanout.maxExecutors, 4);
  await select(wrapper, 'stage-rights', 'write');
  assert.equal(node().policy.filesystem, 'workspace-write');
  assert.equal(node().policy.timeoutClass, 'delivery');
  assert.equal(node().policy.budgetClass, 'project-budget');
  assert.equal(node().fanout.maxExecutors, 1);
  assert.deepEqual(node().on, draft.routes.quick.route.nodes[0].on);
  assert.equal(snapshots.length, 3);
  assert.match(wrapper.text(), /несколько исполнителей доступны только/i);
});

test('Права стенда требуют браузерного времени, контекст сервисов удаляется при выходе', async (t) => {
  const draft = makeDraft();
  const original = draft.routes.quick.route.nodes[0];

  original.policy.budgetClass = 'project-budget';
  delete original.policy.timeoutClass;

  const { wrapper, snapshots, node } = await fixture(t, draft);

  await select(wrapper, 'stage-rights', 'write');
  assert.equal(node().policy.timeoutClass, 'standard');
  await select(wrapper, 'stage-rights', 'stand');
  assert.equal(node().policy.timeoutClass, 'browser');
  assert.equal(node().policy.budgetClass, 'project-budget');
  assert.equal(node().prompt.requiredContext.includes('services'), true);
  await select(wrapper, 'stage-rights', 'read');
  assert.equal(node().policy.timeoutClass, 'browser');
  assert.equal(node().policy.budgetClass, 'project-budget');
  assert.deepEqual(node().prompt.requiredContext, original.prompt.requiredContext);
  assert.deepEqual(node().on, original.on);
  assert.equal(snapshots.length, 3);
});

test('При выходе из режима стенда сохраняется контекст условного блока', async (t) => {
  const draft = makeDraft();
  const original = draft.routes.quick.route.nodes[0];

  original.policy.browser = 'allow';
  original.policy.timeoutClass = 'browser';
  original.prompt.requiredContext.push('services');
  original.prompt.blocks[1].when = { context: 'services.enabled', equals: true };

  const { wrapper, snapshots, node } = await fixture(t, draft);

  await select(wrapper, 'stage-rights', 'read');

  assert.equal(node().policy.browser, 'forbid');
  assert.deepEqual(node().prompt, original.prompt);
  assert.equal(snapshots.length, 1);

  const { route, prompts } = snapshots[0].routes.quick;

  assert.doesNotThrow(() => validateRoute(route, {
    profile: 'sample',
    routeId: 'quick',
    promptFiles: Object.keys(prompts),
  }));
});

test('Полная инструкция доступна только агенту', async (t) => {
  const { wrapper } = await fixture(t);

  await wrapper.get('[data-test="route-open-full-prompt"]').trigger('click');
  assert.equal(wrapper.emitted('show-prompt')?.length, 1);

  for (const nodeId of ['check', 'gate_accept', 'check_status']) {
    await wrapper.setProps({ nodeId });
    assert.equal(wrapper.find('[data-test="route-open-full-prompt"]').exists(), false);
  }
});

test('Ручные права и повторы сохраняются при правке названия', async (t) => {
  const draft = makeDraft();
  const original = draft.routes.quick.route.nodes[0];

  original.policy.filesystem = 'transactional-write';
  original.retry.productFailure = 3;

  const { wrapper, snapshots, node } = await fixture(t, draft);

  assert.match(wrapper.text(), /настроено вручную в JSON/i);
  await wrapper.get('[data-test="node-label"]').setValue('Своя настройка');
  await wrapper.get('[data-test="node-label"]').trigger('blur');
  assert.deepEqual(node().policy, original.policy);
  assert.deepEqual(node().fanout, original.fanout);
  assert.deepEqual(node().retry, original.retry);
  assert.equal(snapshots.length, 1);
});

test('Выбор возврата пишет отказы и диапазон reset одним изменением', async (t) => {
  const { wrapper, snapshots, node } = await fixture(t, makeDraft(), 'check');

  await select(wrapper, 'stage-failure', 'return');
  assert.deepEqual(node().onFailure.tests, { rewind: 'build', reset: ['build', 'check'] });
  assert.deepEqual(node().onFailure.environment, { stop: 'human' });
  assert.equal(snapshots.length, 1);
});

test('У ведущего и исполнителя цикла нет пресетов, заменяющих обязательные переходы', async (t) => {
  const draft = makeDraft();
  const bundle = draft.routes.quick;
  const [worker, , , gate] = bundle.route.nodes;
  const rewind = { rewind: worker.id, reset: [worker.id, 'lead'] };
  const next = { next: 'lead' };
  const stop = { stop: 'human' };
  const lead = {
    ...structuredClone(worker),
    id: 'lead',
    runKey: 'LEAD',
    on: {
      done: { next: gate.id },
      skipped: stop,
      failed: rewind,
      exhausted: stop,
    },
    onFailure: {
      build: rewind,
      tests: rewind,
      plan: stop,
      human: stop,
      environment: stop,
    },
  };

  worker.on = {
    done: next,
    skipped: next,
    failed: next,
    exhausted: stop,
  };
  worker.onFailure = {
    build: next,
    tests: next,
    plan: next,
    human: next,
    environment: stop,
  };
  gate.on.rejected = { rewind: worker.id, reset: [worker.id, lead.id, gate.id] };
  bundle.route.nodes = [worker, lead, gate];
  bundle.route.entry = lead.id;
  bundle.route.loop = { lead: lead.id, worker: worker.id };
  bundle.route.sequence.main = [worker.id, lead.id, gate.id];

  assert.doesNotThrow(() => validateRoute(bundle.route, {
    profile: 'sample',
    routeId: 'quick',
    promptFiles: Object.keys(bundle.prompts),
  }));

  const { wrapper, snapshots } = await fixture(t, draft, lead.id);
  const commands = await compileModule(webFile('src/views/routes/routeCommands.ts'));
  const scope = { kind: 'route', routeId: 'quick' };

  for (const id of [lead.id, worker.id]) {
    await wrapper.setProps({ nodeId: id });
    assert.equal(wrapper.find('[data-test="stage-failure"]').exists(), false);

    const note = wrapper.get('[data-test="stage-loop-failure"]').text();

    assert.match(note, /переходы при отказе заданы циклом/i);

    for (const preset of ['ask', 'stop']) {
      const result = commands.setStageFailure(draft, scope, id, { preset });

      assert.equal(result.draft === draft, true);
      assert.equal(result.issues[0]?.code, 'loop_failure_managed');
    }
  }

  assert.equal(snapshots.length, 0);
  await wrapper.setProps({ nodeId: gate.id });
  assert.equal(wrapper.find('[data-test="stage-failure"]').exists(), true);
});

test('Команда выбирается из профиля, недоступная запись остаётся видимой', async (t) => {
  const draft = makeDraft();
  const oldCommand = draft.routes.quick.route.nodes.find((node) => node.id === 'check');

  oldCommand.commandId = 'old-command';
  oldCommand.policy.filesystem = 'workspace-write';
  oldCommand.policy.timeoutClass = 'delivery';
  oldCommand.policy.budgetClass = 'project-budget';

  const { wrapper, node } = await fixture(t, draft, 'check');

  assert.match(wrapper.text(), /old-command.*недоступна/i);
  await select(wrapper, 'stage-work-command', 'project-check');
  assert.equal(node().commandId, 'project-check');
  assert.equal(node().policy.filesystem, 'state-only');
  assert.equal(node().policy.timeoutClass, 'delivery');
  assert.equal(node().policy.budgetClass, 'project-budget');
});

test('Вопрос сохраняется, статус доступен для чтения', async (t) => {
  const { wrapper, node } = await fixture(t, makeDraft(), 'gate_accept');
  const question = wrapper.get('[data-test="stage-work-text"]');

  await question.setValue('Сдаём?');
  await question.trigger('blur');
  assert.equal(node().description, 'Сдаём?');
  assert.equal(wrapper.find('[data-test="action-on-rejected"]').exists(), false);
  await wrapper.get('[data-test="stage-details"]').trigger('click');
  assert.equal(wrapper.find('[data-test="action-on-rejected"]').exists(), true);
  await wrapper.setProps({ nodeId: 'check_status' });
  assert.match(wrapper.get('[data-test="stage-service-status"]').text(), /служебный статус этапа/i);
  assert.equal(wrapper.find('input').exists(), false);
});

test('Правка основной инструкции сохраняет условный блок', async (t) => {
  const draft = makeDraft();
  const { wrapper, snapshots } = await fixture(t, draft);
  const instruction = wrapper.get('[data-test="stage-work-text"]');

  await instruction.setValue('Проверь задачу.\n');
  await instruction.trigger('blur');

  const bundle = snapshots[0].routes.quick;

  assert.equal(bundle.prompts['prompts/build.base.md'], 'Проверь задачу.\n');
  assert.deepEqual(bundle.route.nodes[0].prompt, draft.routes.quick.route.nodes[0].prompt);
  assert.equal(bundle.prompts['prompts/build.audit.md'],
    draft.routes.quick.prompts['prompts/build.audit.md']);
});

test('Смена типа показывает потери и записывает выбранную команду одним снимком', async (t) => {
  const draft = makeDraft();
  const { wrapper, snapshots, node } = await fixture(t, draft);

  await select(wrapper, 'executor-type', 'command');
  assert.match(wrapper.get('[data-test="type-change-preview"]').text(), /Создай проверяемый результат/);
  assert.equal(wrapper.get('[data-test="apply-type-change"]').element.disabled, true);
  await wrapper.get('[data-test="cancel-type-change"]').trigger('click');
  assert.equal(snapshots.length, 0);
  await select(wrapper, 'executor-type', 'command');
  await select(wrapper, 'stage-work-command', 'project-check');
  await wrapper.get('[data-test="apply-type-change"]').trigger('click');
  assert.equal(snapshots.length, 1);
  assert.equal(node().executor, 'command');
  assert.equal(node().commandId, 'project-check');
  assert.equal(Object.hasOwn(node(), 'prompt'), false);
  assert.equal(Object.hasOwn(snapshots[0].routes.quick.prompts, 'prompts/build.base.md'), false);
});

test('Переходы и модель находятся в «Подробнее». Правка done сохраняет остальные исходы', async (t) => {
  const draft = makeDraft();
  const { wrapper, flushPromises, snapshots, node } = await fixture(t, draft);

  assert.equal(wrapper.find('[data-test="action-on-done"]').exists(), false);
  await wrapper.get('[data-test="stage-details"]').trigger('click');
  await flushPromises();
  assert.match(wrapper.text(), /synthetic-model/);
  assert.equal(snapshots.length, 0);
  await select(wrapper, 'action-on-done', 'stop');
  await select(wrapper, 'stop-kind-on-done', 'failed');
  assert.deepEqual(node().on, { ...draft.routes.quick.route.nodes[0].on, done: { stop: 'failed' } });
});
