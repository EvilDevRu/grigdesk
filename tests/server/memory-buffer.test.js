// Проверки общего накопителя MemoryBuffer (контракт серверной истории, §4 и §12):
// накопление без записи, барьер flush, сериализация одного ключа, фоновый таймер,
// drain, лимит памяти с вытеснением, лог crash-потери и dispose.
import assert from 'node:assert/strict';
import test from 'node:test';

import { MemoryBuffer, MemoryDisposedError } from '../../server/src/lib/memoryBuffer.ts';

/** Аккумулятор-счётчик: merge обязан возвращать новый объект, а не мутировать снимок. */
function counters() {
  return {
    merge: (acc, delta) => ({ n: (acc?.n || 0) + delta.n }),
  };
}

async function wait(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Отдать микрозадачам очереди сброса шанс начаться без привязки к таймерам. */
async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
}

test('add накапливает в памяти без persist; flush — барьер сброса на диск', async () => {
  const written = [];
  const buffer = new MemoryBuffer({
    persist: async (key, value) => {
      await wait(5);
      written.push([key, value]);
    },
    merge: counters().merge,
    intervalMs: 0,
  });

  buffer.add('a', { n: 1 });
  buffer.add('a', { n: 2 });
  assert.deepEqual(written, [], 'add не трогает диск');

  await buffer.flush('a');
  assert.deepEqual(written, [['a', { n: 3 }]], 'flush сливает всю сумму тиков одним снимком');

  // После сброса накопление начинается заново: повторный flush пишет только новые тики.
  buffer.add('a', { n: 4 });
  await buffer.flush('a');
  assert.deepEqual(written[1], ['a', { n: 4 }]);
  buffer.dispose();
});

test('снимок на момент flush неизменяем: поздние add не попадают в пишущийся сброс', async () => {
  const held = [];
  const buffer = new MemoryBuffer({
    persist: (key, value) => new Promise((resolve) => {
      held.push({
        key,
        value,
        resolve
      });
    }),
    merge: counters().merge,
    intervalMs: 0,
  });

  buffer.add('a', { n: 1 });

  const flushed = buffer.flush('a');

  await settle();
  assert.equal(held.length, 1);

  // Снимок уже изъят из накопления: поздний add собирается в следующий сброс.
  buffer.add('a', { n: 10 });

  assert.deepEqual(held[0].value, { n: 1 }, 'в сброс ушёл только снимок на момент вызова');

  held[0].resolve();
  await flushed;

  const secondFlush = buffer.flush('a');

  await settle();
  assert.deepEqual(held[1].value, { n: 10 });
  held[1].resolve();
  await secondFlush;
  buffer.dispose();
});

test('два flush одного ключа не переплетаются: очередь сохраняет порядок снимков', async () => {
  const order = [];
  const gates = [];
  const buffer = new MemoryBuffer({
    persist: (key, value) => new Promise((resolve) => {
      order.push(value.n);
      gates.push(resolve);
    }),
    merge: counters().merge,
    intervalMs: 0,
  });

  buffer.add('a', { n: 1 });

  const first = buffer.flush('a');

  await settle();
  buffer.add('a', { n: 2 });

  const second = buffer.flush('a');

  assert.deepEqual(order, [1], 'второй сброс ждёт окончания первого');

  gates[0]();
  await first;
  await settle();
  assert.deepEqual(order, [1, 2], 'после освобождения второй снимок уходит тем же ключом');

  gates[1]();
  await second;
  buffer.dispose();
});

test('фоновый таймер сбрасывает накопленное без явного flush', async () => {
  const written = [];
  const buffer = new MemoryBuffer({
    persist: async (key, value) => {
      written.push([key, value.n]);
    },
    merge: counters().merge,
    intervalMs: 10,
  });

  buffer.add('a', { n: 1 });
  await wait(80);
  assert.deepEqual(written, [['a', 1]], 'таймер слил тик в фоне');
  buffer.dispose();
});

test('drain сбрасывает все ключи; dispose останавливает таймер и дальнейшее накопление', async () => {
  const written = new Map();
  const buffer = new MemoryBuffer({
    persist: async (key, value) => {
      written.set(key, (written.get(key) || 0) + value.n);
    },
    merge: counters().merge,
    intervalMs: 5,
  });

  buffer.add('a', { n: 1 });
  buffer.add('b', { n: 2 });
  await buffer.drain();
  assert.deepEqual([...written], [['a', 1], ['b', 2]], 'drain пишет все ключи');

  buffer.dispose();
  buffer.add('c', { n: 8 });
  await wait(30);
  assert.equal(written.has('c'), false, 'после dispose накопление не идёт');
  await assert.rejects(() => buffer.flush('a'), MemoryDisposedError);
});

test('maxKeys вытесняет старейший ключ немедленным сбросом, а не бесконечным ростом', async () => {
  const written = [];
  const buffer = new MemoryBuffer({
    persist: async (key, value) => {
      written.push([key, value.n]);
    },
    merge: counters().merge,
    intervalMs: 0,
    maxKeys: 2,
  });

  buffer.add('a', { n: 1 });
  buffer.add('b', { n: 2 });
  buffer.add('c', { n: 3 });
  await buffer.flush('c');
  assert.deepEqual(written[0], ['a', 1], 'при переполнении слит старейший ключ');
  buffer.dispose();
});

test('отказ persist возвращает снимок в накопление и зовёт onCrashLoss', async () => {
  const lost = [];
  let fail = true;
  const written = [];
  const buffer = new MemoryBuffer({
    persist: async (key, value) => {
      if (fail) {
        throw new Error('диск недоступен');
      }

      written.push([key, value.n]);
    },
    merge: counters().merge,
    intervalMs: 0,
    onCrashLoss: (keys) => lost.push(...keys),
  });

  buffer.add('a', { n: 1 });
  await buffer.flush('a');
  assert.deepEqual(written, [], 'неудачный сброс ничего не пишет');
  assert.deepEqual(lost, ['a'], 'отказ зафиксирован как возможная потеря');

  fail = false;
  buffer.add('a', { n: 2 });
  await buffer.flush('a');
  assert.deepEqual(written, [['a', 3]], 'неудачный снимок повторен вместе со свежими тиками');
  buffer.dispose();
});
