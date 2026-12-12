import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { runtimeInstallationBin, runtimeRoot } from '../runtimePaths.ts';
import { grigDeskCliPath } from '../cliPath.ts';
import { config } from '../../config.ts';
import { startDeepSeekServer, type StartDeepSeekServerOptions } from '../deepseek/serverRuntime.ts';
import type { DeepSeekMcpServer } from '../deepseek/runtime.ts';
import { ExecutorRuntimeError } from '../executors/errors.ts';

interface Mounts {
  writable: readonly string[];
  readonlyWorkspace?: readonly string[];
  readonly: readonly string[];
  masked: readonly string[];
  dataHome?: string;
  sourceRoot?: string;
  skillDir?: string;
  mcpServers: readonly DeepSeekMcpServer[];
}

const SYSTEM_ROOTS = [
  '/usr', '/bin', '/lib', '/lib64', '/etc/ssl', '/etc/resolv.conf', '/etc/hosts',
  '/etc/nsswitch.conf', '/etc/passwd', '/etc/group', '/etc/alternatives', '/etc/ld.so.cache',
];
const BWRAP = '/usr/bin/bwrap';

/**
 * Поставка Qwen требует bwrap на Linux. Проверку выполняют карточка и
 * preflight хода, чтобы отсутствие песочницы не запускало обычный Harness.
 */
export async function requireQwenSandbox() {
  if (process.platform !== 'linux') {
    throw new ExecutorRuntimeError(
      'platform_capability_unsupported', 'Qwen требует Linux с песочницей bwrap.',
    );
  }

  try {
    await fs.access(BWRAP, constants.X_OK);
  } catch {
    throw new ExecutorRuntimeError(
      'qwen_sandbox_unavailable', 'Песочница bwrap недоступна. Проверьте её установку на сервере Linux.',
    );
  }
}

/**
 * Служебный MCP может импортировать соседние файлы своего пакета.
 * Выдаём этот пакет на чтение или сам файл для одиночного скрипта.
 */
async function mcpPackageRoot(file: string) {
  const physical = await fs.realpath(file).catch(() => file);

  for (let directory = path.dirname(physical); directory !== path.dirname(directory);
    directory = path.dirname(directory)) {
    if (await fs.stat(path.join(directory, 'package.json')).catch(() => null)) {
      return directory;
    }
  }

  return physical;
}

/**
 * Добавляет только выданные рабочие корни, служебные файлы хоста и приватный
 * home Harness. Пустые mounts закрывают конфигурацию внутри рабочих корней.
 */
export async function startQwenHarness(options: StartDeepSeekServerOptions, mounts: Mounts) {
  await requireQwenSandbox();

  const home = options.env.DSH_HOME;
  const flag = options.runtime?.prefixArgs.indexOf('--cache-dir') ?? -1;
  const cache = flag < 0 ? undefined : options.runtime?.prefixArgs[flag + 1];

  if (!home || !cache) {
    throw new Error('Qwen: требуются приватный home и кэш DeepSeek Harness.');
  }

  const binary = options.runtime?.command || options.bin;
  const root = runtimeRoot();
  const node = await fs.realpath(process.execPath);
  const temporary = `/grigdesk-qwen-${randomUUID()}`;
  const mountArgs = ['--die-with-parent', '--unshare-pid', '--as-pid-1', '--unshare-ipc', '--unshare-uts',
    '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--tmpfs', temporary];
  const mcpPaths = await Promise.all(mounts.mcpServers.flatMap((server) => [
    Promise.resolve(server.command),
    ...server.args.filter((arg) => path.isAbsolute(arg)).map(async (arg) =>
      arg.endsWith('.sock') ? path.dirname(arg) : mcpPackageRoot(arg)),
  ]));
  const readonly = [...SYSTEM_ROOTS, path.dirname(node), binary,
    ...['server', 'shared', 'runtime', 'bin', 'utilities', 'node_modules'].map((dir) => path.join(root, dir)),
    ...mounts.sourceRoot ? [mounts.sourceRoot] : [],
    // CLI установки (tracker/pipeline/routes/ctl) лежат в I/bin: этапы конвейера получают
    // его через routeLaunchEnv, поэтому чат обязан видеть тот же каталог в песочнице.
    runtimeInstallationBin(),
  ];

  for (const file of new Set(readonly)) {
    if (await fs.stat(file).catch(() => null)) {
      mountArgs.push('--ro-bind', file, file);
    }
  }

  await fs.mkdir(cache, { recursive: true, mode: 0o700 });

  const workspace = [...new Set(mounts.writable)].sort((left, right) => left.length - right.length);

  // Родительский корень для чтения монтируется до вложенного каталога с записью.
  for (const directory of mounts.readonlyWorkspace ?? []) {
    mountArgs.push('--ro-bind', directory, directory);
  }

  for (const directory of workspace) {
    mountArgs.push('--bind', directory, directory);
  }

  const skillDir = mounts.skillDir;
  const skills = skillDir ? await fs.readdir(skillDir, { withFileTypes: true }).catch(() => []) : [];
  const skillTargets = await Promise.all(skills.filter((entry) => entry.isSymbolicLink()).map((entry) =>
    fs.realpath(path.join(skillDir!, entry.name)).catch(() => null)));

  // Токен локальных CLI выдаётся файлом, как у этапов конвейера: CLI читает его сам,
  // а значение секрета остаётся в файле 0600 и не попадает в окружение процесса.
  const cliToken = config.cliTokenPath;

  for (const file of new Set([...mounts.readonly, ...mcpPaths, skillDir, ...skillTargets, cliToken])) {
    if (!file) {
      continue;
    }
    if (await fs.stat(file).catch(() => null)) {
      mountArgs.push('--ro-bind', file, file);
    }
  }

  const data = mounts.dataHome
    ? await fs.realpath(mounts.dataHome).catch(() => null)
    : null;

  if (data && mounts.masked.includes(data)) {
    throw new Error('Qwen: каталог данных GrigDesk нельзя использовать как рабочий корень.');
  }

  const dataMasked = data !== null
    && mounts.masked.some((directory) => data.startsWith(directory + path.sep));

  if (data !== null && dataMasked) {
    mountArgs.push('--tmpfs', data);
  }

  mountArgs.push('--bind', home, home, '--bind', cache, cache);

  const launch = path.dirname(options.overlayPath);

  mountArgs.push('--ro-bind', launch, launch);

  if (data !== null && dataMasked) {
    mountArgs.push('--remount-ro', data);
  }

  for (const root of new Set([...mounts.masked, ...mounts.writable])) {
    for (const name of ['.env', '.qwen']) {
      const file = path.join(root, name);
      const entry = await fs.lstat(file).catch(() => null);

      if (!entry) {
        continue;
      }

      const target = entry.isSymbolicLink() ? await fs.realpath(file) : file;

      if ([...workspace, home, cache, ...readonly, ...mounts.readonly, options.cwd].some((directory) =>
        directory === target || directory.startsWith(target + path.sep))) {
        throw new Error(`Qwen: ${name} перекрывает рабочую или служебную папку.`);
      }

      const targetEntry = await fs.stat(target);

      if (targetEntry.isDirectory()) {
        mountArgs.push('--tmpfs', target, '--remount-ro', target);
      } else {
        mountArgs.push('--ro-bind', '/dev/null', target);
      }
    }
  }

  let sandboxPid: number | undefined;
  // PATH песочницы повторяет PATH сервера: CLI установки впереди, собственный Node
  // комплекта и системные каталоги следом. Без этого чат Qwen теряет обёртки
  // tracker/pipeline/routes/ctl, которые этапам конвейера передаёт routeLaunchEnv.
  const sandboxPath = grigDeskCliPath(runtimeRoot(), `${path.dirname(node)}:/usr/bin:/bin`,
    runtimeInstallationBin());
  const spawnProcess = ((command: string, args: string[], spawnOptions: SpawnOptions) => {
    const child = spawn(BWRAP, [
      ...mountArgs, '--remount-ro', '/', '--info-fd', '3', '--chdir', options.cwd, '--', command, ...args,
    ], {
      ...spawnOptions,
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
      env: {
        ...spawnOptions.env,
        PATH: sandboxPath,
        // Адрес и файл токена передаются явно: папка данных в песочнице не видна,
        // поэтому CLI не сможет прочитать .env и умолчание <home>/.grigdesk сам.
        GRIGDESK_PORT: String(config.port),
        ...(!dataMasked ? { GRIGDESK_CLI_TOKEN_PATH: cliToken } : {}),
        HOME: home,
        TMPDIR: temporary,
        SHELL: '/bin/bash',
      },
    });
    let info = '';
    const output = child.stdio[3];

    output?.on('data', (chunk) => {
      info += String(chunk);
    });
    output?.on('end', () => {
      try {
        const pid = JSON.parse(info)['child-pid'];

        if (Number.isSafeInteger(pid) && pid > 1) {
          sandboxPid = pid;
        }
      } catch {
        // Ошибку запуска обнаруживает основной владелец процесса.
      }
    });

    return child;
  }) as typeof spawn;

  // bwrap ждёт PID 1, а TERM самому bwrap обрывает worker. Передаём сигнал
  // непосредственно принадлежащему ему launcher и ждём завершения всей группы.
  const terminate = async (child: ChildProcess) => {
    const status = sandboxPid && await fs.readFile(`/proc/${sandboxPid}/status`, 'utf8').catch(() => '');

    if (sandboxPid && status && /^PPid:\s+(\d+)$/mu.exec(status)?.[1] === String(child.pid)) {
      try {
        process.kill(sandboxPid, 'SIGTERM');

        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
          throw error;
        }
      }
    }

    child.kill('SIGTERM');
  };

  return startDeepSeekServer({
    ...options,
    spawnProcess,
    terminate,
  });
}
