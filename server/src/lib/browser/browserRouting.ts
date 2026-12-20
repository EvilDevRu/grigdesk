import { isBrowserTarget } from '../../../../shared/browser/serverBrowserContracts.ts';
import type { BrowserTarget } from '../../../../shared/browser/serverBrowserContracts.ts';
import type { PrefsStore } from '../prefsStore.ts';

/**
 * Чат и фабрика видят прежний выбор инструмента. У включённого GrigDesk
 * отдельно различаем окно Electron и явно выбранный серверный процесс.
 */
export function createBrowserRouting(prefs: Pick<PrefsStore, 'read' | 'write'>) {
  const target = (): BrowserTarget => {
    const saved = prefs.read().browserAgentMode;

    return isBrowserTarget(saved) ? saved : 'legacy';
  };

  return {
    target,
    mode(): 'legacy' | 'grigdesk' {
      return target() === 'legacy' ? 'legacy' : 'grigdesk';
    },
    set(mode: BrowserTarget): void {
      prefs.write({ browserAgentMode: mode });
    },
  };
}
