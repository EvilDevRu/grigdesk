import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { projectWebChatHead } from '../../shared/chat/chatListProjection.ts';
import { inspectHistory, migrateFixture } from './helpers/history.mts';
import { storagePaths } from '../../server/src/lib/chat/storage/paths.ts';
import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';
import { ChatHistoryWriter } from '../../server/src/lib/chat/historyWriter.ts';

/**
 * Проверяем обе проекции на одной истории с вложенными полями и Unicode.
 * Размер превышает порог экономного чтения даже без остальных сообщений.
 */
async function fixture(t) {
  const chatsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-large-'));
  const store = new ChatHistoryStore({ chatsDir });
  const writer = new ChatHistoryWriter({ store, usageIntervalMs: 0 });

  t.after(async () => {
    await writer.drain();
    await store.closeCatalog();
    await fs.rm(chatsDir, { recursive: true, force: true });
  });

  await store.prepareWeb();

  const { chat } = await store.saveOne({
    id: 'large',
    title: 'Большой чат',
    extra: { messages: ['вложенный массив'] },
    messages: [
      {
        role: 'user',
        text: 'Вопрос',
        delivery: 'sending',
      },
      { role: 'assistant', text: 'Ответ 🌍' },
      {
        role: 'assistant',
        kind: 'assistant-block',
        serverCanonical: true,
        steps: [{ text: '],"messages":[🚀'.repeat(540000) }],
      },
      { role: 'user', attachments: [{ name: 'файл' }] },
    ],
  });

  return {
    store,
    writer,
    chat,

  };
}

test('большой чат после записи отдаёт обе карточки без повторного чтения ленты', async (t) => {
  const { store, writer, chat } = await fixture(t);
  const original = (await store.request('stats')).reads;

  await store.webCatalog();
  assert.equal((await store.readHead(chat.id)).preview, 'Ты: вложение');
  assert.deepEqual((await store.request('stats')).reads, original);

  const saved = await writer.patchMeta(chat.id, { title: 'После записи' });
  const head = await writer.readHead(chat.id);

  assert.equal(head.title, 'После записи');
  assert.equal(head.version, saved.version);
  assert.equal(head.revision, saved.revision);
  assert.equal((await store.webCatalog())[0].version, saved.version);
  assert.deepEqual((await store.request('stats')).reads, original);
});

test('другой писатель меняет карточку и сохраняет ключ ответа без разбора шагов', async (t) => {
  const { store, chat } = await fixture(t);
  const other = new ChatHistoryStore({ chatsDir: store.dir });
  const writer = new ChatHistoryWriter({ store: other, usageIntervalMs: 0 });
  const before = (await store.request('stats')).reads;

  try {
    const saved = await writer.patchMeta(chat.id, { title: 'Замена' });
    const expected = projectWebChatHead({
      ...chat,
      title: 'Замена',
      revision: saved.revision,
      updatedAt: saved.at,
    }, saved.version);
    const head = await store.webHead(chat.id);

    assert.deepEqual(head, expected);
    assert.equal((await store.readHead(chat.id)).preview, 'Ты: вложение');
    assert.deepEqual((await store.request('stats')).reads, before);
  } finally {
    await other.closeCatalog();
  }
});

test('холодный каталог и поиск не теряют данные даже при последующей нормализации', async (t) => {
  const { store, chat } = await fixture(t);

  await store.closeCatalog();

  const reopened = new ChatHistoryStore({ chatsDir: store.dir });

  try {
    const [head] = await reopened.webCatalog();

    assert.equal(head.pendingDelivery, true);
    assert.equal(head.lastReply.text, 'Ответ 🌍');
    assert.equal((await reopened.searchWeb('ответ', false))[0].id, chat.id);
    assert.equal((await reopened.searchWeb('messages', false)).length, 0);
    assert.equal((await reopened.request('stats')).reads.steps, 0);
    await reopened.migrateSchema();

    const saved = await reopened.readOne(chat.id);

    assert.equal(saved.schema, chat.schema);
    assert.equal(saved.messages[2].steps[0].text === chat.messages[2].steps[0].text, true);
    assert.deepEqual(saved.messages[3].attachments, chat.messages[3].attachments);
    assert.deepEqual(saved.extra, chat.extra);
  } finally {
    await reopened.closeCatalog();
  }
});

test('обновление карточки на истории в сотни МиБ', {
  skip: process.env.GRIGDESK_TEST_LARGE_HISTORY !== '1',
}, async (t) => {
  const chatsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-large-load-'));
  const store = new ChatHistoryStore({ chatsDir });
  const writer = new ChatHistoryWriter({ store, usageIntervalMs: 0 });

  t.after(async () => {
    await writer.drain();
    await store.closeCatalog();
    await fs.rm(chatsDir, { recursive: true, force: true });
  });

  const month = path.join(chatsDir, '2026-09');
  const file = path.join(month, 'scale.json');
  const chat = { id: 'scale' };
  const payload = 'x'.repeat(1024 * 1024);

  await fs.mkdir(month);
  await fs.writeFile(file, '{"id":"scale","messages":[');

  for (let i = 0; i < 314; i++) {
    await fs.appendFile(file, (i ? ',' : '') + JSON.stringify({
      role: 'assistant',
      text: 'Ответ ' + i,
      steps: [{ text: payload }],
    }));
  }

  await fs.appendFile(file, ']}');
  await migrateFixture(chatsDir);

  const stat = await fs.stat(path.join(storagePaths(chatsDir).originals, '2026-09', 'scale.json'));

  assert.ok(stat.size >= 314 * 1024 * 1024);
  await store.prepareWeb();
  assert.equal((await store.webHead(chat.id)).lastReply.text, 'Ответ 313');

  const [saved] = await Promise.all([
    writer.patchMeta(chat.id, { title: 'После изменения' }),
    store.webCatalog(),
  ]);

  const head = await writer.readHead(chat.id);

  assert.equal(head.title, 'После изменения');
  assert.equal(head.version, saved.version);
  assert.equal(head.lastReply.text, 'Ответ 313');
  assert.equal((await store.request('stats')).reads.steps, 0);
});

/**
 * На холодном запуске даже редкие поля проекции должны быть готовы
 * без декодирования ленты или повторной индексации её шагов.
 */
async function coldHead(store) {
  await store.closeCatalog();

  const next = new ChatHistoryStore({ chatsDir: store.dir });

  try {
    const [head] = await next.webCatalog();

    assert.equal((await next.request('stats')).reads.messages, 0);

    return head;
  } finally {
    await next.closeCatalog();
  }
}

test('карточка после перезапуска сохраняет скорость', async (t) => {
  const { store, chat } = await fixture(t);

  await store.patchExecution(chat.id, () => ({ speed: 'fast' }));
  assert.equal((await coldHead(store)).speed, 'fast');
});

for (const [field, title] of [['autoTitle', 'Автотема'], ['manualTitle', 'Ручная тема']]) {
  test(`после перезапуска доступна карточка с ${field}`, async (t) => {
    const chatsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-title-cache-'));
    const store = new ChatHistoryStore({ chatsDir });

    t.after(async () => {
      await store.closeCatalog();
      await fs.rm(chatsDir, { recursive: true, force: true });
    });

    await store.prepareWeb();

    await store.saveOne({
      id: 'named',
      title: 'Заголовок',
      [field]: title,
      messages: [{ role: 'assistant', text: 'Первый ответ' }],
    });
    assert.equal((await coldHead(store))[field], title);
  });
}

test('правка метаданных сохраняет строки сообщений и исходные байты шагов', async (t) => {
  const { store, writer, chat } = await fixture(t);
  const rows = () => inspectHistory(store.dir, (db) => ({
    messages: db.all('SELECT * FROM messages ORDER BY pos'),
    steps: db.all('SELECT * FROM steps ORDER BY segment,pos'),
  }));
  const before = rows();
  const result = await writer.patchMeta(chat.id, { unread: false, title: 'Проверка' });
  const restored = await store.readOne(chat.id);

  assert.deepEqual(rows(), before);
  assert.equal(restored.title, 'Проверка');
  assert.equal(restored.revision, chat.revision + 1);
  assert.deepEqual(restored.messages, chat.messages);
  assert.deepEqual(restored.extra, chat.extra);

  await assert.rejects(writer.mutateChat(chat.id, () => ({ messages: [] }), {
    metadataOnly: true,
  }), /не может заменить сообщения/);
  assert.equal((await store.webHead(chat.id)).version, result.version);
});
