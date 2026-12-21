import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { PrefsStore } from '../../server/src/lib/prefsStore.ts';
import codeModule from '../../server/src/modules/code/index.ts';
import profileConfig from '../../server/src/modules/profileConfig/index.ts';
import projects from '../../server/src/modules/projects/index.ts';
import { testFactoryBinary } from '../helpers/factoryBinary.mjs';
import { git } from '../server/code-review-fixture.js';

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = require('fastify');
const run = promisify(execFile);
const binary = process.env.GRIGDESK_QT_PROJECTS_BINARY;

/**
 * Команды Git выполняются исключительно в новых папках фикстуры. Ветка
 * дополнительного дерева отличается от основной, а один путь меняется дважды.
 */
async function repositories(temp) {
  const root = path.join(temp, 'client');

  await mkdir(root);
  await git(root, ['init', '-q', '-b', 'main']);
  await git(root, ['config', 'user.email', 'test@example.com']);
  await git(root, ['config', 'user.name', 'test']);
  await writeFile(path.join(root, 'index.js'), 'export default 1;\n');
  await git(root, ['add', 'index.js']);
  await git(root, ['commit', '-qm', 'Initial']);

  const rows = [{ key: 'client', dir: root }];

  for (const [key, branch] of [['api', 'feature/catalog'], ['web', 'release'], ['tests', 'smoke']]) {
    const dir = path.join(temp, key + ' tree');

    await git(root, ['worktree', 'add', '-q', '-b', branch, dir]);
    rows.push({ key, dir: key === 'api' ? dir + path.sep : dir });
  }

  const file = path.join(temp, 'api tree', 'index.js');

  await writeFile(file, 'export default 2;\n');
  await git(path.dirname(file), ['add', 'index.js']);
  await writeFile(file, 'export default 3;\n');
  await writeFile(path.join(temp, 'web tree', 'new.js'), 'export default 0;\n');

  return rows;
}

/**
 * Ключ и cookie живут только в рамках теста. Проверяем Origin на записи
 * и моделируем второе окно перед первым сохранением паспорта.
 */
function registerWindow(app, key, initial) {
  const cookie = 'grigdesk_sid=' + randomBytes(24).toString('base64url');
  let conflict = true;

  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-GrigDesk-Api', '0.1');

    const ticket = request.headers['x-grigdesk-window-key'];

    if (request.method === 'GET' && request.url === '/api/auth/state' && !ticket) {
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
    if (request.method === 'PUT' && request.url === '/api/projects/atlas' && conflict) {
      conflict = false;
      await app.projects.update('atlas', { ...initial, title: 'Updated' }, 1);
    }
  });

  app.get('/api/plugins', async () => ({ plugins: [] }));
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

test('Qt, Go и Fastify проверяют деревья, конфликт паспорта, профиль и связи проекта', {
  skip: !binary && 'Укажите GRIGDESK_QT_PROJECTS_BINARY с путём к qt_projects_test',
  timeout: 90000,
}, async (t) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'qt-projects-'));
  const app = Fastify({ logger: false });

  t.after(async () => {
    await app.close();
    await rm(temp, { recursive: true, force: true });
  });

  const key = randomBytes(32).toString('base64url');
  const keyFile = path.join(temp, 'window');
  const folder = path.join(temp, 'docs');
  const config = {
    factoryHome: temp,
    factoryBin: testFactoryBinary(),
    factoryControlDir: path.join(temp, 'control'),
    factoryConfigRoot: path.join(temp, 'config'),
    stateDir: path.join(temp, 'state'),
    dataHome: temp,
    profilesDir: path.join(temp, 'profiles'),
    routesDir: path.join(temp, 'routes'),
    chatsDir: path.join(temp, 'chats'),
    dataStateDir: path.join(temp, 'state'),
  };
  const prefs = new PrefsStore({ prefsPath: path.join(temp, 'prefs.json') });
  const initial = {
    title: 'Atlas',
    description: 'Mobile · API',
    tags: ['qt', 'mobile'],
    defaultRepoKey: 'client',
    repos: await repositories(temp),
  };

  await mkdir(folder);
  await mkdir(config.profilesDir);
  await mkdir(config.routesDir);
  await writeFile(keyFile, key, { mode: 0o600 });

  registerWindow(app, key, initial);
  app.decorate('pluginEnabled', () => true);
  await app.register(projects, { config, prefs });
  await app.register(profileConfig, { config });
  await app.register(codeModule, { config, prefs });

  await app.projects.create({ id: 'atlas', ...initial });
  app.projects.registerDependencyProvider({
    kind: 'github',
    label: 'GitHub',
    blocksArchive: true,
    count: (id) => ({ count: Number(id === 'atlas'), items: ['catalog'] }),
  });

  const profile = path.join(config.profilesDir, 'atlas');

  await mkdir(profile);
  await writeFile(path.join(profile, 'graph.json'), '{}');
  await writeFile(path.join(profile, 'profile.sh'), 'PROFILE_CTX="Atlas"\n');

  const runners = path.join(profile, 'runners.env');

  await writeFile(runners, [
    'RUNNERS_SCHEMA=1',
    'CONFIG_REVISION=4',
    'RUNNERS_COVERAGE=required',
    'PROJECT_RUNNER_PRIMARY=codex',
    'PROJECT_RUNNER_FAILOVER=claude',
    'MODEL_DEFAULT_CODEX_EFFORT=high',
    'MODEL_DEFAULT_CODEX_SPEED=fast',
    '',
  ].join('\n'));
  await app.listen({ port: 0, host: '127.0.0.1' });

  try {
    await run(binary, ['navigation:server', '-nocrashhandler'], {
      env: {
        ...process.env,
        XDG_CONFIG_HOME: path.join(temp, 'client-config'),
        XDG_DATA_HOME: path.join(temp, 'client-data'),
        GRIGDESK_PORT: '',
        GRIGDESK_ENV_FILE: '',
        GRIGDESK_WINDOW_KEY_PATH: keyFile,
        GRIGDESK_QT_PROJECTS_PORT: String(app.server.address().port),
        GRIGDESK_QT_TEST_FOLDER: folder,
        QT_QPA_PLATFORM: 'offscreen',
        QT_QUICK_BACKEND: 'software',
      },
      timeout: 75000,
    });
  } catch (error) {
    assert.fail(error.stdout + '\n' + error.stderr);
  }

  const detail = await app.projects.read('atlas');
  const settings = await readFile(runners, 'utf8');

  assert.match(settings, /^PROJECT_RUNNER_PRIMARY=kimi$/mu);
  assert.match(settings, /^PROJECT_RUNNER_FAILOVER=claude$/mu);
  assert.match(settings, /^MODEL_DEFAULT_CODEX_EFFORT=medium$/mu);
  assert.match(settings, /^MODEL_DEFAULT_CODEX_SPEED=fast$/mu);

  assert.equal(detail.title, 'Atlas Client');
  assert.equal(detail.revision, 4);
  assert.equal(detail.repos.at(-1).dir, folder);
  assert.deepEqual((await app.projects.list('all')).map((row) => row.id), ['atlas']);
  assert.match(await readFile(path.join(profile, 'profile.sh'), 'utf8'), /PROFILE_CTX=.*Mobile/u);
  assert.equal(await git(initial.repos[0].dir, ['status', '--porcelain']), '');
  assert.equal(await git(initial.repos[1].dir, ['status', '--porcelain']), 'MM index.js\n');
});
