import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';
import { ChatHistoryWriter } from '../../server/src/lib/chat/historyWriter.ts';
import { migrateFixture } from './helpers/history.mts';

/**
 * Вход пропускаем через JSON.stringify прежнего писателя. Сравнение
 * ведём с байтами сообщений на диске после импорта, включая порядок ключей.
 */
async function setup(t, messages) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'history-serialization-'));
  const month = path.join(root, '2026-01');
  const store = new ChatHistoryStore({ chatsDir: root });

  t.after(async () => {
    await store.closeCatalog();
    await fs.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
    });
  });

  await fs.mkdir(month);
  await fs.writeFile(path.join(month, 'sample.json'), JSON.stringify({ id: 'sample', messages }));
  await migrateFixture(root);
  await store.prepareWeb();

  return store;
}

/**
 * Временный HTTP-снимок в тесте конечного размера читаем независимо.
 * Сопоставляем счётчик именно с байтами, включая многобайтные символы.
 */
async function contents(page) {
  const { file, size } = page.spool;
  const bytes = await fs.readFile(file);

  assert.equal(bytes.length, size);
  await fs.unlink(file);

  return bytes.toString('utf8');
}

test('порционный JSON сохраняет байты, порядок ключей, пропуски и поля v1', async (t) => {
  const contextual = { toJSON: (key) => `ключ:${key}` };
  const messages = [{
    role: 'assistant',
    text: 'Кавычки " и перенос\n🌍'.repeat(35000),
    steps: [{ text: 'Сохранённый шаг', numbers: [NaN, Infinity, -0] }],
    optional: undefined,
    properties: [contextual, undefined, , false],
    attachments: [{
      file: 'old',
      name: 'Файл',
      extra: contextual,
    }],
  }, {
    steps: [],
    role: 'user',
    text: 'а\u0000б\ud800',
    attachments: [],
  }];
  const store = await setup(t, messages);

  assert.equal(await contents(await store.clientPage('sample')), JSON.stringify(messages));
});

test('повышение revision повторно не читает сообщения и шаги', async (t) => {
  const store = await setup(t, [{ role: 'assistant', steps: [{ text: 'Тело' }] }]);
  const writer = new ChatHistoryWriter({ store, usageIntervalMs: 0 });
  const before = (await store.request('stats')).reads;
  const one = await writer.patchMeta('sample', { unread: false });
  const two = await writer.patchMeta('sample', { draft: 'Черновик' });

  assert.equal(two.revision, one.revision + 1);
  assert.deepEqual((await store.request('stats')).reads, before);

  const page = await store.clientPage('sample');

  assert.equal(page.chat.revision, two.revision);
  assert.equal(page.chat.messages[0].steps[0].text, 'Тело');
});

test('большая выдача не занимает event loop HTTP-процесса на время кодирования', async (t) => {
  const messages = Array.from({ length: 100 }, () => ({
    role: 'assistant',
    steps: Array.from({ length: 150 }, () => ({ text: 'о'.repeat(1000) })),
  }));
  const store = await setup(t, messages);
  let ticks = 0;
  const timer = setInterval(() => ticks++, 1);

  try {
    const page = await store.clientPage('sample');

    assert.ok(ticks > 0);
    assert.ok(!page.chat.messages);
    assert.equal(await contents(page), JSON.stringify(messages));
  } finally {
    clearInterval(timer);
  }
});
