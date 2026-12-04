import assert from 'node:assert/strict';
import test from 'node:test';
import {
  reconnectSse, resetSseForTests, setSseEnabled, setSseLogSink, sseRecovering, sseRetryAt,
  sseSubscribe,
} from '../../web/src/composables/useSse.ts';

/**
 * Поддельный EventSource помнит закрытие и обработчики: тесты сами решают, когда источник
 * открывается, рвётся и присылает события, поэтому watchdog проверяется детерминированно.
 */
function fakeEventSource(sources) {
  return class {
    handlers = new Map();

    closed = false;

    constructor() {
      sources.push(this);
    }

    addEventListener(name, callback) {
      this.handlers.set(name, callback);
    }

    close() {
      this.closed = true;
    }
  };
}

/**
 * Часы тоже поддельные: лимит подключения и простой SSE считают Date.now, а не таймер.
 * Уборка возвращают настоящий EventSource и снимают все таймеры модуля после теста.
 */
function fakeTimers(t, sources) {
  const original = globalThis.EventSource;

  globalThis.EventSource = fakeEventSource(sources);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.after(() => {
    resetSseForTests();
    globalThis.EventSource = original;
  });
}

test('W7: отзыв доступа останавливает SSE и повтор, возврат сохраняет подписчиков', (t) => {
  const sources = [];

  fakeTimers(t, sources);
  sseSubscribe(() => {});
  assert.equal(sources.length, 1);
  sources[0].onerror();
  setSseEnabled(false);
  t.mock.timers.tick(5000);
  assert.equal(sources.length, 1);
  setSseEnabled(true);
  assert.equal(sources.length, 2);
});

test('поток событий: паузы растут, ручной повтор не создаёт второй поток и hello доходит до чатов', (t) => {
  const sources = [];
  const events = [];

  fakeTimers(t, sources);
  sseSubscribe((name) => events.push(name));

  for (const delay of [1000, 1000, 1000, 2000, 4000, 8000, 16000, 30000]) {
    const count = sources.length;

    sources.at(-1).onerror();
    assert.equal(sseRecovering.value, true);
    assert.ok(sseRetryAt.value > 0);
    t.mock.timers.tick(delay - 1);
    assert.equal(sources.length, count);
    t.mock.timers.tick(1);
    assert.equal(sources.length, count + 1);
  }

  const old = sources.at(-1);

  old.onerror();
  reconnectSse();

  const current = sources.at(-1);
  const count = sources.length;

  // Открытый поток не боится чужого позднего error и получаса без событий.
  current.onopen();
  old.onerror();
  t.mock.timers.tick(30000);
  assert.equal(sources.length, count);
  current.handlers.get('hello')({ data: '{"boot":"fixture"}' });
  assert.equal(sseRecovering.value, false);
  assert.equal(sseRetryAt.value, 0);
  assert.deepEqual(events, ['hello']);
  setSseEnabled(false);
  reconnectSse();
  assert.equal(sources.length, count);
});

test('watchdog: подключение без заголовков заменяется по лимиту тем же путём, что и обрыв', (t) => {
  const sources = [];
  const errors = [];

  fakeTimers(t, sources);
  setSseLogSink((event, data) => errors.push({ event, data }));
  t.after(() => setSseLogSink(null));
  sseSubscribe(() => {});

  const stuck = sources.at(-1);

  // Тридцать секунд подключение висит без open и без error: раньше такой источник
  // навсегда оставался единственным, плашка «восстановление» не снималась, а кнопка была занята.
  t.mock.timers.tick(29500);
  assert.equal(sources.length, 1);
  assert.equal(stuck.closed, false);
  t.mock.timers.tick(500);
  assert.equal(stuck.closed, true);
  assert.equal(sources.length, 1);
  assert.equal(sseRecovering.value, true);
  assert.ok(sseRetryAt.value > 0);
  assert.deepEqual(errors.at(-1), {
    event: 'sse.error',
    data: {
      uptimeMs: 0,
      retries: 0,
      reason: 'connect-timeout',
    },
  });

  // Повтор идёт с той же паузой, что после обрыва, и снимается только открытием.
  t.mock.timers.tick(1000);
  assert.equal(sources.length, 2);
  assert.equal(sseRecovering.value, true);
  sources.at(-1).onopen();
  assert.equal(sseRecovering.value, false);
});

test('watchdog: открытый поток без heartbeat считается мёртвым, с heartbeat живёт', (t) => {
  const sources = [];
  const events = [];

  fakeTimers(t, sources);
  sseSubscribe((name) => events.push(name));

  const source = sources.at(-1);

  source.onopen();
  source.handlers.get('hello')({ data: '{"boot":"fixture"}' });
  source.handlers.get('heartbeat')({ data: '{"at":1}' });

  // Сервер шлёт heartbeat каждые 25 секунд: живой поток переживает любое время.
  for (let index = 0; index < 12; index += 1) {
    t.mock.timers.tick(25000);
    source.handlers.get('heartbeat')({ data: '{"at":1}' });
  }

  assert.equal(source.closed, false);
  assert.equal(sseRecovering.value, false);

  // heartbeat пропал: после 70 секунд молчания поток заменяется тем же путём, что и обрыв.
  t.mock.timers.tick(69500);
  assert.equal(source.closed, false);
  t.mock.timers.tick(5000);
  assert.equal(source.closed, true);
  assert.equal(sseRecovering.value, true);
  assert.ok(sseRetryAt.value > 0);

  // Служебное событие до подписчиков не доходит.
  assert.deepEqual(events, ['hello']);

  t.mock.timers.tick(1000);
  assert.equal(sources.length, 2);
  sources.at(-1).onopen();
  assert.equal(sseRecovering.value, false);
});
