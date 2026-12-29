// Этот файл запускается только как PID 1 одноразового Linux-контейнера.
// Ни доступа к Docker, ни файлов хоста с полномочиями движка у него нет.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { createInterface } from 'node:readline';

const NODE = '/usr/local/bin/node';
const SOCKET = '/tmp/grigdesk-work.sock';
const MAX_BYTES = 8 * 1024 * 1024;

/**
 * Docker Desktop не обязан сразу передать EOF при аварии клиента. Удерживаем
 * контейнер только при живом канале хоста, независимо от длительности команды.
 */
function hostInput(handle: (line: string) => void) {
  const input = createInterface({ input: process.stdin });
  const watchdog = setTimeout(() => process.exit(125), 6000);

  input.on('line', (line) => {
    watchdog.refresh();

    if (line) {
      handle(line);
    }
  });
  input.once('close', () => clearTimeout(watchdog));

  return input;
}

/**
 * На остановке PID 1 ядро завершает всё пространство процессов.
 * Перед штатным выходом успеваем передать последний кадр ACP на хост.
 */
function finish(code: number | null) {
  process.stdout.write('', () => process.exit(code ?? 1));
  setTimeout(() => process.exit(125), 1000).unref();
}

/**
 * Команда приходит только по stdin, Docker не сохраняет её в argv контейнера.
 * Обрыв родительского канала и внутренний таймер завершают всех потомков.
 */
function command() {
  let started = false;

  const lines = hostInput((line) => {
    if (started) {
      process.exit(125);
    }

    started = true;

    const { argv, timeout } = JSON.parse(line);

    if (!Array.isArray(argv) || argv.some((arg) => typeof arg !== 'string')
      || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 7_200_000) {
      process.exit(125);
    }

    setTimeout(() => process.exit(124), timeout);

    const child = spawn('/bin/bash', argv, { stdio: ['ignore', 'inherit', 'inherit'] });

    child.once('error', () => process.exit(126));
    child.once('exit', finish);
  });

  lines.once('close', () => process.exit(125));
}

/**
 * Локальный рабочий MCP соединяется только с этим Unix-сокетом. Имена
 * обратных запросов отделены от числовых id обычного потока ACP.
 */
function relay(socket: Socket, pending: Map<string, Socket>) {
  const id = 'work-' + randomUUID();
  let input = '';

  socket.setEncoding('utf8');
  socket.on('error', () => socket.destroy());
  socket.once('close', () => pending.delete(id));
  socket.on('data', (chunk) => {
    input += chunk;

    if (input.length > MAX_BYTES) {
      socket.destroy();
    }
  });
  socket.once('end', () => {
    if (socket.destroyed || pending.size >= 16) {
      socket.destroy();

      return;
    }

    try {
      const params = JSON.parse(input);

      pending.set(id, socket);
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        method: 'grigdesk/minimax/work',
        id,
        params,
      }) + '\n');
    } catch {
      socket.destroy();
    }
  });
}

/**
 * Stdout агента и ответы рабочего моста идут строго целыми JSON-строками.
 * Новые TCP-порты и общий с хостом каталог для сообщений не требуются.
 */
async function agent(probe: boolean) {
  const pending = new Map<string, Socket>();

  if (!probe) {
    const server = createServer({ allowHalfOpen: true }, (socket) => relay(socket, pending));

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(SOCKET, resolve);
    });
  }

  mkdirSync('/tmp/workspace', { mode: 0o700 });

  const child = spawn(NODE, ['/opt/grigdesk/mcode/cli.js', 'acp'], {
    cwd: '/tmp/workspace',
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const output = createInterface({ input: child.stdout });

  child.on('error', () => process.exit(126));
  child.stdin.on('error', () => process.exit(125));
  output.on('line', (line) => process.stdout.write(line + '\n'));

  const input = hostInput((line) => {
    const frame = JSON.parse(line);
    const socket = pending.get(frame.id);

    if (socket && !frame.method) {
      pending.delete(frame.id);

      const response = frame.error ? { error: 'Ошибка инструмента этапа' } : { result: frame.result };

      socket.end(JSON.stringify(response) + '\n');
    } else {
      child.stdin.write(line + '\n');
    }
  });

  input.once('close', () => {
    child.stdin.end();
    setTimeout(() => process.exit(125), probe ? 1200 : 5000).unref();
  });
  child.once('close', finish);
}

if (process.platform !== 'linux' || process.pid !== 1) {
  process.exit(125);
}

process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(143));
process.stdout.on('error', () => process.exit(125));
mkdirSync('/tmp/home', { mode: 0o700 });

switch (process.argv[2]) {
  case 'command':
    command();
    break;
  case 'probe':
  case 'agent':
    await agent(process.argv[2] === 'probe');
    break;
  default:
    process.exit(125);
}
