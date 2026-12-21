import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import { createDockerService } from '../../server/src/lib/docker/service.ts';
import dockerModule from '../../server/src/modules/docker/index.ts';

const fromServer = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = fromServer('fastify');
const websocket = fromServer('@fastify/websocket');
const run = promisify(execFile);
const binary = process.env.GRIGDESK_QT_DOCKER_BINARY;
const id = 'a'.repeat(64);
const image = 'sha256:' + 'b'.repeat(64);
const unused = 'sha256:' + 'c'.repeat(64);

/**
 * Только синтетические данные Engine. В настоящем серверном модуле работают
 * нормализация, контроль настроек, разбор кадров и подсчёт результатов очистки.
 */
function engine(calls) {
  const reopened = Promise.withResolvers();
  let removing = false;
  const values = {
    '/containers/json': [{
      Id: id,
      Names: ['/qt-fixture-api'],
      Image: 'fixture:demo',
      ImageID: image,
      State: 'running',
      Labels: {
        'com.docker.compose.project': 'fixture',
        'com.docker.compose.service': 'api',
      },
      Ports: [{
        PrivatePort: 80,
        PublicPort: 8111,
        Type: 'tcp',
      }],
    }],
    '/images/json': [{
      Id: image,
      RepoTags: ['fixture:demo'],
      Size: 1024,
    }, {
      Id: unused,
      RepoTags: ['fixture:old'],
      Size: 512,
    }],
    '/networks': [],
    '/volumes': { Volumes: [] },
    '/system/df': { BuildCache: [{ ID: 'cache', Size: 1024 }] },
    [`/containers/${id}/json`]: {
      Id: id,
      Name: '/qt-fixture-api',
      Config: {
        User: 'fixture',
        Image: 'fixture:demo',
        Tty: true,
      },
      State: { Status: 'running' },
    },
    [`/containers/${id}/stats`]: {
      cpu_stats: {
        cpu_usage: { total_usage: 25 },
        system_cpu_usage: 100,
        online_cpus: 1,
      },
      memory_stats: { usage: 12 * 1024 * 1024, limit: 64 * 1024 * 1024 },
    },
  };

  return {
    /**
     * Окно после повторного открытия запрашивает список во время удаления.
     * Задерживаем старый снимок до ответа на уже подтверждённую команду.
     */
    async get(url) {
      calls.push(url);
      assert.ok(Object.hasOwn(values, url), url);

      if (url === '/images/json' && removing) {
        const previous = values[url].slice();

        removing = false;
        reopened.resolve();
        await delay(400);

        return previous;
      }

      return values[url];
    },

    /**
     * Две записи отделяют старый хвост от живых сообщений. Только вторая
     * должна получить отметку из первого среза статистики.
     */
    async stream(method, url, { query }) {
      calls.push(url);
      assert.equal(method, 'GET');
      assert.equal(url, `/containers/${id}/logs`);
      assert.equal(query.timestamps, 1);

      const res = new PassThrough();

      res.write('2000-01-01T10:00:00Z INFO old\n' + new Date().toISOString() + ' WARN slow\n');

      return { res, abort: () => res.destroy() };
    },

    /**
     * Для проверки присоединения достаточно строки от синтетической оболочки.
     * Реальные команды и подключение к демону здесь невозможны.
     */
    async hijack(url) {
      calls.push(url);
      assert.equal(url, '/exec/demo/start');

      const socket = new PassThrough();

      socket.write('fixture-ready\r\n');

      return socket;
    },

    /**
     * Разрешаем создание терминала, остановку и выбранные шаги очистки.
     * Сбой кэша сохраняет в отчёте уже выполненный шаг для образов.
     */
    async post(url) {
      calls.push(url);

      if (url === `/containers/${id}/exec`) {
        return { Id: 'demo' };
      }
      if (url === '/exec/demo/resize') {
        return {};
      }
      if (url === `/containers/${id}/stop`) {
        values['/containers/json'][0].State = 'exited';
        values[`/containers/${id}/json`].State.Status = 'exited';

        return {};
      }
      if (url === '/images/prune') {
        return { ImagesDeleted: [], SpaceReclaimed: 0 };
      }
      if (url === '/build/prune') {
        throw new Error('test cache busy');
      }

      assert.fail(url);
    },

    /**
     * Команда удаления должна передать точный идентификатор свободного
     * образа. Список меняется только при запрете принудительной операции.
     */
    async del(url, params) {
      calls.push(url);
      assert.equal(url, `/images/${encodeURIComponent(unused)}`);
      assert.equal(params.force, false);
      removing = true;
      await Promise.race([reopened.promise, delay(6000, null, { ref: false })]);
      assert.equal(removing, false);
      values['/images/json'].pop();
    },
  };
}

/**
 * Фикстура принимает только свой случайный ключ и короткую сессию этого теста.
 * Служебные каталоги клиента пусты, сборка не читает данные рабочей установки.
 */
async function fixture(t, key, calls) {
  const cookie = 'grigdesk_sid=' + randomBytes(24).toString('base64url');
  const app = Fastify({ logger: false });
  const service = createDockerService({ client: engine(calls) });
  const plugin = {
    id: 'docker',
    system: true,
    enabled: true,
    nav: { group: 'dock', path: '/docker' },
    values: { statsIntervalSeconds: 3, allowExec: true },
  };

  await app.register(websocket);
  app.decorate('pluginEnabled', name => name === 'docker');
  app.addHook('onRequest', async (request, reply) => {
    const windowKey = request.headers['x-grigdesk-window-key'];

    reply.header('X-GrigDesk-Api', '0.1');

    if (request.url === '/api/auth/state') {
      return reply.send({
        method: 'window-key',
        configured: true,
        authenticated: request.headers.cookie === cookie,
      });
    }
    if (request.url === '/api/auth/window-session?short=1' && windowKey === key) {
      reply.header('Set-Cookie', cookie + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=120');

      return reply.send({});
    }
    if (windowKey || request.headers.cookie !== cookie) {
      return reply.code(403).send({});
    }

    request.authKind = 'session';
  });

  app.post('/api/auth/window-session', async () => ({}));
  app.get('/api/plugins', async () => ({ plugins: [plugin] }));
  app.get('/api/projects', async () => ({ projects: [] }));
  app.get('/api/providers', async () => ({ providers: [] }));
  app.get('/api/tasks', async () => ({ tasks: [] }));
  app.get('/api/chat/store/list', async () => ({
    sessions: [],
    archived: [],
    listProtocol: 2,
    historyWindowProtocol: 1,
    page: { hasMore: false },
  }));

  await app.register(dockerModule, { service });
  await app.listen({ host: '127.0.0.1', port: 0 });
  t.after(async () => {
    await service.disable();
    await app.close();
  });

  return app.server.address().port;
}

test('Qt, Go и Fastify читают Docker, связывают журнал с ресурсами и показывают частичный отказ', {
  skip: !binary && 'Укажите GRIGDESK_QT_DOCKER_BINARY с путём к qt_docker_test',
  timeout: 60000,
}, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'qt-docker-'));

  t.after(() => rm(dir, { recursive: true, force: true }));

  const key = randomBytes(32).toString('base64url');
  const keyFile = path.join(dir, 'window');

  await writeFile(keyFile, key, { mode: 0o600 });

  const calls = [];
  const port = await fixture(t, key, calls);

  try {
    await run(binary, ['journal:fixture', '-nocrashhandler'], {
      env: {
        ...process.env,
        HOME: dir,
        XDG_CONFIG_HOME: path.join(dir, 'config'),
        XDG_DATA_HOME: path.join(dir, 'data'),
        GRIGDESK_PORT: '',
        GRIGDESK_ENV_FILE: '',
        GRIGDESK_WINDOW_KEY_PATH: keyFile,
        GRIGDESK_QT_DOCKER_PORT: String(port),
        QT_QPA_PLATFORM: 'offscreen',
        QT_QUICK_BACKEND: 'software',
      },
      timeout: 45000,
    });
  } catch (error) {
    assert.fail(error.message + '\n' + error.stdout + '\n' + error.stderr + '\n' + calls.join('\n'));
  }

  const removed = calls.filter(url => url === `/images/${encodeURIComponent(unused)}`);

  assert.equal(calls.filter(url => url.endsWith('/logs')).length, 1);
  assert.ok(calls.includes(`/containers/${id}/exec`));
  assert.equal(removed.length, 1);
  assert.equal(calls.filter(url => url.endsWith('/stop')).length, 1);
  assert.ok(calls.indexOf('/system/df') > calls.indexOf(`/containers/${id}/exec`));
  assert.deepEqual(calls.filter(url => url.endsWith('/prune')), ['/images/prune', '/build/prune']);
});
