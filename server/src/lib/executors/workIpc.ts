import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { isRecord } from '../../../../shared/lib/objects.ts';
import { helperCommand } from '../runtimePaths.ts';

// Реестр рабочих tools, который обслуживает этот IPC.
export interface WorkToolsPort {
  descriptors: unknown;
  invoke: (name: string, input: Record<string, unknown>) => Promise<unknown>;
}

// Выданный MCP-серверу приватный канал и его команда запуска.
export interface WorkIpc {
  socketPath: string;
  nonce: string;
  mcpServer: { command: string; args: string[]; env: Array<{ name: string; value: string }> };
  close: () => Promise<void>;
}

/**
 * Локальный сокет и мост из контейнера обслуживают один контракт. Случайный
 * ключ выдаётся одному запуску, а проверку эффекта выполняет его workTools.
 */
export async function dispatchWorkRequest(workTools: WorkToolsPort, nonce: string, request: unknown) {
  if (!isRecord(request) || request.nonce !== nonce) {
    throw new Error('work IPC nonce не совпал');
  }
  if (request.type === 'descriptors') {
    return workTools.descriptors;
  }
  if (typeof request.name !== 'string' || request.input != null && !isRecord(request.input)) {
    throw new Error('Неверные параметры рабочего инструмента');
  }

  return workTools.invoke(request.name, request.input ?? {});
}

/**
 * У длинного TMPDIR на macOS адрес Unix-сокета может превысить предел ядра.
 * В Windows используется непредсказуемое имя канала, отдельное от ключа запроса.
 */
async function ipcAddress(root?: string) {
  if (process.platform === 'win32') {
    return { dir: null, socketPath: '\\\\.\\pipe\\grigdesk-work-' + randomUUID() };
  }

  const tmp = os.tmpdir();
  const length = Buffer.byteLength(path.join(tmp, 'grigdesk-work-XXXXXX', 'work.sock'));
  const base = root ?? (length < 104 ? tmp : await fs.realpath('/tmp'));
  const dir = await fs.mkdtemp(path.join(base, 'grigdesk-work-'));

  return { dir, socketPath: path.join(dir, 'work.sock') };
}

/**
 * Приватный канал привязывает MCP-процесс к конкретному server-owned workTools.
 * Обрыв одного клиента закрывает его сокет и не прерывает сервер или начатый инструмент.
 */
export async function createWorkIpc({ workTools, root }: {
  workTools: WorkToolsPort;
  root?: string;
}): Promise<WorkIpc> {
  const { dir, socketPath } = await ipcAddress(root);
  const nonce = randomUUID();
  const sockets = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    let input = '';
    let received = false;

    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.setEncoding('utf8');
    // EPIPE приходит асинхронным событием, вне try/catch обработки запроса.
    // Обработчик остаётся до закрытия сокета, включая передачу большого ответа.
    socket.on('error', () => {
      socket.destroy();
    });
    // У Windows named pipe нет независимого закрытия записи. Принимаем один
    // JSON до LF. Старые Unix-помощники также могут завершать его через EOF.
    const respond = async () => {
      if (received) {
        return;
      }

      received = true;

      let output: string;

      try {
        const result = await dispatchWorkRequest(workTools, nonce, JSON.parse(input.trim()));

        output = JSON.stringify({ result });
      } catch (error) {
        output = JSON.stringify({
          error: String((error as { message?: unknown } | null)?.message || error),
        });
      }

      if (socket.destroyed || !socket.writable) {
        return;
      }

      socket.end(`${output}\n`);
    };

    socket.on('data', (chunk) => {
      if (received) {
        return;
      }

      input += chunk;

      if (input.length > 8 * 1024 * 1024) {
        received = true;
        socket.destroy();
      } else if (chunk.includes('\n')) {
        void respond();
      }
    });
    socket.once('end', respond);
  });

  const mcp = helperCommand('work-mcp', ['--socket', socketPath, '--nonce', nonce]);

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, () => resolve());
    });

    if (dir) {
      await fs.chmod(socketPath, 0o600);
    }
  } catch (error) {
    server.close();

    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }

    throw error;
  }

  return {
    socketPath,
    nonce,
    mcpServer: {
      command: mcp.command,
      args: mcp.args,
      // ACP V1 требует поле даже при пустом наследуемом окружении.
      env: [],
    },
    async close() {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());

        for (const socket of sockets) {
          socket.destroy();
        }
      });

      if (dir) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    },
  };
}

export default createWorkIpc;
