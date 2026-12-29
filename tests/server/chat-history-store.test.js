import { chatReplyKey, projectWebChatHead } from '../../shared/chat/chatListProjection.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ChatHistoryWriter } from '../../server/src/lib/chat/historyWriter.ts';
import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';

/**
 * Каждый тест закрывает соединение до удаления синтетических данных.
 * Проверяем адресные команды и опубликованные проекции той же базы.
 */
async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-history-'));
  const store = new ChatHistoryStore({ chatsDir: path.join(root, 'chats'), ...options });

  t.after(async () => {
    await store.closeCatalog();
    await fs.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
    });
  });

  return store;
}

test('ключ старого ответа совпадает с прежним для Unicode, свой id обходится без текста', () => {
  const text = 'обычный 🙂\ud800A\udc00 👩🏾‍💻\\끝';
  const identified = {
    pid: 'saved-reply',
    get text() {
      assert.fail('Устойчивый id определяет ключ без чтения текста.');
    },
  };

  assert.equal(chatReplyKey('chat', { text }, 7), 'chat:legacy:7:788972461');
  assert.equal(chatReplyKey('chat', identified, 7), 'chat:pid\u0000saved-reply');
});

test('chat history moves from active to archive before permanent removal', async (t) => {
  const store = await fixture(t);
  const chat = {
    id: 'chat-1',
    title: 'Важный разговор',
    messages: [{ role: 'user', text: 'Не потеряй меня' }],
    draft: 'черновик',
    unread: true,
    createdAt: Date.UTC(2026, 6, 29),
    updatedAt: Date.UTC(2026, 6, 29, 1),
  };

  await store.saveOne(chat, false);
  assert.deepEqual((await store.heads()).map(({ id, archived }) => [id, archived]), [['chat-1', false]]);

  await store.saveOne({ ...chat, closedAt: Date.UTC(2026, 6, 29, 2) }, true);
  assert.deepEqual((await store.heads()).map(({ id, archived }) => [id, archived]), [['chat-1', true]]);

  const archived = await store.readOne(chat.id);

  assert.equal(archived.draft, 'черновик');
  assert.equal(archived.unread, true);

  await store.saveOne(chat, false);
  assert.equal((await store.heads())[0].archived, false);

  const active = await store.readOne(chat.id);

  assert.equal(active.draft, 'черновик');
  assert.equal(active.unread, true);
  assert.deepEqual(active.messages, chat.messages);

  await store.saveOne({ ...chat, closedAt: Date.UTC(2026, 6, 29, 3) }, true);
  assert.equal(await store.remove(chat.id), true);
  assert.deepEqual(await store.heads(), []);
  assert.equal(await store.readOne(chat.id), null);
});

// Точечное чтение — то, чем окна досинхронизируются по SSE `chat-store`: тянут ровно
// изменившийся чат, а не всю историю.
test('readOne отдаёт один чат и молчит про несуществующий', async (t) => {
  const store = await fixture(t);
  const chat = {
    id: 'chat-2',
    title: 'Начат на планшете',
    messages: [{
      role: 'user', text: 'Привет с планшета', sentAt: Date.UTC(2026, 6, 30, 9, 15),
    }],
    createdAt: Date.UTC(2026, 6, 30),
    updatedAt: Date.UTC(2026, 6, 30),
  };

  assert.equal(await store.readOne('chat-2'), null);
  await store.saveOne(chat, false);

  const found = await store.readOne('chat-2');
  assert.equal(found.title, 'Начат на планшете');
  assert.equal(found.archived, false);
  assert.deepEqual(found.messages, chat.messages);

  await store.saveOne({ ...chat, closedAt: Date.UTC(2026, 6, 30, 1) }, true);
  assert.equal((await store.readOne('chat-2')).archived, true, 'архивность едет вместе с чатом');

  assert.equal(await store.readOne('chat-404'), null);
  assert.equal(await store.readOne(''), null);
});

test('список чатов учитывает запись во время сверки', { timeout: 5000 }, async (t) => {
  const store = await fixture(t);


  const createdAt = Date.UTC(2026, 6, 1);

  await store.saveOne({
    id: 'existing',
    messages: [],
    createdAt,
  });

  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const request = store.request.bind(store);
  let held = false;

  t.mock.method(store, 'request', async (name, input) => {
    const result = await request(name, input);

    if (name === 'heads' && !held) {
      held = true;
      entered.resolve();
      await release.promise;
    }

    return result;
  });

  const previous = store.heads();
  let current;

  try {
    await entered.promise;
    await store.saveOne({
      id: 'new',
      messages: [],
      createdAt: createdAt + 1,
    });
    current = store.heads();
  } finally {
    release.resolve();
  }

  assert.deepEqual((await previous).map((head) => head.id), ['existing']);
  assert.deepEqual((await current).map((head) => head.id), ['existing', 'new']);
});

test('peek читает один чат по id, не поднимая всю историю с диска', async (t) => {
  const store = await fixture(t);

  // Дата создания не влияет на адресное чтение.
  await store.saveOne({
    id: 'chat-old', title: 'Прошлый месяц', messages: [],
    createdAt: Date.UTC(2026, 5, 1), updatedAt: Date.UTC(2026, 5, 1),
  }, false);
  await store.saveOne({
    id: 'chat-new', title: 'Экспорт CSV', taskId: '4187', messages: [],
    createdAt: Date.UTC(2026, 7, 19), updatedAt: Date.UTC(2026, 7, 19),
  }, false);

  const found = await store.peek('chat-new');
  assert.equal(found.title, 'Экспорт CSV');
  assert.equal(found.taskId, '4187');
  assert.equal((await store.peek('chat-old')).title, 'Прошлый месяц', 'старые месяцы тоже находятся');
  assert.equal(await store.peek('chat-missing'), null);
  assert.equal(await store.peek(''), null);

  // id приходит из чужого канала (chatKey висящего спроса) — в путь его клеить нельзя.
  assert.equal(await store.peek('../../../etc/passwd'), null);
  assert.equal(await store.peek('chat/../../secret'), null);
});

test('точечные операции не читают ленты остальных чатов', async (t) => {
  const store = await fixture(t);
  const saved = await store.saveOne({
    id: 'target',
    messages: [{ role: 'user', text: 'Сохрани этот разговор' }],
    createdAt: Date.UTC(2026, 5, 1),
  });
  await store.saveOne({
    id: 'unrelated',
    messages: [{ role: 'assistant', text: 'Другая история'.repeat(1000) }],
    createdAt: Date.UTC(2026, 7, 1),
  });

  const before = (await store.request('stats')).reads;
  const current = await store.readOne('target');

  assert.deepEqual(current.messages, saved.chat.messages);
  assert.equal((await store.readHead('target')).archived, false);

  const readsAfterFirstHead = (await store.request('stats')).reads;

  assert.equal((await store.readHead('target')).id, 'target');
  assert.deepEqual((await store.request('stats')).reads, readsAfterFirstHead);

  const archived = await store.saveOne({ ...current, draft: 'Новый черновик' }, true);

  assert.equal(archived.chat.archived, true);
  assert.equal((await store.readHead('target')).archived, true);
  assert.equal((await store.readOne('target')).draft, 'Новый черновик');
  assert.equal(await store.remove('target'), true);
  assert.equal(await store.readHead('target'), null);
  assert.equal(await store.peek('target'), null);

  const after = (await store.request('stats')).reads;

  assert.ok(after.messages > before.messages);
  assert.ok(after.bytes - before.bytes < 4096);
});

test('устаревшая запись не перезаписывает свежий ответ другого окна', async (t) => {
  const store = await fixture(t);
  const first = await store.saveOne({
    id: 'target',
    messages: [{ role: 'user', text: 'Вопрос' }],
    createdAt: Date.UTC(2026, 5, 1),
    updatedAt: Date.UTC(2026, 5, 1),
  });
  const writer = new ChatHistoryWriter({ store, usageIntervalMs: 0 });
  const old = await store.readEntry('target');

  await writer.appendFinal('target', {
    role: 'assistant',
    turnId: 'turn-window',
    runId: 'run-window',
    text: 'Ответ из другого окна',
    at: Date.UTC(2026, 5, 2),
  });
  await assert.rejects(store.commit('target', {
    type: 'edit',
    base: old.version,
    patch: { draft: 'Устаревший текст' },
  }), { code: 'chat_changed' });
  await writer.patchMeta('target', { draft: 'Черновик' });

  const chat = await store.readOne('target');

  assert.equal(chat.revision, first.chat.revision + 2);
  assert.equal(chat.draft, 'Черновик');
  assert.equal(chat.messages.length, 2);
  assert.equal(chat.messages[1].text, 'Ответ из другого окна');
  assert.equal(await store.readOne('../../outside'), null);
});

test('heads немедленно отражает правки, не читая сообщения', async (t) => {
  const store = await fixture(t);
  const created = Date.UTC(2026, 9, 9);

  await store.saveOne({
    id: 'chat-live',
    title: 'Живой',
    model: 'test-model',
    modelRef: { provider: 'test', model: 'test-model' },
    taskId: '42',
    messages: [{ role: 'user', text: 'x'.repeat(4096) }],
    createdAt: created,
    updatedAt: created + 1,
  }, false);
  await store.saveOne({
    id: 'chat-old',
    title: 'Старый',
    messages: [{ role: 'user', text: 'архив' }],
    createdAt: created - 1,
    updatedAt: created,
  }, true);

  const companion = (await store.ensureByPurpose({ purpose: 'companion' })).chat;

  const before = (await store.request('stats')).reads;
  const first = await store.heads();

  assert.deepEqual(first.map((head) => head.id), ['chat-old', 'chat-live', companion.id]);
  assert.equal(first.every((head) => !('messages' in head)), true);
  assert.equal(first[0].archived, true);
  assert.equal(first[0].preview, 'Ты: архив');
  assert.equal(first[1].preview.length, 300);
  assert.equal(first[2].purpose, 'companion');
  assert.equal(first[2].logicalIdentity, companion.logicalIdentity);
  assert.deepEqual(
    {
      title: first[1].title,
      model: first[1].model,
      modelRef: first[1].modelRef,
      taskId: first[1].taskId,
      updatedAt: first[1].updatedAt,
    },
    {
      title: 'Живой',
      model: 'test-model',
      modelRef: { provider: 'test', model: 'test-model' },
      taskId: '42',
      updatedAt: created + 1,
    },
  );

  await store.heads();
  assert.deepEqual((await store.request('stats')).reads, before);

  const writer = new ChatHistoryWriter({ store, usageIntervalMs: 0 });

  await writer.patchMeta('chat-live', { title: 'Переименован' });

  const renamed = await store.heads();

  assert.deepEqual((await store.request('stats')).reads, before);
  assert.equal(renamed.find((head) => head.id === 'chat-live').title, 'Переименован');

  assert.equal(await store.remove('chat-old'), true);
  assert.deepEqual((await store.heads()).map((head) => head.id), ['chat-live', companion.id]);
});

for (const speed of ['fast', 'ultrafast']) {
  test(`SPEED-CAS: ${speed} пишется сервером и переживает архивацию`, async (t) => {
    const history = await fixture(t, {
      registryProvider: async () => ({ claude: [{ id: 'claude-test' }] }),
    });

    await history.saveOne({
      id: 'speed-cas',
      revision: 0,
      modelRef: { provider: 'claude', model: 'claude-test' },
      messages: [],
      speed,
    });

    assert.equal((await history.readOne('speed-cas')).speed, speed);

    const initial = await history.readOne('speed-cas');

    await history.saveOne({ ...initial, speed: 'standard' });
    assert.equal((await history.readOne('speed-cas')).speed, 'standard');

    const latest = await history.readOne('speed-cas');

    await history.saveOne({ ...latest, speed }, true);

    const archived = await history.readOne('speed-cas');

    assert.equal(archived.archived, true);
    assert.equal(archived.speed, speed);
  });
}

test('SPEED-INPUT: хранилище отказывает произвольной платной строке', async (t) => {
  const history = await fixture(t, {
    registryProvider: async () => ({ claude: [{ id: 'claude-test' }] }),
  });

  await assert.rejects(history.saveOne({
    id: 'invalid-speed',
    revision: 0,
    modelRef: { provider: 'claude', model: 'claude-test' },
    messages: [],
    speed: 'warp',
  }),
  (error) => error.code === 'bad_chat_speed' && error.statusCode === 400);
  assert.equal(await history.readOne('invalid-speed'), null);
});

test('SPEED-HEAD: лёгкая шапка сохраняет скорость и прежнее отсутствие', () => {
  assert.equal(projectWebChatHead({ id: 'a', speed: 'fast' }, 'v1').speed, 'fast');
  assert.equal(projectWebChatHead({ id: 'u', speed: 'ultrafast' }, 'v1').speed, 'ultrafast');
  assert.equal(Object.hasOwn(projectWebChatHead({ id: 'b' }, 'v1'), 'speed'), false);
  assert.equal(projectWebChatHead({ id: 'c', speed: null }, 'v1').speed, null);
});

test('метка прерывания в карточке относится только к последнему ходу', () => {
  const cut = {
    role: 'assistant',
    stopped: true,
    interruptedBy: 'server_shutdown',
  };
  const chat = {
    id: 'test',
    messages: [cut],
    draft: 'Черновик',
  };

  assert.equal(projectWebChatHead(chat, 'a').interrupted, true);
  assert.equal(projectWebChatHead(chat, 'a').previewSource, 'Черновик');
  chat.messages.push({ role: 'user', text: 'Продолжай' });
  assert.equal(projectWebChatHead(chat, 'b').interrupted, undefined);
  chat.messages.push({ role: 'error', stopped: true });
  assert.equal(projectWebChatHead(chat, 'c').interrupted, undefined);
});
