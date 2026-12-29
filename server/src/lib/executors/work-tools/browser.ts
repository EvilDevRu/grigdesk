import { BROWSER_DESCRIPTOR } from '../../../../../shared/browser/browserTool.ts';
import { browserErrorCode, browserToolResult } from '../../browser/browserResult.ts';

interface BrowserOptions {
  browserOwner?: string;
  browserInvoke?: (owner: string, input: unknown) => Promise<unknown>;
}

/**
 * Владелец приходит из чата. Слой доступа разбирает команду до постановки в очередь
 * и отвергает поля владельца, проекта и задачи в аргументах модели.
 */
async function invoke(options: BrowserOptions, raw: Record<string, unknown>) {
  if (!options.browserOwner || !options.browserInvoke) {
    return { ok: false, error: 'browser_unavailable' };
  }

  try {
    const { action } = raw;
    const result = await options.browserInvoke(options.browserOwner, raw);

    return browserToolResult(result, action);
  } catch (error) {
    return { ok: false, error: browserErrorCode(error) };
  }
}

export default {
  descriptor: BROWSER_DESCRIPTOR,
  enabled: (options: BrowserOptions) => Boolean(options.browserOwner && options.browserInvoke),
  invoke,
};
