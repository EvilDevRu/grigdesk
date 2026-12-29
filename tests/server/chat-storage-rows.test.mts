import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { ChatMessage, StoredChat } from '../../server/src/lib/chat/historyStore.ts';
import type { Mutation } from '../../server/src/lib/chat/storage/contract.ts';

import { HistoryClient } from '../../server/src/lib/chat/storage/client.ts';
import { historyWindow } from '../../server/src/lib/chat/historyWindow.ts';

const id = 'stream';

/**
 * Окно старой версии строим отдельно, из массива до переноса.
 * Открываем историю только через RPC с эксклюзивным владельцем.
 */
async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'history-db-rows-'));
  const month = path.join(root, '2026-03');
  const chat = {
    id,
    revision: 17,
    updatedAt: 123,
    messages: Array.from({ length: 1024 }, (_, n) => ({
      role: n % 2 ? 'assistant' : 'user',
      turnId: 't' + (n >> 1),
      text: `Реплика 🧵 №${n}`,
      steps: [{ k: 'text', text: 'byte'.repeat(n === 1021 ? 82000 : 1000) }],
    })),
  };

  await fs.mkdir(month);
  await fs.writeFile(path.join(month, id + '.json'), JSON.stringify(chat));

  const db = await HistoryClient.open(root, true);

  t.after(async () => {
    await db.close();
    await fs.rm(root, {
      force: true,
      recursive: true,
      maxRetries: 5,
    });
  });

  return { db, chat };
}

const write = (db: HistoryClient, change: Mutation) => db.call('write', {
  id,
  change,
  now: 456,
  surface: 'chats',
});
/**
 * Все успешные чтения этой фикстуры требуют и страницу, и окно.
 * Отдельно проверяем отсутствие удалённого чата через сырой вызов.
 */
async function read(db: HistoryClient, before: string | null = '') {
  const page = await db.call('page', {
    id,
    before: before || '',
    limit: 40,
  });

  assert.ok(page?.window && page.chat.messages);

  const chat: StoredChat & { messages: ChatMessage[] } = { ...page.chat, messages: page.chat.messages };

  return {
    ...page,
    chat,
    window: page.window,
  };
}

test('холодное окно извлекает только нужные строки, курсор v1 действует после append и PATCH', async (t) => {
  const { db, chat } = await fixture(t);
  const old = historyWindow(chat);
  const initial = await db.call('stats', undefined);
  const front = await read(db);
  const after = await db.call('stats', undefined);

  assert.deepEqual(front.window, old.window);
  assert.deepEqual(front.chat, old.chat);
  assert.equal(after.reads.messages - initial.reads.messages, 2);
  assert.equal(after.reads.steps - initial.reads.steps, 2);
  assert.ok(after.reads.bytes - initial.reads.bytes < 10000);

  const changed = await write(db, {
    type: 'edit',
    base: front.version,
    patch: {
      draft: 'Готовлю ответ',
      title: 'Новое имя',
      unread: false,
    },
    keepOrder: true,
  });

  assert.equal(changed.receipt.revision, 18);
  assert.equal(changed.receipt.at, 123);
  assert.deepEqual((await db.call('stats', undefined)).reads, after.reads);
  await assert.rejects(write(db, {
    type: 'edit',
    base: front.version,
    patch: {},
  }), {
    code: 'chat_changed', statusCode: 409,
  });

  const message = {
    role: 'user' as const,
    text: 'Новый вопрос',
    turnId: 'later',
    sentAt: 789,
  };
  const receipt = await write(db, { type: 'user', message });

  assert.equal(receipt.receipt.revision, 19);
  assert.deepEqual((await write(db, { type: 'user', message })).receipt, receipt.receipt);

  let cursor = old.window.before;
  let count = old.chat.messages.length;

  while (cursor) {
    const expected = historyWindow(chat, cursor);
    const page = await read(db, cursor);

    assert.deepEqual(page.chat.messages, expected.chat.messages);
    assert.deepEqual(page.window, { ...expected.window, total: chat.messages.length + 1 });
    assert.equal(page.chat.draft, 'Готовлю ответ');
    count += page.chat.messages.length;
    cursor = page.window.before;
  }

  assert.equal(count, chat.messages.length);
});

test('правка префикса, очистка и удаление инвалидируют окно, прежний id остаётся закрыт', async (t) => {
  const { db } = await fixture(t);
  const page = await read(db);
  const final = {
    role: 'assistant' as const,
    text: 'Замена ответа',
    runId: 'r',
    turnId: 't509',
    at: 1234,
  };

  await write(db, { type: 'final', final });
  await assert.rejects(read(db, page.window.before), { code: 'chat_window_changed' });
  await assert.rejects(read(db, 'bad'), { code: 'bad_chat_cursor', statusCode: 400 });

  const next = await read(db);

  await write(db, {
    type: 'edit',
    base: next.version,
    clear: true,
    patch: { mobileHistoryEpoch: 1, historyClearId: 'clear' },
  });
  assert.equal((await read(db)).chat.messages.length, 0);
  await assert.rejects(read(db, next.window.before), { code: 'chat_window_changed' });
  assert.equal(await db.call('remove', { id, at: 345 }), true);
  assert.equal(await db.call('page', { id }), null);
  await assert.rejects(write(db, { type: 'create', seed: { id } }), { code: 'chat_deleted' });
});

test('служебное расширение перенесённой ленты сохраняет исходные позиции и старые курсоры', async (t) => {
  const { db, chat } = await fixture(t);
  const old = await read(db);
  const previous = await db.call('snapshot', id);
  const after = await write(db, {
    type: 'replace',
    base: old.version,
    chat: {
      ...chat,
      messages: [...chat.messages, { role: 'assistant', text: 'Новый итог' }],
    },
  });
  const current = await db.call('snapshot', id);

  assert.equal(current?.tape, previous?.tape);
  assert.notEqual(after.receipt.version, old.version);
  assert.equal(current?.total, chat.messages.length + 1);
  assert.equal((await read(db, old.window.before)).window.baseHash, old.window.baseHash);
  assert.equal((await db.call('verify', undefined)).messages, current?.total);
});
