import type { BrowserContext, JSHandle, Page } from 'playwright-core';

import type { BrowserAction } from '../../../../shared/browser/browserActions.ts';

type Check = () => Promise<void>;
type Size = {
  width: number;
  height: number;
};

interface Hooks {
  epoch(): number;
  closed(): void;
}

/**
 * Функция исполняется в документе сайта без параметров от агента. Имитируем ровно
 * Page Visibility API для приложения, без остановки скриптов или изменения прототипа.
 * Ссылку для возврата хранит только сервер. Повторный вызов не нужен до восстановления.
 */
function hideDocument(doc: Document) {
  if (Object.hasOwn(doc, 'hidden') || Object.hasOwn(doc, 'visibilityState') || doc.hidden) {
    throw new Error('browser_emulation_failed');
  }

  const hidden = () => true;
  const state = () => 'hidden';
  const notify = () => doc.dispatchEvent(new Event('visibilitychange', { bubbles: true }));

  /**
   * Сайт мог установить свои обработчики свойств после получения события.
   * Возвращаем прототипу только те два поля, которые определили сами.
   */
  const restore = () => {
    if (Object.getOwnPropertyDescriptor(doc, 'hidden')?.get !== hidden
      || Object.getOwnPropertyDescriptor(doc, 'visibilityState')?.get !== state) {
      return false;
    }

    Reflect.deleteProperty(doc, 'hidden');
    Reflect.deleteProperty(doc, 'visibilityState');
    notify();

    return !doc.hidden && doc.visibilityState === 'visible';
  };

  Object.defineProperties(doc, {
    hidden: { configurable: true, get: hidden },
    visibilityState: { configurable: true, get: state },
  });

  try {
    notify();

    if (!doc.hidden || doc.visibilityState !== 'hidden') {
      throw new Error('browser_emulation_failed');
    }

    return restore;
  } catch (error) {
    restore();

    throw error;
  }
}

/**
 * После полной навигации дескриптор старого документа уже уничтожен. Подтверждаем
 * возврат по новому документу. Если страницу нельзя вернуть человеку, закрываем вкладку.
 */
async function showDocument(page: Page, restore: JSHandle<() => boolean>) {
  try {
    const visible = await restore.evaluate((show) => show()).catch(() =>
      page.evaluate(() => !document.hidden && document.visibilityState === 'visible'));

    if (!visible) {
      throw new Error('browser_emulation_failed');
    }
  } finally {
    await restore.dispose().catch(() => undefined);
  }
}

/**
 * Один контекст Chromium принадлежит одной вкладке. Сброс при паузе или переходе
 * всегда ждёт уже начатого эффекта и выполняется даже после отзыва прав агента.
 */
export function createBrowserEmulation(context: BrowserContext, page: Page, hooks: Hooks, standard: Size) {
  let pending = Promise.resolve();
  let resized = false;
  let offline = false;
  let show: JSHandle<() => boolean> | undefined;

  /**
   * Восстанавливаем сеть до отправки события видимости. Обработчик возвращения
   * приложения на передний план сможет сразу запросить свежие данные.
   */
  async function restore() {
    if (offline) {
      await context.setOffline(false);
      offline = false;
    }

    if (resized) {
      await page.setViewportSize(standard);
      resized = false;
    }

    if (show) {
      await showDocument(page, show);
      show = undefined;
    }
  }

  /**
   * Захватываем именно текущий документ до проверки разрешения. При переходе
   * дескриптор теряет силу, поэтому старый запрос не изменит новую страницу.
   */
  async function hide(check: Check) {
    const target = await page.evaluateHandle(() => document);

    try {
      await check();
      show = await target.evaluateHandle(hideDocument).catch(() => {
        throw new Error('browser_emulation_failed');
      });
    } finally {
      await target.dispose().catch(() => undefined);
    }
  }

  /**
   * Установку флага выполняем до асинхронного эффекта. При частичном отказе
   * сервер всё равно попытается отменить изменение в этой же вкладке.
   */
  async function change(input: BrowserAction, check: Check) {
    switch (input.action) {
      case 'resize': {
        const size = { width: input.width!, height: input.height! };

        resized = true;
        await page.setViewportSize(size);

        return { ok: true, ...size };
      }
      case 'network':
        offline = true;
        await context.setOffline(input.offline!);
        offline = input.offline!;

        return { ok: true, offline };
      case 'visibility':
        if (input.hidden && !show) {
          await hide(check);
        } else if (!input.hidden && show) {
          await showDocument(page, show);
          show = undefined;
        }

        return {
          ok: true,
          hidden: Boolean(show),
          simulated: true,
        };
      default:
        throw new Error('browser_action_invalid');
    }
  }

  return {
    ready: () => pending,
    state: () => ({
      offline,
      hidden: Boolean(show),
    }),
    reset() {
      pending = pending.then(restore).catch(hooks.closed);
    },
    /**
     * Проверку эпохи повторяем и после применения, пока эффект ещё в очереди.
     * Восстановление не публикует данные страницы и не требует действующей команды.
     */
    apply(input: BrowserAction, guard: Check) {
      const check = async () => {
        await guard();

        if (input.pageEpoch !== undefined && hooks.epoch() !== input.pageEpoch) {
          throw new Error('stale_page');
        }
      };
      const result = pending.then(async () => {
        await check();

        try {
          const applied = await change(input, check);

          await check();

          return applied;
        } catch (error) {
          await restore().catch(hooks.closed);

          throw error;
        }
      });

      pending = result.then(() => undefined, () => undefined);

      return result;
    },
  };
}
