import assert from 'node:assert/strict';
import test from 'node:test';

import { makeDraft } from '../fixtures/routes-editor.mjs';
import { compileModule, compileVue, webFile } from './helpers/compile-vue.js';
import { installUiBrowser } from './helpers/ui-components.js';

process.env.NODE_ENV = 'test';

test('RE-E6-01: проблема адресует узел и путь, правка делает отчёт устаревшим', async (t) => {
  const browser = await installUiBrowser(t, 'http://grigdesk.test/#/routes');
  const { createPinia, setActivePinia } = await import(
    '../../web/node_modules/pinia/dist/pinia.mjs'
  );
  const Component = await compileVue(webFile('src/views/routes/RouteProblems.vue'), {
    stubs: { '../../ui': (`
      import { defineComponent, h } from 'vue';
      export const UiButton = defineComponent({ emits: ['click'], setup(_, { emit, slots, attrs }) {
        return () => h('button', { ...attrs, onClick: () => emit('click') }, slots.default?.());
      } });
    `) +
      "\nexport { vTooltip } from \"./src/services/tooltipDirective.ts\";" },
  });
  const { mount } = await import(
    '../../web/node_modules/@vue/test-utils/dist/vue-test-utils.esm-bundler.mjs'
  );
  const issue = { code: 'prompt_required', severity: 'error', scope: 'route',
    routeId: 'quick', nodeId: 'build', path: '/routes/quick/route/nodes/0/prompt/blocks/0',
    message: 'Добавьте инструкцию' };
  const focused = [];
  const wrapper = mount(Component, {
    attachTo: browser.document.querySelector('#mount'),
    props: { issues: [issue], stale: false, onFocus: (value) => focused.push(value) },
  });
  t.after(() => wrapper.unmount());
  assert.match(wrapper.text(), /Добавьте инструкцию/);
  await wrapper.find('[data-test="focus-issue"]').trigger('click');
  assert.deepEqual(focused, [issue]);

  const section = await compileModule(webFile('src/actions/routes/index.ts'));
  setActivePinia(createPinia());
  const store = section.useRoutesStore();
  const draft = makeDraft();

  store.opened = {
    profile: 'sample',
    draftId: draft.id,
    readOnly: false,
  };
  store.serverSnapshot = structuredClone(draft);
  store.localDocument = structuredClone(draft);
  store.validatedRevision = draft.revision;
  store.validatedGeneration = 0;
  store.validatedCapabilitiesHash = 'b'.repeat(64);
  assert.equal(store.canPublish, true);
  section.applyLocalChange((local) => { local.title = 'Правка после проверки'; });
  assert.equal(store.canPublish, false);
  section.cancelDraftSave();
});

test('RE-E6-02: клиент держит сравнение с точной ревизией, current и source', async () => {
  const { createPinia, setActivePinia } = await import(
    '../../web/node_modules/pinia/dist/pinia.mjs'
  );
  const section = await compileModule(webFile('src/actions/routes/index.ts'));
  setActivePinia(createPinia());
  const store = section.useRoutesStore();
  const draft = makeDraft();
  const hash = 'a'.repeat(64);

  store.opened = {
    profile: 'sample',
    draftId: draft.id,
    readOnly: false,
  };
  store.serverSnapshot = structuredClone(draft);
  store.localDocument = structuredClone(draft);
  const report = { draftId: draft.id, draftRevision: 1,
    currentCatalogHash: hash, sourceMode: 'editor', sourceRevision: 3,
    capabilitiesHash: 'b'.repeat(64), changes: [{ scope: 'route', routeId: 'quick',
      kind: 'changed', before: { prompts: { base: 'Старая инструкция' } },
      after: { prompts: { base: 'Новая инструкция' } } }] };
  section.configureRoutesRuntime(store, { api: { compareDraft: async () => report } });
  await section.compareDraft();
  assert.deepEqual(store.compareReport, report);
  assert.equal(store.compareGeneration, 0);
});

test('RE-E6-02: публикация отправляет показанные revision/hash/source и один operationId',
  async () => {
    const { createPinia, setActivePinia } = await import(
      '../../web/node_modules/pinia/dist/pinia.mjs'
    );
    const section = await compileModule(webFile('src/actions/routes/index.ts'));
    setActivePinia(createPinia());
    const store = section.useRoutesStore();
    const draft = makeDraft();
    const currentCatalogHash = 'a'.repeat(64);

    store.opened = {
      profile: 'sample',
      draftId: draft.id,
      readOnly: false,
    };
    store.serverSnapshot = structuredClone(draft);
    store.localDocument = structuredClone(draft);
    store.validatedRevision = 1;
    store.validatedGeneration = 0;
    store.validatedCapabilitiesHash = 'b'.repeat(64);
    store.compareReport = { draftId: draft.id, draftRevision: 1,
      currentCatalogHash, sourceMode: 'editor', sourceRevision: 3,
      capabilitiesHash: 'b'.repeat(64), changes: [] };
    store.compareGeneration = 0;
    const calls = [];
    section.configureRoutesRuntime(store, {
      operationId: () => '22222222-2222-4222-8222-222222222222',
      api: { publishDraft: async (...args) => {
        calls.push(args);
        return { operationId: '22222222-2222-4222-8222-222222222222',
          requestHash: 'c'.repeat(64), draftId: draft.id, draftRevision: 1,
          fromCatalogHash: currentCatalogHash, toCatalogHash: 'd'.repeat(64),
          sourceRevision: 3, state: 'committed', currentChanged: true,
          createdAt: '2026-01-01T00:00:00.000Z' };
      } },
    });
    await section.publishComparedDraft();
    assert.deepEqual(calls, [['sample', draft.id, {
      expectedRevision: 1, expectedCatalogHash: currentCatalogHash,
      expectedSourceRevision: 3, operationId: '22222222-2222-4222-8222-222222222222',
    }]]);
  });

test('RE-E6-03: правка после compare запрещает подтверждение старого снимка', async () => {
  const { createPinia, setActivePinia } = await import(
    '../../web/node_modules/pinia/dist/pinia.mjs'
  );
  const section = await compileModule(webFile('src/actions/routes/index.ts'));
  setActivePinia(createPinia());
  const store = section.useRoutesStore();
  const draft = makeDraft();

  store.opened = {
    profile: 'sample',
    draftId: draft.id,
    readOnly: false,
  };
  store.serverSnapshot = structuredClone(draft);
  store.localDocument = structuredClone(draft);
  store.validatedRevision = 1;
  store.validatedGeneration = 0;
  store.validatedCapabilitiesHash = 'b'.repeat(64);
  store.compareReport = { draftId: draft.id, draftRevision: 1,
    currentCatalogHash: 'a'.repeat(64), sourceMode: 'editor', sourceRevision: 3,
    capabilitiesHash: 'b'.repeat(64), changes: [] };
  store.compareGeneration = 0;
  const calls = [];
  section.configureRoutesRuntime(store, { api: { publishDraft: async (...args) => {
    calls.push(args);
  } } });
  assert.equal(store.canConfirmPublish, true);
  section.applyLocalChange((local) => { local.title = 'Новее сравнения'; });
  assert.equal(store.canConfirmPublish, false);
  await section.publishComparedDraft();
  assert.equal(calls.length, 0);
  section.cancelDraftSave();
});

test('RE-E6-04: переход источника требует согласия и свежего compare', async () => {
  const { createPinia, setActivePinia } = await import(
    '../../web/node_modules/pinia/dist/pinia.mjs'
  );
  const section = await compileModule(webFile('src/actions/routes/index.ts'));
  setActivePinia(createPinia());
  const store = section.useRoutesStore();
  const draft = makeDraft();
  const hash = 'a'.repeat(64);

  store.opened = {
    profile: 'sample',
    draftId: draft.id,
    readOnly: false,
  };
  store.serverSnapshot = structuredClone(draft);
  store.localDocument = structuredClone(draft);
  const capabilities = { schema: 1, commands: [], contextSections: [], filesystem: [],
    timeoutClasses: [], retryStrategies: [] };
  store.editorInfo = { profile: 'sample', source: { mode: 'profile-script', revision: 0 },
    currentCatalogHash: hash, capabilitiesHash: 'b'.repeat(64), capabilities, issues: [] };
  store.compareReport = { draftId: draft.id, draftRevision: 1,
    currentCatalogHash: hash, sourceMode: 'profile-script', sourceRevision: 0,
    capabilitiesHash: 'b'.repeat(64), changes: [] };
  const compareBeforeSwitch = JSON.parse(JSON.stringify(store.compareReport));
  store.compareGeneration = 0;
  const switched = { ...JSON.parse(JSON.stringify(store.editorInfo)),
    source: { mode: 'editor', revision: 1 } };
  const calls = [];
  section.configureRoutesRuntime(store, { api: {
    switchSource: async (...args) => { calls.push(['put', ...args]); return switched; },
    editor: async () => { calls.push(['editor']); return switched; },
    compareDraft: async () => {
      calls.push(['compare']);
      return { ...compareBeforeSwitch,
        sourceMode: 'editor', sourceRevision: 1 };
    },
  } });
  await section.enableEditorSource(async () => false);
  assert.equal(calls.length, 0);
  assert.equal(store.compareReport.sourceMode, 'profile-script');
  await section.enableEditorSource(async () => true);
  assert.deepEqual(calls, [
    ['put', 'sample', { mode: 'editor', expectedSourceRevision: 0,
      expectedCatalogHash: hash }], ['editor'], ['compare'],
  ]);
  assert.equal(store.compareReport.sourceRevision, 1);
  assert.equal(store.editorInfo.source.mode, 'editor');
});

test('RE-E6-05: timeout и двойной клик узнают один committed receipt по operationId',
  async () => {
    const { createPinia, setActivePinia } = await import(
      '../../web/node_modules/pinia/dist/pinia.mjs'
    );
    const section = await compileModule(webFile('src/actions/routes/index.ts'));
    setActivePinia(createPinia());
    const store = section.useRoutesStore();
    const draft = makeDraft();

    store.opened = {
      profile: 'sample',
      draftId: draft.id,
      readOnly: false,
    };
    store.serverSnapshot = structuredClone(draft);
    store.localDocument = structuredClone(draft);
    store.validatedRevision = 1;
    store.validatedGeneration = 0;
    store.validatedCapabilitiesHash = 'b'.repeat(64);
    store.compareReport = { draftId: draft.id, draftRevision: 1,
      currentCatalogHash: null, sourceMode: 'editor', sourceRevision: 1,
      capabilitiesHash: 'b'.repeat(64), changes: [] };
    store.compareGeneration = 0;
    const operationId = '22222222-2222-4222-8222-222222222222';
    const receipt = { operationId, requestHash: 'c'.repeat(64), draftId: draft.id,
      draftRevision: 1, fromCatalogHash: null, toCatalogHash: 'd'.repeat(64),
      sourceRevision: 1, state: 'committed', currentChanged: true,
      createdAt: '2026-01-01T00:00:00.000Z' };
    let rejectPublish;
    const pending = new Promise((_, reject) => { rejectPublish = reject; });
    let publishCalls = 0;
    const statuses = [];
    section.configureRoutesRuntime(store, {
      operationId: () => operationId,
      api: {
        publishDraft: async () => { publishCalls += 1; return pending; },
        publicationStatus: async (...args) => { statuses.push(args); return receipt; },
      },
    });
    const first = section.publishComparedDraft();
    const second = section.publishComparedDraft();
    assert.equal(publishCalls, 1);
    rejectPublish(Object.assign(new Error('Истекло ожидание'), { name: 'TimeoutError' }));
    await Promise.all([first, second]);
    assert.deepEqual(statuses, [['sample', operationId]]);
    assert.deepEqual(store.receipt, receipt);
    assert.equal(store.pendingOperationId, null);
    assert.equal(store.opened.readOnly, true);
  });

test('Сводка публикации использует названия и показывает JSON по запросу', async (t) => {
  const browser = await installUiBrowser(t, 'http://grigdesk.test/#/routes');
  const Component = await compileVue(webFile('src/views/routes/RoutePublishDialog.vue'));
  const { mount } = await import(
    '../../web/node_modules/@vue/test-utils/dist/vue-test-utils.esm-bundler.mjs'
  );
  const { compareCatalogDocuments } = await import('../../server/src/modules/routes/compare.ts');
  const before = makeDraft();
  const after = structuredClone(before);
  const bundle = after.routes.quick;

  bundle.route.nodes[0].label = 'Разработка';
  bundle.route.nodes[0].policy.filesystem = 'workspace-write';
  bundle.route.nodes.splice(1, 1, {
    id: 'new',
    executor: 'agent',
    label: 'Контроль',
  });
  bundle.route.nodes.find((node) => node.id === 'check_status').executor = 'gate';
  bundle.route.nodes.find((node) => node.id === 'build').commandId = 'verify-new';
  before.routes.quick.route.nodes[0].commandId = 'verify-old';
  bundle.route.sequence.main.splice(1, 1, 'new');
  bundle.prompts['prompts/build.base.md'] = 'Новая инструкция.';

  const report = {
    draftId: after.id,
    draftRevision: 4,
    currentCatalogHash: 'a'.repeat(64),
    sourceMode: 'editor',
    sourceRevision: 3,
    capabilitiesHash: 'b'.repeat(64),
    changes: compareCatalogDocuments(before, after),
  };
  const wrapper = mount(Component, {
    attachTo: browser.document.querySelector('#mount'),
    global: { stubs: { teleport: true } },
    props: { report, canPublish: true },
  });

  t.after(() => wrapper.unmount());
  assert.match(wrapper.text(), /Изменён маршрут «Быстрый маршрут»/);
  assert.match(wrapper.text(), /«Разработка» — права и повторы, название/);
  assert.match(wrapper.text(), /Добавлен этап «Контроль»/);
  assert.match(wrapper.text(), /Убран этап «check»/);
  assert.match(wrapper.text(), /Команда: verify-old → verify-new/);
  assert.match(wrapper.text(), /Тип: Статус → Решение человека/i);

  const summary = wrapper.get('[data-test="route-change-summary"]');

  for (const change of ['added', 'removed', 'changed']) {
    assert.equal(summary.get(`svg[data-change="${change}"]`).attributes('aria-hidden'), 'true');
  }

  assert.match(wrapper.text(), /инструкция, порядок этапов|порядок этапов, инструкция/);
  assert.doesNotMatch(wrapper.text(), /Новая инструкция|aaaaaaaaaaaa/);
  await wrapper.get('[data-test="publish-details"]').trigger('click');
  assert.match(wrapper.text(), /Новая инструкция/);
  await wrapper.get('[data-test="publication-comment"]').setValue('Причина публикации');
  await wrapper.get('[data-test="confirm-publish"]').trigger('click');
  assert.deepEqual(wrapper.emitted('confirm'), [['Причина публикации']]);
});

test('RE-E6-07: 404 статуса после timeout оставляет operationId для новой проверки',
  async () => {
    const { createPinia, setActivePinia } = await import(
      '../../web/node_modules/pinia/dist/pinia.mjs'
    );
    const section = await compileModule(webFile('src/actions/routes/index.ts'));
    setActivePinia(createPinia());
    const store = section.useRoutesStore();
    const draft = makeDraft();

    store.opened = {
      profile: 'sample',
      draftId: draft.id,
      readOnly: false,
    };
    store.serverSnapshot = structuredClone(draft);
    store.localDocument = structuredClone(draft);
    store.validatedRevision = 1;
    store.validatedGeneration = 0;
    store.validatedCapabilitiesHash = 'b'.repeat(64);
    store.compareReport = { draftId: draft.id, draftRevision: 1,
      currentCatalogHash: null, sourceMode: 'editor', sourceRevision: 1,
      capabilitiesHash: 'b'.repeat(64), changes: [] };
    store.compareGeneration = 0;
    const operationId = '22222222-2222-4222-8222-222222222222';
    let uuids = 0;
    let statuses = 0;
    let publishes = 0;
    const receipt = { operationId, requestHash: 'c'.repeat(64), draftId: draft.id,
      draftRevision: 1, fromCatalogHash: null, toCatalogHash: 'd'.repeat(64),
      sourceRevision: 1, state: 'committed', currentChanged: true,
      createdAt: '2026-01-01T00:00:00.000Z' };
    section.configureRoutesRuntime(store, {
      operationId: () => { uuids += 1; return operationId; },
      api: {
        publishDraft: async () => {
          publishes += 1;
          throw Object.assign(new Error('Истекло ожидание'), { name: 'TimeoutError' });
        },
        publicationStatus: async () => {
          statuses += 1;
          if (statuses === 1) throw Object.assign(new Error('Пока не найдено'), { status: 404 });
          return receipt;
        },
      },
    });
    await section.publishComparedDraft();
    assert.equal(store.publicationOutcome, 'unknown');
    assert.equal(store.pendingOperationId, operationId);
    assert.equal(store.receipt, null);
    await section.checkPublicationOutcome();
    assert.deepEqual(store.receipt, receipt);
    assert.equal(store.pendingOperationId, null);
    assert.equal(uuids, 1);
    assert.equal(publishes, 1);
    assert.equal(statuses, 2);
  });

test('RE-E6-07: неизвестная операция остаётся за своим черновиком при переключении',
  async () => {
    const { createPinia, setActivePinia } = await import(
      '../../web/node_modules/pinia/dist/pinia.mjs'
    );
    const section = await compileModule(webFile('src/actions/routes/index.ts'));
    setActivePinia(createPinia());
    const store = section.useRoutesStore();
    const first = makeDraft();
    const second = { ...makeDraft(), id: '33333333-3333-4333-8333-333333333333' };
    const firstOperation = '44444444-4444-4444-8444-444444444444';
    const secondOperation = '55555555-5555-4555-8555-555555555555';
    const ids = [firstOperation, secondOperation];
    const calls = [];
    const receipt = { operationId: firstOperation, requestHash: 'c'.repeat(64),
      draftId: first.id, draftRevision: first.revision, fromCatalogHash: null,
      toCatalogHash: 'd'.repeat(64), sourceRevision: 1, state: 'committed',
      currentChanged: true, createdAt: '2026-01-01T00:00:00.000Z' };
    let statusCount = 0;
    section.configureRoutesRuntime(store, {
      operationId: () => ids.shift(),
      api: {
        draft: async (_profile, draftId) => draftId === first.id ? first : second,
        publishDraft: async (_profile, draftId, input) => {
          calls.push([draftId, input.operationId]);
          if (draftId === first.id) {
            throw Object.assign(new Error('Истекло ожидание'), { name: 'TimeoutError' });
          }
          return { ...receipt, operationId: secondOperation, draftId: second.id };
        },
        publicationStatus: async (_profile, operationId) => {
          calls.push(['status', operationId]);
          statusCount += 1;
          if (statusCount === 1) throw Object.assign(new Error('Пока не найдено'), { status: 404 });
          return receipt;
        },
      },
    });
    const prepare = (draft) => {
      store.validatedRevision = draft.revision;
      store.validatedGeneration = store.editGeneration;
      store.validatedCapabilitiesHash = 'b'.repeat(64);
      store.compareReport = { draftId: draft.id, draftRevision: draft.revision,
        currentCatalogHash: null, sourceMode: 'editor', sourceRevision: 1,
        capabilitiesHash: 'b'.repeat(64), changes: [] };
      store.compareGeneration = store.editGeneration;
    };
    await section.loadDraft('sample', first.id);
    prepare(first);
    await section.publishComparedDraft();
    assert.equal(store.publicationOutcome, 'unknown');
    await section.loadDraft('sample', second.id);
    prepare(second);
    await section.publishComparedDraft();
    assert.deepEqual(calls.slice(0, 3), [
      [first.id, firstOperation], ['status', firstOperation], [second.id, secondOperation],
    ]);
    await section.loadDraft('sample', first.id);
    assert.equal(store.pendingOperationId, firstOperation);
    await section.checkPublicationOutcome();
    assert.equal(store.receipt?.draftId, first.id);
  });

test('Опубликовать запускает проверку и сравнение. Ошибки и устаревший результат останавливают цепочку',
  async () => {
    const { createPinia, setActivePinia } = await import('../../web/node_modules/pinia/dist/pinia.mjs');
    const section = await compileModule(webFile('src/actions/routes/index.ts'));

    setActivePinia(createPinia());

    const store = section.useRoutesStore();
    const draft = makeDraft();
    const calls = [];
    const issue = {
      severity: 'error',
      scope: 'route',
      path: '/routes/quick/route/nodes/0/policy',
    };
    const report = {
      draftId: draft.id,
      draftRevision: draft.revision,
      capabilitiesHash: 'b'.repeat(64),
      currentCatalogHash: null,
      sourceMode: 'editor',
      sourceRevision: 1,
      changes: [],
    };
    let issues = [issue];
    let editDuringCompare = false;

    store.opened = {
      profile: 'sample',
      draftId: draft.id,
      readOnly: false,
    };
    store.serverSnapshot = structuredClone(draft);
    store.localDocument = structuredClone(draft);
    section.configureRoutesRuntime(store, {
      api: {
        draft: async () => draft,
        validateDraft: async (profile, id) => {
          calls.push(['validate', profile, id]);

          return { ...report, issues };
        },
        compareDraft: async (profile, id) => {
          calls.push(['compare', profile, id]);

          if (editDuringCompare) {
            section.applyLocalChange((local) => {
              local.title = 'После проверки';
            });
          }

          return report;
        },
      },
    });

    assert.equal(await section.requestPublish(), false);
    assert.deepEqual(store.validationIssues, [issue]);
    assert.deepEqual(calls, [['validate', 'sample', draft.id]]);
    assert.equal(store.compareReport, null);

    issues = [];
    assert.equal(await section.requestPublish(), true);
    assert.deepEqual(calls.slice(1), [['validate', 'sample', draft.id], ['compare', 'sample', draft.id]]);
    assert.equal(store.canConfirmPublish, true);
    assert.equal(store.publishDialogOpen, true);

    await section.loadDraft('sample', draft.id);
    assert.equal(store.publishDialogOpen, false);
    await section.compareDraft();
    assert.equal(store.publishDialogOpen, false);
    assert.equal(await section.requestPublish(), true);
    section.closeDraft({ keepDocument: true });
    assert.equal(store.publishDialogOpen, false);
    await section.loadDraft('sample', draft.id);
    editDuringCompare = true;
    assert.equal(await section.requestPublish(), false);
    assert.equal(store.canConfirmPublish, false);
    assert.equal(store.compareReport, null);
    section.cancelDraftSave();
  });

test('Переход в другой черновик блокирует подготовку и подтверждение публикации', async () => {
  const { createPinia, setActivePinia } = await import('../../web/node_modules/pinia/dist/pinia.mjs');
  const section = await compileModule(webFile('src/actions/routes/index.ts'));

  setActivePinia(createPinia());

  const store = section.useRoutesStore();
  const first = makeDraft();
  const second = { ...makeDraft(), id: '07c28a97-9eb7-4e65-8bf3-fbc30d4a5eb0' };
  const heldRead = Promise.withResolvers();
  const requests = [];
  const report = {
    currentCatalogHash: null,
    sourceMode: 'editor',
    sourceRevision: 1,
    capabilitiesHash: 'b'.repeat(64),
    issues: [],
    changes: [],
  };

  section.configureRoutesRuntime(store, {
    api: {
      draft: async (_profile, id) => id === first.id ? first : heldRead.promise,
      validateDraft: async (_profile, id) => {
        requests.push(['validate', id]);

        return {
          ...report,
          draftId: id,
          draftRevision: first.revision,
        };
      },
      compareDraft: async (_profile, id) => {
        requests.push(['compare', id]);

        return {
          ...report,
          draftId: id,
          draftRevision: first.revision,
        };
      },
      publishDraft: async (_profile, id) => {
        requests.push(['publish', id]);

        return { state: 'committed' };
      },
    },
  });

  await section.loadDraft(first.profile, first.id);
  assert.equal(await section.requestPublish(), true);
  assert.equal(store.canConfirmPublish, true);

  const opening = section.loadDraft(second.profile, second.id);

  try {
    assert.equal(store.loading, true);
    assert.equal(store.publishDialogOpen, false);
    assert.equal(store.canConfirmPublish, false);
    await section.publishComparedDraft();
    assert.equal(await section.requestPublish(), false);
    assert.deepEqual(requests, [['validate', first.id], ['compare', first.id]]);
  } finally {
    heldRead.resolve(second);
    await opening;
  }

  assert.equal(await section.requestPublish(), true);
  assert.deepEqual(requests.slice(2), [['validate', second.id], ['compare', second.id]]);
  assert.equal(store.compareReport?.draftId, second.id);
});
