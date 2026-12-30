import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { FactoryStateAdapter } from '../../server/src/adapters/factoryState.ts';
import { FactoryArbiterWatch } from '../../server/src/lib/factoryArbiterWatch.ts';
import { ArbiterCooldown } from '../../server/src/lib/arbiterCooldown.ts';

// Проекция осталась от старого захода. Схема сопоставляет имя узла и ключ этапа,
// а ссылку на нужное событие несёт только подтверждённое состояние попытки.
async function stalledFixture(t, options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'factory-stop-'));

  t.after(() => rm(root, { recursive: true, force: true }));

  const controlDir = path.join(root, 'control');
  const attempt = 'a_' + '1'.repeat(32);
  const task = '42';
  const results = path.join(controlDir, 'protocol-v2/tasks/t42/attempts', attempt, 'stage-results');
  const registry = {
    CATALOG_PROTOCOL: 'route-v2',
    PROFILE: 'sample',
    ROUTE: 'feature',
    STALLED_HUMAN: '1',
    TESTS: 'failed',
    TESTS_COMMENT: 'Прежняя остановка',
  };
  const adapter = new FactoryStateAdapter({
    stateDir: root,
    profilesDir: root,
    controlDir,
    ...options,
  });
  const identity = {
    taskId: task,
    attemptId: attempt,
    profile: 'sample',
    catalogHash: 'b'.repeat(64),
    route: 'feature',
    routeHash: 'a'.repeat(64),
  };
  const trusted = {
    ...identity,
    attempt,
    task,
    cursor: { state: 'stopped', stop: 'human' },
  };
  const input = {
    registry,
    timeline: [{ ts: '2026-10-11 13:06:01', event: 'route: узел before_code: подготовка к исполнению' }],
    daemonAlive: false,
    task,
    trusted,
  };

  await mkdir(results, { recursive: true, mode: 0o700 });
  adapter.readRegistry = async () => ({ registry, mtime: 0 });
  adapter.readTrustedAttempt = async () => trusted;
  adapter.routeDef = async () => ({
    pos: { before_code: [0, 0] },
    keys: { before_code: 'TESTS' },
    runnerKeys: {},
    optional: [],
    nodes: { before_code: ['agent', 'Тесты', ''] },
  });

  // Последнее событие с максимальным порядковым номером может оказаться
  // непринятым файлом. Для основной карточки важна только цепочка курсора.
  async function commit(sequence, overrides = {}) {
    const raw = JSON.stringify({
      ...identity,
      schema: 1,
      protocolVersion: 2,
      sequence,
      previousEventHash: trusted.stageIdentity?.headEventHash || 'd'.repeat(64),
      kind: 'commit',
      node: 'before_code',
      outcome: 'failed',
      action: { stop: 'human' },
      at: '2026-10-11T13:06:45Z',
      verdict: {
        owner: 'environment',
        findings: [
          {
            id: 'readonly',
            summary: 'Запись\nво второй репозиторий запрещена',
            severity: 'blocking',
          },
          {
            id: 'later',
            summary: 'Побочное замечание',
            severity: 'deferred',
          },
          {
            id: 'digest',
            summary: 'Не записан список сумм',
            severity: 'blocking',
          },
        ],
      },
      ...overrides,
    });
    const headEventHash = createHash('sha256').update(raw).digest('hex');
    const file = path.join(results, `event.${String(sequence).padStart(20, '0')}.${headEventHash}.json`);

    await writeFile(file, raw, { mode: 0o600 });
    trusted.stageIdentity = { sequence, headEventHash };

    return file;
  }

  return {
    input,
    adapter,
    commit,
  };
}

test('карточка и сводка показывают отказ среды из текущего события, даже когда журнал молчит', async (t) => {
  const { input, adapter, commit } = await stalledFixture(t);

  await commit(7);

  const expected = input.trusted.stageIdentity;

  await commit(9, { verdict: { owner: 'human', findings: [{ summary: 'Не этот заход' }] } });
  input.trusted.stageIdentity = expected;

  const graph = await adapter.getTaskGraph(input.task);
  const summary = await adapter.summaryStall(input);

  for (const stall of [summary, graph.stall, graph.nodeMeta.before_code.stall]) {
    assert.equal(stall.stage, 'TESTS');
    assert.equal(stall.node, 'before_code');
    assert.equal(stall.owner, 'environment');
    assert.equal(stall.since, '2026-10-11T13:06:45Z');
    assert.equal(stall.arbitrable, true);
    assert.equal(stall.outcome, 'failed');
    assert.match(stall.title, /отказ среды/);
    assert.match(stall.comment, /Запись во второй репозиторий запрещена/);
    assert.match(stall.comment, /Не записан список сумм/);
    assert.doesNotMatch(stall.comment, /Прежняя|Не этот заход|Побочное/);
    assert.doesNotMatch(stall.hint, /причина не нашлась/);
  }

  assert.equal(graph.nodeMeta.before_code.verdict.owner, 'environment');
  assert.equal(graph.statuses.before_code, 'stall');
});

test('устаревший или повреждённый результат не разрешает разбор новой остановки', async (t) => {
  const { input, adapter, commit } = await stalledFixture(t);

  await commit(7);
  await commit(8, { verdict: null, action: { stop: 'failed' } });

  for (const failure of [false, true]) {
    if (failure) {
      const file = await commit(9);

      await writeFile(file, '{}');
    }

    const graph = await adapter.getTaskGraph(input.task);
    const summary = await adapter.summaryStall(input);

    for (const stall of [summary, graph.stall]) {
      assert.equal(stall.arbitrable, false);
      assert.doesNotMatch(stall.title, /отказ среды/);
    }

    assert.equal(graph.nodeMeta.before_code.verdict, null);
  }
});

test('причина отказа проверки имеет приоритет перед текстом исполнителя', async (t) => {
  const { input, adapter, commit } = await stalledFixture(t);

  await commit(7, { reason: 'сторож отверг сдачу — отсутствует документ этапа' });

  const graph = await adapter.getTaskGraph(input.task);
  const summary = await adapter.summaryStall(input);

  for (const stall of [summary, graph.stall]) {
    assert.equal(stall.comment, 'отсутствует документ этапа');
    assert.equal(stall.outcome, 'failed');
  }
});

test('сохранённый диалог и пауза после отказа не блокируют новую остановку того же этапа', async (t) => {
  let now = Date.parse('2026-10-11T13:00:00Z');

  t.mock.method(Date, 'now', () => now);

  const task = {
    task: '42',
    arbiterHead: 'a'.repeat(64),
    stall: { node: 'tests', arbitrable: true },
  };
  const calls = [];
  const cooldown = new ArbiterCooldown();
  const watch = new FactoryArbiterWatch({
    cooldown,
    prefs: { read: () => ({ arbiter: { auto: true } }) },
    sse: { subscribe: () => () => {} },
    listTasks: async () => [task],
    arbitrate: async (id, reply, head) => {
      calls.push(head);

      if (calls.length === 2) {
        reply.code(503).send({ error: 'executor_unavailable' });

        return null;
      }

      task.stall.conversation = { started: true };

      return { conversationId: 'offline', completion: Promise.resolve() };
    },
    log: { info() {}, warn() {} },
  });

  await watch.tick();
  await watch.tick();
  assert.equal(calls.length, 1);
  assert.equal(cooldown.retry(task.task, task.arbiterHead), null);

  now += 60_000;
  task.stall.conversation = null;
  task.arbiterHead = 'b'.repeat(64);
  await watch.tick();
  await watch.tick();
  assert.equal(calls.length, 2);
  assert.deepEqual(cooldown.retry(task.task, task.arbiterHead), {
    reason: 'model',
    until: now + 30_000,
    canRetryNow: true,
  });

  now += 10_000;
  task.arbiterHead = 'c'.repeat(64);
  assert.equal(cooldown.retry(task.task, task.arbiterHead), null);
  await watch.tick();
  await watch.tick();
  assert.deepEqual(calls, ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)]);
});

test('системные остановки сохраняют узел события и требуют совпадения с курсором', async (t) => {
  const { input, adapter, commit } = await stalledFixture(t);

  for (const [index, kind] of ['no-progress', 'rewind-limit'].entries()) {
    input.trusted.cursor.stop = kind;
    await commit(index + 1, {
      kind,
      outcome: null,
      action: { rewind: 'tests' },
      verdict: null,
    });

    const graph = await adapter.getTaskGraph(input.task);
    const summary = await adapter.summaryStall(input);

    for (const stall of [graph.stall, summary]) {
      assert.equal(stall.node, 'before_code');
      assert.equal(stall.arbitrable, true);
    }
  }

  input.trusted.cursor.stop = 'no-progress';
  assert.equal((await adapter.summaryStall(input)).arbitrable, false);
});

test('причина и срок отсрочки видны только на своей остановке при доступном ходе', async (t) => {
  let now = Date.parse('2026-10-11T13:00:00Z');
  let started = false;
  let nextAutoReview;

  t.mock.method(Date, 'now', () => now);

  const cooldown = new ArbiterCooldown();
  const { input, adapter, commit } = await stalledFixture(t, {
    arbiterRetry: (task, head) => cooldown.retry(task, head, 'fixture'),
    arbiterConversations: { readSummary: () => ({ started, nextAutoReview }), history: () => [] },
  });

  await commit(7);
  cooldown.hold(input.task, input.trusted.stageIdentity.headEventHash, 'arbiter_workspace_unavailable');

  const graph = await adapter.getTaskGraph(input.task);
  const summary = await adapter.summaryStall(input);

  for (const stall of [summary, graph.stall, graph.nodeMeta.before_code.stall]) {
    assert.deepEqual(stall.arbiterRetry, {
      reason: 'workspace',
      until: now + 30_000,
      canRetryNow: true,
    });
  }

  started = true;
  assert.equal((await adapter.getTaskGraph(input.task)).stall.arbiterRetry, undefined);
  nextAutoReview = 'repair';
  assert.equal((await adapter.getTaskGraph(input.task)).stall.arbiterRetry.reason, 'workspace');
  nextAutoReview = undefined;
  started = false;
  await commit(9);
  assert.equal((await adapter.summaryStall(input)).arbiterRetry, undefined);

  cooldown.hold(input.task, input.trusted.stageIdentity.headEventHash, 'sensitive backend details');
  assert.deepEqual((await adapter.summaryStall(input)).arbiterRetry, {
    reason: 'failed', until: now + 300_000,
  });
  now += 300_000;
  assert.equal((await adapter.summaryStall(input)).arbiterRetry, undefined);
});

test('новый ход на той же остановке сохраняет паузу после отказа запуска или провайдера', async () => {
  const cooldown = new ArbiterCooldown();
  const invoke = () => Promise.reject(new Error('fixture failed'));

  cooldown.hold('71', 'same');
  assert.ok(cooldown.active('71', 'same', 'executor'));
  assert.equal(cooldown.active('71', 'same', 'executor', true), null);
  await assert.rejects(cooldown.invoke('executor', new AbortController().signal, invoke));
  assert.equal(cooldown.active('71', 'same', 'executor', true)?.reason, 'provider');
  assert.equal(cooldown.retry('71', 'same', 'executor')?.reason, 'provider');
  cooldown.hold('71', 'same', 'no_model');
  assert.equal(cooldown.active('71', 'same', 'executor', true)?.reason, 'provider');
  assert.equal(cooldown.active('71', 'same', 'other', true)?.reason, 'model');
});

test('повтор подготовки начинается через полминуты и замедляется лишь при том же отказе', (t) => {
  let now = Date.parse('2026-10-11T13:00:00Z');

  t.mock.method(Date, 'now', () => now);

  const cooldown = new ArbiterCooldown();

  for (const delay of [30, 60, 120, 240, 300, 300]) {
    cooldown.hold('71', 'same', 'runtime_unsupported');
    assert.deepEqual(cooldown.retry('71', 'same'), {
      reason: 'runtime',
      until: now + delay * 1000,
      canRetryNow: true,
    });
    now += delay * 1000;
    cooldown.prune();
    assert.equal(cooldown.active('71', 'same'), null);
  }

  cooldown.hold('71', 'same', 'conversation_busy');
  assert.deepEqual(cooldown.retry('71', 'same'), {
    reason: 'busy',
    until: now + 30_000,
    canRetryNow: true,
  });
  cooldown.hold('71', 'new', 'conversation_busy');
  assert.deepEqual(cooldown.retry('71', 'new'), {
    reason: 'busy',
    until: now + 30_000,
    canRetryNow: true,
  });
  now += 600_000;
  cooldown.prune();
  cooldown.hold('71', 'new', 'conversation_busy');
  assert.deepEqual(cooldown.retry('71', 'new'), {
    reason: 'busy',
    until: now + 30_000,
    canRetryNow: true,
  });
});

test('перепривязка снимает только отказ движка своей остановки и сохраняет паузу провайдера', async () => {
  const cooldown = new ArbiterCooldown();
  const invoke = () => Promise.reject(new Error('fixture failed'));

  await assert.rejects(cooldown.invoke('executor', new AbortController().signal, invoke));
  cooldown.hold('71', 'same', 'runtime_unsupported');
  cooldown.hold('72', 'other', 'runtime_unsupported');
  cooldown.runtimeRebound('71', 'wrong');
  assert.equal(cooldown.retry('71', 'same')?.reason, 'runtime');
  cooldown.runtimeRebound('71', 'same');
  assert.equal(cooldown.retry('71', 'same'), null);
  assert.equal(cooldown.retry('71', 'same', 'executor')?.reason, 'provider');
  assert.equal(cooldown.retry('72', 'other')?.reason, 'runtime');
  cooldown.hold('71', 'same', 'no_model');
  cooldown.runtimeRebound('71', 'same');
  assert.equal(cooldown.retry('71', 'same')?.reason, 'model');
});

test('досрочный повтор не снимает паузу исполнителя и неизвестный отказ', async (t) => {
  const cooldown = new ArbiterCooldown();
  const start = Date.now();
  let now = start;

  t.mock.method(Date, 'now', () => now);
  await assert.rejects(cooldown.invoke('model', new AbortController().signal, async () => {
    throw new Error('Временный отказ');
  }));
  cooldown.hold('71', 'head', 'runtime_unsupported');
  assert.equal(cooldown.retrySetup('71', 'head', start + 300_000, 'model'), false);

  // Пауза провайдера короче паузы подготовки, но всё ещё действует.
  now += 290_000;
  cooldown.hold('72', 'head', 'no_model');
  assert.equal(cooldown.retry('72', 'head', 'model').canRetryNow, undefined);
  assert.equal(cooldown.retrySetup('72', 'head', now + 30_000, 'model'), false);
  now += 10_000;
  assert.equal(cooldown.retrySetup('72', 'head', now + 20_000, 'model'), true);

  cooldown.hold('73', 'head', 'failed');
  assert.equal(cooldown.retrySetup('73', 'head', now + 300_000, 'model'), false);
});

test('ошибка исполнителя ограничивает только его провайдера, отмена не вводит паузу', async (t) => {
  let now = Date.parse('2026-10-11T13:00:00Z');

  t.mock.method(Date, 'now', () => now);

  const changes = [];
  const cooldown = new ArbiterCooldown(() => changes.push(now));
  const task = {
    task: '42',
    arbiterHead: 'a'.repeat(64),
    stall: { node: 'tests', arbitrable: true },
  };
  const arbiter = { auto: false, modelRef: { provider: 'fixture', model: 'review' } };
  const calls = [];
  const watch = new FactoryArbiterWatch({
    cooldown,
    prefs: { read: () => ({ arbiter }) },
    sse: { subscribe: () => () => {} },
    listTasks: async () => [task],
    arbitrate: async (id, reply, head) => {
      calls.push(head);

      return { conversationId: 'offline' };
    },
    log: { info() {}, warn() {} },
  });

  await watch.tick();
  assert.equal(calls.length, 0);
  arbiter.auto = true;

  const providerError = () => Promise.reject(new Error('fixture failed'));
  const signal = new AbortController().signal;

  await assert.rejects(cooldown.invoke('fixture', AbortSignal.abort(), providerError));
  assert.equal(changes.length, 0);
  await assert.rejects(cooldown.invoke('fixture', signal, providerError));
  assert.equal(changes.length, 1);
  assert.equal(cooldown.retry('42', task.arbiterHead, 'other'), null);
  assert.deepEqual(cooldown.retry('42', task.arbiterHead, 'fixture'), {
    reason: 'provider', until: now + 300_000,
  });

  await watch.tick();
  assert.equal(calls.length, 0);

  now += 300_000;
  await watch.tick();
  assert.deepEqual(calls, [task.arbiterHead]);
});
