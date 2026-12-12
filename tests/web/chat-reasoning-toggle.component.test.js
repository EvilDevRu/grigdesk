// Тумблер рассуждения отделён от слайдера глубины: выключение не выглядит
// ещё одной ступенью, а «По умолчанию» остаётся доступным явным действием.
import assert from 'node:assert/strict';
import test from 'node:test';
import { compileVue, webFile } from './helpers/compile-vue.js';
import { installUiBrowser } from './helpers/ui-components.js';

process.env.NODE_ENV = 'test';

const TOGGLE_PATH = webFile('src/views/chat/ChatReasoningToggle.vue');
const SLIDER_PATH = webFile('src/views/chat/EffortSlider.vue');
let togglePromise;
let sliderPromise;

/**
 * Монтирует один компонент в общую happy-dom-оболочку и снимает его после теста.
 * Компиляция кэшируется на файл, поэтому два сценария не собирают SFC повторно.
 */
async function mount(t, path, props, promise) {
  const browser = await installUiBrowser(t, 'http://grigdesk.test/');
  const [{ mount }, component] = await Promise.all([
    import('../../web/node_modules/@vue/test-utils/dist/vue-test-utils.esm-bundler.mjs'),
    promise ||= compileVue(path),
  ]);
  const wrapper = mount(component, {
    attachTo: browser.document.querySelector('#mount'),
    props,
  });

  t.after(() => wrapper.unmount());

  return wrapper;
}

test('REASONING-01: тумблер показывает состояние, переключает и уважает disabled', async (t) => {
  const wrapper = await mount(t, TOGGLE_PATH, {
    modelValue: true,
    hint: 'Выключает рассуждение на следующий ход.',
  }, togglePromise);
  const toggle = wrapper.get('[data-role="chat-reasoning-toggle"]');

  assert.equal(wrapper.text().includes('Рассуждения'), true);
  assert.equal(toggle.attributes('role'), 'switch');
  assert.equal(toggle.attributes('aria-checked'), 'true');
  assert.match(toggle.attributes('aria-label'), /Вкл/u);
  assert.equal(toggle.attributes('aria-description'), 'Выключает рассуждение на следующий ход.');

  await toggle.setValue(false);
  assert.deepEqual(wrapper.emitted('update:modelValue'), [[false]]);

  await wrapper.setProps({ modelValue: false, disabled: true });
  assert.equal(toggle.attributes('aria-checked'), 'false');
  assert.equal(toggle.attributes('disabled'), '', 'disabled блокирует нативное переключение');
});

test('REASONING-02: слайдер глубины возвращает «По умолчанию» явной кнопкой', async (t) => {
  const expanded = await mount(t, SLIDER_PATH, {
    modelValue: 'high',
    levels: ['low', 'high'],
    expanded: true,
    allowDefault: true,
    defaultLabel: 'По умолчанию',
  }, sliderPromise);
  const reset = expanded.get('[data-context="chat-effort-default"]');

  assert.equal(reset.text(), 'По умолчанию');
  await reset.trigger('click');
  assert.deepEqual(expanded.emitted('update:modelValue'), [['']]);

  const thin = await mount(t, SLIDER_PATH, {
    modelValue: 'high',
    levels: ['low', 'high'],
    allowDefault: true,
    defaultLabel: 'По умолчанию',
  }, sliderPromise);
  const thinReset = thin.get('[data-context="chat-effort-default"]');

  assert.equal(thinReset.attributes('aria-label'), 'По умолчанию');
  await thinReset.trigger('click');
  assert.deepEqual(thin.emitted('update:modelValue'), [['']]);
});
