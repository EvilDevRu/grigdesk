import assert from 'node:assert/strict';
import test from 'node:test';

import { createUiBrowser } from './helpers/ui-components.js';
import { compileVue, webFile } from './helpers/compile-vue.js';

// Окно на весь файл: Vue запоминает `document` при первом импорте runtime-dom, и
// Teleport диалога из второго окна ушёл бы в body первого, уже закрытого.
let shared = null;

async function browserHarness() {
  shared ||= await createUiBrowser();
  shared.document.body.innerHTML = '<div id="mount"></div>';

  return shared;
}

/**
 * Монтирует ChatWorkdir с поддельным стором окна; стор задаёт тест.
 * Каталоги проектов и ворктри задаёт тест, без доступа к серверу.
 */
async function mountWorkdir(t, browser, store) {
  const { mount, flushPromises } = await import(
    '../../web/node_modules/@vue/test-utils/dist/vue-test-utils.esm-bundler.mjs'
  );

  globalThis.__workdirChat = store;

  const Component = await compileVue(webFile('src/views/chat/ChatWorkdir.vue'), {
    stubs: {
      '../../stores/chat.ts': 'export const useChatStore = () => globalThis.__workdirChat;',
      '../../shared/apiClient.ts': `
        export const api = {
          get: (url) => globalThis.__workdirCatalog?.(url) ?? { worktrees: [] },
        };
      `,
      '../../actions/projects/index.ts': `
        export const useProjectsStore = () => ({
          activeCatalog: { items: globalThis.__workdirProjects || [], loaded: true },
        });
        export const watchProjects = () => () => {};
        export const loadProjects = async () => {};
      `,
    }
  });
  const wrapper = mount(Component, {
    props: { sid: 'chat' },
    attachTo: browser.document.querySelector('#mount'),
    global: { stubs: { transition: false } },
  });

  t.after(() => {
    wrapper.unmount();
    delete globalThis.__workdirChat;
    delete globalThis.__workdirProjects;
    delete globalThis.__workdirCatalog;
  });
  await flushPromises();

  return { wrapper, flushPromises };
}

function buttonByText(browser, text) {
  return [...browser.document.querySelectorAll('button')]
    .find((button) => button.textContent.trim() === text);
}

/**
 * Чат без задачи с домашней папкой и уже известным предпросмотром сервера.
 * Состояние реактивное: компонент видит изменения стора так же, как в окне.
 */
async function workdirSession(extra = {}) {
  const { reactive } = await import('../../web/node_modules/vue/index.mjs');

  return reactive({
    id: 'chat',
    taskId: null,
    workdir: { kind: 'grigdesk' },
    workdirPreview: {
      target: {
        cwd: '/workspace/current',
        source: 'grigdesk',
        copies: [],
        warnings: []
      }
    },
    ...extra,
  });
}

test('папка открывается одним кликом, выбор и диалог переноса работают через общий UI', async (t) => {
  const browser = await browserHarness();
  const { nextTick } = await import('../../web/node_modules/vue/index.mjs');
  const session = await workdirSession({ workdirState: { committed: { cwd: '/workspace/current' } } });
  const calls = [];
  const { wrapper, flushPromises } = await mountWorkdir(t, browser, {
    workdirProtocol: 1,
    sessions: [session],
    archived: [],
    recentWorkdirs: [],
    previewWorkdir: async () => session.workdirPreview,
    async proposeWorkdir(id, candidate, remember) {
      calls.push({
        id,
        candidate,
        remember
      });
      session.workdirProposal = {
        preview: { target: { cwd: candidate.workdir.path }, summaryAvailable: true },
      };
    },
    commitWorkdir: async (id, transfer) => calls.push({ id, transfer }),
  });

  assert.equal(wrapper.get('[data-context="chat-workdir"]').text(), 'current');
  assert.equal(wrapper.get('[data-context="chat-workdir"]').attributes('data-ui-tooltip'),
    'Работаем в: /workspace/current');
  await wrapper.get('[data-context="chat-workdir"]').trigger('click');
  await flushPromises();
  assert.match(browser.document.querySelector('.workdir-path').textContent, /\/workspace\/current/u);

  buttonByText(browser, 'По пути').click();
  await flushPromises();

  const field = browser.document.querySelector('input[placeholder="/home/user/project"]');

  assert.ok(field, 'диалог открыт, поле папки доступно');
  assert.equal(browser.document.activeElement === field, true, 'ручной ввод получает фокус по запросу');
  field.value = '/workspace/next';
  field.dispatchEvent(new browser.Event('input', { bubbles: true }));
  await nextTick();
  buttonByText(browser, 'Выбрать папку').click();
  await flushPromises();
  assert.deepEqual(calls[0], {
    id: 'chat',
    candidate: { taskId: null, workdir: { kind: 'path', path: '/workspace/next' } },
    remember: true,
  });

  session.workdirPreview.target.cwd = '/workspace/next';
  await flushPromises();
  assert.equal(wrapper.get('[data-context="chat-workdir"]').text(), 'current',
    'предпросмотр перехода не заменяет текущий каталог');

  const reset = buttonByText(browser, 'Перейти без выжимки');

  assert.ok(reset);
  assert.equal(wrapper.get('[data-context="chat-workdir"]').attributes('aria-expanded'), 'false',
    'выбор папки закрыт перед диалогом переноса');
  reset.click();
  await flushPromises();
  assert.deepEqual(calls[1], { id: 'chat', transfer: 'reset' });

  session.workdirState.committed.cwd = '/workspace/next/';
  await flushPromises();
  assert.equal(wrapper.get('[data-context="chat-workdir"]').text(), 'next');
});

test('относительный путь объясняется на месте и не уходит на сервер', async (t) => {
  const browser = await browserHarness();
  const { nextTick } = await import('../../web/node_modules/vue/index.mjs');
  const session = await workdirSession();
  const proposed = [];
  const { wrapper, flushPromises } = await mountWorkdir(t, browser, {
    workdirProtocol: 1,
    sessions: [session],
    archived: [],
    recentWorkdirs: [],
    previewWorkdir: async () => session.workdirPreview,
    async proposeWorkdir(_id, candidate) {
      proposed.push(candidate);
    },
    commitWorkdir: async () => false,
  });

  await wrapper.get('[data-context="chat-workdir"]').trigger('click');
  await flushPromises();

  buttonByText(browser, 'По пути').click();
  await flushPromises();

  const field = browser.document.querySelector('input[placeholder="/home/user/project"]');

  field.value = '~/projects/demo';
  field.dispatchEvent(new browser.Event('input', { bubbles: true }));
  await nextTick();
  buttonByText(browser, 'Выбрать папку').click();
  await flushPromises();
  assert.deepEqual(proposed, []);
  assert.match(browser.document.body.textContent, /Нужен абсолютный путь/u);
});

test('сжатие показывает ход переноса и оставляет причину отказа рядом с доступными действиями', async (t) => {
  const browser = await browserHarness();
  const session = await workdirSession({
    workdirProposal: {
      preview: { target: { cwd: '/workspace/next' }, summaryAvailable: true, transfer: 'reseed' },
    },
  });
  const calls = [];
  let refuse;
  const { flushPromises } = await mountWorkdir(t, browser, {
    workdirProtocol: 1,
    sessions: [session],
    archived: [],
    recentWorkdirs: [],
    previewWorkdir: async () => session.workdirPreview,
    async commitWorkdir(id, transfer) {
      calls.push({ id, transfer });
      session.workdirChanging = true;
      session.workdirProposal.transfer = transfer;
      await new Promise((resolve) => {
        refuse = resolve;
      });
      session.workdirProposal.transfer = null;
      session.workdirProposal.preview.summaryAvailable = false;
      session.error = 'Профиль или сессия исполнителя изменились.';
      session.workdirChanging = false;
    },
  });

  buttonByText(browser, 'Сжать разговор и перейти').click();
  await flushPromises();
  assert.deepEqual(calls, [{ id: 'chat', transfer: 'summary' }]);
  assert.match(browser.document.querySelector('[role="status"]').textContent, /Сжимаю контекст/u);
  assert.equal(buttonByText(browser, 'Перейти без выжимки').disabled, true);

  refuse();
  await flushPromises();
  assert.match(browser.document.body.textContent, /Профиль или сессия исполнителя изменились/u);
  assert.equal(Boolean(buttonByText(browser, 'Сжать разговор и перейти')), false);
  assert.equal(buttonByText(browser, 'Перейти без выжимки').disabled, false);
  buttonByText(browser, 'Отмена').click();
  await flushPromises();
  assert.equal(session.workdirProposal, null);
});

test('после обрыва связи окно предлагает повторить тот же переход, а не выбрать заново', async (t) => {
  const browser = await browserHarness();
  const session = await workdirSession({
    error: 'Failed to fetch',
    workdirProposal: {
      transfer: 'resume',
      preview: {
        target: { cwd: '/workspace/next' },
        summaryAvailable: true,
        transfer: 'resume'
      },
    },
  });
  const calls = [];
  const { flushPromises } = await mountWorkdir(t, browser, {
    workdirProtocol: 1,
    sessions: [session],
    archived: [],
    recentWorkdirs: [],
    previewWorkdir: async () => session.workdirPreview,
    proposeWorkdir: async () => false,
    commitWorkdir: async (id, transfer) => calls.push({ id, transfer }),
  });

  assert.match(browser.document.body.textContent, /Failed to fetch/u);
  // Узел happy-dom в assert не передаётся: упавшее сравнение печатает весь граф окна и съедает ОЗУ.
  assert.equal(Boolean(buttonByText(browser, 'Сжать разговор и перейти')), false);
  assert.equal(Boolean(buttonByText(browser, 'Перейти без выжимки')), false);
  buttonByText(browser, 'Повторить').click();
  await flushPromises();
  assert.deepEqual(calls, [{ id: 'chat', transfer: 'resume' }]);
});

test('в проекте можно найти ворктри по ветке и выбрать его без задачи', async (t) => {
  const browser = await browserHarness();
  const { nextTick } = await import('../../web/node_modules/vue/index.mjs');
  const worktreePath = '/workspace/demo/worktree-1';
  const read = [];
  const calls = [];
  const session = await workdirSession({
    workdir: { kind: 'project', projectId: 'demo', repoKey: null },
  });

  globalThis.__workdirProjects = [{
    id: 'demo',
    repos: [{ key: 'api', dir: '/workspace/demo/main' }],
  }];
  globalThis.__workdirCatalog = async (url) => {
    read.push(url);

    return { worktrees: [{ repoKey: 'api', path: worktreePath, branch: 'task-1234' }] };
  };

  const { wrapper, flushPromises } = await mountWorkdir(t, browser, {
    workdirProtocol: 1,
    sessions: [session],
    archived: [],
    recentWorkdirs: [],
    previewWorkdir: async () => session.workdirPreview,
    async proposeWorkdir(_id, candidate) {
      calls.push(candidate);
      session.workdir = candidate.workdir;

      return true;
    },
  });

  assert.deepEqual(read, []);
  const trigger = wrapper.get('[data-context="chat-workdir"]');

  await trigger.trigger('click');
  await flushPromises();
  assert.deepEqual(read, ['/api/chat/workdir/demo/worktrees']);

  const dialog = browser.document.querySelector('[data-role="workdir-picker"]');
  const search = dialog.querySelector('input[type="search"]');

  search.value = 'task-1234';
  search.dispatchEvent(new browser.Event('input', { bubbles: true }));
  await nextTick();

  const rows = dialog.querySelectorAll('[data-context="workspace-catalog"] .ui-selectable-row__primary');

  assert.equal(rows.length, 1);
  assert.match(rows[0].textContent, /Ворктри · api · task-1234/u);
  rows[0].click();
  await flushPromises();

  assert.deepEqual(calls, [{
    taskId: null,
    workdir: { kind: 'project', projectId: 'demo', repoKey: 'api', worktreePath },
  }]);
  await trigger.trigger('click');
  await flushPromises();
  assert.match(browser.document.querySelector('.workdir-choices .is-selected').textContent, /worktree-1/u);
  assert.match(browser.document.querySelector('.workdir-choices').textContent, /Основной репозиторий/u);
});

test('проект из шапки ограничивает список папок репозиториями своего паспорта', async (t) => {
  const browser = await browserHarness();
  const { nextTick } = await import('../../web/node_modules/vue/index.mjs');
  const project = {
    kind: 'project',
    projectId: 'demo',
    repoKey: null,
  };
  const session = await workdirSession({
    workdir: project,
    workdirPreview: {
      target: {
        cwd: '/workspace/demo-web',
        source: 'project',
        copies: [
          { key: 'web', path: '/workspace/demo-web' },
          { key: 'api', path: '/workspace/demo-api' },
          { key: 'legacy', path: '/workspace/retained-root' },
        ],
      },
    },
  });
  const calls = [];

  globalThis.__workdirProjects = [
    {
      id: 'demo',
      title: 'Демо',
      defaultRepoKey: 'web',
      repos: [{ key: 'api', dir: '/workspace/demo-api' }, { key: 'web', dir: '/workspace/demo-web' }],
    },
    {
      id: 'other',
      title: 'Второй проект',
      repos: [{ key: 'other', dir: '/workspace/other-project' }],
    },
  ];

  const { wrapper, flushPromises } = await mountWorkdir(t, browser, {
    workdirProtocol: 1,
    sessions: [session],
    archived: [],
    recentWorkdirs: [
      project, { kind: 'path', path: '/workspace/other' },
      { kind: 'project', projectId: 'other', repoKey: null },
    ],
    previewWorkdir: async () => session.workdirPreview,
    proposeWorkdir: async (...args) => {
      calls.push(args);

      return true;
    },
  });

  assert.equal(wrapper.get('button[data-role="chat-project"] .ui-select__label').text(), 'Демо');
  await wrapper.get('[data-context="chat-workdir"]').trigger('click');
  await flushPromises();

  const dialog = browser.document.querySelector('[data-role="workdir-picker"]');

  assert.equal(Boolean(dialog.closest('[data-mobile-sheet]')), true);
  assert.equal(dialog.querySelectorAll('.workdir-choices .workdir-choice').length, 2);
  assert.equal(dialog.querySelectorAll('.is-selected').length, 1);
  assert.match(dialog.textContent, /Папки на подключённом компьютере/u);
  assert.match(dialog.querySelector('.is-selected').textContent, /demo-web/u);
  assert.doesNotMatch(dialog.querySelector('.is-selected').textContent, /Дополнительный репозиторий/u);
  const api = [...dialog.querySelectorAll('.workdir-choices .workdir-choice')]
    .find((row) => row.querySelector('.workdir-choice-title')?.textContent === 'api');

  assert.equal(api.querySelector('.workdir-caption').textContent.trim(), 'Дополнительный репозиторий');
  assert.equal(dialog.querySelector('.workdir-copies code').textContent, '/workspace/retained-root');
  assert.doesNotMatch(dialog.querySelector('.workdir-copies').textContent, /demo-api|demo-web/u);
  assert.doesNotMatch(dialog.querySelector('.workdir-catalog').textContent, /По пути|GrigDesk|other/u);

  const search = dialog.querySelector('input[type="search"]');

  search.value = 'DEMO-API';
  search.dispatchEvent(new browser.Event('input', { bubbles: true }));
  await nextTick();
  assert.equal(dialog.querySelectorAll('.workdir-choices .workdir-choice').length, 1);
  assert.doesNotMatch(dialog.querySelector('.workdir-copies').textContent, /demo-api/u);
  dialog.querySelector('.ui-selectable-row__primary').click();
  await flushPromises();
  assert.deepEqual(calls, [['chat', {
    taskId: null,
    workdir: {
      kind: 'project',
      projectId: 'demo',
      repoKey: 'api',
    },
  }, true]]);
  assert.equal(wrapper.get('[data-context="chat-workdir"]').attributes('aria-expanded'), 'false');
});

test('селект рисует аватары, ждёт перехода и сбрасывает область при выборе «Без проекта»', async (t) => {
  const browser = await browserHarness();
  const session = await workdirSession();
  const calls = [];

  globalThis.__workdirProjects = [{ id: 'demo', title: 'Демо', repos: [] }];

  const { wrapper, flushPromises } = await mountWorkdir(t, browser, {
    workdirProtocol: 1,
    sessions: [session],
    archived: [],
    recentWorkdirs: [],
    previewWorkdir: async () => session.workdirPreview,
    async proposeWorkdir(_id, { workdir }) {
      calls.push(workdir);

      if (calls.length === 1) {
        return false;
      }

      session.workdir = workdir;

      return true;
    },
  });
  const select = wrapper.get('button[data-role="chat-project"]');

  assert.equal(select.find('.project-avatar.compact.is-placeholder svg').exists(), true);
  await select.trigger('click');
  await flushPromises();

  const options = [...browser.document.querySelectorAll('[role="option"]')];
  const demo = options
    .find((option) => option.querySelector('.ui-select-option__label')?.textContent === 'Демо');
  const noProject = options
    .find((option) => option.querySelector('.ui-select-option__label')?.textContent === 'Без проекта');

  assert.equal(demo.querySelector('.project-avatar.compact [data-project-initial]').textContent, 'Д');
  assert.equal(Boolean(noProject.querySelector('.project-avatar.compact.is-placeholder svg')), true);
  demo.click();
  await flushPromises();
  assert.equal(select.get('.ui-select__label').text(), 'Без проекта');
  await wrapper.get('select').setValue('demo');
  await flushPromises();
  assert.equal(select.get('.ui-select__label').text(), 'Демо');
  assert.equal(select.get('[data-project-initial]').text(), 'Д');
  await wrapper.get('select').setValue('');
  await flushPromises();
  assert.equal(select.get('.ui-select__label').text(), 'Без проекта');
  assert.deepEqual(calls, [
    { kind: 'project', projectId: 'demo', repoKey: null },
    { kind: 'project', projectId: 'demo', repoKey: null },
    { kind: 'grigdesk' },
  ]);
});

test('свободный чат предлагает домашнюю папку и выбирает её встроенным выбором', async (t) => {
  const browser = await browserHarness();
  const session = await workdirSession();
  const calls = [];
  const { wrapper, flushPromises } = await mountWorkdir(t, browser, {
    workdirProtocol: 1,
    sessions: [session],
    archived: [],
    recentWorkdirs: [],
    previewWorkdir: async () => session.workdirPreview,
    proposeWorkdir: async (_id, { workdir }) => {
      calls.push(workdir);

      return true;
    },
  });

  await wrapper.get('[data-context="chat-workdir"]').trigger('click');
  await flushPromises();

  const dialog = browser.document.querySelector('[data-role="workdir-picker"]');
  const home = [...dialog.querySelectorAll('.workdir-choices .workdir-choice')]
    .find((row) => row.querySelector('.workdir-choice-title')?.textContent === 'Домашняя папка');

  assert.ok(home, 'каталог свободного чата содержит домашнюю папку');
  assert.match(home.textContent, /Домашняя папка пользователя на этом компьютере/u);
  assert.match(dialog.querySelector('.workdir-current').textContent, /Домашняя папка/u);
  home.closest('.ui-selectable-row').querySelector('.ui-selectable-row__primary').click();
  await flushPromises();
  assert.deepEqual(calls, [{ kind: 'grigdesk' }]);
});

test('пустой поиск и отказ сервера остаются в диалоге, новый вход очищает поиск', async (t) => {
  const browser = await browserHarness();
  const { nextTick } = await import('../../web/node_modules/vue/index.mjs');
  const session = await workdirSession();
  const { wrapper, flushPromises } = await mountWorkdir(t, browser, {
    workdirProtocol: 1,
    sessions: [session],
    archived: [],
    recentWorkdirs: [{ kind: 'path', path: '/workspace/missing' }],
    previewWorkdir: async () => session.workdirPreview,
    proposeWorkdir: async () => {
      session.error = 'Каталог не найден';

      return false;
    },
  });

  await wrapper.get('[data-context="chat-workdir"]').trigger('click');
  await flushPromises();

  const search = browser.document.querySelector('input[type="search"]');

  search.value = 'unknown';
  search.dispatchEvent(new browser.Event('input', { bubbles: true }));
  await nextTick();
  assert.match(browser.document.querySelector('[role="status"]').textContent, /Ничего не найдено/u);
  buttonByText(browser, 'По пути').click();
  await flushPromises();

  const field = browser.document.querySelector('input[placeholder="/home/user/project"]');

  field.value = '/workspace/missing';
  field.dispatchEvent(new browser.Event('input', { bubbles: true }));
  await nextTick();
  field.closest('form').dispatchEvent(new browser.Event('submit', { bubbles: true, cancelable: true }));
  await flushPromises();
  assert.equal(wrapper.get('[data-context="chat-workdir"]').attributes('aria-expanded'), 'true');
  assert.match(browser.document.querySelector('[data-role="workdir-picker"]').textContent,
    /Каталог не найден/u);
  browser.document.querySelector('[data-role="workdir-picker"] button[aria-label="Закрыть"]').click();
  await flushPromises();
  await wrapper.get('[data-context="chat-workdir"]').trigger('click');
  await flushPromises();
  assert.equal(browser.document.querySelector('input[type="search"]').value, '');
  assert.equal(Boolean(browser.document.querySelector('form')), false);
});

test('возврат из ручного ввода сохраняет фильтр, черновик пути и фокус действия', async (t) => {
  const browser = await browserHarness();
  const { nextTick } = await import('../../web/node_modules/vue/index.mjs');
  const session = await workdirSession();
  const { wrapper, flushPromises } = await mountWorkdir(t, browser, {
    workdirProtocol: 1,
    sessions: [session],
    archived: [],
    recentWorkdirs: [{ kind: 'path', path: '/workspace/example' }],
    previewWorkdir: async () => session.workdirPreview,
  });

  await wrapper.get('[data-context="chat-workdir"]').trigger('click');
  await flushPromises();

  const search = browser.document.querySelector('input[type="search"]');

  search.value = 'example';
  search.dispatchEvent(new browser.Event('input', { bubbles: true }));
  await nextTick();
  buttonByText(browser, 'По пути').click();
  await flushPromises();

  const field = browser.document.querySelector('input[placeholder="/home/user/project"]');

  field.value = '/workspace/draft';
  field.dispatchEvent(new browser.Event('input', { bubbles: true }));
  await nextTick();
  buttonByText(browser, 'К списку папок').click();
  await flushPromises();
  assert.equal(browser.document.querySelector('input[type="search"]').value, 'example');
  assert.equal(browser.document.querySelectorAll('.workdir-choice').length, 1);
  assert.equal(browser.document.activeElement === buttonByText(browser, 'По пути'), true);
  buttonByText(browser, 'По пути').click();
  await flushPromises();
  assert.equal(browser.document.querySelector('input[placeholder="/home/user/project"]').value,
    '/workspace/draft');
});

test('папка задачи доступна для просмотра без каталога и ручного ввода', async (t) => {
  const browser = await browserHarness();
  const session = await workdirSession({
    taskId: 'task',
    workdirPreview: {
      target: {
        cwd: '/workspace/current',
        source: 'task-copies',
        copies: [
          { key: 'web', path: '/workspace/current' },
          { key: 'api', path: '/workspace/task-api' },
        ],
      },
    },
  });
  const { wrapper, flushPromises } = await mountWorkdir(t, browser, {
    workdirProtocol: 1,
    sessions: [session],
    archived: [],
    previewWorkdir: async () => session.workdirPreview,
  });

  await wrapper.get('[data-context="chat-workdir"]').trigger('click');
  await flushPromises();
  const dialog = browser.document.querySelector('[data-role="workdir-picker"]');

  assert.match(dialog.textContent, /Папка определяется задачей/u);
  assert.equal(dialog.querySelector('.workdir-copies code').textContent, '/workspace/task-api');
  assert.equal(Boolean(browser.document.querySelector('input')), false);
});
