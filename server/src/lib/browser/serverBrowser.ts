import type {
  BrowserTarget, ServerBrowserStatus, ServerTabCommand,
} from '../../../../shared/browser/serverBrowserContracts.ts';

import type { createBrowserAccess } from './browserAccess.ts';
import type { createBrowserBroker } from './browserBroker.ts';
import type { createBrowserOwners } from './browserOwners.ts';
import type { createBrowserRouting } from './browserRouting.ts';
import { chromiumExecutable } from './serverChromium.ts';
import { createServerWorkspace } from './serverWorkspace.ts';
import type { ServerWorkspace } from './serverWorkspace.ts';

interface Options {
  port: number;
  routing: ReturnType<typeof createBrowserRouting>;
  broker: ReturnType<typeof createBrowserBroker>;
  access: ReturnType<typeof createBrowserAccess>;
  owners: ReturnType<typeof createBrowserOwners>;
}

/**
 * Только явный выбор человека переносит исполнение на сервер. Установленный
 * клиент Electron не может забрать такой режим при переподключении.
 */
export function createServerBrowser(options: Options) {
  const { routing, broker, owners, access } = options;
  let workspace: ServerWorkspace | null = null;
  let stopped = false;

  /**
   * Смена поколения очереди и очистка выдач синхронны. Старый Chromium
   * завершается после снятия полномочий, без блокировки новых чтений.
   */
  function switchTo(enabled: boolean) {
    const old = workspace;

    workspace = enabled ? createServerWorkspace({
      port: options.port,
      access,
      exists: owners.exists,
    }) : null;

    broker.setLocal(workspace?.execute ?? null);
    access.clear();

    return old?.close();
  }

  function active(): ServerWorkspace {
    if (!workspace || stopped || routing.target() !== 'server') {
      throw new Error('browser_unavailable');
    }

    return workspace;
  }

  if (routing.target() === 'server') {
    switchTo(true);
  }

  return {
    enabled: () => workspace !== null,
    /**
     * Проверка ожидаемого режима после асинхронного поиска исполняемого
     * файла не позволяет старому окну перезаписать свежий выбор человека.
     * Стандартные порты веба не поддерживаются: фильтр закрывает порт API
     * для всех сайтов, включая внешние.
     */
    async configure(enabled: boolean, previous: BrowserTarget) {
      if (enabled) {
        if (options.port === 80 || options.port === 443) {
          throw new Error('browser_port_unsupported');
        }

        await chromiumExecutable();
      }

      if (stopped || routing.target() !== previous || enabled === (workspace !== null)) {
        throw new Error('browser_host_conflict');
      }

      routing.set(enabled ? 'server' : 'legacy');
      await switchTo(enabled);

      return { target: routing.target() };
    },
    /**
     * Пока идёт проверка владельцев, человек мог переключить режим.
     * Результат снятого поколения не публикуется даже при быстром возврате.
     */
    async status(): Promise<ServerBrowserStatus> {
      const current = workspace;
      const tabs = current ? await current.list() : [];

      return { target: routing.target(), tabs: workspace === current ? tabs : [] };
    },
    control: (command: ServerTabCommand) => active().control(command),
    /**
     * Имя чата из окна только выбирает запись. Полный scope подтверждается
     * на сервере и остаётся привязанным к тому же экземпляру браузера.
     */
    async prepare(chatId: string, url: string) {
      const current = active();
      const owner = await owners.chat(chatId);

      if (current !== workspace) {
        throw new Error('browser_unavailable');
      }

      return current.prepare(owner, url);
    },
    close() {
      stopped = true;

      return workspace?.close();
    },
  };
}

export type ServerBrowser = ReturnType<typeof createServerBrowser>;
