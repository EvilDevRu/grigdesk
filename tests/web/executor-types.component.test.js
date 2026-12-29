import assert from 'node:assert/strict';
import test from 'node:test';

import { compileVue, webFile } from './helpers/compile-vue.js';
import { installUiBrowser } from './helpers/ui-components.js';

process.env.NODE_ENV = 'test';

/**
 * Создаёт безопасную публичную карточку без credential-значений.
 * Тип определяет только заявленные возможности, доступность меняется реактивно.
 */
function card(id, type, available = true) {
  return {
    id,
    name: id === 'tripo' ? 'Tripo' : 'Universal',
    vendor: 'Fixture',
    type,
    kind: type === '3d' ? 'api' : 'cli',
    available,
    installed: true,
    chatEnabled: type !== '3d',
    models: [],
    settings: [],
    credentials: type === '3d' ? [{
      env: 'TRIPO_API_KEY',
      kind: 'secret',
      label: 'API-ключ Tripo',
      set: false,
      inFile: false,
    }, {
      env: 'TRIPO_REGION',
      kind: 'choice',
      label: 'Регион',
      value: 'ov',
      options: [
        { value: 'ov', label: 'Международный' },
        { value: 'cn', label: 'Китай' },
      ],
    }] : [],
  };
}

function credits(summary = '215 кредитов') {
  return {
    state: 'ok',
    bars: [],
    resources: [{
      key: 'credits',
      label: 'Кредиты',
      summary,
      tone: 'ok',
      controls: [{
        id: 'top-up',
        kind: 'link',
        label: 'Пополнить',
        href: 'https://example.test/billing'
      }],
    }],
  };
}

/**
 * Компилирует настоящую оболочку с общей UI-границей, подменяя только окружение продукта.
 * SSE-handler остаётся настоящим: сценарий вызывает его как общий поток окна.
 */
function compileShell() {
  const stores = {
    system: 'useSystemStore',
    device: 'useDeviceStore',
    providers: 'useProvidersStore',
    plugins: 'usePluginsStore',
    'notify-watch': 'useNotifyWatchStore',
    'grigdesk-update': 'useGrigDeskUpdateStore',
    chat: 'useChatStore',
    board: 'useBoardStore',
    tasks: 'useTasksStore',
    ui: 'useUiStore',
    dock: 'useDockStore',
  };
  const stubs = Object.fromEntries(Object.entries(stores).map(([file, name]) => [
    `../../stores/${file}.js`,
    `export const ${name} = () => globalThis.__typesShellStores.${name};`
      + (file === 'plugins' ? 'export const pluginCategoryOf = (plugin) => plugin.category;' : ''),
  ]));
  const children = [
    '../../features/providers/ProviderUsagePlugins.vue',
    '../../features/board/BoardTimerPopover.vue',
    '../../features/pipeline/PipelineTopbarPopover.vue',
    '../../features/analysis/AttentionAlerts.vue',
    '../../features/alerts/AlertHistoryPopover.vue',
    '../../plugins/PluginSlot.vue',
    './ToolHost.vue',
    './ToolsGrid.vue',
    './ConnectionButton.vue',
  ];

  for (const child of children) {
    stubs[child] = "export default { template: '<span />' };";
  }

  return compileVue(webFile('src/shared/layout/AppShell.vue'), {
    stubs: {
      ...stubs,
      '../../stores/settings.ts': 'export const useSettingsStore = () => ({ isOpen: false });',
      '../settingsNavigation.ts': 'export const openSettings = () => {};',
      '../apiClient.ts': `export const api = { get: async () => ({}) };
        export { ApiError, failureText } from ${JSON.stringify(webFile('src/shared/apiClient.ts'))};`,
      '../../composables/useSse.ts': `
        export const reconnectSse = () => {};
        export const sseRecovering = { value: false };
        export const sseRetryAt = { value: 0 };
        export const useSse = (handler) => {
          globalThis.__typesShellSse = handler;
          return { connected: globalThis.__typesShellConnected };
        };
      `,
      // Диалоги и соседние stores используют тот же поток с другим путём импорта.
      // Их подписки изолированы от проверяемого обработчика оболочки.
      '../composables/useSse.ts': `
        export const sseSubscribe = () => () => {};
        export const useSse = () => ({ connected: globalThis.__typesShellConnected });
      `,
      'vue-router': `
        export const useRoute = () => ({ path: '/chats', fullPath: '/chats', query: {}, meta: {} });
        export const useRouter = () => ({ push() {}, resolve: () => ({ matched: [] }) });
      `,
      '../alertDeepLinks.ts': 'export const installAlertDeepLinks = () => () => {}; '
        + 'export const openAlertTarget = () => {};',
      '../alerts.ts': 'export const setAlertTargetOpener = () => {};',
      '../../actions/inbox': `
        export const useInboxStore = () => ({ reviewCount: 0 });
        export const startInboxSummary = () => {};
        export const stopInboxSummary = () => {};
      `,
      '../../stores/settings.ts': 'export const useSettingsStore = () => ({ isOpen: false });',
      '../settingsNavigation.ts': 'export const openSettings = () => {};',
      '../tools/launcher.ts': 'export const useToolLauncher = () => ({ openTerminal() {} });',
      '../tools/registry.ts': 'export const toolById = () => null;',
    },
  });
}

/**
 * Один браузер и одна Vue-runtime на файл предотвращают потерю Teleport между сценариями.
 * Подменённые stores читаются в момент setup, поэтому каждый mount получает свежий снимок.
 */
test('типы исполнителей в настоящих настройках и топбаре', async (t) => {
  const browser = await installUiBrowser(t);

  browser.happyDOM.setWindowSize({
    width: 1280,
    height: 900,
  });

  globalThis.__GRIGDESK_VERSION__ = 'test';
  globalThis.__GRIGDESK_SHA__ = 'test';

  const { reactive, ref, nextTick } = await import('../../web/node_modules/vue/index.mjs');
  const { createPinia, setActivePinia } = await import('../../web/node_modules/pinia/dist/pinia.mjs');
  const { mount, flushPromises } = await import(
    '../../web/node_modules/@vue/test-utils/dist/vue-test-utils.esm-bundler.mjs'
  );

  const pinia = createPinia();

  setActivePinia(pinia);

  globalThis.__typesApi = { get: async () => ({}), post: async () => ({}) };

  await t.test('реактивный топбар показывает Tripo с ключом, credits/ошибку и удаление; SSE invalidation',
    async (s) => {
      browser.document.body.innerHTML = '<div id="mount"></div>';

      const invalidated = [];
      const prov = reactive({
        providers: [card('universal', undefined, false), card('tripo', '3d', false)],
        usage: { tripo: credits() },
        usageTransport: { deliveryStale: false },
        updating: '',
        updateResults: {},
        load: async () => {},
        loadUsage: async () => {},
        noteUsageConnection() {},
        invalidateCredentials(id) {
          invalidated.push(id);
        },
        applyUsage(usage) {
          prov.usage = usage;
        },
      });
      const base = reactive({
        load() {},
        start() {},
        ensure() {},
        list: [],
        loaded: true,
        enabled: () => false,
        railNav: [],
        toolsNav: [],
        dockNav: [],
        activity: { activeTimerCount: 0, unseenCount: 0 },
        data: ref(null),
        stale: ref(false),
        updatedAt: ref(0),
        unreadCount: 0,
        waitingCount: 0,
        topbarItems: [],
        badgeSummary: {},
      });

      globalThis.__typesShellStores = Object.fromEntries([
        'useSystemStore', 'useDeviceStore', 'usePluginsStore', 'useNotifyWatchStore',
        'useGrigDeskUpdateStore', 'useChatStore', 'useBoardStore',
        'useTasksStore', 'useUiStore', 'useDockStore',
      ].map((name) => [name, base]));
      globalThis.__typesShellStores.useProvidersStore = prov;
      globalThis.__typesShellConnected = ref(false);

      const Shell = await compileShell();
      const wrapper = mount(Shell, {
        attachTo: browser.document.querySelector('#mount'),
        global: {
          plugins: [pinia],
          stubs: { RouterLink: { template: '<a><slot /></a>' } },
        },
      });

      s.after(() => wrapper.unmount());
      await flushPromises();

      assert.equal(wrapper.find('.prov.tripo').exists(), false);
      assert.equal(wrapper.find('.prov.universal').exists(), true);
      assert.equal(wrapper.get('.prov.universal').classes().includes('off'), true);
      prov.providers[0].installed = false;
      await nextTick();
      assert.equal(wrapper.find('.prov.universal').exists(), false);
      prov.providers[0].installed = true;
      await nextTick();
      assert.equal(wrapper.find('.prov.universal').exists(), true);
      prov.providers[1].available = true;
      await nextTick();
      await wrapper.get('.prov.tripo').trigger('click');
      await flushPromises();
      assert.match(browser.document.body.textContent, /215 кредитов/);
      assert.equal(Boolean(browser.document.querySelector('a[href="https://example.test/billing"]')), false);
      assert.ok(browser.document.querySelector('[data-context="topbar-popover-refresh"]'));
      prov.usage.tripo = credits('0 кредитов');
      await nextTick();
      assert.match(browser.document.body.textContent, /0 кредитов/);
      assert.equal(wrapper.find('.prov.tripo').exists(), true);
      prov.usage.tripo = {
        state: 'auth_required',
        bars: [],
        resources: [],
        message: 'Проверьте ключ и регион'
      };
      await nextTick();
      assert.match(browser.document.body.textContent, /Проверьте ключ и регион/);
      assert.equal(wrapper.find('.prov.tripo').exists(), true);
      globalThis.__typesShellSse('providers-update', { credentials: 'tripo' });
      assert.deepEqual(invalidated, ['tripo']);
      prov.providers[1].available = false;
      await nextTick();
      assert.equal(wrapper.find('.prov.tripo').exists(), false);

      prov.providers.push({
        ...card('qwen', 'universal', false),
        distribution: {
          managed: true,
          label: 'DeepSeek Harness',
          ready: true,
        },
        usagePresentation: {
          freshness: false,
          spentLabel: false,
        },
      });
      prov.updateResults.qwen = { type: 'err', text: 'Прежняя ошибка npm' };
      await nextTick();
      assert.ok(wrapper.get('.prov.qwen').classes().includes('off'));

      prov.providers.at(-1).available = true;
      await nextTick();
      assert.equal(wrapper.findAll('.prov.qwen').length, 1);
      assert.equal(wrapper.get('.prov.qwen').classes().includes('off'), false);
      await wrapper.get('.prov.qwen').trigger('click');

      const lastTurn = '[data-testid="provider-last-turn-tokens"]';

      assert.ok(browser.document.querySelector('[data-context="topbar-popover-refresh"]'));
      assert.ok(browser.document.querySelector(lastTurn) === null);
      assert.doesNotMatch(browser.document.body.textContent, /Прежняя ошибка npm/u);

      globalThis.__typesShellSse('providers-usage', {
        usage: { qwen: {
          state: 'ok',
          bars: [{
            key: 'qwencloud-month',
            label: 'Месяц',
            pct: 42,
          }],
          lastTurnTokens: { inputTokens: 40, outputTokens: 16 },
        } },
        autoRefresh: false,
      });
      await nextTick();
      assert.match(browser.document.body.textContent, /Месяц/u);
      assert.match(browser.document.querySelector(lastTurn)?.textContent ?? '', /вход 40.*выход 16 токенов/u);

      // MiniMax передаёт измеренные токены последнего хода даже без источника
      // квот подписки. Смена карточки не должна оставлять цифры предыдущей модели.
      prov.providers.push(card('minimax', 'universal'));
      globalThis.__typesShellSse('providers-usage', {
        usage: {
          minimax: {
            state: 'unsupported',
            bars: [],
            lastTurnTokens: { inputTokens: 100, outputTokens: 33 },
          },
        },
        autoRefresh: false,
      });
      await nextTick();
      await wrapper.get('.prov.minimax').trigger('click');
      await flushPromises();

      const lastTurnText = browser.document.querySelector(lastTurn)?.textContent ?? '';

      assert.match(lastTurnText, /вход 100.*выход 33 токенов/u);
    });

  delete globalThis.__typesStores;
  delete globalThis.__typesApi;
  delete globalThis.__typesShellStores;
  delete globalThis.__typesShellSse;
  delete globalThis.__typesShellConnected;
});
