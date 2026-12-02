import assert from 'node:assert/strict';
import test from 'node:test';

import { makeDraft } from '../fixtures/routes-editor.mjs';
import { compileModule, compileVue, webFile } from './helpers/compile-vue.js';
import { installUiBrowser } from './helpers/ui-components.js';

process.env.NODE_ENV = 'test';

const issue = {
  code: 'prompt_required',
  severity: 'error',
  scope: 'route',
  routeId: 'quick',
  nodeId: 'build',
  path: '/routes/quick/route/nodes/0/prompt/blocks/0',
  message: 'Добавьте инструкцию',
};

test('Проблема адресует узел и точный путь', async (t) => {
  const browser = await installUiBrowser(t, 'http://grigdesk.test/#/routes');
  const Component = await compileVue(webFile('src/views/routes/RouteProblems.vue'));
  const { mount } = await import(
    '../../web/node_modules/@vue/test-utils/dist/vue-test-utils.esm-bundler.mjs'
  );
  const wrapper = mount(Component, {
    attachTo: browser.document.querySelector('#mount'),
    props: { issues: [issue], stale: false },
  });

  t.after(() => wrapper.unmount());
  assert.match(wrapper.text(), /Добавьте инструкцию/);
  assert.match(wrapper.text(), /\/prompt\/blocks\/0/);
  await wrapper.find('[data-test="focus-issue"]').trigger('click');
  assert.deepEqual(wrapper.emitted('focus'), [[issue]]);
});

test('Сохранение зависит от validate и после потери ответа читает квитанцию', async (t) => {
  await installUiBrowser(t, 'http://grigdesk.test/#/routes');

  const { ref, nextTick } = await import('../../web/node_modules/vue/dist/vue.runtime.esm-bundler.js');
  const hash = 'a'.repeat(64);
  const draft = makeDraft();
  const calls = [];
  let issues = [issue];

  globalThis.routePublicationTestApi = {
    async editor() {
      return {
        profile: draft.profile,
        source: { mode: 'editor', revision: 1 },
        currentCatalogHash: hash,
        capabilitiesHash: 'b'.repeat(64),
      };
    },
    async validateDraft() {
      return {
        draftId: draft.id,
        draftRevision: draft.revision,
        capabilitiesHash: 'b'.repeat(64),
        issues,
      };
    },
    async compareDraft() {
      throw new Error('Сводка временно недоступна');
    },
    async publishDraft(...args) {
      calls.push(args);

      throw new TypeError('Ответ потерян');
    },
    async publicationStatus(profile, operationId) {
      calls.push([profile, operationId]);

      return { state: 'committed' };
    },
  };
  t.after(() => delete globalThis.routePublicationTestApi);

  const { useRoutePublication } = await compileModule(webFile('src/views/routes/useRoutePublication.ts'), {
    stubs: { '../../shared/routesApi.ts': 'export const routesApi = globalThis.routePublicationTestApi;' },
  });
  const profile = ref('');
  let committed = 0;
  const publication = useRoutePublication(profile, ref(draft), ref(hash), () => {
    committed += 1;
  });

  profile.value = draft.profile;
  await nextTick();
  await publication.inspectDraft();
  assert.equal(publication.canSave.value, false);
  assert.equal(publication.issues.value[0].path, issue.path);
  issues = [];
  await publication.inspectDraft();
  assert.equal(publication.canSave.value, true);
  await publication.publish();

  const operation = publication.operationId.value;

  assert.equal(calls[0][2].operationId, operation);
  assert.equal(calls[0][2].expectedCatalogHash, hash);
  assert.equal(publication.canSave.value, false);
  await publication.checkPublication();
  assert.deepEqual(calls[1], [draft.profile, operation]);
  assert.equal(publication.operationId.value, '');
  assert.equal(committed, 1);
});
