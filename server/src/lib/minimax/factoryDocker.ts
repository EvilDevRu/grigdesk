import { execFile, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import { helperCommand } from '../runtimePaths.ts';
import type { MinimaxFactoryRoots, MinimaxAgentInput } from './factorySandbox.ts';
import type { MinimaxLaunch } from './launch.ts';

const execute = promisify(execFile);
const IMAGE = 'grigdesk-minimax:1';
const NODE = '/usr/local/bin/node';
const BRIDGE = '/opt/grigdesk/bridge.mts';
const MCP = '/opt/grigdesk/work-mcp.mjs';
const PACKAGE = '/opt/grigdesk/mcode';
const DATA = '/minimax';
export const DOCKER_PROJECT = '/workspace';
export const DOCKER_STATE = '/state';

interface DockerClient {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export interface MinimaxDocker extends DockerClient {
  image: string;
  bridge: string;
  mask: string;
}

/**
 * Сообщение Docker может содержать пути, параметры запуска и ответы демона.
 * В журнал префлайта отдаём только устойчивый код отсутствующей изоляции.
 */
function unavailable() {
  return Object.assign(new Error('Проверьте Docker и локальный образ MiniMax Code.'), {
    code: 'minimax_sandbox_unavailable',
  });
}

/**
 * Устанавливаем только локальный endpoint Docker Desktop или Linux Engine.
 * Не используем поиск в PATH проекта, DOCKER_HOST и выбранный удалённый контекст.
 */
export function minimaxDockerHost(platform: NodeJS.Platform, env: NodeJS.ProcessEnv) {
  switch (platform) {
    case 'win32': {
      const drive = path.win32.parse(env.SystemRoot || 'C:\\Windows').root;
      const programFiles = env.ProgramFiles || path.win32.join(drive, 'Program Files');

      return {
        command: path.win32.join(programFiles, 'Docker', 'Docker', 'resources', 'bin', 'docker.exe'),
        endpoint: 'npipe:////./pipe/docker_engine',
      };
    }
    case 'darwin':
      return {
        command: '/Applications/Docker.app/Contents/Resources/bin/docker',
        endpoint: 'unix:///var/run/docker.sock',
      };
    case 'linux':
      return { command: '/usr/bin/docker', endpoint: 'unix:///var/run/docker.sock' };
    default:
      throw unavailable();
  }
}

/**
 * Административные команды выполняет только хост. Пользовательские аргументы,
 * адрес сервера и данные авторизации не пересекают эту границу.
 */
async function control(client: DockerClient, argv: string[]) {
  const { stdout } = await execute(client.command, [...client.args, ...argv], {
    cwd: client.cwd,
    env: client.env,
    timeout: 8000,
    maxBuffer: 4096,
    windowsHide: true,
  });

  return stdout.trim();
}

/**
 * Фиксируем ID уже установленного образа на всю попытку. Тег больше не
 * используется при запуске команд. Обновлений и загрузок при пробе нет.
 */
export async function resolveMinimaxDocker(env: NodeJS.ProcessEnv, cwd: string) {
  const platform = process.platform;
  const mode = env.GRIGDESK_MINIMAX_SANDBOX || (platform === 'linux' ? 'bubblewrap' : 'docker');

  if (mode === 'bubblewrap' && platform === 'linux') {
    return undefined;
  }
  if (mode !== 'docker') {
    throw unavailable();
  }

  try {
    const { command, endpoint } = minimaxDockerHost(platform, env);
    let local = endpoint;

    if (platform === 'darwin'
      && !await fs.stat('/var/run/docker.sock').then((s) => s.isSocket(), () => false)) {
      if (!env.HOME || !path.isAbsolute(env.HOME)) {
        throw unavailable();
      }

      local = 'unix://' + path.join(env.HOME, '.docker/run/docker.sock');
    }

    const config = path.join(cwd, 'docker');
    const mask = path.join(cwd, 'empty');
    const helper = helperCommand('minimax-container', []).args[0];

    if (!helper || !path.isAbsolute(helper)) {
      throw unavailable();
    }

    await fs.mkdir(config, { mode: 0o700 });
    await fs.writeFile(mask, '', { flag: 'wx', mode: 0o600 });

    const client: DockerClient = {
      command: await fs.realpath(command),
      args: ['--config', config, '--host', local],
      cwd,
      env: {
        HOME: cwd,
        USERPROFILE: cwd,
        SystemRoot: env.SystemRoot,
        TMP: cwd,
        TEMP: cwd,
        TMPDIR: cwd,
      },
    };
    const result = await control(client, [
      'image', 'inspect', '--format', '{{.Os}} {{index .Config.Labels "io.grigdesk.minimax"}} {{.Id}}', IMAGE,
    ]);
    const image = /^linux 1 (sha256:[a-f0-9]{64})$/u.exec(result)?.[1];

    if (!image) {
      throw unavailable();
    }

    return {
      ...client,
      image,
      bridge: await fs.realpath(helper),
      mask,
    };
  } catch {
    throw unavailable();
  }
}

/**
 * Docker разбирает --mount как CSV даже при прямом запуске без shell.
 * Экранируем целое поле пути, чтобы запятая не создала вторую опцию монтирования.
 */
function bind(source: string, destination: string, write = false) {
  if (!path.isAbsolute(source) || /[\r\n\0]/u.test(source + destination)) {
    throw unavailable();
  }

  const field = (value: string) => '"' + value.replaceAll('"', '""') + '"';
  const options = ['type=bind', field('src=' + source), field('dst=' + destination),
    'bind-recursive=disabled'];

  if (!write) {
    options.push('readonly');
  }

  return ['--mount', options.join(',')];
}

/**
 * Клиент docker и контейнер находятся в разных деревьях процессов. Даже при
 * жёстком завершении всего дерева фабрики PID 1 заметит прекращение пустых строк.
 * Они не доходят ни до модели, ни до счётчика активности этапа.
 */
export function watchMinimaxContainer(child: ChildProcess) {
  const input = child.stdin;

  if (!input) {
    throw unavailable();
  }

  const timer = setInterval(() => {
    if (input.writable && !input.writableNeedDrain) {
      input.write('\n');
    }
  }, 1000).unref();
  const stop = () => clearInterval(timer);

  input.on('error', stop);
  input.once('close', stop);
  child.once('close', stop);
}

/**
 * Удаление по --rm и явная остановка могут начаться одновременно. В этом
 * случае демон отвечает об уже начатом удалении, а ls ещё некоторое время видит ID.
 */
async function removeContainer(client: DockerClient, label: string) {
  const list = ['container', 'ls', '-aq', '--no-trunc', '--filter', 'label=' + label];
  const id = await control(client, list);

  if (!id) {
    return;
  }
  if (!/^[a-f0-9]{64}$/u.test(id)) {
    throw unavailable();
  }

  await control(client, ['container', 'rm', '--force', id]).catch(() => undefined);

  for (const wait of [0, 50, 100, 200, 400, 800, 1000]) {
    await delay(wait);

    if (!await control(client, list)) {
      return;
    }
  }

  throw unavailable();
}

/**
 * Каждому процессу выдаём свой контейнер и случайную метку. После остановки
 * клиента проверяем демон и закрываем только оставшийся контейнер этой команды.
 */
function baseDocker(client: MinimaxDocker, network: boolean) {
  const label = 'io.grigdesk.minimax.run=' + randomUUID();
  const uid = process.getuid?.() ?? 0;
  const gid = process.getgid?.() ?? 0;
  const args = [...client.args,
    'run', '--rm', '--init=false', '--interactive', '--pull=never', '--label', label,
    '--network', network ? 'bridge' : 'none', '--read-only', '--log-driver=none',
    '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=256',
    '--user', uid + ':' + gid, '--tmpfs', '/tmp:rw,nosuid,nodev,size=512m,mode=1777',
    '--env', 'HOME=/tmp/home', '--env', 'TMPDIR=/tmp', '--env', 'LANG=C.UTF-8',
    '--entrypoint', NODE, ...bind(client.bridge, BRIDGE),
  ];

  /**
   * Ошибки демона не попадают в ответ инструмента. Неподтверждённое завершение
   * закрывает допуск к инструментам до окончания всей попытки.
   */
  const cleanup = async () => {
    try {
      await removeContainer(client, label);
    } catch {
      throw unavailable();
    }
  };

  return {
    command: client.command,
    args,
    env: client.env,
    cwdReal: client.cwd,
    cleanup,
  };
}

/**
 * Передаём выбранный npm-пакет только на чтение. Нативные модули хоста скрыты,
 * поэтому Node находит Linux-сборки из образа в родительском node_modules.
 */
export async function dockerMinimaxAgent(
  client: MinimaxDocker, input: MinimaxAgentInput, config: string,
): Promise<MinimaxLaunch> {
  const { ipc, bin, home } = input;
  const { cleanup, ...launch } = baseDocker(client, Boolean(ipc));
  const pkg = path.dirname(bin);

  const suffix = path.join('node_modules', '@minimax-ai', 'code');

  if (path.basename(bin) !== 'cli.js' || !pkg.endsWith(path.sep + suffix)) {
    throw unavailable();
  }

  const modules = await fs.lstat(path.join(pkg, 'node_modules')).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error;
    }

    return null;
  });

  if (modules && !modules.isDirectory()) {
    throw unavailable();
  }

  const owner = 'uid=' + (process.getuid?.() ?? 0) + ',gid=' + (process.getgid?.() ?? 0);

  launch.args.push('--tmpfs', DATA + ':rw,nosuid,nodev,size=512m,mode=0700,' + owner,
    ...bind(pkg, PACKAGE), ...bind(config, DATA + '/config.yaml'),
    '--env', 'MINIMAX_DATA_DIR=' + DATA, '--env', 'MCODE_OFFLINE=1');

  if (modules) {
    launch.args.push('--tmpfs', PACKAGE + '/node_modules:ro,nosuid,nodev,noexec,size=1m,mode=0555');
  }

  const container: NonNullable<MinimaxLaunch['container']> = {
    cwd: '/tmp/workspace',
    watch: watchMinimaxContainer,
    cleanup,
  };

  if (ipc) {
    const helper = ipc.mcpServer.args[0];

    if (!helper || !ipc.nonce || !ipc.relay) {
      throw unavailable();
    }

    launch.args.push(...bind(path.join(home, 'auth'), DATA + '/auth', true), ...bind(helper, MCP));
    container.mcpServer = {
      name: 'factory-status',
      command: NODE,
      args: [MCP, '--socket', '/tmp/grigdesk-work.sock', '--nonce', ipc.nonce],
      env: [],
    };
    container.relay = ipc.relay;
  }

  launch.args.push(client.image, BRIDGE, ipc ? 'agent' : 'probe');

  return { ...launch, container };
}

/**
 * Команда видит две корневые папки, без аккаунта, CLI, служебных заявок и сети.
 * Для read-only узла проект остаётся недоступным для записи на уровне ядра.
 */
export async function dockerMinimaxCommand(client: MinimaxDocker, roots: MinimaxFactoryRoots) {
  const launch = baseDocker(client, false);
  const writable = roots.mode === 'workspace-write';
  const { args } = launch;

  args.push(...bind(roots.worktree, DOCKER_PROJECT, writable), ...bind(roots.state, DOCKER_STATE, true),
    '--tmpfs', DOCKER_STATE + '/logs:ro,nosuid,nodev,noexec,size=1m,mode=0555',
    '--env', 'GRIGDESK_WORKTREE=' + DOCKER_PROJECT, '--env', 'STATE_DIR=' + DOCKER_STATE,
    '--env', 'FACTORY_STATE=' + DOCKER_STATE, '--workdir', writable ? DOCKER_PROJECT : DOCKER_STATE);

  for (const entry of await fs.readdir(roots.worktree, { withFileTypes: true })) {
    const file = path.join(roots.worktree, entry.name);
    const target = DOCKER_PROJECT + '/' + entry.name;

    if (entry.name.toLowerCase() === '.git' && writable) {
      if (!entry.isFile() && !entry.isDirectory()) {
        throw unavailable();
      }

      args.push(...bind(file, target));
    }
    if (/^\.env(?:$|\.)/iu.test(entry.name) && entry.isFile()) {
      args.push(...bind(client.mask, target));
    }
  }

  args.push(client.image, BRIDGE, 'command');

  return launch;
}
