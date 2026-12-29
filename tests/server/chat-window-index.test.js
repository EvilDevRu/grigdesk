import assert from 'node:assert/strict';
import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';
import { ChatHistoryWriter } from '../../server/src/lib/chat/historyWriter.ts';
import { HistoryClient } from '../../server/src/lib/chat/storage/client.ts';
import test from 'node:test';

import { historyWindowCursor } from '../../server/src/lib/chat/historyWindow.ts';
import { sha256 } from '../../shared/node/hash.ts';
import { jsonRequest, listFixture, readChat, sampleChat, writeChat } from './helpers/chat-list.js';

const url = '/api/chat/store/chat/indexed?window=1';

/**
 * Размер истории превышает несколько страниц. Вложенное поле messages,
 * кавычки и многобайтные символы проверяют байтовый бюджет и отпечатки префиксов.
 */
function archive() {
  return sampleChat('indexed', {
    extra: { messages: ['вложение'] },
    messages: Array.from({ length: 130 }, (_, index) => ({
      role: 'assistant',
      text: 'Строка "],[" № ' + index + ' 🚀',
      steps: [{
        k: 'res',
        text: 'Ответ\n'.repeat(650),
      }],
    })),
  });
}

/**
 * Берём счётчики того же worker, что отвечает на HTTP-запросы.
 * Закрываем только ссылку проверяющего, даже при падении assertion.
 */
async function observe(fixture, job) {
  const store = new ChatHistoryStore({ chatsDir: fixture.config.chatsDir });

  try {
    return await job(store);
  } finally {
    await store.closeCatalog();
  }
}

function reads(fixture) {
  return observe(fixture, async (store) => (await store.request('stats')).reads);
}

test('холодное открытие, повтор и ранняя порция читают только запрошенные сообщения', async (t) => {
  const chat = archive();
  const fixture = await listFixture(t, [chat]);

  await jsonRequest(fixture.app, 'GET', '/api/chat/store/list?page=1');

  const source = await jsonRequest(fixture.app, 'GET', '/api/chat/store/head/indexed');
  const before = await reads(fixture);
  const latest = await jsonRequest(fixture.app, 'GET', url);
  const again = await jsonRequest(fixture.app, 'GET', url);
  const older = await jsonRequest(fixture.app, 'GET', url + '&limit=3&before=' + latest.window.before);

  assert.deepEqual(again, latest);
  assert.equal(older.window.end, latest.window.offset);
  assert.equal(older.chat.messages.length, 3);

  for (const page of [latest, older]) {
    const { offset, end } = page.window;

    assert.equal(page.version, source.head.version);
    assert.equal(page.window.baseHash, sha256(JSON.stringify(chat.messages)));
    assert.equal(page.window.prefixHash, sha256(JSON.stringify(chat.messages.slice(0, offset))));
    assert.equal(page.window.before, historyWindowCursor(chat, offset));
    assert.deepEqual(page.chat.messages, chat.messages.slice(offset, end));
  }

  const after = await reads(fixture);
  const requested = latest.chat.messages.length * 2 + older.chat.messages.length;

  assert.equal(after.messages - before.messages, requested);
  assert.equal(after.steps - before.steps, requested);
  assert.ok(after.bytes - before.bytes <= 3 * 256 * 1024);
});

test('замена с тем же размером и временем меняет старые шаги и отклоняет курсор', async (t) => {
  const chat = archive();
  const fixture = await listFixture(t, [chat]);
  const first = await jsonRequest(fixture.app, 'GET', url);
  const current = await readChat(fixture, chat);
  const original = Buffer.byteLength(JSON.stringify(current.messages));

  current.messages[0].steps[0].text = 'Право\n'.repeat(650);
  assert.equal(Buffer.byteLength(JSON.stringify(current.messages)), original);
  await writeChat(fixture, current);
  assert.equal((await readChat(fixture, chat)).updatedAt, current.updatedAt);

  await jsonRequest(fixture.app, 'GET', '/api/chat/store/head/indexed');

  const changed = await fixture.app.inject(url + '&before=' + first.window.before);

  assert.equal(changed.statusCode, 409);
  assert.equal(changed.json().error, 'chat_window_changed');

  const next = await jsonRequest(fixture.app, 'GET', url);

  assert.notEqual(next.version, first.version);
  assert.notEqual(next.window.baseHash, first.window.baseHash);

  await jsonRequest(fixture.app, 'DELETE', '/api/chat/store/chat/indexed');
  assert.equal((await fixture.app.inject(url)).statusCode, 404);
});

test('правка метаданных, добавление после курсора и очистка сохраняют правила окна', async (t) => {
  const chat = archive();
  const fixture = await listFixture(t, [chat]);
  const first = await jsonRequest(fixture.app, 'GET', url);
  const current = await readChat(fixture, chat);

  await observe(fixture, async (store) => {
    const writer = new ChatHistoryWriter({ store, usageIntervalMs: 0 });

    await writer.appendUser(chat.id, {
      role: 'user',
      turnId: 'continued-turn',
      sentAt: Date.now(),
      text: 'Продолжение',
    });
    await writer.patchMeta(chat.id, { title: 'Новое название' });
  });

  const earlier = await jsonRequest(fixture.app, 'GET', url + '&before=' + first.window.before);

  assert.equal(earlier.window.baseHash, first.window.baseHash);
  assert.equal(earlier.window.total, current.messages.length + 1);
  assert.equal(earlier.chat.title, 'Новое название');
  assert.equal(earlier.window.end, first.window.offset);

  await jsonRequest(fixture.app, 'POST', '/api/chat/store/chat/indexed/clear');

  const reset = await fixture.app.inject(url + '&before=' + first.window.before);

  assert.equal(reset.statusCode, 409);
  assert.equal(reset.json().error, 'chat_window_changed');
});

test('отметка прочтения обновляет шапку и сохраняет индекс для прокрутки', async (t) => {
  const chat = archive();

  chat.unread = true;

  const fixture = await listFixture(t, [chat]);

  await jsonRequest(fixture.app, 'GET', '/api/chat/store/list?page=1');

  const first = await jsonRequest(fixture.app, 'GET', url);
  const before = await reads(fixture);
  const saved = await jsonRequest(fixture.app, 'PATCH', '/api/chat/store/chat/indexed', {
    expectedRevision: first.chat.revision,
    patch: { unread: false },
  });

  assert.deepEqual(await reads(fixture), before);

  const earlier = await jsonRequest(fixture.app, 'GET', url + '&before=' + first.window.before);

  assert.equal(earlier.chat.unread, false);
  assert.equal(earlier.chat.revision, first.chat.revision + 1);
  assert.equal(earlier.window.baseHash, first.window.baseHash);
  assert.equal(earlier.version, saved.head.version);
  assert.equal((await reads(fixture)).messages - before.messages, earlier.chat.messages.length);
});

test('отказ RPC страницы не выдаёт частичную ленту, повтор видит целый снимок', async (t) => {
  const fixture = await listFixture(t, [archive()]);
  const first = await jsonRequest(fixture.app, 'GET', url);
  const call = HistoryClient.prototype.call;
  const failed = t.mock.method(HistoryClient.prototype, 'call', async function (name, input) {
    if (name === 'page') {
      throw new Error('Временный отказ');
    }

    return call.call(this, name, input);
  });

  const failure = await fixture.app.inject(url);

  assert.equal(failure.statusCode, 500);
  assert.equal(failure.json().chat, undefined);
  failed.mock.restore();
  assert.deepEqual(await jsonRequest(fixture.app, 'GET', url), first);
});

test('крупный ответ приходит целиком, тема старого чата берётся из первой реплики', async (t) => {
  const chat = archive();

  chat.title = 'Новый чат';
  chat.messages[0] = {
    role: 'user',
    text: 'Первая просьба',
  };
  chat.messages.at(-1).steps[0].text = 'Тест'.repeat(40000);

  const fixture = await listFixture(t, [chat]);

  await jsonRequest(fixture.app, 'GET', '/api/chat/store/list?page=1');

  const first = await jsonRequest(fixture.app, 'GET', url);
  const before = await reads(fixture);
  const second = await jsonRequest(fixture.app, 'GET', url);
  const older = await jsonRequest(fixture.app, 'GET', url + '&before=' + first.window.before);
  const invalid = await fixture.app.inject(url + '&before=invalid');

  assert.deepEqual(first.chat.messages, chat.messages.slice(-1));
  assert.deepEqual(second, first);
  assert.equal(first.chat.title, 'Первая просьба');
  assert.equal(older.chat.title, first.chat.title);
  assert.equal(older.window.end, chat.messages.length - 1);
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().error, 'bad_chat_cursor');
  assert.equal((await reads(fixture)).messages - before.messages, 1 + older.chat.messages.length);
});
