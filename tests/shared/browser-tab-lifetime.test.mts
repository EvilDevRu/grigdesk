import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';

import { createBrowserTabs } from '../../server/src/lib/browser/browserTabs.ts';

const FIVE_MINUTES = 300_000;
/**
 * Настоящий реестр использует управляемые часы и заглушки страниц.
 * Уничтожение проверяется отдельно от публичного списка, без ожидания реальных минут.
 */
function fixture(t: TestContext, changed?: (id: string, event: 'revoked' | 'closed') => void) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });

  let serial = 0;
  let navigation: Promise<void> | null = null;
  const destroyed: string[] = [];
  const tabs = createBrowserTabs({
    changed,
    id: () => `tab-${++serial}`,
    create: (id) => ({
      navigate: async () => {
        await navigation;
      },
      destroy: () => {
        destroyed.push(id);
      },
    }),
  });

  t.after(() => tabs.dispose());

  return {
    tabs,
    destroyed,
    navigation: (pending: Promise<void>) => {
      navigation = pending;
    },
  };
}

test('Реестр сообщает только о закрытии и потере прав на конкретную вкладку', async (t) => {
  const events: string[] = [];
  const { tabs } = fixture(t, (id, event) => events.push(`${event}:${id}`));
  const first = await tabs.open('https://fixture.test/one', 'owner');
  const second = await tabs.open('https://fixture.test/two', 'owner');
  const release = tabs.use(first.id, true);

  assert.equal(tabs.get(first.id).agentWorking, true);
  tabs.observe(first.id);
  tabs.navigated(first.id, 'https://fixture.test/three');
  release();
  assert.equal(tabs.get(first.id).agentWorking, false);
  assert.deepEqual(events, []);

  tabs.pause(first.id);
  tabs.grant(first.id);
  tabs.navigated(second.id, 'https://other.test/');
  tabs.close(second.id);
  t.mock.timers.tick(FIVE_MINUTES);
  assert.deepEqual(events, ['revoked:tab-1', 'revoked:tab-2', 'closed:tab-2', 'closed:tab-1']);
});

test('Таймер действует и для чата на паузе, и для уже переданной вкладки', async (t) => {
  const { tabs, destroyed } = fixture(t);
  const paused = await tabs.open('https://fixture.test/human', 'owner-a', { manual: true });
  const granted = await tabs.open('https://fixture.test/granted', 'owner-a', { manual: true });
  const agent = await tabs.open('https://fixture.test/agent', 'owner-a');
  const other = await tabs.open(agent.url, 'owner-b');

  tabs.grant(granted.id);
  t.mock.timers.tick(FIVE_MINUTES - 1);
  assert.equal(tabs.list().length, 4);
  t.mock.timers.tick(1);
  assert.deepEqual(tabs.list(), []);
  assert.deepEqual(destroyed, [paused.id, granted.id, agent.id, other.id]);
});

test('Один таймер учитывает перенос ближайшего срока и закрывает вкладки по очереди', async (t) => {
  const { tabs, destroyed } = fixture(t);
  const timers = t.mock.method(globalThis, 'setTimeout');
  const first = await tabs.open('https://fixture.test/first', 'owner-a');

  t.mock.timers.tick(100);

  const second = await tabs.open('https://fixture.test/second', 'owner-b');

  t.mock.timers.tick(100);

  const release = tabs.use(first.id, true);

  tabs.observe(first.id);
  release();
  assert.equal(timers.mock.callCount(), 1, 'обращение к странице не перевзводит общий таймер');

  t.mock.timers.tick(FIVE_MINUTES - 200);
  assert.deepEqual(destroyed, []);
  t.mock.timers.tick(100);
  assert.deepEqual(destroyed, [second.id]);
  t.mock.timers.tick(99);
  assert.deepEqual(destroyed, [second.id]);
  t.mock.timers.tick(1);
  assert.deepEqual(destroyed, [second.id, first.id]);
});

test('Повторный open обновляет срок, фоновые события и чтение списка его не продлевают', async (t) => {
  const { tabs } = fixture(t);
  const tab = await tabs.open('https://fixture.test/', 'owner-a');

  t.mock.timers.tick(240_000);
  assert.equal((await tabs.open(tab.url, tab.owner)).id, tab.id);
  t.mock.timers.tick(240_000);
  tabs.navigated(tab.id, tab.url);
  tabs.list();
  assert.equal(tabs.list().length, 1);
  t.mock.timers.tick(60_000);
  assert.deepEqual(tabs.list(), []);
});

test('Незавершённая команда удерживает вкладку и начинает новый срок после освобождения', async (t) => {
  const { tabs } = fixture(t);
  const tab = await tabs.open('https://fixture.test/', 'owner-a');

  t.mock.timers.tick(240_000);

  const release = tabs.use(tab.id);

  t.mock.timers.tick(FIVE_MINUTES);
  assert.equal(tabs.list().length, 1);
  release();
  release();
  t.mock.timers.tick(FIVE_MINUTES - 1);
  assert.equal(tabs.list().length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(tabs.list(), []);
});

test('Пауза и смена источника снимают право ввода до ручного продолжения', async (t) => {
  const { tabs } = fixture(t);
  const tab = await tabs.open('https://fixture.test/', 'owner-a');

  assert.ok(tabs.allowed(tab.id, tab.owner, tab.grantEpoch));
  assert.ok(!tabs.allowed(tab.id, 'owner-b', tab.grantEpoch));
  tabs.pause(tab.id);
  assert.ok(!tabs.allowed(tab.id, tab.owner, tab.grantEpoch));
  await assert.rejects(tabs.open(tab.url, tab.owner), /access_revoked/u);

  const epoch = tabs.grant(tab.id);

  assert.ok(tabs.allowed(tab.id, tab.owner, epoch));
  assert.ok(!tabs.allowed(tab.id, tab.owner, tab.grantEpoch));
  tabs.navigated(tab.id, 'https://other.test/');
  assert.equal(tabs.get(tab.id).paused, true);
  assert.ok(!tabs.allowed(tab.id, tab.owner, epoch));
  await assert.rejects(tabs.open('https://other.test/', tab.owner), /access_revoked/u);
  t.mock.timers.tick(FIVE_MINUTES);
  assert.deepEqual(tabs.list(), []);
});

test('Незавершённое открытие не очищается до завершения navigate', async (t) => {
  const f = fixture(t);
  let finish = () => {};

  f.navigation(new Promise<void>((resolve) => {
    finish = resolve;
  }));

  const pending = f.tabs.open('https://fixture.test/', 'owner-a');
  const release = f.tabs.use(f.tabs.list()[0]!.id);

  t.mock.timers.tick(FIVE_MINUTES * 2);
  assert.equal(f.tabs.list().length, 1);
  finish();

  const tab = await pending;

  assert.equal(f.tabs.get(tab.id).loading, false);
  t.mock.timers.tick(FIVE_MINUTES);
  assert.equal(f.tabs.list().length, 1);
  release();
  t.mock.timers.tick(FIVE_MINUTES - 1);
  assert.equal(f.tabs.list().length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(f.tabs.list(), []);
});

test('Закрытие и dispose снимают таймеры, повторное использование реестра создаёт новые', async (t) => {
  const { tabs, destroyed } = fixture(t);
  const tab = await tabs.open('https://fixture.test/', 'owner-a');
  const release = tabs.use(tab.id);

  tabs.close(tab.id);
  release();
  await tabs.open('https://fixture.test/second', 'owner-b');
  tabs.dispose();
  t.mock.timers.tick(FIVE_MINUTES);
  assert.equal(destroyed.length, 2);
  await tabs.open('https://fixture.test/third', 'owner-a');
  t.mock.timers.tick(FIVE_MINUTES);
  assert.equal(destroyed.length, 3);
  assert.deepEqual(tabs.list(), []);
});
