import { execFile, spawn } from 'node:child_process';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';

import { createAcpClient, initializeAcp } from '../acp/client.ts';
import type { WorkIpc } from '../executors/workIpc.ts';
import type { PluginCommandRunner } from '../packageInstall/runCommand.ts';
import { findMinimaxCredentialFile } from './credentials.ts';
import type { MinimaxLaunch } from './launch.ts';
import { assertMinimaxAgent } from './runtime.ts';

const BWRAP = '/usr/bin/bwrap';
const SYSTEM = [
  '/usr', '/bin', '/lib', '/lib64', '/etc/ssl', '/etc/resolv.conf', '/etc/hosts',
  '/etc/nsswitch.conf', '/etc/passwd', '/etc/group', '/etc/alternatives', '/etc/ld.so.cache',
];
const OUTPUT_LIMIT = 256 * 1024;
const CLI_NODE = '/run/grigdesk-minimax/node';
const SYSTEM_DIRS = ['/dev', '/proc', '/etc', '/run', '/sys', '/usr', '/bin', '/lib', '/lib64'];

// Собственный профиль каждого хода. Ни настройки пользователя и проекта, ни
// собственные файловые инструменты mcode в автономную сессию не переносятся.
const PROFILE = {
  offline: true,
  dataContribution: { enabled: false },
  agents: {
    default: {
      persona: { enabled: false },
      tools: [],
      builtinTools: [],
      skills: [],
      features: {
        mavis: false,
        delegation: false,
        webSearch: false,
      },
    },
  },
  memory: { enabled: false, proactive: false },
  askUser: { enabled: false },
  skills: { external: { enabled: false } },
  skillEvolve: { enabled: false },
  beta: {
    autoMemory: false,
    skillEvolve: false,
    skillEvolveBuiltinMr: false,
    skillProposal: false,
    browserBridge: false,
    filePanelBrowser: false,
    filePanelBrowserMultiTab: false,
    browserUseTooling: false,
    browserAgentCursor: false,
    desktopPlanMode: false,
    keepAlive: false,
    promptOverride: false,
    asr: false,
    taskHistoryProjectGrouping: false,
    threadGoal: false,
    mcodeTools: false,
    codexOAuth: false,
    ptc: false,
    ptcScripts: false,
    ptcStore: false,
    pluginMarketplaces: false,
    modelAccess: false,
    advisor: false,
    reviewStatus: false,
    compactionModel: false,
  },
};

export interface MinimaxFactoryRoots {
  worktree: string;
  state: string;
  home: string;
  mode: 'state-only' | 'workspace-write';
}

interface AgentInput {
  bin: string;
  home: string;
  cwd: string;
  runtimeHome: string;
  ipc?: Pick<WorkIpc, 'socketPath' | 'mcpServer'>;
}

/**
 * Пути, сравниваемые с приватными корнями, должны быть физическими уже на входе.
 * В пустой namespace нельзя целиком примонтировать /, системный каталог или /tmp.
 */
async function assertRoot(directory: string) {
  if (!path.isAbsolute(directory) || /[\r\n\0]/u.test(directory)
    || ['/', '/tmp', '/home', '/tmp/home'].includes(directory)
    || SYSTEM_DIRS.some((dir) => directory === dir || directory.startsWith(dir + '/'))
    || await fs.realpath(directory) !== directory || !(await fs.stat(directory)).isDirectory()) {
    throw Object.assign(new Error('MiniMax Code требует отдельного физического каталога.'), {
      code: 'minimax_roots_invalid',
    });
  }
}

/**
 * В обеих песочницах используются отдельные /tmp, HOME и дерево процессов.
 * Внешний доступ к модели нужен только самому mcode во время хода.
 */
async function baseSandbox(network: boolean) {
  if (process.platform !== 'linux' || !await fs.access(BWRAP, constants.X_OK).then(() => true, () => false)) {
    throw Object.assign(new Error('MiniMax Code в конвейере требует Linux с bubblewrap.'), {
      code: 'minimax_sandbox_unavailable',
    });
  }

  const node = await fs.realpath(process.execPath);
  const args = [
    '--die-with-parent', '--unshare-pid', '--unshare-ipc', '--unshare-uts',
    ...network ? [] : ['--unshare-net'],
    '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--dir', '/tmp/home',
  ];

  for (const file of [...SYSTEM, node]) {
    args.push('--ro-bind-try', file, file);
  }

  return {
    args,
    node,
    env: {
      HOME: '/tmp/home',
      TMPDIR: '/tmp',
      PATH: path.dirname(node) + ':/usr/bin:/bin',
      LANG: 'C.UTF-8',
    },
  };
}

/**
 * Профиль авторизации остаётся под каноническим dataDir самого mcode.
 * Читаем только признак входа, содержимое auth.json нужно исключительно CLI.
 */
export async function minimaxAccount(env: NodeJS.ProcessEnv) {
  const home = env.GRIGDESK_MINIMAX_HOME || env.MINIMAX_DATA_DIR || path.join(env.HOME ?? '', '.minimax');

  const present = await fs.lstat(home).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error;
    }

    return null;
  });

  if (present) {
    await assertRoot(home);
  }
  if (!present || !await findMinimaxCredentialFile(home)) {
    throw Object.assign(new Error('Требуется mcode login.'), {
      code: 'auth_required',
      retryState: 'pre_prompt',
    });
  }

  return home;
}

/**
 * Зависимости глобальной npm-установки лежат внутри пакета. Соседние модули
 * не монтируем. Для отдельного исполняемого файла выдаём только его самого.
 */
function installationRoot(bin: string) {
  const parent = path.dirname(bin);
  const modules = path.dirname(path.dirname(parent));

  return path.basename(modules) === 'node_modules' && path.basename(path.dirname(parent)) === '@minimax-ai'
    ? parent : bin;
}

/**
 * mcode видит пустую рабочую папку, одноразовую конфигурацию и выданный MCP.
 * Настоящий auth нужен для обновления входа и lock, при пробе он не монтируется.
 */
export async function buildMinimaxFactoryLaunch(input: AgentInput): Promise<MinimaxLaunch> {
  const { bin, home, cwd, runtimeHome, ipc } = input;
  const { args, env, node } = await baseSandbox(Boolean(ipc));
  const cliNode = process.env.GRIGDESK_MINIMAX_CLI_NODE || node;
  const config = path.join(runtimeHome, 'config.yaml');
  const install = installationRoot(bin);

  if (!path.isAbsolute(bin) || await fs.realpath(bin) !== bin
    || !path.isAbsolute(cliNode) || await fs.realpath(cliNode) !== cliNode
    || !(await fs.stat(cliNode)).isFile()) {
    throw new Error('Нужен физический путь к MiniMax Code.');
  }

  await fs.writeFile(config, JSON.stringify(PROFILE), { flag: 'wx', mode: 0o600 });
  args.push('--ro-bind', cliNode, CLI_NODE, '--ro-bind', install, install,
    '--perms', '0700', '--tmpfs', home,
    '--ro-bind', config, path.join(home, 'config.yaml'), '--dir', cwd);

  if (ipc) {
    const auth = path.join(home, 'auth');
    const helper = ipc.mcpServer.args[0];

    if (!helper || !path.isAbsolute(helper)) {
      throw new Error('Рабочий MCP MiniMax недоступен.');
    }

    await assertRoot(auth);

    for (const file of [ipc.mcpServer.command, helper, path.dirname(ipc.socketPath)]) {
      args.push('--ro-bind', file, file);
    }

    args.push('--bind', auth, auth);
  }

  args.push('--remount-ro', '/', '--chdir', cwd, '--', bin, 'acp');

  return {
    command: BWRAP,
    args,
    env: {
      ...env,
      PATH: path.dirname(CLI_NODE) + ':/usr/bin:/bin',
      MINIMAX_DATA_DIR: home,
      MCODE_OFFLINE: '1',
    },
    cwdReal: cwd,
  };
}

/**
 * Проба проходит ту же инициализацию и проверку версии с отключённой сетью.
 * До открытия сессии, подключения рабочих инструментов и вызова модели она не доходит.
 */
export async function probeMinimaxFactory(bin: string, home: string, runtimeHome: string) {
  const launch = await buildMinimaxFactoryLaunch({
    bin,
    home,
    cwd: '/tmp/workspace',
    runtimeHome,
  });
  const child = spawn(launch.command, launch.args, { env: launch.env, stdio: ['pipe', 'pipe', 'pipe'] });
  const closed = new Promise<number | null>((resolve) => child.once('close', resolve));
  const client = createAcpClient(child);

  // При запрете пространств имён файл bwrap существует, но запуск прерывается
  // ещё до ACP. Удерживаем только признак отказа, без текста системной ошибки.
  let sandboxFailed = false;

  child.stderr.on('data', (chunk: Buffer) => {
    sandboxFailed ||= chunk.subarray(0, 6).toString() === 'bwrap:';
  });

  try {
    assertMinimaxAgent(await initializeAcp(client, 5000), true);
  } finally {
    client.close();

    const timer = setTimeout(() => child.kill('SIGKILL'), 1000);

    try {
      if (await closed !== 0) {
        if (sandboxFailed) {
          throw Object.assign(new Error('MiniMax Code не смог открыть песочницу.'), {
            code: 'minimax_sandbox_unavailable',
          });
        }

        throw new Error('MiniMax Code не завершил проверку штатно.');
      }
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Проверки выполняются при подготовке и перед каждой командой. Смена ссылки
 * или пересечение с каталогом входа не должны расширять доступ команды.
 */
export async function assertMinimaxRoots(roots: MinimaxFactoryRoots) {
  const dirs = [roots.worktree, roots.state, roots.home];

  for (const dir of dirs) {
    await assertRoot(dir);
  }

  if (new Set(dirs).size !== dirs.length || dirs.some((dir) =>
    dirs.some((other) => dir.startsWith(other + '/')))) {
    throw Object.assign(new Error('Каталоги MiniMax Code, проекта и состояния пересекаются.'), {
      code: 'minimax_roots_invalid',
    });
  }
}

/**
 * Оболочка видит только проект, артефакты и системные программы. Журналы и
 * заявки раннера скрыты. Даже при записи в проект не выдаём запись в Git.
 */
async function commandLaunch(roots: MinimaxFactoryRoots) {
  await assertMinimaxRoots(roots);

  const { args, env } = await baseSandbox(false);
  const { state, worktree, mode } = roots;
  const writable = mode === 'workspace-write';
  const cwd = writable ? worktree : state;
  const logs = path.join(state, 'logs');

  await assertRoot(logs);
  args.push(writable ? '--bind' : '--ro-bind', worktree, worktree, '--bind', state, state,
    '--tmpfs', logs, '--remount-ro', logs);

  for (const entry of await fs.readdir(worktree, { withFileTypes: true })) {
    const file = path.join(worktree, entry.name);

    if (entry.isSymbolicLink()) {
      continue;
    }
    if (entry.name === '.git' && writable) {
      args.push('--ro-bind', file, file);
    }
    if (entry.isFile() && /^\.env(?:$|\.)/u.test(entry.name)) {
      args.push('--ro-bind', '/dev/null', file);
    }
  }

  args.push('--remount-ro', '/', '--chdir', cwd, '--');

  return {
    args,
    env: {
      ...env,
      GRIGDESK_WORKTREE: worktree,
      STATE_DIR: state,
      FACTORY_STATE: state,
    },
  };
}

/**
 * Процесс принадлежит той же сессии Go. Завершение bwrap уничтожает PID namespace,
 * включая потомков оболочки. Оба потока ограничены, stdin закрыт сразу.
 */
export function minimaxCommandRunner(roots: MinimaxFactoryRoots): PluginCommandRunner {
  return async (file, argv, options) => {
    const launch = await commandLaunch(roots);

    options.signal?.throwIfAborted();

    return new Promise((resolve) => {
      const child = execFile(BWRAP, [...launch.args, file, ...argv], {
        env: launch.env,
        timeout: options.timeoutMs,
        killSignal: 'SIGKILL',
        signal: options.signal,
        maxBuffer: OUTPUT_LIMIT,
        encoding: 'utf8',
      }, (error, stdout, stderr) => {
        const aborted = options.signal?.aborted === true;
        const overflow = error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';

        resolve({
          code: error ? Number(error.code) || 1 : 0,
          signal: error?.signal ?? null,
          aborted,
          timedOut: !aborted && !overflow && error?.killed === true,
          stdout,
          stderr,
          stdoutTruncated: overflow && Buffer.byteLength(stdout) >= OUTPUT_LIMIT,
          stderrTruncated: overflow && Buffer.byteLength(stderr) >= OUTPUT_LIMIT,
          workspaceLimitExceeded: false,
        });
      });

      child.stdin?.end();
    });
  };
}
