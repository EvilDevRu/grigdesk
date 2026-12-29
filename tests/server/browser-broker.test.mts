import assert from 'node:assert/strict';
import test from 'node:test';

import { createBrowserBroker } from '../../server/src/lib/browser/browserBroker.ts';

const permit = { grantEpoch: 1, authorize: async () => true };

// Барьер разделяет передачу команды движку и получение результата.
// Тест управляет моментом завершения без пауз по реальному времени.
function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });

  return { promise, resolve };
}

test('Право владельца проверяется до ввода и после ответа', async () => {
  let allowed = true;
  const current = { grantEpoch: 0, authorize: async () => allowed };
  let calls = 0;
  const broker = createBrowserBroker(async () => {
    calls += 1;
    allowed = false;

    return { secret: true };
  });

  const invoke = () => broker.invoke('one', { action: 'list' }, current);

  await assert.rejects(invoke(), /browser_access_denied/u);
  await assert.rejects(invoke(), /browser_access_denied/u);
  assert.equal(calls, 1);
  broker.close();
  allowed = true;
  await assert.rejects(invoke(), /browser_unavailable/u);
});

test('Зависшая вкладка не удерживает соседнюю, переполнение и отмена не повторяют ввод', async () => {
  const held = barrier();
  const calls: string[] = [];

  const broker = createBrowserBroker(async (_owner, command) => {
    calls.push(command.tabId!);

    if (command.tabId === 'first') {
      await held.promise;
    }

    return command.tabId;
  });

  const controller = new AbortController();
  const input = { action: 'snapshot', tabId: 'first' };
  const first = broker.invoke('owner', input, permit);

  assert.equal(await broker.invoke('owner', { ...input, tabId: 'second' }, permit), 'second');

  const pending = Array.from({ length: 31 }, () => {
    const next = broker.invoke('owner', input, { ...permit, signal: controller.signal });

    return assert.rejects(next, /browser_cancelled/u);
  });

  await assert.rejects(broker.invoke('owner', input, permit), /browser_queue_full/u);
  controller.abort();
  await Promise.all(pending);
  held.resolve();
  assert.equal(await first, 'first');
  assert.deepEqual(calls, ['first', 'second']);
  broker.close();
});

test('У ожидающей команды и уже переданного действия разные исходы по общему таймеру', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });

  const held = barrier();
  const started = barrier();
  const input = { action: 'console', tabId: 'first' };

  const broker = createBrowserBroker(async () => {
    started.resolve();
    await held.promise;
  });

  const first = assert.rejects(broker.invoke('owner', input, permit), /outcome_unknown/u);
  const next = assert.rejects(broker.invoke('owner', input, permit), /browser_timeout/u);

  await started.promise;
  t.mock.timers.tick(15000);
  await Promise.all([first, next]);
  held.resolve();
  broker.close();
});
