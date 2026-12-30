import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { FactoryArbiterWatch } from '../../server/src/lib/factoryArbiterWatch.ts';
import { FactoryStateAdapter } from '../../server/src/adapters/factoryState.ts';

// Запись старой проекции и строка журнала объясняют остановку человеку.
// Для обращения к арбитру нужен подтверждённый исход текущего события.
test('исчерпание лишь в журнале остановок не запускает арбитра', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-stall-exhausted-'));

  t.after(() => rm(root, { recursive: true, force: true }));

  const attempt = 'a_0e20a3fdcaca6f2bdc2ede03470c9ee4';
  const hash = 'c'.repeat(64);
  const results = path.join(root, 'control', 'protocol-v2', 'tasks', 't7989', 'attempts', attempt,
    'stage-results');
  await mkdir(results, { recursive: true });
  await writeFile(path.join(results, `event.${'0'.repeat(19)}1.${hash}.json`), JSON.stringify({
    kind: 'commit',
    node: 'plan',
    outcome: 'exhausted',
    action: { stop: 'human' },
    at: '2026-09-22T09:35:43Z',
    sequence: 1,
    reason: null,
  }));
  const reason = 'исчерпан бюджет повторов: 3 захода без результата, последний — '
    + 'убит по лимиту времени этапа';

  const adapter = new FactoryStateAdapter({
    stateDir: path.join(root, 'state'),
    profilesDir: path.join(root, 'profiles'),
    controlDir: path.join(root, 'control'),
  });
  const stall = await adapter.summaryStall({
    registry: { STALLED_HUMAN: '1', PLAN: 'failed', PLAN_COMMENT: reason },
    timeline: [
      { ts: '2026-09-22 15:05:11', event: 'route: узел plan: подготовка к исполнению' },
      { ts: '2026-09-22 16:35:51', event: `route: PLAN: маршрут остановлен: human — ${reason}` },
    ],
    daemonAlive: false,
    trusted: { attempt, cursor: { state: 'stopped', stop: 'human' } },
    task: '7989',
  });

  assert.equal(stall.stage, 'PLAN');
  assert.equal(stall.stop, 'human');
  assert.equal(stall.outcome, 'exhausted');
  assert.equal(stall.comment, reason);
  assert.equal(stall.arbitrable, false, 'событие не подтверждено');
});

// Проверяем текущее событие без проекции, включая остановки прежней сборки Go.
// Сводка и граф связывают остановку с узлом по подтверждённому хэшу.
test('сводка и граф находят исчерпание и пропуск в текущем событии без вердикта', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-exhausted-head-'));

  t.after(() => rm(root, { recursive: true, force: true }));

  const task = '49';
  const attempt = 'a_' + '1'.repeat(32);
  const controlDir = path.join(root, 'control');
  const results = path.join(controlDir, 'protocol-v2/tasks', 't49', 'attempts', attempt, 'stage-results');
  const adapter = new FactoryStateAdapter({
    stateDir: root,
    profilesDir: root,
    controlDir,
  });
  const identity = {
    taskId: task,
    attemptId: attempt,
    profile: 'demo',
    route: 'loop',
    catalogHash: 'a'.repeat(64),
    routeHash: 'b'.repeat(64),
  };
  const reason = 'исчерпан бюджет повторов: 2 захода без результата, последний — no_result';
  const at = '2026-12-03T15:13:37Z';
  const registry = {
    CATALOG_PROTOCOL: 'route-v2',
    PROFILE: 'demo',
    ROUTE: 'loop',
    ATTEMPT_ID: attempt,
    STALLED_HUMAN: '1',
    ASTRA_BUILD: 'exhausted',
    ASTRA_REVIEW: 'failed',
  };

  await mkdir(results, { recursive: true, mode: 0o700 });

  adapter.readRegistry = async () => ({ registry, mtime: 0 });
  adapter.routeDef = async () => ({
    pos: { astra_build: [0, 0], astra_review: [1, 0] },
    keys: { astra_build: 'ASTRA_BUILD', astra_review: 'ASTRA_REVIEW' },
    runnerKeys: {},
    optional: [],
    nodes: { astra_build: ['agent', 'Сборка', ''] },
    nodeOrigins: {
      astra_build: {
        scope: 'route',
        originId: 'astra_build',
        executable: true,
      },
    },
  });

  for (const [outcome, comment] of [
    ['exhausted', reason], ['exhausted', null],
    ['skipped', 'Нет одобрения'], ['skipped', null],
  ]) {
    registry.ASTRA_BUILD = outcome;
    registry.ASTRA_BUILD_COMMENT = outcome === 'skipped' ? 'Из прошлой карточки' : '';

    const raw = JSON.stringify({
      ...identity,
      schema: 1,
      protocolVersion: 2,
      sequence: 8,
      previousEventHash: 'c'.repeat(64),
      kind: 'commit',
      node: 'astra_build',
      outcome,
      action: { stop: 'human' },
      reason: comment,
      at,
    });
    const headEventHash = createHash('sha256').update(raw).digest('hex');
    const file = path.join(results, `event.${'0'.repeat(19)}8.${headEventHash}.json`);
    const input = {
      registry,
      timeline: [],
      daemonAlive: false,
      task,
      trusted: {
        ...identity,
        task,
        attempt,
        cursor: { state: 'stopped', stop: 'human' },
        stageIdentity: { sequence: 8, headEventHash },
      },
    };

    await writeFile(file, raw, { mode: 0o600 });
    adapter.readTrustedAttempt = async () => input.trusted;

    const stall = await adapter.summaryStall(input);
    const graph = await adapter.getTaskGraph(task);

    assert.equal(stall.node, 'astra_build');
    assert.equal(stall.stage, 'ASTRA_BUILD');
    assert.equal(stall.outcome, outcome);
    assert.equal(stall.arbitrable, true);
    assert.equal(graph.stall.arbitrable, true);
    assert.equal(graph.nodeMeta.astra_build.stall.arbitrable, true);

    const calls = [];
    let auto = false;
    const watch = new FactoryArbiterWatch({
      prefs: { read: () => ({ arbiter: { auto } }) },
      sse: { subscribe: () => () => {} },
      listTasks: async () => [{ task, stall }],
      arbitrate: async (id) => {
        calls.push(id);

        return { conversationId: 'test' };
      },
    });

    await watch.tick();
    assert.deepEqual(calls, []);
    auto = true;
    await watch.tick();
    await watch.tick();
    assert.deepEqual(calls, [task]);

    const loop = await adapter.summaryStall({
      ...input,
      registry: { ...registry, LOOP_MODE: '1' },
    });

    assert.equal(loop.arbitrable, false);

    const routeDef = adapter.routeDef;

    adapter.routeDef = async () => ({
      ...await routeDef(),
      loop: { lead: 'astra_review', worker: 'astra_build' },
    });
    assert.equal((await adapter.summaryStall(input)).arbitrable, false);
    assert.equal((await adapter.getTaskGraph(task)).stall.arbitrable, false);

    adapter.routeDef = async () => ({ ...await routeDef(), nodes: {} });
    assert.equal((await adapter.summaryStall(input)).arbitrable, false);
    adapter.routeDef = routeDef;

    assert.equal(graph.stall.comment, stall.comment);
    assert.equal(stall.since, at);
    assert.equal(graph.stall.node, stall.node);
    assert.equal(graph.stall.title, stall.title);
    assert.equal(graph.statuses.astra_build, 'stall');

    if (outcome === 'skipped') {
      assert.match(stall.title, /этап пропущен/);
      assert.equal(stall.presentation.details.what, stall.comment);

      if (comment) {
        assert.equal(stall.comment, comment);
      } else {
        assert.match(stall.comment, /возможно от предыдущего запуска.*Из прошлой карточки/);

        for (const patch of [{ ATTEMPT_ID: '' }, { ASTRA_BUILD: 'failed' }]) {
          const other = await adapter.summaryStall({ ...input, registry: { ...registry, ...patch } });

          assert.equal(other.comment, null);
          assert.match(other.detail, /нет пояснения/);
        }
      }

      for (const kind of ['code', 'human']) {
        adapter.routeDef = async () => ({ ...await routeDef(), nodes: { astra_build: [kind] } });
        assert.equal((await adapter.summaryStall(input)).arbitrable, kind === 'code');
      }

      for (const change of [{ scope: 'bootstrap' }, { executable: false }]) {
        const definition = await routeDef();

        Object.assign(definition.nodeOrigins.astra_build, change);
        adapter.routeDef = async () => definition;
        assert.equal((await adapter.summaryStall(input)).arbitrable, false);
        assert.equal((await adapter.getTaskGraph(task)).stall.arbitrable, false);
      }

      adapter.routeDef = routeDef;
    } else {
      assert.equal(stall.comment, comment);
    }

    if (outcome === 'exhausted' && comment) {
      assert.equal(stall.presentation.attempts, 2);
      assert.match(stall.title, /кодом 0 без принятого stage-result/);
      assert.match(stall.hint, /Верните конвейер на этот этап/);
    }

    await writeFile(file, raw + ' ');

    const untrusted = await adapter.summaryStall(input);

    assert.equal(untrusted.arbitrable, false);
    assert.equal(untrusted.node, null);
    assert.equal(untrusted.outcome, undefined);
  }
});
