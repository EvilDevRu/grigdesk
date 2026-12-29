import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { PrefsStore } from '../../server/src/lib/prefsStore.ts';

import { serverBrowserFixture } from './helpers/browserServer.mts';

test('Только пользовательская сессия управляет серверным браузером', async (t) => {
  const { request } = await serverBrowserFixture(t);
  const routes = [
    ['server', undefined],
    ['server/prepare', { chatId: 'own', url: 'https://example.test/' }],
    ['server/tab', { action: 'frame', tabId: 'tab' }],
  ] as const;

  const credentials: Record<string, string>[] = [
    { cookie: '', 'x-grigdesk-internal': 'internal' },
    { cookie: '', 'x-grigdesk-token': 'cli' },
  ];

  for (const [route, payload] of routes) {
    for (const headers of credentials) {
      const result = await request(route, payload, headers);

      assert.equal(result.statusCode, 403, result.body);
    }

    assert.equal((await request(route, payload, { cookie: '' })).statusCode, 401);
  }

  const status = await request('server');

  assert.deepEqual(status.json(), { tabs: [] });
  assert.equal(status.headers['cache-control'], 'no-store');
});

test('API не регистрирует внешнего обработчика и не переключает режим', async (t) => {
  const { request } = await serverBrowserFixture(t);

  for (const path of ['hosts', 'hosts/id/heartbeat', 'hosts/id/poll', 'hosts/id/result', 'mode', 'grants']) {
    assert.equal((await request(path, {})).statusCode, 404, path);
  }

  assert.equal((await request('owners')).statusCode, 404);
  assert.equal((await request('server/mode', { enabled: false, previous: 'server' })).statusCode, 404);
  assert.deepEqual((await request('server')).json(), { tabs: [] });
});

test('Подготовка вкладки проверяет существование чата и запрещает подмену владельца', async (t) => {
  const { request, remove } = await serverBrowserFixture(t);
  const body = { chatId: 'own', url: 'https://example.test/' };

  remove();
  assert.equal((await request('server/prepare', { ...body, owner: 'other' })).statusCode, 400);

  const missing = await request('server/prepare', body);

  assert.deepEqual(missing.json(), { error: 'browser_owner_forbidden' });
  assert.deepEqual((await request('server')).json().tabs, []);
});

test('Панель различает отказ движка и произвольный код с префиксом browser_', async (t) => {
  const { request, service } = await serverBrowserFixture(t);

  for (const [message, expected] of [
    ['browser_launch_failed', 'browser_launch_failed'],
    ['browser_private_data', 'browser_unavailable'],
  ] as const) {
    service.workspace.list = async () => {
      throw new Error(message);
    };

    const result = await request('server');

    assert.equal(result.statusCode, 503);
    assert.deepEqual(result.json(), { error: expected });
  }
});

test('Прежняя настройка браузера исчезает при записи и не затрагивает соседние поля', async (t) => {
  const { root, request } = await serverBrowserFixture(t);
  const prefsPath = path.join(root, 'prefs.json');
  const prefs = new PrefsStore({ prefsPath });

  for (const browserAgentMode of ['legacy', 'grigdesk', 'server', 'unknown']) {
    await writeFile(prefsPath, JSON.stringify({ browserAgentMode, gitRefreshBeforeRun: false }));
    assert.equal(Object.hasOwn(prefs.read(), 'browserAgentMode'), false);
    assert.deepEqual((await request('server')).json(), { tabs: [] });
    prefs.write({ browserAgentMode, pipelineAutoStart: false });

    const saved = JSON.parse(await readFile(prefsPath, 'utf8'));

    assert.equal(Object.hasOwn(saved, 'browserAgentMode'), false);
    assert.equal(saved.gitRefreshBeforeRun, false);
    assert.equal(saved.pipelineAutoStart, false);
  }
});
