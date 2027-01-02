import { access, constants, stat } from 'node:fs/promises';
import { isAbsolute, win32 } from 'node:path';

import type { Browser, BrowserContext, CDPSession, Page } from 'playwright-core';

import type { BrowserAction } from '../../../../shared/browser/browserActions.ts';
import { browserUrl } from '../../../../shared/browser/browserContract.ts';
import { BROWSER_TAB_IDLE_TIMEOUT_MS } from '../../../../shared/browser/browserLimits.ts';
import { windowsDataPath } from '../../../../shared/runtime/dataHome.ts';
import { createBrowserEmulation } from './browserEmulation.ts';
import { createBrowserProtocol } from './browserProtocol.ts';
import { createBrowserRequests } from './browserRequests.ts';
import type { HumanInput } from '../../../../shared/browser/serverBrowserContracts.ts';

const viewport = { width: 1280, height: 800 };

type Check = () => Promise<void>;

interface PageHooks {
  epoch(): number;
  allowed(): boolean;
  navigated(url: string): void;
  closed(): void;
}

/**
 * Сервер запускает только известный исполняемый файл. Клиент и агент
 * не передают ни команду, ни путь к программе, ни флаги процесса.
 */
async function chromiumExecutable(): Promise<string> {
  const preferred = process.env.GRIGDESK_AGENT_BROWSER;
  const { chromium } = await import('playwright-core');
  const candidates = preferred ? [preferred] : [
    chromium.executablePath(),
    ...systemBrowsers(),
  ];

  for (const file of candidates) {
    if (!isAbsolute(file)) {
      continue;
    }

    try {
      await access(file, constants.X_OK);

      if ((await stat(file)).isFile()) {
        return file;
      }
    } catch {
      continue;
    }
  }

  throw new Error('browser_executable_missing');
}

/**
 * На Windows разрядность браузера может отличаться от разрядности сервера.
 * Учитываем расположение обеих системных папок, не обращаясь к PATH и сетевым дискам.
 */
export function windowsSystemBrowsers(env: NodeJS.ProcessEnv): string[] {
  const system = windowsDataPath(env.SystemRoot || '') ?? 'C:\\Windows';
  const drive = win32.parse(system).root;
  const roots = new Set([
    windowsDataPath(env.ProgramW6432 || ''),
    windowsDataPath(env.ProgramFiles || '') ?? win32.join(drive, 'Program Files'),
    windowsDataPath(env['ProgramFiles(x86)'] || '') ?? win32.join(drive, 'Program Files (x86)'),
  ]);
  const programs = [
    'Google/Chrome/Application/chrome.exe',
    'Microsoft/Edge/Application/msedge.exe',
    'Chromium/Application/chrome.exe',
  ];

  return [...roots].flatMap((root) => root ? programs.map((file) => win32.join(root, file)) : []);
}

/**
 * Системная установка подходит и при отсутствии загрузок Playwright.
 * Поиск через PATH позволил бы подменить программу из рабочей папки.
 */
function systemBrowsers(): string[] {
  switch (process.platform) {
    case 'linux':
      return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
    case 'darwin':
      return [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
      ];
    case 'win32':
      return windowsSystemBrowsers(process.env);
    default:
      return [];
  }
}

/**
 * Временный профиль принадлежит Chromium. Не передаём ему окружение сервера
 * с ключами исполнителей и не отключаем песочницу при отказе запуска.
 */
async function launch(): Promise<Browser> {
  const executablePath = await chromiumExecutable();
  const { chromium } = await import('playwright-core');
  const env: Record<string, string> = {};

  for (const key of ['HOME', 'PATH', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'TMP', 'TEMP',
    'SystemRoot', 'USERPROFILE', 'LOCALAPPDATA', 'XDG_RUNTIME_DIR']) {
    if (process.env[key]) {
      env[key] = process.env[key];
    }
  }

  return chromium.launch({
    executablePath,
    headless: true,
    chromiumSandbox: true,
    timeout: 8000,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    env,
  }).catch(() => {
    throw new Error('browser_launch_failed');
  });
}

/**
 * Запуск делится между одновременными открытиями. Вкладка получает свой
 * непостоянный контекст, закрытие последней освобождает процесс после простоя.
 */
export function createChromiumPool(start = launch) {
  let pending: Promise<Browser> | null = null;
  let idle: NodeJS.Timeout | undefined;
  let users = 0;
  let stopping: Promise<void> | null = null;

  /**
   * Старый процесс при позднем disconnect не должен сбросить новый.
   * При остановке ждём также запуска, ещё не вернувшего объект Browser.
   */
  async function stop(): Promise<void> {
    clearTimeout(idle);

    const instance = pending;

    pending = null;

    if (instance) {
      await instance.then((browser) => browser.close()).catch(() => undefined);
    }
  }

  /**
   * Только последний владелец назначает закрытие процесса. Повторный
   * вызов open до таймера сохраняет прогретый Chromium.
   */
  function release(): void {
    users -= 1;

    if (!stopping && users === 0) {
      idle = setTimeout(() => void stop(), BROWSER_TAB_IDLE_TIMEOUT_MS);
      idle.unref();
    }
  }

  return {
    /**
     * Новый контекст исключает повторное использование cookies другой вкладки,
     * включая вкладки того же чата, поставленные человеком на паузу.
     */
    async acquire(): Promise<BrowserContext> {
      if (stopping) {
        throw new Error('browser_unavailable');
      }

      clearTimeout(idle);
      users += 1;

      try {
        if (!pending) {
          const opening = start();
          const forget = () => {
            if (pending === opening) {
              pending = null;
            }
          };

          pending = opening;
          void opening.then((browser) => browser.once('disconnected', forget), forget);
        }

        const browser = await pending;

        if (stopping) {
          throw new Error('browser_unavailable');
        }

        const context = await browser.newContext({
          acceptDownloads: false,
          serviceWorkers: 'block',
          permissions: [],
          viewport,
        });

        if (stopping) {
          await context.close().catch(() => undefined);

          throw new Error('browser_unavailable');
        }

        context.once('close', release);

        return context;
      } catch (error) {
        release();

        throw error;
      }
    },
    close() {
      stopping ??= stop();

      return stopping;
    },
  };
}

/**
 * Отдаём только видимую область страницы. Масштаб применяется при захвате,
 * чтобы не трогать вёрстку и координаты ручного ввода на широком экране.
 */
async function capture(cdp: CDPSession) {
  const { cssVisualViewport: box } = await cdp.send('Page.getLayoutMetrics');
  const width = box.clientWidth;
  const height = box.clientHeight;

  if (width <= 0 || height <= 0) {
    throw new Error('browser_capture_failed');
  }

  const { data } = await cdp.send('Page.captureScreenshot', {
    format: 'jpeg',
    quality: 75,
    fromSurface: true,
    captureBeyondViewport: false,
    clip: {
      x: box.pageX,
      y: box.pageY,
      width,
      height,
      scale: Math.min(1, 1280 / width),
    },
  });

  if (!data || Buffer.byteLength(data, 'base64') > 2 * 1024 * 1024) {
    throw new Error('browser_capture_failed');
  }

  return {
    data,
    width,
    height,
  };
}

/**
 * Одна команда человека относится к одному уже показанному кадру.
 * Произвольные имена клавиш и вызовы CDP не входят в контракт.
 */
async function humanInput(page: Page, input: HumanInput, width: number, height: number) {
  switch (input.action) {
    case 'click':
      return page.mouse.click(input.x * width, input.y * height);
    case 'scroll':
      return page.mouse.wheel(0, input.deltaY);
    case 'type':
      return page.keyboard.insertText(input.text);
    case 'key':
      return page.keyboard.press(input.key);
  }
}

function destinationPort(url: URL) {
  return Number(url.port || (['https:', 'wss:'].includes(url.protocol) ? 443 : 80));
}

/**
 * Фильтр контекста закрывает всплывающие окна и запрещённые схемы.
 * Порт GrigDesk закрыт даже для адреса с другим именем хоста.
 */
function permitted(address: string, serverPort: number) {
  try {
    return destinationPort(new URL(browserUrl(address))) !== serverPort;
  } catch {
    return false;
  }
}

/**
 * У обработчика Playwright нет второго запроса после HTTP-перенаправления.
 * Для такого перехода дополнительно задерживаем запрос на уровне Chromium.
 */
async function restrictNetwork(context: BrowserContext, page: Page, cdp: CDPSession, serverPort: number) {
  if (serverPort > 0) {
    const urlPattern = serverPort === 80 || serverPort === 443 ? '*' : `*://*:${serverPort}/*`;

    cdp.on('Fetch.requestPaused', ({ requestId, request }) => {
      const action = permitted(request.url, serverPort)
        ? cdp.send('Fetch.continueRequest', { requestId })
        : cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });

      void action.catch(() => undefined);
    });

    await cdp.send('Fetch.enable', { patterns: [{ urlPattern, requestStage: 'Request' }] });
    await context.routeWebSocket((url) => destinationPort(url) === serverPort,
      (socket) => socket.close().catch(() => undefined));
  }

  await context.route('**/*', async (route) => {
    let allowed = false;

    try {
      allowed = permitted(route.request().url(), serverPort) && route.request().frame().page() === page;
    } catch {
      allowed = false;
    }

    await (allowed ? route.continue() : route.abort()).catch(() => undefined);
  });
}

/**
 * Для вкладки выделяется отдельный контекст, ссылки на DOM хранятся в isolated world.
 * Навигация обнуляет ссылки на элементы прежнего документа.
 */
export async function createChromiumPage(
  context: BrowserContext,
  hooks: PageHooks,
  serverPort: number,
) {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const emulation = createBrowserEmulation(context, page, hooks, viewport);
  const requests = createBrowserRequests(page, hooks.allowed);
  const logs: { level: string; text: string }[] = [];
  let check: Check | null = null;

  const protocol = createBrowserProtocol({
    allowed: hooks.allowed,
    epoch: hooks.epoch,
    /**
     * Перед очередным эффектом подтверждаем актуальную команду. При сбросе
     * разрешено только освобождение ссылки в старом изолированном мире.
     */
    async send(method, params) {
      if (method !== 'Runtime.releaseObject') {
        if (!check) {
          throw new Error('access_revoked');
        }

        const epoch = hooks.epoch();

        await check();

        if (epoch !== hooks.epoch()) {
          throw new Error('stale_page');
        }
      }

      return cdp.send(method, params as Parameters<CDPSession['send']>[1]);
    },
  });

  /**
   * Сброс продолжает работать и после отзыва доступа. Все последующие
   * снимки и ввод ждут возврата обычных условий работы страницы.
   */
  function resetDocument(): void {
    protocol.reset();
    logs.length = 0;
    emulation.reset();
  }

  page.on('close', hooks.closed);
  page.on('crash', hooks.closed);
  context.on('page', (extra) => {
    if (extra !== page) {
      void extra.close().catch(() => undefined);
    }
  });
  page.on('console', (message) => {
    if (hooks.allowed()) {
      logs.push({
        level: message.type(),
        text: message.text().slice(0, 2000),
      });

      if (logs.length > 100) {
        logs.shift();
      }
    }
  });
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) {
      resetDocument();
      hooks.navigated(frame.url());
      requests.navigated(frame.url());
    }
  });

  await restrictNetwork(context, page, cdp, serverPort);

  return {
    reset() {
      requests.clear();
      resetDocument();
    },
    /**
     * DOMContentLoaded достаточно для первого наблюдения. Долгие соединения
     * и фоновые запросы приложения не удерживают команду открытия.
     */
    async navigate(url: string) {
      if (!permitted(url, serverPort)) {
        throw new Error('browser_origin_forbidden');
      }

      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 10000 });
      } catch {
        throw new Error('browser_load_failed');
      }

      await emulation.ready();
    },
    async capture() {
      await emulation.ready();

      return capture(cdp);
    },
    human: (input: HumanInput, width: number, height: number) => humanInput(page, input, width, height),
    /**
     * Брокер выдаёт одну команду на вкладку. Для каждого обращения к CDP
     * сохраняем проверку именно этой команды до завершения последнего эффекта.
     */
    async agent(input: BrowserAction, guard: Check) {
      await emulation.ready();
      await guard();
      check = guard;

      try {
        switch (input.action) {
          case 'snapshot':
            return {
              ok: true,
              ...await protocol.snapshot(),
              ...emulation.state(),
            };
          case 'screenshot': {
            const { data } = input.ref
              ? await protocol.markedScreenshot(input.pageEpoch!, input.ref, () => capture(cdp))
              : await capture(cdp);

            return {
              format: 'grigdesk-work-content-v1',
              content: [{
                type: 'image',
                mimeType: 'image/jpeg',
                data,
              }],
            };
          }
          case 'console':
            return {
              ok: true,
              console: logs.slice(),
              untrusted: true,
            };
          case 'requests':
            if (input.start && input.pageEpoch !== hooks.epoch()) {
              throw new Error('stale_page');
            }

            return requests.read(input.start);
          case 'resize':
          case 'network':
          case 'visibility':
            return await emulation.apply(input, guard);
          case 'click':
          case 'fill':
          case 'hover':
          case 'enter':
          case 'upload':
          case 'scroll':
            if (input.pageEpoch !== hooks.epoch()) {
              throw new Error('stale_page');
            }

            return await protocol.act({
              action: input.action,
              ref: input.ref ?? '',
              text: input.text,
              deltaY: input.deltaY,
            });
          default:
            throw new Error('browser_action_invalid');
        }
      } catch (error) {
        if (error instanceof Error && ['stale_element', 'invalid_fill'].includes(error.message)) {
          return { ok: false, error: error.message };
        }

        throw error;
      } finally {
        check = null;
      }
    },
  };
}
