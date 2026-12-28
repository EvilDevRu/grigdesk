import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { projectWebChatHead } from '../../shared/chat/chatListProjection.ts';
import { sha256 } from '../../shared/node/hash.ts';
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
    store.closeCatalog();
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
    file: store.fileOf(chat),
  };
}

test('большой чат после записи отдаёт обе карточки без повторного чтения ленты', async (t) => {
  const { store, writer, chat, file } = await fixture(t);
  const readFile = fs.readFile;
  let reads = 0;

  t.mock.method(fs, 'readFile', async (target, ...args) => {
    if (target === file) {
      reads += 1;
    }

    return readFile(target, ...args);
  });

  await store.webCatalog();
  assert.equal((await store.readHead(chat.id)).preview, 'Ты: вложение');
  assert.equal(reads, 0);

  const saved = await writer.patchMeta(chat.id, { title: 'После записи' });
  const before = reads;
  const head = await writer.readHead(chat.id);

  assert.equal(head.title, 'После записи');
  assert.equal(head.version, saved.version);
  assert.equal(head.revision, saved.revision);
  assert.equal((await store.webCatalog())[0].version, saved.version);
  assert.equal(reads, before);
});

test('внешняя замена большой истории сохраняет ключ ответа и не разбирает весь JSON', async (t) => {
  const { store, chat, file } = await fixture(t);
  const json = JSON.stringify({ ...chat, title: 'Замена' }, null, 2);

  await fs.writeFile(file + '.new', json);
  await fs.rename(file + '.new', file);

  const parse = JSON.parse;
  let largest = 0;

  t.mock.method(JSON, 'parse', (text, ...params) => {
    largest = Math.max(largest, text.length);

    return parse(text, ...params);
  });

  const head = await store.webHead(chat.id);

  assert.deepEqual(head, projectWebChatHead({ ...chat, title: 'Замена' }, sha256(json)));
  assert.equal((await store.readHead(chat.id)).preview, 'Ты: вложение');
  assert.ok(largest < 1024 * 1024, 'разбор всей истории');
});

test('холодный каталог и поиск не теряют данные даже при последующей миграции', async (t) => {
  const { store, file, chat } = await fixture(t);
  const reopened = new ChatHistoryStore({ chatsDir: store.dir });

  t.after(() => reopened.closeCatalog());

  const [head] = await reopened.webCatalog();

  assert.equal(head.pendingDelivery, true);
  assert.equal(head.lastReply.text, 'Ответ 🌍');
  assert.equal((await reopened.searchWeb('ответ', false))[0].id, chat.id);
  assert.equal((await reopened.searchWeb('messages', false)).length, 0);

  const legacy = { ...chat, schema: 0 };

  await fs.writeFile(file, JSON.stringify(legacy));

  const migrated = new ChatHistoryStore({ chatsDir: store.dir });

  t.after(() => migrated.closeCatalog());
  await migrated.prepareWeb();

  const saved = await migrated.readOne(chat.id);

  assert.equal(saved.schema, chat.schema);
  assert.equal(saved.messages[2].steps[0].text === chat.messages[2].steps[0].text, true);
  assert.deepEqual(saved.messages[3].attachments, chat.messages[3].attachments);
  assert.deepEqual(saved.extra, chat.extra);
});

test('обновление карточки на истории в сотни МиБ', {
  skip: process.env.GRIGDESK_TEST_LARGE_HISTORY !== '1',
}, async (t) => {
  const chatsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-large-load-'));
  const store = new ChatHistoryStore({ chatsDir });
  const writer = new ChatHistoryWriter({ store, usageIntervalMs: 0 });

  t.after(async () => {
    await writer.drain();
    store.closeCatalog();
    await fs.rm(chatsDir, { recursive: true, force: true });
  });

  await store.prepareWeb();

  const payload = 'x'.repeat(1024 * 1024);
  const { chat } = await store.saveOne({
    id: 'scale',
    title: 'Проверка памяти',
    messages: Array.from({ length: 314 }, (_, i) => ({
      role: 'assistant',
      text: 'Ответ ' + i,
      steps: [{ text: payload }],
    })),
  });

  const file = store.fileOf(chat);
  const stat = await fs.stat(file);

  assert.ok(stat.size >= 314 * 1024 * 1024);
  await fs.utimes(file, stat.atime, new Date(stat.mtimeMs + 1000));
  assert.equal((await store.webHead(chat.id)).lastReply.text, 'Ответ 313');

  const [saved] = await Promise.all([
    writer.patchMeta(chat.id, { title: 'После изменения' }),
    store.webCatalog(),
  ]);

  const head = await writer.readHead(chat.id);

  assert.equal(head.title, 'После изменения');
  assert.equal(head.version, saved.version);
  assert.equal(head.lastReply.text, 'Ответ 313');
});

test('при перезапуске карточка со скоростью не сбрасывает кэш каталога', async (t) => {
  const { store, file, chat } = await fixture(t);

  await store.patchExecution(chat.id, () => ({ speed: 'fast' }));
  await store.webCatalog();

  const reads = t.mock.method(fs, 'readFile');
  const reopened = new ChatHistoryStore({ chatsDir: store.dir });

  t.after(() => reopened.closeCatalog());

  const [head] = await reopened.webCatalog();

  assert.equal(head.speed, 'fast');
  assert.equal(reads.mock.calls.some((call) => call.arguments[0] === file), false);
});

for (const [field, title] of [['autoTitle', 'Автотема'], ['manualTitle', 'Ручная тема']]) {
  test(`при перезапуске карточка с ${field} не сбрасывает кэш каталога`, async (t) => {
    const chatsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-title-cache-'));
    const store = new ChatHistoryStore({ chatsDir });

    t.after(async () => {
      store.closeCatalog();
      await fs.rm(chatsDir, { recursive: true, force: true });
    });

    await store.prepareWeb();

    const { chat } = await store.saveOne({
      id: 'named',
      title: 'Заголовок',
      [field]: title,
      messages: [{ role: 'assistant', text: 'Первый ответ' }],
    });
    const file = store.fileOf(chat);

    await store.webCatalog();

    const reads = t.mock.method(fs, 'readFile');
    const reopened = new ChatHistoryStore({ chatsDir });

    t.after(() => reopened.closeCatalog());

    const [head] = await reopened.webCatalog();

    assert.equal(head[field], title);
    assert.equal(reads.mock.calls.some((call) => call.arguments[0] === file), false);
  });
}

test('правка метаданных сохраняет исходный массив без полного разбора и потери шагов', async (t) => {
  const { writer, file, chat } = await fixture(t);
  const pretty = JSON.stringify(chat, null, 2);
  const start = pretty.indexOf('"messages": [\n    {');
  const end = pretty.indexOf('\n  ]', start) + 4;

  assert.ok(start > 0 && end > start);
  await fs.writeFile(file, pretty);

  const parse = JSON.parse;
  let largest = 0;
  const mock = t.mock.method(JSON, 'parse', (source, ...args) => {
    largest = Math.max(largest, source.length);

    return parse(source, ...args);
  });
  const result = await writer.patchMeta(chat.id, { unread: false, title: 'Проверка' });

  mock.mock.restore();
  assert.ok(largest < 1024 * 1024);

  const saved = await fs.readFile(file, 'utf8');
  const restored = JSON.parse(saved);

  assert.ok(saved.includes(pretty.slice(pretty.indexOf('[', start), end)));
  assert.equal(sha256(saved), result.version);
  assert.equal(restored.title, 'Проверка');
  assert.equal(restored.revision, chat.revision + 1);
  assert.deepEqual(restored.messages, chat.messages);
  assert.deepEqual(restored.extra, chat.extra);

  await assert.rejects(writer.mutateChat(chat.id, () => ({ messages: [] }), {
    metadataOnly: true,
  }), /не может заменить сообщения/);
  assert.equal(sha256(await fs.readFile(file)), result.version);
});
