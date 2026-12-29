import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';
import { ChatSessionBindingStore } from '../../server/src/lib/chat/sessionBindingStore.ts';
import { HistoryClient } from '../../server/src/lib/chat/storage/client.ts';
import { storagePaths } from '../../server/src/lib/chat/storage/paths.ts';
import { migrateFixture } from './helpers/history.mts';
import { jsonRequest, listFixture, sampleChat } from './helpers/chat-list.js';

/**
 * Старые привязки можно собрать только у подтверждённо удалённых чатов.
 * Для тестов задаём возраст независимо от времени в каталоге истории.
 */
async function oldBindings(dir, keys) {
  const store = new ChatSessionBindingStore({ dir, now: () => Date.UTC(2020, 0, 1) });

  for (const chatKey of keys) {
    await store.rotate({
      chatKey,
      provider: 'kimi',
      cwdRealpath: dir,
      model: 'test',
      authProfileId: 'default',
      securityProfile: 'test',
    }, null);
  }

  return store;
}

test('DELETE не читает ленты, соседние привязки и полный список идентификаторов', async (t) => {
  const target = sampleChat('target');
  const archived = sampleChat('archive', { archived: true, createdAt: Date.UTC(2025, 1, 1) });
  const fixture = await listFixture(t, [target, archived, sampleChat('live')]);
  const { config, app } = fixture;

  await jsonRequest(app, 'GET', '/api/chat/store/list');

  const bindings = await oldBindings(config.chatBindingsDir, ['archive', 'live', 'target', 'gone']);
  const history = new ChatHistoryStore({ chatsDir: config.chatsDir });

  t.after(() => history.closeCatalog());

  const before = (await history.request('stats')).reads;
  const calls = t.mock.method(HistoryClient.prototype, 'call');
  const read = t.mock.method(ChatSessionBindingStore.prototype, 'read');
  const result = await jsonRequest(app, 'DELETE', '/api/chat/store/chat/target');

  assert.equal(result.removed, true);
  assert.deepEqual((await history.request('stats')).reads, before);
  assert.deepEqual(read.mock.calls.map((call) => call.arguments[0]), ['target']);
  assert.deepEqual(calls.mock.calls.map((call) => call.arguments[0]), ['head', 'remove', 'deleted', 'stats']);
  assert.equal(await bindings.read('target'), null);

  for (const key of ['archive', 'live', 'gone']) {
    assert.equal((await bindings.read(key)).chatKey, key);
  }
});

test('отказ сверки сохраняет привязки, отложенная уборка требует доказательства удаления', async (t) => {
  const { app, config } = await listFixture(t, [
    sampleChat('target'),
    sampleChat('arch', { archived: true }),
  ]);
  const bindings = await oldBindings(config.chatBindingsDir, ['arch', 'missing', 'target']);
  const history = new ChatHistoryStore({ chatsDir: config.chatsDir });
  const error = t.mock.method(ChatHistoryStore.prototype, 'isDeletedChat', async () => {
    throw new Error('Сведения об удалении недоступны');
  });

  t.after(() => history.closeCatalog());

  const result = await jsonRequest(app, 'DELETE', '/api/chat/store/chat/target');

  assert.equal(result.removed, true);
  assert.ok(await bindings.read('target'));

  const later = new ChatSessionBindingStore({ dir: config.chatBindingsDir });

  await assert.rejects(later.sweep((key) => history.isDeletedChat(key)), /недоступны/);
  error.mock.restore();

  await later.sweep((key) => history.isDeletedChat(key));
  assert.equal(await bindings.read('target'), null);
  assert.ok(await bindings.read('arch'));
  assert.ok(await bindings.read('missing'));
});

test('свежая привязка удалённого чата не разрешает чужой resume', async (t) => {
  const { app, config } = await listFixture(t, [sampleChat('recent')]);
  const dir = config.chatBindingsDir;
  const bindings = new ChatSessionBindingStore({ dir });
  const identity = {
    chatKey: 'recent',
    provider: 'kimi',
    cwdRealpath: dir,
    model: 'test',
    authProfileId: 'default',
    securityProfile: 'test',
    sessionId: 'session-one',
  };

  await bindings.compareAndSwap(identity);
  await jsonRequest(app, 'DELETE', '/api/chat/store/chat/recent');
  assert.equal((await bindings.read('recent')).sessionId, identity.sessionId);
  await assert.rejects(bindings.compareAndSwap({ ...identity, chatKey: 'other' }), {
    code: 'session_owned_by_another_chat',
  });
});

test('компаньон и редактор маршрута находят свою карточку без чтения ленты', async (t) => {
  const chatsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'history-scopes-'));
  const store = new ChatHistoryStore({ chatsDir });

  t.after(async () => {
    await store.closeCatalog();
    await fs.rm(chatsDir, { recursive: true, force: true });
  });

  await store.saveOne(sampleChat('ordinary'));

  const companion = { purpose: 'companion', taskId: '42' };
  const editor = { purpose: 'route-editor', profile: 'demo' };
  const a = await store.ensureByPurpose(companion);
  const b = await store.ensureByPurpose(editor);

  await store.heads();

  const before = (await store.request('stats')).reads;

  for (const [request, expected] of [[companion, a], [editor, b]]) {
    const result = await store.ensureByPurpose(request);

    assert.equal(result.chat.id, expected.chat.id);
    assert.deepEqual((await store.request('stats')).reads, before);
  }
});

test('сбой квитанции не публикует часть миграции, повтор не дублирует строки', async (t) => {
  const chatsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'history-migration-'));
  const month = path.join(chatsDir, '2026-09');
  const store = new ChatHistoryStore({ chatsDir });

  t.after(async () => {
    await store.closeCatalog();
    await fs.rm(chatsDir, { recursive: true, force: true });
  });

  await fs.mkdir(month, { recursive: true });

  for (const id of ['one', 'two']) {
    await fs.writeFile(path.join(month, id + '.json'), JSON.stringify(sampleChat(id)));
  }

  const { openDatabase } = await import('../../server/src/lib/chat/storage/bootstrap.ts');
  const { HistoryDatabase } = await import('../../server/src/lib/chat/storage/database.ts');
  const original = HistoryDatabase.prototype.run;
  const mock = t.mock.method(HistoryDatabase.prototype, 'run', function(sql, ...args) {
    if (sql.startsWith('INSERT INTO migrations') && args[2] === 'two') {
      throw new Error('Нет места под квитанцию');
    }

    return original.call(this, sql, ...args);
  });

  await assert.rejects(openDatabase(chatsDir, true), /Нет места под квитанцию/);
  mock.mock.restore();
  await assert.rejects(store.ensureMigrated(), { code: 'history_migration_required' });
  assert.deepEqual((await fs.readdir(month)).sort(), ['one.json', 'two.json']);

  for (const id of ['one', 'two']) {
    const source = await fs.readFile(path.join(month, id + '.json'), 'utf8');

    assert.equal(source, JSON.stringify(sampleChat(id)));
  }

  await migrateFixture(chatsDir);
  assert.equal((await store.ensureMigrated()).changed, true);
  assert.equal((await store.heads()).length, 2);
});

test('DELETE среди 3544 историй при малом лимите памяти', {
  skip: process.env.GRIGDESK_TEST_LARGE_HISTORY !== '1',
}, async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'history-memory-'));
  const month = path.join(root, 'chats', '2025-11');
  const chunk = Buffer.from('x'.repeat(1024 * 1024));
  const large = path.join(month, 'large.json');

  await fs.mkdir(month, { recursive: true });
  await fs.writeFile(large, '{"id":"large","messages":[{"role":"user","text":"');

  for (let i = 0; i < 412; i += 1) {
    await fs.appendFile(large, chunk);
  }

  await fs.appendFile(large, '"}]}');

  let bytes = (await fs.stat(large)).size;
  const text = 'я'.repeat(198 * 1024);

  for (let i = 0; i < 3542; i += 1) {
    const id = 'archive-' + i;
    const source = JSON.stringify({
      id,
      archived: true,
      messages: [{ role: 'user', text }],
    });

    bytes += Buffer.byteLength(source);
    await fs.writeFile(path.join(month, id + '.json'), source);
  }

  const { app, config } = await listFixture(t, [sampleChat('target')], { root });
  const store = new ChatHistoryStore({ chatsDir: config.chatsDir });

  t.after(() => store.closeCatalog());

  await jsonRequest(app, 'GET', '/api/chat/store/list?page=1');

  const before = (await store.request('stats')).reads;
  const started = performance.now();
  const result = await jsonRequest(app, 'DELETE', '/api/chat/store/chat/target');

  const elapsed = Math.round(performance.now() - started);

  t.diagnostic(`Архив ${(bytes / 1024 ** 3).toFixed(2)} ГиБ, DELETE ${elapsed} мс`);
  assert.equal(result.removed, true);
  assert.deepEqual((await store.request('stats')).reads, before);
});

test('миграция каталога крупнее кучи V8 сохраняет исходные байты и новые карточки', {
  skip: process.env.GRIGDESK_TEST_LARGE_HISTORY !== '1',
}, async (t) => {
  const chatsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'history-migration-load-'));
  const month = path.join(chatsDir, '2026-09');
  const store = new ChatHistoryStore({ chatsDir });
  const text = 'я'.repeat(512 * 1024);

  t.after(async () => {
    await store.closeCatalog();
    await fs.rm(chatsDir, { recursive: true, force: true });
  });

  await fs.mkdir(month, { recursive: true });

  for (let index = 0; index < 300; index += 1) {
    const chat = sampleChat('legacy-' + index, {
      messages: [{
        role: 'assistant',
        text: 'Ответ',
        steps: [{ text }],
      }],
    });

    await fs.writeFile(path.join(month, chat.id + '.json'), JSON.stringify(chat));
  }

  await migrateFixture(chatsDir);

  const backupDir = storagePaths(chatsDir).originals;
  const heads = await store.heads();

  assert.equal(heads.length, 300);
  assert.ok(heads.every((head) => head.preview === 'Ответ'));

  for (const id of ['legacy-0', 'legacy-299']) {
    const original = await fs.readFile(path.join(backupDir, '2026-09', id + '.json'), 'utf8');
    const saved = await store.readOne(id);

    assert.equal(JSON.parse(original).schema, undefined);
    assert.equal(saved.schema, 2);
    assert.equal(saved.messages[0].steps[0].text === text, true);
  }
});
