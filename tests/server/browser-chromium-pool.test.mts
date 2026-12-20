import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { createChromiumPool } from '../../server/src/lib/browser/serverChromium.ts';
import { BROWSER_TAB_IDLE_TIMEOUT_MS } from '../../shared/browser/browserLimits.ts';
import { serverBrowserFixture } from './helpers/browserServer.mts';

type Start = NonNullable<Parameters<typeof createChromiumPool>[0]>;

/**
 * Модель процесса с раздельными событиями закрытия контекста и всего
 * браузера. Позволяет менять их порядок без запуска внешних приложений.
 */
function processStub(beforeContext?: () => Promise<void>) {
  const events = new EventEmitter();
  const calls = {
    contexts: 0,
    closed: 0,
    shutdown: 0,
  };
  const browser = Object.assign(events, {
    /**
     * Барьер между запросом и выдачей контекста позволяет выключить
     * браузер до прихода ответа, независимо от скорости машины.
     */
    async newContext() {
      calls.contexts += 1;
      await beforeContext?.();

      const context = new EventEmitter();

      return Object.assign(context, {
        async close() {
          calls.closed += 1;
          context.emit('close');
        },
      });
    },
    async close() {
      calls.shutdown += 1;
    },
  });

  return {
    browser: browser as unknown as Awaited<ReturnType<Start>>,
    calls,
    disconnect: () => events.emit('disconnected'),
  };
}

test('Вкладки делят запуск Chromium и освобождают процесс после простоя последней', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const first = processStub();
  const second = processStub();
  let starts = 0;
  const pool = createChromiumPool(async () => ++starts === 1 ? first.browser : second.browser);

  assert.equal(starts, 0);

  const [a, b] = await Promise.all([pool.acquire(), pool.acquire()]);

  assert.notEqual(a, b);
  assert.equal(starts, 1);
  assert.equal(first.calls.contexts, 2);
  await a.close();
  t.mock.timers.tick(BROWSER_TAB_IDLE_TIMEOUT_MS);
  await b.close();
  t.mock.timers.tick(BROWSER_TAB_IDLE_TIMEOUT_MS - 1);

  const c = await pool.acquire();

  t.mock.timers.tick(BROWSER_TAB_IDLE_TIMEOUT_MS);
  assert.equal(starts, 1);
  assert.equal(first.calls.shutdown, 0);
  await c.close();
  t.mock.timers.tick(BROWSER_TAB_IDLE_TIMEOUT_MS);
  await Promise.resolve();
  assert.equal(first.calls.shutdown, 1);

  const d = await pool.acquire();

  first.disconnect();

  const e = await pool.acquire();

  assert.equal(starts, 2);
  await Promise.all([d.close(), e.close()]);
  await pool.close();
  assert.equal(second.calls.shutdown, 1);
});

test('Отказ запуска и потеря процесса не мешают следующему открытию', async () => {
  const instance = processStub();
  let attempts = 0;
  const pool = createChromiumPool(async () => {
    attempts += 1;

    if (attempts === 1) {
      throw new Error('browser_launch_failed');
    }

    return instance.browser;
  });

  await assert.rejects(pool.acquire(), /browser_launch_failed/u);
  await (await pool.acquire()).close();
  instance.disconnect();
  await (await pool.acquire()).close();
  assert.equal(attempts, 3);
  await pool.close();
});

test('Выключение во время запуска ждёт Chromium и не создаёт контекст', async () => {
  const instance = processStub();
  const pool = createChromiumPool(async () => instance.browser);
  const opening = pool.acquire();
  const closing = pool.close();

  assert.equal(closing, pool.close());
  await assert.rejects(opening, /browser_unavailable/u);
  await closing;
  assert.equal(instance.calls.contexts, 0);
  assert.equal(instance.calls.shutdown, 1);
  await assert.rejects(pool.acquire(), /browser_unavailable/u);
});

test('Поздний контекст после выключения закрывается без передачи вкладке', async () => {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  const instance = processStub(() => ready);
  const pool = createChromiumPool(async () => instance.browser);
  const opening = pool.acquire();

  await Promise.resolve();
  assert.equal(instance.calls.contexts, 1);
  await pool.close();
  release();
  await assert.rejects(opening, /browser_unavailable/u);
  assert.equal(instance.calls.closed, 1);
  assert.equal(instance.calls.shutdown, 1);
});

test('Ошибочный путь к Chromium сохраняет действующий режим и аренду Electron', async (t) => {
  const { root, service, request } = await serverBrowserFixture(t);
  const previous = process.env.GRIGDESK_AGENT_BROWSER;

  t.after(() => {
    if (previous === undefined) {
      delete process.env.GRIGDESK_AGENT_BROWSER;
    } else {
      process.env.GRIGDESK_AGENT_BROWSER = previous;
    }
  });

  const host = await request('hosts', {});

  assert.equal(host.statusCode, 200);

  for (const candidate of ['../chrome', root]) {
    process.env.GRIGDESK_AGENT_BROWSER = candidate;

    const result = await request('server/mode', { enabled: true, previous: 'grigdesk' });

    assert.equal(result.statusCode, 503);
    assert.deepEqual(result.json(), { error: 'browser_executable_missing' });
    assert.equal(service.broker.hostId(), host.json().id);
    assert.equal(service.routing.target(), 'grigdesk');
  }
});
