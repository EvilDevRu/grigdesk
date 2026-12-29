import assert from 'node:assert/strict';
import test from 'node:test';
import { settingsHarness } from './helpers/settings-harness.js';

const risk = 'Агент сможет запускать прямые SSH-клиенты с правами процесса GrigDesk. '
  + 'Режим прав Bash не заменяет этот запрет. Подтверждений и журнала SSH-инструмента не будет.';

test('после удаления npm оставшаяся копия сохраняет обычные действия и объясняет версию', async (t) => {
  const nativeId = 'a'.repeat(64);
  const h = await settingsHarness(t, 'agents.providers', 'ProviderPage', {
    entityId: 'fixture',
    prepare({ providers }) {
      Object.assign(providers.providers[0], {
        installed: true,
        available: true,
        version: '2.3.2',
        install: 'official-fixture-installer',
        canUpdate: true,
        installation: {
          lifecycleProtocol: 2,
          canInstall: false,
          canUpdate: true,
          canReinstall: true,
          canUninstall: true,
          inventory: {
            selectedId: nativeId,
            terminalId: nativeId,
            conflict: false,
            installations: [{
              installationId: nativeId,
              resourceKey: nativeId,
              source: 'native',
              state: 'unverified',
              path: '/fixture/native/bin/fixture',
              realpath: '/fixture/native/bin/fixture',
              root: '/fixture/native/bin',
              prefix: null,
              version: null,
              aliases: ['/fixture/native/bin/fixture'],
            }],
          },
        },
      });
    },
  });
  const installation = h.wrapper.vm.$pinia._s.get('provider-install');

  installation.snapshot.recent.fixture = {
    status: 'succeeded',
    outcome: 'uninstalled',
    before: '2.3.3',
  };
  h.settings.selectPage('agents.providers', 'fixture', 'overview');
  await h.flushPromises();

  const buttons = h.wrapper.findAll('button').map((button) => button.text());

  assert.ok(buttons.includes('Обновить CLI'));
  assert.ok(buttons.includes('Переустановить'));
  assert.ok(buttons.includes('Удалить программу'));
  assert.doesNotMatch(h.wrapper.text(), /нативная|Установить \/ обновить в терминале/iu);
  assert.match(h.wrapper.get('[data-provider-removal-result]').text(),
    /Версия 2\.3\.3 удалена.*другая установленная копия: 2\.3\.2/u);

  const provider = h.providers.providers[0];

  provider.installed = false;
  provider.available = false;
  provider.installation.canInstall = true;
  provider.installation.canReinstall = false;
  provider.installation.canUninstall = false;
  provider.installation.inventory.installations = [];
  provider.installation.inventory.selectedId = null;
  provider.installation.inventory.terminalId = null;
  await h.flushPromises();

  assert.ok(h.wrapper.findAll('button').some((button) => button.text() === 'Установить'));
  assert.equal(h.wrapper.find('[data-provider-manual-install]').exists(), false);
  assert.equal(h.wrapper.find('[data-provider-removal-result]').exists(), false);
});

test('карточка показывает ручную установку только после отказа v2 из-за отсутствующего npm', async (t) => {
  const command = 'fixture-official-installer';
  const prepare = '/api/providers/installations/v2/fixture/install/prepare';
  const terminals = [];

  globalThis.__providerCardTerminal = (target) => {
    terminals.push(target);

    return Promise.resolve(true);
  };
  t.after(() => delete globalThis.__providerCardTerminal);

  const h = await settingsHarness(t, 'agents.providers', 'ProviderPage', {
    entityId: 'fixture',
    moduleStubs: {
      '../ui.ts': `
        export * from './src/ui.ts';
        export const confirmDialog = async (...args) => {
          globalThis.__settingsHarness.confirms.push(args);
          return true;
        };
      `,
      '../../../shared/tools/launcher.ts': `
        export const useToolLauncher = () => ({ openTerminal: globalThis.__providerCardTerminal });
      `,
    },
    prepare({ providers, control }) {
      Object.assign(providers.providers[0], {
        installed: false,
        available: false,
        installation: {
          lifecycleProtocol: 2,
          canInstall: true,
          manualInstallCommand: command,
        },
      });
      control.handlers[prepare] = () => new Response(JSON.stringify({
        error: 'npm_missing',
        message: '',
      }), { status: 409 });
    },
  });

  h.settings.selectPage('agents.providers', 'fixture', 'overview');
  await h.flushPromises();
  assert.equal(h.wrapper.find('[data-provider-manual-install]').exists(), false);

  const install = () => h.wrapper.findAll('button').find((button) => button.text() === 'Установить');

  await install().trigger('click');
  await h.flushPromises();

  const store = h.pinia._s.get('provider-install');

  const manualInstall = h.wrapper.get('[data-provider-manual-install]');

  assert.equal(store.selectedFailure?.fallbackCommand, command);

  assert.equal(manualInstall.text().includes(command), true);
  await manualInstall.trigger('click');
  await h.flushPromises();
  assert.deepEqual(terminals, [{ insert: command }]);
  assert.deepEqual(h.writes().map((call) => call.path), [prepare]);

  h.settings.requestOpen({ pageId: 'agents.providers', entityId: 'fixture' });
  h.settings.selectPage('agents.providers', 'fixture', 'overview');
  await h.flushPromises();

  h.control.handlers[prepare] = () => new Response(JSON.stringify({
    error: 'installer_strategy_unverified',
    message: '',
  }), { status: 409 });
  await install().trigger('click');
  await h.flushPromises();

  assert.equal(h.wrapper.find('[data-provider-manual-install]').exists(), false);
  assert.deepEqual(h.writes().map((call) => call.path), [prepare, prepare]);

  const start = '/api/providers/installations/v2/fixture/install/start';

  h.control.handlers[prepare] = () => new Response(JSON.stringify({
    schemaVersion: 2,
    token: 'fixture-npm-prepare',
    expiresAt: Date.now() + 60_000,
    providerId: 'fixture',
    operation: 'install',
    installationId: null,
    method: 'npm',
    affectedProviderIds: ['fixture'],
    fromVersion: null,
    targetVersion: '1.0.0',
    prefix: '/fixture/.local',
    command: 'npm i -g @fixture/cli@1.0.0',
    footprint: [],
    shellChanges: [],
    warnings: [],
  }));
  h.control.handlers[start] = () => new Response(JSON.stringify({
    schemaVersion: 2,
    revision: 1,
    active: null,
    recent: {},
    blockedReason: null,
  }));
  await install().trigger('click');
  await h.flushPromises();

  assert.equal(h.control.confirms.length, 1, store.selectedFailure?.message);
  assert.deepEqual(h.writes().map((call) => call.path), [prepare, prepare, prepare, start]);
  assert.deepEqual(h.writes().at(-1).body, { preparationToken: 'fixture-npm-prepare' });
  assert.equal(h.wrapper.find('[data-provider-manual-install]').exists(), false);
});

test('страница исполнителя не предлагает отдельную миграцию из старого снимка сервера', async (t) => {
  const h = await settingsHarness(t, 'agents.providers', 'ProviderPage', {
    entityId: 'fixture',
    prepare({ providers }) {
      providers.providers[0].installation = {
        lifecycleProtocol: 2,
        canMigrate: true,
        canInstall: true,
        canReinstall: true,
        canUninstall: true,
      };
    },
  });

  h.settings.selectPage('agents.providers', 'fixture', 'overview');
  await h.flushPromises();
  assert.match(h.wrapper.text(), /Переустановить/u);
  assert.doesNotMatch(h.wrapper.text(), /Привести установки в порядок|Tidy up installations/u);
});

test('карточка Qwen предлагает обновить и удалить Harness, после удаления предлагает установить', async (t) => {
  const route = '/api/providers/qwen/install-distribution';
  const h = await settingsHarness(t, 'agents.providers', 'ProviderPage', {
    entityId: 'qwen',
    prepare({ providers, control }) {
      const provider = Object.assign(providers.providers[0], {
        id: 'qwen',
        name: 'Qwen',
        installed: true,
        available: true,
        distribution: {
          managed: true,
          ready: true,
          canInstall: true,
          canUninstall: true,
          installedVersion: '1.0.0',
          availableVersion: '1.1.0',
          availableTag: 'v1.1.0',
          canRollback: true,
          rollbackVersion: '0.9.0',
          rollbackTag: 'a'.repeat(64),
        },
      });

      control.handlers[route] = () => Response.json({ ok: true });
      control.handlers['/api/providers?refresh=1'] = () => Response.json({
        providers: [{
          ...provider,
          installed: false,
          available: false,
          distribution: { managed: true, ready: false, canInstall: true, canUninstall: false },
        }],
      });
    },
  });

  h.settings.selectPage('agents.providers', 'qwen', 'overview');
  await h.flushPromises();

  const button = (name) => h.wrapper.findAll('button').find((entry) => entry.text() === name);
  const remove = button('Удалить программу');

  assert.ok(button('Обновить до 1.1.0'));
  assert.doesNotMatch(h.wrapper.text(), /Откатить на/u);
  assert.ok(remove);
  h.control.answer = false;
  await remove.trigger('click');
  assert.equal(h.writes().length, 0);
  assert.equal(h.control.confirms[0][1].danger, true);

  h.control.answer = true;
  await remove.trigger('click');
  await h.flushPromises();

  const request = h.writes().find((entry) => entry.path === route);

  assert.deepEqual(request?.body, { action: 'uninstall' });
  assert.match(h.wrapper.text(), /Harness удалён из GrigDesk/u);
  assert.ok(button('Установить'));
  assert.ok(!button('Удалить программу'));
});

test('карточка GLM объясняет выбор внешнего Harness и отказ установки по допуску', async (t) => {
  const route = '/api/providers/glm/install-distribution';
  const h = await settingsHarness(t, 'agents.providers', 'ProviderPage', {
    entityId: 'glm',
    prepare({ providers, control }) {
      const provider = Object.assign(providers.providers[0], {
        id: 'glm',
        name: 'GLM (Z.ai)',
        installed: false,
        available: false,
        distribution: {
          managed: true,
          ready: false,
          canInstall: false,
          problem: { message: 'Ошибка поставки', command: 'grigdesk-ctl deepseek install' },
        },
      });

      control.handlers[route] = () => Response.json({ error: 'deepseek_glm_unadmitted' }, { status: 422 });
      control.handlers['/api/providers?refresh=1'] = () => Response.json({ providers: [provider] });
    },
  });

  h.settings.selectPage('agents.providers', 'glm', 'overview');
  await h.flushPromises();

  const actions = h.wrapper.get('.settings-provider-install-actions');

  assert.equal(actions.find('button').exists(), false);
  assert.match(h.wrapper.text(), /Выбран внешний Harness.*GRIGDESK_DEEPSEEK_BIN/su);
  assert.doesNotMatch(h.wrapper.text(), /grigdesk-ctl deepseek install/u);

  h.providers.providers[0].distribution.canInstall = true;
  await h.flushPromises();

  const install = actions.get('button');

  assert.equal(install.text(), 'Установить');
  assert.equal(actions.element.previousElementSibling?.hasAttribute('data-provider-chat-notice'), true);
  assert.doesNotMatch(h.wrapper.text(), /Выбран внешний Harness/u);
  await install.trigger('click');
  await h.flushPromises();

  assert.deepEqual(h.writes().find((entry) => entry.path === route)?.body, { action: 'install' });
  assert.match(h.wrapper.get('[role="alert"]').text(), /не прошла проверку для выбранного режима GLM/u);
});

test('Запрет SSH: подтверждение при правке, отказ, общий Apply и один диалог', async (t) => {
  const h = await settingsHarness(t, 'agents.providers', 'ProviderPage', {
    entityId: 'fixture',
    prepare({ providers, control }) {
      providers.providers[0].settings = [{
        id: 'blockDirectSsh',
        kind: 'toggle',
        label: 'Запретить прямой SSH',
        value: true,
        confirm: { off: {
          text: risk,
          label: 'Разрешить прямой SSH',
          danger: true,
        } },
      }];
      control.handlers['/api/providers/fixture/settings'] = ({ body }) =>
        new Response(JSON.stringify({ ok: true, value: body.value }));
    },
  });

  h.settings.selectPage('agents.providers', 'fixture', 'parameters');
  await h.flushPromises();

  const toggle = h.wrapper.get('[aria-label="Запретить прямой SSH"]');

  h.control.answer = false;
  await toggle.setValue(false);
  assert.equal(h.settings.snapshot.dirtyCount, 0);
  assert.equal(h.writes().length, 0);
  assert.equal(h.control.confirms[0][0], risk);
  h.control.answer = true;
  await toggle.setValue(false);
  assert.equal(h.writes().length, 0);
  assert.equal(h.settings.snapshot.dirtyCount, 1);
  await h.settings.apply();
  assert.equal(h.writes().length, 1);
  assert.equal(h.writes()[0].body.value, false);
  assert.equal(h.writes()[0].body.confirmed, true);
  await toggle.setValue(true);
  assert.equal(h.control.confirms.length, 2);
});
