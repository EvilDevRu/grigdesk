import { parseBrowserAction, type BrowserAction } from '../../../../shared/browser/browserActions.ts';
import { browserUrl } from '../../../../shared/browser/browserContract.ts';
import type { BrowserPermit } from './browserBroker.ts';
import type { TabAccessChange } from './browserTabs.ts';

interface Grant {
  owner: string;
  grantEpoch: number;
  pendingCloses: number;
  missing: boolean;
}

interface TabResult {
  tabId: string;
  grantEpoch: number;
  url: string;
}

/**
 * Владение вкладкой хранится на сервере независимо от аргументов модели.
 * Команда запоминает epoch до очереди, поэтому revoke/regrant не оживляет старый click.
 */
export function createBrowserAccess(port: {
  exists(owner: string): Promise<boolean>;
  queue(owner: string, input: BrowserAction, permit: BrowserPermit): Promise<unknown>;
}) {
  let closed = false;
  const grants = new Map<string, Grant>();

  /**
   * Вкладка принадлежит одному владельцу. При новой выдаче меняется сам объект,
   * поэтому прежняя команда не получит доступ даже при совпадении номера эпохи.
   */
  const commit = (owner: string, raw: unknown) => {
    const tab = raw as TabResult;

    if (!tab || !/^[A-Za-z0-9_-]{1,160}$/u.test(tab.tabId)
      || !Number.isSafeInteger(tab.grantEpoch) || tab.grantEpoch < 1) {
      throw new Error('browser_result_invalid');
    }

    browserUrl(tab.url);

    grants.set(tab.tabId, {
      owner,
      grantEpoch: tab.grantEpoch,
      pendingCloses: 0,
      missing: false,
    });
  };

  /**
   * Вкладка могла сменить владельца или эпоху за время последней проверки прав.
   * Устаревший ответ open и строка list не дают новых полномочий.
   */
  const visible = (owner: string, tab: TabResult) => {
    const current = grants.get(tab.tabId);

    return current?.owner === owner && !current.missing && current.grantEpoch === tab.grantEpoch;
  };

  return {
    commitGrant: commit,
    /**
     * Закрытие страницы опережает ответ на команду close. Оставляем запись до
     * подтверждения только для её инициатора. Явный отзыв отменяет и это право.
     */
    tabChanged(id: string, change: TabAccessChange) {
      const grant = grants.get(id);

      if (change === 'closed' && grant && grant.pendingCloses > 0) {
        grant.missing = true;
      } else {
        grants.delete(id);
      }
    },
    close() {
      closed = true;
      grants.clear();
    },
    /**
     * Проверка полномочий относится к одной команде. Очередь вызывает её перед
     * исполнением и каждым действием, включая запрос с доказательством запуска этапа.
     */
    async invoke(owner: string, raw: unknown, options: {
      signal?: AbortSignal;
      authorize?: () => Promise<boolean>;
    } = {}) {
      const input = parseBrowserAction(raw);
      const { tabId } = input;
      const grant = tabId ? grants.get(tabId) : undefined;
      let closing = false;

      /**
       * Пока проверяем владельца и попытку, человек может отозвать доступ.
       * Перед выдачей разрешения перечитываем запись именно этой вкладки.
       */
      const authorize = async () => {
        const exists = await port.exists(owner);
        const proof = !options.authorize || await options.authorize();

        if (closed || !exists || !proof) {
          return false;
        }

        if (!tabId) {
          return true;
        }

        return grant?.owner === owner && grants.get(tabId) === grant && (!grant.missing || closing);
      };

      if (!await authorize()) {
        throw new Error('browser_access_denied');
      }

      if (input.action === 'close' && grant) {
        closing = true;
        grant.pendingCloses += 1;
      }

      let result: unknown;

      try {
        result = await port.queue(owner, input, {
          grantEpoch: grant?.grantEpoch ?? 0,
          authorize,
          signal: options.signal,
        });

        if (!await authorize()) {
          throw new Error('browser_access_denied');
        }
      } finally {
        if (closing && grant && tabId) {
          grant.pendingCloses -= 1;

          if (grant.missing && grant.pendingCloses === 0 && grants.get(tabId) === grant) {
            grants.delete(tabId);
          }
        }
      }

      if (result && typeof result === 'object' && (result as { ok?: boolean }).ok === false) {
        return result;
      }

      if (input.action === 'open' && !visible(owner, result as TabResult)) {
        throw new Error('browser_access_denied');
      }

      if (input.action === 'list') {
        const source = result as { tabs?: TabResult[] };

        return { ok: true, tabs: (source.tabs ?? []).filter((tab) => visible(owner, tab)) };
      }

      return result;
    },
  };
}
