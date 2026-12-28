import assert from 'node:assert/strict';
import test from 'node:test';

import { directSshSetting } from '../../server/src/lib/executors/_directSshPolicy.ts';
import { qwenServiceCredential } from '../../server/src/lib/qwen/services.ts';
import { providerUsageView } from '../../web/src/features/providers/providerUsage.ts';
import { messages, translate } from '../../shared/i18n/catalogs.ts';
import data from './fixtures/settings-modal/data.json' with { type: 'json' };
import { i18nComponent } from './helpers/i18nComponent.js';
import { job, snapshot } from './helpers/providerInstallFixture.js';

process.env.NODE_ENV = 'test';

/**
 * Собственные подписи берутся из того же общего каталога, который читает проекция.
 * До добавления Qwen fallback позволяет дойти до mounted assertion, а не упасть при импорте.
 */
function qwenEntry() {
  const metadata = messages.ru.settings.builtinProviders.qwen;
  const key = metadata?.credentials?.DASHSCOPE_API_KEY;

  return {
    ...structuredClone(data.providers.providers[0]),
    id: 'qwen',
    name: 'Qwen',
    type: 'universal',
    available: true,
    authLabel: Object.values(metadata?.auth ?? {})[0] || 'Настройте API-ключ.',
    settings: [directSshSetting()],
    credentials: [
      {
        env: 'DASHSCOPE_API_KEY',
        kind: 'secret',
        label: key?.label || 'Ключ API',
        hint: key?.hint,
        set: true,
        inFile: true,
        preview: '…6789',
      },
      {
        env: 'CUSTOM_QWEN_ENDPOINT_KEY',
        kind: 'secret',
        label: 'CUSTOM_QWEN_ENDPOINT_KEY',
        set: false,
        inFile: false,
      },
      {
        ...qwenServiceCredential(),
        set: false,
        inFile: false,
        value: null,
      },
    ],
    models: [{ id: 'custom-model(openai)', name: 'Моя внешняя модель' }],
  };
}

test('qwen-ru-en-metadata-and-credential-draft', async (t) => {
  const entry = qwenEntry();
  const writes = [];
  let rejectApply = true;
  const h = await i18nComponent(t, {
    fetch: async (url, init = {}) => {
      if (String(url) === '/api/providers/qwen/credentials') {
        writes.push(JSON.parse(init.body));

        return new Response(JSON.stringify(rejectApply ? { error: 'fixture refusal' } : { ok: true }),
          { status: rejectApply ? 500 : 200 });
      }

      if (String(url) === '/api/providers') {
        return new Response(JSON.stringify({ providers: [entry] }));
      }

      return new Response(JSON.stringify({}));
    },
  });
  const providers = h.module.useProvidersStore(h.pinia);

  providers.providers = [entry];
  providers.loaded = true;
  h.settings.setAuthenticated(true);
  h.settings.requestOpen({ pageId: 'agents.providers', entityId: 'qwen' });

  const wrapper = h.mount(h.module.ProviderPage, {
    attachTo: h.win.document.querySelector('#mount'),
    props: { active: true },
    global: { plugins: [h.pinia] },
  });

  t.after(() => wrapper.unmount());
  await h.flushPromises();
  h.settings.selectPage('agents.providers', 'qwen', 'access');
  await h.flushPromises();

  const input = wrapper.get(`[aria-label="${entry.credentials[0].label}"]`);

  assert.equal(input.element.value, '');
  assert.match(input.attributes('placeholder'), /6789/);
  await input.setValue('synthetic-private-draft');

  const service = wrapper.get('select[aria-label="Сервис API и регион"]');
  const regionGroup = service.get('optgroup[data-group-key="qwencloud-api"]');

  assert.equal(service.get('option[value="qwencloud-token"]').text(), 'QwenCloud Token Plan');
  assert.equal(service.get('option[value="qwencloud-token"]').element.parentElement?.tagName, 'SELECT');
  assert.equal(regionGroup.attributes('label'), 'QwenCloud с оплатой по API');
  assert.deepEqual(regionGroup.findAll('option').map((option) => option.text()),
    ['Сингапур', 'Пекин', 'Франкфурт', 'Гонконг', 'Токио', 'Виргиния']);
  await service.setValue('qwencloud-eu-central-1');
  assert.match(wrapper.get('button[aria-label="Сервис API и регион"]').text(),
    /QwenCloud с оплатой по API — Франкфурт/u);
  assert.equal(writes.length, 0);
  assert.equal(JSON.stringify(h.settings.$state).includes('synthetic-private-draft'), false);
  await h.module.localeAdapter.setUiLanguage('en');
  await h.flushPromises();

  const english = h.module.metadataLocale.localizeProviderMetadata(entry, 'en');

  assert.equal(english.settings[0].label, translate('settings.blockDirectSsh', {}, 'en'),
    'Qwen должен участвовать в общей проекции встроенных метаданных');
  assert.doesNotMatch(english.authLabel, /[А-Яа-яЁё]/);
  assert.doesNotMatch(english.credentials[0].label, /[А-Яа-яЁё]/);
  assert.equal(english.credentials[1].label, 'CUSTOM_QWEN_ENDPOINT_KEY');
  assert.equal(english.credentials[2].label, 'API service and region');
  assert.doesNotMatch(english.credentials[2].hint, /[А-Яа-яЁё]/);
  assert.ok(english.credentials[2].options.every((option) => !/[А-Яа-яЁё]/u.test(option.label)));

  const planHint = english.credentials[2].options.find((option) => option.value === 'qwencloud-token').hint;

  assert.match(planHint, /Individual Plan.*qwencloud.com/);
  assert.doesNotMatch(planHint, /[А-Яа-яЁё]/u);
  assert.equal(regionGroup.attributes('label'), 'QwenCloud pay-as-you-go');
  assert.equal(wrapper.get('select[aria-label="API service and region"]').element.value,
    'qwencloud-eu-central-1', 'Смена языка сохраняет выбранный сервис');
  assert.equal(english.models[0].name, 'Моя внешняя модель');
  assert.equal(wrapper.get(`[aria-label="${english.credentials[0].label}"]`).element.value,
    'synthetic-private-draft', 'Смена языка сохраняет приватный draft');
  await h.settings.apply();
  assert.equal(h.settings.snapshot.dirtyCount, 2);
  assert.match(wrapper.text(), /fixture refusal/);
  rejectApply = false;
  await h.settings.apply();
  assert.deepEqual(writes.at(-1), { values: {
    DASHSCOPE_API_KEY: 'synthetic-private-draft',
    GRIGDESK_QWEN_SERVICE: 'qwencloud-eu-central-1',
  } });
  await h.module.localeAdapter.setUiLanguage('ru');
  await h.flushPromises();
  assert.equal(entry.credentials[1].label, 'CUSTOM_QWEN_ENDPOINT_KEY');
  h.settings.dispose();
  assert.equal(h.settings.getValue('providerCredentials:qwen', 'DASHSCOPE_API_KEY'), undefined);
});

test('qwen-quota-message-describes-integration-support-in-both-languages', () => {
  const message = messages.ru.settings.builtinProviderText.qwen.quotaUnsupported;
  const view = providerUsageView({ state: 'unsupported', message }, { id: 'qwen' }, 'en');

  assert.equal(view.message, messages.en.settings.builtinProviderText.qwen.quotaUnsupported);
  assert.deepEqual(view.bars, []);
  assert.doesNotMatch(view.message, /CLI/);

  const prompt = providerUsageView({
    state: 'auth_required',
    message: messages.ru.settings.builtinProviderText.qwen.quotaLogin,
  }, { id: 'qwen' }, 'en');

  assert.equal(prompt.message, messages.en.settings.builtinProviderText.qwen.quotaLogin);
});

test('Qwen скрывает старое npm-обновление в карточке общего Harness', async (t) => {
  const entry = qwenEntry();

  entry.distribution = {
    label: 'DeepSeek Harness',
    managed: true,
    ready: true,
    runtimeVersion: '0.2.3-alpha.2',
  };
  entry.version = '0.2.3-alpha.2';

  const h = await i18nComponent(t, {
    fetch: async () => Response.json({ providers: [entry] }),
  });
  const providers = h.module.useProvidersStore(h.pinia);

  providers.providers = [entry];
  providers.loaded = true;
  h.settings.setAuthenticated(true);
  h.settings.requestOpen({
    pageId: 'agents.providers',
    entityId: 'qwen',
    tabId: 'overview',
  });

  const page = h.mount(h.module.ProviderPage, {
    attachTo: h.win.document.querySelector('#mount'),
    props: { active: true },
    global: { plugins: [h.pinia] },
  });

  t.after(() => page.unmount());
  await h.flushPromises();
  assert.doesNotMatch(page.text(), /Установить/);

  const installation = h.pinia._s.get('provider-install');
  const oldJob = job({
    providerId: 'qwen',
    status: 'succeeded',
    outcome: 'updated',
    before: '0.27.2',
    after: '0.27.3',
    finishedAt: 1_700_000_001_000,
    terminal: {
      status: 'ready',
      reason: null,
      binDirectory: '/fixture/bin',
      shell: 'bash',
    },
  });

  assert.equal(installation.applySnapshot(snapshot(null, 1, { qwen: oldJob })), true);
  await h.flushPromises();
  assert.equal(installation.snapshot.recent.qwen.after, '0.27.3');
  assert.match(page.text(), /0\.2\.3-alpha\.2/);
  assert.doesNotMatch(page.text(), /0\.27\.[23]|Команда доступна в новом терминале/u);

  const russian = messages.ru.settings.builtinProviderText.qwen.harnessOutdated;
  const english = messages.en.settings.builtinProviderText.qwen.harnessOutdated;

  providers.providers[0].distribution = {
    ...entry.distribution,
    ready: false,
    problem: { message: russian },
  };
  await h.flushPromises();
  assert.ok(page.text().includes(russian));
  await h.module.localeAdapter.setUiLanguage('en');
  await h.flushPromises();
  assert.ok(page.text().includes(english));
});

test('Мастер QwenCloud предлагает действия со ссылкой и сохраняет ключ после входа', async (t) => {
  const entry = {
    ...qwenEntry(),
    browserCredentials: { name: 'QwenCloud', origin: 'https://account.qwencloud.com' },
  };
  const writes = [];
  const copied = [];
  const signInUrl = 'https://account.qwencloud.com/test-approval';
  const { promise: approval, resolve: approve } = Promise.withResolvers();
  const newKey = 'sk-sp-synthetic.key+4567';
  let clipboardAllowed = false;
  const h = await i18nComponent(t, {
    prepareWindow(win) {
      const clipboard = Object.getOwnPropertyDescriptor(win.navigator, 'clipboard');

      Object.defineProperty(win.navigator, 'clipboard', {
        configurable: true,
        value: {
          async writeText(value) {
            if (!clipboardAllowed) {
              throw new Error('Clipboard unavailable');
            }

            copied.push(value);
          },
        },
      });
      t.after(() => {
        if (clipboard) {
          Object.defineProperty(win.navigator, 'clipboard', clipboard);
        } else {
          delete win.navigator.clipboard;
        }
      });
    },
    fetch: async (url, init = {}) => {
      const route = new URL(String(url), 'http://localhost');

      if (route.pathname === '/api/providers/qwen/browser-credentials') {
        const input = JSON.parse(init.body);

        writes.push(input);

        if (input.action === 'start') {
          return Response.json({
            state: 'open',
            attemptId: 'test-attempt',
            url: signInUrl,
            retryMs: 1,
          });
        }

        if (input.action === 'poll') {
          await approval;

          return Response.json({
            state: 'ready',
            keys: [{
              id: 'saved-key',
              preview: 'sk-sp-…6789',
              current: true,
            }],
          });
        }

        if (input.key === 'rejected synthetic key') {
          return Response.json({ error: 'invalid_key' }, { status: 400 });
        }

        return Response.json({ state: 'saved' });
      }

      if (route.pathname === '/api/providers') {
        return Response.json({ providers: [entry] });
      }

      return Response.json({});
    },
  });
  const providers = h.module.useProvidersStore(h.pinia);

  providers.providers = [entry];
  providers.loaded = true;
  h.settings.setAuthenticated(true);
  h.settings.requestOpen({ pageId: 'agents.providers', entityId: 'qwen' });

  const wrapper = h.mount(h.module.ProviderPage, {
    attachTo: h.win.document.querySelector('#mount'),
    props: { active: true },
    global: { plugins: [h.pinia] },
  });

  t.after(() => wrapper.unmount());
  await h.flushPromises();
  h.settings.selectPage('agents.providers', 'qwen', 'access');
  await h.flushPromises();

  const trigger = wrapper.findAll('button').find((button) => button.text() === 'Подключить QwenCloud');

  assert.ok(trigger);
  await trigger.trigger('click');
  await h.flushPromises();

  const dialog = h.win.document.querySelector('[role="dialog"]');
  const findButton = (name) => [...dialog.querySelectorAll('button')].find((button) =>
    button.textContent.trim() === name);
  const link = dialog.querySelector('a');

  assert.match(dialog.textContent, /Вход в аккаунт/u);
  assert.equal(link.textContent.trim(), 'Открыть ссылку');
  assert.equal(link.href, signInUrl);
  assert.equal(link.target, '_blank');
  assert.deepEqual(copied, []);
  findButton('Скопировать ссылку').click();
  await h.flushPromises();

  const linkInput = dialog.querySelector('input[readonly]');

  assert.equal(linkInput.value, signInUrl);
  assert.equal(linkInput.selectionEnd, signInUrl.length);
  clipboardAllowed = true;
  findButton('Скопировать ссылку').click();
  await h.flushPromises();
  assert.deepEqual(copied, [signInUrl]);
  assert.match(dialog.textContent, /Ссылка скопирована/u);

  approve();
  await new Promise((resolve) => setTimeout(resolve, 25));
  await h.flushPromises();

  const select = dialog.querySelector('form select');

  assert.match(dialog.textContent, /Доступ к модели/u);
  assert.ok(select);
  assert.equal(select.value, 'saved-key');
  assert.match(select.textContent, /sk-sp-…6789/u);
  assert.ok(dialog.querySelector('form input[type="password"]') === null);

  const connect = findButton('Подключить');

  assert.ok(connect);
  findButton('Ввести новый ключ').click();
  await h.flushPromises();
  assert.equal(connect.disabled, true);

  const input = dialog.querySelector('form input[type="password"]');
  const enterKey = async (value) => {
    input.value = value;
    input.dispatchEvent(new h.win.Event('input', { bubbles: true }));
    await h.flushPromises();
  };

  await enterKey('rejected synthetic key');
  connect.click();
  await h.flushPromises();
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  assert.match(dialog.querySelector('form [role="alert"]').textContent, /API-ключ одной строкой/u);

  await enterKey(newKey);
  assert.ok(dialog.querySelector('form [role="alert"]') === null);
  connect.click();
  await h.flushPromises();

  assert.deepEqual(writes, [
    { action: 'start' },
    { action: 'poll', attemptId: 'test-attempt' },
    {
      action: 'save',
      attemptId: 'test-attempt',
      key: 'rejected synthetic key',
    },
    {
      action: 'save',
      attemptId: 'test-attempt',
      key: newKey,
    },
  ]);
});
