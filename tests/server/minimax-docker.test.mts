import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { createGuardedCommandTool } from '../../server/src/lib/executors/guardedCommandTool.ts';
import {
  createWorkIpc, dispatchWorkRequest, type WorkToolsPort,
} from '../../server/src/lib/executors/workIpc.ts';
import {
  dockerMinimaxCommand, minimaxDockerHost, resolveMinimaxDocker,
} from '../../server/src/lib/minimax/factoryDocker.ts';
import {
  assertMinimaxRoots, buildMinimaxFactoryLaunch, checkMinimaxCommandMounts,
  minimaxCommandRunner, probeMinimaxFactory,
} from '../../server/src/lib/minimax/factorySandbox.ts';
import { minimaxStagePrompt } from '../../server/src/lib/minimax/factoryTools.ts';
import { runMinimaxTurn } from '../../server/src/lib/minimax/runtime.ts';

test('Docker для MiniMax использует локальный движок независимо от контекста', () => {
  const env = {
    PATH: '/project/bin',
    DOCKER_HOST: 'tcp://unrelated.invalid:2375',
    DOCKER_CONTEXT: 'remote',
    SystemRoot: 'D:\\Windows',
  };

  assert.deepEqual(minimaxDockerHost('win32', env), {
    command: 'D:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe',
    endpoint: 'npipe:////./pipe/docker_engine',
  });
  assert.deepEqual(minimaxDockerHost('darwin', env), {
    command: '/Applications/Docker.app/Contents/Resources/bin/docker',
    endpoint: 'unix:///var/run/docker.sock',
  });
  assert.throws(() => minimaxDockerHost('freebsd', env), { code: 'minimax_sandbox_unavailable' });
});

test('MiniMax запрещает запуск без изоляции и пересечение корней', async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'minimax-roots-')));
  const state = path.join(base, 'state');
  const home = path.join(base, 'account');

  t.after(() => fs.rm(base, { recursive: true, force: true }));
  await fs.mkdir(state);
  await fs.mkdir(home);
  await assert.rejects(resolveMinimaxDocker({ GRIGDESK_MINIMAX_SANDBOX: 'none' }, base), {
    code: 'minimax_sandbox_unavailable',
  });
  await assert.rejects(assertMinimaxRoots({
    home,
    state,
    worktree: base,
    mode: 'state-only',
  }), {
    code: 'minimax_roots_invalid',
  });
});

test('Docker на текущей ОС проводит ACP и MCP через настоящий контейнер без провайдера', {
  timeout: 90000,
  skip: process.env.GRIGDESK_TEST_MINIMAX_DOCKER !== '1',
}, async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'МиниМакс, ACP ')));
  const home = path.join(base, 'account');
  const worktree = path.join(base, 'worktree');
  const state = path.join(base, 'state');
  const runtimeHome = path.join(state, 'logs', 'runtime');
  const probe = path.join(base, 'probe');
  const pkg = path.join(base, 'node_modules', '@minimax-ai', 'code');
  const bin = path.join(pkg, 'cli.js');
  const source = fileURLToPath(new URL('../engine/fixtures/minimax-acp.mjs', import.meta.url));

  t.after(() => fs.rm(base, { recursive: true, force: true }));

  for (const dir of [worktree, runtimeHome, probe, path.join(home, 'auth'), path.join(pkg, 'node_modules')]) {
    await fs.mkdir(dir, { recursive: true });
  }

  await fs.writeFile(path.join(home, 'auth', 'auth.json'), '{}');
  await fs.writeFile(path.join(pkg, 'package.json'), '{"type":"module"}');
  await fs.copyFile(source, bin);
  await fs.writeFile(path.join(worktree, 'fixture'), 'original');

  const docker = await resolveMinimaxDocker({
    ...process.env,
    GRIGDESK_MINIMAX_SANDBOX: 'docker',
  }, runtimeHome);

  assert.ok(docker);
  await probeMinimaxFactory(bin, home, probe, docker);

  const roots = {
    home,
    state,
    worktree,
    mode: 'state-only',
    docker,
  } as const;
  const commands = createGuardedCommandTool({
    cwd: state,
    env: {},
    settings: { blockDirectSsh: true, blockDirectDb: true },
    permissionMode: 'sandbox',
    commandsAllowed: true,
    nativeGuard: async () => true,
    authorize: async () => ({ allow: true }),
    run: minimaxCommandRunner(roots),
  });
  const calls: string[] = [];
  const workTools: WorkToolsPort = {
    descriptors: [...commands.descriptors, { name: 'stage_progress' }, { name: 'stage_result' }],
    /**
     * Статус здесь записывается в памяти для переносимости на Windows и macOS.
     * Команды проходят обычную политику и получают отдельную песочницу.
     */
    async invoke(name, input) {
      calls.push(name);

      return name === 'run_command' ? commands.invoke(name, input) : { ok: true };
    },
  };
  const ipc = await createWorkIpc({ workTools });
  const relay = (request: unknown) => dispatchWorkRequest(workTools, ipc.nonce, request);

  try {
    const result = await runMinimaxTurn({
      config: {
        minimaxBin: bin,
        minimaxHome: home,
        chatsDir: runtimeHome,
      },
      cwd: state,
      message: minimaxStagePrompt('Подтвердите проверку', roots, false),
      signal: AbortSignal.timeout(45000),
      model: 'MiniMax-M4',
      effort: 'xhigh',
      deps: {
        factory: true,
        buildLaunch: () => buildMinimaxFactoryLaunch({
          home,
          bin,
          docker,
          cwd: state,
          runtimeHome,
          ipc: { ...ipc, relay },
        }),
      },
    });

    assert.equal(result.reply, 'ready');
    assert.deepEqual(calls, ['run_command', 'run_command', 'stage_progress', 'stage_result']);
    assert.equal(await fs.readFile(path.join(state, 'agent.txt'), 'utf8'), 'ok');
    assert.equal(await fs.readFile(path.join(worktree, 'fixture'), 'utf8'), 'original');
    await assert.rejects(fs.access(path.join(home, 'session.test')), { code: 'ENOENT' });
  } finally {
    await commands.close();
    await ipc.close();
  }
});

test('Команды Docker не видят сеть, профиль, журналы и .env, соблюдают права и остановку', {
  timeout: 60000,
  skip: process.env.GRIGDESK_TEST_MINIMAX_DOCKER !== '1',
}, async (t) => {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'МиниМакс, тест ')));
  const state = path.join(base, 'state');
  const worktree = path.join(base, 'checkout');
  const home = path.join(base, 'account');
  const runtime = path.join(state, 'logs', 'runtime');

  t.after(() => fs.rm(base, { recursive: true, force: true }));
  await fs.mkdir(runtime, { recursive: true });
  await fs.mkdir(home);
  await fs.mkdir(path.join(worktree, '.git'), { recursive: true });
  await fs.writeFile(path.join(worktree, '.env.local'), 'private');
  await fs.writeFile(path.join(worktree, 'fixture'), 'original');

  const docker = await resolveMinimaxDocker({
    ...process.env,
    GRIGDESK_MINIMAX_SANDBOX: 'docker',
    DOCKER_HOST: 'tcp://unrelated.invalid:2375',
    MINIMAX_API_KEY: 'private',
  }, runtime);

  assert.ok(docker);
  assert.match(docker.image, /^sha256:[a-f0-9]{64}$/u);
  assert.equal(docker.env.MINIMAX_API_KEY, undefined);

  const roots = {
    home,
    state,
    worktree,
    docker,
  };
  const writer = minimaxCommandRunner({ ...roots, mode: 'workspace-write' });
  const reader = minimaxCommandRunner({ ...roots, mode: 'state-only' });
  const args = ['--noprofile', '--norc', '-c'];
  const common = [
    'set -e',
    'test ! -e /state/logs/runtime',
    'test ! -e /var/run/docker.sock',
    'test ! -e /minimax/auth',
    'test -z "$MINIMAX_API_KEY$DOCKER_HOST$FACTORY_STATUS_BIN"',
    'test "$(ls /sys/class/net)" = lo',
    'test ! -s "$GRIGDESK_WORKTREE/.env.local"',
    'test ! -w "$GRIGDESK_WORKTREE/.git"',
  ];
  const options = { timeoutMs: 12000 };

  for (const mode of ['state-only', 'workspace-write'] as const) {
    await checkMinimaxCommandMounts({ ...roots, mode }, AbortSignal.timeout(16000));
  }

  const checked = await reader('/bin/bash', [...args, [...common,
    'test "$PWD" = "$STATE_DIR"',
    'test ! -w "$GRIGDESK_WORKTREE/fixture"',
    'echo ready > result',
  ].join('\n')], options);

  assert.equal(checked.code, 0, checked.stderr);
  assert.equal(await fs.readFile(path.join(state, 'result'), 'utf8'), 'ready\n');

  const edited = await writer('/bin/bash', [...args, [...common,
    'test "$PWD" = "$GRIGDESK_WORKTREE"',
    'echo ok > fixture',
  ].join('\n')], options);

  assert.equal(edited.code, 0, edited.stderr);
  assert.equal(await fs.readFile(path.join(worktree, 'fixture'), 'utf8'), 'ok\n');
  assert.equal(await fs.readFile(path.join(worktree, '.env.local'), 'utf8'), 'private');

  const stop = new AbortController();
  const running = writer('/bin/bash', [
    ...args, 'echo started > started; sleep 3; echo late > late',
  ], { ...options, signal: stop.signal });

  try {
    for (let count = 0; count < 150; count += 1) {
      if (await fs.stat(path.join(worktree, 'started')).catch(() => null)) {
        break;
      }

      await delay(50);
    }

    await fs.access(path.join(worktree, 'started'));
  } finally {
    stop.abort();
  }

  assert.equal((await running).aborted, true);

  const timed = await writer('/bin/bash', [...args, 'sleep 10'], { timeoutMs: 1500 });

  assert.equal(timed.timedOut, true);
  await delay(1700);
  await assert.rejects(fs.access(path.join(worktree, 'late')), { code: 'ENOENT' });

  // В живом канале молчание Bash не завершает команду. Без служебных строк
  // тот же процесс должен закрыться до записи, даже если Docker не передал EOF.
  const live = await reader('/bin/bash', [...args, 'sleep 7; echo ok'], options);

  assert.equal(live.stdout.trim(), 'ok');

  const orphan = await dockerMinimaxCommand(docker, { ...roots, mode: 'workspace-write' });
  const child = spawn(orphan.command, orphan.args, {
    env: orphan.env,
    cwd: orphan.cwdReal,
    windowsHide: true,
    timeout: 15000,
    killSignal: 'SIGKILL',
  });

  try {
    const closed = once(child, 'close');

    child.stdin.write(JSON.stringify({
      argv: [...args, 'echo waiting > waiting; sleep 9; echo late > late'],
      timeout: 20000,
    }) + '\n');
    assert.equal((await closed)[0], 125);
    await fs.access(path.join(worktree, 'waiting'));
    await assert.rejects(fs.access(path.join(worktree, 'late')), { code: 'ENOENT' });
  } finally {
    await orphan.cleanup();
  }
});
