import { migrationUrl } from './helpers/compile-vue.js';
import assert from 'node:assert/strict';
import test from 'node:test';

import { compileChatSession } from './helpers/chat-session.js';
import { installUiBrowser } from './helpers/ui-components.js';
import { apiHarness, chatStoreFixture, sseOf } from './helpers/chat-store.js';
import { api } from '../../web/src/shared/apiClient.ts';

globalThis.__sharedChatContextFill = (await import('../../shared/chat/chatContext.ts')).contextFill;
process.env.NODE_ENV = 'test';

test('R9: ChatSession обновляет квоты с одним таймером независимо от прочего статуса', async (t) => {
  const now = Date.UTC(2030, 0, 1);

  t.mock.method(Date, 'now', () => now);

  const browser = await installUiBrowser(t, 'http://grigdesk.test/#/chats');
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  const activeUsageTimers = new Set();
  let usageTimerStarts = 0;

  t.mock.method(globalThis, 'setTimeout', (...args) => {
    const timer = nativeSetTimeout(...args);

    if (args[1] === 7200001) {
      usageTimerStarts += 1;
      activeUsageTimers.add(timer);
    }

    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', (timer) => {
    activeUsageTimers.delete(timer);
    nativeClearTimeout(timer);
  });

  const chat = await chatStoreFixture({ sessions: [{
    id: 'status-component',
    model: 'next-model',
    modelRef: { provider: 'next-provider', model: 'next-model' },
    title: 'Синтетическая проверка',
    messages: [{
      role: 'user',
      text: 'Проверь сводку',
      turnId: 'turn-status-a',
    }],
    steps: [],
    draft: '',
    workdirState: { committed: { cwd: '/next/project' } },
  }] });
  const { useProvidersStore } = await import(migrationUrl('src/stores/providers.ts').href);
  const providers = useProvidersStore();

  providers.providers = [
    {
      id: 'next-provider',
      name: 'Следующий',
      available: true,
      models: [{ id: 'next-model', name: 'Следующая модель' }],
    },
    {
      id: 'running-provider',
      name: 'Текущий',
      available: true,
      models: [{ id: 'run-model', name: 'Модель запуска' }],
    },
  ];
  providers.load = async () => {};
  providers.applyUsage({ 'running-provider': {
    state: 'ok',
    dataCheckedAt: now,
    bars: [{
      key: 'week',
      label: 'Неделя',
      pct: 20,
      resetsAt: new Date(now + 7200000).toISOString(),
    }],
  } });
  t.mock.method(api, 'get', async () => ({ tasks: [] }));
  apiHarness.get = async () => ({
    entries: [],
    nextAfterSequence: null,
    throughSequence: 0,
  });

  globalThis.__statusComponentChatStore = () => chat;
  globalThis.__statusComponentProvidersStore = () => providers;
  globalThis.__statusComponentApi = { url: (value) => value, get: async () => ({ tasks: [] }) };
  globalThis.__statusComponentTasksStore = () => ({ load: async () => {} });
  globalThis.__statusComponentUiStore = () => ({});

  const [{ mount, flushPromises }, component] = await Promise.all([
    import('../../web/node_modules/@vue/test-utils/dist/vue-test-utils.esm-bundler.mjs'),
    compileChatSession('__statusComponent'),
  ]);
  const wrapper = mount(component, {
    attachTo: browser.document.querySelector('#mount'), props: { sid: 'status-component' },
  });

  t.after(() => {
    wrapper.unmount();
    assert.equal(activeUsageTimers.size, 0, 'размонтирование снимает таймер квот');
  });
  await flushPromises();
  assert.equal(wrapper.find('[data-role="chat-status"]').exists(), false);

  const sse = sseOf(chat);
  const snapshot = (runId) => ({
    chatKey: 'status-component',
    runId,
    providerId: 'running-provider',
    requestedModelId: 'run-model',
    cwd: '/running/source',
    extraDirs: ['/running/shared', '/running/extra, with spaces'],
  });

  sse('chat-turn-start', {
    chatKey: 'status-component',
    runId: 'run-status-a',
    snapshot: snapshot('run-status-a'),
  });
  await flushPromises();

  const firstTimer = wrapper.find('[data-role="chat-thinking"]').element;

  assert.equal(wrapper.findAll('[data-role="chat-thinking"]').length, 1);
  assert.equal(wrapper.find('.cs-body').element.contains(firstTimer), true);
  assert.equal(wrapper.find('[data-role="chat-turn"]').element.contains(firstTimer), true);
  assert.equal(wrapper.find('[data-role="chat-status"]').element.contains(firstTimer), true);
  assert.equal(wrapper.findAll('[data-role="chat-status"]').length, 1);
  assert.equal(wrapper.findAll('.ahead').length, 1);
  assert.match(wrapper.find('[data-role="chat-status-model"]').text(), /Модель запуска/);
  assert.match(wrapper.find('[data-role="chat-status-cwd"]').text(), /running\/source/);
  assert.match(wrapper.find('[data-role="chat-status-usage"]').text(), /80%/);
  assert.equal(activeUsageTimers.size, 1);

  const startsBeforeStatusChange = usageTimerStarts;

  chat.sessions[0].workdirProposal = { cwd: '/proposed/source' };
  await flushPromises();
  assert.equal(usageTimerStarts, startsBeforeStatusChange, 'статус не переставляет таймер квот');
  chat.sessions[0].workdirProposal = null;
  await flushPromises();
  assert.equal(usageTimerStarts, startsBeforeStatusChange);

  providers.applyUsage({ 'running-provider': {
    state: 'ok',
    dataCheckedAt: now,
    bars: [{
      key: 'week',
      label: 'Неделя',
      pct: 35,
      resetsAt: new Date(now + 7200000).toISOString(),
    }],
  } });
  await flushPromises();
  assert.match(wrapper.find('[data-role="chat-status-usage"]').text(), /65%/);
  assert.equal(usageTimerStarts, startsBeforeStatusChange + 1, 'новая запись квот переставляет таймер');
  assert.equal(activeUsageTimers.size, 1);

  const summary = wrapper.find('[data-role="chat-status-summary"]');

  const more = summary.get('[data-role="chat-status-more"]');

  // Дополнительные каталоги считаются одной группой, а внутри идут отдельными путями.
  assert.equal(more.text(), '+1');
  assert.equal(summary.findAll('button, [role="button"], [tabindex]').length, 1, 'кнопка в сведениях только «+N»');

  await summary.trigger('mouseenter');
  await new Promise((resolve) => setTimeout(resolve, 300));
  await flushPromises();

  const tooltip = browser.document.getElementById(summary.attributes('aria-describedby'));
  const quota = tooltip?.querySelector('.chat-status__quota');
  const tooltipPaths = Array.from(tooltip?.querySelectorAll('[role="listitem"]') ?? [],
    (item) => item.textContent.trim());

  assert.equal(tooltip?.getAttribute('role'), 'tooltip');
  assert.match(tooltip.textContent, /Рабочая папка\s*\/running\/source/u);
  assert.match(quota.textContent, /Осталось по аккаунту/u);
  assert.match(quota.textContent, /замер \d{2}:\d{2}/u);
  assert.match(quota.textContent, /Неделя\s*сброс через 2ч\s*65%/u);
  assert.deepEqual(tooltipPaths, ['/running/shared', '/running/extra, with spaces']);

  await more.trigger('click');
  await flushPromises();

  const popover = browser.document.querySelector('[data-role="chat-status-popover"]');
  const popoverPaths = Array.from(popover?.querySelectorAll('[role="listitem"]') ?? [],
    (item) => item.textContent.trim());

  assert.match(popover?.textContent || '', /Доп\. каталоги/u);
  assert.deepEqual(popoverPaths, ['/running/shared', '/running/extra, with spaces']);
  assert.equal(browser.document.querySelector('[data-role="chat-status-tooltip"]'), null);
  await more.trigger('click');
  await flushPromises();

  await summary.trigger('mouseenter');
  await new Promise((resolve) => setTimeout(resolve, 300));
  await flushPromises();

  const reopenedTooltip = browser.document.getElementById(summary.attributes('aria-describedby'));

  for (const state of ['unavailable', 'unsupported', 'auth_required', 'blocked', 'rate_limited']) {
    providers.applyUsage({ 'running-provider': {
      state,
      stale: true,
      bars: [{
        key: 'week',
        label: 'Неделя',
        pct: 35,
      }],
    } });
    await flushPromises();
    assert.equal(wrapper.find('[data-role="chat-status-usage"]').exists(), false, state);
    assert.equal(summary.findAll('.chat-status__sep').length, 1, state);
    assert.equal(reopenedTooltip.querySelector('.chat-status__quota'), null, state);
    assert.match(summary.text(), /Модель запуска/);
  }

  providers.applyUsage({ 'running-provider': {
    state: 'ok',
    dataCheckedAt: now,
    bars: [{
      key: 'unknown',
      label: 'Неизвестное окно',
      pct: null,
    }],
  } });
  await flushPromises();
  assert.equal(wrapper.find('[data-role="chat-status-usage"]').exists(), false);
  assert.equal(reopenedTooltip.querySelector('.chat-status__quota'), null);

  providers.applyUsage({ 'running-provider': {
    state: 'ok',
    bars: [
      {
        key: 'unknown',
        label: 'Неизвестное окно',
        pct: null,
      },
      {
        key: 'week',
        label: 'Неделя',
        pct: 100,
      },
    ],
  } });
  await flushPromises();
  assert.match(wrapper.get('[data-role="chat-status-usage"]').text(), /Неделя:\s*0%/u);
  assert.doesNotMatch(summary.text(), /нет данных|Неизвестное окно/u);
  assert.equal(summary.get('[data-role="chat-status-more"]').text(), '+1', 'пустое окно не считается');
  assert.match(reopenedTooltip.querySelector('.chat-status__quota').textContent, /Неделя\s*0%/u);

  await summary.trigger('click');
  await flushPromises();
  assert.equal(Boolean(browser.document.querySelector('[data-role="chat-status-popover"]')), false);

  sse('chat-done', {
    chatKey: 'status-component',
    runId: 'run-status-a',
    queued: 1,
  });
  sse('chat-turn-start', {
    chatKey: 'status-component',
    runId: 'run-status-b',
    snapshot: snapshot('run-status-b'),
  });
  await flushPromises();
  assert.equal(wrapper.find('[data-role="chat-thinking"]').element === firstTimer, false);
  assert.equal(wrapper.findAll('[data-role="chat-thinking"]').length, 1);

  sse('chat-turn-start', {
    chatKey: 'status-component',
    runId: 'run-compact',
    compact: true,
    snapshot: snapshot('run-compact'),
  });
  await flushPromises();
  assert.equal(wrapper.findAll('[data-role="chat-thinking"]').length, 0);
  assert.match(wrapper.find('[data-role="chat-status"]').text(), /Сжимаю контекст/);
  assert.equal(wrapper.find('[data-role="chat-status"] .ui-spinner').exists(), true);
  assert.equal(wrapper.find('[data-role="chat-status-summary"]').exists(), false);
  assert.equal(wrapper.find('[data-role="chat-status-model"]').exists(), false);

  sse('chat-done', {
    chatKey: 'status-component',
    runId: 'run-compact',
  });
  await flushPromises();
  assert.equal(wrapper.find('[data-role="chat-status"]').exists(), false);

  providers.applyUsage({ 'next-provider': {
    state: 'ok',
    bars: [{
      key: 'week',
      label: 'Неделя',
      pct: 35,
      resetsAt: new Date(now + 7200000).toISOString(),
    }],
  } });
  await flushPromises();
  assert.equal(activeUsageTimers.size, 1, 'перед размонтированием есть ровно один таймер');
});
