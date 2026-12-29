import { BROWSER_TAB_IDLE_TIMEOUT_MS } from '../../../../shared/browser/browserLimits.ts';

export type TabAccessChange = 'revoked' | 'closed';

interface TabView {
  navigate(url: string): Promise<void>;
  destroy(): void;
}

export interface BrowserTab {
  id: string;
  url: string;
  agentWorking: boolean;
  loading: boolean;
  owner: string;
  grantOrigin: string | null;
  grantEpoch: number;
  pageEpoch: number;
  paused: boolean;
}

interface Entry extends Omit<BrowserTab, 'agentWorking'> {
  idleDeadline: number;
  uses: number;
  agentUses: number;
  view: TabView;
}

/**
 * Реестр живёт у исполнителя вкладок, независимо от открытой панели клиента.
 * Права и состояние страницы меняются синхронно. Контекст Chromium остаётся внутри реестра.
 */
export function createBrowserTabs(port: {
  id(): string;
  create(id: string, owner: string): TabView;
  changed?(id: string, change: TabAccessChange): void;
}) {
  const entries = new Map<string, Entry>();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  const required = (id: string): Entry => {
    const tab = entries.get(id);

    if (!tab) {
      throw new Error('browser_tab_missing');
    }

    return tab;
  };
  const publicTab = ({
    view: _view,
    idleDeadline: _idleDeadline, uses: _uses, agentUses, ...tab
  }: Entry): BrowserTab => ({ ...tab, agentWorking: agentUses > 0 });

  /**
   * Все вкладки получают одинаковый срок. Новое обращение может только отодвинуть
   * ближайшее закрытие, поэтому уже поставленный таймер подходит и после него.
   */
  function scheduleCleanup(deadline: number): void {
    if (idleTimer === null) {
      idleTimer = setTimeout(closeIdleTabs, Math.max(1, deadline - Date.now()));
      idleTimer.unref?.();
    }
  }

  /**
   * Пока остались вкладки, таймер сам уточнит ближайший срок при срабатывании.
   * При закрытии последней страницы освобождаем его сразу.
   */
  function cancelIfEmpty(): void {
    if (!entries.size && idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  /**
   * Один проход закрывает все простаивающие вкладки и находит следующий срок.
   * Незавершённое открытие, ввод или чтение кадра удерживает страницу до освобождения.
   */
  function closeIdleTabs(): void {
    const now = Date.now();
    let next = Infinity;

    idleTimer = null;

    for (const tab of entries.values()) {
      if (tab.uses > 0) {
        continue;
      }

      if (tab.idleDeadline <= now) {
        close(tab.id);
      } else {
        next = Math.min(next, tab.idleDeadline);
      }
    }

    if (Number.isFinite(next)) {
      scheduleCleanup(next);
    }
  }

  /**
   * Новый срок начинается только после завершения последней операции.
   * Фоновые переходы и чтение общего списка срок не меняют.
   */
  function touch(tab: Entry): void {
    if (tab.uses === 0) {
      tab.idleDeadline = Date.now() + BROWSER_TAB_IDLE_TIMEOUT_MS;
      scheduleCleanup(tab.idleDeadline);
    }
  }

  /**
   * Сначала удаляем запись, чтобы закрытие контекста не сработало повторно.
   * Реестр доступа синхронно узнаёт об исчезновении страницы.
   */
  function close(id: string, change: TabAccessChange = 'closed'): void {
    const tab = required(id);

    entries.delete(id);
    tab.view.destroy();

    cancelIfEmpty();
    port.changed?.(id, change);
  }

  return {
    list: () => [...entries.values()].map(publicTab),
    get: (id: string) => publicTab(required(id)),
    /**
     * Выполняемая команда удерживает вкладку независимо от срока простоя.
     * После её завершения начинается полный срок; закрытая вкладка не восстанавливается.
     */
    use(id: string, agent = false) {
      const tab = required(id);
      let released = false;

      tab.uses += 1;
      tab.agentUses += Number(agent);

      return () => {
        if (released || entries.get(id) !== tab) {
          return;
        }

        released = true;
        tab.uses -= 1;
        tab.agentUses -= Number(agent);
        touch(tab);
      };
    },
    /**
     * Повторное открытие того же URL тем же агентом сохраняет текущие права.
     * Ручная подготовка всегда создаёт новую страницу на паузе для конкретного чата.
     */
    async open(url: string, owner: string, options: {
      manual?: boolean;
      created?(id: string): void;
    } = {}) {
      const existing = !options.manual
        ? [...entries.values()].find((tab) => tab.url === url && tab.owner === owner) : undefined;

      if (existing) {
        if (existing.paused || existing.grantOrigin !== new URL(url).origin) {
          throw new Error('access_revoked');
        }

        if (existing.loading) {
          throw new Error('browser_tab_busy');
        }

        touch(existing);

        return publicTab(existing);
      }

      const id = port.id();
      const authorized = !options.manual;
      const tab: Entry = {
        id,
        idleDeadline: 0,
        uses: 1,
        agentUses: authorized ? 1 : 0,
        url,
        owner,
        loading: true,
        grantOrigin: authorized ? new URL(url).origin : null,
        grantEpoch: 1,
        pageEpoch: 1,
        paused: !authorized,
        view: port.create(id, owner),
      };

      entries.set(id, tab);
      options.created?.(id);

      try {
        await tab.view.navigate(url);

        if (!entries.has(id)) {
          throw new Error('browser_tab_missing');
        }

        tab.loading = false;
        tab.uses -= 1;
        tab.agentUses -= Number(authorized);
        touch(tab);

        return publicTab(tab);
      } catch (error) {
        if (entries.delete(id)) {
          tab.view.destroy();
        }

        cancelIfEmpty();

        throw error;
      }
    },
    /**
     * Передача разрешена только завершившей навигацию web-странице.
     * Новая эпоха немедленно инвалидирует ранее захваченные команды.
     */
    grant(id: string) {
      const tab = required(id);

      if (tab.loading) {
        throw new Error('browser_navigation_pending');
      }

      tab.grantOrigin = new URL(tab.url).origin;
      tab.paused = false;
      tab.grantEpoch += 1;
      touch(tab);

      return tab.grantEpoch;
    },
    /**
     * Пауза меняется вне очереди исполнения вкладки.
     * Новая эпоха останавливает следующие эффекты прежней команды.
     */
    pause(id: string) {
      const tab = required(id);

      tab.paused = true;
      tab.grantEpoch += 1;
      touch(tab);
      port.changed?.(id, 'revoked');
    },
    allowed(id: string, owner: string, epoch: number) {
      const tab = entries.get(id);

      return Boolean(tab && !tab.paused && !tab.loading && tab.grantEpoch === epoch
        && tab.grantOrigin !== null && tab.grantOrigin === new URL(tab.url).origin
        && tab.owner === owner);
    },
    /**
     * Смена страницы делает прежние ссылки недействительными.
     * При смене origin дальнейшие действия требуют явного разрешения человека.
     */
    navigated(id: string, url: string) {
      const tab = required(id);

      tab.url = url;
      tab.pageEpoch += 1;

      if (tab.grantOrigin !== null && tab.grantOrigin !== new URL(url).origin) {
        tab.grantOrigin = null;
        tab.paused = true;
        tab.grantEpoch += 1;
        port.changed?.(id, 'revoked');
      }
    },
    /**
     * Каждый snapshot получает новую эпоху наблюдения страницы.
     * Ранее выданные refs не используются для следующего наблюдения.
     */
    observe(id: string) {
      const tab = required(id);

      tab.pageEpoch += 1;
    },
    close,
    /**
     * Очистка сначала снимает публичные ссылки на все вкладки.
     * Контекст каждой страницы закрывается ровно один раз.
     */
    dispose() {
      const previous = [...entries.values()];

      entries.clear();
      cancelIfEmpty();

      for (const tab of previous) {
        tab.view.destroy();
        port.changed?.(tab.id, 'revoked');
      }
    },
  };
}
