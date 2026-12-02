import assert from 'node:assert/strict';
import test from 'node:test';

import { makeDraft } from '../fixtures/routes-editor.mjs';
import { compileModule, compileVue, webFile } from './helpers/compile-vue.js';
import { installUiBrowser } from './helpers/ui-components.js';

process.env.NODE_ENV = 'test';

test('RE-G3-01: preview показывает точный текст, блоки, пробелы контекста и устаревание',
  async (t) => {
    const browser = await installUiBrowser(t, 'http://grigdesk.test/#/routes');
    const Component = await compileVue(webFile('src/views/routes/RoutePromptPreview.vue'));
    const { mount } = await import(
      '../../web/node_modules/@vue/test-utils/dist/vue-test-utils.esm-bundler.mjs'
    );
    const result = { text: 'Точный текст движка.\n',
      includedBlocks: ['prompts/build.base.md'],
      excludedBlocks: ['prompts/build.audit.md'],
      issues: [{ code: 'missing_context', path: '/context/task',
        message: 'Не хватает task' }] };
    const wrapper = mount(Component, { attachTo: browser.document.querySelector('#mount'),
      props: { result, stale: true, busy: false } });
    t.after(() => wrapper.unmount());
    assert.match(wrapper.text(), /Точный текст движка/);
    assert.match(wrapper.text(), /prompts\/build.base.md/);
    assert.match(wrapper.text(), /prompts\/build.audit.md/);
    assert.match(wrapper.text(), /Не хватает task/);
    assert.match(wrapper.text(), /устарел/i);
  });

test('Предпросмотр вызывает рендер точного опубликованного каталога', async () => {
  const { createPinia, setActivePinia } = await import('../../web/node_modules/pinia/dist/pinia.mjs');
  const actions = await compileModule(webFile('src/actions/routes/index.ts'));

  setActivePinia(createPinia());
  const store = actions.useRoutesStore();
  const catalogHash = 'a'.repeat(64);
  const calls = [];

  store.opened = {
    profile: 'sample',
    catalogHash,
    readOnly: true,
  };
  store.serverSnapshot = makeDraft();
  actions.configureRoutesRuntime(store, {
    api: {
      async previewDraft(...args) {
        calls.push(args);

        return { draftRevision: 1, text: 'Инструкция каталога' };
      },
    },
  });
  await actions.previewRoutePrompt({
    scope: 'route',
    routeId: 'quick',
    nodeId: 'build',
    context: {},
  });

  assert.equal(calls[0][1], catalogHash);
  assert.equal(calls[0][3], true);
  assert.equal(store.promptPreview.result.text, 'Инструкция каталога');
});
