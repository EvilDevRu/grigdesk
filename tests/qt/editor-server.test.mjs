import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { git, reviewFixture } from '../server/code-review-fixture.js';

const run = promisify(execFile);
const binary = process.env.GRIGDESK_QT_TEST_BINARY;

const catalog = {
  '/api/plugins': {
    plugins: [],
  },
  '/api/providers': {
    providers: [],
  },
  '/api/projects': {
    projects: [{
      id: 'demo',
      title: 'Demo',
      repos: [{ key: 'main' }],
    }],
  },
  '/api/tasks': {
    tasks: [],
  },
  '/api/chat/store/list': {
    sessions: [],
    archived: [],
    listProtocol: 2,
    historyWindowProtocol: 1,
    serverHistoryProtocol: 1,
    page: { hasMore: false },
  },
};

/**
 * Сервер кода обслуживает реальные запросы внутри временной копии. Для остальной
 * оболочки нужны только пустой каталог чатов и ключ временной оконной сессии.
 */
function gateway(fixture, tree, key, cookie) {
  let overwrite = true;
  let external = true;

  return createServer(async (req, res) => {
    res.setHeader('X-GrigDesk-Api', '0.1');
    res.setHeader('Content-Type', 'application/json');

    if (req.url === '/api/auth/state') {
      res.end(JSON.stringify({
        method: 'window-key',
        configured: true,
        authenticated: req.headers.cookie === cookie,
      }));

      return;
    }
    if (req.url === '/api/auth/window-session?short=1' && req.headers['x-grigdesk-window-key'] === key) {
      res.setHeader('Set-Cookie', cookie + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=120');
      res.end('{}');

      return;
    }

    const url = new URL(req.url, 'http://127.0.0.1');

    if (req.headers.cookie !== cookie || req.headers['x-grigdesk-window-key']) {
      res.writeHead(403).end('{}');

      return;
    }
    if (Object.hasOwn(catalog, url.pathname)) {
      res.end(JSON.stringify(catalog[url.pathname]));

      return;
    }
    if (!url.pathname.startsWith('/api/code/demo/')) {
      res.writeHead(404).end('{}');

      return;
    }

    const payload = [];

    for await (const chunk of req) {
      payload.push(chunk);
    }

    const file = path.join(tree, 'demo.py');

    if (url.pathname.endsWith('/file') && url.searchParams.has('version') && external) {
      external = false;
      await writeFile(file, '\ufeffvalue = 2\r\n');
    }
    if (req.method === 'PUT' && overwrite) {
      overwrite = false;
      await writeFile(file, '\ufeffvalue = 3\r\n');
    }

    if (url.pathname.endsWith('/commit')) {
      const { expectedIndex } = JSON.parse(Buffer.concat(payload).toString('utf8'));

      if (!/^[a-f0-9]{64}$/u.test(expectedIndex)) {
        res.writeHead(400).end('{}');

        return;
      }
    }

    const result = await fixture.app.inject({
      method: req.method,
      url: req.url,
      ...(payload.length ? {
        headers: { 'content-type': 'application/json' },
        payload: Buffer.concat(payload),
      } : {}),
    });

    res.writeHead(result.statusCode).end(result.body);
  });
}

test('Qt, Go и Fastify сохраняют только выбранное дерево и проверяют версию перед коммитом', {
  skip: !binary && 'Укажите GRIGDESK_QT_TEST_BINARY с путём к qt_editor_test',
  timeout: 90000,
}, async (t) => {
  const initial = '\ufeffvalue = 1\r\n';
  const fixture = await reviewFixture(t, {
    branchRuntime: true,
    files: {
      'demo.py': initial,
      'Demo.qml': 'import QtQuick\nItem {\n    xyzUnknown: true\n}\n',
    },
  });
  const tree = path.join(fixture.temp, 'editor tree');
  const keyFile = path.join(fixture.temp, 'window');
  const key = randomBytes(32).toString('base64url');
  const cookie = 'grigdesk_sid=' + randomBytes(24).toString('base64url');

  await git(fixture.root, ['worktree', 'add', '-q', '-b', 'editor', tree]);
  await mkdir(path.join(tree, 'scripts', 'checks'), { recursive: true });
  await writeFile(path.join(tree, 'scripts', 'report.py'), 'print("Отчёт")\n');
  await writeFile(path.join(tree, 'scripts', 'checks', 'test.py'), 'assert 1 + 1 == 2\n');
  await writeFile(keyFile, key, { mode: 0o600 });

  const server = gateway(fixture, tree, key, cookie);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  try {
    await run(binary, ['editor:worktree'], {
      env: {
        ...process.env,
        GRIGDESK_WINDOW_KEY_PATH: keyFile,
        GRIGDESK_QT_TEST_PORT: String(server.address().port),
        QT_QPA_PLATFORM: 'offscreen',
        QT_QUICK_BACKEND: 'software',
      },
      timeout: 75000,
    });
  } catch (error) {
    assert.fail(error.stdout + '\n' + error.stderr);
  }

  assert.equal(await readFile(path.join(fixture.root, 'demo.py'), 'utf8'), initial);
  assert.equal(await readFile(path.join(tree, 'demo.py'), 'utf8'), '\ufeffvalue = 2\r\nx');
  assert.equal(await readFile(path.join(tree, 'scripts/report.py'), 'utf8'), 'print("Отчёт")\n');
  assert.equal(await readFile(path.join(tree, 'scripts/checks/test.py'), 'utf8'), 'assert 1 + 1 == 2\n');
  assert.match(await git(tree, ['check-ignore', '-v', 'scripts/report.py']), /info\/exclude.*\/scripts\//u);
  assert.equal(await git(tree, ['status', '--porcelain']), '');
  assert.equal(await git(tree, ['log', '-1', '--pretty=%s']), 'Editor fixture\n');
  assert.equal(await git(fixture.root, ['log', '-1', '--pretty=%s']), 'База\n');

  const checkout = fixture.root + '-feat-client-check';

  await assert.rejects(readFile(path.join(checkout, 'demo.py')), { code: 'ENOENT' });
  assert.equal((await git(fixture.root, ['worktree', 'list', '--porcelain'])).includes(checkout), false);
  // Форма предлагает текущую копию редактора. После коммита её HEAD отличается от основной папки.
  const source = await git(tree, ['rev-parse', 'HEAD']);

  assert.notEqual(source, await git(fixture.root, ['rev-parse', 'HEAD']));
  assert.equal(await git(fixture.root, ['rev-parse', 'refs/heads/feat/client-check']), source);
});
