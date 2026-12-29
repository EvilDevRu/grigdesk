// Идентификаторы удалённых чатов остаются занятыми после перезапуска.
// Повторная отправка с устройства не создаёт чат под прежним id.
import assert from 'node:assert/strict';
import test from 'node:test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { inspectHistory } from './helpers/history.mts';
import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';

const DAY = 24 * 60 * 60 * 1000;

const msg = (role, text) => ({ role, text });

async function freshDir(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-chat-deleted-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return path.join(root, 'chats');
}

const chatOf = (id, over = {}) => ({
  id,
  title: `Разговор ${id}`,
  messages: [msg('user', 'Вопрос'), msg('assistant', 'Ответ')],
  createdAt: Date.UTC(2026, 9, 1, 1),
  updatedAt: Date.UTC(2026, 9, 1, 2),
  ...over,
});

test('удалённый чат не воссоздаётся страховочной копией другого окна', async (t) => {
  const dir = await freshDir(t);
  const store = new ChatHistoryStore({ chatsDir: dir });

  t.after(() => store.closeCatalog());

  const chat = chatOf('deleted-1');

  await store.saveOne(chat, false);
  assert.equal(await store.remove('deleted-1'), true);

  // Телефон проснулся и прислал свою копию удалённого разговора с force.
  await assert.rejects(
    () => store.saveOne(chat, false),
    (error) => error.code === 'chat_deleted' && error.statusCode === 409,
  );

  assert.equal((await store.webHeads()).length, 0, 'чат не воссоздан');
});

test('памятка переживает рестарт процесса хранилища', async (t) => {
  const dir = await freshDir(t);
  const first = new ChatHistoryStore({ chatsDir: dir });

  await first.saveOne(chatOf('deleted-restart'), false);
  await first.remove('deleted-restart');

  await first.closeCatalog();

  // Новый экземпляр читает тот же каталог: окно телефона может опоздать на дни.
  const second = new ChatHistoryStore({ chatsDir: dir });

  t.after(() => second.closeCatalog());

  await assert.rejects(() => second.saveOne(chatOf('deleted-restart'), false),
    (error) => error.code === 'chat_deleted');

  assert.deepEqual(tombstones(dir), ['deleted-restart']);
});

function tombstones(root) {
  return inspectHistory(root, (db) => db.all('SELECT id FROM tombstones ORDER BY id').map(({ id }) => id));
}

test('памятка отвергает повторную запись старого окна', async (t) => {
  const dir = await freshDir(t);
  const store = new ChatHistoryStore({ chatsDir: dir });

  t.after(() => store.closeCatalog());

  await store.saveOne(chatOf('deleted-put'), false);
  await store.remove('deleted-put');

  // Окно пришло с proof-of-base: для отсутствующего файла это всё равно создание.
  const windowed = chatOf('deleted-put', {
    messages: [msg('user', 'Вопрос')],
    historyWindow: { offset: 0 },
  });

  await assert.rejects(
    () => store.saveOne(windowed, false, {
      window: { offset: 0, end: 1, total: 2, prefixHash: '0'.repeat(64), baseEnd: 0, baseHash: '0'.repeat(64) },
    }),
    (error) => error.code === 'chat_deleted',
  );

  // Полной синхронизации каталога больше нет: API стора не имеет bulk-save.
  assert.equal(typeof store.save, 'undefined', 'bulk-save удалён вместе с PUT');

  assert.equal((await store.storedChatIds()).size, 0);
});

test('повторное удаление отсутствующего чата не оставляет памятку', async (t) => {
  const dir = await freshDir(t);
  const store = new ChatHistoryStore({ chatsDir: dir });

  t.after(() => store.closeCatalog());

  assert.equal(await store.remove('never-existed'), false);

  // Чата никогда не было — новый чат с таким id записывается как обычно.
  await store.saveOne(chatOf('never-existed'), false);
  assert.equal((await store.webHeads()).length, 1);
});

test('запрет воскрешения переживает 91 день и следующее удаление', async (t) => {
  const dir = await freshDir(t);
  const start = Date.UTC(2026, 9, 1);
  let clock = start;
  const store = new ChatHistoryStore({ chatsDir: dir, now: () => clock });

  t.after(() => store.closeCatalog());

  await store.saveOne(chatOf('old-chat'), false);
  await store.remove('old-chat');

  // За границей прежнего TTL нет оснований снова выдать старый id.
  clock = start + 91 * DAY;
  await store.saveOne(chatOf('fresh-chat'), false);
  await store.remove('fresh-chat');

  assert.deepEqual(tombstones(dir), ['fresh-chat', 'old-chat']);
  await assert.rejects(store.saveOne(chatOf('old-chat'), false), { code: 'chat_deleted' });
  assert.equal((await store.storedChatIds()).size, 0);
});

test('companion после удаления создаётся заново с новым id', async (t) => {
  const dir = await freshDir(t);
  const store = new ChatHistoryStore({ chatsDir: dir });

  t.after(() => store.closeCatalog());

  const first = await store.ensureByPurpose({ purpose: 'companion', taskId: '123' });
  assert.equal(first.created, true);

  assert.equal(await store.remove(first.chat.id), true);

  // Повторная запись удалённого companion-объекта с identity-полями остаётся
  // за identity gate: контрактный отказ chat_identity_rebind важнее памятки.
  await assert.rejects(
    () => store.saveOne(first.chat),
    (error) => error.code === 'chat_identity_rebind' || error.code === 'chat_deleted',
    'памятка или identity gate — удалённый companion не воскресает',
  );

  const second = await store.ensureByPurpose({ purpose: 'companion', taskId: '123' });
  assert.equal(second.created, true);
  assert.notEqual(second.chat.id, first.chat.id);
});
