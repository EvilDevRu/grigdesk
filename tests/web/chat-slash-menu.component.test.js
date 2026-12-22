// Меню слэш-команд чата: секция GrigDesk + секция выбранного исполнителя.
// Merge с дедупликацией (GrigDesk глушит дубль), фильтр по префиксу, клавиатурная
// навигация мимо пунктов run:'none', dispatch провайдерской команды с признаком
// slashCommand. Компонентный монтаж ChatSession.vue (test-first, план §3.5).
import assert from 'node:assert/strict';

globalThis.__sharedChatContextFill = (await import('../../shared/chat/chatContext.ts')).contextFill;
import test from 'node:test';
import { compileChatSession as compileChatSessionHarness } from './helpers/chat-session.js';

process.env.NODE_ENV = 'test';

const compileChatSession = () => compileChatSessionHarness('__slashMenu');

let shared = null;

async function browserHarness() {
  if (shared) {
    shared.document.body.innerHTML = '<div id="mount"></div>';
    return shared;
  }
  const { Window } = await import('../../web/node_modules/happy-dom/lib/index.js');
  const browser = new Window({ url: 'http://grigdesk.test/#/chats' });
  for (const [key, value] of Object.entries({
    window: browser,
    document: browser.document,
    navigator: browser.navigator,
    location: browser.location,
    localStorage: browser.localStorage,
    Node: browser.Node,
    Element: browser.Element,
    HTMLElement: browser.HTMLElement,
    SVGElement: browser.SVGElement,
    Document: browser.Document,
    ShadowRoot: browser.ShadowRoot,
    Event: browser.Event,
    CustomEvent: browser.CustomEvent,
    getComputedStyle: browser.getComputedStyle.bind(browser),
  })) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  browser.document.body.innerHTML = '<div id="mount"></div>';
  shared = browser;
  return browser;
}

const PROVIDER_COMMANDS = [
  { cmd: '/compact', desc: 'Kimi-версия компакта (дубль — скрывается)', run: 'prompt' },
  { cmd: '/status', desc: 'Состояние сессии Kimi', run: 'prompt' },
  { cmd: '/goal', desc: 'Автономная цель', run: 'none', hint: 'только в TUI' },
];

const KIMI_PROVIDER = {
  id: 'kimi',
  name: 'Kimi Code',
  color: '#6657d9',
  available: true,
  models: [{ id: 'kimi-code/k3', name: 'K3', context: 131072, efforts: [] }],
  commands: PROVIDER_COMMANDS,
};

const CODEX_PROVIDER = {
  id: 'codex',
  name: 'GPT (Codex)',
  color: '#10a37f',
  available: true,
  models: [{ id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol', context: 200000, efforts: [] }],
  commands: [
    { cmd: '$pr-fixes', desc: 'Только подтверждённые критические замечания', run: 'prompt' },
    // Имя навыка даёт Codex, заглавные в нём законны — меню обязано его находить.
    { cmd: '$Review-Agent', desc: 'Найти ошибки в изменениях', run: 'prompt' },
  ],
};

function codexSession() {
  return makeSession({
    model: 'gpt-5.6-sol',
    modelRef: { provider: 'codex', model: 'gpt-5.6-sol' },
    sessionId: 'codex-session',
  });
}

function makeSession(overrides = {}) {
  return {
    id: 'slash-chat',
    taskId: null,
    title: 'Чат',
    model: 'kimi-code/k3',
    modelRef: { provider: 'kimi', model: 'kimi-code/k3' },
    effort: '',
    mode: '',
    messages: [{ role: 'user', text: 'уже общаемся' }],
    steps: [],
    draft: '',
    sessionId: 'kimi-session',
    contextTokens: 100,
    sending: false,
    compacting: false,
    sessionResetting: false,
    ...overrides,
  };
}

/**
 * Монтирует настоящий ChatSession с подменёнными сторами и API. Сессия реактивна,
 * потому что вложения черновика композер берёт из чата стора, а не держит у себя.
 */
async function mountChat(t, { session = makeSession(), provider = KIMI_PROVIDER, sendResult = true } = {}) {
  const browser = await browserHarness();
  const { reactive } = await import('../../web/node_modules/vue/index.mjs');
  // Вложения черновика живут в чате стора: композер видит их через реактивную сессию.
  const live = reactive(session);
  const sendCalls = [];
  const calls = { newSession: 0, clearChat: 0, resetContext: 0 };
  globalThis.__slashMenuApi = {
    url: (p) => p,
    async get() { return { tasks: [] }; },
    async upload() { return { file: 'shot.png', name: 'shot.png', url: '/api/chat/attachment/shot.png', mime: 'image/png' }; },
  };
  globalThis.__slashMenuChatStore = () => ({
    sessions: [live],
    compactWindow: 0,
    loadConveyor() {},
    markRead() {},
    setDraft() {},
    setDraftAttachments(id, list) {
      live.draftAttachments = list;
    },
    addDraftAttachment(id, attachment) {
      live.draftAttachments = [...(live.draftAttachments || []), attachment];
    },
    setEffort() {},
    setMode() {},
    setTask() {},
    setTitle() {},
    permFor() { return null; },
    questionFor() { return null; },
    isOnConveyor() { return false; },
    tabLabel() { return session.title; },
    async send(...args) { sendCalls.push(args); return sendResult; },
    newSession() { calls.newSession += 1; },
    clearChat() { calls.clearChat += 1; },
    async resetContext() { calls.resetContext += 1; return true; },
    async openDebugFor() {},
    async stop() {},
  });
  globalThis.__slashMenuRouter = { async push() {} };
  globalThis.__slashMenuTasksStore = () => ({ async load() { return null; } });
  globalThis.__slashMenuUiStore = () => ({ openTaskLaunch() {} });
  globalThis.__slashMenuProvidersStore = () => ({
    providers: provider ? [provider] : [],
    load() {},
    modelOf(value) {
      const ref = value && typeof value === 'object' ? value : null;
      if (!ref || !provider || ref.provider !== provider.id) return { id: ref?.model || '', model: null, provider: null };
      return { id: ref.model, model: provider.models[0], provider };
    },
    visibleModels(p) { return p.models; },
    modesOf() { return []; },
  });
  t.after(() => {
    delete globalThis.__slashMenuApi;
    delete globalThis.__slashMenuChatStore;
    delete globalThis.__slashMenuTasksStore;
    delete globalThis.__slashMenuUiStore;
    delete globalThis.__slashMenuProvidersStore;
    delete globalThis.__slashMenuRouter;
  });
  const [{ mount, flushPromises }, ChatSession] = await Promise.all([
    import('../../web/node_modules/@vue/test-utils/dist/vue-test-utils.esm-bundler.mjs'),
    compileChatSession(),
  ]);
  const wrapper = mount(ChatSession, {
    attachTo: browser.document.querySelector('#mount'),
    props: { sid: session.id },
  });
  t.after(() => wrapper.unmount());
  await flushPromises();
  return { wrapper, sendCalls, calls, flushPromises };
}

function menuState(wrapper) {
  const heads = wrapper.findAll('.cmd-menu .cmd-head').map((el) => el.text());
  const items = wrapper.findAll('.cmd-menu button.cmd').map((el) => ({
    cmd: el.find('.c-cmd').text(),
    desc: el.find('.c-desc').text(),
    on: el.classes('on'),
    disabled: el.attributes('disabled') !== undefined,
  }));
  return { heads, items };
}

test('меню объединяет секции GrigDesk и исполнителя, дедуп по имени (GrigDesk сильнее)', async (t) => {
  const { wrapper } = await mountChat(t);
  await wrapper.find('textarea').setValue('/');
  const { heads, items } = menuState(wrapper);

  assert.deepEqual(heads, ['GrigDesk', 'Kimi Code']);
  const cmds = items.map((i) => i.cmd);
  assert.deepEqual(cmds, ['/compact', '/clear', '/reset', '/new', '/status', '/goal']);
  const compact = items.filter((i) => i.cmd === '/compact');
  assert.equal(compact.length, 1, 'провайдерский дубль /compact скрыт');
  assert.match(compact[0].desc, /Сжать контекст/);
  const goal = items.find((i) => i.cmd === '/goal');
  assert.equal(goal.disabled, true, 'run:none пункт не выбирается');
});

test('фильтр по префиксу работает по обеим секциям', async (t) => {
  const { wrapper } = await mountChat(t);
  await wrapper.find('textarea').setValue('/st');
  const { heads, items } = menuState(wrapper);
  assert.deepEqual(items.map((i) => i.cmd), ['/status']);
  assert.deepEqual(heads, ['Kimi Code'], 'пустая секция GrigDesk не рисуется');
});

test('клавиатура: стрелки пропускают none-пункты, Enter выбирает подсвеченное', async (t) => {
  const { wrapper, sendCalls } = await mountChat(t);
  const input = wrapper.find('textarea');
  await input.setValue('/');
  // Выбираемых пять: 4 GrigDesk + /status. /goal (run:none) пропускается.
  for (let i = 0; i < 5; i += 1) await input.trigger('keydown', { key: 'ArrowDown' });
  let { items } = menuState(wrapper);
  assert.equal(items.find((i) => i.on)?.cmd, '/compact', 'после полного круга — снова первый');
  assert.equal(items.find((i) => i.cmd === '/goal').on, false);
  for (let i = 0; i < 4; i += 1) await input.trigger('keydown', { key: 'ArrowDown' });
  ({ items } = menuState(wrapper));
  assert.equal(items.find((i) => i.on)?.cmd, '/status');
  await input.trigger('keydown', { key: 'Enter' });
  assert.equal(sendCalls.length, 1);
  assert.deepEqual(sendCalls[0], ['slash-chat', '/status', [], { slashCommand: '/status' }]);
});

test('none-команда не отправляется: точный ввод уходит обычным сообщением', async (t) => {
  const { wrapper, sendCalls } = await mountChat(t);
  const input = wrapper.find('textarea');
  await input.setValue('/goal');
  await input.trigger('keydown', { key: 'Enter' });
  assert.equal(sendCalls.length, 1);
  assert.deepEqual(sendCalls[0].slice(0, 3), ['slash-chat', '/goal', []]);
  assert.equal(sendCalls[0][3]?.slashCommand, undefined, 'признак служебного хода не ставится');
});

test('клик по провайдерской команде: send с slashCommand, ввод очищается', async (t) => {
  const { wrapper, sendCalls } = await mountChat(t);
  await wrapper.find('textarea').setValue('/');
  const statusBtn = wrapper.findAll('.cmd-menu button.cmd')
    .find((el) => el.find('.c-cmd').text() === '/status');
  await statusBtn.trigger('click');
  assert.deepEqual(sendCalls, [['slash-chat', '/status', [], { slashCommand: '/status' }]]);
  assert.equal(wrapper.find('textarea').element.value, '');
});

test('Codex skill показывается по $-префиксу и клик шлёт обычный prompt', async (t) => {
  const { wrapper, sendCalls } = await mountChat(t, {
    session: codexSession(),
    provider: CODEX_PROVIDER,
  });
  await wrapper.find('textarea').setValue('$pr');
  const { heads, items } = menuState(wrapper);
  assert.deepEqual(heads, ['GPT (Codex)']);
  assert.deepEqual(items.map((item) => item.cmd), ['$pr-fixes']);

  await wrapper.find('.cmd-menu button.cmd').trigger('click');
  assert.deepEqual(sendCalls, [['slash-chat', '$pr-fixes', []]]);
  assert.equal(sendCalls[0][3]?.slashCommand, undefined);
  assert.equal(wrapper.find('textarea').element.value, '');
});

test('Enter на Codex skill шлёт $skill без slashCommand', async (t) => {
  const { wrapper, sendCalls } = await mountChat(t, {
    session: codexSession(),
    provider: CODEX_PROVIDER,
  });
  const input = wrapper.find('textarea');
  await input.setValue('$pr-fixes');
  await input.trigger('keydown', { key: 'Enter' });
  assert.deepEqual(sendCalls, [['slash-chat', '$pr-fixes', []]]);
  assert.equal(sendCalls[0][3]?.slashCommand, undefined);
});

for (const id of ['glm', 'deepseek', 'qwen']) {
  test(`${id}: /навык виден в меню и уносит вложения обычным ходом`, async (t) => {
    const provider = {
      id,
      name: id,
      available: true,
      models: [{ id: 'test-model', efforts: [] }],
      commands: [{
        cmd: '/debug',
        desc: 'Отладка по логам',
        run: 'prompt',
        kind: 'skill',
      }],
    };
    const { wrapper, sendCalls, flushPromises } = await mountChat(t, {
      provider,
      session: makeSession({ model: 'test-model', modelRef: { provider: id, model: 'test-model' } }),
    });

    await wrapper.trigger('drop', {
      dataTransfer: { types: ['Files'], files: [new Blob(['png'], { type: 'image/png' })] },
    });
    await flushPromises();
    await wrapper.find('textarea').setValue('/de');

    assert.deepEqual(menuState(wrapper).heads, [id]);
    assert.deepEqual(menuState(wrapper).items.map((item) => item.cmd), ['/debug']);

    await wrapper.find('.cmd-menu button.cmd').trigger('click');
    await flushPromises();

    assert.equal(sendCalls.length, 1);
    assert.deepEqual(sendCalls[0].slice(0, 2), ['slash-chat', '/debug']);
    assert.deepEqual(sendCalls[0][2].map((attachment) => attachment.file), ['shot.png']);
    assert.equal(sendCalls[0][3]?.slashCommand, undefined);
    assert.equal(wrapper.findAll('.pend .chip').length, 0);
  });
}

test('слэш-навык во время ответа идёт обычной очередью без повторного dispatch', async (t) => {
  const { wrapper, sendCalls } = await mountChat(t, {
    session: makeSession({ sending: true }),
    provider: {
      ...KIMI_PROVIDER,
      commands: [{
        cmd: '/debug',
        desc: 'Отладка по логам',
        run: 'prompt',
        kind: 'skill',
      }],
    },
  });

  await wrapper.find('textarea').setValue('/de');
  await wrapper.find('.cmd-menu button.cmd').trigger('click');

  assert.deepEqual(sendCalls, [['slash-chat', '/debug', []]]);
});

// $skill — обычный ход модели, значит приложенные файлы обязаны уехать вместе с ним:
// у служебной `/`-команды вложений не бывает, а «разбери вот этот скриншот» — обычный
// сценарий навыка. Раньше файл молча оставался висеть в композере.
test('Codex skill уносит приложенные файлы, композер очищается', async (t) => {
  const { wrapper, sendCalls, flushPromises } = await mountChat(t, {
    session: codexSession(),
    provider: CODEX_PROVIDER,
  });
  await wrapper.trigger('drop', {
    dataTransfer: { types: ['Files'], files: [new Blob(['png'], { type: 'image/png' })] },
  });
  await flushPromises();
  assert.equal(wrapper.findAll('.pend .chip').length, 1, 'вложение попало в композер');

  const input = wrapper.find('textarea');
  await input.setValue('$pr-fixes');
  await input.trigger('keydown', { key: 'Enter' });
  await flushPromises();
  assert.equal(sendCalls.length, 1);
  assert.deepEqual(sendCalls[0].slice(0, 2), ['slash-chat', '$pr-fixes']);
  assert.deepEqual(sendCalls[0][2].map((a) => a.file), ['shot.png'], 'файл уехал с навыком');
  assert.equal(sendCalls[0][3]?.slashCommand, undefined);
  assert.equal(wrapper.findAll('.pend .chip').length, 0, 'после отправки композер пуст');
});

// Имя навыка приходит от Codex как есть; заглавные в нём законны.
test('меню находит $-навык с заглавными буквами по вводу в нижнем регистре', async (t) => {
  const { wrapper, sendCalls } = await mountChat(t, {
    session: codexSession(),
    provider: CODEX_PROVIDER,
  });
  const input = wrapper.find('textarea');
  await input.setValue('$re');
  assert.deepEqual(menuState(wrapper).items.map((item) => item.cmd), ['$Review-Agent']);

  await input.setValue('$review-agent');
  await input.trigger('keydown', { key: 'Enter' });
  assert.deepEqual(sendCalls, [['slash-chat', '$Review-Agent', []]], 'уходит каноничное имя');
});

test('accepted === false возвращает команду в поле ввода', async (t) => {
  const { wrapper } = await mountChat(t, { sendResult: false });
  await wrapper.find('textarea').setValue('/');
  const statusBtn = wrapper.findAll('.cmd-menu button.cmd')
    .find((el) => el.find('.c-cmd').text() === '/status');
  await statusBtn.trigger('click');
  assert.equal(wrapper.find('textarea').element.value, '/status');
});

test('frozen (сжатие/reset): провайдерская команда не выполняется', async (t) => {
  const { wrapper, sendCalls } = await mountChat(t, { session: makeSession({ compacting: true }) });
  await wrapper.find('textarea').setValue('/');
  const statusBtn = wrapper.findAll('.cmd-menu button.cmd')
    .find((el) => el.find('.c-cmd').text() === '/status');
  await statusBtn.trigger('click');
  assert.equal(sendCalls.length, 0);
});

test('провайдер не резолвлен — только секция GrigDesk', async (t) => {
  const { wrapper } = await mountChat(t, { session: makeSession({ modelRef: null, model: 'legacy-x' }) });
  await wrapper.find('textarea').setValue('/');
  const { heads, items } = menuState(wrapper);
  assert.deepEqual(heads, ['GrigDesk']);
  assert.deepEqual(items.map((i) => i.cmd), ['/compact', '/clear', '/reset', '/new']);
});

test('/clear запускает только очистку с серверным сбросом памяти', async (t) => {
  const { wrapper, calls, sendCalls } = await mountChat(t);

  await wrapper.find('textarea').setValue('/clear');
  await wrapper.find('textarea').trigger('keydown', { key: 'Enter' });

  assert.equal(calls.clearChat, 1);
  assert.equal(calls.resetContext, 0);
  assert.equal(sendCalls.length, 0);
});

test('команда /new создаёт сеанс', async (t) => {
  const { wrapper, calls, sendCalls } = await mountChat(t);
  await wrapper.find('textarea').setValue('/new');
  await wrapper.find('textarea').trigger('keydown', { key: 'Enter' });
  assert.equal(calls.newSession, 1);
  assert.equal(sendCalls.length, 0, 'клиентская команда на сервер не уходит');
});
