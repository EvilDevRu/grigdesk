import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gatePublication, publicationSources } from '../../server/src/lib/arbiterPublication.ts';
import {
  buildArbiterStopContext,
  readArbiterStopContext,
} from '../../server/src/lib/arbiterStopContext.ts';

const trusted = {
  task: '7',
  profile: 'demo',
  attempt: `a_${'a'.repeat(32)}`,
  terminal: null,
  bootstrapStop: null,
  cursor: { state: 'stopped', stop: 'human' },
  stageIdentity: { sequence: 2, headEventHash: 'b'.repeat(64) },
};
const events = [
  {
    sequence: 0,
    kind: 'init',
    node: 'build'
  },
  {
    sequence: 1,
    kind: 'commit',
    node: 'build',
    outcome: 'done'
  },
  {
    sequence: 2,
    kind: 'commit',
    node: 'verify',
    outcome: 'failed',
    reason: 'Лимит проверки',
    action: { stop: 'human' },
    verdict: {
      owner: 'tests', findings: [
        {
          id: 'timeout',
          summary: 'Проверка выполнялась дольше лимита.',
          severity: 'blocker'
        },
      ]
    }
  },
];
const route = {
  sequence: ['build', 'verify', 'future'], nodes: [
    {
      id: 'build',
      executor: 'agent',
      label: 'Исправление',
      policy: { filesystem: 'workspace-write' }
    },
    {
      id: 'verify',
      executor: 'command',
      label: 'Проверка'
    },
    {
      id: 'future',
      executor: 'agent',
      label: 'Будущий этап'
    },
  ]
};

test('публикация достижима через команду и цикл до ближайших ворот', () => {
  const graph = structuredClone(route);

  graph.nodes[0].on = { done: { next: 'verify' } };
  graph.nodes[1].on = { done: { next: 'future' } };
  graph.nodes[2].onFailure = { build: { rewind: 'build' } };
  graph.nodes[2].on = { done: { next: 'ship' } };
  graph.nodes.push({ id: 'ship', executor: 'agent' });
  assert.deepEqual(buildArbiterStopContext(trusted, events, graph).publicationTargets, ['build', 'verify']);

  graph.nodes.push({
    id: 'gate_plan',
    executor: 'gate',
    on: {
      approved: { next: 'future' },
      rejected: { rewind: 'build' },
    },
  });
  graph.nodes[1].on.done.next = 'gate_plan';
  assert.deepEqual(buildArbiterStopContext(trusted, events, graph).publicationTargets, []);
  assert.deepEqual(gatePublication(graph.nodes, 'gate_plan'), { approved: true, rejected: false });
  assert.equal(publicationSources(graph.nodes).has('ship'), true);

  graph.nodes[1].onFailure = { environment: { next: 'ship' } };
  assert.deepEqual(gatePublication(graph.nodes, 'gate_plan'), { approved: true, rejected: true });
  assert.throws(() => gatePublication(graph.nodes, 'missing'));
});

test('human tests/build/environment допускают читающий разбор exact остановки', () => {
  for (const owner of ['tests', 'build', 'environment']) {
    const changed = structuredClone(events);

    changed[2].verdict.owner = owner;

    const context = buildArbiterStopContext(trusted, changed, route);

    assert.equal(context.identity.stageSequence, 2);
    assert.equal(context.identity.stageHeadHash, 'b'.repeat(64));
    assert.match(context.sourceText, /Проверка выполнялась дольше лимита/);
    assert.deepEqual(context.targets.map((target) => target.node), ['build', 'verify']);
    assert.equal(context.targets[1].acceptsInstruction, false);
    assert.equal(context.targets[1].canRetryUnchanged, true);
    assert.match(context.sourceLabel, /проверки/);
  }
});

test('при исчерпании повторов источником служит причина остановки без чужого вердикта', () => {
  const reason = 'исчерпан бюджет повторов: 2 захода без результата, последний — no_result';

  for (const comment of [reason, null]) {
    const changed = structuredClone(events);

    changed[1].verdict = changed[2].verdict;
    changed[2] = {
      sequence: 2,
      kind: 'commit',
      node: 'build',
      outcome: 'exhausted',
      reason: comment,
      action: { stop: 'human' },
    };

    const context = buildArbiterStopContext(trusted, changed, route);

    assert.equal(context.identity.node, 'build');
    assert.equal(context.sourceLabel, 'Причина остановки');
    assert.match(context.sourceText, /раннер не получил результат/);
    assert.doesNotMatch(context.sourceText, /вердикт|дольше лимита/);
    assert.equal(context.evidence.reason, comment);
    assert.equal(context.targets[0].acceptsInstruction, true);

    if (comment) {
      assert.match(context.sourceText, /2 захода.*без принятого stage-result/);
    }
  }
});

test('у пропуска только пояснение текущего события, без старого вердикта и прав на публикацию', () => {
  const graph = structuredClone(route);

  graph.sequence.push('ship');
  graph.nodes.push({
    id: 'ship',
    executor: 'agent',
    runKey: 'SHIP',
  });

  for (const reason of ['Не удалось подтвердить приёмку', null]) {
    const changed = structuredClone(events);

    changed[1].verdict = changed[2].verdict;
    changed[2] = {
      sequence: 2,
      kind: 'commit',
      node: 'ship',
      outcome: 'skipped',
      reason,
      action: { stop: 'human' },
    };

    const context = buildArbiterStopContext(trusted, changed, graph);

    assert.equal(context.sourceLabel, 'Причина остановки');
    assert.equal(context.sourceText, reason || 'В событии пропуска нет пояснения исполнителя.');
    assert.equal(context.evidence.reason, reason);
    assert.deepEqual(context.publicationTargets, ['ship']);
  }
});

test('терминал, bootstrap, loop-ceiling и ворота не превращаются в остановочный диалог', () => {
  for (const patch of [
    { terminal: 'completed' }, { bootstrapStop: {} },
    { cursor: { state: 'stopped', stop: 'loop-ceiling' } },
    { cursor: { state: 'paused', node: 'gate_accept' } },
  ]) {
    assert.throws(() => buildArbiterStopContext({ ...trusted, ...patch }, events, route));
  }

  const gateRoute = {
    ...route,
    nodes: route.nodes.map((node) => node.id === 'verify' ? { ...node, executor: 'gate' } : node),
  };

  assert.throws(() => buildArbiterStopContext(trusted, events, gateRoute), { code: 'not_arbitrable' });
});

test('bootstrap без route pin отбирается до обращения к каталогу и stage events', async () => {
  await assert.rejects(readArbiterStopContext({
    readTrustedAttempt: async () => ({
      ...trusted,
      bootstrapStop: {},
      cursor: null
    }),
  }, {
    factoryControlDir: '/nonexistent-fixture-control', routesDir: '/nonexistent-fixture-routes',
  }, '7'), { code: 'not_arbitrable' });
});

test('источник берётся из последнего exact event, старый mutable report не используется', () => {
  const changed = structuredClone(events);

  changed[2].verdict.findings[0].summary = 'Новое обстоятельство';

  const context = buildArbiterStopContext(trusted, changed, route);

  assert.match(context.sourceText, /Новое обстоятельство/);
  assert.equal(context.reportPath, null);
  assert.match(context.sourceText, /не оставил отдельного сообщения/);
});

test('предыдущий отказ относится к ремонту только при прямом возврате в эту команду', () => {
  const source = {
    ...events[1],
    outcome: 'failed',
    reason: 'Исходный отказ',
    action: { rewind: 'verify' },
    verdict: {
      owner: 'environment',
      findings: ['Нужен доступ', 'Второе', 'Третье', 'Четвёртое'].map((summary) => ({ summary })),
    },
  };
  const read = (previous) => buildArbiterStopContext(trusted, [events[0], previous, events[2]], route);
  const current = read(source);

  assert.equal(current.evidence, events[2]);
  assert.doesNotMatch(current.sourceText, /Исходный отказ|Нужен доступ/);
  assert.deepEqual(current.recovery.trigger.findings, ['Нужен доступ', 'Второе', 'Третье']);
  assert.equal(current.recovery.trigger.reason, 'Исходный отказ');
  assert.equal(current.recovery.lastRetry, undefined);

  for (const change of [
    { action: { rewind: 'future' } },
    { kind: 'human-rewind' },
    { outcome: 'done' },
    { node: 'verify' },
    { sequence: 0 },
  ]) {
    assert.equal(read({ ...source, ...change }).recovery, undefined);
  }
});

test('ручной возврат и повтор другого узла не выдаются за повтор арбитра', () => {
  const rewind = {
    sequence: 3,
    kind: 'human-rewind',
    actor: 'grigdesk-arbiter',
    node: 'verify',
    action: { rewind: 'verify' },
    reason: 'Не включать старую инструкцию',
  };
  const latest = { ...events[2], sequence: 4 };
  const head = { ...trusted, stageIdentity: { ...trusted.stageIdentity, sequence: 4 } };
  const read = (row) => buildArbiterStopContext(head, [...events, row, latest], route);
  const recovery = read(rewind).recovery;

  assert.deepEqual(recovery.lastRetry, { sequence: 3, outcome: 'failed' });
  assert.doesNotMatch(JSON.stringify(recovery), /старую инструкцию/);
  assert.equal(read({ ...rewind, actor: 'human' }).recovery, undefined);
  assert.equal(read({ ...rewind, action: { rewind: 'build' } }).recovery, undefined);
});

test('лимит расходует только возврат арбитра на конкретный этап за всю попытку', () => {
  const rewind = (node, reason, actor = 'grigdesk-arbiter') => ({
    kind: 'human-rewind',
    node,
    actor,
    action: { rewind: node },
    reason,
  });
  const history = [
    ...events,
    rewind('build', 'Исправить проверку'),
    events[1],
    events[2],
    rewind('verify', 'Перепроверить'),
    events[2],
    rewind('verify', 'Проверить вручную', 'human'),
    events[2],
    rewind('build', 'Другая формулировка'),
    events[1],
    events[2],
  ].map((row, sequence) => ({ ...row, sequence }));
  const stageIdentity = { ...trusted.stageIdentity, sequence: history.length - 1 };
  const context = buildArbiterStopContext({ ...trusted, stageIdentity }, history, route);

  assert.deepEqual(context.limitedTargets, ['build']);
  assert.deepEqual(context.targets.map((row) => row.node), ['build', 'verify']);
});

test('смена источника отказа разрывает цепочку возвратов после успешной проверки', () => {
  const source = {
    ...events[1],
    outcome: 'failed',
    action: { rewind: 'verify' },
  };
  const retry = {
    kind: 'human-rewind',
    node: 'verify',
    actor: 'grigdesk-arbiter',
    action: { rewind: 'verify' },
  };
  const passed = { ...events[1], node: 'verify' };
  const stageIdentity = { ...trusted.stageIdentity, sequence: 6 };

  for (const [node, repeated] of [['build', true], ['future', false]]) {
    const history = [events[0], source, events[2], retry, passed, { ...source, node }, events[2]]
      .map((row, sequence) => ({ ...row, sequence }));
    const context = buildArbiterStopContext({ ...trusted, stageIdentity }, history, route);

    assert.equal(context.recovery.repeated, repeated);
    assert.deepEqual(context.limitedTargets, repeated ? ['verify'] : []);
  }
});
