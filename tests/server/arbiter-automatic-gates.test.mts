import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { testFactoryBinary } from '../helpers/factoryBinary.mjs';
import { expectAttempt, prepareCommandServer } from './helpers/factoryGoRuntime.mts';
import { FactoryStateAdapter } from '../../server/src/adapters/factoryState.ts';
import { ArbiterConversationStore } from '../../server/src/lib/arbiterConversationStore.ts';
import { ArbiterCooldown } from '../../server/src/lib/arbiterCooldown.ts';
import { decodeGateDecision } from '../../server/src/lib/arbiterGate.ts';
import { plannedGateDocument } from '../../server/src/lib/arbiterStopContext.ts';
import { getExecutors } from '../../server/src/lib/executors/index.ts';
import { ARBITER_ACTOR } from '../../server/src/lib/factoryArbiter.ts';
import {
  arbiterRetryReader,
  FactoryArbiterWatch,
  hasArbiterWork,
} from '../../server/src/lib/factoryArbiterWatch.ts';
import { readFactoryStageEvents } from '../../server/src/lib/factoryAttemptLedger.ts';
import { prepareFactoryRouteLaunch } from '../../server/src/lib/factoryLaunch.ts';
import { FactoryLaunchAdmission } from '../../server/src/lib/factoryLaunchAdmission.ts';
import { routeLaunchEnv, routeResumeArgs } from '../../server/src/lib/factoryRouteCli.ts';
import { readExistingFactoryRuntimePin } from '../../server/src/lib/factoryRuntimePins.ts';
import factoryModule from '../../server/src/modules/factory/index.ts';
import { RoutesStore } from '../../server/src/modules/routes/store.ts';
import { dataPath } from '../../shared/runtime/dataHome.ts';

const Fastify = createRequire(new URL('../../server/package.json', import.meta.url))('fastify');

test('плановые ворота требуют подтверждённой паузы на известном узле', () => {
  for (const [node, document] of [
    ['gate_plan', 'plan'], ['gate_cause', 'diag'], ['gate_accept', 'report'], ['gate_extra', null],
  ] as const) {
    const cursor = {
      node,
      stop: null,
      state: 'paused',
      pauseReason: 'human gate: ' + node,
    };

    assert.equal(plannedGateDocument(cursor), document);
    assert.equal(plannedGateDocument({ ...cursor, state: 'ready' }), null);
    assert.equal(plannedGateDocument({ ...cursor, pauseReason: 'manual' }), null);
  }
});

test('ворота принимают только явное решение с пояснением без управляющих полей', () => {
  const valid = { decision: 'rejected', reason: 'Приведите результат проверки.' };

  assert.deepEqual(decodeGateDecision(JSON.stringify(valid)), valid);

  for (const value of [
    null, 'approved', { decision: 'approved' }, { ...valid, reason: ' ' },
    { ...valid, decision: 'yes' }, { ...valid, actor: 'human' }, { ...valid, targetNode: 'ship' },
    { ...valid, reason: 'x'.repeat(20001) },
  ]) {
    assert.throws(() => decodeGateDecision(JSON.stringify(value)), { code: 'bad_model_reply' });
  }
});

interface FixtureSettings {
  auto: boolean;
  autoApply: boolean;
  autoGates: boolean;
  autoPublish: boolean;
  modelRef: { provider: string; model: string };
}

interface GateInput {
  message: string;
  signal: AbortSignal;
  cwd?: string;
  sessionId?: string;
  providerSettings?: unknown;
}

type Review = (args: {
  report: string;
  settings: FixtureSettings;
  admission: FactoryLaunchAdmission;
  input: GateInput;
}) => unknown;
type StopReview = (args: { input: { message: string }; settings: FixtureSettings }) => unknown;
type AgentRoute = 'rework' | 'plan' | 'cause' | 'environment' | 'repair' | 'correction'
  | 'publish' | 'publish-retry';

/**
 * Приёмка ждёт выбора этапа доработки, план и причина уже знают адресата возврата.
 * Локальный исполнитель записывает полученное указание и сдаёт результат через CLI движка.
 */
async function prepareRework(
  fixture: Awaited<ReturnType<typeof prepareCommandServer>>,
  mode: AgentRoute,
) {
  const { config, catalog } = fixture;
  const { rootDir, profilesDir, routesDir, factoryProfile: profile } = config;
  const store = new RoutesStore({ baseDir: routesDir });
  const current = await store.readCatalog(profile, catalog.catalogHash);
  const bundle = await store.readRoute(profile, 'command', current.catalog.routes.command!);
  const { route } = bundle;
  const [verify, gate, build] = route.nodes;

  assert.ok(verify?.on && gate?.on && build?.on);

  if (mode === 'plan' || mode === 'cause') {
    gate.id = 'gate_' + mode;
    gate.runKey = gate.id.toUpperCase();
    gate.on.rejected = { rewind: 'build', reset: ['build', gate.id] };
  }

  if (mode === 'repair') {
    build.on.failed = { rewind: 'verify', reset: ['verify', 'build'] };
  }

  const correction = mode === 'correction';

  verify.on.done = { next: correction ? gate.id : build.id };
  build.on.done = { next: correction ? verify.id : gate.id };
  gate.on.approved = { stop: 'done' };
  route.entry = correction ? build.id : verify.id;
  route.nodes = correction ? [build, verify, gate] : [verify, build, gate];
  route.sequence.main = route.nodes.map((node) => node.id);

  if (mode === 'publish' || mode === 'publish-retry') {
    const ship = structuredClone(build);

    assert.ok(ship.on && ship.policy && ship.prompt);
    ship.id = 'ship';
    ship.runKey = 'SHIP';
    ship.phase = 'tail';
    ship.policy.filesystem = 'workspace-write';
    ship.policy.timeoutClass = 'delivery';
    ship.prompt.requiredContext = ['task', 'delivery', 'decisions', 'evidence'];
    ship.on.done = { stop: 'done' };
    ship.on.skipped = { stop: 'human' };

    if (mode === 'publish-retry') {
      build.on.done = { next: 'ship' };
      route.nodes = [verify, build];
      route.sequence.main = [verify.id, build.id];
    } else {
      gate.on.approved = { next: 'ship' };
    }

    route.sequence.tail = ['ship'];
    route.nodes.push(ship);
  }

  const published = await store.publishRoute(profile, 'command', bundle);

  current.catalog.routes.command = published.routeHash;
  await store.publishCatalog(profile, current, { expectedCatalogHash: catalog.catalogHash });

  const runners = path.join(profilesDir, profile, 'runners.env');
  const home = path.join(rootDir, '.kimi-code');
  const submit = '"$FACTORY_STATUS_BIN" stage-result --task 71 --stage "$FACTORY_RUN_STAGE"'
    + ' --run-id "$FACTORY_RUN_ID" --epoch "$FACTORY_RUN_EPOCH"';

  await fs.writeFile(runners, (await fs.readFile(runners, 'utf8')).replace('deepseek', 'kimi'));
  await fs.mkdir(home, { mode: 0o700 });
  await fs.writeFile(path.join(home, 'config.toml'), '[thinking]\neffort = "high"\n');
  await fs.writeFile(path.join(rootDir, 'unit-bin/kimi'), [
    '#!/bin/bash',
    'set -eu',
    'if [[ "$1" == --version ]]; then echo 1.0; exit; fi',
    'printf "%s\\n" "$2" >> "$FACTORY_STATE/test-prompts"',
    'if [[ "$FACTORY_RUN_STAGE" == SHIP ]]; then',
    '  if [[ -f "$FACTORY_STATE/skip-once" && ! -f "$FACTORY_STATE/skipped" ]]; then',
    '    touch "$FACTORY_STATE/skipped"',
    '    ' + submit + ' skipped "Нет подтверждения приёмки"',
    '    exit',
    '  fi',
    '  echo ship >> "$FACTORY_STATE/test-publish"',
    'fi',
    ...(mode === 'environment' || mode === 'repair' ? [
      'if [[ ! -f "$FACTORY_STATE/restored" ]]; then',
      '  ' + submit + ' failed "Нет записи" --failure-owner environment --finding "fs=Read-only file system"',
      '  exit',
      'fi',
    ] : []),
    submit + ' done "Проверка завершена"',
  ].join('\n') + '\n', { mode: 0o700 });
}

/**
 * Изолированный процесс теста видит одну фиктивную модель без запуска реальных CLI.
 * Фабрика, тикет, маршрут, сервер, решения и события принадлежат временному каталогу.
 */
async function gateFixture(
  t: TestContext,
  review: Review | null,
  stop: StopReview | null = null,
  mode: 'once' | 'always' | AgentRoute = 'once',
) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'arbiter-gates-'));

  t.after(() => fs.rm(root, { force: true, recursive: true }));

  const withAgent = mode !== 'once' && mode !== 'always';
  const fixture = await prepareCommandServer(t, root, testFactoryBinary(), withAgent);
  const { config } = fixture;

  if (withAgent) {
    await prepareRework(fixture, mode);
  }

  const commandFailure = stop && (!withAgent || mode === 'repair'
    || mode === 'correction' || mode === 'publish-retry');

  if (commandFailure) {
    const file = path.join(config.profilesDir, 'demo-profile/profile.sh');
    const source = await fs.readFile(file, 'utf8');
    const failed = {
      schema: 1,
      outcome: 'failed',
      comment: 'Сбой',
      failureOwner: 'tests',
      findings: [{ id: 'timeout', summary: 'Временная недоступность стенда' }],
    };
    const count = '$(wc -l <"' + root + '/command.count")';
    const check = mode === 'correction' ? count + ' -le 3'
      : mode === 'repair' ? '$(( ' + count + ' % 2 )) == 0'
      : count + (mode === 'always' ? ' -ge 1' : ' == 1');
    const first = [
      '  if [[ ' + check + ' ]]; then',
      `    echo '${JSON.stringify(failed)}'`,
      '    return 0',
      '  fi',
    ].join('\n');

    await fs.writeFile(file, source.replace('|| return 79', '|| return 79\n' + first));
  }

  const settings = {
    autoGates: true,
    autoPublish: false,
    auto: Boolean(stop),
    autoApply: Boolean(stop),
    modelRef: { provider: 'fixture', model: 'review' },
    speed: '',
  };
  const providerSettings = { fixture: { keep: true } };
  const prefs = { read: () => ({ arbiter: settings, providerSettings }) };
  const admission = new FactoryLaunchAdmission();
  const executors = await getExecutors();
  const original = new Map(executors);

  executors.clear();
  t.after(() => {
    executors.clear();

    for (const [id, adapter] of original) {
      executors.set(id, adapter);
    }
  });

  const inputs: GateInput[] = [];
  const stopSettings: unknown[] = [];
  const report = path.join(config.stateDir, 't71.report.md');

  executors.set('fixture', {
    id: 'fixture',
    bin: () => 'fixture',
    probe: () => ({ ok: true, version: null }),
    auth: () => ({
      mode: 'fixture',
      label: 'Проверка',
      available: true,
    }),
    seedModels: () => [{
      id: 'review',
      name: 'Проверка',
      chatSpeedModes: ['fast'],
    }],
    chatSpeed: {
      modes: ['standard', 'fast', 'ultrafast'],
      apply: (values, speed) => ({ ...values, chosenSpeed: speed }),
    },
    modes: () => [{ id: 'auto' }],
    run: async (input) => {
      assert.ok(stop, 'Ворота не получают обычную сессию');

      assert.ok(input.message);
      stopSettings.push(input.providerSettings);

      const result = await stop({ input: { message: input.message }, settings });

      return { reply: '<arbiter-result>' + JSON.stringify(result) + '</arbiter-result>' };
    },
    untrustedInput: { text: true },
    runUntrusted: async (input: GateInput) => {
      assert.ok(review);
      inputs.push(input);

      const result = await review({
        report,
        settings,
        admission,
        input,
      });

      return { reply: JSON.stringify(result) };
    },
  });

  /**
   * После перезапуска сервер читает с диска ту же попытку фабрики.
   * У сервера, сводок обсуждений и расписания наблюдателя нет общей памяти.
   */
  async function openServer() {
    const store = new ArbiterConversationStore(path.join(root, 'history'));
    const cooldown = new ArbiterCooldown();
    const state = new FactoryStateAdapter({
      ...config,
      controlDir: config.factoryControlDir,
      arbiterConversations: store,
      arbiterRetry: arbiterRetryReader(prefs, cooldown),
    });
    const app = Fastify();

    await app.register(factoryModule, {
      config,
      factoryState: state,
      arbiterConversations: store,
      arbiterCooldown: cooldown,
      factoryAdmission: admission,
      tracker: null,
      prefs,
      analyzer: { readClarifications: async () => null, readOpenQuestions: async () => null },
    });
    await app.ready();
    t.after(() => app.close());

    const refusals: unknown[] = [];
    const watch = new FactoryArbiterWatch({
      cooldown,
      prefs,
      sse: { subscribe: () => () => {} },
      hasStopped: () => hasArbiterWork(state),
      listTasks: async () => (await app.inject('/api/tasks')).json().tasks,
      arbitrate: (task, reply, head) => app.factoryArbitrate(task, reply, { actor: 'auto', head }),
      log: {
        info: (fields, message) => refusals.push({ fields, message }),
        warn: (fields, message) => refusals.push({ fields, message }),
      },
    });

    return {
      app,
      state,
      store,
      cooldown,
      watch,
      refusals,
    };
  }

  const server = await openServer();
  const ticket = path.join(root, 'ticket.json');

  await fs.writeFile(ticket, JSON.stringify({
    schema: 1,
    taskId: mode === 'cause' ? 71 : '71',
    title: 'Пробный проект',
    description: 'Проверить сборку',
    acceptanceCriteria: ['Успешная проверка'],
    sourceUrl: 'https://example.test/tasks/71',
  }));
  await fs.writeFile(path.join(root, 'release-command'), '');
  execFileSync(config.factoryBin, [
    '71', 'start', '--ticket-json', ticket, '--route', 'command', '--profile', 'demo-profile',
    ...(mode === 'publish' || mode === 'publish-retry' ? ['--delivery-target', 'app=main'] : []),
    '--state-dir', config.stateDir, '--routes-dir', config.routesDir,
    '--control-dir', config.factoryControlDir,
  ], {
    cwd: root,
    env: { HOME: root, ...routeLaunchEnv(config) },
    timeout: 15000,
  });

  const expected = mode === 'environment' || commandFailure ? 'stopped' : 'paused';
  const trusted = await expectAttempt(server.state, (snapshot) => snapshot.cursor?.state === expected);

  await fs.writeFile(report, 'Сборка проверена успешно.');

  assert.ok(trusted.stageIdentity);

  return {
    ...server,
    openServer,
    config,
    inputs,
    stopSettings,
    providerSettings,
    admission,
    trusted,
    settings,
    report,
  };
}

const approved = { decision: 'approved', reason: 'Есть подтверждение успешной сборки.' };

/**
 * Проверяем именно текст задания, полученный исполнителем после ворот.
 * Устаревший статус в decisions расходился с уже записанной историей evidence.
 */
async function acceptanceInPrompts(stateDir: string) {
  const prompts = await fs.readFile(path.join(stateDir, 'test-prompts'), 'utf8');
  const section = /----- BEGIN CONTEXT decisions [^\n]*\n([\s\S]+?)\n----- END CONTEXT /gu;

  return [...prompts.matchAll(section)].map((entry) => JSON.parse(entry[1]!).acceptance.status);
}

test('без автопубликации рекомендация видна на воротах, вручную пройти их можно', async (t) => {
  const fx = await gateFixture(t, () => approved, null, 'publish');
  const publication = path.join(fx.config.stateDir, 'test-publish');

  await fx.watch.tick();
  await fx.watch.tick();
  assert.equal(fx.inputs.length, 1, JSON.stringify(fx.refusals));
  assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, fx.trusted.stageIdentity);
  await assert.rejects(fs.stat(publication), { code: 'ENOENT' });

  const [doc] = await fx.store.list('71');
  const graph = (await fx.app.inject('/api/tasks/71/graph')).json();

  assert.equal(graph.arbiterGate?.publicationPending, true);
  assert.equal(doc?.state, 'awaiting_user');
  assert.equal(doc?.operations.length, 1);
  assert.match(doc?.messages.at(-1)?.text || '', /публикаци/iu);

  const restored = new ArbiterConversationStore(fx.store.directory);

  await restored.list();
  assert.equal(restored.readSummary('71', fx.trusted.attempt)?.publicationPending, true);

  const approvedByUser = await fx.app.inject({
    method: 'POST',
    url: '/api/tasks/71/gate/GATE_ACCEPT/approve',
    payload: { attempt: fx.trusted.attempt },
  });

  assert.equal(approvedByUser.statusCode, 200, approvedByUser.body);
  await expectAttempt(fx.state, (snapshot) => snapshot.terminal === 'completed');
  assert.equal(await fs.readFile(publication, 'utf8'), 'ship\n');
  assert.equal((await acceptanceInPrompts(fx.config.stateDir)).at(-1), 'approved');
});

test('после подмены отчёта нельзя показывать новую приёмку как рекомендованную', async (t) => {
  const fx = await gateFixture(t, async ({ report }) => {
    await fs.writeFile(report, 'Обновлённый отчёт ещё не проверен.');

    return approved;
  }, null, 'publish');

  await fx.watch.tick();

  const [doc] = await fx.store.list('71');
  const graph = (await fx.app.inject('/api/tasks/71/graph')).json();

  assert.match(doc?.messages.at(-1)?.text || '', /Изменились ворота/iu);
  assert.equal(graph.arbiterGate?.publicationPending, undefined);
  assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, fx.trusted.stageIdentity);
});

test('отдельное разрешение открывает публикацию только после решения арбитра', async (t) => {
  const fx = await gateFixture(t, () => approved, null, 'publish');

  fx.settings.autoPublish = true;
  await fx.watch.tick();
  await expectAttempt(fx.state, (snapshot) => snapshot.terminal === 'completed');
  assert.equal(await fs.readFile(path.join(fx.config.stateDir, 'test-publish'), 'utf8'), 'ship\n');
});

test('запрет публикации не мешает вернуть непроверенный результат на доработку', async (t) => {
  const decision = { decision: 'rejected', reason: 'Не хватает результатов испытаний.' };
  const fx = await gateFixture(t, () => decision, null, 'publish');

  await fx.watch.tick();

  const after = await fx.state.readTrustedAttempt('71');
  const events = await readFactoryStageEvents(fx.config.factoryControlDir, after);

  assert.equal(events.at(-1)?.outcome, 'rejected');
  assert.equal(events.at(-1)?.actor, ARBITER_ACTOR);
  await assert.rejects(fs.stat(path.join(fx.config.stateDir, 'test-publish')), { code: 'ENOENT' });
});

test('отзыв разрешения во время проверки сохраняет паузу перед публикацией', async (t) => {
  const fx = await gateFixture(t, ({ settings }) => {
    settings.autoPublish = false;

    return approved;
  }, null, 'publish');

  fx.settings.autoPublish = true;
  await fx.watch.tick();
  assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, fx.trusted.stageIdentity);
  assert.equal(fx.inputs.length, 1);
});

const retry = {
  summary: 'Временная причина сбоя устранена.',
  questions: [],
  proposals: [{
    id: 'again',
    label: 'Перезапустить проверку',
    explanation: 'Есть подтверждение восстановления.',
    expectedResult: 'Сборка проверена.',
    recommended: true,
    kind: 'apply',
    action: { kind: 'retry_command', targetNode: 'verify' },
  }],
  nextStep: 'choose_proposal',
  technicalDetails: '',
};

for (const allow of [false, true]) {
  test('пропуск после приёмки разбирается отдельно от права на публикацию ' + allow, async (t) => {
    const prompts: string[] = [];
    const fx = await gateFixture(t, null, ({ input }) => {
      prompts.push(input.message);

      return {
        ...retry,
        proposals: [{
          ...retry.proposals[0],
          action: {
            kind: 'return_to_node',
            targetNode: 'ship',
            instruction: 'Проверь приёмку и исключи повторную публикацию.',
          },
        }],
      };
    }, 'publish');
    const { stateDir } = fx.config;
    const publication = path.join(stateDir, 'test-publish');

    await fs.writeFile(path.join(stateDir, 'skip-once'), '');
    fx.settings.autoGates = false;
    fx.settings.autoPublish = allow;

    const accepted = await fx.app.inject({
      method: 'POST',
      url: '/api/tasks/71/gate/GATE_ACCEPT/approve',
      payload: { attempt: fx.trusted.attempt },
    });

    assert.equal(accepted.statusCode, 200, accepted.body);

    const stopped = await expectAttempt(fx.state, (snapshot) => snapshot.cursor?.state === 'stopped');
    const graph = (await fx.app.inject('/api/tasks/71/graph')).json();

    assert.equal(graph.stall.stage, 'SHIP');
    assert.equal(graph.stall.comment, 'Нет подтверждения приёмки');
    assert.equal(graph.stall.outcome, 'skipped');
    assert.equal(graph.stall.arbitrable, true);
    assert.equal((await acceptanceInPrompts(stateDir)).at(-1), 'approved');
    await fx.watch.tick();
    assert.equal(prompts.length, 1, JSON.stringify(fx.refusals));
    assert.match(prompts[0]!, /"reason":"Нет подтверждения приёмки"/u);
    assert.match(prompts[0]!, /избежать дубликатов/u);

    if (allow) {
      await expectAttempt(fx.state, (snapshot) => snapshot.terminal === 'completed');
      assert.deepEqual((await acceptanceInPrompts(stateDir)).slice(-2), ['approved', 'approved']);
      assert.equal(await fs.readFile(publication, 'utf8'), 'ship\n');
    } else {
      assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, stopped.stageIdentity);
      assert.match((await fx.store.list('71'))[0]?.messages.at(-1)?.text || '', /публикации/iu);
      await assert.rejects(fs.stat(publication), { code: 'ENOENT' });
    }
  });

  test('повтор проверки ведёт к публикации без ворот, разрешение ' + allow, async (t) => {
    const fx = await gateFixture(t, null, () => retry, 'publish-retry');
    const publication = path.join(fx.config.stateDir, 'test-publish');

    fx.settings.autoGates = false;
    fx.settings.autoPublish = allow;
    await fx.watch.tick();
    assert.equal(fx.stopSettings.length, 1, JSON.stringify(fx.refusals));

    if (allow) {
      await expectAttempt(fx.state, (snapshot) => snapshot.terminal === 'completed');
      assert.equal(await fs.readFile(publication, 'utf8'), 'ship\n');

      return;
    }

    const [doc] = await fx.store.list('71');

    assert.match(doc?.messages.at(-1)?.text || '', /публикации без следующих ворот/iu);
    assert.equal(doc?.operations.length, 1);
    assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, fx.trusted.stageIdentity);
    await assert.rejects(fs.stat(publication), { code: 'ENOENT' });
  });
}

test('перепривязка готовит движок и сразу возвращает остановку или ворота арбитру', async (t) => {
  for (const gate of [false, true]) {
    const fx = gate ? await gateFixture(t, () => approved) : await gateFixture(t, null, () => retry);
    const { task, attempt, profile, stageIdentity } = fx.trusted;
    const head = stageIdentity!.headEventHash;
    const readPin = () => readExistingFactoryRuntimePin({
      controlRoot: fx.config.factoryControlDir,
      stateRoot: fx.config.stateDir,
      profileRoot: fx.config.profilesDir,
      cacheDir: dataPath(fx.config.dataHome, 'serverRuntime'),
      task,
      attempt,
      profile,
    });

    // У прежнего пина другой путь движка. Действующий сервер распознает
    // его при проверке и должен отказать до платного вызова модели.
    const previous = path.join(fx.config.rootDir, 'previous-factory');

    await fs.copyFile(fx.config.factoryBin, previous);
    await prepareFactoryRouteLaunch({ ...fx.config, factoryBin: previous }, routeResumeArgs(fx.config, {
      task,
      attempt,
      profile,
    }));
    assert.equal((await readPin())?.engineBin, previous);
    await fx.watch.tick();
    assert.equal(fx.inputs.length + fx.stopSettings.length, 0);
    assert.equal(fx.cooldown.retry(task, head)?.reason, 'runtime', JSON.stringify(fx.refusals));
    assert.equal((await fx.store.list(task)).length, 0);

    const url = '/api/tasks/71/runtime-rebind';
    const current = await fx.app.inject('/api/tasks/71/mobile-state');
    const expectedMobile = current.json().identity;
    const stale = await fx.app.inject({
      method: 'POST',
      url,
      payload: { expectedMobile: { ...expectedMobile, headEventHash: '0'.repeat(64) } },
    });

    assert.equal(stale.statusCode, 409, stale.body);
    assert.equal(fx.cooldown.retry(task, head)?.reason, 'runtime');

    const graph = (await fx.app.inject('/api/tasks/71/graph')).json();
    const delay = (gate ? graph.arbiterGate : graph.stall)?.arbiterRetry;

    assert.deepEqual(delay, fx.cooldown.retry(task, head));
    assert.ok(delay);

    const retryUntil = delay.until;
    const expired = await fx.app.inject({
      method: 'POST',
      url,
      payload: { expectedMobile, retryUntil: retryUntil - 1 },
    });

    assert.equal(expired.statusCode, 409);
    assert.ok(await readPin());
    assert.equal(fx.cooldown.retry(task, head)?.until, retryUntil);

    const response = await fx.app.inject({
      method: 'POST',
      url,
      payload: { expectedMobile, retryUntil },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().unpinned, true);
    assert.equal(response.json().arbiterPrepared, true);
    assert.match(response.json().note, /Арбитр/);
    assert.equal((await readPin())?.engineBin, fx.config.factoryBin);
    assert.equal(fx.cooldown.retry(task, head), null);
    assert.deepEqual((await fx.state.readTrustedAttempt(task)).stageIdentity, stageIdentity);
    assert.equal(fx.inputs.length + fx.stopSettings.length, 0);
    await fx.watch.tick();
    assert.equal(fx.inputs.length + fx.stopSettings.length, 1, JSON.stringify(fx.refusals));
    await expectAttempt(fx.state, (snapshot) => gate
      ? snapshot.terminal === 'completed' : snapshot.cursor?.node === 'gate_accept');
  }
});

test('пауза на воротах видна без разбора сбоев и снимается только при разрешённой приёмке', async (t) => {
  const fx = await gateFixture(t, () => approved);
  const head = fx.trusted.stageIdentity!.headEventHash;
  const expectedMobile = (await fx.app.inject('/api/tasks/71/mobile-state')).json().identity;
  const graph = async () => (await fx.app.inject('/api/tasks/71/graph')).json();
  const summary = async () => (await fx.app.inject('/api/tasks')).json().tasks[0];

  assert.equal(fx.settings.auto, false);
  fx.cooldown.hold('71', head, 'executor_unavailable');

  const before = await graph();
  const delay = before.arbiterGate?.arbiterRetry;

  assert.equal(before.stall, null);
  assert.equal(delay?.reason, 'model');
  assert.equal(delay.canRetryNow, true);
  assert.deepEqual((await summary()).arbiterGate.arbiterRetry, delay);

  const retryNow = () => fx.app.inject({
    method: 'POST',
    url: '/api/tasks/71/arbiter-conversations/retry',
    payload: { expectedMobile, retryUntil: delay.until },
  });

  fx.settings.autoGates = false;
  fx.settings.auto = true;
  fx.settings.autoApply = true;
  assert.equal((await graph()).arbiterGate?.arbiterRetry, undefined);
  assert.equal((await summary()).arbiterGate.arbiterRetry, undefined);
  assert.equal((await retryNow()).statusCode, 409);
  assert.equal(fx.cooldown.retry('71', head)?.until, delay.until);

  fx.settings.autoGates = true;
  fx.settings.auto = false;
  fx.settings.autoApply = false;
  assert.equal((await retryNow()).statusCode, 202);
  assert.equal((await retryNow()).statusCode, 409);
  assert.equal((await graph()).arbiterGate?.arbiterRetry, undefined);
  assert.equal(fx.inputs.length, 0);
  await fx.watch.tick();
  await expectAttempt(fx.state, (snapshot) => snapshot.terminal === 'completed');
  assert.equal(fx.inputs.length, 1);
  assert.equal(fx.stopSettings.length, 0);
});

test('кнопка повтора проверяет срок и разрешения, автоматическое применение сохраняется', async (t) => {
  const fx = await gateFixture(t, null, () => retry);
  const head = fx.trusted.stageIdentity!.headEventHash;
  const current = await fx.app.inject('/api/tasks/71/mobile-state');
  const expectedMobile = current.json().identity;
  const post = (payload: unknown) => fx.app.inject({
    method: 'POST',
    url: '/api/tasks/71/arbiter-conversations/retry',
    payload,
  });

  fx.settings.autoGates = false;
  fx.cooldown.hold('71', head, 'executor_unavailable');

  const graph = (await fx.app.inject('/api/tasks/71/graph')).json();
  const { until: retryUntil, canRetryNow } = graph.stall.arbiterRetry;
  const request = { expectedMobile, retryUntil };

  assert.equal(canRetryNow, true);
  assert.equal((await post({ retryUntil })).statusCode, 400);
  assert.equal((await post({ ...request, autoApply: true })).statusCode, 400);
  assert.equal((await post({ ...request, retryUntil: retryUntil - 1 })).statusCode, 409);
  assert.equal((await post({
    ...request, expectedMobile: { ...expectedMobile, sequence: expectedMobile.sequence + 1 },
  })).statusCode, 409);
  fx.settings.auto = false;
  assert.equal((await post(request)).statusCode, 409);
  fx.settings.auto = true;
  assert.equal(fx.cooldown.retry('71', head)?.until, retryUntil);
  assert.equal(fx.stopSettings.length, 0);

  const results = await Promise.all([post(request), post(request)]);

  assert.deepEqual(results.map((result) => result.statusCode).sort(), [202, 409]);
  assert.equal(results.find((result) => result.statusCode === 202)?.json().outcome, 'scheduled');
  assert.equal(fx.cooldown.retry('71', head), null);
  assert.equal(fx.stopSettings.length, 0);
  await fx.watch.tick();
  await expectAttempt(fx.state, (snapshot) => snapshot.cursor?.node === 'gate_accept');
  await fx.watch.tick();
  assert.equal(fx.stopSettings.length, 1);
  assert.equal(fx.inputs.length, 0);

  const [doc] = await fx.store.list('71');

  assert.equal(doc?.operations[0]?.autoReview, 'decision');
  assert.equal(doc?.operations.at(-1)?.actor, ARBITER_ACTOR);
});

test('остановка и следующие ворота одной задачи проходят подряд без ожидания человека', async (t) => {
  const messages: string[] = [];
  const fx = await gateFixture(t, () => approved, ({ input }) => {
    messages.push(input.message);

    return retry;
  });

  fx.settings.speed = 'fast';
  await fx.watch.tick();
  assert.equal(messages.length, 1, JSON.stringify([fx.refusals, await fx.state.getTaskSummary('71')]));
  assert.deepEqual(fx.stopSettings, [{ keep: true, chosenSpeed: 'fast' }]);
  assert.match(messages[0]!, /принимаешь решение за человека/);
  assert.match(messages[0]!, /Проверить сборку/);
  assert.match(messages[0]!, /Успешная проверка/);
  assert.doesNotMatch(messages[0]!, /example\.test/);
  assert.doesNotMatch(messages[0]!, /Исправление выбирает человек/);

  const [doc] = await fx.store.list('71');

  assert.ok(doc);

  const saved = doc.operations.at(-1)!;

  assert.equal(saved.kind, 'apply', JSON.stringify(doc.messages));
  assert.equal(saved.outcome, 'resumed', JSON.stringify(doc.messages));
  assert.equal(saved.observation, 'completed');
  assert.equal(saved.actor, ARBITER_ACTOR);
  assert.equal(saved.action!.kind, 'retry_command');
  assert.equal(saved.receipt!.originalStage.headEventHash, fx.trusted.stageIdentity!.headEventHash);
  assert.equal(doc.messages.some((row) => row.author === 'human'), false);

  await expectAttempt(fx.state, (snapshot) => snapshot.cursor?.node === 'gate_accept');
  await fx.watch.tick();
  assert.equal(fx.inputs.length, 1, JSON.stringify(fx.refusals));
  assert.deepEqual(fx.inputs[0]?.providerSettings, { keep: true, chosenSpeed: 'fast' });
  assert.deepEqual(fx.providerSettings.fixture, { keep: true });

  const after = await expectAttempt(fx.state, (snapshot) => snapshot.terminal === 'completed');
  const events = await readFactoryStageEvents(fx.config.factoryControlDir, after);

  assert.deepEqual(events.filter((row) => row.actor === ARBITER_ACTOR).map((row) => row.kind),
    ['human-rewind', 'commit']);
  assert.deepEqual(fx.admission.snapshot().tasks, []);
});

test('пропавшая скорость останавливает разбор и проверку ворот до запуска', async (t) => {
  const stop = await gateFixture(t, null, () => retry);

  stop.settings.speed = 'ultrafast';

  const response = await stop.app.inject({ method: 'POST', url: '/api/tasks/71/arbitrate' });

  assert.equal(response.statusCode, 409, response.body);
  assert.equal(response.json().error, 'unsupported_speed');
  assert.deepEqual(stop.stopSettings, []);

  const gate = await gateFixture(t, () => approved);

  gate.settings.speed = 'ultrafast';
  await gate.watch.tick();
  assert.deepEqual(gate.inputs, []);
  assert.match(JSON.stringify(gate.refusals), /unsupported_speed/);
});

test('разрешение на повтор команды само по себе не передаёт арбитру приёмку', async (t) => {
  const fx = await gateFixture(t, null, () => retry);

  fx.settings.autoGates = false;
  await fx.watch.tick();

  const paused = await expectAttempt(fx.state, (snapshot) => snapshot.cursor?.state === 'paused');

  await fx.watch.tick();
  assert.equal(fx.inputs.length, 0);
  assert.equal((await fx.store.list('71')).length, 1);
  assert.equal(paused.cursor?.node, 'gate_accept');
  assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, paused.stageIdentity);
});

test('одни ворота без авторазбора проходят от списка задач до завершения Go-маршрута', async (t) => {
  const fx = await gateFixture(t, ({ admission }) => {
    assert.deepEqual(admission.snapshot().tasks, ['71']);

    return approved;
  });

  await fx.watch.tick();
  assert.equal(fx.inputs.length, 1, JSON.stringify(fx.refusals));

  const [input] = fx.inputs;

  assert.ok(input);
  assert.match(input.message, /Проверить сборку/);
  assert.match(input.message, /Успешная проверка/);
  assert.match(input.message, /Сборка проверена успешно/);
  assert.doesNotMatch(input.message, /example\.test/);
  assert.equal(input.cwd, undefined);
  assert.equal(input.sessionId, undefined);

  const [doc] = await fx.store.list('71');

  assert.ok(doc);

  const saved = doc.operations.at(-1)!;

  assert.equal(saved.kind, 'gate', JSON.stringify(doc.messages));
  assert.equal(saved.outcome, 'resumed', JSON.stringify(doc.messages));
  assert.equal(saved.actor, ARBITER_ACTOR);
  assert.equal(saved.gate!.decision, 'approved');
  assert.equal(doc.messages.some((row) => row.author === 'human'), false);
  assert.deepEqual(fx.admission.snapshot().tasks, []);

  const after = await expectAttempt(fx.state, (snapshot) => snapshot.terminal === 'completed');
  const events = await readFactoryStageEvents(fx.config.factoryControlDir, after);
  const event = events.find((row) => row.sequence === fx.trusted.stageIdentity!.sequence + 1);

  assert.ok(event);
  assert.equal(event.eventHash, saved.gate!.event!.headEventHash);
  assert.equal(event.actor, ARBITER_ACTOR);
  assert.equal(event.previousEventHash, fx.trusted.stageIdentity!.headEventHash);
  assert.equal(event.outcome, 'approved');
  await fx.watch.tick();
  assert.equal(fx.inputs.length, 1);
});

test('при отказе стенда арбитр сохраняет решение ворот и предлагает продолжение', async (t) => {
  const fx = await gateFixture(t, () => approved);
  const bin = path.join(fx.config.rootDir, 'unit-bin');
  const log = path.join(fx.config.stateDir, 't71.launch.log');

  await fs.writeFile(path.join(bin, 'systemctl'), '#!/bin/sh\necho inactive\nexit 4\n');
  await fs.writeFile(path.join(bin, 'systemd-run'), `#!/bin/sh
[ "$1" != --version ] || exit 0
echo 'factory: проверка стенда: exit status 1 (код 1)' >> '${log}'
`);
  await fx.watch.tick();

  const [doc] = await fx.store.list('71');
  const gate = doc?.operations.at(-1);

  assert.ok(gate?.gate?.event);
  assert.equal(gate.outcome, 'resume_failed');
  assert.match(doc!.messages.at(-1)!.text, /Восстановите стенд/);
  await fx.watch.tick();
  assert.equal(fx.inputs.length, 1);
});

test('после потери подтверждения ворот история читает журнал без повторного запуска', async (t) => {
  const fx = await gateFixture(t, () => approved);

  await fx.watch.tick();

  const [doc] = await fx.store.list('71');
  const before = await expectAttempt(fx.state, (snapshot) => snapshot.terminal === 'completed');
  const event = doc?.operations.at(-1)?.gate?.event;

  assert.ok(doc && event);
  await fx.store.update('71', doc.id, (latest) => {
    const operation = latest.operations.at(-1)!;

    latest.state = 'interrupted';
    operation.outcome = 'unknown';
    operation.error = 'acceptance_unknown';
    delete operation.gate!.event;
  });

  const response = await fx.app.inject('/api/tasks/71/arbiter-conversations/' + doc.id);

  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().readOnly, true);

  const saved = (await fx.store.read('71', doc.id))?.operations.at(-1);

  assert.equal(saved?.outcome, 'accepted');
  assert.equal(saved?.error, undefined);
  assert.deepEqual(saved?.gate?.event, event);
  await fx.watch.tick();
  assert.equal(fx.inputs.length, 1);
  assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, before.stageIdentity);
});

test('после успешного ремонта тот же отказ не запускает эту команду по кругу', async (t) => {
  const prompts: string[] = [];
  const fx = await gateFixture(t, null, ({ input }) => {
    prompts.push(input.message);

    return retry;
  }, 'repair');

  await fx.watch.tick();

  const again = await expectAttempt(fx.state, (snapshot) => snapshot.cursor?.state === 'stopped'
    && snapshot.stageIdentity!.sequence > fx.trusted.stageIdentity!.sequence);

  await fx.watch.tick();
  assert.equal(prompts.length, 2, JSON.stringify(fx.refusals));

  const [first, second] = prompts.map((text) => JSON.parse(text.slice(text.lastIndexOf('\n') + 1)));

  for (const data of [first, second]) {
    assert.equal(data.evidence.node, 'verify');
    assert.equal(data.recovery?.trigger?.node, 'build');
    assert.equal(data.recovery.trigger.owner, 'environment');
    assert.match(data.recovery.trigger.findings[0], /Read-only file system/);
    assert.equal(data.recovery.trigger.sequence, data.stop.stageSequence - 1);
    assert.deepEqual(data.targets.map((row: { node: string }) => row.node), ['verify']);
  }

  assert.equal(first.recovery.lastRetry, undefined);
  assert.equal(second.recovery.lastRetry.sequence, fx.trusted.stageIdentity!.sequence + 1);
  assert.equal(second.recovery.lastRetry.outcome, 'done');
  assert.match(prompts[1]!, /что изменилось после повтора/);
  assert.match(prompts[1]!, /тот же этап снова вернул/);

  const saved = (await fx.store.list('71')).find((doc) =>
    doc.identity.stageHeadHash === again.stageIdentity?.headEventHash);

  assert.equal(saved?.state, 'awaiting_user');
  assert.match(saved?.messages.at(-1)?.text || '', /повторная проверка уже прошла/i);
  assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, again.stageIdentity);
});

test('два повтора команды сохраняют возможность исправить код и пройти ворота', async (t) => {
  const prompts: string[] = [];
  const instruction = 'Исправь причину таймаута и проверь доставку.';
  const fx = await gateFixture(t, () => approved, ({ input }) => {
    prompts.push(input.message);

    return prompts.length <= 2 ? retry : {
      ...retry,
      proposals: [{
        ...retry.proposals[0],
        action: {
          kind: 'return_to_node',
          targetNode: 'build',
          instruction,
        },
      }],
    };
  }, 'correction');

  await fx.watch.tick();
  await fx.watch.tick();
  await fx.app.close();

  const fresh = await fx.openServer();

  await fresh.watch.tick();
  assert.equal(prompts.length, 3, JSON.stringify(fresh.refusals));

  const finalPrompt = prompts[2]!;
  const data = JSON.parse(finalPrompt.slice(finalPrompt.lastIndexOf('\n') + 1));

  assert.deepEqual(data.targets.map((row: { node: string }) => row.node), ['build']);
  assert.match(finalPrompt, /Сервер применит единственное/);
  assert.doesNotMatch(finalPrompt, /"kind":"retry_command"/);
  assert.match(finalPrompt, /"kind":"return_to_node","targetNode":"build"/);

  const ready = await expectAttempt(fresh.state, (snapshot) => snapshot.cursor?.state === 'paused');
  const events = await readFactoryStageEvents(fx.config.factoryControlDir, ready);
  const decisions = events.filter((row) => row.actor === ARBITER_ACTOR && row.kind === 'human-rewind');

  assert.equal(ready.attempt, fx.trusted.attempt);
  assert.deepEqual(decisions.map((row) => row.node), ['verify', 'verify', 'build']);
  assert.equal(decisions.at(-1)?.reason, instruction);
  await fresh.watch.tick();
  await expectAttempt(fresh.state, (snapshot) => snapshot.terminal === 'completed');
});

test('повторяющийся сбой ограничен двумя автоматическими возвратами на один этап', async (t) => {
  const prompts: string[] = [];
  const fx = await gateFixture(t, null, ({ input }) => {
    prompts.push(input.message);

    return retry;
  }, 'always');

  for (let i = 0; i < 3; i += 1) {
    await fx.watch.tick();
  }

  const after = await expectAttempt(fx.state, (snapshot) => snapshot.cursor?.state === 'stopped');
  const events = await readFactoryStageEvents(fx.config.factoryControlDir, after);
  const decisions = events.filter((row) => row.actor === ARBITER_ACTOR && row.kind === 'human-rewind');
  const docs = await fx.store.list('71');
  const final = docs.find((doc) => doc.identity.stageHeadHash === after.stageIdentity?.headEventHash);

  assert.equal(decisions.length, 2, JSON.stringify(fx.refusals));
  assert.match(prompts[1]!, /"lastRetry":\{"sequence":\d+,"outcome":"failed"\}/);
  assert.match(prompts[2]!, /Лимит автоматических возвратов исчерпан/);
  assert.doesNotMatch(prompts[2]!, /Сервер применит единственное/);
  assert.equal(final?.state, 'awaiting_user');
  assert.match(final?.messages.at(-1)?.text || '', /предел автоматических возвратов/);
  assert.deepEqual(fx.admission.snapshot().tasks, []);
});

test('пустой или слишком большой документ не отправляется модели даже частично', async (t) => {
  const fx = await gateFixture(t, () => approved);

  for (const text of ['', 'а'.repeat(48_000)]) {
    await fs.writeFile(fx.report, text);
    await fx.watch.attempt('71', fx.trusted.stageIdentity!.headEventHash);
    assert.equal(fx.inputs.length, 0);
    assert.deepEqual(await fx.store.list('71'), []);
    assert.deepEqual(fx.admission.snapshot().tasks, []);
    assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, fx.trusted.stageIdentity);
  }
});

test('ворота не используют обычный запуск исполнителя без поддержки изолированного разбора', async (t) => {
  const fx = await gateFixture(t, () => approved);
  const executors = await getExecutors();
  const adapter = executors.get('fixture')!;

  adapter.untrustedInput = { text: false };
  await fx.watch.tick();
  assert.equal(fx.inputs.length, 0);
  assert.deepEqual(await fx.store.list('71'), []);
  assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, fx.trusted.stageIdentity);
  assert.deepEqual(fx.admission.snapshot().tasks, []);
});

test('изменение документа во время разбора не даёт принять другие ворота и не сжигает второй ход',
  async (t) => {
    const fx = await gateFixture(t, async ({ report }) => {
      await fs.writeFile(report, 'Новый отчёт с ошибкой.');

      return approved;
    });

    await fx.watch.tick();
    await fx.watch.tick();
    assert.equal(fx.inputs.length, 1, JSON.stringify(fx.refusals));

    const [doc] = await fx.store.list('71');

    assert.ok(doc);

    assert.equal(doc.state, 'stale');
    assert.equal(doc.operations.at(-1)!.outcome, 'failed');
    assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, fx.trusted.stageIdentity);
  });

test('после включения применения арбитр пересматривает старый разбор без исполнения прежнего выбора',
  async (t) => {
    const prompts: string[] = [];
    const fx = await gateFixture(t, null, ({ input }) => {
      prompts.push(input.message);

      return prompts.length === 1 ? retry : {
        ...retry,
        summary: 'Причина изменилась. Уточните задание.',
        nextStep: 'continue_discussion',
        proposals: [],
      };
    });

    fx.settings.autoApply = false;
    await fx.watch.tick();
    await fx.watch.tick();
    assert.equal(prompts.length, 1);
    fx.settings.autoApply = true;
    await fx.watch.tick();
    await fx.watch.tick();
    assert.equal(prompts.length, 2);
    assert.match(prompts[0]!, /Исправление выбирает человек/);
    assert.match(prompts[1]!, /принимаешь решение за человека/);

    const [doc] = await fx.store.list('71');

    assert.ok(doc);

    assert.equal(doc.state, 'awaiting_user');
    assert.equal(doc.operations.length, 2);
    assert.equal(doc.result?.nextStep, 'continue_discussion');
    assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, fx.trusted.stageIdentity);
  });

const diagnosis = {
  ...retry,
  nextStep: 'answer_questions',
  questions: [{
    id: 'check',
    text: 'Проверить рабочую папку?',
    options: [{ id: 'yes', label: 'Проверить' }],
    allowCustom: true,
  }],
  proposals: [{
    id: 'inspect',
    kind: 'diagnose',
    label: 'Изучить причину отказа',
    explanation: 'Нужно проверить доступность папки.',
    expectedResult: 'Станет ясно, можно ли повторить этап.',
    diagnosticInstruction: 'Проверь доступность рабочей папки.',
    recommended: true,
  }],
};

/**
 * Диагностика и ответ приходят по HTTP из клиента, отдельно от автоматического обхода.
 * Проверяем состояние только после фиксации результата асинхронного хода.
 */
async function manualTurn(fx: Awaited<ReturnType<typeof gateFixture>>, diagnose: boolean) {
  const [doc] = await fx.store.list('71');

  assert.ok(doc);

  const request = await fx.app.inject({
    method: 'POST',
    url: '/api/tasks/71/arbiter-conversations/' + doc.id + (diagnose ? '/diagnose' : '/messages'),
    payload: {
      requestId: randomUUID(),
      expectedStop: doc.identity,
      decisionRevision: doc.decisionRevision,
      ...(diagnose ? { proposalId: 'inspect' } : { text: 'Я сам проверю папку.' }),
    },
  });

  assert.equal(request.statusCode, 202, request.body);

  for (let i = 0; i < 100; i += 1) {
    const saved = await fx.store.read('71', doc.id);

    if (saved && saved.state !== 'analyzing') {
      return saved;
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.fail('Читающий ход не завершился');
}

test('после сбоя диагностики старого авторазбора отказ среды получает новое решение до приёмки',
  async (t) => {
    const prompts: string[] = [];
    const instruction = 'Используй восстановленную рабочую папку и повтори проверку.';
    const fx = await gateFixture(t, () => approved, ({ input }) => {
      prompts.push(input.message);

      if (prompts.length < 3) {
        return prompts.length === 1 ? diagnosis : { summary: 'Неполный ответ' };
      }

      return {
        ...retry,
        proposals: [{
          ...retry.proposals[0],
          action: {
            kind: 'replay_current',
            targetNode: 'build',
            instruction,
          },
        }],
      };
    }, 'environment');

    fx.settings.autoApply = false;
    await fx.watch.tick();

    const broken = await manualTurn(fx, true);

    assert.equal(broken.state, 'interrupted');
    assert.equal(broken.operations.at(-1)?.error, 'bad_model_reply');
    assert.equal(broken.result, null);
    assert.match(prompts[1]!, /При отказе среды/);
    assert.match(prompts[1]!, /"usesServerEnginePath":null/);
    assert.match(prompts[1]!, /"lastStageRunner":"kimi"/);

    const current = async () => (await fx.app.inject('/api/tasks/71/arbiter-conversations/current')).json();

    assert.equal((await current()).nextAutoReview, undefined);
    await fx.watch.tick();
    assert.equal(prompts.length, 2);
    await fs.writeFile(path.join(fx.config.stateDir, 'restored'), '');

    const { task, profile, attempt } = fx.trusted;

    await prepareFactoryRouteLaunch(fx.config, routeResumeArgs(fx.config, {
      task,
      profile,
      attempt,
    }));
    fx.settings.autoApply = true;
    assert.equal((await current()).nextAutoReview, 'repair');
    assert.equal((await current()).canRetryRead, true);

    await fx.app.close();

    const fresh = await fx.openServer();

    assert.equal(fresh.store.readSummary('71', fx.trusted.attempt)?.nextAutoReview, 'repair');
    assert.equal(prompts.length, 2);
    await fresh.watch.tick();
    assert.equal(prompts.length, 3, JSON.stringify(fresh.refusals));
    assert.match(prompts[2]!, /принимаешь решение за человека/);
    assert.match(prompts[2]!, /Read-only file system/);
    assert.match(prompts[2]!, /Сервер отклонил формат/);
    assert.match(prompts[2]!, /пропущены обязательные поля questions, proposals, technicalDetails/i);
    assert.match(prompts[2]!, /options=\[\]/);
    assert.match(prompts[2]!, /При отказе среды/);
    assert.match(prompts[2]!, /"usesServerEnginePath":true/);
    assert.ok(prompts[2]!.includes(`"workspaceMode":"${fx.trusted.workspaceMode}"`));
    assert.ok(prompts[2]!.includes(`"workspaceCount":${fx.trusted.repositories.length}`));
    assert.ok(!prompts[2]!.includes(fx.config.factoryBin));
    assert.match(prompts[2]!, /"humanDecisions":\[\]/);
    assert.doesNotMatch(prompts[2]!, /Дополнительная диагностика:/);
    await expectAttempt(fresh.state, (snapshot) => snapshot.cursor?.state === 'paused');
    await fresh.watch.tick();

    const after = await expectAttempt(fresh.state, (snapshot) => snapshot.terminal === 'completed');
    const events = await readFactoryStageEvents(fx.config.factoryControlDir, after);
    const doc = await fresh.store.read('71', broken.id);

    assert.equal(after.attempt, fx.trusted.attempt);
    assert.deepEqual(doc?.operations.map((row) => row.kind), ['start', 'diagnose', 'start', 'apply']);
    assert.equal(doc?.operations[2]?.autoReview, 'repair');
    assert.equal(doc?.operations.at(-1)?.reason, instruction);
    assert.deepEqual(events.filter((row) => row.actor === ARBITER_ACTOR)
      .map((row) => row.outcome || row.kind), ['human-rewind', 'approved']);
  });

test('текст человека в прежнем авторазборе не передаёт управление арбитру', async (t) => {
  let calls = 0;
  const fx = await gateFixture(t, null, () => ++calls === 1 ? diagnosis : retry);

  fx.settings.autoApply = false;
  await fx.watch.tick();
  await manualTurn(fx, false);
  fx.settings.autoApply = true;
  await fx.watch.tick();
  assert.equal(calls, 2);
  assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, fx.trusted.stageIdentity);
});

for (const first of ['repair', 'diagnosis']) {
  test('ошибка формата и диагностика получают по одному ходу, первым идёт ' + first, async (t) => {
    const malformed = { summary: 'Неполный ответ' };
    const answers = first === 'repair' ? [malformed, diagnosis] : [diagnosis, malformed];
    const fx = await gateFixture(t, null, () => answers.shift() ?? retry);

    fx.settings.autoGates = false;
    await fx.watch.tick();
    await fx.watch.tick();
    await fx.app.close();

    const fresh = await fx.openServer();

    await fresh.watch.tick();
    await expectAttempt(fresh.state, (snapshot) => snapshot.cursor?.node === 'gate_accept');

    const [doc] = await fresh.store.list('71');
    const second = first === 'repair' ? 'diagnosis' : 'repair';

    assert.deepEqual(doc?.operations.map((row) => row.autoReview ?? row.kind),
      ['decision', first, second, 'apply']);
    assert.equal(doc?.operations.at(-1)?.actor, ARBITER_ACTOR);
    assert.equal(fx.stopSettings.length, 3);
  });
}

for (const reason of ['формат', 'диагностика']) {
  test('новая рекомендация после дополнительной проверки продолжает конвейер, причина — ' + reason,
    async (t) => {
      let calls = 0;
      const fx = await gateFixture(t, null, () => {
        calls += 1;

        if (calls === 1) {
          return reason === 'формат' ? { summary: 'Неполный ответ' } : diagnosis;
        }

        return retry;
      });

      fx.settings.autoGates = false;
      await fx.watch.tick();

      const restored = new ArbiterConversationStore(fx.store.directory);

      await restored.list();
      assert.equal(restored.readSummary('71', fx.trusted.attempt)?.nextAutoReview,
        reason === 'формат' ? 'repair' : 'diagnosis');
      await fx.watch.tick();

      const paused = await expectAttempt(fx.state, (snapshot) => snapshot.cursor?.state === 'paused');
      const [doc] = await fx.store.list('71');

      assert.equal(paused.cursor?.node, 'gate_accept');
      assert.equal(calls, 2);
      assert.equal(doc?.operations.at(-1)?.actor, ARBITER_ACTOR);
      assert.equal(doc?.operations.at(-1)?.outcome, 'resumed');
      assert.equal(doc?.messages.some((row) => row.author === 'human'), false);
    });

  test('дополнительный ход ограничен одним повтором на остановку, причина — ' + reason, async (t) => {
    let calls = 0;
    const fx = await gateFixture(t, null, ({ input }) => {
      calls += 1;

      if (calls === 2) {
        assert.match(input.message, reason === 'формат' ? /Сервер отклонил формат/ : /Выполни предложенную/);
      }

      return reason === 'формат' ? { summary: 'Неполный ответ' } : diagnosis;
    });

    for (let i = 0; i < 4; i += 1) {
      await fx.watch.tick();
    }

    const [doc] = await fx.store.list('71');

    assert.equal(calls, 2);
    assert.equal(doc?.operations.length, 2);
    assert.equal(doc?.state, reason === 'формат' ? 'interrupted' : 'awaiting_user');
    assert.equal(doc?.operations[0]?.autoReview, 'decision');
    assert.equal(doc?.operations[1]?.autoReview, reason === 'формат' ? 'repair' : 'diagnosis');

    const restored = new ArbiterConversationStore(fx.store.directory);

    await restored.list();

    const summary = restored.readSummary('71', fx.trusted.attempt);

    assert.ok(summary?.started);
    assert.equal(summary.nextAutoReview, undefined);
    assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, fx.trusted.stageIdentity);
  });
}

test('при всех разрешениях ручной разбор из HTTP остаётся ручным', async (t) => {
  const prompts: string[] = [];
  const fx = await gateFixture(t, null, ({ input }) => {
    prompts.push(input.message);

    return retry;
  });
  const reply = await fx.app.inject({
    method: 'POST',
    url: '/api/tasks/71/arbitrate',
    payload: { actor: 'auto', autoApply: true },
  });

  assert.equal(reply.statusCode, 202, reply.body);

  const id = reply.json().conversationId;

  for (let i = 0; i < 100 && (await fx.store.read('71', id))?.state === 'analyzing'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  await fx.watch.tick();

  const doc = await fx.store.read('71', id);

  assert.ok(doc);
  assert.equal(doc.automatic, false);
  assert.equal(doc.state, 'awaiting_user');
  assert.equal(prompts.length, 1);
  assert.match(prompts[0]!, /Исправление выбирает человек/);
  assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, fx.trusted.stageIdentity);
});

test('выключение режима на ходу отменяет переход и оставляет объяснение', async (t) => {
  const fx = await gateFixture(t, null, ({ settings }) => {
    settings.autoApply = false;

    return retry;
  });

  await fx.watch.tick();

  const [doc] = await fx.store.list('71');

  assert.ok(doc);

  assert.equal(doc.operations.length, 1);
  assert.match(doc.messages.at(-1)!.text, /Настройки арбитра изменились/);
  assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, fx.trusted.stageIdentity);
});

test('арбитр не выбирает произвольное исправление при двух рекомендациях', async (t) => {
  const fx = await gateFixture(t, null, () => ({
    ...retry,
    proposals: [...retry.proposals, { ...retry.proposals[0], id: 'alternative' }],
  }));

  await fx.watch.tick();

  const [doc] = await fx.store.list('71');

  assert.ok(doc);

  assert.equal(doc.state, 'awaiting_user');
  assert.equal(doc.operations.length, 1);
  assert.match(doc.messages.at(-1)!.text, /Нет одного рекомендованного/);
  assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, fx.trusted.stageIdentity);
});

test('неотвеченный вопрос блокирует даже единственное рекомендованное действие', async (t) => {
  const fx = await gateFixture(t, null, () => ({
    ...retry,
    questions: [{
      id: 'q1',
      text: 'Уточните критерий приёмки.',
      options: [{ id: 'one', label: 'Уточнить' }],
      allowCustom: true,
    }],
    nextStep: 'answer_questions',
  }));

  await fx.watch.tick();

  const [doc] = await fx.store.list('71');

  assert.equal(doc?.state, 'awaiting_user');
  assert.equal(doc?.result?.questions.length, 1);
  assert.equal(doc?.operations.length, 1);
  assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, fx.trusted.stageIdentity);
});

test('отключение плановых ворот до ответа исключает автоматическое принятие', async (t) => {
  const fx = await gateFixture(t, ({ settings }) => {
    settings.autoGates = false;

    return approved;
  });

  await fx.watch.tick();

  const [doc] = await fx.store.list('71');

  assert.ok(doc);

  assert.equal(doc.operations.length, 1);
  assert.match(doc.messages.at(-1)!.text, /изменились/);
  assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, fx.trusted.stageIdentity);
});

for (const mode of ['plan', 'cause'] as const) {
  test('ворота ' + mode + ' учитывают две доработки и читают только свой документ', async (t) => {
    let checks = 0;
    const reason = 'Приложите подтверждение к документу.';
    const fx = await gateFixture(t, () => {
      checks += 1;

      return mode === 'cause' && checks === 3 ? approved : { decision: 'rejected', reason };
    }, null, mode);
    const file = path.join(fx.config.stateDir, mode === 'plan' ? 't71.plan.md' : 't71.diag.md');

    for (let visit = 1; visit <= 3; visit += 1) {
      await expectAttempt(fx.state, (snapshot) => snapshot.cursor?.state === 'paused');
      await fs.writeFile(file, 'Материал для проверки ' + visit);
      await fx.watch.tick();

      const input = fx.inputs[visit - 1];

      assert.ok(input, JSON.stringify(fx.refusals));
      assert.ok(input.message.includes('Материал для проверки ' + visit));
      assert.doesNotMatch(input.message, /Сборка проверена успешно/);
    }

    const after = await expectAttempt(fx.state, (snapshot) => mode === 'cause'
      ? snapshot.terminal === 'completed' : snapshot.cursor?.state === 'paused');
    const events = await readFactoryStageEvents(fx.config.factoryControlDir, after);
    const decisions = events.filter((event) => event.actor === ARBITER_ACTOR);
    const logged = await fs.readFile(path.join(fx.config.stateDir, 'test-prompts'), 'utf8');

    assert.ok(logged.includes('> ' + reason));
    assert.equal(decisions.filter((row) => row.outcome === 'rejected').length, 2);
    assert.equal(decisions.filter((row) => row.outcome === 'approved').length, mode === 'cause' ? 1 : 0);

    if (mode === 'plan') {
      const docs = await fx.store.list('71');
      const last = docs.find((doc) => doc.identity.stageHeadHash === after.stageIdentity?.headEventHash);

      assert.equal(last?.operations.at(-1)?.error, 'arbiter_budget_spent');
      await fx.watch.tick();
      assert.equal(checks, 3);
    }
  });
}

test('после отказа без перехода арбитр выбирает исполнителя и доводит повторную приёмку до конца',
  async (t) => {
    const reason = 'Проверьте итоговый файл ещё раз.';
    const prompts: string[] = [];
    let checks = 0;
    const fx = await gateFixture(t, () => ++checks === 1 ? { decision: 'rejected', reason } : approved,
      ({ input }) => {
        prompts.push(input.message);

        return {
          ...retry,
          proposals: [{
            ...retry.proposals[0],
            action: {
              kind: 'return_to_node',
              targetNode: 'build',
              instruction: reason,
            },
          }],
        };
      }, 'rework');

    await fx.watch.tick();

    const stopped = await fx.state.getTaskSummary('71');

    assert.ok(stopped.stall && 'arbitrable' in stopped.stall);
    assert.equal(stopped.stall.arbitrable, true, JSON.stringify(stopped.stall));
    await fx.watch.tick();
    assert.equal(prompts.length, 1, JSON.stringify(fx.refusals));
    assert.ok(prompts[0]!.includes(reason));
    assert.ok(prompts[0]!.includes('Вернуть на доработку'));
    await expectAttempt(fx.state, (snapshot) => snapshot.cursor?.state === 'paused');
    await fx.watch.tick();

    const after = await expectAttempt(fx.state, (snapshot) => snapshot.terminal === 'completed');
    const events = await readFactoryStageEvents(fx.config.factoryControlDir, after);
    const logged = await fs.readFile(path.join(fx.config.stateDir, 'test-prompts'), 'utf8');

    assert.equal(checks, 2);
    assert.deepEqual(events.filter((row) => row.actor === ARBITER_ACTOR)
      .map((row) => row.outcome || row.kind), ['rejected', 'human-rewind', 'approved']);
    assert.ok(logged.includes('> ' + reason));
  });

test('отклонение подписано арбитром, причина доезжает до журнала без обрезки', async (t) => {
  const reason = 'Повторите замер.\n' + 'Нужны результаты проверки. '.repeat(50).trim();
  const fx = await gateFixture(t, () => ({ decision: 'rejected', reason }));

  await fx.watch.tick();

  const [doc] = await fx.store.list('71');

  assert.ok(doc);

  const op = doc.operations.at(-1)!;
  const after = await fx.state.readTrustedAttempt('71');
  const events = await readFactoryStageEvents(fx.config.factoryControlDir, after);
  const event = events.find((row) => row.sequence === fx.trusted.stageIdentity!.sequence + 1);

  assert.ok(event);
  assert.equal(op.kind, 'gate');
  assert.equal(op.gate!.event!.headEventHash, event.eventHash);
  assert.equal(event.outcome, 'rejected');
  assert.equal(event.actor, ARBITER_ACTOR);
  assert.equal(event.reason, reason);
  assert.equal(op.outcome, 'accepted');

  const { stall } = await fx.state.getTaskSummary('71');

  assert.ok(stall && 'arbitrable' in stall);
  assert.equal(stall.arbitrable, false);
});

test('ошибка изолированной модели не приводит к записи и не повторяет разбор', async (t) => {
  const fx = await gateFixture(t, () => ({ decision: 'approved' }));

  await fx.watch.tick();
  await fx.watch.tick();

  const [doc] = await fx.store.list('71');

  assert.ok(doc);

  assert.equal(fx.inputs.length, 1);
  assert.equal(doc.state, 'interrupted');
  assert.equal(doc.operations.at(-1)!.error, 'bad_model_reply');
  assert.deepEqual((await fx.state.readTrustedAttempt('71')).stageIdentity, fx.trusted.stageIdentity);
});

test('человек решает те же ворота во время чтения, арбитр освобождает задачу без повтора',
  { timeout: 20_000 }, async (t) => {
    let started: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const fx = await gateFixture(t, async ({ input }) => {
      started();

      await new Promise<void>((resolve) => {
        input.signal.addEventListener('abort', () => resolve(), { once: true });
      });

      return approved;
    });
    const running = fx.watch.tick();

    await ready;

    const reply = await fx.app.inject({
      method: 'POST',
      url: '/api/tasks/71/gate/GATE_ACCEPT/approve',
      payload: { attempt: fx.trusted.attempt, actor: ARBITER_ACTOR },
    });

    assert.equal(reply.statusCode, 200, reply.body);
    await running;

    const [doc] = await fx.store.list('71');

    assert.ok(doc);

    const after = await expectAttempt(fx.state, (snapshot) => snapshot.terminal === 'completed');
    const events = await readFactoryStageEvents(fx.config.factoryControlDir, after);
    const decisions = events.filter((row) => row.node === 'gate_accept' && row.kind === 'commit');

    assert.equal(doc.state, 'interrupted');
    assert.equal(doc.operations.length, 1);
    assert.equal(doc.operations[0]?.error, 'cancelled');
    assert.equal(decisions.length, 1);
    assert.equal(decisions[0]!.actor, undefined);
    assert.deepEqual(fx.admission.snapshot().tasks, []);
  });
