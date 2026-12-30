import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import { createPermissionQueue } from '../../server/src/lib/chat/permissionQueue.ts';
import { createDbBroker } from '../../server/src/lib/db/broker.ts';
import { createDbChatAccess } from '../../server/src/lib/db/chatAccess.ts';
import mysql from '../../server/src/lib/db/engines/mysql.ts';
import { createHumanDbQueries } from '../../server/src/lib/db/humanQueries.ts';
import { createDbReview } from '../../server/src/lib/db/review.ts';
import { createDbSessionManager } from '../../server/src/lib/db/sessionManager.ts';
import dbModule from '../../server/src/modules/db/index.ts';

const fromServer = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = fromServer('fastify');
const driver = fromServer('mysql2/promise');
const run = promisify(execFile);
const binary = process.env.GRIGDESK_QT_DB_BINARY;
const scope = {
  projectId: 'local',
  chatKey: 'fixture',
  runId: 'current',
};
const request = {
  action: 'query',
  label: 'MySQL · reports',
  role: 'read',
  text: 'SELECT * FROM projects.cache WHERE expiration >= ? ORDER BY expiration LIMIT 5',
  params: ['1800000120'],
};

/**
 * Собственный процесс MySQL с пустым томом и одноразовым паролем.
 * Не принимаем чужой порт, профиль или URL, не скачиваем образ автоматически.
 */
async function startDatabase(t, password) {
  const { stdout } = await run('docker', [
    'run', '--detach', '--rm', '--pull=never',
    '--cpus=1', '--memory=1024m', '--tmpfs', '/var/lib/mysql:size=512m',
    '--publish', '127.0.0.1::3306',
    '--env', 'MYSQL_RANDOM_ROOT_PASSWORD=yes',
    '--env', 'MYSQL_DATABASE=projects',
    '--env', 'MYSQL_USER=fixture',
    '--env', 'MYSQL_PASSWORD',
    'mysql:8.0.45', '--skip-log-bin', '--innodb-buffer-pool-size=64M',
  ], { env: { ...process.env, MYSQL_PASSWORD: password } });
  const container = stdout.trim();

  assert.match(container, /^[0-9a-f]{64}$/u);
  t.after(() => run('docker', ['stop', '--time', '8', container]));

  const binding = await run('docker', ['port', container, '3306/tcp']);

  assert.match(binding.stdout.trim(), /^127\.0\.0\.1:\d+$/u);

  const profile = {
    host: '127.0.0.1',
    port: Number(binding.stdout.trim().split(':')[1]),
    user: 'fixture',
    database: 'projects',
  };

  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      const connection = await driver.createConnection({
        ...profile,
        password,
        connectTimeout: 1200,
      });

      return { connection, profile };
    } catch (error) {
      if (attempt === 119) {
        assert.fail('MySQL не готов: ' + error.code);
      }

      await delay(500);
    }
  }
}

/**
 * Страница содержит 100 строк, остаток следующей страницы — 25.
 * В первой строке есть число за пределами безопасного целого JavaScript.
 */
async function seed(connection) {
  await connection.query(`CREATE TABLE cache (
    \`key\` varchar(80) PRIMARY KEY,
    value text,
    expiration bigint NOT NULL COMMENT 'Срок действия',
    INDEX expires (expiration)
  )`);
  await connection.query(`CREATE TABLE projects (
    id int PRIMARY KEY,
    name varchar(100) NOT NULL,
    cache_key varchar(80) NOT NULL,
    CONSTRAINT fk_cache_key FOREIGN KEY (cache_key) REFERENCES cache(\`key\`)
  )`);

  const rows = Array.from({ length: 125 }, (_, i) => [
    'report:' + String(i).padStart(3, '0'),
    i === 0 ? '{"region":"Москва","rows":2045,"id":9007199254740993}' : 'i:' + (i + 1) + ';',
    1800000000 + i,
  ]);

  await connection.query('INSERT INTO cache VALUES ?', [rows]);
  await connection.query("INSERT INTO projects VALUES (1, 'Локальная проверка', 'report:000')");
  await connection.query('CREATE VIEW reports AS SELECT name, cache_key FROM projects');
}

/**
 * Реальный HTTP-модуль видит только тестовое окно и пустой каталог чатов.
 * Хранилище приложения, ключи рабочего сервера и профили пользователя не читаются.
 */
function registerWindow(app, key, trace) {
  const cookie = 'grigdesk_sid=' + randomBytes(24).toString('base64url');

  app.decorate('pluginEnabled', name => name === 'db');
  app.addHook('onRequest', async (req, reply) => {
    const ticket = req.headers['x-grigdesk-window-key'];

    reply.header('X-GrigDesk-Api', '0.1');

    if (req.url === '/api/auth/state') {
      return reply.send({
        method: 'window-key',
        configured: true,
        authenticated: req.headers.cookie === cookie,
      });
    }
    if (req.url === '/api/auth/window-session?short=1' && ticket === key) {
      reply.header('Set-Cookie', cookie + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=120');

      return reply.send({});
    }
    if (ticket || req.headers.cookie !== cookie
      || (req.method !== 'GET' && req.headers.origin !== 'http://' + req.headers.host)) {
      return reply.code(403).send({});
    }

    req.authKind = 'session';
  });
  app.addHook('onResponse', async (req, reply) => {
    trace.push([req.method, req.routeOptions.url || 'unknown', reply.statusCode].join(' '));
  });

  app.post('/api/auth/window-session', async () => ({}));
  app.get('/api/plugins', async () => ({ plugins: [{
    id: 'db',
    system: true,
    enabled: true,
    nav: { group: 'dock', path: '/db' },
  }] }));
  app.get('/api/projects', async () => ({ projects: [{
    id: scope.projectId,
    title: 'Local',
  }] }));
  app.get('/api/providers', async () => ({ providers: [] }));
  app.get('/api/tasks', async () => ({ tasks: [] }));
  app.get('/api/chat/store/list', async () => ({
    sessions: [],
    archived: [],
    listProtocol: 2,
    historyWindowProtocol: 1,
    page: { hasMore: false },
  }));
}

/**
 * Инициируем обращение агента через настоящий брокер после переключения прав.
 * При втором предпросмотре отдельное соединение меняет ту же строку.
 * Окно обязано отобразить конкурентную запись и не затереть её.
 */
function scenario({ profile, connection }, trace) {
  const calls = [];
  const checks = [];
  const journal = [];
  const queries = new Map();
  const engines = { get: id => id === mysql.id ? mysql : null };
  const permissionQueue = createPermissionQueue();
  const review = createDbReview(permissionQueue);
  const sessions = createDbSessionManager({ engines, permissionQueue });
  const access = createDbChatAccess(sessions);
  const head = {
    id: scope.chatKey,
    title: 'Проверка кэша',
    catalogProjectId: scope.projectId,
  };

  access.attach({
    heads: async () => [head],
    head: async () => head,
    project: async () => scope.projectId,
    active: () => scope.runId,
  });

  const audit = { append: async entry => journal.push(entry) };
  const settings = () => ({
    autoRead: true,
    maxRows: 1000,
    maxBytes: 262144,
  });
  const human = createHumanDbQueries({
    sessions,
    queries,
    settings,
    audit,
    publish: id => {
      const current = queries.get(id);

      trace.push('query ' + current.state + ' ' + (current.error || ''));
    },
    onAuditError: () => assert.fail('Ошибка аудита'),
  });
  const broker = createDbBroker({
    sessions,
    permissionQueue,
    engines,
    pluginEnabled: () => true,
    settings,
    audit,
  });
  const profiles = ['read', 'write'].map(role => ({
    ...profile,
    projectId: scope.projectId,
    id: role,
    label: role === 'read' ? request.label : 'MySQL · editor',
    role,
    engine: mysql.id,
    via: 'direct',
    prod: false,
  }));
  const byId = id => profiles.find(p => p.id === id);
  const service = {
    listEngines: () => [{
      id: mysql.id,
      label: mysql.label,
      capabilities: mysql.capabilities,
    }],
    listProfiles: () => profiles,
    checkConnection: async (id, password, sshSessionId, kind) => {
      const result = await sessions.check({
        profile: byId(id),
        password,
        sshSessionId,
      }, kind);

      assert.equal(sessions.list().length, 0);

      return result;
    },
    openSession: async (id, password, sshSessionId, chatOnly) => ({
      session: await sessions.open({
        profile: byId(id),
        password,
        sshSessionId,
        chatOnly,
      }),
    }),
    listSessions: sessions.list,
    closeSession: sessions.close,
    setAgentAccess: sessions.setAgentAccess,
    schema: human.schema,
    metadata: human.metadata,
    listTargets: access.targets,
    grantChatAccess: async (sid, input) => {
      const session = await access.grant(sid, input);

      checks.push(await broker.invoke(scope, request));

      return session;
    },
    changeChatScope: async (sid, input) => {
      const session = await access.changeScope(sid, input);

      checks.push(broker.invoke(scope, request));

      return session;
    },
    listRequests: review.list,
    getRequest: review.get,
    answerRequest: review.answer,
    previewCell: async (sid, input) => {
      const result = await human.previewCell(sid, input);

      if (input.value === 'stale') {
        await connection.execute('UPDATE cache SET value = ? WHERE \`key\` = ?', [
          'concurrent', 'report:099',
        ]);
      }

      return result;
    },
    query: (id, data) => {
      calls.push(data.text);

      return human.query(id, data);
    },
    getQuery: id => queries.get(id),
    cancelQuery: human.cancel,
  };

  return {
    service,
    calls,
    checks,
    journal,
    sessions,
  };
}

/**
 * Убеждаемся в изменениях именно в MySQL и в точной проекции для чата.
 * Открытие вкладок, экспорт и переключение текста не повторяют запросы.
 */
async function verifyResult(data, connection) {
  const { calls, checks, journal, sessions } = data;
  const [before, granted, after] = await Promise.all(checks);

  assert.equal(checks.length, 3);
  assert.equal(before.error, 'data_access_required');
  assert.equal(after.error, 'data_access_required');
  assert.deepEqual(granted.rows, Array.from({ length: 5 }, (_, i) => ({
    key: 'report:' + (120 + i),
    expiration: String(1800000120 + i),
  })));
  assert.doesNotMatch(JSON.stringify(granted), /"value"/u);
  assert.equal(sessions.list().length, 0);
  assert.equal(calls.filter(sql => sql.startsWith('UPDATE')).length, 2);
  assert.equal(calls.filter(sql => sql.includes('ORDER BY c.expiration')).length, 1);
  assert.equal(calls.filter(sql => sql.includes('WHERE (missing_column')).length, 1);
  assert.equal(calls.filter(sql => sql.includes('WHERE (expiration')).length, 2);
  assert.equal(calls.filter(sql => sql.includes('OFFSET 100')).length, 1);
  assert.doesNotMatch(JSON.stringify(journal), /edited|stale|concurrent/u);

  const [rows] = await connection.query("SELECT * FROM cache WHERE value = 'concurrent'");

  assert.equal(rows.length, 1);
  assert.equal(rows[0].key, 'report:099');
}

test('Qt, Go, Fastify и локальная MySQL проверяют просмотр, адресный допуск и правку', {
  skip: !binary && 'Укажите GRIGDESK_QT_DB_BINARY с путём к qt_smoke и подготовьте mysql:8.0.45',
  timeout: 180000,
}, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'qt-db-'));

  t.after(() => rm(dir, { recursive: true, force: true }));

  const password = randomBytes(24).toString('base64url');
  const key = randomBytes(32).toString('base64url');
  const keyFile = path.join(dir, 'window');

  await writeFile(keyFile, key, { mode: 0o600 });

  const db = await startDatabase(t, password);
  const app = Fastify({ logger: false });
  const trace = [];
  const data = scenario(db, trace);

  try {
    await seed(db.connection);
    registerWindow(app, key, trace);
    await app.register(dbModule, { service: data.service });
    await app.listen({ host: '127.0.0.1', port: 0 });

    const port = app.server.address().port;

    try {
      await run(binary, ['databaseServer', '-nocrashhandler'], {
        env: {
          ...process.env,
          HOME: dir,
          XDG_CONFIG_HOME: path.join(dir, 'config'),
          XDG_DATA_HOME: path.join(dir, 'data'),
          GRIGDESK_PORT: '',
          GRIGDESK_ENV_FILE: '',
          GRIGDESK_WINDOW_KEY_PATH: keyFile,
          GRIGDESK_QT_TEST_DB_PORT: String(port),
          GRIGDESK_QT_TEST_DB_KEY: keyFile,
          GRIGDESK_QT_TEST_DB_PASSWORD: password,
          QT_QPA_PLATFORM: 'offscreen',
          QT_QUICK_BACKEND: 'software',
        },
        timeout: 90000,
      });
    } catch (error) {
      const summary = [error.message, error.signal, error.stdout, error.stderr, ...trace];

      assert.fail(summary.join('\n'));
    }

    await verifyResult(data, db.connection);
  } finally {
    await data.sessions.dispose();
    await app.close();
    await db.connection.end();
  }
});
