import path from 'node:path';
import { Buffer } from 'node:buffer';

import { BROWSER_DESCRIPTOR } from '../../../../shared/browser/browserTool.ts';
import { parseBrowserAction } from '../../../../shared/browser/browserActions.ts';
import { browserErrorCode, browserToolResult, type BrowserImage } from './browserResult.ts';
import { browserMailboxRequest, readBrowserReady } from './browserMailbox.ts';
import type { MailboxContext } from './browserMailbox.ts';
import { factoryBrowserReady } from './factoryBrowserCapability.ts';

type RequestPort = (options: {
  context: MailboxContext;
  input: unknown;
  signal?: AbortSignal;
}) => Promise<unknown>;

interface McpText {
  type: 'text';
  text: string;
}

export interface FactoryBrowserMcpResult {
  content: (BrowserImage | McpText)[];
  structuredContent: Record<string, unknown>;
  isError?: boolean;
}

/**
 * Browser identity строит MCP host, не аргументы tools/call.
 * Неполный transport просто не публикует capability, сохраняя обычные status tools.
 */
function browserContext(env: NodeJS.ProcessEnv): MailboxContext | null {
  if (!factoryBrowserReady(env)) {
    return null;
  }

  const stateDir = env.FACTORY_STATE || env.STATE_DIR || '';
  const task = env.FACTORY_RUN_TASK || '';
  const stage = env.FACTORY_RUN_STAGE || '';
  const runId = env.FACTORY_RUN_ID || '';
  const epoch = env.FACTORY_RUN_EPOCH || '';

  if (!path.isAbsolute(stateDir) || stateDir.includes('\0')
    || !/^[1-9][0-9]{0,18}$/u.test(task) || !/^[A-Z][A-Z0-9_]*$/u.test(stage)
    || !/^[A-Za-z0-9._-]{1,160}$/u.test(runId) || !/^[1-9][0-9]*$/u.test(epoch)
    || env.FACTORY_STATUS_MODE !== 'request') {
    return null;
  }

  const expected = path.join(stateDir, 'logs', 'runs', `t${task}`, stage, runId, 'control-requests');

  if (env.FACTORY_STATUS_REQUEST_DIR !== expected) {
    return null;
  }

  return {
    stateDir,
    task,
    stage,
    runId,
    epoch,
    nonce: env.FACTORY_BROWSER_NONCE!
  };
}

/**
 * Стабильный код ошибки выбирается из закрытого публичного набора.
 * Текст исключения с nonce, путём или stack не пересылается модели.
 */
function failure(error: string): FactoryBrowserMcpResult {
  const result = { ok: false, error };

  return {
    content: [{ type: 'text', text: JSON.stringify(result) }],
    structuredContent: result,
    isError: true,
  };
}

/**
 * JPEG передаётся стандартным MCP image block, а не строкой внутри text payload.
 * Остальные ответы имеют только bounded публичные поля и явную недоверенность сайта.
 */
function response(value: unknown, action: string): FactoryBrowserMcpResult {
  const result = browserToolResult(value, action);

  if (result.ok === false) {
    return failure(result.error);
  }

  if (result.format) {
    return {
      content: result.content,
      structuredContent: { ok: true, untrusted: true },
    };
  }

  const clean = { ...result, untrusted: true };
  const text = JSON.stringify(clean);

  if (Buffer.byteLength(text, 'utf8') > 256 * 1024) {
    throw new Error('browser_result_invalid');
  }

  return {
    content: [{ type: 'text', text }],
    structuredContent: clean,
  };
}

/**
 * Один host-owned MCP закрыто держит контекст своего запуска и per-run mailbox key.
 * Внешний descriptor и runtime parser оба запрещают подстановку owner/task/project.
 */
export function createFactoryBrowserMcp(env: NodeJS.ProcessEnv, deps: {
  request?: RequestPort;
  ready?: (context: MailboxContext) => Promise<void>;
} = {}) {
  const context = browserContext(env);
  const request = deps.request ?? browserMailboxRequest;
  const ready = deps.ready ?? readBrowserReady;

  return {
    descriptors: context ? [structuredClone(BROWSER_DESCRIPTOR)] : [],
    /**
     * Вызов требует своего host context, строгого action parser и проверенного ready.
     * Неизвестный исход не повторяет mailbox запрос и не включает другой браузер.
     */
    async invoke(input: unknown, signal?: AbortSignal): Promise<FactoryBrowserMcpResult> {
      if (!context) {
        return failure('browser_unavailable');
      }

      try {
        const parsed = parseBrowserAction(input);

        // Разрешение этапа не заменяет проверку живого relay перед каждой командой.
        await ready(context);

        const result = await request({
          context,
          input: parsed,
          signal
        });

        return response(result, parsed.action);
      } catch (error) {
        return failure(browserErrorCode(error));
      }
    },
  };
}
