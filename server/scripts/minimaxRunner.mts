import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { configureWindowsProcessIdentity } from '../../shared/node/windowsProcessIdentity.ts';
import { configureDarwinProcessHelper } from '../../shared/node/processIdentity.ts';
import {
  emitRunnerEvent,
  factoryRunIdentity,
  factoryRunnerErrorEvent,
  parseRunnerArguments,
  readRunnerPrompt,
  validateRunnerPaths,
  writeRunnerLast,
} from '../src/lib/factoryProviderRunner.ts';
import { factoryStatusCommands } from '../src/lib/factoryRuntime.ts';
import { windowsFactoryExecutable } from '../src/lib/factoryWindowsFiles.ts';
import { isDirectRun } from '../src/lib/helperEntry.ts';
import { resolveMinimaxDocker } from '../src/lib/minimax/factoryDocker.ts';
import {
  assertMinimaxRoots,
  buildMinimaxFactoryLaunch,
  checkMinimaxCommandMounts,
  minimaxAccount,
  probeMinimaxFactory,
} from '../src/lib/minimax/factorySandbox.ts';
import { createMinimaxFactoryTools, minimaxStagePrompt } from '../src/lib/minimax/factoryTools.ts';
import { runMinimaxTurn } from '../src/lib/minimax/runtime.ts';
import { reserveFactoryCli } from '../src/lib/providerInstall/factoryCliLease.ts';

const LABEL = 'MiniMax Code';
const COMMON = ['--bin', '--cli-descriptor'];
const STAGE = ['--cwd', '--run-dir', '--runtime-home', '--prompt-file', '--mode', '--model', '--effort'];

/**
 * Перед подключением к аккаунту или рабочему IPC сверяем все пути с текущей эпохой.
 * Команды получают корни только от хоста, модель не может выбрать другую папку.
 */
async function runStage(
  args: ReturnType<typeof parseRunnerArguments>,
  bin: string,
  home: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  const identity = factoryRunIdentity(env, LABEL);

  factoryStatusCommands(env);

  const state = env.FACTORY_STATE ?? '';
  const worktree = env.GRIGDESK_MINIMAX_WORKTREE ?? '';
  const runDir = path.join(state, 'logs', 'runs', 't' + identity.task, identity.stage, identity.runId);
  const request = path.join(runDir, 'control-requests');
  const mode = args.required('--mode');
  const model = args.required('--model');
  const effort = args.values.get('--effort');
  const paths = await validateRunnerPaths({
    bin,
    cwd: args.required('--cwd'),
    runDir: args.required('--run-dir'),
    runtimeHome: args.required('--runtime-home'),
    promptFile: args.required('--prompt-file'),
  }, LABEL, 'minimax');

  if ((mode !== 'state-only' && mode !== 'workspace-write')
    || paths.cwd !== (mode === 'state-only' ? state : worktree)
    || ['.', '..'].includes(identity.runId) || state !== env.STATE_DIR || runDir !== paths.runDir
    || env.FACTORY_STATUS_REQUEST_DIR !== request || await fs.realpath(request) !== request
    || paths.runtimeHome !== path.join(runDir, 'minimax', 'runtime')
    || paths.promptFile !== path.join(runDir, 'minimax', 'prompt.md')) {
    throw new Error('Неверные пути этапа MiniMax Code.');
  }

  const roots = {
    home,
    state,
    worktree,
    mode,
  } as const;

  await assertMinimaxRoots(roots);

  const prompt = await readRunnerPrompt(paths.promptFile, LABEL);

  await fs.mkdir(paths.runtimeHome, { mode: 0o700 });

  const docker = await resolveMinimaxDocker(env, paths.runtimeHome);
  const sandbox = { ...roots, docker };

  await checkMinimaxCommandMounts(sandbox, signal);

  const tools = await createMinimaxFactoryTools(env, sandbox, signal);
  let lastActivity = 0;

  try {
    const result = await runMinimaxTurn({
      config: {
        minimaxBin: bin,
        minimaxHome: home,
        chatsDir: paths.runtimeHome,
      },
      message: minimaxStagePrompt(prompt, sandbox, tools.ipc.browser),
      cwd: paths.cwd,
      signal,
      model,
      effort,
      mcpServers: [tools.ipc.mcpServer],
      onPermission: tools.permission,
      // Таймер простоя видит настоящие сообщения ACP. Сам текст, включая рассуждения,
      // не попадает в события, а в тишине никаких периодических отметок нет.
      onActivity() {
        const now = Date.now();

        if (now - lastActivity >= 15_000) {
          lastActivity = now;
          emitRunnerEvent({ event: 'minimax_activity' });
        }
      },
      onSessionCreated() {
        tools.activate();
        emitRunnerEvent({
          event: 'minimax_start',
          model,
          effort: effort || '',
        });
      },
      deps: {
        factory: true,
        buildLaunch: () => buildMinimaxFactoryLaunch({
          bin,
          home,
          cwd: paths.cwd,
          runtimeHome: paths.runtimeHome,
          docker,
          ipc: tools.ipc,
        }),
      },
    });

    signal.throwIfAborted();

    if (!tools.submitted()) {
      throw Object.assign(new Error('MiniMax Code не сдал результат этапа.'), { code: 'minimax_no_result' });
    }

    await writeRunnerLast(runDir, result.reply);
    emitRunnerEvent({
      event: 'result',
      model: result.actualModel,
      stopReason: 'end_turn',
      usage: result.turnTokens,
    });
  } finally {
    await tools.close();
  }
}

/**
 * Проверка и ход используют одну закреплённую копию CLI. В проверке не создаётся
 * сессия модели, в рабочем запуске модель не получает окружение оркестратора.
 */
async function runMinimaxFactory(argv: string[], env: NodeJS.ProcessEnv) {
  const probe = argv[0] === '--probe';
  const known = probe ? COMMON : [...COMMON, ...STAGE];
  const args = parseRunnerArguments(probe ? argv.slice(1) : argv, LABEL, known);
  const bin = args.required('--bin');
  const descriptor = args.values.get('--cli-descriptor');

  if (!probe && env.FACTORY_FORBID_LIVE === '1') {
    throw new Error('Автономная проверка не запускает модель MiniMax Code.');
  }
  if (descriptor !== undefined) {
    await reserveFactoryCli(descriptor, 'minimax', bin);
  } else if (process.platform === 'win32') {
    configureWindowsProcessIdentity(windowsFactoryExecutable());
  } else if (process.platform === 'darwin') {
    await configureDarwinProcessHelper(
      env.FACTORY_DARWIN_PROCESS_HELPER ?? '', env.FACTORY_DARWIN_PROCESS_HELPER_SHA256 ?? '',
    );
  }

  const home = await minimaxAccount(env);

  if (probe) {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'minimax-probe-'));

    try {
      await probeMinimaxFactory(bin, home, temp, await resolveMinimaxDocker(env, temp));
      process.stdout.write('minimax-acp-ready\n');
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }

    return;
  }

  const controller = new AbortController();
  const cancel = () => controller.abort();

  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);

  try {
    await runStage(args, bin, home, env, controller.signal);
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}

/**
 * В журнал идут только фиксированные сообщения. Отказ входа до передачи задачи
 * имеет выделенный код выхода и маркер для строгой проверки в Go.
 */
export async function main(argv = process.argv.slice(2)) {
  try {
    await runMinimaxFactory(argv, process.env);
  } catch (error) {
    const failure = error as { code?: string; retryState?: string };
    const auth = failure.code === 'auth_required' && failure.retryState === 'pre_prompt';
    const messages = new Map([
      ['auth_required', 'MiniMax Code требует входа через mcode login.'],
      ['minimax_acp_protocol_mismatch', 'Проверьте версию MiniMax Code для конвейера.'],
      ['minimax_permission_unconfirmed', 'MiniMax Code не подтвердил режим прав этапа.'],
      ['minimax_provider_unconfirmed', 'Не подтверждена модель подписки MiniMax Code.'],
      ['minimax_model_unconfirmed', 'MiniMax Code не подтвердил модель этапа.'],
      ['minimax_effort_unconfirmed', 'MiniMax Code не подтвердил усилие этапа.'],
      ['minimax_turn_incomplete', 'MiniMax Code не подтвердил завершение хода на выбранной модели.'],
      ['minimax_sandbox_unavailable', 'Проверьте bubblewrap или Docker с образом grigdesk-minimax:1.'],
      ['minimax_mounts_unavailable', 'Проверьте доступ Docker к папкам проекта и состояния.'],
      ['minimax_storage_busy', 'MiniMax Code не смог открыть SQLite. Проверьте папку данных.'],
      ['minimax_roots_invalid', 'Проверьте отдельные каталоги проекта, состояния и входа MiniMax Code.'],
      ['minimax_no_result', 'MiniMax Code не сдал результат через stage_result.'],
    ]);
    const code = messages.has(failure.code || '') ? String(failure.code) : 'minimax_wrapper_error';
    const message = messages.get(code) ?? 'MiniMax Code не подтвердил выполнение этапа.';

    emitRunnerEvent({
      ...factoryRunnerErrorEvent(null, code, message),
      ...auth ? { phase: 'pre_prompt' } : {},
    });
    process.exitCode = auth ? 77 : 1;
  }
}

if (isDirectRun(import.meta.url)) {
  void main();
}
