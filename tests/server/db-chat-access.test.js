import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Duplex } from 'node:stream';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { createPermissionQueue } from '../../server/src/lib/chat/permissionQueue.ts';
import { createDbBroker } from '../../server/src/lib/db/broker.ts';
import { createDbChatAccess } from '../../server/src/lib/db/chatAccess.ts';
import { createHumanDbQueries } from '../../server/src/lib/db/humanQueries.ts';
import { createDbReview } from '../../server/src/lib/db/review.ts';
import { createDbSessionManager } from '../../server/src/lib/db/sessionManager.ts';
import redis from '../../server/src/lib/db/engines/redis.ts';
import dbModule from '../../server/src/modules/db/index.ts';
import {
  chatAppFixture,
  controlledExecutor,
  saveChat,
  TEST_MODEL_REF,
  waitFor,
} from './helpers/chat-turns.js';

const requireServer = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = requireServer('fastify');
const scope = {
  projectId: 'shop',
  chatKey: 'chat_a',
  runId: 'run_a',
};
const input = {
  action: 'query',
  label: 'main',
  role: 'read',
  text: 'SELECT id, email FROM orders WHERE id = ?',
  params: ['7'],
};

/**
 * Настоящие очередь, сессия и посредник общаются с автономным драйвером.
 * Даже с включённым автоматическим допуском PROD обязан ждать оба решения.
 */
async function fixture(t, options = {}) {
  const calls = [];
  const audit = options.audit ?? [];
  const permissionQueue = createPermissionQueue();
  const review = createDbReview(permissionQueue);
  const engine = {
    open: async () => ({ readOnlyActive: true }),
    close: async () => {},
    analyze: (text) => ({
      queryClass: text === input.text ? 'read' : 'write',
      single: true,
    }),
    estimate: () => assert.fail('Оценка до подтверждения'),
    schema: async () => [{ table: 'orders' }],
    execute: async (_handle, query) => {
      calls.push(query);

      return [{ id: 7, email: 'hidden@example.test' }];
    },
    ...options.engine,
  };
  const engines = { get: () => engine };
  const sessions = createDbSessionManager({ engines, permissionQueue });
  const session = await sessions.open({
    profile: {
      ...scope,
      id: 'profile',
      engine: 'test',
      role: 'read',
      label: 'main',
      prod: true,
    },
    chatOnly: true,
  });
  const access = createDbChatAccess(sessions);
  const heads = [
    {
      id: 'chat_a',
      title: 'Проверка',
      catalogProjectId: 'shop',
      previewSource: 'private',
    },
    {
      id: 'chat_b',
      catalogProjectId: 'shop',
      archived: true,
    },
    { id: 'chat_c', catalogProjectId: 'other' },
  ];

  access.attach({
    heads: async () => heads,
    head: async (id) => heads.find((row) => row.id === id),
    project: async () => options.project ?? scope.projectId,
    active: () => scope.runId,
  });
  t.after(() => sessions.dispose());

  const broker = createDbBroker({
    sessions,
    engines,
    permissionQueue,
    pluginEnabled: () => true,
    settings: () => ({ autoRead: true, autoReadProd: true }),
    audit: {
      append: async (entry) => {
        audit.push(entry);
      },
    },
  });
  const grant = (patch = {}) => access.grant(session.id, {
    generation: session.generation,
    chatKey: scope.chatKey,
    duration: 'turn',
    runId: scope.runId,
    ...patch,
  });

  return {
    grant,
    sessions,
    access,
    review,
    broker,
    session,
    calls,
    audit,
    permissionQueue,
  };
}

test('Адресный допуск не расширяется через старый API, другой проект, чат или ход', async (t) => {
  const { grant, sessions, access, broker, session } = await fixture(t);
  const list = (patch) => broker.invoke({ ...scope, ...patch }, { action: 'list' });

  assert.deepEqual(await list(), []);
  assert.equal((await sessions.setAgentAccess(session.id, true)).ok, false);
  assert.deepEqual(await access.targets(session.id), [
    {
      chatKey: 'chat_a',
      title: 'Проверка',
      runId: scope.runId,
    },
  ]);
  await assert.rejects(grant({ chatKey: 'chat_b' }), { code: 'chat_scope_unavailable' });
  await assert.rejects(grant({ chatKey: 'chat_c' }), { code: 'chat_scope_unavailable' });
  await assert.rejects(grant({ runId: 'old' }), { code: 'turn_lost' });
  await assert.rejects(grant({ duration: 'always' }), { code: 'invalid_grant' });
  await grant();
  await assert.rejects(grant(), { code: 'session_lost' });

  assert.deepEqual(await list(), [{
    label: 'main',
    role: 'read',
    engine: 'test',
  }]);
  assert.deepEqual(await list({ chatKey: 'chat_d' }), []);
  assert.deepEqual(await list({ projectId: 'other' }), []);
  assert.deepEqual(await list({ runId: 'other' }), []);
  assert.deepEqual(await list({ runId: undefined }), []);
  assert.equal((await broker.invoke({ ...scope, chatKey: 'other' }, { ...input, ...scope })).ok, false);
  access.endTurn(scope.chatKey, 'older');
  assert.equal(sessions.get(session.id).agentAllowed, true);
  access.endTurn(scope.chatKey, scope.runId);
  assert.equal(sessions.get(session.id).agentAllowed, false);
});

test('Повторная сессия одной базы доступна другому чату, но не перехватывает допуск', async (t) => {
  const { sessions, grant, session } = await fixture(t);
  const profile = sessions.find(session.id).profile;
  const second = await sessions.open({ profile });
  const granted = await grant();

  assert.throws(() => sessions.setChatAccess(second.id, second.generation, {
    ...granted.chatAccess,
    duration: 'session',
    runId: '',
  }), { code: 'ambiguous_session' });
  assert.equal((await sessions.setAgentAccess(second.id, true)).error, 'ambiguous_session');
  assert.equal(sessions.get(second.id).agentAllowed, false);

  sessions.setChatAccess(second.id, second.generation, { ...granted.chatAccess, chatKey: 'chat_d' });

  const live = (key) => sessions.findForAgent(scope.projectId, 'main', 'read', key, scope.runId);

  assert.equal(live(scope.chatKey).id, session.id);
  assert.equal(live('chat_d').id, second.id);
  await sessions.setAgentAccess(session.id, false);
  assert.equal(live(scope.chatKey), null);
  assert.equal(live('chat_d').id, second.id);
});

test('До выдачи адресного допуска нужен отзыв проектного доступа к тому же профилю', async (t) => {
  const { sessions, grant, session } = await fixture(t);
  const profile = sessions.find(session.id).profile;
  const existing = await sessions.open({ profile });

  await sessions.setAgentAccess(existing.id, true);
  await assert.rejects(grant(), { code: 'ambiguous_session' });
  await sessions.setAgentAccess(existing.id, false);
  assert.equal((await grant()).chatAccess.chatKey, scope.chatKey);
});

test('Права проекта и read-only проверяются на сервере', async (t) => {
  const other = await fixture(t, { project: 'another' });
  const writable = await fixture(t, { engine: { open: () => ({ readOnlyActive: false }) } });

  await assert.rejects(other.grant(), { code: 'chat_scope_unavailable' });
  await assert.rejects(writable.grant(), { code: 'read_only_required' });
});

test('Проверка срока действует независимо от таймера и от режима разрешений чата', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 });

  const { grant, broker, sessions, session } = await fixture(t);

  await grant({ duration: '15m' });
  t.mock.timers.setTime(1_000 + 900_001);
  assert.deepEqual(await broker.invoke(scope, { action: 'list' }), []);
  t.mock.timers.tick(1);
  assert.equal(sessions.get(session.id).agentAllowed, false);
});

test('Ограничение до схемы действует до разбора SQL и требует обоих решений для схемы', async (t) => {
  const { grant, broker, review, calls } = await fixture(t, { engine: {
    analyze: () => assert.fail('При доступе к схеме SQL не передаётся драйверу'),
  } });

  await assert.rejects(grant({ scope: 'write' }), { code: 'invalid_grant' });
  await grant({ scope: 'schema' });
  assert.equal((await broker.invoke(scope, input)).error, 'data_access_required');
  assert.deepEqual(review.list(), []);
  assert.deepEqual(calls, []);

  const pending = broker.invoke(scope, { ...input, action: 'schema' });
  const execute = await waitFor(() => review.list()[0]);

  await review.answer(execute.pid, { allow: true, phase: 'execute' });

  const release = await waitFor(() => review.list()[0]);

  await review.answer(release.pid, {
    allow: true,
    phase: 'release',
    fields: ['table'],
  });
  assert.deepEqual((await pending).rows, [{ table: 'orders' }]);
});

test('Смена объёма прав сохраняет срок и аннулирует открытую карточку передачи', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 });

  const { grant, broker, review, access, sessions, session } = await fixture(t);
  const first = await grant({ duration: '15m', scope: 'read' });
  const change = (generation, scope, chatKey = 'chat_a') => access.changeScope(session.id, {
    chatKey,
    generation,
    scope,
  });
  const pending = broker.invoke(scope, input);

  await setImmediate();
  await review.answer(review.list()[0].pid, { allow: true, phase: 'execute' });
  await setImmediate();

  const [release] = review.list();

  assert.equal(release.phase, 'release');
  await assert.rejects(change(first.generation, 'schema', 'chat_b'), { code: 'session_lost' });
  await assert.rejects(change(first.generation, 'other'), { code: 'invalid_grant' });
  t.mock.timers.tick(100_000);

  const second = await change(first.generation, 'schema');

  assert.equal(second.chatAccess.scope, 'schema');
  assert.equal((await pending).ok, false);
  assert.equal((await review.answer(release.pid, {
    phase: 'release',
    allow: true,
    fields: ['id'],
  })).ok, false);
  assert.deepEqual(review.list(), []);
  await assert.rejects(change(first.generation, 'read'), { code: 'session_lost' });
  assert.equal((await broker.invoke(scope, input)).error, 'data_access_required');

  const third = await change(second.generation, 'read');

  assert.equal(third.chatAccess.expiresAt, first.chatAccess.expiresAt);
  t.mock.timers.tick(800_001);
  assert.equal(sessions.get(session.id).agentAllowed, false);
  await assert.rejects(change(third.generation, 'schema'), { code: 'session_lost' });
});

test('Переход к схеме во время исполнения блокирует запоздалый результат', async (t) => {
  const task = Promise.withResolvers();
  const state = await fixture(t, { engine: { execute: () => task.promise } });
  const grant = await state.grant();
  const pending = state.broker.invoke(scope, input);

  await setImmediate();
  await state.review.answer(state.review.list()[0].pid, { allow: true, phase: 'execute' });
  await setImmediate();
  await state.access.changeScope(grant.id, {
    generation: grant.generation,
    chatKey: scope.chatKey,
    scope: 'schema',
  });
  task.resolve([{ id: 8 }]);
  assert.equal((await pending).ok, false);
  assert.deepEqual(state.review.list(), []);
  assert.equal(state.sessions.get(grant.id).chatAccess.scope, 'schema');
});

test('PROD требует разрешения для чтения и отдельного выбора полей до передачи', async (t) => {
  const { grant, review, broker, calls } = await fixture(t);

  await grant();
  assert.equal((await broker.invoke(scope, { ...input, text: 'DELETE FROM orders' })).ok, false);
  assert.equal(review.list().length, 0);

  const pending = broker.invoke(scope, input);

  await setImmediate();
  assert.equal(calls.length, 0);

  const [execute] = review.list();

  assert.equal(execute.phase, 'execute');
  assert.deepEqual(review.get(execute.pid).params, ['7']);
  assert.equal(review.answerLegacy(execute.pid, { allow: true }).ok, false);
  assert.equal((await review.answer(execute.pid, { allow: true, phase: 'execute' })).ok, true);
  await setImmediate();
  assert.equal(calls.length, 1);

  const [release] = review.list();

  assert.notEqual(release.pid, execute.pid);
  assert.equal(review.get(release.pid).preview.rows[0].email, 'hidden@example.test');
  assert.equal((await review.answer(release.pid, { allow: true, phase: 'execute' })).ok, false);
  assert.equal(review.answerLegacy(release.pid, { allow: true }).ok, false);

  for (const fields of [[], ['missing'], ['id', 1], null]) {
    const decision = await review.answer(release.pid, {
      allow: true,
      phase: 'release',
      fields,
    });

    assert.equal(decision.error, 'invalid_fields');
    assert.equal(review.list()[0].pid, release.pid);
  }

  await review.answer(release.pid, {
    allow: true,
    phase: 'release',
    fields: ['id'],
  });

  const result = await pending;

  assert.deepEqual(result.rows, [{ id: 7 }]);
  assert.ok(result.untrusted);
  assert.doesNotMatch(JSON.stringify(result), /hidden|email/u);
});

test('Отказ человека на release пишется в аудит как human_deny', async (t) => {
  const { grant, review, broker, audit } = await fixture(t);

  await grant();

  const pending = broker.invoke(scope, input);
  const execute = await waitFor(() => review.list().find((request) => request.phase === 'execute'));

  assert.equal((await review.answer(execute.pid, { allow: true, phase: 'execute' })).ok, true);

  const release = await waitFor(() => review.list().find((request) => request.phase === 'release'));

  assert.equal((await review.answer(release.pid, { allow: false, phase: 'release' })).ok, true);
  assert.deepEqual(await pending, { ok: false, error: 'result_withheld' });

  const entry = audit.find((row) => row.actor === 'agent' && row.outcome === 'result_withheld');

  assert.equal(entry?.decision, 'human_deny');
});

test('Потеря сессии до release остаётся внутренним отказом', async (t) => {
  const { grant, review, broker, sessions, session, audit } = await fixture(t);

  await grant();

  const pending = broker.invoke(scope, input);
  const execute = await waitFor(() => review.list().find((request) => request.phase === 'execute'));

  assert.equal((await review.answer(execute.pid, { allow: true, phase: 'execute' })).ok, true);

  const release = await waitFor(() => review.list().find((request) => request.phase === 'release'));

  assert.equal(await sessions.close(session.id), true);
  assert.equal((await review.answer(release.pid, { allow: false, phase: 'release' })).ok, false);
  assert.deepEqual(await pending, { ok: false, error: 'session_lost' });

  const entry = audit.find((row) => row.actor === 'agent' && row.outcome === 'session_lost');

  assert.equal(entry?.decision, 'internal_deny');
});

test('Отзыв снимает предпросмотр схемы, позднее решение не раскрывает данные', async (t) => {
  const { grant, review, broker, sessions, session } = await fixture(t);

  await grant();

  const pending = broker.invoke(scope, { ...input, action: 'schema' });

  await setImmediate();

  const [execute] = review.list();

  assert.equal(review.get(execute.pid).query, 'Просмотр схемы');
  await review.answer(execute.pid, { allow: true, phase: 'execute' });
  await setImmediate();

  const [release] = review.list();

  assert.deepEqual(review.get(release.pid).preview.rows, [{ table: 'orders' }]);
  await sessions.setAgentAccess(session.id, false);
  assert.deepEqual(review.list(), []);
  assert.deepEqual(await pending, { ok: false, error: 'access_revoked' });
  assert.equal((await review.answer(release.pid, { allow: true, phase: 'release' })).ok, false);
});

test('Обрыв до ответа драйвера исключает выдачу даже уже разрешённого чтения', async (t) => {
  const task = Promise.withResolvers();
  const state = await fixture(t, { engine: { execute: () => task.promise } });

  await state.grant();

  const pending = state.broker.invoke(scope, input);

  await setImmediate();

  const [execute] = state.review.list();

  await state.review.answer(execute.pid, { allow: true, phase: 'execute' });
  await setImmediate();
  await state.sessions.close(state.session.id);
  task.resolve([{ id: 7 }]);
  assert.equal((await pending).ok, false);
  assert.deepEqual(state.review.list(), []);
});

test('HTTP не расширяет доступ старого окна и требует scope по новому адресу', async (t) => {
  const { session, sessions, access } = await fixture(t);
  const app = Fastify();

  t.after(() => app.close());
  app.decorate('pluginEnabled', () => true);
  app.addHook('onRequest', async (req) => {
    req.authKind = req.headers.test;
  });
  await app.register(dbModule, { service: {
    listSessions: sessions.list,
    grantChatAccess: access.grant,
    changeChatScope: access.changeScope,
  } });

  const base = '/api/db/sessions/' + session.id;
  const headers = { test: 'session' };
  const make = (method, payload, authorized = true) => app.inject({
    method,
    url: base + '/chat-permissions',
    headers: authorized ? headers : {},
    payload,
  });
  const start = {
    generation: session.generation,
    chatKey: scope.chatKey,
    duration: '15m',
  };
  const first = { ...start, scope: 'schema' };

  assert.equal((await make('PUT', first, false)).statusCode, 403);
  assert.equal((await make('PUT', start)).statusCode, 400);
  assert.equal((await make('PUT', { ...start, scope: 'write' })).statusCode, 400);
  assert.equal((await make('PATCH', first)).statusCode, 409);
  assert.equal(sessions.get(session.id).agentAllowed, false);

  const grant = (await make('PUT', first)).json();
  const next = {
    generation: grant.generation,
    chatKey: scope.chatKey,
    scope: 'read',
  };
  const result = await app.inject({ url: '/api/db/sessions', headers });

  assert.equal(result.json().scopedGrants, true);
  assert.equal(result.json().sessions[0].chatAccess.scope, 'schema');
  assert.equal((await make('PATCH', next, false)).statusCode, 403);
  assert.equal((await make('PATCH', first)).statusCode, 409);
  assert.equal((await app.inject({
    method: 'PUT',
    url: base + '/chat-access',
    headers,
    payload: { ...start, generation: grant.generation },
  })).statusCode, 409);

  const changed = await make('PATCH', { ...next, duration: 'session' });

  assert.equal(changed.statusCode, 200);
  assert.equal(changed.json().chatAccess.scope, 'read');
  assert.equal(changed.json().chatAccess.expiresAt, grant.chatAccess.expiresAt);
  assert.equal(changed.json().chatAccess.duration, '15m');
  assert.equal((await make('PATCH', next)).statusCode, 409);
});

test('Для списка Redis в режиме схемы карточка предупреждает о передаче имён ключей', async (t) => {
  const { grant, broker, review } = await fixture(t, { engine: {
    capabilities: { browse: 'keys' },
  } });

  await grant({ scope: 'schema' });

  const pending = broker.invoke(scope, { ...input, action: 'schema' });
  const execute = await waitFor(() => review.list()[0]);

  assert.match(review.get(execute.pid).query, /имена ключей.*SCAN/u);
  await review.answer(execute.pid, { allow: false, phase: 'execute' });
  assert.equal((await pending).ok, false);
});

test('HTTP допускает выдачу доступа и чтение предпросмотра только в сессии человека', async (t) => {
  const { session, access, review, broker } = await fixture(t);
  const app = Fastify();

  t.after(() => app.close());
  app.decorate('pluginEnabled', () => true);
  app.addHook('onRequest', async (request) => {
    request.authKind = request.headers.test;
  });
  await app.register(dbModule, { service: {
    listTargets: access.targets,
    grantChatAccess: access.grant,
    listRequests: review.list,
    getRequest: review.get,
    answerRequest: review.answer,
  } });

  const url = '/api/db/sessions/' + session.id;
  const headers = { test: 'session' };

  assert.equal((await app.inject('/api/db/requests')).statusCode, 403);
  assert.equal((await app.inject({ url: url + '/targets', headers })).json().targets.length, 1);

  const grant = await app.inject({
    method: 'PUT',
    url: url + '/chat-access',
    headers,
    payload: {
      generation: 1,
      duration: 'session',
      chatKey: 'chat_a',
    },
  });

  assert.equal(grant.json().agentAllowed, true);
  assert.equal(grant.json().chatAccess.chatKey, 'chat_a');

  const pending = broker.invoke(scope, input);
  const request = await waitFor(() => review.list()[0]);
  const list = await app.inject({ url: '/api/db/requests', headers });
  const path = '/api/db/requests/' + request.pid;

  assert.deepEqual(list.json().waiting, [request]);
  assert.doesNotMatch(list.body, /SELECT|params|query|preview/u);
  assert.equal((await app.inject(path)).statusCode, 403);
  assert.equal((await app.inject({ url: path, headers })).json().detail.query, input.text);
  await review.answer(request.pid, { allow: true, phase: 'execute' });

  const release = await waitFor(() => review.list()[0]);
  const urlResult = '/api/db/requests/' + release.pid;
  const summary = await app.inject({ url: '/api/db/requests', headers });
  const detail = await app.inject({ url: urlResult, headers });

  assert.doesNotMatch(summary.body, /hidden|email|preview|SELECT|params/u);
  assert.equal((await app.inject({ url: path, headers })).statusCode, 409);
  assert.equal((await app.inject(urlResult)).statusCode, 403);
  assert.equal(detail.headers['cache-control'], 'no-store');
  assert.equal(detail.json().detail.preview.rows[0].email, 'hidden@example.test');
  await review.answer(release.pid, { allow: false, phase: 'release' });
  assert.equal((await pending).ok, false);
  assert.equal((await app.inject({ url: urlResult, headers })).statusCode, 409);
});

test('Redis получает COMMAND INFO только после согласия, запись отклоняется', async (t) => {
  const commands = [];
  const engine = {
    capabilities: redis.capabilities,
    analyze: redis.analyze,
    open: async () => ({
      readOnlyActive: true,
      commandInfo(command) {
        commands.push(command);

        return { flags: [command === 'GET' ? 'readonly' : 'write'] };
      },
    }),
  };
  const { grant, broker, review, calls } = await fixture(t, { engine });
  const request = (text) => broker.invoke(scope, { ...input, text });

  await grant();

  const declined = request('GET order:1');

  await setImmediate();
  assert.deepEqual(commands, []);
  await review.answer(review.list()[0].pid, { allow: false, phase: 'execute' });
  assert.equal((await declined).ok, false);
  assert.deepEqual(commands, []);

  const write = request('SET order:1 paid');

  await setImmediate();
  assert.deepEqual(commands, []);
  await review.answer(review.list()[0].pid, { allow: true, phase: 'execute' });
  assert.equal((await write).error, 'read_only_required');
  assert.deepEqual(commands, ['SET']);
  assert.equal(calls.length, 0);
  assert.deepEqual(review.list(), []);

  const read = request('GET order:1');

  await setImmediate();
  await review.answer(review.list()[0].pid, { allow: true, phase: 'execute' });
  await setImmediate();
  assert.deepEqual(commands, ['SET', 'GET']);
  assert.equal(calls.length, 1);
  await review.answer(review.list()[0].pid, { allow: false, phase: 'release' });
  assert.equal((await read).error, 'result_withheld');
});

test('Остановка хода во время разбора не даёт выполнить команду от имени нового хода', async (t) => {
  const classified = Promise.withResolvers();
  const engine = {
    capabilities: { liveAnalysis: true },
    analyze: () => classified.promise,
  };
  const { grant, broker, calls, review } = await fixture(t, { engine });
  let active = true;
  const old = { ...scope, stillActive: () => active };

  await grant({ duration: 'session' });

  const request = broker.invoke(old, input);

  await setImmediate();
  await review.answer(review.list()[0].pid, { allow: true, phase: 'execute' });
  await setImmediate();
  active = false;
  classified.resolve({ single: true, queryClass: 'read' });
  assert.equal((await request).error, 'session_lost');
  assert.equal(calls.length, 0);
  assert.deepEqual(review.list(), []);
  assert.deepEqual(await broker.invoke(old, { action: 'list' }), []);
  assert.equal((await broker.invoke({ ...scope, runId: 'new' }, { action: 'list' })).length, 1);
});

test('Настоящий ioredis использует готовые SSH-каналы для рабочего и служебного клиента', async (t) => {
  const seen = [];

  // Минимальные ответы RESP позволяют пройти штатный handshake без сети.
  // Обе команды должны пройти через разные выданные потоки.
  function channel(tag) {
    return new Duplex({
      read() {},
      // Драйвер начинает с команд согласования. После INFO отвечаем OK
      // каждой отдельной команде, включая закрытие соединения.
      write(data, _encoding, done) {
        const parts = data.toString().split('\r\n');
        const command = parts[2].toUpperCase();

        seen.push(tag + '/' + command);
        this.push(command === 'INFO' ? '$0\r\n\r\n' : '+OK\r\n');
        done();
      },
    });
  }

  const worker = channel('worker');
  const control = channel('control');

  t.after(() => {
    worker.destroy();
    control.destroy();
  });

  const handle = await redis.open({
    profile: {
      host: '127.0.0.1',
      port: 1,
      role: 'read',
    },
    stream: worker,
    openStream: () => control,
  });

  await handle.client.call('PING');
  await handle.control.call('PING');
  assert.ok(seen.includes('worker/PING'));
  assert.ok(seen.includes('control/PING'));
  await handle.close();
});

test('Настоящий ход чата получает БД на один запуск и теряет её при завершении', async (t) => {
  const db = await fixture(t);
  const control = controlledExecutor();
  const prefs = { projects: {} };

  control.executor.workdir = { switch: 'resume', roots: 'multi' };

  const { app, events } = await chatAppFixture(t, {
    executor: control.executor,
    prefs,
    // Регистрация проекта и каталог истории изолированы под одним корнем.
    // Вид доступа нужен также при проверке прежнего маршрута решений.
    async beforeChat(server, { root, config }) {
      config.profilesDir = path.join(root, 'profiles');
      await fs.mkdir(config.profilesDir);
      prefs.projects.shop = { repos: [{ key: 'main', dir: root }] };
      server.decorate('pluginEnabled', () => true);
      server.addHook('onRequest', async (request) => {
        request.authKind = 'session';
      });
    },
    syntheticPorts: {
      dbChatAccess: db.access,
      dbBroker: db.broker,
      permissionQueue: db.permissionQueue,
    },
  });
  const start = () => app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: {
      chatKey: scope.chatKey,
      modelRef: TEST_MODEL_REF,
      message: 'Проверить заказы',
      mode: 'auto',
    },
  }).then((response) => response.statusCode);

  await saveChat(app, scope.chatKey, {
    workdir: {
      kind: 'project',
      projectId: scope.projectId,
      repoKey: null,
    },
  });

  const first = start();
  const [run] = await control.waitForRuns(1);

  try {
    const tool = run.options.workTools;
    const [target] = await db.access.targets(db.session.id);

    assert.equal(target.chatKey, scope.chatKey);
    assert.ok(target.runId);
    assert.deepEqual(await tool.invoke('supervised_db', { action: 'list' }), []);
    await db.grant({ runId: target.runId });
    assert.equal((await tool.invoke('supervised_db', { action: 'list' })).length, 1);

    const query = tool.invoke('supervised_db', input);
    const execute = await waitFor(() => db.review.list()[0]);

    await db.review.answer(execute.pid, { allow: true, phase: 'execute' });

    const release = await waitFor(() => db.review.list()[0]);
    const old = await app.inject('/api/chat/waiting?include=db');

    assert.equal(old.statusCode, 200);
    assert.deepEqual(old.json().waiting, []);
    assert.doesNotMatch(JSON.stringify(events), /hidden@example|dbPreview/u);
    await db.review.answer(release.pid, {
      allow: true,
      phase: 'release',
      fields: ['id'],
    });
    assert.deepEqual((await query).rows, [{ id: 7 }]);
  } finally {
    run.release();
    await first;
  }

  assert.equal(await first, 200);
  assert.equal(db.sessions.get(db.session.id).agentAllowed, false);

  const second = start();
  const [, next] = await control.waitForRuns(2);

  try {
    assert.deepEqual(await next.options.workTools.invoke('supervised_db', { action: 'list' }), []);
  } finally {
    next.release();
  }

  assert.equal(await second, 200);
});

/**
 * Задерживаем ответ драйвера или служебного канала. Освобождение соединения
 * только по одному из двух ответов могло бы прервать следующий запрос человека.
 */
for (const order of ['execute', 'cancel']) {
  test(`Отзыв во время запроса, первым ответил ${order}`, async (t) => {
    const execution = Promise.withResolvers();
    const cancellation = Promise.withResolvers();
    const state = await fixture(t, {
      engine: {
        execute: () => execution.promise,
        cancel: () => cancellation.promise,
      },
    });
    const human = createHumanDbQueries({
      sessions: state.sessions,
      settings: () => ({ maxRows: 10, maxBytes: 1000 }),
      audit: { append: async () => {} },
      queries: new Map(),
      publish: () => {},
    });

    await state.grant();

    const pending = state.broker.invoke(scope, input);
    const question = await waitFor(() => state.review.list()[0]);

    await state.review.answer(question.pid, { allow: true, phase: 'execute' });
    await setImmediate();

    const revoke = state.sessions.setAgentAccess(state.session.id, false);
    const read = () => human.schema(state.session.id);

    assert.equal(state.sessions.get(state.session.id).agentAllowed, false);

    if (order === 'execute') {
      execution.resolve([{ hidden: 'private' }]);
    } else {
      cancellation.resolve({ method: 'wait', ok: false });
    }

    await setImmediate();
    await assert.rejects(read(), { code: 'session_busy' });
    await assert.rejects(human.query(state.session.id, input), { code: 'session_busy' });
    cancellation.resolve({ method: 'query', ok: true });
    execution.resolve([{ hidden: 'private' }]);
    await revoke;
    assert.equal((await pending).ok, false);
    assert.deepEqual(state.review.list(), []);
    assert.deepEqual((await read()).schema.rows, [{ table: 'orders' }]);
  });
}

test('Отмена через разрыв соединения отзывает всю сессию', async (t) => {
  const state = await fixture(t, {
    engine: { cancel: () => ({ method: 'connection', ok: true }) },
  });

  await state.grant();
  state.sessions.trackRun(state.session.id, { agent: true });
  await state.sessions.setAgentAccess(state.session.id, false);
  assert.equal(state.sessions.get(state.session.id), null);
});
