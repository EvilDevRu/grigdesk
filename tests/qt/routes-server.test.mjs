import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import routesModule from '../../server/src/modules/routes/index.ts';
import { makeDraft } from '../fixtures/routes-editor.mjs';
import { testFactoryBinary } from '../helpers/factoryBinary.mjs';
import { controlDriver, taskSourceFixture } from '../server/helpers/trackerMulti.js';
import { chatAppFixture, controlledExecutor } from '../server/helpers/chat-turns.js';
import { factoryLaunchFixture } from '../server/helpers/factoryLaunch.js';

const binary = process.env.GRIGDESK_QT_TEST_ROUTES;
const execute = promisify(execFile);
const profile = 'sample';
const rootUrl = '/api/routes/sample';
const prefs = { projects: { sample: { title: 'Витрина' } } };

/**
 * Проверяем авторизацию и Origin окна отдельно от внутренних обращений
 * тестового исполнителя. Все права и данные ограничены временным каталогом.
 */
function registerWindow(app, key, cookie, actions, projects = [{ id: profile, title: 'Витрина' }]) {
  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-GrigDesk-Api', '0.1');

    const ticket = request.headers['x-grigdesk-window-key'];

    if (request.url === '/api/auth/state' && !ticket) {
      return reply.send({
        method: 'window-key',
        configured: true,
        authenticated: request.headers.cookie === cookie,
      });
    }
    if (request.url === '/api/auth/window-session?short=1' && ticket === key) {
      reply.header('Set-Cookie', cookie + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=120');

      return reply.send({});
    }
    if (ticket || request.headers.cookie !== cookie
      || (request.method !== 'GET' && request.headers.origin !== 'http://' + request.headers.host)) {
      return reply.code(403).send({});
    }

    actions.push(request.method + ' ' + request.url.split('?')[0]);
    request.authKind = 'session';
  });
  app.get('/api/providers', async () => ({
    providers: [{
      id: 'test-provider',
      available: true,
      models: [{ id: 'test-model', name: 'Тестовая модель' }],
      modes: [{ id: 'default', label: 'Спрашивать' }],
    }],
  }));
  app.get('/api/plugins', async () => ({ plugins: [] }));
  app.get('/api/projects', async () => ({ projects }));
  app.get('/api/tasks', async () => ({ tasks: [], sourcesVersion: 1 }));
  app.get('/api/trackers/timers', async () => ({ timers: [], unavailable: [] }));
}

/**
 * Профиль без веб-стенда хранит одну команду проверки. Никакие
 * службы и репозитории на машине пользователя в тесте не используются.
 */
async function prepare(app, root, config) {
  Object.assign(config, {
    profilesDir: path.join(root, 'profiles'),
    routesDir: path.join(root, 'routes'),
    routesAuthoringDir: path.join(root, 'authoring'),
    factoryBin: testFactoryBinary(),
    factoryEngineProtocol: 'go-v1',
    factoryHome: path.resolve('engine'),
  });

  const dir = path.join(config.profilesDir, profile);

  await mkdir(path.join(dir, 'routes'), { recursive: true });
  await writeFile(path.join(dir, 'graph.json'), '{}');
  await writeFile(path.join(dir, 'profile.sh'), [
    'profile_workspace_mode() { echo isolated; }',
    'profile_stand_mode() { echo none; }',
    'PROFILE_TRIAGE_ROUTES="normal:light=quick"',
    '',
  ].join('\n'));
  await writeFile(path.join(dir, 'routes', 'editor-capabilities.json'), JSON.stringify({
    schema: 1,
    commands: [{
      id: 'project-check',
      label: 'Проверка проекта',
      filesystem: ['state-only'],
    }],
    contextSections: [],
  }));
  await app.register(routesModule, { config, prefs: { read: () => prefs } });
}

/**
 * Только модель заменена детерминированным исполнителем. Адаптер хода,
 * хранение переписки, валидация движком и публикация работают по штатному API.
 */
async function propose(agent, post) {
  const [first] = await agent.waitForRuns(1, 20000);

  assert.match(first.message, /запусти проверки проекта/);
  assert.match(first.options.systemInstructions, /никогда не активируй live-каталог/);
  first.release('Что делать при ошибке?');

  const [, run] = await agent.waitForRuns(2, 20000);

  assert.match(run.message, /передай задачу мне/);
  assert.doesNotMatch(run.message, /запусти проверки проекта/);

  const draft = makeDraft();

  draft.routes.quick.prompts['prompts/build.base.md'] = 'Создай результат.\n';
  draft.routes.quick.route.nodes[0].label = 'Подготовка';
  draft.routes.quick.route.nodes[1].label = 'Проверка';
  draft.routes.quick.route.nodes[3].label = 'Приёмка';

  const response = await post('/drafts', {
    kind: 'document',
    title: draft.title,
    baseCatalogHash: null,
    baseSourceRevision: 1,
    document: {
      routes: draft.routes,
      bootstrap: draft.bootstrap,
      bootstrapPrompts: draft.bootstrapPrompts,
      presentation: {},
      provenance: {},
    },
  });

  assert.equal(response.statusCode, 201, response.body);
  run.release('Черновик готов. После проверки проекта маршрут дождётся вашей приёмки.');

  return response.json().id;
}

/**
 * Клиент получает собственный профиль и только адрес случайного порта
 * теста. Диагностику Qt возвращаем без содержимого сообщений и авторизации.
 */
async function openWindow(root, key, port, scenario = 'serverAuthoring') {
  const home = path.join(root, 'home');
  const runtime = path.join(home, 'runtime');
  const keyFile = path.join(runtime, 'key');

  await mkdir(runtime, { recursive: true, mode: 0o700 });
  await writeFile(keyFile, key, { mode: 0o600 });

  const env = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, 'config'),
    XDG_DATA_HOME: path.join(home, 'data'),
    XDG_CACHE_HOME: path.join(home, 'cache'),
    XDG_RUNTIME_DIR: runtime,
    GRIGDESK_QT_TEST_ROOT: home,
    GRIGDESK_HOME: home,
    GRIGDESK_WINDOW_KEY_PATH: keyFile,
    GRIGDESK_PORT: '',
    GRIGDESK_ENV_FILE: '',
    GRIGDESK_QT_ROUTES_PORT: String(port),
    QT_QUICK_BACKEND: 'software',
    QT_QPA_PLATFORM: 'offscreen',
  };

  try {
    const result = await execute(binary, [scenario, '-nocrashhandler'], { env, timeout: 50000 });

    assert.ok(result.stdout.includes('PASS   : RoutesTest::' + scenario));
  } catch (error) {
    assert.fail([error.code, error.signal, error.stdout, error.stderr].join('\n'));
  }
}

test('Qt: описание процесса → агент редактора → проверенный черновик → публикация человеком', {
  skip: !binary && 'Укажите GRIGDESK_QT_TEST_ROUTES с путём к qt_routes_test',
}, async (t) => {
  const agent = controlledExecutor();
  const key = randomBytes(32).toString('base64url');
  const cookie = 'grigdesk_sid=' + randomBytes(24).toString('base64url');
  const actions = [];

  // Установка из конфигурации обязана использоваться и под блокировкой публикации.
  // Даже готовая сборка в исходниках не должна скрывать потерю выбранного runtime.
  const previous = process.env.GRIGDESK_FACTORY_BIN;

  process.env.GRIGDESK_FACTORY_BIN = path.resolve('bin/unconfigured-route-engine');
  t.after(() => {
    if (previous === undefined) {
      delete process.env.GRIGDESK_FACTORY_BIN;
    } else {
      process.env.GRIGDESK_FACTORY_BIN = previous;
    }
  });
  agent.executor.acceptsSystemInstructions = true;

  const { app, root } = await chatAppFixture(t, {
    executor: agent.executor,
    prefs,
    withSsePlugin: true,
    beforeChat: async (server, { root, config }) => {
      registerWindow(server, key, cookie, actions);
      await prepare(server, root, config);
    },
  });
  const inject = (method, url, payload) => app.inject({
    method,
    url,
    payload,
    headers: { cookie, origin: 'http://localhost:80' },
  });
  const source = await inject('PUT', rootUrl + '/editor/source', {
    mode: 'editor',
    expectedSourceRevision: 0,
    expectedCatalogHash: null,
  });

  assert.equal(source.statusCode, 200, source.body);
  await app.listen({ host: '127.0.0.1', port: 0 });

  const results = await Promise.allSettled([
    openWindow(root, key, app.server.address().port),
    propose(agent, (url, body) => inject('POST', rootUrl + url, body)),
  ]);

  for (const result of results) {
    if (result.status === 'rejected') {
      t.diagnostic(actions.join('\n'));

      throw result.reason;
    }
  }

  const id = results[1].value;
  const current = await inject('GET', rootUrl + '/current');

  assert.equal(current.statusCode, 200, current.body);
  assert.equal(agent.runs.length, 2);
  assert.equal(actions.filter(item => item === 'POST /api/chat').length, 2);
  assert.equal(actions.filter(item => item.endsWith('/' + id + '/publish')).length, 1);
  assert.ok(actions.filter(item => item.endsWith('/' + id + '/validate')).length >= 2);
});

/**
 * Граф соответствует единственной опубликованной версии тестового движка.
 * Для этапа с браузером намеренно отсутствует управляемый стенд.
 */
function launchMap() {
  return {
    profile: 'demo',
    source: { mode: 'editor', revision: 1 },
    currentCatalogHash: 'b'.repeat(64),
    commands: [],
    rows: [{
      id: 'feature',
      title: 'Проверка результата',
      entry: 'check',
      nodes: [{
        id: 'check',
        label: 'Проверка',
        kind: 'agent',
        browser: true,
        point: [0, 0],
      }],
      edges: [],
      transitions: [{
        source: 'check',
        target: 'r:feature:stop:done',
        channel: 'on',
        action: 'stop',
        outcome: 'done',
      }],
    }],
  };
}

test('Qt: без карты маршрутов нужен новый сервер, после повтора загружается каталог', {
  skip: !binary && 'Укажите GRIGDESK_QT_TEST_ROUTES с путём к qt_routes_test',
}, async (t) => {
  const key = randomBytes(32).toString('base64url');
  const cookie = 'grigdesk_sid=' + randomBytes(24).toString('base64url');
  const actions = [];
  let attempts = 0;
  const { app, root } = await chatAppFixture(t, {
    executor: controlledExecutor().executor,
    prefs,
    withSsePlugin: true,
    beforeChat: async (server) => {
      registerWindow(server, key, cookie, actions);
      server.get(rootUrl + '/editor/map', async (_, reply) => {
        if (++attempts === 1) {
          return reply.code(404).send({ error: 'Not Found' });
        }

        return { ...launchMap(), profile };
      });
      server.get(rootUrl + '/environment', async () => ({ profile, environment: null }));
    },
  });

  await app.listen({ host: '127.0.0.1', port: 0 });
  await openWindow(root, key, app.server.address().port, 'serverNeedsMap');
  assert.deepEqual(actions.filter(item => item.includes('/api/routes/')), [
    'GET ' + rootUrl + '/editor/map',
    'GET ' + rootUrl + '/editor/map',
    'GET ' + rootUrl + '/environment',
  ]);
});

/**
 * В окне выбираем A, хотя основным трекером сервера остался B с тем же номером.
 * Фикстуры обслуживают адресные HTTP-запросы штатными обработчиками трекера и фабрики.
 */
function registerLaunch(app, source, factory) {
  app.get('/api/settings/prefs', async () => ({ pipelineAutoStart: true }));
  app.get('/api/trackers', async () => ({
    drivers: [{
      id: 'fixture-a',
      name: 'Проект',
      generation: source.a.generation,
    }],
    enabledIds: ['fixture-a'],
    activeIds: ['fixture-a'],
    default: 'fixture-a',
  }));
  app.get('/api/tracker/fixture-a/*', async (request, reply) => {
    const generation = request.headers['x-grigdesk-tracker-generation'];
    const headers = generation ? { 'x-grigdesk-tracker-generation': generation } : {};
    const response = await source.request('GET', request.url, undefined, headers);

    return reply.code(response.statusCode).send(response.json());
  });
  app.get('/api/routes/demo/environment', async (request) => ({
    profile: 'demo',
    task: request.query.task,
    environment: { workspace: 'isolated', stand: 'none' },
  }));
  app.get('/api/routes/demo/editor/map', async () => launchMap());

  async function forward(request, reply) {
    const response = await factory.app.inject({
      method: request.method,
      url: request.url,
      payload: request.body,
    });

    assert.equal(response.statusCode, 200, response.body);

    return reply.code(response.statusCode).send(response.json());
  }

  app.get('/api/tasks/42/launch-options', forward);
  app.post('/api/tasks/42/launch', forward);
}

test('Qt: задача другого трекера → без стенда → запуск с проверкой источника и каталога', {
  skip: !binary && 'Укажите GRIGDESK_QT_TEST_ROUTES с путём к qt_routes_test',
}, async (t) => {
  const source = await taskSourceFixture(t);
  const factory = await factoryLaunchFixture(t, { sourceFixture: source });
  const key = randomBytes(32).toString('base64url');
  const cookie = 'grigdesk_sid=' + randomBytes(24).toString('base64url');
  const actions = [];
  const { app, root } = await chatAppFixture(t, {
    executor: controlledExecutor().executor,
    withSsePlugin: true,
    beforeChat: async (server) => {
      registerWindow(server, key, cookie, actions);
      registerLaunch(server, source, factory);
    },
  });

  await app.listen({ host: '127.0.0.1', port: 0 });

  try {
    await openWindow(root, key, app.server.address().port, 'serverLaunch');
  } catch (error) {
    t.diagnostic(actions.join('\n'));

    throw error;
  }

  const ticketPath = path.join(factory.config.ticketsDir, 't42.ticket.json');
  const ticket = JSON.parse(await readFile(ticketPath, 'utf8'));

  assert.equal(ticket.title, 'fixture-a');
  assert.match(ticket.sourceUrl, /fixture-a/);
  assert.match(JSON.stringify(ticket.acceptanceCriteria), /без стенда/);
  assert.equal(actions.filter(item => item === 'POST /api/tasks/42/launch').length, 1);
  assert.ok(actions.filter(item => item.endsWith('/fixture-a/task/42')).length >= 2);
});

test('Qt: обсуждение карточки обращается к агенту только с первым сообщением', {
  skip: !binary && 'Укажите GRIGDESK_QT_TEST_ROUTES с путём к qt_routes_test',
}, async (t) => {
  const source = await taskSourceFixture(t);
  const factory = await factoryLaunchFixture(t, { sourceFixture: source });
  const key = randomBytes(32).toString('base64url');
  const cookie = 'grigdesk_sid=' + randomBytes(24).toString('base64url');
  const actions = [];
  const agent = controlledExecutor();

  agent.executor.acceptsSystemInstructions = true;
  await controlDriver(source, 'fixture-a', {
    detail: { description: 'Проверить фильтры в каталоге' },
    comments: [{ text: 'Только на узком экране' }],
  });

  const project = {
    id: 'demo',
    title: 'Витрина',
    defaultRepoKey: 'web',
    repos: [],
  };
  const { app, root } = await chatAppFixture(t, {
    executor: agent.executor,
    prefs: { projects: { demo: project } },
    syntheticPorts: { tracker: source.tracker },
    withSsePlugin: true,
    beforeChat: async (server, { root, config }) => {
      const dir = path.join(root, 'web');

      config.profilesDir = path.join(root, 'profiles');
      await mkdir(dir);
      project.repos.push({ key: 'web', dir });
      registerWindow(server, key, cookie, actions, [project]);
      registerLaunch(server, source, factory);
    },
  });

  await app.listen({ host: '127.0.0.1', port: 0 });

  const results = await Promise.allSettled([
    openWindow(root, key, app.server.address().port, 'serverDiscussion'),
    agent.waitForRuns(1, 16000).then(([turn]) => turn.release('Сверить фильтры на телефоне.')),
  ]);

  for (const result of results) {
    if (result.status === 'rejected') {
      t.diagnostic(actions.join('\n'));

      throw result.reason;
    }
  }

  assert.equal(agent.runs.length, 1);

  const run = agent.runs[0];

  assert.ok(run.message.includes(source.a.source));
  assert.match(run.message, /"profile":"demo"/);
  assert.equal(run.options.cwd, path.join(root, 'web'));
  assert.match(run.message, /Что требуется в этой задаче/);
  assert.match(run.message, /Проверить фильтры в каталоге/);
  assert.match(run.message, /Только на узком экране/);
  assert.doesNotMatch(run.message, /fixture-b|pipeline launch-options/);
  assert.match(run.options.systemInstructions, /pipeline launch-options/);
  assert.ok(!actions.some(item => /\/(analyze|analysis|launch|comment)$/.test(item)));
});
