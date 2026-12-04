import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { testDeepSeekBinarySelection } from '../helpers/deepseekBinary.mts';
import { testWithDeepSeekBinary as test } from '../helpers/deepseekIntegration.mts';

/**
 * События получает настоящий host gate, а shell возвращает детерминированный ответ helper.
 * Фикстура хранит журнал обеих сессий и использует plugin из выбранного ELF.
 */
async function fixture(t, tool = 'subagent_fork') {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'glm-alpha-lineage-'));
  const host = path.join(scratch, 'glmGate.mjs');
  const policyFile = path.join(scratch, 'policy.json');
  const handlers = new Map();
  const { generation } = await testDeepSeekBinarySelection();

  t.after(() => rm(scratch, { recursive: true, force: true }));
  await copyFile(path.join(generation, 'glmGate.mjs'), host);
  await copyFile(path.join(generation, 'glmGateProtocol.mjs'), path.join(scratch, 'glmGateProtocol.mjs'));
  await writeFile(policyFile, '{}');

  const { apply } = await import(pathToFileURL(host).href);
  const parent = agent('parent');
  const child = agent('child', parent.session.id);
  const ctx = {
    on(event, callback) {
      handlers.set(event, callback);
    },
    provide() {},
    agents: {
      list: () => [parent, child],
      get: (id) => [parent, child].find((entry) => entry.id === id),
    },
    tools: {
      guard(callback) {
        handlers.set('guard', callback);
      },
    },
    sessionProjections: { stateOf: () => ({ lastTurn: 1 }) },
    shell: {
      resolve: (request) => request,
      /**
       * Возвращает подтверждение подготовки или точную привязку вызова.
       * Фикстура заменяет shell, сохраняя проверку ответа в gate.
       */
      async execute(request) {
        const input = JSON.parse(request.stdin);
        const output = input.preflight ? { ready: true, ...input.preflight } : {
          ...input.binding,
          decision: 'allow',
          kind: 'test',
          reason: 'fixture',
        };

        return {
          result: async () => ({
            exitCode: 0,
            stdout: { text: JSON.stringify(output) },
          }),
        };
      },
    },
  };

  await apply(ctx, {
    command: 'fixture',
    launchId: 'fixture-launch',
    policyFile,
    visibleTools: [tool],
  });
  handlers.get('agent/created')({ agent: parent });

  const execution = {
    agent: parent,
    callId: 'parent-call',
    name: tool,
    arguments: { prompt: 'fixture' },
    signal: new AbortController().signal,
  };

  await handlers.get('tools/pre-execute')(execution, () => undefined);
  assert.equal(handlers.get('guard')(execution), undefined);

  return {
    parent,
    child,
    handlers,
    execution,
  };
}

/**
 * Сессии форка имеют один наследованный event и отдельные журналы для новых записей.
 * Контракт использует объект Session, поэтому фикстура передаёт его в оба hook.
 */
function agent(id, parentSession) {
  const events = [];

  return {
    id,
    events,
    inbox: {
      nextTurn: [],
      nextStep: [],
    },
    cancel() {},
    session: {
      id,
      header: {
        cwd: os.tmpdir(),
        origin: parentSession ? 'subagent' : 'root',
        parentSession,
      },
      inheritedEventCount: parentSession ? 1 : 0,
      ownEvents: () => events,
      append(type, data) {
        events.push({ type, data });
      },
    },
  };
}

for (const order of ['descriptor', 'created']) {
  test(`GLM связывает ребёнка после записи в каталог, первым приходит ${order}`, async (t) => {
    const { parent, child, handlers, execution } = await fixture(t);
    const descriptor = {
      type: 'subagent/descriptor',
      seq: 1,
      data: { mode: 'one-shot' },
    };
    const links = () => parent.events.filter((event) => event.type === 'grigdesk/glm-delegation');
    const create = () => handlers.get('agent/created')({ agent: child });
    const describe = () => handlers.get('session/event')(child.session, descriptor);

    await handlers.get('tools/execute')(execution, async () => {
      handlers.get('session/event')(child.session, {
        ...descriptor,
        seq: 0,
        data: { mode: 'continuable' },
      });

      const events = order === 'descriptor' ? [describe, create] : [create, describe];

      events[0]();
      assert.equal(links().length, 0);
      events[1]();
      assert.equal(links().length, 0);

      const catalog = {
        type: 'subagent/catalog',
        data: { childId: child.session.id, mode: 'one-shot' },
      };

      handlers.get('session/event')(child.session, catalog);
      handlers.get('session/event')(parent.session, {
        ...catalog,
        data: { ...catalog.data, mode: 'continuable' },
      });
      await Promise.resolve();
      assert.equal(links().length, 0);

      handlers.get('session/event')(parent.session, catalog);
      assert.equal(links().length, 0);
      await Promise.resolve();
      assert.equal(links().length, 1);
      assert.equal(links()[0].data.parentCallId, execution.callId);
      assert.equal(links()[0].data.childSessionId, child.session.id);
      assert.equal(links()[0].data.launchId, 'fixture-launch');
      assert.equal(await handlers.get('agent/pre-step')({ agent: child }, () => 'proceed'), 'proceed');

      describe();
      assert.equal(links().length, 1);
      assert.deepEqual(await handlers.get('agent/pre-step')({ agent: child }, () => assert.fail()),
        { kind: 'reject' });
    });
  });
}

test('GLM связывает возобновлённого ребёнка после приёма поручения от родителя', async (t) => {
  const { parent, child, handlers, execution } = await fixture(t, 'send_message');
  const links = () => parent.events.filter((event) => event.type === 'grigdesk/glm-delegation');

  const deliver = (senderSessionId) => handlers.get('agent/inbox/inserted')({
    agent: child,
    message: { source: { kind: 'agent-message', senderSessionId } },
  });

  child.session.append('subagent/descriptor', { mode: 'continuable' });

  await handlers.get('tools/execute')(execution, async () => {
    handlers.get('agent/created')({ agent: child });
    assert.equal(links().length, 0);
    deliver('другой-агент');
    assert.equal(links().length, 0);
    deliver(parent.id);
    deliver(parent.id);
    assert.equal(links().length, 1);
    assert.equal(links()[0].data.parentCallId, execution.callId);
    assert.equal(await handlers.get('agent/pre-step')({ agent: child }, () => 'proceed'), 'proceed');
  });
});
