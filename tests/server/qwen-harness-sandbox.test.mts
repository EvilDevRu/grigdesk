import assert from 'node:assert/strict';
import childProcess, { execFile, type SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import test from 'node:test';

import { testDeepSeekBinarySelection } from '../helpers/deepseekBinary.mts';

const run = promisify(execFile);
const BWRAP = '/usr/bin/bwrap';
const CLI_NAMES = ['tracker', 'pipeline', 'routes', 'ctl'];

/** Среда теста: порт и файл токена задаются до динамического импорта config. */
const FIXTURE_PORT = '28140';

/** Один перехваченный запуск bwrap: команда, полный argv и окружение процесса. */
interface RecordedSpawn {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

/**
 * Проверка наличия bwrap повторяет requireQwenSandbox: сама песочница в этом
 * тесте не запускается, но код допуска требует установленного bwrap на Linux.
 */
async function bwrapAvailable(): Promise<boolean> {
  try {
    await run('test', ['-x', BWRAP], { encoding: 'utf8' });

    return true;
  } catch {
    return false;
  }
}

/**
 * Поддельный spawn вместо bwrap: сохраняет argv и env запуска и выдаёт URL web-профиля,
 * который ожидает startDeepSeekServer. Ребёнок завершается по SIGTERM с кодом 0.
 */
function fakeSpawn(calls: RecordedSpawn[],
  authPort: number,
): typeof childProcess.spawn {
  return ((command: string, args?: readonly string[], options?: SpawnOptions) => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      stderr: PassThrough;
      stdio: [null, PassThrough, PassThrough, PassThrough];
      pid: number;
      exitCode: number | null;
      signalCode: null;
      killed: boolean;
      kill: (signal?: string) => boolean;
    };

    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdio = [null, child.stdout, child.stderr, new PassThrough()];
    child.pid = process.pid;
    child.exitCode = null;
    child.signalCode = null;
    child.killed = false;
    child.kill = (signal = 'SIGTERM') => {
      child.killed = true;
      child.exitCode = 0;
      queueMicrotask(() => {
        child.emit('exit', 0, null);
        child.emit('close', 0, null);
      });

      return true;
    };

    calls.push({
      command,
      args: (args ?? []).map(String),
      env: (options?.env ?? {}) as NodeJS.ProcessEnv,
    });
    queueMicrotask(() => {
      child.stdout.write(`dsh web: http://127.0.0.1:${authPort}/?key=fixture\n`);
    });

    return child as never;
  }) as unknown as typeof childProcess.spawn;
}

/**
 * Локальный вход web-профиля: DeepSeekWebClient.authenticate ждёт 303 с cookie.
 * Сервер отвечает одинаково на любой GET и живёт до конца теста.
 */
async function authServer(): Promise<{ port: number; close: () => Promise<void> }> {
  const upstream = createServer((request, response) => {
    response.writeHead(303, { 'set-cookie': 'dsh-fixture=1; Path=/' });
    response.end();
  });

  upstream.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => upstream.once('listening', resolve));

  return {
    port: (upstream.address() as import('node:net').AddressInfo).port,
    close: () => new Promise((resolve) => {
      upstream.closeAllConnections();
      upstream.close(() => resolve());
    }),
  };
}

/**
 * Общая подготовка одного запуска startQwenHarness: временные каталоги, overlay
 * и переменные config, которые читаются только при первом импорте модуля.
 */
async function harnessFixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'grigdesk-qwen-sandbox-'));
  const workspace = path.join(root, 'workspace');
  const launch = path.join(root, 'launch');
  const cache = path.join(root, 'cache');
  const token = path.join(root, 'cli-token');

  await Promise.all([
    mkdir(workspace, { recursive: true }),
    mkdir(launch, { recursive: true, mode: 0o700 }),
    mkdir(cache, { recursive: true, mode: 0o700 }),
    writeFile(token, 'fixture-cli-token\n', { mode: 0o600 }),
    writeFile(path.join(launch, 'overlay.yml'), '# fixture\n', { mode: 0o600 }),
  ]);

  process.env.GRIGDESK_PORT = FIXTURE_PORT;
  process.env.GRIGDESK_CLI_TOKEN_PATH = token;

  return {
    root,
    workspace,
    launch,
    cache,
    token,
  };
}

test('Песочница Qwen отдаёт чату CLI установки и адрес локального сервера', async (t) => {
  if (process.platform !== 'linux' || !await bwrapAvailable()) {
    t.skip('Qwen-песочница проверяется только на Linux с bwrap');

    return;
  }

  const fixture = await harnessFixture();
  const auth = await authServer();

  t.after(async () => {
    await auth.close();
    await rm(fixture.root, { recursive: true, force: true });
  });

  const { candidate: { binary, cacheDir, info } } = await testDeepSeekBinarySelection();
  const { config } = await import('../../server/src/config.ts');
  const { runtimeRoot, runtimeInstallationBin } =
    await import('../../server/src/lib/runtimePaths.ts');
  const { startQwenHarness } = await import('../../server/src/lib/qwen/harnessSandbox.ts');

  const calls: RecordedSpawn[] = [];
  const home = path.join(fixture.root, 'dsh-home');

  await mkdir(home, { recursive: true, mode: 0o700 });

  // startQwenHarness строит собственный spawn-обёртку bwrap, поэтому подменяется
  // сам встроенный spawn: подмена видна и обёртке, и startDeepSeekServer.
  t.mock.method(childProcess, 'spawn', fakeSpawn(calls, auth.port));
  syncBuiltinESMExports();

  const server = await startQwenHarness({
    bin: binary,
    runtime: {
      kind: 'external',
      command: binary,
      prefixArgs: ['--cache-dir', cacheDir],
      upstreamVersion: info.upstreamVersion,
      buildId: null,
      runtimeVersion: info.runtimeVersion,
      generationDir: null,
      identity: `test:${info.packageId}`,
      capabilities: info.capabilities,
      metadata: info,
    },
    overlayPath: path.join(fixture.launch, 'overlay.yml'),
    cwd: fixture.workspace,
    env: {
      DSH_HOME: home,
      GRIGDESK_HOME: fixture.root,
    },
  }, {
    writable: [fixture.workspace],
    readonly: [],
    masked: [fixture.workspace],
    dataHome: fixture.root,
    mcpServers: [],
  });

  t.after(() => server.stop());

  assert.equal(calls.length, 1);

  const launch = calls[0];

  assert.ok(launch, 'bwrap должен быть запущен один раз');

  const { command, args, env } = launch;

  assert.equal(command, BWRAP);

  // PATH песочницы повторяет PATH сервера: CLI установки (bin/utilities исходников)
  // впереди, затем bin установки и собственный Node комплекта, системные каталоги следом.
  const cliBin = runtimeInstallationBin();
  const cliUtilities = path.join(runtimeRoot(), 'bin', 'utilities');
  const directories = String(env.PATH).split(':');

  assert.deepEqual(directories.slice(0, 2), [cliUtilities, cliBin]);
  assert.ok(directories.includes('/usr/bin') && directories.includes('/bin'));

  // Каждая обёртка разрешается из PATH песочницы — ровно то, что проверяет агент
  // командой `command -v tracker pipeline routes ctl`.
  for (const name of CLI_NAMES) {
    assert.ok(existsSync(path.join(cliUtilities, name)), `${name} должен разрешаться из PATH`);
  }

  assert.equal(env.GRIGDESK_PORT, FIXTURE_PORT);
  assert.equal(Number(env.GRIGDESK_PORT), config.port);
  assert.equal(env.GRIGDESK_CLI_TOKEN_PATH, fixture.token);
  assert.ok(args.includes(cliBin), 'bin установки должен быть примонтирован');
  assert.ok(args.includes(fixture.token), 'файл токена должен быть примонтирован');
  assert.equal(env.HOME, home);
  assert.equal(env.GRIGDESK_HOME, fixture.root, 'наследованное окружение хода сохраняется');
});

test('Замаскированная папка данных скрывает токен CLI из окружения и монтирования', async (t) => {
  if (process.platform !== 'linux' || !await bwrapAvailable()) {
    t.skip('Qwen-песочница проверяется только на Linux с bwrap');

    return;
  }

  const fixture = await harnessFixture();
  const auth = await authServer();

  t.after(async () => {
    await auth.close();
    await rm(fixture.root, { recursive: true, force: true });
  });

  const { candidate: { binary, cacheDir, info } } = await testDeepSeekBinarySelection();
  const { startQwenHarness } = await import('../../server/src/lib/qwen/harnessSandbox.ts');

  const calls: RecordedSpawn[] = [];
  const home = path.join(fixture.root, 'dsh-home');
  const dataInsideWorkspace = path.join(fixture.workspace, 'data');

  await mkdir(home, { recursive: true, mode: 0o700 });
  await mkdir(dataInsideWorkspace, { recursive: true });

  t.mock.method(childProcess, 'spawn', fakeSpawn(calls, auth.port));
  syncBuiltinESMExports();

  const server = await startQwenHarness({
    bin: binary,
    runtime: {
      kind: 'external',
      command: binary,
      prefixArgs: ['--cache-dir', cacheDir],
      upstreamVersion: info.upstreamVersion,
      buildId: null,
      runtimeVersion: info.runtimeVersion,
      generationDir: null,
      identity: `test:${info.packageId}`,
      capabilities: info.capabilities,
      metadata: info,
    },
    overlayPath: path.join(fixture.launch, 'overlay.yml'),
    cwd: fixture.workspace,
    env: {
      DSH_HOME: home,
      GRIGDESK_HOME: fixture.root,
    },
  }, {
    writable: [fixture.workspace],
    readonly: [],
    masked: [fixture.workspace],
    dataHome: dataInsideWorkspace,
    mcpServers: [],
  });

  t.after(() => server.stop());

  assert.equal(calls.length, 1);

  const launch = calls[0];

  assert.ok(launch, 'bwrap должен быть запущен один раз');

  const { args, env } = launch;

  // Папка данных внутри рабочего корня закрывается tmpfs, и файл токена вместе
  // с ней не выдаётся: ни монтирования, ни переменной окружения.
  const dataPosition = args.indexOf(dataInsideWorkspace);

  assert.notEqual(dataPosition, -1);
  assert.equal(args[dataPosition - 1], '--tmpfs');
  assert.ok(!args.includes(fixture.token), 'токен не должен монтироваться при маске данных');
  assert.equal(Object.hasOwn(env, 'GRIGDESK_CLI_TOKEN_PATH'), false);
  assert.equal(env.GRIGDESK_PORT, FIXTURE_PORT);
});
