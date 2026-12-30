import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

import mysql from '../../server/src/lib/db/engines/mysql.ts';
import { createHumanDbQueries } from '../../server/src/lib/db/humanQueries.ts';
import { createDbSessionManager } from '../../server/src/lib/db/sessionManager.ts';
import dbModule from '../../server/src/modules/db/index.ts';

const fromServer = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = fromServer('fastify');
const profile = {
  id: 'local',
  engine: 'test',
  projectId: 'local',
  database: 'reports',
  via: 'ssh',
  role: 'write',
};
const unavailable = { code: 'cell_unavailable' };

/**
 * Проверки используют настоящие обработчики раздела, исключая внешние
 * соединения. Пустая авторизация не является сессией оператора.
 */
async function http(t, service) {
  const app = Fastify();

  t.after(() => app.close());
  app.decorate('pluginEnabled', () => true);
  app.addHook('onRequest', async (request) => {
    request.authKind = request.headers.test;
  });
  await app.register(dbModule, { service });

  return app;
}

test('Проверка соединения закрывает временные каналы и не выдаёт сессию', async t => {
  const channels = [];
  const calls = [];
  const live = {
    projectId: profile.projectId,
    generation: 1,
    alive: true,
  };
  const engine = {
    capabilities: { probe: true },
    open: async ({ stream, openStream }) => {
      calls.push('open');
      assert.ok(stream);
      assert.notEqual(await openStream(), stream);

      return { close: () => calls.push('close') };
    },
    probe: async () => calls.push('probe'),
  };
  const sessions = createDbSessionManager({
    engines: { get: () => engine },
    sshSessions: {
      get: () => live,
      forwardOut: async () => {
        const channel = {
          close: () => {
            channel.closed = true;
          },
        };

        channels.push(channel);

        return channel;
      },
    },
  });
  const password = Buffer.from('sample');
  const login = {
    profile,
    password,
    sshSessionId: 'ssh',
  };

  t.after(() => sessions.dispose());
  await sessions.check({ ...login, password: Buffer.alloc(0) }, 'tunnel');
  assert.equal(channels.length, 1);
  assert.deepEqual(calls, []);
  assert.ok(channels[0].closed);
  assert.equal((await sessions.check(login, 'database')).test, 'database');
  assert.deepEqual(calls, ['open', 'probe', 'close']);
  assert.ok(password.every(byte => byte === 0));
  assert.deepEqual(sessions.list(), []);
  assert.equal(channels.length, 3);
  assert.ok(channels.every(channel => channel.closed));

  engine.probe = async () => {
    live.generation++;
  };
  await assert.rejects(sessions.check(login, 'database'), { code: 'ssh_session_not_found' });

  engine.probe = async () => {
    throw new Error('test failure');
  };
  await assert.rejects(sessions.check(login, 'database'), /test failure/u);
  assert.ok(channels.every(channel => channel.closed));
  assert.equal(calls.filter(item => item === 'close').length, 3);
  assert.deepEqual(sessions.list(), []);
  await sessions.prepareEngineReplace(profile.engine).finish('reverted');
});

test('Пароль никогда не попадает в ошибку проверки, туннель проверяется без пароля', async t => {
  const received = [];
  const app = await http(t, {
    checkConnection: (id, password, ssh, kind) => {
      received.push(password);
      assert.equal(id, 'fixture');
      assert.equal(ssh, 'tunnel');

      if (kind === 'database') {
        throw new Error('sample connection data');
      }

      return { ok: true, test: kind };
    },
  });
  const check = (kind, text = '', extra = {}) => app.inject({
    method: 'POST',
    url: '/api/db/profiles/fixture/check?test=' + kind,
    headers: {
      test: 'session',
      'content-type': 'application/octet-stream',
      'x-grigdesk-ssh-session-id': 'tunnel',
      ...extra,
    },
    payload: Buffer.from(text),
  });

  assert.equal((await check('unknown')).statusCode, 400);
  assert.equal((await check('database', 'sample', { test: 'agent' })).statusCode, 403);
  assert.equal((await check('database', 'sample', { 'x-forwarded-for': 'localhost' })).statusCode, 403);
  assert.equal((await check('tunnel', 'sample')).statusCode, 400);
  assert.equal((await check('tunnel')).statusCode, 200);

  const failed = await check('database', 'sample');

  assert.equal(failed.statusCode, 409);
  assert.equal(failed.headers['cache-control'], 'no-store');
  assert.deepEqual(failed.json(), { error: 'connection_failed' });
  assert.equal(received.length, 2);
  assert.ok(received[1].every(byte => byte === 0));
});

/**
 * Источник результата один на два соединения. Тесты должны проверять
 * принадлежность выборки, а не только наличие ID запроса в общей карте.
 */
async function consoleApi(t, engine) {
  const sessions = createDbSessionManager({
    engines: { get: () => ({
      ...engine,
      open: async () => ({}),
    }) },
  });
  const open = role => sessions.open({
    chatOnly: true,
    profile: {
      ...profile,
      role,
      via: 'direct',
    },
  });
  const write = await open('write');
  const read = await open('read');
  const queries = new Map();
  const events = [];
  const human = createHumanDbQueries({
    sessions,
    queries,
    settings: () => ({ maxRows: 2, maxBytes: 4096 }),
    audit: { append: async entry => events.push(entry) },
    publish: () => {},
    onAuditError: () => assert.fail('Ошибка аудита'),
  });
  const app = await http(t, human);
  const post = (type, payload, session = write.id, auth = 'session') => app.inject({
    method: 'POST',
    headers: { test: auth },
    url: '/api/db/sessions/' + session + '/' + type,
    payload,
  });

  t.after(() => sessions.dispose());

  return {
    write,
    read,
    queries,
    events,
    sessions,
    post,
  };
}

test('Человек читает только заявленные разделы, оборванный ответ не возвращается', async t => {
  const pending = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const api = await consoleApi(t, {
    capabilities: { metadata: ['objects', 'columns', 'ddl'] },
    metadata: async (_, part, name) => {
      if (part === 'ddl') {
        entered.resolve();

        return pending.promise;
      }

      return [{ name }, { part }, { ignored: 'more' }];
    },
  });
  const columns = { part: 'columns', name: 'cache' };

  assert.equal((await api.post('metadata', columns, api.write.id, 'agent')).statusCode, 403);
  assert.equal((await api.post('metadata', { part: 'execute' })).statusCode, 400);
  assert.equal((await api.post('metadata', { part: 'indexes', name: 'cache' })).statusCode, 409);
  assert.equal((await api.post('metadata', { part: 'objects', name: 'cache' })).statusCode, 400);
  assert.equal((await api.post('metadata', { part: 'columns', name: 'a\nb' })).statusCode, 400);

  const response = await api.post('metadata', columns);

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(response.json().schema.rows, [{ name: 'cache' }, { part: 'columns' }]);
  assert.equal(response.json().schema.truncated, true);
  assert.equal(api.events.length, 1);

  const waiting = api.post('metadata', { part: 'ddl', name: 'cache' }).then(reply => reply);

  await entered.promise;
  assert.equal((await api.post('metadata', columns)).json().error, 'session_busy');
  await api.sessions.close(api.write.id);
  pending.resolve([{ ddl: 'stale' }]);

  const late = await waiting;

  assert.equal(late.statusCode, 409);
  assert.doesNotMatch(late.body, /stale/u);
});

test('Предпросмотр использует сохранённый результат запроса человека в той же сессии', async t => {
  const calls = [];
  const api = await consoleApi(t, {
    execute: async () => [
      { id: 7, name: 'first' },
      { id: 'key\r\u0001', name: 'second' },
    ],
    previewCell: async (_, data) => {
      calls.push(data);

      return { text: 'UPDATE ...', params: [data.value] };
    },
  });
  const result = await api.post('query', { text: 'SELECT fixture' });
  const input = {
    queryId: result.json().queryId,
    index: 0,
    field: 'name',
    value: 'test',
    row: { id: 55 },
  };

  await setImmediate();
  assert.equal((await api.post('cell-preview', input, api.write.id, 'agent')).statusCode, 403);
  assert.equal((await api.post('cell-preview', input, api.read.id)).statusCode, 409);
  assert.equal((await api.post('cell-preview', { ...input, index: 1 })).statusCode, 409);
  assert.equal((await api.post('cell-preview', { ...input, index: -1 })).statusCode, 409);
  assert.equal((await api.post('cell-preview', { ...input, field: 'unknown' })).statusCode, 409);
  assert.equal((await api.post('cell-preview', { ...input, value: {} })).statusCode, 409);

  const plan = await api.post('cell-preview', input);

  assert.equal(plan.statusCode, 200);
  assert.equal(plan.headers['cache-control'], 'no-store');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].row, { id: 7, name: 'first' });
  assert.equal(api.events.length, 1);
  api.queries.get(input.queryId).actor = 'agent';
  assert.equal((await api.post('cell-preview', input)).statusCode, 409);
});

test('Составной ключ, NULL и длинные идентификаторы обновляются только через параметры', async () => {
  const columns = [
    {
      name: 'store',
      primaryIndex: 1,
      dataType: 'bigint',
    },
    {
      name: 'code',
      primaryIndex: 2,
      dataType: 'varchar',
    },
    {
      name: 'value',
      nullable: 'YES',
      dataType: 'text',
    },
  ];
  const connection = {
    execute: async (sql, params) => {
      assert.match(sql, /information_schema\.COLUMNS/u);
      assert.deepEqual(params, ['reports', 'cache']);

      return [columns];
    },
  };
  const id = '9100000000000000001';
  const data = {
    database: 'reports',
    query: 'SELECT * FROM `cache` LIMIT 100 OFFSET 10',
    row: {
      store: id,
      code: 'local',
      value: null,
    },
    field: 'value',
    value: "test ? '",
  };
  const preview = extra => mysql.previewCell({ connection }, { ...data, ...extra });
  const plan = await preview();

  assert.match(plan.text, /^UPDATE `reports`\.`cache` SET `value` = \? WHERE/u);
  assert.match(plan.text, /CAST\(`value` AS BINARY\) <=> CAST\(\? AS BINARY\) LIMIT 1$/u);
  assert.doesNotMatch(plan.text, /test|local|9100/u);
  assert.deepEqual(plan.params, [data.value, id, id, 'local', 'local', null]);
  await assert.rejects(preview({ field: 'store' }), unavailable);
  await assert.rejects(preview({ value: null }), unavailable);
  await assert.rejects(preview({ query: 'SELECT * FROM `cache` WHERE active LIMIT 1' }), unavailable);
  await assert.rejects(preview({ row: { store: id, value: null } }), unavailable);
  columns[2].extra = 'VIRTUAL GENERATED';
  await assert.rejects(preview(), unavailable);
  columns[2].extra = '';
  columns[2].dataType = 'json';
  await assert.rejects(preview(), unavailable);
  columns[2].dataType = 'text';
  columns.splice(0, 2);
  await assert.rejects(preview(), unavailable);
});

/**
 * Если ограничение чтения включить не удалось, рабочий сокет уже открыт,
 * а обработчик временного подключения ещё не получил handle для закрытия.
 */
test('MySQL закрывает соединение при отказе включить режим чтения', async () => {
  const calls = [];
  const error = new Error('test');
  const driver = {
    async createConnection() {
      calls.push('open');

      return {
        async query(text) {
          calls.push(text);

          throw error;
        },
        async end() {
          calls.push('end');
        },
      };
    },
  };

  await assert.rejects(mysql.open({ profile: { role: 'read' }, driver }), error);
  assert.deepEqual(calls, ['open', 'SET SESSION TRANSACTION READ ONLY', 'end']);
});
