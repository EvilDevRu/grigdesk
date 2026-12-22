// Изменение ленты должно разъезжаться по окнам вместе со свежей шапкой: получателю
// не нужен отдельный GET head, чтобы поправить строку списка или метку непрочитанного.
// Пишет только серверный автор (ChatHistoryWriter), поэтому проверяем его пути:
// точечный PATCH view-состояния, принятый ход и отмену задержанной рассылки.
import assert from 'node:assert/strict';
import test from 'node:test';

import { chatAppFixture, controlledExecutor, turnBody, waitFor } from './helpers/chat-turns.js';
import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';

const TEST_MODEL_REF = { provider: 'test-provider', model: 'test-model' };

const settle = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Создаёт пустую карточку и дожидается её рассылки. Следующее действие теста
 * должно наблюдать события только после завершения начальной публикации.
 */
async function seedChat(app, events, id, extra = {}) {
  const response = await app.inject({
    method: 'PATCH',
    url: `/api/chat/store/chat/${id}`,
    payload: { patch: { modelRef: { ...TEST_MODEL_REF }, ...extra } },
  });

  assert.equal(response.statusCode, 200, response.body);
  await waitFor(() => events.some((entry) => entry.event === 'chat-store' && entry.data.id === id));
}

test('BROADCAST-HEAD: PATCH шлёт chat-store со свежей шапкой, PUT истории больше нет', async (t) => {
  const { app, events } = await chatAppFixture(t);

  await seedChat(app, events, 'chat-b1', { title: 'Речь', unread: true });

  const created = events.filter((entry) => entry.event === 'chat-store');

  assert.equal(created.length, 1, 'создание рассылается один раз');
  assert.equal(created[0].data.id, 'chat-b1');
  assert.equal(created[0].data.head?.title, 'Речь', 'событие несёт шапку изменённого чата');
  events.length = 0;

  const patch = await app.inject({
    method: 'PATCH',
    url: '/api/chat/store/chat/chat-b1',
    payload: { patch: { title: 'Новое имя' }, origin: 'win-1' },
  });

  assert.equal(patch.statusCode, 200, patch.body);
  await waitFor(() => events.some((entry) => entry.event === 'chat-store'));

  const changed = events.filter((entry) => entry.event === 'chat-store');

  assert.equal(changed.length, 1, 'одна запись — одна рассылка');
  assert.equal(changed[0].data.head?.title, 'Новое имя', 'шапка в событии уже содержит правку');
  assert.equal(changed[0].data.version, changed[0].data.head?.version, 'версия события — версия ленты');

  const put = await app.inject({
    method: 'PUT',
    url: '/api/chat/store/chat',
    payload: { chat: {
      id: 'chat-b1',
      title: 'прошлое',
      messages: [],
      createdAt: 1
    } },
  });

  assert.equal(put.statusCode, 404, 'PUT истории удалён вместе с клиентским автором');
});

test('BROADCAST-POINT: запись и рассылка не зависят от обхода общего каталога', async (t) => {
  const { app, events } = await chatAppFixture(t);

  await seedChat(app, events, 'point-broadcast', { title: 'Адресная запись', unread: true });
  events.length = 0;
  await app.inject('/api/chat/store/list');
  t.mock.method(ChatHistoryStore.prototype, 'webHeads', async () => {
    throw new Error('Общий каталог занят');
  });

  const response = await app.inject({
    method: 'PATCH',
    url: '/api/chat/store/chat/point-broadcast',
    payload: { patch: { unread: false } },
  });

  assert.equal(response.statusCode, 200);
  await waitFor(() => events.some((entry) => entry.event === 'chat-store'));

  const event = events.find((entry) => entry.event === 'chat-store');

  assert.equal(event?.data.head?.title, 'Адресная запись');
  assert.equal(event?.data.head?.unread, false);
});

test('BROADCAST-THROTTLE: быстрый повтор отменяет задержанную первую шапку', async (t) => {
  const gate = Promise.withResolvers();
  const { app, events } = await chatAppFixture(t);

  t.after(() => gate.resolve());
  await seedChat(app, events, 'broadcast-throttle', { title: 'Прежнее название', unread: true });
  events.length = 0;

  const catalogHead = ChatHistoryStore.prototype.catalogHead;
  let held = 0;

  // Первую версию читают и SSE, и ответ PATCH. Держим обе шапки, чтобы проверка
  // ждала именно задержанной рассылки независимо от порядка файловых чтений.
  t.mock.method(ChatHistoryStore.prototype, 'catalogHead', async function (head) {
    if (head?.id === 'broadcast-throttle' && head.title === 'Название из первого окна' && head.unread) {
      held += 1;
      await gate.promise;
    }

    return catalogHead.call(this, head);
  });

  const first = app.inject({
    method: 'PATCH',
    url: '/api/chat/store/chat/broadcast-throttle',
    payload: { patch: { title: 'Название из первого окна' } },
  });

  await waitFor(() => held === 2, { what: 'шапки первого PATCH и его рассылки' });

  const second = await app.inject({
    method: 'PATCH',
    url: '/api/chat/store/chat/broadcast-throttle',
    payload: { patch: { unread: false } },
  });

  gate.resolve();
  assert.equal((await first).statusCode, 200);
  assert.equal(second.statusCode, 200);
  await settle();
  await settle();

  const changed = events.filter((entry) => entry.event === 'chat-store');

  assert.equal(changed.length, 1, 'поздняя первая шапка отменена');
  assert.equal(changed[0].data.head.title, 'Название из первого окна');
  assert.equal(changed[0].data.head.unread, false);
});

test('BROADCAST-TURN: принятый ход рассыпает chat-store, финал — раньше chat-done', async (t) => {
  const control = controlledExecutor();
  const { app, events } = await chatAppFixture(t, { executor: control.executor });

  await seedChat(app, events, 'broadcast-turn');
  events.length = 0;

  const started = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody('broadcast-turn', 'turn-broadcast-1', 'Проверь ленту'),
  });

  assert.equal(started.statusCode, 202, started.body);

  const [run] = await control.waitForRuns(1);

  await settle();

  assert.ok(events.some((entry) => entry.event === 'chat-store'),
    'реплика человека — уже серверная запись, окно узнаёт шапкой');
  events.length = 0;

  run.release('Ответ готов');
  await waitFor(() => events.some((entry) => entry.event === 'chat-done'), { what: 'конец хода' });

  const order = events.map((entry) => entry.event);

  assert.ok(order.includes('chat-store') && order.indexOf('chat-store') < order.indexOf('chat-done'),
    'финал durable до события конца: `chat-store` раньше `chat-done`');
});
