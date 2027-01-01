import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import type { FastifyInstance } from '../../server/node_modules/fastify/fastify.js';
import { createPackageEngines } from '../../server/src/lib/showcase/voice/packageEngine.ts';
import { createSoundService } from '../../server/src/lib/sound/service.ts';
import showcase from '../../server/src/modules/showcase/index.ts';
import sound from '../../server/src/modules/sound/index.ts';
import { createFakeShowcaseVoice } from './helpers/showcaseVoice.js';
import { recordedFixture } from './helpers/showcaseRecorded.js';

const binary = process.env.GRIGDESK_QT_SHOWCASE_TEST_BINARY;
const requireServer = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = requireServer('fastify');

/**
 * Окно видит пустые данные соседних разделов. Запросы к презентациям
 * проходят обычные ручки с временной оконной сессией в пределах теста.
 */
function registerWindow(app: FastifyInstance, key: string, withSound = false) {
  const cookie = 'grigdesk_sid=' + randomBytes(24).toString('base64url');

  const tools = withSound ? ['showcase', 'sound'] : ['showcase'];

  app.decorate('pluginEnabled', (id: string) => tools.includes(id));
  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-GrigDesk-Api', '0.1');

    if (request.url.startsWith('/api/auth/')) {
      return;
    }
    if (request.headers.cookie !== cookie || request.headers['x-grigdesk-window-key']) {
      return reply.code(403).send({});
    }

    request.authKind = 'session';
  });

  app.get('/api/auth/state', async request => ({
    method: 'window-key',
    configured: true,
    authenticated: request.headers.cookie === cookie,
  }));
  app.post('/api/auth/window-session', async (request, reply) => {
    if (request.headers['x-grigdesk-window-key'] !== key) {
      return reply.code(403).send({});
    }

    reply.header('Set-Cookie', cookie + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=120');

    return {};
  });
  app.get('/api/plugins', async () => ({
    plugins: tools.map(id => ({
      id,
      enabled: true,
      system: true,
      nav: {
        path: '/' + id,
        group: 'tools',
        order: id === 'sound' ? 45 : 50,
      },
    })),
  }));
  app.get('/api/providers', async () => ({ providers: [] }));
  app.get('/api/projects', async () => ({ projects: [] }));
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
 * Передаём процессу Qt только временный порт и путь тестового ключа.
 * Системная конфигурация и состояние приложения пользователя не участвуют.
 */
async function runClient(root: string, port: number, key: string, action = 'delivery:service') {
  assert.ok(binary);

  const runtime = path.join(root, 'runtime');
  const keyFile = path.join(runtime, 'key');

  await mkdir(runtime, { mode: 0o700 });
  await writeFile(keyFile, key, { mode: 0o600 });

  try {
    await promisify(execFile)(binary, [action], {
      env: {
        ...process.env,
        GRIGDESK_WINDOW_KEY_PATH: keyFile,
        GRIGDESK_QT_SHOWCASE_TEST_PORT: String(port),
        GRIGDESK_QT_TEST_ROOT: root,
        HOME: root,
        XDG_DATA_HOME: path.join(root, 'data'),
        XDG_CONFIG_HOME: path.join(root, 'config'),
        XDG_RUNTIME_DIR: runtime,
        QT_QPA_PLATFORM: 'offscreen',
        QT_QUICK_BACKEND: 'software',
      },
      timeout: 75000,
    });
  } catch (error) {
    if (error instanceof Error && 'stdout' in error && 'stderr' in error) {
      assert.fail(String(error.stdout) + '\n' + String(error.stderr) + '\n' + error.message);
    }

    throw error;
  }
}

// Вместо внешней модели возвращаем два ответа. Если сборка запустится
// на этапе сценария, появится лишний запуск или дополнительное обращение.
const script = {
  scenes: [{
    title: 'Проверить сумму',
    screenId: 'overview',
    narration: 'Посмотрите на сумму.',
    caption: 'К оплате',
    subtitleText: 'Посмотрите на сумму.',
    actions: [{
      kind: 'wait',
      ms: 350,
    }],
  }],
};

test('Qt, Go и Fastify разделяют правку сценария и сборку принятой записи', {
  skip: !binary && 'Укажите GRIGDESK_QT_SHOWCASE_TEST_BINARY с путём к qt_showcase_test',
  timeout: 90000,
}, async t => {
  const fixture = await recordedFixture(t);
  const prompts: string[] = [];
  const key = randomBytes(32).toString('base64url');
  const app: FastifyInstance = Fastify({ logger: false });

  t.after(() => app.close());
  fixture.options.resolveScriptModel = async () => ({
    ok: true,
    ref: {
      provider: 'fixture',
      model: 'fixture',
    },
    executor: {
      runUntrusted: async ({ message }: { message: string }) => {
        prompts.push(message);

        const plan = prompts.length === 1 ? { points: ['Корзина', 'Доставка', 'Итог'] } : script;

        return { reply: JSON.stringify(plan) };
      },
    },
  });

  const service = await fixture.restart();

  registerWindow(app, key);
  app.addHook('onRequest', async request => {
    if (request.url.startsWith('/api/showcase/builds/')) {
      await service.pollWorkers();
    }
  });
  await app.register(showcase, { service });
  await app.listen({ host: '127.0.0.1', port: 0 });

  const address = app.server.address();

  assert.ok(address && typeof address !== 'string');
  await runClient(fixture.root, address.port, key);

  const overview = await service.overview();
  const created = overview.projects.find(item => item.id !== fixture.project.id);

  assert.equal(overview.projects.length, 2);
  assert.equal(overview.buildRuns?.length, 1);
  assert.equal(overview.buildRuns?.[0]?.projectId, fixture.project.id);
  assert.equal(overview.buildRuns?.[0]?.state, 'succeeded');
  assert.equal(prompts.length, 2);
  assert.match(prompts[0] ?? '', /Покажите покупателю сумму/);
  assert.ok(created);

  const project = await service.readProject(created.id);

  assert.equal(project.title, 'Как увидеть сумму');
  assert.equal(project.source?.taskId, '42');
  assert.deepEqual(project.source, project.scriptSource);
  assert.equal(project.ref?.id, fixture.sandbox.task);
  assert.ok(project.voiceRef);
  assert.equal(project.pace, 'fastest');
  assert.equal(project.scenes[0]?.narration, 'Проверьте итог.');
  assert.equal(project.scenes[0]?.subtitleText, 'Проверьте итог.');
  assert.deepEqual(project.scenes[0]?.actions, script.scenes[0]?.actions);
  assert.equal(project.latestFinal, null);
});

test('Qt сохраняет дубль подписки в библиотеку и передаёт независимую копию в сцену', {
  skip: !binary && 'Укажите GRIGDESK_QT_SHOWCASE_TEST_BINARY с путём к qt_showcase_test',
  timeout: 90000,
}, async t => {
  const fixture = await recordedFixture(t);
  const key = randomBytes(32).toString('base64url');
  const app: FastifyInstance = Fastify({ logger: false });
  const cli = await createFakeShowcaseVoice(path.join(fixture.root, 'engine'), {
    ready: ['qwen-token', 'silero'],
    russian: true,
  });
  const library = createSoundService({
    directory: path.join(fixture.root, 'sound'),
    engines: createPackageEngines({
      voiceBin: cli.voiceBin,
      voiceDir: cli.voiceDataDir,
      cloudEnv: cli.voiceCloudEnv,
    }),
    preferred: () => 'qwen-token',
  });

  t.after(() => app.close());
  registerWindow(app, key, true);
  await app.register(requireServer('@fastify/multipart'));
  await app.register(sound, { service: library });
  await app.register(showcase, {
    service: fixture.service,
    sound: library,
  });
  await app.listen({ host: '127.0.0.1', port: 0 });

  const address = app.server.address();

  assert.ok(address && typeof address !== 'string');
  await runClient(fixture.root, address.port, key, 'soundService');

  const takes = await library.list();
  const project = await fixture.service.readProject(fixture.project.id);

  assert.equal(takes.length, 2);
  assert.equal(takes[0]?.engine, 'qwen-token');
  assert.equal(takes[0]?.saved, true);
  assert.equal(takes[0]?.language, 'ru');
  assert.equal(takes[0]?.pace, 'fast');
  assert.equal(takes[0]?.durationMs, 3200);
  assert.equal(takes[1]?.durationMs, 4200);
  assert.notDeepEqual(takes[0]?.peaks, takes[1]?.peaks);
  assert.deepEqual(project.scenes[0]?.audioSource.take?.peaks, takes[0]?.peaks);
  assert.equal(project.scenes[0]?.audioSource.kind, 'recorded');
  assert.equal(project.scenes[0]?.narration, fixture.project.scenes[0]?.narration);
  assert.equal((await fixture.service.overview()).buildRuns?.length, 0);
});
