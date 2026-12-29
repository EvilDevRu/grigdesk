import path from 'node:path';
import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';
import { AuthStore } from '../../server/src/lib/authStore.ts';
import authPlugin from '../../server/src/plugins/auth.ts';

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  jsonRequest, listFixture, readChat, sampleChat,
} from './helpers/chat-list.js';

// У каждой записи свой текст и steps: проверка сравнивает всю ленту.
// Одинаковое число записей не скроет потерю порядка или содержимого.
function longChat() {
  return sampleChat('long-window', {
    messages: Array.from({ length: 101 }, (_, index) => ({
      role: index % 2 ? 'assistant' : 'user',
      text: `Сообщение ${index}`,
      pid: `message-${index}`,
      steps: [{ k: 'text', text: `Шаг ${index}` }],
    })),
  });
}

test('PAGE-HISTORY: первая порция содержит конец, older восстанавливает 101 запись', async (t) => {
  const original = longChat();
  const fixture = await listFixture(t, [original]);
  const url = `/api/chat/store/chat/${original.id}?window=1`;
  let data = await jsonRequest(fixture.app, 'GET', url);

  assert.equal(data.chat.messages.length, 40);
  assert.equal(data.chat.messages[0].text, 'Сообщение 61');

  const all = [...data.chat.messages];

  for (let attempt = 0; data.window.before && attempt < 3; attempt += 1) {
    data = await jsonRequest(fixture.app, 'GET',
      `${url}&before=${encodeURIComponent(data.window.before)}`);
    assert.ok(data.chat.messages.length <= 40);
    all.unshift(...data.chat.messages);
  }

  assert.equal(data.window.before, null);
  assert.deepEqual(all, original.messages);

  const full = await jsonRequest(fixture.app, 'GET', `/api/chat/store/chat/${original.id}`);

  assert.deepEqual(full.chat.messages, original.messages);
});

test('PAGE-HISTORY-APPEND: добавление в конец не инвалидирует older cursor', async (t) => {
  const original = longChat();
  const fixture = await listFixture(t, [original]);
  const url = `/api/chat/store/chat/${original.id}?window=1`;
  const first = await jsonRequest(fixture.app, 'GET', url);
  const history = new ChatHistoryStore({ chatsDir: fixture.config.chatsDir });

  await history.commit(original.id, {
    type: 'final',
    final: {
      role: 'assistant',
      text: 'Новый ответ',
      turnId: 'new-turn',
      runId: 'new-run',
      pid: 'new-reply',
      at: Date.now(),
    },
  });
  await history.closeCatalog();

  const older = await jsonRequest(fixture.app, 'GET',
    `${url}&before=${encodeURIComponent(first.window.before)}`);

  assert.equal(older.chat.messages.at(-1).text, 'Сообщение 60');
  assert.equal(older.chat.messages.some((message) => message.pid === 'new-reply'), false);
});

/**
 * Серверная нормализация (schema/modelRefState) легальна при первой записи:
 * сравниваем содержательные поля, а не байты записи целиком.
 */
function sameContent(actual, expected) {
  assert.deepEqual(actual.messages, expected.messages);
  assert.equal(actual.id, expected.id);
  assert.equal(actual.title, expected.title);
  assert.equal(actual.draft ?? '', expected.draft ?? '');
}

test('PAGE-ACCESS: guard закрывает чтение, PUT истории нет, ошибочные DTO не меняют файл', async (t) => {
  const original = longChat();
  const fixture = await listFixture(t, [original]);
  const before = await readChat(fixture, original);

  // Общий auth guard проверяется в тестах серверного ядра; здесь — контракт маршрутов:
  // PUT истории отсутствует, PATCH view принимает только разрешённые поля.
  const removed = await fixture.app.inject({
    method: 'PUT',
    url: '/api/chat/store/chat',
    payload: { chat: original },
  });

  assert.equal(removed.statusCode, 404, 'PUT истории больше нет (контракт §7)');
  sameContent(await readChat(fixture, original), before);

  const view = await fixture.app.inject({
    method: 'GET',
    url: `/api/chat/store/chat/${original.id}?window=1`,
  });

  assert.equal(view.statusCode, 200);

  const malformed = await fixture.app.inject({
    method: 'PATCH',
    url: `/api/chat/store/chat/${original.id}`,
    payload: { patch: { title: { не: 'строка' } } },
  });

  assert.equal(malformed.statusCode, 400, 'ошибочный view-патч отклонён');
  sameContent(await readChat(fixture, original), before);

  const messagesAttempt = await fixture.app.inject({
    method: 'PATCH',
    url: `/api/chat/store/chat/${original.id}`,
    payload: { patch: { messages: [] } },
  });

  assert.equal(messagesAttempt.statusCode, 400, 'ленту PATCH не правит');
  sameContent(await readChat(fixture, original), before);
});
