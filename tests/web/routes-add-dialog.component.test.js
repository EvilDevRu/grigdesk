import assert from 'node:assert/strict';
import test from 'node:test';

import { makeDraft } from '../fixtures/routes-editor.mjs';
import { capabilities, roleCatalog } from '../fixtures/routes-stage-wizard.mjs';
import { compileVue, webFile } from './helpers/compile-vue.js';
import { installUiBrowser } from './helpers/ui-components.js';

process.env.NODE_ENV = 'test';

test('Настоящий диалог добавления этапа', async (suite) => {
  const browser = await installUiBrowser(suite, 'http://grigdesk.test/#/routes');
  const { reactive } = await import('../../web/node_modules/vue/index.mjs');
  const { mount, flushPromises } = await import(
    '../../web/node_modules/@vue/test-utils/dist/vue-test-utils.esm-bundler.mjs'
  );
  const catalog = await roleCatalog();
  const Component = await compileVue(webFile('src/views/routes/RouteStageWorkspace.vue'), {
    stubs: {
      './RouteStageList.vue': 'export default { render: () => null };',
      '../../shared/routesApi.ts': `
export const routesApi = {
  stageRoles(profile) { return globalThis.__routeAddApi(profile); },
};`,
    },
  });
  const doc = browser.document;

  /**
   * Ждёт асинхронную загрузку или окончание настоящего Transition ограниченное время.
   * Ошибка содержит только скалярный результат, DOM-объекты не сравниваются.
   */
  async function until(predicate) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await flushPromises();


      if (predicate()) {
        return;
      }


      await new Promise((resolve) => setTimeout(resolve, 10));
    }


    assert.fail('Ожидаемое состояние диалога не наступило за 1 с');
  }

  /**
   * Каждый сценарий получает свой reactive документ, но остаётся в одном DOM.
   * API возвращает reactive роли, чтобы команда действительно проходила UI-границу.
   */
  async function setup(t, { empty = false } = {}) {
    const draft = makeDraft();


    if (empty) {
      draft.routes.quick.route.nodes = [];
      draft.routes.quick.route.entry = null;
      draft.routes.quick.route.sequence = { main: [], tail: [] };
      draft.routes.quick.prompts = {};
    }


    const document = reactive(draft);
    const profiles = [];


    globalThis.__routeAddApi = async (profile) => {
      profiles.push(profile);


      return reactive(catalog);
    };


    const wrapper = mount(Component, {
      attachTo: doc.querySelector('#mount'),
      props: {
        document,
        profile: 'sample',
        selectedNodeId: 'build',
        scope: { kind: 'route', routeId: 'quick' },
        capabilities: reactive(capabilities),
      },
      global: { stubs: { transition: false } },
    });


    t.after(async () => {
      wrapper.unmount();
      await flushPromises();
    });

    return {
      wrapper,
      profiles,
      document
    };
  }

  /**
   * Открывает диалог через настоящий control и сохраняет точный элемент возврата.
   * Наличие телепортированного узла проверяется в общем document.
   */
  async function open(wrapper) {
    const trigger = wrapper.get('[data-test="canvas-add-stage"]').element;


    trigger.focus();
    trigger.click();
    await until(() => Boolean(doc.querySelector('[data-test="route-add-dialog"]')));

    return trigger;
  }

  /**
   * Активирует реальный control после проверки его наличия.
   * Ожидает очередь Vue перед чтением emitted и состояния диалога.
   */
  async function click(selector) {
    const element = doc.querySelector(selector);


    assert.equal(Boolean(element), true, selector);
    element.click();
    await flushPromises();
  }

  /**
   * Выбирает значение в нативном слое настоящего UiSelect.
   * При вводе текста передаёт событие, которым пользуется видимый UiTextarea.
   */
  async function fill(id, value) {
    const control = doc.querySelector(`[data-test="${id}"]`);
    const combo = control.getAttribute('role') === 'combobox';
    const input = combo ? doc.getElementById(`${control.id}-native`) : control;
    const isSelect = input.tagName === 'SELECT';

    input.value = value;
    input.dispatchEvent(new browser.Event(isSelect ? 'change' : 'input', { bubbles: true }));
    await flushPromises();
  }

  for (const empty of [false, true]) {
    for (const type of ['agent', 'command', 'gate']) {
      await suite.test(`${type}, пустой маршрут: ${empty}`, async (t) => {
        const f = await setup(t, { empty });
        const instruction = 'Свой полный текст\n'.repeat(60);
        const question = 'Продолжать выпуск?';
        const typeButton = `[data-test="add-stage-type-${type}"]`;

        await open(f.wrapper);
        await click(typeButton);
        assert.equal(doc.querySelector(typeButton).getAttribute('aria-pressed'), 'true');
        assert.equal(doc.querySelector(`${typeButton} svg`).getAttribute('aria-hidden'), 'true');
        await fill(type === 'command' ? 'stage-work-command' : 'stage-work-text',
          type === 'command' ? 'verify' : type === 'agent' ? instruction : question);

        const returnSwitch = doc.querySelector('[data-test="add-stage-return"]');

        assert.equal(returnSwitch.disabled, empty);

        if (!empty) {
          await click('[data-test="add-stage-return"]');
          assert.equal(returnSwitch.getAttribute('aria-checked'), 'true');
        }

        await click('[data-test="add-stage-confirm"]');

        const changes = f.wrapper.emitted('change') ?? [];

        assert.equal(changes.length, 1);

        const bundle = changes[0][0].routes.quick;
        const selected = f.wrapper.emitted('select-node').at(-1)[0].nodeId;
        const node = bundle.route.nodes.find((item) => item.id === selected);

        assert.equal(node.executor, type);
        assert.equal(bundle.route.nodes.length, f.document.routes.quick.route.nodes.length + 1);

        if (empty) {
          assert.equal(bundle.route.entry, node.id);
        } else {
          const failure = type === 'gate' ? node.on.rejected : node.onFailure.build;
          const build = bundle.route.nodes.find((item) => item.id === 'build');

          assert.deepEqual(build.on.done, { next: node.id });
          assert.deepEqual(failure, { rewind: 'build', reset: ['build', node.id] });
        }
        if (type === 'agent') {
          const file = `prompts/${node.id}.md`;

          assert.deepEqual(node.prompt.blocks, [{ file }]);
          assert.equal(bundle.prompts[file], instruction);
          assert.equal(node.description, instruction.slice(0, 500));
          assert.equal(node.label, 'Свой полный текст');
        } else if (type === 'gate') {
          assert.equal(node.description, question);
          assert.equal(node.label, question);
          assert.equal(node.onFailure, undefined);
        } else {
          assert.equal(node.commandId, 'verify');
          assert.equal(node.label, capabilities.commands.find((command) => command.id === 'verify').label);
        }

        await until(() => !doc.querySelector('[data-test="route-add-dialog"]'));
      });
    }
  }

  await suite.test('Повторное добавление берёт название из первой строки и не режет эмодзи', async (t) => {
    const f = await setup(t);
    const firstLine = `${'а'.repeat(79)}😀`;
    let index = 0;

    for (const [work, expected] of [
      ['  Проверь результат\r\nСледующая строка', 'Проверь результат'],
      [`${firstLine}х\nПодробности`, firstLine],
      ['\nБез заголовка в первой строке', 'Агент'],
    ]) {
      await open(f.wrapper);
      await fill('stage-work-text', work);
      await click('[data-test="add-stage-confirm"]');

      const next = f.wrapper.emitted('change')[index++][0];
      const { nodeId } = f.wrapper.emitted('select-node').at(-1)[0];

      assert.equal(next.routes.quick.route.nodes.find((node) => node.id === nodeId).label, expected);
      await f.wrapper.setProps({ document: next, selectedNodeId: nodeId });
      await until(() => !doc.querySelector('[data-test="route-add-dialog"]'));
    }
  });

  await suite.test('Образец копирует только текст, Escape закрывает окно и возвращает фокус', async (t) => {
    const f = await setup(t);
    const trigger = await open(f.wrapper);
    const dialog = doc.querySelector('[data-test="route-add-dialog"]');

    await click('[data-test="add-samples"]');
    await until(() => !!doc.querySelector('[data-test="add-sample-tests"]'));
    assert.deepEqual(f.profiles, ['sample']);
    assert.equal(!!doc.querySelector('[data-test="add-sample-review"]'), false);

    for (const id of ['tests', 'browser']) {
      await click(`[data-test="add-sample-${id}"]`);

      const role = catalog.roles.find((item) => item.id === id);
      const expected = role.node.prompt.blocks.map((block) => role.prompts[block.file]).join('\n\n');

      assert.equal(doc.querySelector('[data-test="stage-work-text"]').value, expected);
    }

    await click('[data-test="add-sample-custom"]');
    assert.equal(doc.querySelector('[data-test="stage-work-text"]').value, '');
    await until(() => dialog.contains(doc.activeElement));
    doc.activeElement.dispatchEvent(new browser.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await until(() => !doc.querySelector('[data-test="route-add-dialog"]'));
    assert.equal(doc.activeElement === trigger, true);
    assert.equal((f.wrapper.emitted('change') ?? []).length, 0);
  });

  await suite.test('Автосохранение сохраняет окно и текст, смена маршрута закрывает окно', async (t) => {
    const f = await setup(t);
    const input = '[data-test="stage-work-text"]';
    const text = 'Инструкция во время сохранения.';
    const scope = { kind: 'route', routeId: 'quick' };

    await open(f.wrapper);
    await fill('stage-work-text', text);
    await f.wrapper.setProps({ scope });
    await flushPromises();
    assert.equal(doc.querySelector(input)?.value, text, 'Перерисовка того же маршрута сохраняет ввод');

    const saved = makeDraft();

    saved.revision = f.document.revision + 1;

    await f.wrapper.setProps({ document: saved });
    await flushPromises();
    assert.equal(doc.querySelector(input)?.value, text, 'Новая ревизия черновика сохраняет ввод');

    await f.wrapper.setProps({ scope: { ...scope, routeId: 'other' } });
    await until(() => !doc.querySelector('[data-test="route-add-dialog"]'));
    assert.equal((f.wrapper.emitted('change') ?? []).length, 0);
  });

  await suite.test('Отказ вставки оставляет инструкцию в открытом окне', async (t) => {
    const f = await setup(t);

    f.document.routes.quick.route.nodes.find((node) => node.id === 'build').on.done = null;

    await open(f.wrapper);
    await fill('stage-work-text', 'Текст остаётся в поле.');
    await click('[data-test="add-stage-confirm"]');
    assert.equal(!!doc.querySelector('[data-test="add-command-error"]'), true);
    assert.equal(doc.querySelector('[data-test="stage-work-text"]').value, 'Текст остаётся в поле.');
    assert.equal((f.wrapper.emitted('change') ?? []).length, 0);
    await click('[data-test="add-close"]');
    await until(() => !doc.querySelector('[data-test="route-add-dialog"]'));
  });
});
