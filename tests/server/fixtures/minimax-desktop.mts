import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { configureWindowsProcessIdentity } from '../../../shared/node/windowsProcessIdentity.ts';
import { ensureWindowsProtectedDirectory } from '../../../shared/node/windowsProtectedFiles.ts';
import { configureDarwinBuildProcessHelper } from '../../../shared/node/processIdentity.ts';
import { readRuntimeJson, writeRuntimeJson } from '../../../server/src/binary/leases.ts';
import { minimaxAccount } from '../../../server/src/lib/minimax/factorySandbox.ts';
import { createMinimaxFactoryTools } from '../../../server/src/lib/minimax/factoryTools.ts';
import { createWorkIpc } from '../../../server/src/lib/executors/workIpc.ts';
import { getProviderAdapters } from '../../../server/src/lib/executors/index.ts';
import minimax from '../../../server/src/lib/executors/minimax.ts';
import {
  readRunnerPrompt, validateRunnerPaths, writeRunnerLast,
} from '../../../server/src/lib/factoryProviderRunner.ts';
import {
  windowsFactoryExecutable, writeFactoryWindowsFile,
} from '../../../server/src/lib/factoryWindowsFiles.ts';
import {
  initializeFactoryRuntimeRegistry, readExistingFactoryRuntimePin, validateFactoryRuntime,
} from '../../../server/src/lib/factoryRuntimePins.ts';
import {
  buildFactoryExternalCliDescriptor,
} from '../../../server/src/lib/providerInstall/factoryExternalCli.ts';
import { prepareExternalCliRuntime } from '../../../server/src/lib/providerInstall/externalCliRuntime.ts';
import {
  execFile, withExternalCliProcess,
} from '../../../server/src/lib/providerInstall/externalCliProcess.ts';
import { inspectCliLeases } from '../../../server/src/lib/providerInstall/leases.ts';
import { helperCommand, runtimeRoot } from '../../../server/src/lib/runtimePaths.ts';

const win = process.platform === 'win32';
const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'МиниМакс пример ')));
const prefix = path.join(root, 'prefix');
const bin = win ? prefix : path.join(prefix, 'bin');
const pkg = path.join(prefix, win ? '' : 'lib', 'node_modules', '@minimax-ai', 'code');
const home = path.join(root, 'home');
const auth = path.join(home, 'auth');
const config = {
  dataHome: root,
  artifactsDir: root,
  chatsDir: root,
  minimaxHome: home,
  minimaxBin: 'mcode',
};
const env: NodeJS.ProcessEnv = {
  SystemRoot: process.env.SystemRoot,
  USERPROFILE: root,
  APPDATA: root,
  LOCALAPPDATA: root,
  TEMP: root,
  TMP: root,
  TMPDIR: root,
  HOME: root,
  SHELL: process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash',
  MINIMAX_CHAT_FIXTURE: '1',
  PATH: [bin, path.dirname(process.execPath), ...win ? [] : ['/usr/bin', '/bin']].join(path.delimiter),
};

/**
 * На Windows настройки исполнителя читают закрепление существующей попытки
 * до запроса к каталогу. Проверяем права и расположение Node и фабрики в поставке.
 */
async function checkWindowsRuntime() {
  const controlRoot = path.join(root, 'control');
  const cacheDir = path.join(root, 'cache');
  const target = path.join(cacheDir, 'state', 'fixture.json');
  const engineBin = windowsFactoryExecutable();
  const selection = {
    packageId: null,
    runtimeRoot: runtimeRoot(),
    engineHome: path.join(runtimeRoot(), 'engine'),
    engineBin,
    node: await fs.realpath(process.execPath),
  };

  await ensureWindowsProtectedDirectory(engineBin, controlRoot);
  assert.equal(await readExistingFactoryRuntimePin({
    controlRoot,
    stateRoot: path.join(root, 'state'),
    profileRoot: path.join(root, 'worktree'),
    cacheDir,
    attempt: 'a_' + '1'.repeat(32),
    profile: 'fixture',
    task: '42',
  }), null);
  await validateFactoryRuntime(selection, cacheDir);
  await assert.rejects(validateFactoryRuntime({ ...selection, node: path.join(bin, 'mcode.cmd') }, cacheDir));
  await initializeFactoryRuntimeRegistry(cacheDir);
  await initializeFactoryRuntimeRegistry(cacheDir);
  await writeRuntimeJson(target, { version: 1 });
  await writeRuntimeJson(target, { version: 2 });
  assert.deepEqual(await readRuntimeJson(target), { version: 2 });
}

/**
 * Загружаем штатные инструменты этапа из той же поставки, что и чат.
 * Читаем список до активации, не отправляя заявку писателю реальной попытки.
 */
async function checkStageTools() {
  const state = path.join(root, 'state');
  const worktree = path.join(root, 'worktree');
  const request = path.join(state, 'logs', 'runs', 't42', 'PLAN', 'run', 'control-requests');

  await fs.mkdir(request, { recursive: true });
  await fs.mkdir(worktree);
  await fs.access(helperCommand('minimax-container', []).args[0]!);

  const tools = await createMinimaxFactoryTools({
    ...env,
    FACTORY_STATE: state,
    STATE_DIR: state,
    FACTORY_RUN_TASK: '42',
    FACTORY_RUN_STAGE: 'PLAN',
    FACTORY_RUN_ID: 'run',
    FACTORY_RUN_EPOCH: '1',
    FACTORY_RUN_ATTEMPT: 'a_' + '1'.repeat(32),
    FACTORY_STATUS_ENGINE_PROTOCOL: 'go-v1',
    FACTORY_STATUS_BIN: path.join(root, win ? 'factory.exe' : 'factory'),
    FACTORY_STATUS_ENGINE_HOME: root,
    FACTORY_STATUS_MODE: 'request',
    FACTORY_STATUS_REQUEST_DIR: request,
  }, {
    home,
    worktree,
    state,
    mode: 'state-only',
  }, new AbortController().signal);

  try {
    const list = await tools.ipc.relay({ type: 'descriptors', nonce: tools.ipc.nonce });

    assert.ok(Array.isArray(list));
    assert.deepEqual(list.map((tool) => tool.name).sort(), ['run_command', 'stage_progress', 'stage_result']);
    await assert.rejects(tools.ipc.relay({ name: 'stage_result', nonce: tools.ipc.nonce }));
  } finally {
    await tools.close();
  }
}

if (win) {
  configureWindowsProcessIdentity(windowsFactoryExecutable());
  env.Path = env.PATH;
  delete env.PATH;
} else if (process.platform === 'darwin') {
  await configureDarwinBuildProcessHelper();
}

try {
  await fs.mkdir(bin, { recursive: true });
  await fs.mkdir(pkg, { recursive: true });
  await fs.mkdir(auth, { recursive: true });
  await fs.writeFile(path.join(auth, 'auth.json'), '{}');
  await fs.writeFile(path.join(auth, 'auth-state.json'), '{"status":"authenticated"}');
  await fs.writeFile(path.join(pkg, 'package.json'), JSON.stringify({
    name: '@minimax-ai/code',
    type: 'module',
    bin: { mcode: 'cli.js' },
    version: '0.9.2',
  }));

  const entry = path.join(pkg, 'cli.js');
  const source = fileURLToPath(new URL('../../engine/fixtures/minimax-acp.mjs', import.meta.url));

  await fs.copyFile(source, entry);

  if (win) {
    await fs.writeFile(path.join(bin, 'mcode.cmd'), '@exit /b 31\r\n');
  } else {
    await fs.chmod(entry, 0o755);
    await fs.symlink(entry, path.join(bin, 'mcode'));
  }

  assert.equal((await minimax.auth(config)).available, true);
  assert.equal(await minimaxAccount({ GRIGDESK_MINIMAX_HOME: home }), home);

  const promptFile = path.join(root, 'prompt.md');

  if (win) {
    await writeFactoryWindowsFile(promptFile, 'текст задания');
  } else {
    await fs.writeFile(promptFile, 'текст задания', { mode: 0o600 });
  }

  const paths = await validateRunnerPaths({
    bin: entry,
    cwd: root,
    runDir: root,
    runtimeHome: path.join(root, 'runtime'),
    promptFile,
  }, 'MiniMax Code', 'minimax');

  assert.equal(await readRunnerPrompt(paths.promptFile, 'MiniMax Code'), 'текст задания');
  await writeRunnerLast(paths.runDir, 'готово');
  assert.equal(await readRunnerPrompt(path.join(root, 'last.md'), 'MiniMax Code'), 'готово');

  const registered = (await getProviderAdapters()).get('minimax');

  assert.ok(registered);

  const runtime = await prepareExternalCliRuntime(registered, config, env);

  assert.ok(runtime);

  const { providers } = await buildFactoryExternalCliDescriptor({
    adapters: new Map([['minimax', registered]]),
    config,
    env,
    home: root,
    scratch: root,
    descriptorPath: path.join(root, 'cli.json'),
    leaseDirectory: runtime.process.leaseDirectory,
  });

  assert.equal(providers.minimax?.bin, entry);
  assert.equal(runtime.process.executableIdentity, providers.minimax?.identity);
  await checkStageTools();

  if (win) {
    await checkWindowsRuntime();

    // Проверяем пробу настоящей обёртки с выданной Go identity. Неверный режим
    // обязан завершить её до обращения к демону Docker или запуска агента.
    const selected = providers.minimax!;
    const descriptor = JSON.stringify({
      executable: selected.bin,
      executableIdentity: selected.identity,
      resourceKey: selected.resourceKey,
      providerId: selected.providerId,
      leaseDirectory: selected.leaseDirectory,
    });
    const probe = helperCommand('minimax-runner', [
      '--probe', '--bin', entry, '--cli-descriptor', descriptor,
    ]);

    await assert.rejects(promisify(execFile)(probe.command, probe.args, {
      env: {
        ...env,
        GRIGDESK_MINIMAX_HOME: home,
        GRIGDESK_MINIMAX_SANDBOX: 'none',
      },
      timeout: 15000,
    }), (error) => {
      const event = JSON.parse(String((error as { stdout?: string }).stdout));

      assert.equal(event.code, 'minimax_sandbox_unavailable');

      return true;
    });
  }

  const version = await withExternalCliProcess(runtime.process, () =>
    promisify(execFile)(runtime.process.executable, ['--version'], { timeout: 15000 }));

  assert.equal(version.stdout.trim(), '0.9.2');

  const lease = { directory: runtime.process.leaseDirectory, providerId: 'minimax' };
  const ipc = await createWorkIpc({
    workTools: {
      descriptors: [{ name: 'echo', inputSchema: { type: 'object' } }],
      /**
       * Ответ на настоящее обращение рабочего MCP должен быть доставлен
       * в течение срока владения reader выбранной копии CLI.
       */
      async invoke(name, input) {
        assert.equal(name, 'echo');
        assert.equal(input.value, 'проверка');
        assert.equal((await inspectCliLeases(lease)).length, 1);

        return 'ответ';
      },
    },
  });

  try {
    const result = await withExternalCliProcess(runtime.process, () => minimax.run({
      config: { ...config, minimaxBin: runtime.process.executable },
      env,
      cwd: root,
      message: 'fixture-task',
      model: 'MiniMax-M4',
      effort: 'xhigh',
      mcpServers: [{ name: 'grigdesk-work', ...ipc.mcpServer }],
      signal: AbortSignal.timeout(25000),
    }));

    assert.equal(result.reply, 'ready');
    assert.deepEqual(await inspectCliLeases(lease), []);
  } finally {
    await ipc.close();
  }

  await fs.writeFile(entry, 'throw Error("replaced");');
  await assert.rejects(withExternalCliProcess(runtime.process, () =>
    promisify(execFile)(runtime.process.executable, ['--version'], { timeout: 15000 })), (error) => {
    assert.match(String((error as { stderr?: string }).stderr), /installation_changed/u);

    return true;
  });
  console.log('minimax-desktop-ok');
} finally {
  await fs.rm(root, { force: true, recursive: true });
}
