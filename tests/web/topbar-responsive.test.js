import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { clientBrowser, scaleClientText, waitForShellActions } from './helpers/client-browser.mjs';

const providers = Array.from({ length: 10 }, (_, index) => ({
  id: `fixture-${index}`,
  name: `Исполнитель ${index + 1}`,
  vendor: 'Fixture',
  type: 'universal',
  kind: 'cli',
  available: true,
  installed: true,
  chatEnabled: true,
  models: [],
  settings: [],
  credentials: [],
}));

/**
 * Логотип расположен у края оболочки на всех ширинах.
 * Остальные отступы считаются от рабочей области с учётом реек и кнопок окна.
 */
async function assertGutters(page, width) {
  await page.locator('.cl .top-controls').waitFor();

  const gutters = await page.evaluate((phone) => {
    const content = document.querySelector('main.content').getBoundingClientRect();
    const list = document.querySelector('.cl-body').getBoundingClientRect();
    const chat = document.querySelector('.cl .top-controls').getBoundingClientRect();
    const logo = document.querySelector('.app-mark .logo').getBoundingClientRect();
    const topbar = document.querySelector('.topbar').getBoundingClientRect();
    const actions = document.querySelector('.topbar-actions').getBoundingClientRect();
    const controls = document.querySelector('[data-role="desktop-window-controls"]')?.getBoundingClientRect();
    const end = Math.min(content.right, controls?.left ?? content.right);
    const offsets = [
      logo.left - topbar.left,
      end - actions.right,
      chat.left - list.left,
      list.right - chat.right,
    ];

    if (phone) {
      const metrics = document.querySelector('#phone-status-metrics').getBoundingClientRect();
      const providers = document.querySelector('#phone-status-providers').getBoundingClientRect();

      offsets.push(metrics.left - content.left, content.right - providers.right);
    }

    return offsets;
  }, width <= 600);

  const expected = width <= 600 ? [12, 12, 12, 12, 12, 12] : [8, 16, 16, 16];

  assert.deepEqual(gutters, expected, `${width}: боковые отступы шапок`);
}

test('узкая шапка сохраняет действия и полную сводку без прокрутки рейки по горизонтали', {
  timeout: 180000,
}, async (t) => {
  const { browser, origin, artifacts } = await clientBrowser(t, {
    responses: {
      '/api/providers': { providers, models: [] },
      '/api/system': {
        cpu: { percent: 23, cores: 8 },
        mem: {
          percent: 40,
          usedGb: 6.4,
          totalGb: 16,
        },
        net: {
          ip: '192.0.2.1',
          country: 'Fixture',
          countryCode: 'RU',
        },
      },
    },
  });
  const context = await browser.newContext({
    hasTouch: true,
    locale: 'ru-RU',
    reducedMotion: 'reduce',
  });

  t.after(() => context.close());

  const page = await context.newPage();

  for (const width of [320, 390, 600, 601, 800, 900, 1100, 1101, 1280]) {
    await page.bringToFront();
    await page.setViewportSize({ width, height: 900 });
    await page.goto(origin + '#/chats');

    try {
      await page.getByRole('button', { name: 'Настройки', exact: true }).waitFor();
    } catch (error) {
      const state = await page.locator('body').innerText();

      throw new Error(`${width}px: настройки не готовы; ${state.slice(0, 2000)}`, { cause: error });
    }

    await waitForShellActions(page, width <= 600);
    await page.waitForFunction(() => {
      const stores = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s;

      return stores.get('providers')?.providers.length === 10
        && stores.get('system')?.data?.net?.ip === '192.0.2.1';
    });

    if (width === 390 || width === 800) {
      await scaleClientText(page, 1.3);
    }

    const geometry = await page.evaluate(() => {
      const rail = document.querySelector('.sidebar');
      const buttons = [...document.querySelectorAll('.topbar button')].filter((button) => (
        button.getBoundingClientRect().width > 0
      ));

      return {
        documentOverflow: document.documentElement.scrollWidth > innerWidth,
        railOverflow: rail && rail.scrollWidth > rail.clientWidth,
        buttonsFit: buttons.every((button) => {
          const rect = button.getBoundingClientRect();

          return rect.left >= 0 && rect.right <= innerWidth && rect.width >= 44 && rect.height >= 44;
        }),
      };
    });

    assert.equal(geometry.documentOverflow, false, `${width}: документ шире экрана`);
    assert.equal(Boolean(geometry.railOverflow), false, `${width}: горизонтальная прокрутка рейки`);
    assert.equal(geometry.buttonsFit, true, `${width}: действие шапки обрезано или мало`);
    await assertGutters(page, width);

    const metric = page.locator('[data-context="phone-status-metrics"], [data-context="topbar-metrics"]');

    await metric.click();

    const resources = page.getByRole('dialog', { name: 'Ресурсы компьютера', exact: true });

    await resources.locator('.computer-resources').waitFor();
    assert.equal(await resources.locator('.ui-popover').count(), 0);
    await resources.getByRole('button', { name: 'Закрыть', exact: true }).click();

    if (width > 1200) {
      await page.locator('.topbar [data-context="provider-status"]').first().waitFor();
      assert.equal(await page.locator('.topbar [data-context="provider-status"]').count(), 10);
      assert.equal(await page.locator('[data-shell-status-trigger]').count(), 0);

      continue;
    }

    const overview = page.getByRole('dialog', { name: 'Состояние системы', exact: true });

    if (width <= 600) {
      assert.equal(await page.locator('.topbar button').count(), 3);
      assert.equal(await page.locator('.topbar [data-context="alert-history"]').count(), 1);
      await page.locator('.phone-nav').getByRole('button', { name: 'Разделы', exact: true }).click();

      const menu = page.getByRole('dialog', { name: 'Разделы', exact: true });

      assert.equal(await menu.locator('[data-shell-status-trigger]').count(), 0);
      await menu.getByRole('button', { name: 'Закрыть', exact: true }).click();
      await page.locator('[data-ui-phone-status] [data-context="provider-status"]').last().click();
    } else {
      await page.getByRole('button', { name: 'Состояние системы', exact: true }).click();
      await overview.waitFor();

      if (width === 800) {
        await scaleClientText(page, 1.3, '.shell-status-panel');
      }

      assert.equal(await overview.locator('[data-context="provider-status"]').count(), 10);
      assert.equal(await overview.locator('[data-context="topbar-metrics"]').count(), 0);
      await overview.locator('[data-context="topbar-network"]').waitFor();
      await overview.locator('[data-context="provider-status"]').last().click();
    }

    await page.locator('.ptip-name').waitFor();

    if (width === 390) {
      assert.equal(await page.evaluate(() => window.grigdeskBack()), true);
    } else {
      await page.keyboard.press('Escape');
    }

    await page.locator('.ptip-name').waitFor({ state: 'hidden' });
    assert.equal(await overview.isVisible(), width > 600);
    await page.screenshot({ path: path.join(artifacts, `topbar-${width}.png`), animations: 'disabled' });

    if (width > 600) {
      await page.keyboard.press('Escape');
      await overview.waitFor({ state: 'hidden' });
    }

    const settings = page.getByRole('button', { name: 'Настройки', exact: true });

    await settings.click();

    const settingsDialog = page.locator('[data-role="settings-modal"]');

    await settingsDialog.waitFor();

    // На телефоне дерево разделов скрыто за кнопкой «Разделы»: первый Escape возвращает
    // к списку разделов и оставляет настройки открытыми, второй закрывает их.
    if (width <= 600) {
      await page.keyboard.press('Escape');
      await settingsDialog.locator('.settings-sidebar').waitFor({ state: 'visible' });
      assert.equal(await settingsDialog.isVisible(), true);
    }

    await page.keyboard.press('Escape');
    await settingsDialog.waitFor({ state: 'hidden' });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-context="phone-status-metrics"]').click();
  await page.setViewportSize({ width: 1280, height: 900 });

  const resources = page.getByRole('dialog', { name: 'Ресурсы компьютера', exact: true });

  assert.equal(await resources.isVisible(), true);
  assert.equal(await resources.locator('.computer-resources').count(), 1);
  await resources.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await page.locator('.topbar [data-context="provider-status"]').first().waitFor();
  assert.equal(await page.locator('.shell-status-panel').count(), 0);

  const android = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36',
  });

  await android.goto(origin + '#/chats');
  await android.locator('html[data-ui-android]').waitFor();
  await waitForShellActions(android, true);
  await android.locator('#phone-status-providers [data-context="provider-status"]').first().waitFor();
  await assertGutters(android, 390);

  const desktop = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    userAgent: 'Synthetic GrigDeskSettings/1 GrigDeskWindow/main',
  });

  await desktop.route(/\/__shell\/state$/u, async (route) => {
    const response = await route.fetch();
    const snapshot = await response.json();

    await route.fulfill({ response, json: { ...snapshot, windowControls: { maximized: false } } });
  });
  await desktop.goto(origin + '#/chats');
  await desktop.locator('[data-role="desktop-window-controls"]').waitFor();

  for (const width of [1280, 900, 600]) {
    await desktop.setViewportSize({ width, height: 900 });
    await assertGutters(desktop, width);
  }
});
