import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { createSandboxService } from '../../server/src/lib/sandboxes/service.ts';
import sandboxesModule from '../../server/src/modules/sandboxes/index.ts';

const requireFromServer = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = requireFromServer('fastify');
const binary = process.env.GRIGDESK_QT_TEST_SANDBOX_BINARY;
const execute = promisify(execFile);

const up = `set -eu
printf '10:00:00|1/2|Подготовка\\n' > "$STATE_DIR/t$1.stage"
cat > "$STATE_DIR/t$1.env" <<ENV
TASK=$1
SB_K=$FACTORY_SB_K
WORKSPACE_MODE=isolated
STAND_OWNERSHIP=task
FE_PORT=5192
API_PORT=8092
REPO_COUNT=1
REPO_0_NAME=web
REPO_0_SOURCE=/demo/web
REPO_0_WT=/demo/web-t$1
REPO_0_BRANCH=task-$1
ENV
printf '10:00:01|DONE\\n' >> "$STATE_DIR/t$1.stage"
echo ready
`;

const down = `set -eu
mv "$STATE_DIR/t$1.env" "$STATE_DIR/removed"
echo "mode $FACTORY_DOWN_WORKTREE"
`;

const check = `set -eu
echo "verified $2" | tee "$STATE_DIR/args"
`;

/**
 * Для фабрики и профиля используем локальные двойники без контейнеров.
 * Служба GrigDesk сама выдаёт номер, запускает процессы и ведёт их журнал.
 */
async function fixture(root, broadcast) {
  const stateDir = path.join(root, 'state');
  const profilesDir = path.join(root, 'profiles');
  const profile = path.join(profilesDir, 'test');
  const factoryBin = path.join(root, 'factory');
  const slots = `#!/bin/sh\necho '{"range":[0,1],"used":[],"free":[0,1]}'\n`;
  const action = {
    id: 'check',
    label: 'Проверить сервис',
    description: 'Проверка с параметром',
    script: 'check.sh',
    args: [{
      key: 'n',
      label: 'Номер',
      type: 'number',
      required: true,
    }],
  };

  await mkdir(stateDir);
  await mkdir(profile, { recursive: true });
  await writeFile(factoryBin, slots, { mode: 0o700 });
  await writeFile(path.join(profile, 'graph.json'), '{"capabilities":["route-v2"]}');
  await writeFile(path.join(profile, 'profile.sh'), 'PROFILE_SERVICE_HOST=sandbox.example\n');
  await writeFile(path.join(profile, 'actions.json'), JSON.stringify([action]));
  await writeFile(path.join(profile, 'up.sh'), up);
  await writeFile(path.join(profile, 'down.sh'), down);
  await writeFile(path.join(profile, 'check.sh'), check);

  return createSandboxService({
    factoryBin,
    profilesDir,
    stateDir,
    journalDir: path.join(root, 'journal'),
    manualRange: { from: 900, to: 902 },
    sweepMs: 100,
    probe: async () => true,
    broadcast,
  });
}

/**
 * Временный ключ позволяет войти только на тестовый порт. Сами маршруты
 * песочниц со всеми проверками подключаем из рабочего модуля сервера.
 */
async function gateway(key, service, streams) {
  const app = Fastify({ logger: false });
  const cookie = 'grigdesk_sid=' + randomBytes(24).toString('base64url');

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
      return reply.header('Set-Cookie', cookie + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=120').send({});
    }
    if (request.headers.cookie !== cookie || windowKey) {
      return reply.code(403).send({});
    }

    request.authKind = 'session';
  });
  app.get('/api/plugins', async () => ({ plugins: [] }));
  app.get('/api/providers', async () => ({ providers: [] }));
  app.get('/api/projects', async () => ({ projects: [] }));
  app.get('/api/code/test/repos', async () => ({
    repos: [{
      key: 'web',
      dir: '/demo/web',
      trees: [{ path: '/demo/web', main: true }],
    }],
  }));
  app.get('/api/tasks', async () => ({ tasks: [] }));
  app.get('/api/chat/store/list', async () => ({
    sessions: [],
    archived: [],
    listProtocol: 2,
    historyWindowProtocol: 1,
    page: { hasMore: false },
  }));
  app.get('/api/events', (request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {
      'X-GrigDesk-Api': '0.1',
      'Content-Type': 'text/event-stream',
    });
    reply.raw.write(': connected\n\n');
    streams.add(reply.raw);
    reply.raw.on('close', () => streams.delete(reply.raw));
  });
  await app.register(sandboxesModule, { service });
  await app.listen({ port: 0, host: '127.0.0.1' });

  return app;
}

test('Qt, Go и Fastify поднимают, проверяют и удаляют стенд временного профиля', {
  skip: !binary && 'Укажите GRIGDESK_QT_TEST_SANDBOX_BINARY с путём к qt_smoke',
  timeout: 75000,
}, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'qt-sandbox-'));
  const key = randomBytes(32).toString('base64url');
  const keyFile = path.join(root, 'window');
  const streams = new Set();
  const events = [];

  await writeFile(keyFile, key, { mode: 0o600 });

  const service = await fixture(root, (name, data) => {
    events.push(name);

    for (const stream of streams) {
      stream.write('event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n');
    }
  });
  const app = await gateway(key, service, streams);

  t.after(async () => {
    for (const stream of streams) {
      stream.end();
    }

    await app.close();
    service.stop();
    await rm(root, { recursive: true, force: true });
  });

  try {
    await execute(binary, ['sandboxLifecycle:service'], {
      env: {
        ...process.env,
        XDG_DATA_HOME: path.join(root, 'data'),
        GRIGDESK_WINDOW_KEY_PATH: keyFile,
        GRIGDESK_QT_TEST_SANDBOX_PORT: String(app.server.address().port),
        QT_QPA_PLATFORM: 'offscreen',
        QT_QUICK_BACKEND: 'software',
      },
      timeout: 60000,
    });
  } catch (error) {
    assert.fail(error.stdout + '\n' + error.stderr);
  }

  assert.equal(await readFile(path.join(root, 'state/args'), 'utf8'), 'verified 77\n');
  assert.equal((await service.overview()).sandboxes.length, 0);
  assert.ok(events.includes('sandbox-progress'));
  assert.ok(events.includes('sandboxes-changed'));
});
