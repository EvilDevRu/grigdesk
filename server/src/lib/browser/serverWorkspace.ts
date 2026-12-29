import { randomUUID } from 'node:crypto';

import type { BrowserContext } from 'playwright-core';

import { browserUrl } from '../../../../shared/browser/browserContract.ts';
import { createBrowserTabs } from './browserTabs.ts';
import type { BrowserTab } from './browserTabs.ts';
import type {
  ServerTabCommand, ServerTabFrame, ServerTabInfo,
} from '../../../../shared/browser/serverBrowserContracts.ts';

import type { createBrowserAccess } from './browserAccess.ts';
import type { BrowserHandler } from './browserBroker.ts';
import { createChromiumPage, createChromiumPool } from './serverChromium.ts';

type Page = Awaited<ReturnType<typeof createChromiumPage>>;

interface Entry {
  check?: () => Promise<void>;
  context?: BrowserContext;
  page?: Page;
  reading: boolean;
  typing: boolean;
  frame?: {
    id: string;
    width: number;
    height: number;
  };
}

interface WorkspaceOptions {
  port: number;
  access: ReturnType<typeof createBrowserAccess>;
  exists(owner: string): Promise<boolean>;
  pool?: ReturnType<typeof createChromiumPool>;
}

/**
 * Агент получает полный адрес своей вкладки. Для панели отдаём только
 * источник без параметров, идентификатор чата или задачи и состояние управления.
 */
function describe(tab: BrowserTab): ServerTabInfo {
  const [kind, , key] = JSON.parse(tab.owner) as [ServerTabInfo['kind'], unknown, string, unknown];

  return {
    tabId: tab.id,
    kind,
    key,
    origin: new URL(tab.url).origin,
    pageEpoch: tab.pageEpoch,
    grantEpoch: tab.grantEpoch,
    paused: tab.paused,
    busy: tab.agentWorking,
  };
}

function grant(tab: BrowserTab) {
  return {
    tabId: tab.id,
    url: tab.url,
    pageEpoch: tab.pageEpoch,
    grantEpoch: tab.grantEpoch,
  };
}

/**
 * Вкладки живут до закрытия страницы или остановки сервера.
 * Создание пула и чтение списка не запускают Chromium.
 */
export function createServerWorkspace(options: WorkspaceOptions) {
  let closed = false;
  const pool = options.pool ?? createChromiumPool();
  const entries = new Map<string, Entry>();
  const tabs = createBrowserTabs({
    id: randomUUID,
    create: createView,
    changed: options.access.tabChanged,
  });

  /**
   * Брокер и Qt ждут ответ 15 секунд. Если сам движок завис, отзываем
   * вкладку раньше и освобождаем очередь без повтора возможного ввода.
   */
  async function bounded<T>(id: string, operation: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('outcome_unknown'));

        if (entries.has(id)) {
          tabs.close(id);
        }
      }, 12000);

      timer.unref();
    });

    try {
      return await Promise.race([operation, timeout]);
    } finally {
      clearTimeout(timer!);
    }
  }

  /**
   * Старый процесс или незавершённое создание страницы не может оживить
   * закрытую вкладку. Владелец и доказательство перепроверяются перед переходом.
   */
  function createView(id: string, owner: string) {
    const entry: Entry = { reading: false, typing: false };
    const alive = () => entries.get(id) === entry;
    const closed = () => {
      if (alive()) {
        tabs.close(id);
      }
    };

    entries.set(id, entry);

    /**
     * Появление контекста после закрытия вкладки возможно при холодном
     * старте Chromium. В этом случае сайт вообще не открываем.
     */
    async function navigate(url: string) {
      const context = await pool.acquire();

      if (!alive()) {
        await context.close();

        throw new Error('browser_tab_missing');
      }

      entry.context = context;
      entry.page = await createChromiumPage(context, {
        closed,
        epoch: () => tabs.get(id).pageEpoch,
        allowed: () => alive() && tabs.allowed(id, owner, tabs.get(id).grantEpoch),
        /**
         * Меняем эпоху также при навигации внутри документа. При уходе
         * с HTTP(S) закрываем страницу вместе с контекстом.
         */
        navigated(next) {
          if (!alive()) {
            return;
          }

          try {
            entry.frame = undefined;
            tabs.navigated(id, browserUrl(next));
          } catch {
            closed();
          }
        },
      }, options.port);

      await entry.check!();

      if (!alive()) {
        throw new Error('browser_tab_missing');
      }

      await entry.page.navigate(url);
      entry.check = undefined;
    }

    return {
      navigate: (url: string) => bounded(id, navigate(url)),
      destroy() {
        entries.delete(id);
        void entry.context?.close().catch(() => undefined);
      },
    };
  }

  /**
   * Новый open не снимает ручную паузу с ранее открытой вкладки. Вкладку
   * с перенаправлением на чужой origin может заново выдать только человек.
   */
  async function open(owner: string, url: string, check: () => Promise<void>, manual = false) {
    if (closed) {
      throw new Error('browser_unavailable');
    }

    // Фильтр закрывает порт API для всех сайтов. На стандартных
    // портах HTTP(S) это помешало бы открыть и обычную страницу.
    if (options.port === 80 || options.port === 443) {
      throw new Error('browser_port_unsupported');
    }

    let created: string | undefined;

    try {
      const tab = await tabs.open(url, owner, {
        manual,
        created(id) {
          created = id;
          entries.get(id)!.check = check;
        },
      });

      await check();

      const current = tabs.get(tab.id);

      if (!manual && !tabs.allowed(tab.id, owner, tab.grantEpoch)) {
        return { ok: false, error: 'access_revoked' };
      }

      const result = grant(current);

      // Выдача возникает вместе с новой вкладкой. Повторный open сохраняет её,
      // запоздалый ответ из очереди не может восстановить доступ после паузы.
      if (created && !manual) {
        options.access.commitGrant(owner, result);
      }

      return { ok: true, ...result };
    } catch (error) {
      if (created && entries.has(created)) {
        tabs.close(created);
      }

      throw error;
    }
  }

  /**
   * Реестр доступа проверяет scope и grant до очереди и после ответа.
   * Здесь перед каждым эффектом дополнительно сверяем живую страницу и origin.
   */
  const execute: BrowserHandler = async (owner, input, epoch, check) => {
    if (input.action === 'list') {
      const visible = tabs.list().filter((tab) => tabs.allowed(tab.id, owner, tab.grantEpoch));

      return { ok: true, tabs: visible.map(grant) };
    }

    if (input.action === 'open') {
      return open(owner, input.url!, check);
    }

    const id = input.tabId!;
    const entry = entries.get(id);
    const guard = async () => {
      await check();

      if (!tabs.allowed(id, owner, epoch)) {
        throw new Error('access_revoked');
      }
    };

    if (!entry?.page) {
      throw new Error('browser_tab_missing');
    }

    await guard();

    if (input.action === 'close') {
      tabs.close(id);

      return { ok: true };
    }

    const release = tabs.use(id, true);

    try {
      if (input.action === 'snapshot') {
        tabs.observe(id);
      }

      return await bounded(id, entry.page.agent(input, guard));
    } finally {
      release();
    }
  };

  /**
   * Снимки не публикуются в общем потоке. Право ввода привязано к одному
   * показанному кадру и теряется при любом изменении страницы или полномочий.
   */
  async function frame(tab: BrowserTab, entry: Entry, page: Page): Promise<ServerTabFrame> {
    if (entry.reading || entry.typing) {
      throw new Error('browser_tab_busy');
    }

    entry.reading = true;

    const release = tabs.use(tab.id);

    try {
      const { data, width, height } = await bounded(tab.id, page.capture());
      const exists = await options.exists(tab.owner);
      const current = tabs.get(tab.id);

      if (!exists || tab.grantEpoch !== current.grantEpoch || tab.pageEpoch !== current.pageEpoch) {
        throw new Error('browser_frame_stale');
      }

      const frameId = randomUUID();

      entry.frame = {
        id: frameId,
        width,
        height,
      };

      return {
        tab: describe(current),
        frameId,
        data,
      };
    } finally {
      entry.reading = false;
      release();
    }
  }

  /**
   * Перехват не ждёт конца агентской операции. Только после её завершения
   * выдаём право ручного ввода. Продолжение всегда создаёт новую эпоху.
   */
  async function control(input: ServerTabCommand) {
    const id = input.tabId;
    const entry = entries.get(id);
    const owner = tabs.get(id).owner;

    if (!entry?.page || !await options.exists(owner)) {
      throw new Error('browser_tab_missing');
    }

    const tab = tabs.get(id);

    if (input.action === 'frame') {
      return frame(tab, entry, entry.page);
    }

    if ('grantEpoch' in input) {
      if (tab.grantEpoch !== input.grantEpoch || tab.pageEpoch !== input.pageEpoch) {
        throw new Error('browser_frame_stale');
      }

      entry.frame = undefined;

      if (input.action === 'close') {
        tabs.close(id, 'revoked');

        return { closed: true };
      }

      if (input.action === 'pause' && !tab.paused) {
        tabs.pause(id);
      } else if (input.action === 'resume' && tab.paused && !tab.agentWorking && !entry.typing) {
        tabs.grant(id);
        options.access.commitGrant(owner, grant(tabs.get(id)));
      } else {
        throw new Error('browser_tab_busy');
      }

      entry.page.reset();
      tabs.observe(id);

      return { tab: describe(tabs.get(id)) };
    }

    const seen = entry.frame;

    if (!tab.paused || tab.agentWorking || entry.typing || entry.reading || !seen
      || seen.id !== input.frameId) {
      throw new Error('browser_frame_stale');
    }

    const release = tabs.use(id);

    entry.typing = true;
    entry.frame = undefined;

    try {
      await bounded(id, entry.page.human(input, seen.width, seen.height));

      return { tab: describe(tabs.get(id)) };
    } finally {
      entry.typing = false;
      release();
    }
  }

  return {
    execute,
    control,
    /**
     * Человек может открыть страницу для уже сохранённого чата с правами
     * чтения. Агент получает доступ лишь после явного нажатия «Передать».
     */
    async prepare(owner: string, url: string) {
      const result = await open(owner, url, async () => {
        if (!await options.exists(owner)) {
          throw new Error('browser_owner_forbidden');
        }
      }, true);

      if (!('tabId' in result)) {
        throw new Error('browser_unavailable');
      }

      return { tab: describe(tabs.get(result.tabId)) };
    },
    /**
     * Отсутствие действующего владельца закрывает его вкладки. Чтение
     * списка не продлевает срок простоя и не передаёт cookies или proof.
     */
    async list() {
      const rows = tabs.list();
      const owners = new Set(rows.map((tab) => tab.owner));

      for (const owner of owners) {
        if (!await options.exists(owner)) {
          for (const tab of rows) {
            if (tab.owner === owner && entries.has(tab.id)) {
              tabs.close(tab.id);
            }
          }
        }
      }

      return rows.filter((tab) => entries.has(tab.id))
        .map((tab) => tabs.get(tab.id)).filter((tab) => !tab.loading).map(describe);
    },
    close() {
      closed = true;
      tabs.dispose();

      return pool.close();
    },
  };
}
