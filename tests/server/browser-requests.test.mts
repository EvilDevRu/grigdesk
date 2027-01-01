import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { parseBrowserAction } from '../../shared/browser/browserActions.ts';
import type { publicRequestLog } from '../../server/src/lib/browser/browserRequests.ts';
import { browserToolResult } from '../../server/src/lib/browser/browserResult.ts';
import { createChromiumPage } from '../../server/src/lib/browser/serverChromium.ts';

/**
 * Настоящий обработчик страницы с событиями Playwright без запуска Chromium.
 * Управление, навигация и окончания старых запросов приходят независимо.
 */
async function fixture() {
  let epoch = 1;
  let url = 'http://localhost:3000/home';
  let allowed = true;
  const frame = { url: () => url };
  const page = Object.assign(new EventEmitter(), { mainFrame: () => frame });
  const context = Object.assign(new EventEmitter(), {
    newPage: async () => page,
    newCDPSession: async () => ({}),
    route: async () => {},
  });
  const surface = await createChromiumPage(context as unknown as Parameters<typeof createChromiumPage>[0], {
    epoch: () => epoch,
    allowed: () => allowed,
    navigated() {
      epoch++;
    },
    closed() {
      allowed = false;
    },
  }, 0);

  /**
   * Команда проходит через разбор аргументов и обе границы доступа.
   * Проверяем ту же публичную проекцию, что получает агент.
   */
  const act = async (args = {}) => {
    const action = parseBrowserAction({
      action: 'requests',
      tabId: 'tab',
      ...args,
    });
    const result = await surface.agent(action, async () => {
      assert.ok(allowed);
    });

    const clean = browserToolResult(result, action.action) as ReturnType<typeof publicRequestLog>;

    assert.ok(clean.ok);

    return clean;
  };

  return {
    page,
    act,
    start: () => act({ start: true, pageEpoch: epoch }),
    navigate(next: string) {
      url = next;
      page.emit('framenavigated', frame);
    },
    control(value: boolean) {
      allowed = value;
      surface.reset();
    },
  };
}

/**
 * Заголовки и тело запроса не должны читаться даже временно.
 * Текст сетевого отказа используется только для определения отмены.
 */
function request(path: string, reason = 'net::ERR_ABORTED') {
  return {
    url: () => path,
    resourceType: () => 'fetch',
    method: () => 'GET',
    failure: () => ({ errorText: reason }),
    headers: () => assert.fail('заголовки'),
    postData: () => assert.fail('тело'),
  };
}

test('Для начала нужна актуальная эпоха, чтение не начинает запись', async () => {
  const a = await fixture();

  for (const patch of [
    { start: true }, { start: 1, pageEpoch: 1 }, { pageEpoch: 1 }, { start: false },
    { url: 'https://other.test/' }, { headers: true }, { body: true }, { tabId: undefined },
  ]) {
    assert.throws(() => parseBrowserAction({
      action: 'requests',
      tabId: 'tab',
      ...patch,
    }), /browser_action_invalid/u);
  }

  await assert.rejects(a.act(), /browser_recording_missing/u);
  await a.start();
  a.navigate('http://localhost:3000/next');
  await assert.rejects(a.act({ start: true, pageEpoch: 1 }), /stale_page/u);
  assert.equal((await a.act()).untrusted, true);
});

test('Выход на том же сайте сохраняет исходы, статус и классы ошибок без секретов', async () => {
  const a = await fixture();
  const before = request('http://localhost:3000/old');
  const done = request('http://localhost:8000/api/projects/null/table?password=secret#secret');
  const aborted = request('http://localhost:3000/api/logout/secret');
  const failed = request('https://secret.test/secret', 'net::ERR_FAILED secret');

  a.page.emit('request', before);
  await a.start();
  a.page.emit('requestfinished', before);
  a.page.emit('request', done);
  a.page.emit('response', { request: () => done, status: () => 404 });
  a.page.emit('request', aborted);
  a.page.emit('pageerror', new TypeError("Cannot read properties of null (reading 'secret')"));
  a.page.emit('console', { type: () => 'error', text: () => 'Error secret' });
  a.navigate('http://localhost:3000/login');
  a.page.emit('requestfinished', done);
  a.page.emit('requestfailed', aborted);
  a.page.emit('request', failed);
  a.page.emit('requestfailed', failed);
  a.page.emit('request', request('http://localhost:3000/api/1234/secret%20secret'));

  const result = await a.act();

  assert.equal(result.truncated, false);
  assert.equal(result.dropped, 0);
  assert.doesNotMatch(JSON.stringify(result), /secret|1234|password|http:|ERR_/u);
  assert.deepEqual(result.requests.map(({ ms, ...row }) => row), [
    {
      method: 'GET',
      resource: 'fetch',
      scope: 'host',
      path: '/api/projects/null/table',
      status: 404,
      outcome: 'finished',
    },
    {
      method: 'GET',
      resource: 'fetch',
      scope: 'origin',
      path: '/api/logout/:value',
      status: null,
      outcome: 'cancelled',
    },
    {
      method: 'GET',
      resource: 'fetch',
      scope: 'external',
      path: null,
      status: null,
      outcome: 'failed',
    },
    {
      method: 'GET',
      resource: 'fetch',
      scope: 'origin',
      path: '/api/:id/:value',
      status: null,
      outcome: 'pending',
    },
  ]);
  assert.deepEqual(result.errors.map(({ ms, ...row }) => row), [
    {
      source: 'pageerror',
      name: 'TypeError',
      reason: 'null-read',
    },
    {
      source: 'console',
      name: 'Error',
      reason: 'other',
    },
  ]);
  assert.ok(result.requests.every(({ ms }) => ms >= 0 && ms <= result.elapsedMs));
});

test('Перезапуск, отзыв и смена origin изолируют журнал и поздние ответы', async () => {
  const a = await fixture();
  const b = await fixture();
  const first = request('http://localhost:3000/api/status');

  await a.start();
  await b.start();
  a.page.emit('request', first);
  assert.deepEqual((await b.act()).requests, []);
  await a.start();
  a.page.emit('requestfailed', first);
  assert.deepEqual((await a.act()).requests, []);
  a.control(false);
  a.page.emit('request', first);
  a.control(true);
  await assert.rejects(a.act(), /browser_recording_missing/u);
  await a.start();
  a.navigate('http://localhost:4000/');
  await assert.rejects(a.act(), /browser_recording_missing/u);
});

test('Переполнение видно проверяющему, новое измерение начинает с нуля', async () => {
  const a = await fixture();

  await a.start();

  for (let i = 0; i < 250; i++) {
    a.page.emit('request', request('http://localhost:3000/api'));
    a.page.emit('pageerror', new Error('test'));
  }

  const result = await a.act();

  assert.equal(result.truncated, true);
  assert.equal(result.dropped, 500 - result.requests.length - result.errors.length);
  assert.ok(result.dropped > 0);
  await a.start();
  assert.equal((await a.act()).dropped, 0);
});
