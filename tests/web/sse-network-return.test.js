import assert from 'node:assert/strict';
import test from 'node:test';

// Модуль подписывается на `online` окна при загрузке: окно должно существовать до импорта.
globalThis.window = new EventTarget();

const {
  resetSseForTests, sseRecovering, sseSubscribe,
} = await import('../../web/src/composables/useSse.ts');

test('возврат сети пропускает паузу повтора SSE, не трогая живой поток', (t) => {
  const original = globalThis.EventSource;
  const sources = [];

  globalThis.EventSource = class {
    handlers = new Map();

    constructor() {
      sources.push(this);
    }

    addEventListener(name, callback) {
      this.handlers.set(name, callback);
    }

    close() {}
  };
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.after(() => {
    resetSseForTests();
    globalThis.EventSource = original;
    delete globalThis.window;
  });
  sseSubscribe(() => {});

  const first = sources.at(-1);

  first.onerror();
  assert.equal(sseRecovering.value, true);

  // Сеть вернулась до истечения паузы повтора: поток открывается сразу, без второго источника.
  window.dispatchEvent(new Event('online'));
  assert.equal(sources.length, 2);

  const current = sources.at(-1);

  current.onopen();

  // Живой поток событием не перевоздаётся.
  window.dispatchEvent(new Event('online'));
  assert.equal(sources.length, 2);
  t.mock.timers.tick(25000);
  current.handlers.get('heartbeat')({ data: '{"at":1}' });
  t.mock.timers.tick(25000);
  current.handlers.get('heartbeat')({ data: '{"at":1}' });
  window.dispatchEvent(new Event('online'));
  assert.equal(sources.length, 2);
});
