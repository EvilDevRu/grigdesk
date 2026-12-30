import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

import { ArbiterConversationError } from '../../../../shared/pipeline/arbiterConversation.ts';
import type { ApplyReceipt, StopIdentity } from '../../../../shared/pipeline/arbiterConversation.ts';
import { ArbiterConversationService } from '../../lib/arbiterConversationService.ts';
import type { ArbiterAutomation } from '../../lib/arbiterConversationService.ts';
import { ArbiterConversationApply } from '../../lib/arbiterConversationApply.ts';
import { ARBITER_TURN_LIMIT_MS } from '../../lib/arbiterConversationRunner.ts';
import { ArbiterGate, decodeGateDecision, gateSchema } from '../../lib/arbiterGate.ts';
import type { ArbiterConversationStore } from '../../lib/arbiterConversationStore.ts';
import { readArbiterAssignment, readArbiterStopContext } from '../../lib/arbiterStopContext.ts';
import { probeFactoryArbiterCapability, probeFactoryGotoCapability }
  from '../../lib/factoryRuntimeCapabilities.ts';
import { prepareFactoryRouteLaunch, selectedFactoryRuntimeConfig } from '../../lib/factoryLaunch.ts';
import { readExistingFactoryRuntimePin } from '../../lib/factoryRuntimePins.ts';
import { resolveRunnerState } from '../../lib/runnerState.ts';
import { ARBITER_ACTOR, normalizeArbiterSettings, resolveArbiterTarget } from '../../lib/factoryArbiter.ts';
import { automaticCandidate, readArbiterSettings } from '../../lib/factoryArbiterWatch.ts';
import { resolveInboxTriageTarget } from '../../lib/inbox/triage.ts';
import { resolveModelRef } from '../../lib/chat/modelRef.ts';
import { applyChatSpeed } from '../../lib/chat/speed.ts';
import { getModelsRegistry } from '../../lib/modelsRegistry.ts';
import { runRouteDecision, routeGateArgs, routeGotoArgs, routeResumeArgs }
  from '../../lib/factoryRouteCli.ts';
import { dataPath } from '../../../../shared/runtime/dataHome.ts';
import { config as runtimeConfig } from '../../config.ts';
import type { FactoryModuleOptions } from './index.ts';
import type { ArbiterExecutor } from '../../lib/factoryArbiter.ts';
import type { FastifyInstance } from 'fastify';
import { registerArbiterConversationRoutes } from './arbiterConversationRoutes.ts';

const execute = promisify(execFile);
const speedUnavailable = 'Скорость арбитра недоступна для выбранной модели. Проверьте настройки.';

type Trusted = Awaited<ReturnType<FactoryModuleOptions['factoryState']['readTrustedAttempt']>>;

/**
 * После явной перепривязки у остановки нет закреплённого движка, а проверка
 * возможностей его только читает. Готовим обычный запуск точной попытки без
 * создания процесса. Допуск к модели и решению по-прежнему проверит наблюдатель.
 */
export async function prepareReboundArbiter(options: FactoryModuleOptions, trusted: Trusted) {
  const { config, factoryState, prefs, arbiterCooldown } = options;
  const head = trusted.stageIdentity?.headEventHash;
  const settings = readArbiterSettings(prefs);

  if (!head || !arbiterCooldown || !settings || !(settings.autoGates || settings.autoApply)) {
    return false;
  }

  const { task, profile, attempt } = trusted;
  const current = await factoryState.getTaskSummary(task);

  if (current.arbiterHead !== head || !(current.arbiterGate || settings.autoApply)
    || !automaticCandidate(current, settings)) {
    return false;
  }

  await prepareFactoryRouteLaunch(config, routeResumeArgs(config, {
    task,
    profile,
    attempt,
  }));
  arbiterCooldown.runtimeRebound(task, head);

  return true;
}

/**
 * Читаем закрепление именно проверенной попытки без миграции и нового выбора движка.
 * Одно и то же закрепление нужно для разбора среды и подтверждения запуска.
 */
function readAttemptPin(config: FactoryModuleOptions['config'], trusted: Trusted) {
  return readExistingFactoryRuntimePin({
    controlRoot: config.factoryControlDir,
    stateRoot: config.stateDir,
    profileRoot: config.profilesDir,
    cacheDir: config.runtime?.cacheDir
      ?? dataPath(config.dataHome ?? runtimeConfig.dataHome, 'serverRuntime'),
    task: trusted.task,
    attempt: trusted.attempt,
    profile: trusted.profile || '',
  });
}

/**
 * Для диагностики берём последнего исполнителя этапа, а не модель следующего запуска.
 * Проекция той же попытки даёт только подсказку. Она не выдаёт прав на переход.
 * Отсутствие проекции или привязки оставляет соответствующие сведения неизвестными.
 */
async function readArbiterEnvironment(options: FactoryModuleOptions, trusted: Trusted, runKey?: string) {
  const { config, factoryState } = options;
  const [pin, projection] = await Promise.all([
    readAttemptPin(config, trusted).catch(() => null),
    runKey ? factoryState.readRegistry(trusted.task).catch(() => null) : null,
  ]);
  const actual = runKey && projection?.registry.ATTEMPT_ID === trusted.attempt
    ? resolveRunnerState({}, projection.registry, runKey).actual : null;

  return {
    workspaceMode: trusted.workspaceMode,
    workspaceCount: trusted.repositories.length,
    lastStageRunner: actual && actual.length <= 64 ? actual : null,
    usesServerEnginePath: pin ? pin.engineBin === (config.runtime?.engineBin ?? config.factoryBin) : null,
  };
}

/**
 * Проверенный lifecycle связывает запуск с exact rewind и визитом выбранного узла.
 * Сам ready cursor и живой процесс соседнего визита не доказывают запуск этого этапа.
 */
async function visitStarted(options: FactoryModuleOptions, trusted: Trusted, receipt: ApplyReceipt) {
  const { config, factoryState } = options;
  const { registry } = await factoryState.readRegistry(trusted.task);

  if (registry.ATTEMPT_ID !== trusted.attempt
    || !factoryState.isDaemonAlive(registry.ORCH_PID, trusted.task)) {
    return false;
  }

  try {
    const pin = await readAttemptPin(config, trusted);

    if (!pin) {
      return false;
    }

    const engine = selectedFactoryRuntimeConfig(config, pin);
    const args = [
      trusted.task, 'lifecycle-read', '--control-dir', config.factoryControlDir, '--attempt', trusted.attempt,
    ];
    const result = await execute(engine.factoryBin, args, {
      timeout: 10_000,
      maxBuffer: 16 * 1024 * 1024,
      env: process.env,
    });

    return result.stdout.trim().split('\n').some((line) => {
      const event = JSON.parse(line);

      return event.kind === 'node_visit_started' && event.attemptId === trusted.attempt
        && event.nodeId === receipt.targetNode
        && event.details?.stageEventHash === receipt.stage.headEventHash;
    });
  } catch {
    return false;
  }
}

/**
 * Связывает старый HTTP-вход, watcher и новый диалог одним владельцем job и admission.
 * Выбор модели остаётся в общих адаптерах исполнителей, возврат — только в apply port.
 */
export async function registerArbiterConversationRuntime(
  fastify: FastifyInstance,
  options: FactoryModuleOptions,
  store: ArbiterConversationStore,
  executorResolver: (provider: string) => Promise<ArbiterExecutor | null>,
  resume: (trusted: Trusted) => Promise<{ ok: boolean; message?: string }>,
  withLock: ArbiterAutomation['withLock'],
  readDocument: (task: string, name: string) => Promise<string | null>,
) {
  const { config, factoryState, prefs, arbiterLive, arbiterCooldown } = options;
  const settings = () => normalizeArbiterSettings(prefs?.read()?.arbiter);
  const apply = new ArbiterConversationApply({
    store,
    controlDir: config.factoryControlDir,
    readTrusted: (task) => factoryState.readTrustedAttempt(task),
    goto: (identity, action, reason, expectedStage, actor) => runRouteDecision(config, routeGotoArgs(config, {
      task: identity.task,
      profile: identity.profile,
      attempt: identity.attempt,
      node: action.targetNode,
      reason,
      expectedStage,
      actor,
    })),
    resume,
    running: (trusted, receipt) => visitStarted(options, trusted, receipt),
    handoff: (task) => factoryState.beginHandoff(task),
  });
  const gate = new ArbiterGate({
    store,
    controlDir: config.factoryControlDir,
    routesDir: config.routesDir,
    canPublish: () => settings().autoPublish === true,
    state: factoryState,
    readDocument,
    commit: (identity, choice, expectedStage) => runRouteDecision(config, routeGateArgs(config, {
      task: identity.task,
      profile: identity.profile,
      attempt: identity.attempt,
      node: identity.node,
      decision: choice.decision,
      comment: choice.decision === 'rejected' ? choice.reason : '',
      actor: ARBITER_ACTOR,
      expectedStage,
    })),
    resume,
  });
  const automation: ArbiterAutomation = {
    settings,
    withLock,
    gate,
    verify: async (identity) => {
      const current = await factoryState.getTaskSummary(identity.task);

      if (current.arbiterHead !== identity.stageHeadHash || !automaticCandidate(current, settings(), true)
        || (identity.stop === 'gate') !== Boolean(current.arbiterGate)) {
        throw new ArbiterConversationError('not_arbitrable',
          'Остановка или разрешения изменились. Решение не применено.', 409);
      }

      const capability = await probeFactoryArbiterCapability(config, identity);

      return capability.status === 'supported' ? null : capability.message;
    },
    prepareGate: async (selected) => {
      const target = await resolveInboxTriageTarget({
        modelRef: {
          ...selected.modelRef,
          effort: selected.effort,
          speed: selected.speed,
        },
        modelsRegistry: () => getModelsRegistry(config),
        executorResolver,
        log: fastify.log,
      });
      const { ref, executor } = target;

      if (target.error === 'unsupported_speed') {
        throw new ArbiterConversationError(target.error, speedUnavailable, 409);
      }
      if (!target.ok || !ref || !executor?.runUntrusted) {
        throw new ArbiterConversationError(target.error || 'unsafe_model_provider',
          'Для ворот нужна модель с изолированным чтением текста.', 409);
      }

      return async (message, signal) => {
        const providers = prefs?.read()?.providerSettings as Record<string, unknown> | undefined;
        const run = () => executor.runUntrusted!({
          config,
          model: ref.model,
          message,
          outputSchema: gateSchema,
          effort: target.effort || undefined,
          providerSettings: providers?.[ref.provider] || {},
          signal,
          timeoutMs: ARBITER_TURN_LIMIT_MS,
          log: fastify.log,
        });
        const response = arbiterCooldown
          ? await arbiterCooldown.invoke(ref.provider, signal, run)
          : await run();

        return decodeGateDecision(response.reply);
      };
    },
  };
  /**
   * Отсутствие поддержанного stop отличается от недоступного trusted журнала.
   * Ошибка целостности никогда не разрешает применение по старой проекции.
   */
  const readContext = async (task: string) => {
    try {
      return await readArbiterStopContext(factoryState, config, task);
    } catch (error) {
      if (error instanceof ArbiterConversationError && error.code === 'not_arbitrable') {
        return null;
      }

      throw new ArbiterConversationError('attempt_integrity_failed',
        'Не удалось подтвердить данные текущей остановки. Обновите состояние.', 409);
    }
  };
  const service = new ArbiterConversationService({
    store,
    automation,
    factoryAdmission: options.factoryAdmission,
    readContext,
    capabilities: async (context) => ({
      ...await probeFactoryGotoCapability(config, context.identity), targets: context.targets,
    }),
    prepareRun: async (context, { automatic, autoApply }) => {
      const settings = normalizeArbiterSettings(prefs?.read()?.arbiter);
      const target = await resolveArbiterTarget({
        modelRef: { ...(settings.modelRef || {}), effort: settings.effort },
        config,
        modelsRegistry: () => getModelsRegistry(config),
        executorResolver,
        resolveRef: resolveModelRef,
        log: fastify.log,
      });

      if (!target.ok) {
        throw new ArbiterConversationError(target.error, target.message, 409);
      }

      const { identity } = context;
      const basis = autoApply ? await readArbiterAssignment(factoryState, identity.task) : null;
      const trusted = basis?.trusted ?? await factoryState.readTrustedAttempt(identity.task);
      const repos = trusted.repositories;

      if (trusted.attempt !== identity.attempt
        || trusted.stageIdentity?.headEventHash !== identity.stageHeadHash) {
        throw new ArbiterConversationError('stale_stop', 'Остановка уже изменилась.', 409);
      }

      if (!repos[0]) {
        throw new ArbiterConversationError(
          'arbiter_workspace_unavailable',
          'Рабочее дерево задачи недоступно.',
          409
        );
      }

      const providers = prefs?.read()?.providerSettings as Record<string, Record<string, unknown>>;
      let providerSettings;

      try {
        providerSettings = applyChatSpeed(
          target.executor, target.model, settings.speed || null, providers?.[target.ref.provider] || {},
        );
      } catch {
        throw new ArbiterConversationError('unsupported_speed', speedUnavailable, 409);
      }

      const executor: ArbiterExecutor = automatic && arbiterCooldown ? {
        run: (input) => arbiterCooldown.invoke(
          target.ref.provider, input.signal, () => target.executor.run(input),
        ),
      } : target.executor;

      return {
        executor,
        assignment: basis?.assignment,
        environment: context.evidence.verdict?.owner === 'environment'
          ? await readArbiterEnvironment(options, trusted, context.agentRunKey) : undefined,
        input: {
          config,
          cwd: repos[0].workspace,
          extraDirs: [...repos.slice(1).map((repo) => repo.workspace), config.stateDir],
          model: target.ref.model,
          effort: target.effort || undefined,
          permissionMode: target.permissionMode,
          providerSettings,
          log: fastify.log,
        },
      };
    },
    live: arbiterLive || undefined,
    onError: (error) => fastify.log.error(
      { err: error },
      'Не удалось сохранить или завершить разбор остановки'
    ),
    apply: (doc, operation, _controller, enabled) => apply.apply(doc, operation, enabled),
    resume: (doc, operation, body) => apply.resume(doc, operation, body),
    validateResume: (doc, body) => apply.validateResume(doc, body),
    recoverApply: (doc) => apply.recover(doc),
    observe: async (doc) => {
      if (doc.operations.some((row) => row.kind === 'apply' && row.outcome === 'unknown')) {
        await apply.recover(doc);
      }

      await apply.observe(doc);
    },
    owner: async (identity: StopIdentity) => {
      const attempt = path.join(config.factoryControlDir, 'protocol-v2/tasks',
        `t${identity.task}`, 'attempts', identity.attempt);
      const exists = await fs.lstat(attempt).then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
          return false;
        }

        throw error;
      });

      if (exists) {
        return 'present';
      }

      // Недоступный каталог не доказывает удаление; обе области должны прочитаться.
      const active = await fs.readdir(config.stateDir);
      const archived = await fs.readdir(path.join(
        config.stateDir,
        'archive'
      )).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
          return [];
        }

        throw error;
      });

      return [...active, ...archived].some((name) => name.startsWith(`t${identity.task}.`))
        ? 'present' : 'absent';
    },
  });

  await service.recover();
  registerArbiterConversationRoutes(fastify, service, { stateDir: config.stateDir });
  fastify.addHook('onClose', () => service.close());

  // Снимаем только отсрочку подготовки. Точный снимок expectedMobile уже
  // сверил общий допуск задачи. Выбор модели и решения остаётся у наблюдателя.
  fastify.post<{
    Params: { id: string };
    Body: { expectedMobile?: { headEventHash?: unknown }; retryUntil?: unknown };
  }>('/api/tasks/:id/arbiter-conversations/retry', async (request, reply) => {
    const task = request.params.id;
    const { expectedMobile, retryUntil } = request.body || {};
    const head = expectedMobile?.headEventHash;

    if (typeof head !== 'string' || typeof retryUntil !== 'number' || !Number.isSafeInteger(retryUntil)
      || Object.keys(request.body).some((key) => key !== 'expectedMobile' && key !== 'retryUntil')) {
      return reply.code(400).send({ error: 'invalid_request' });
    }

    const current = await factoryState.getTaskSummary(task);
    const selected = readArbiterSettings(prefs);

    if (current.arbiterHead !== head || !selected || !automaticCandidate(current, selected)
      || !arbiterCooldown?.retrySetup(task, head, retryUntil, selected.modelRef?.provider)) {
      return reply.code(409).send({
        error: 'state_changed',
        message: 'Условия автоматического разбора изменились. Обновите карточку.',
      });
    }

    return reply.code(202).send({ ok: true, outcome: 'scheduled' });
  });

  /**
   * Старый адрес запускает тот же durable разбор, которым владеет новый диалог.
   * Completion остаётся внутреннему watcher, HTTP подтверждает только сохранённую операцию.
   */
  const runArbitration = async (task: string, reply: {
    code: (status: number) => { send: (body: unknown) => unknown };
  }, { actor = 'human', head }: { actor?: string; head?: string } = {}) => {
    try {
      if (actor === 'auto') {
        const summary = await factoryState.getTaskSummary(task);

        if (!head || summary.arbiterHead !== head || !automaticCandidate(summary, settings())) {
          throw new ArbiterConversationError('not_arbitrable', 'Остановка уже изменилась.', 409);
        }

        if (summary.arbiterGate) {
          return await service.startGate(task, head);
        }
      }

      const current = await service.current(task);

      if (!current.identity || (head && current.identity.stageHeadHash !== head)) {
        throw new ArbiterConversationError('not_arbitrable', 'Сейчас нет остановки для разбора.', 409);
      }

      return await service.start(
        task,
        {
          requestId: randomUUID(),
          expectedStop: current.identity
        },
        actor === 'auto'
      );
    } catch (error) {
      const failure = error instanceof ArbiterConversationError ? error
        : new ArbiterConversationError('arbiter_run_failed', 'Разбор не удалось начать.', 503);

      reply.code(failure.statusCode).send({ error: failure.code, message: failure.message });

      return null;
    }
  };

  fastify.post<{ Params: { id: string } }>('/api/tasks/:id/arbitrate', async (request, reply) => {
    const result = await runArbitration(request.params.id, reply);

    if (!result) {
      return reply;
    }

    const { completion: _completion, ...ack } = result;

    return reply.code(202).send(ack);
  });
  fastify.decorate('factoryArbitrate', runArbitration);

  return service;
}
