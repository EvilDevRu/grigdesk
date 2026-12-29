import { spawn } from 'node:child_process';
import { realpath } from 'node:fs/promises';

import { createAcpClient } from '../acp/client.ts';
import { factoryBrowserChildEnv } from '../browser/factoryBrowserEnvironment.ts';
import { createWorkIpc, dispatchWorkRequest, type WorkToolsPort } from '../executors/workIpc.ts';
import { factoryStatusEnvironment } from '../factoryProviderRunner.ts';
import { helperCommand } from '../runtimePaths.ts';
import { BROWSER_DESCRIPTOR } from '../../../../shared/browser/browserTool.ts';
import { recordOrEmpty as record } from '../../../../shared/lib/objects.ts';

/**
 * Статусный helper и браузерный nonce остаются на хосте с выданной движком identity.
 * Песочница получает приватный рабочий IPC с фактически объявленными инструментами.
 */
export async function createFactoryStatusIpc(
  env: NodeJS.ProcessEnv,
  wrap?: (status: WorkToolsPort) => WorkToolsPort,
) {
  const command = helperCommand('factory-status-mcp', []);
  const statusEnv = Object.fromEntries(factoryStatusEnvironment(env).map(({ name, value }) => [name, value]));
  const child = spawn(command.command, command.args, {
    env: {
      PATH: env.PATH,
      LANG: env.LANG,
      ...factoryBrowserChildEnv(statusEnv, env, true),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const closed = new Promise<void>((resolve) => {
    child.once('close', () => resolve());
    child.once('error', () => resolve());
  });
  const client = createAcpClient(child, { requestTimeoutMs: 30000 });

  // stderr helper-а не становится потоком API-секретов и не блокирует pipe.
  child.stderr.resume();

  try {
    await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'GrigDesk', version: '1' },
    });
    client.notify('notifications/initialized', {});

    const listed = record(await client.request('tools/list', {})).tools;
    const descriptors = Array.isArray(listed) ? listed : [];
    const browser = descriptors.some((tool) => record(tool).name === BROWSER_DESCRIPTOR.name);
    const status: WorkToolsPort = {
      descriptors,
      /**
       * Снимок остаётся image block рабочего MCP. Остальные ответы браузера
       * сохраняют проверенные публичные поля, включая код отказа.
       */
      async invoke(name, input) {
        const result = record(await client.request('tools/call', { name, arguments: input }));

        if (name === BROWSER_DESCRIPTOR.name) {
          if (input.action === 'screenshot' && result.isError !== true) {
            return {
              format: 'grigdesk-work-content-v1',
              content: result.content,
            };
          }

          return result.structuredContent;
        }

        if (result.isError) {
          throw new Error('Factory: статусный MCP отклонил запрос');
        }

        return result;
      },
    };
    const workTools = wrap ? wrap(status) : status;
    const ipc = await createWorkIpc({
      // У Unix socket предел адреса. Каталог запуска этапа может быть длиннее.
      root: process.platform === 'win32' ? undefined : await realpath('/tmp'),
      workTools,
    });

    return {
      socketPath: ipc.socketPath,
      nonce: ipc.nonce,
      relay: (request: unknown) => dispatchWorkRequest(workTools, ipc.nonce, request),
      mcpServer: { name: 'factory-status', ...ipc.mcpServer },
      browser,
      /**
       * IPC закрывается после остановки CLI, затем завершается только свой helper.
       * Статусный процесс не переживает завершившийся или отменённый ход.
       */
      async close() {
        await ipc.close();
        client.close();
        child.stdin.end();
        child.kill('SIGTERM');
        await closed;
      },
    };
  } catch (error) {
    client.close();
    child.kill('SIGKILL');
    await closed;

    throw error;
  }
}
