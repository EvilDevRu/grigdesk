import assert from 'node:assert/strict';
import test from 'node:test';

import { apiHarness, chatStoreFixture } from './helpers/chat-store.js';

function session(id, extra = {}) {
  return {
    id,
    taskId: null,
    title: id,
    model: 'test-model',
    modelRef: { provider: 'test-provider', model: 'test-model' },
    effort: '',
    mode: '',
    messages: [],
    sessionId: null,
    contextTokens: 0,
    draft: '',
    sending: false,
    compacting: false,
    steps: [],
    createdAt: 100,
    updatedAt: 200,
    ...extra,
  };
}

test('выбор архивного чата открывает его на месте, не восстанавливая', async () => {
  const opened = session('opened');
  const archived = session('archived', { closedAt: 300 });
  const chat = await chatStoreFixture({ sessions: [opened], archived: [archived] });
  const archivedInStore = chat.archived[0];

  chat.selectChat(archived.id);

  assert.equal(chat.activeId, archived.id);
  assert.equal(chat.active, archivedInStore, 'выбранный архивный чат доступен экрану разговора');
  assert.equal(chat.session(archived.id), archivedInStore);
  assert.deepEqual(chat.sessions, [opened], 'активные чаты не изменились от просмотра');
  assert.deepEqual(chat.archived, [archived], 'чат остался в архиве');
  assert.equal(archived.closedAt, 300, 'метка архивирования не снята');
});

test('новое сообщение достаёт выбранный чат из архива до приёма хода', async () => {
  const opened = session('opened');
  const archived = session('archived', { closedAt: 300 });
  const chat = await chatStoreFixture({ sessions: [opened], archived: [archived] });
  const archivedInStore = chat.archived[0];
  const calls = [];

  apiHarness.post = async (url, body) => {
    calls.push({ method: 'POST', url, body });

    return {
      accepted: true,
      turnId: body.turnId,
      state: 'started'
    };
  };
  chat.turnProtocol = 1;

  chat.selectChat(archived.id);
  const accepted = await chat.send(archived.id, 'Продолжаем');

  await new Promise((resolve) => setTimeout(resolve, 50));

  assert.equal(accepted, true);
  assert.equal(chat.archived.length, 0);
  assert.equal(chat.sessions.at(-1), archivedInStore, 'в активные перенесён исходный объект');
  assert.equal(chat.activeId, archived.id);
  assert.equal(archived.closedAt, undefined, 'возврат из архива снят вместе с PATCH');
  assert.equal(chat.sessions.at(-1).messages.at(-1).role, 'user');
  assert.ok(!calls.some((call) => call.method === 'PUT'), 'клиент не пишет историю');

  const run = calls.find((call) => call.method === 'POST' && call.url === '/api/chat');

  assert.ok(run, 'ход принят POST-ом с turnId');
  assert.match(run.body.turnId, /^t/);
  chat.$dispose();
});
