// Host-wrapper GLM для отвязанного этапа Factory: проверяет argv и identity этапа,
// закрепляет DSH ELF и запускает настоящий web-ход GLM со статусным MCP хоста.
// Ключ модели и текст prompt не попадают ни в argv статуса, ни в события wrapper-а.

import { promises as fs } from 'node:fs';
import path from 'node:path';

import type { ChatStep } from '../src/lib/chat/streamSteps.ts';
import { validateWorkdirPath } from '../src/lib/chat/workdir.ts';
import { glmZaiModelName } from '../src/lib/glm/contract.ts';
import { glmAccessError } from '../src/lib/glm/env.ts';
import { openFactoryInteraction } from '../src/lib/glm/factoryInteraction.ts';
import { GLM_FACTORY_STATUS_TOOLS, glmFactoryProjectMcpNameAllowed } from '../src/lib/glm/factoryPolicy.ts';
import type { GlmFactoryFilesystem } from '../src/lib/glm/factoryPolicy.ts';
import { prepareGlmRuntime, preparedGlmRuntime } from '../src/lib/glm/preparedRuntime.ts';
import { runGlmTurn } from '../src/lib/glm/runtime.ts';
import type { GlmTurnOptions } from '../src/lib/glm/runtime.ts';
import {
  assertFactoryTurnResult,
  emitRunnerEvent,
  factoryRunIdentity,
  factoryRunnerErrorEvent,
  factoryStatusEnvironment,
  parseRunnerArguments,
  readRunnerPrompt,
  redactRunnerError,
  validateRunnerPaths,
  writeRunnerLast,
} from '../src/lib/factoryProviderRunner.ts';
import { isDirectRun } from '../src/lib/helperEntry.ts';
import { helperCommand } from '../src/lib/runtimePaths.ts';
import { factoryStatusFailureCode } from '../src/lib/factory/statusDiagnostic.ts';

interface Arguments {
  bin: string;
  cwd: string;
  runDir: string;
  runtimeHome: string;
  promptFile: string;
  model: string;
  effort: string;
  filesystem: GlmFactoryFilesystem;
  runtimeIdentity?: string;
  runtimeVersion?: string;
  cacheDir?: string;
}

type GlmFactoryTurn = (options: GlmTurnOptions) => ReturnType<typeof runGlmTurn>;

const LABEL = 'GLM Factory';

/**
 * Общий разбор пар argv и режим ФС узла. Разрешён только modelRef маршрута zai.
 * Модель и уровень подтверждает закреплённый Harness до отправки prompt.
 */
function parseArguments(argv: readonly string[]): Arguments {
  const { values, required } = parseRunnerArguments(argv, LABEL, [
    '--bin', '--cwd', '--run-dir', '--runtime-home', '--prompt-file',
    '--model', '--effort', '--mode', '--runtime-identity', '--runtime-version', '--cache-dir',
  ]);
  const mode = required('--mode');

  if (mode !== 'state-only' && mode !== 'workspace-write') {
    throw new Error(`${LABEL}: режим не поддерживается: ${mode}`);
  }

  const model = required('--model');
  const effort = values.get('--effort') || '';

  if (!glmZaiModelName(model)) {
    throw glmAccessError('glm_model_mismatch', `${LABEL}: требуется modelRef маршрута zai`);
  }

  return {
    bin: required('--bin'),
    cwd: required('--cwd'),
    runDir: required('--run-dir'),
    runtimeHome: required('--runtime-home'),
    promptFile: required('--prompt-file'),
    model,
    effort,
    filesystem: mode,
    runtimeIdentity: values.get('--runtime-identity'),
    runtimeVersion: values.get('--runtime-version'),
    cacheDir: values.get('--cache-dir'),
  };
}

/**
 * Журнал сохраняет тип, имя и безопасный код ошибки статусного инструмента.
 * Аргументы, текст модели и необработанные ответы остаются в приватном журнале DSH.
 */
function stepEvent(step: ChatStep, pendingStatus: Set<string>): Record<string, unknown> | null {
  const id = typeof step.id === 'string' ? step.id : '';
  const relation = { id: step.id, ...(step.parent ? { parent: step.parent } : {}) };

  if (step.k === 'tool') {
    const name = String(step.name || '');

    if (id && GLM_FACTORY_STATUS_TOOLS.includes(name)) {
      pendingStatus.add(id);
    }

    return {
      event: 'tool_call',
      name,
      ...relation,
    };
  }
  if (step.k === 'note' && step.jobId) {
    return { event: 'job_settled', jobId: step.jobId, status: step.jobStatus, ...relation };
  }
  if (step.k !== 'res') {
    return null;
  }

  const statusCall = pendingStatus.delete(id);
  const statusFailure = statusCall && step.ok === false ? factoryStatusFailureCode(step.text) : undefined;

  return {
    event: 'tool_result',
    ok: step.ok,
    ...relation,
    ...(statusFailure ? { statusFailure } : {}),
  };
}

function errorCode(error: unknown): string {
  return String((error as { code?: unknown } | null)?.code || '') || 'glm_wrapper_error';
}

/** Разрешения хоста выбираются только по точному ключу этапа из его identity. */
function stageGrant(value: string | undefined, stage: string, setting: string): unknown {
  if (!value?.trim()) return undefined;

  let grants: unknown;

  try {
    grants = JSON.parse(value);
  } catch {
    throw glmAccessError('glm_factory_context_invalid', `Неверный JSON настройки ${setting}.`);
  }

  if (!grants || typeof grants !== 'object' || Array.isArray(grants)) {
    throw glmAccessError('glm_factory_context_invalid', `Настройка ${setting} требует объект с ключами этапов.`);
  }

  return Object.hasOwn(grants, stage) ? (grants as Record<string, unknown>)[stage] : undefined;
}

/** Служебные каталоги выходят за пределы выдачи дополнительных корней записи. */
async function stageWritableRoots(selection: unknown, reserved: Array<string | undefined>) {
  if (selection === undefined) return [];

  if (!Array.isArray(selection) || selection.some((dir) => typeof dir !== 'string')) {
    throw glmAccessError('glm_factory_context_invalid', 'Для этапа GLM требуется список абсолютных папок.');
  }
  if (!selection.length) return [];

  const roots = await Promise.all(selection.map((dir) => validateWorkdirPath(dir)));
  const protectedPaths = reserved.filter((dir): dir is string => typeof dir === 'string' && path.isAbsolute(dir));
  const privateRoots = await Promise.all(protectedPaths.map(async (dir) => {
    const absolute = path.resolve(dir);

    return fs.realpath(absolute).catch((error) => {
      if (error.code !== 'ENOENT') throw error;

      return absolute;
    });
  }));
  const inside = (parent: string, child: string) => {
    const relative = path.relative(parent, child);

    return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
  };

  if (roots.some((dir) => privateRoots.some((reservedDir) => inside(dir, reservedDir) || inside(reservedDir, dir)))) {
    throw glmAccessError('glm_factory_context_invalid', 'Дополнительная папка пересекается со служебным каталогом.');
  }

  return [...new Set(roots)];
}

/**
 * Wrapper закрепляет DSH ELF до model call и сверяет его с descriptor preflight движка.
 * Тестовая зависимость runTurn вызывает тот же упакованный runGlmTurn с DI модели.
 */
export async function runGlmFactory(
  argv = process.argv.slice(2),
  env = process.env,
  deps: { runTurn?: GlmFactoryTurn; emit?: typeof emitRunnerEvent } = {},
): Promise<void> {
  const args = await validateRunnerPaths(parseArguments(argv), LABEL);
  const identity = factoryRunIdentity(env, LABEL);

  if (args.filesystem === 'state-only'
    && (!env.STATE_DIR || !path.isAbsolute(env.STATE_DIR)
      || await fs.realpath(env.STATE_DIR) !== args.cwd)) {
    throw glmAccessError('glm_factory_context_invalid', `${LABEL}: cwd должен совпадать с STATE_DIR`);
  }

  // Этап идёт в режиме службы (api или coding-plan — policy-v2, 29.10.2026): ключ
  // активного режима подставит runGlmTurn через buildGlmChildEnv, допуск по metadata DSH
  // сверяет resolveGlmAccess. Здесь только валидация значения до похода в runtime.
  if (env.GRIGDESK_GLM_API_MODE !== 'api' && env.GRIGDESK_GLM_API_MODE !== 'coding-plan') {
    throw glmAccessError('glm_factory_mode_unsupported', `${LABEL}: нужен режим доступа api или coding-plan`);
  }

  const config = {
    deepseekRuntimeMode: 'binary' as const,
    deepseekBin: args.bin,
    deepseekCacheDir: args.cacheDir || env.GRIGDESK_DEEPSEEK_CACHE_DIR || undefined,
    glmRuntimeHome: args.runtimeHome,
  };
  const preparedRuntime = await prepareGlmRuntime(config, { signal: AbortSignal.timeout(15000) });
  const runtime = await preparedGlmRuntime(config, preparedRuntime);

  if ((args.runtimeIdentity && args.runtimeIdentity !== runtime.identity)
      || (args.runtimeVersion && args.runtimeVersion !== runtime.runtimeVersion)) {
    throw glmAccessError('glm_runtime_changed', `${LABEL}: runtime изменился после preflight`);
  }

  const publish = deps.emit || emitRunnerEvent;
  const prompt = await readRunnerPrompt(args.promptFile, LABEL);
  const controller = new AbortController();
  let interruptedBySignal = false;
  const cancel = () => {
    interruptedBySignal = true;
    controller.abort();
  };

  process.once('SIGTERM', cancel);
  process.once('SIGINT', cancel);
  publish({
    event: 'glm_start',
    mode: args.filesystem,
    model: args.model,
  });

  try {
    const status = helperCommand('factory-status-mcp', []);
    const runTurn = deps.runTurn || ((options: GlmTurnOptions) => runGlmTurn(options, { env }));
    const nativeTools = env.GRIGDESK_GLM_FACTORY_NATIVE_TOOLS === '1';
    const directAccess = nativeTools && args.filesystem === 'workspace-write';
    const scopedAccess = directAccess && process.platform === 'linux';
    const interactive = nativeTools && env.GRIGDESK_GLM_FACTORY_INTERACTION === '1' && process.platform === 'linux';
    const projectMcp = scopedAccess && interactive
      ? stageGrant(env.GRIGDESK_GLM_FACTORY_PROJECT_MCP, identity.stage, 'GRIGDESK_GLM_FACTORY_PROJECT_MCP') : undefined;

    if (projectMcp !== undefined && !glmFactoryProjectMcpNameAllowed(projectMcp)) {
      throw glmAccessError('glm_factory_context_invalid', 'Недопустимое имя проектного MCP этапа GLM.');
    }

    const writableRoots = scopedAccess ? await stageWritableRoots(
      stageGrant(env.GRIGDESK_GLM_FACTORY_WRITE_DIRS, identity.stage, 'GRIGDESK_GLM_FACTORY_WRITE_DIRS'),
      [env.GRIGDESK_HOME, env.STATE_DIR, env.FACTORY_CONTROL_ROOT, args.runDir, config.deepseekCacheDir],
    ) : [];
    const interaction = interactive ? await openFactoryInteraction(String(env.FACTORY_CONTROL_ROOT ?? ''),
        [args.cwd, args.runDir, ...writableRoots], {
          ...identity,
          attempt: String(env.FACTORY_RUN_ATTEMPT ?? ''),
          node: String(env.FACTORY_RUN_NODE ?? ''),
        }, controller.signal, projectMcp) : undefined;
    const pendingStatus = new Set<string>();
    const result = await runTurn({
      config,
      preparedRuntime,
      message: prompt,
      model: args.model,
      effort: args.effort,
      cwd: args.cwd,
      signal: controller.signal,
      chatKey: `factory:${identity.task}:${identity.stage}:${identity.runId}:${identity.epoch}`,
      factory: true,
      factoryContext: {
        ...identity,
        filesystem: args.filesystem,
        ...(nativeTools ? { nativeTools: true as const } : {}),
        ...(nativeTools && env.GRIGDESK_GLM_FACTORY_SCHEDULE_STAGE === identity.stage
          ? { schedule: true as const } : {}),
        ...(interaction ? { interaction: true as const } : {}),
        ...(interaction && env.GRIGDESK_GLM_FACTORY_PLAN_STAGE === identity.stage ? { plan: true as const } : {}),
        ...(directAccess && env.GRIGDESK_GLM_FACTORY_DIRECT_SSH === '1' ? { directSsh: true as const } : {}),
        ...(directAccess && env.GRIGDESK_GLM_FACTORY_DIRECT_DB === '1' ? { directDb: true as const } : {}),
        ...(writableRoots.length ? { writableRoots } : {}),
        ...(projectMcp ? { projectMcp } : {}),
        ...(args.filesystem === 'state-only' ? { stateDir: args.cwd } : {}),
        statusServer: {
          name: 'factory-status',
          command: status.command,
          args: status.args,
          env: factoryStatusEnvironment(env),
        },
      },
      onPermission: interaction,
      onSessionCreated: () => {
        publish({ event: 'session_created' });
      },
      onStep: (step) => {
        const event = stepEvent(step, pendingStatus);

        if (event) {
          publish(event);
        }
      },
    });

    await writeRunnerLast(args.runDir, result.reply || '');

    // Внешний timeout/stop уже выбрал терминальный исход: ответ после сигнала не становится успехом.
    if (interruptedBySignal) {
      return;
    }

    assertFactoryTurnResult(result, 'glm_turn_failed', `${LABEL}: ошибка модели`);

    publish({
      event: 'result',
      stopReason: (result as { emptyRun?: boolean }).emptyRun ? 'empty' : 'end_turn',
    });
  } finally {
    process.removeListener('SIGTERM', cancel);
    process.removeListener('SIGINT', cancel);
  }
}

/**
 * Явный helper entry вызывает тот же wrapper и сохраняет протокол отказа wrapper_error.
 * Библиотечный import runGlmFactory сам не начинает ход и не читает argv запуска.
 */
export async function main(argv = process.argv.slice(2)): Promise<void> {
  try {
    await runGlmFactory(argv);
  } catch (error) {
    const message = redactRunnerError(error, [process.env.ZAI_API_KEY, process.env.ZAI_CODING_API_KEY]);

    emitRunnerEvent(factoryRunnerErrorEvent(error, errorCode(error), message));
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}

if (isDirectRun(import.meta.url)) {
  void main();
}
