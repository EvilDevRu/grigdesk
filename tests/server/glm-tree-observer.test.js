import assert from 'node:assert/strict';
import test from 'node:test';

import { createGlmTreeObserver } from '../../server/src/lib/glm/treeObserver.ts';
import { GLM_GATE_REVISION, glmGateHash } from '../../shared/node/glmGateProtocol.ts';

const identity = { launchId: 'launch', policyHash: 'a'.repeat(64) };
const record = (seq, type, data = {}) => ({
  type: 'event', event: {
    seq,
    type,
    data
  }
});
const ready = (seq, sessionId) => record(seq, 'grigdesk/glm-ready', {
  ...identity,
  revision: GLM_GATE_REVISION,
  sessionId,
  agentId: sessionId,
});

/**
 * Подмена только carrier follow/page позволяет детерминированно переставлять доставку.
 * Правила владения, нормализация steps и native proof остаются настоящими.
 */
function fixture() {
  const steps = [];
  const usage = [];
  const failures = [];
  const streams = [];
  const pages = [];
  const controller = new AbortController();
  const observer = createGlmTreeObserver({
    ...identity,
    sessionId: 'root',
    signal: controller.signal,
    workTools: [],
    client: {
      rpc: async (_name, request) => {
        pages.push(request);

        return {
        records: Array.from({ length: 60 }, (_, seq) => record(seq, 'user/message')),
        hasMore: false,
      };
      }
    },
    onStep: (step) => steps.push(step),
    onProgress: (value) => usage.push(value),
    onFailure: (error) => failures.push(error),
    openStream: (options) => {
      streams.push(options);

      return { ready: Promise.resolve(), close() { } };
    },
  });
  let nextSeq = 2;

  /**
   * В том же ходе родителя каждое поручение получает отдельный вызов и proof.
   * В каталог ребёнок попадает один раз, даже при повторной активации.
   */
  const delegate = async ({ callId, name, mode, decision = 'allow', link = {} }) => {
    const call = {
      turn: 1,
      callId,
      name,
    };

    await observer.observe(record(nextSeq++, 'tool/call', { ...call, arguments: '{}' }));
    await observer.observe(record(nextSeq++, 'grigdesk/glm-policy', {
      ...identity,
      ...call,
      format: 1,
      consumer: 'chat',
      sessionId: 'root',
      agentId: 'root',
      sha256: glmGateHash({}),
      decision,
      kind: 'other',
      reason: '',
    }));

    const descriptor = {
      ...identity,
      version: 1,
      parentSessionId: 'root',
      parentTurn: 1,
      parentCallId: callId,
      childSessionId: 'child',
      childAgentId: 'child',
      mode,
      ...link,
    };

    if (callId === 'delegate') {
      await observer.observe(record(nextSeq++, 'subagent/catalog', { childId: 'child', mode }));
    }

    await observer.observe(record(nextSeq++, 'grigdesk/glm-delegation', descriptor));

    return descriptor;
  };
  const begin = async (mode = 'one-shot') => {
    await observer.observe(ready(0, 'root'));
    await observer.observe(record(1, 'turn/start', { turn: 1 }));
    await delegate({
      callId: 'delegate',
      name: 'subagent',
      mode,
    });
  };
  const resume = ({ name = 'send_message', link, decision } = {}) => delegate({
    callId: 'resume',
    name,
    mode: 'continuable',
    decision,
    link,
  });

  return {
    observer,
    begin,
    resume,
    steps,
    usage,
    failures,
    streams,
    pages,
    controller
  };
}

test('tree: поздняя страница >50, seed, duplicate suffix и дочерний terminal изолированы', async () => {
  const f = fixture();

  await f.begin();
  assert.equal(f.streams.length, 1);

  const follow = f.streams[0];

  assert.equal(follow.stream, 'subagent');

  follow.onItem({
    type: 'snapshot',
    header: { id: 'child' },
    cursor: 63,
    hasMore: true,
    records: [ready(60, 'child'), record(61, 'turn/start', { turn: 1 }),
    record(62, 'assistant/message', {
      turn: 1,
      step: 1,
      message: { content: [{ type: 'text', text: 'child-only' }] },
      usage: { outputTokens: 7 },
    }), record(63, 'turn/end', { turn: 1, reason: { kind: 'completed' } })],
  });
  follow.onItem(record(62, 'assistant/message', { usage: { outputTokens: 999 } }));
  await f.observer.drain();
  assert.equal(f.failures.length, 0);
  assert.deepEqual(f.pages[0].request, {
    address: {
      kind: 'subagent',
      parentSessionId: 'root',
      childSessionId: 'child',
      mode: 'one-shot'
    },
    throughSeq: 63,
    beforeSeq: 60,
    maxMessages: 100,
  });
  assert.deepEqual(f.usage, [7]);
  assert.equal(f.steps.length, 1);
  assert.equal(f.steps[0].text, 'child-only');
  assert.equal(f.steps[0].parent, 'delegate');
  assert.match(f.steps[0].id, /^glm_[a-f0-9]{64}$/u);
  f.observer.close();
});

test('tree: пропуск seq и связь с неизвестным call закрывают наблюдение отказом', async () => {
  const f = fixture();

  await f.begin();
  f.streams[0].onItem(ready(1, 'child'));
  await assert.rejects(f.observer.drain(), /пропущено событие/u);
  assert.equal(f.failures.length, 1);
  f.observer.close();
});

for (const first of ['родитель', 'субагент']) {
  test(`tree: продолжение в том же ходе, первым отвечает ${first}`, { timeout: 3000 }, async (t) => {
    const f = fixture();

    t.after(() => f.observer.close());
    await f.begin('continuable');

    const follow = f.streams[0];

    await follow.onItem(ready(0, 'child'));
    await follow.onItem(record(1, 'turn/start', { turn: 1 }));
    await follow.onItem(record(2, 'turn/end', { turn: 1, reason: { kind: 'error' } }));

    if (first === 'родитель') {
      await f.resume();
      assert.deepEqual(f.failures, []);
    }

    let drained = false;
    const drain = first === 'родитель' ? f.observer.drain().then(() => {
      drained = true;
    }) : undefined;

    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(drained, false);

    follow.onItem(record(3, 'session/end-seed'));
    follow.onItem(ready(4, 'child'));
    follow.onItem(record(5, 'turn/start', { turn: 2 }));
    follow.onItem(record(6, 'assistant/message', {
      turn: 2,
      step: 1,
      message: { content: [{ type: 'text', text: 'Продолжение' }] },
      usage: { outputTokens: 7 },
    }));
    await new Promise((resolve) => setImmediate(resolve));

    if (first === 'субагент') {
      assert.equal(f.steps.length, 1);
      await f.resume();
    }

    await follow.onItem(record(7, 'turn/end', { turn: 2, reason: { kind: 'completed' } }));
    await (drain ?? f.observer.drain());

    assert.deepEqual(f.failures, []);
    assert.equal(f.streams.length, 1);
    assert.deepEqual(f.steps.map((step) => step.parent), ['delegate', 'resume']);
    assert.equal(f.steps[1].text, 'Продолжение');
    assert.deepEqual(f.usage, [7]);
  });
}

for (const [label, change] of [
  ['одноразовая сессия', { mode: 'one-shot' }],
  ['смена владельца', { link: { parentSessionId: 'other' } }],
  ['смена агента', { link: { childAgentId: 'other' } }],
  ['смена режима', { link: { mode: 'one-shot' } }],
  ['чужой вызов', { link: { parentCallId: 'unknown' } }],
  ['новый запуск вместо продолжения', { name: 'subagent' }],
  ['отказ проверки', { decision: 'deny' }],
]) {
  test(`tree: отклонено повторное делегирование — ${label}`, async () => {
    const f = fixture();

    await f.begin(change.mode ?? 'continuable');
    await f.resume(change);
    assert.equal(f.failures.length, 1);
    assert.equal(f.failures[0].code, 'glm_policy_gate_failed');
    assert.equal(f.streams.length, 1);
    f.observer.close();
  });
}

test('tree: один send_message не подтверждает два продолжения', async () => {
  const f = fixture();

  await f.begin('continuable');

  const link = await f.resume();

  assert.deepEqual(f.failures, []);
  await f.observer.observe(record(9, 'grigdesk/glm-delegation', link));
  assert.equal(f.failures.length, 1);
  f.observer.close();
});

for (const first of ['закрытие потока', 'новое поручение']) {
  test(`tree: обрыв между поручениями не теряется, первым приходит ${first}`, async (t) => {
    const f = fixture();

    t.after(() => f.observer.close());
    await f.begin('continuable');

    const follow = f.streams[0];
    const error = new Error('Поток закрыт');

    await follow.onItem(ready(0, 'child'));
    await follow.onItem(record(1, 'turn/start', { turn: 1 }));
    await follow.onItem(record(2, 'turn/end', { turn: 1 }));

    if (first === 'закрытие потока') {
      follow.onClose(error);
      assert.deepEqual(f.failures, []);
      await f.resume();
    } else {
      await f.resume();
      follow.onClose(error);
    }

    assert.deepEqual(f.failures, [error]);
    await assert.rejects(f.observer.drain(), (failure) => failure === error);
    assert.equal(f.streams.length, 1);
  });
}

test('tree: остановка прерывает ожидание родительского вызова', { timeout: 1000 }, async (t) => {
  const f = fixture();

  t.after(() => f.observer.close());
  await f.begin('continuable');

  const follow = f.streams[0];

  await follow.onItem(ready(0, 'child'));
  await follow.onItem(record(1, 'turn/start', { turn: 1 }));
  await follow.onItem(record(2, 'turn/end', { turn: 1 }));
  await follow.onItem(ready(3, 'child'));
  follow.onItem(record(4, 'turn/start', { turn: 2 }));
  await new Promise((resolve) => setImmediate(resolve));
  f.controller.abort();
  await assert.rejects(f.observer.drain(), { stopped: true });
});
