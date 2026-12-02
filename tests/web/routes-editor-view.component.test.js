import assert from 'node:assert/strict';
import test from 'node:test';

import { makeDraft } from '../fixtures/routes-editor.mjs';
import { compileVue, webFile } from './helpers/compile-vue.js';
import { installUiBrowser } from './helpers/ui-components.js';

process.env.NODE_ENV = 'test';

test('Читатель показывает схему, список этапов и инспектор без средств редактирования', async (t) => {
  const browser = await installUiBrowser(t, 'http://grigdesk.test/#/routes');
  const Component = await compileVue(webFile('src/views/routes/RouteReadWorkspace.vue'));
  const { mount } = await import(
    '../../web/node_modules/@vue/test-utils/dist/vue-test-utils.esm-bundler.mjs'
  );
  const { createPinia } = await import('../../web/node_modules/pinia/dist/pinia.mjs');
  const wrapper = mount(Component, {
    attachTo: browser.document.querySelector('#mount'),
    global: { plugins: [createPinia()] },
    props: {
      document: makeDraft(),
      publishedGraph: null,
      routeId: 'quick',
      nodeId: '',
      bootstrap: false,
      tab: 'graph',
      focusedPath: '',
    },
  });

  t.after(() => wrapper.unmount());
  assert.ok(wrapper.find('svg').exists());
  await wrapper.get('[data-test="stage-select-build"] button').trigger('click');
  assert.deepEqual(wrapper.emitted('node'), [['build']]);
  await wrapper.setProps({ nodeId: 'build' });
  assert.match(wrapper.get('[data-test="route-readonly-inspector"]').text(), /BUILD/);
  assert.equal(wrapper.find('[data-test="auto-layout"]').exists(), false);
  assert.equal(wrapper.find('[data-test="stage-delete"]').exists(), false);
  await wrapper.setProps({ tab: 'json' });

  const json = wrapper.get('[data-test="route-readonly-json"]');

  assert.equal(JSON.parse(json.text()).routes.quick.route.id, 'quick');
  assert.equal(wrapper.find('textarea').exists(), false);
  assert.ok(wrapper.find('[data-test="route-copy-json"]').exists());
});
