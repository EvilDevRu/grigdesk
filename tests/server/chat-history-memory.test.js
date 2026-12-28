import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';
import { ChatSessionBindingStore } from '../../server/src/lib/chat/sessionBindingStore.ts';
import { chatPath, jsonRequest, listFixture, sampleChat } from './helpers/chat-list.js';

/**
 * Считаем только чтения самих лент. Открытие манифеста, привязок,
 * памяток и производного каталога не означает загрузку истории.
 */
function watchHistories(t, root) {
  const reads = [];

  for (const method of ['readFile', 'open']) {
    const original = fs[method];

    t.mock.method(fs, method, (file, ...args) => {
      if (typeof file === 'string' && file.startsWith(root + path.sep)
        && /^\d{4}-\d{2}$/.test(path.basename(path.dirname(file))) && file.endsWith('.json')) {
        reads.push(path.basename(file));
      }

      return original(file, ...args);
    });
  }

  return reads;
}

/**
 * Старые привязки можно собрать только у исчезнувших чатов. Архив,
 * битый файл и действующий разговор обязаны сохранить свою привязку.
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

test('DELETE не читает ленты и сохраняет старые привязки всех оставшихся файлов', async (t) => {
  const target = sampleChat('target');
  const archived = sampleChat('archive', { archived: true, createdAt: Date.UTC(2025, 1, 1) });
  const fixture = await listFixture(t, [target, archived, sampleChat('live')]);
  const { config, app } = fixture;

  await jsonRequest(app, 'GET', '/api/chat/store/list');
  await fs.writeFile(chatPath(fixture, sampleChat('broken')), '{');

  const bindings = await oldBindings(config.chatBindingsDir, ['archive', 'live', 'broken', 'gone']);
  const reads = watchHistories(t, config.chatsDir);
  const result = await jsonRequest(app, 'DELETE', '/api/chat/store/chat/target');

  assert.equal(result.removed, true);
  assert.deepEqual(reads, []);
  assert.equal(await bindings.read('gone'), null);

  for (const key of ['archive', 'live', 'broken']) {
    assert.equal((await bindings.read(key)).chatKey, key);
  }
});

test('ошибка обхода после удаления отменяет уборку привязок, сохраняя результат DELETE', async (t) => {
  const { app, config } = await listFixture(t, [sampleChat('target'), sampleChat('live')]);

  await jsonRequest(app, 'GET', '/api/chat/store/list');

  const bindings = await oldBindings(config.chatBindingsDir, ['live', 'missing']);
  const readdir = fs.readdir;

  t.mock.method(fs, 'readdir', async (dir, ...args) => {
    if (dir === config.chatsDir) {
      throw new Error('Нет доступа к каталогу');
    }

    return readdir(dir, ...args);
  });

  const result = await jsonRequest(app, 'DELETE', '/api/chat/store/chat/target');

  assert.equal(result.removed, true);
  assert.ok(await bindings.read('live'));
  assert.ok(await bindings.read('missing'));
});

test('компаньон и редактор маршрута читают только ленту своего назначения', async (t) => {
  const chatsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'history-scopes-'));
  const store = new ChatHistoryStore({ chatsDir });

  t.after(async () => {
    store.closeCatalog();
    await fs.rm(chatsDir, { recursive: true, force: true });
  });

  await store.saveOne(sampleChat('ordinary'));

  const companion = { purpose: 'companion', taskId: '42' };
  const editor = { purpose: 'route-editor', profile: 'demo' };
  const a = await store.ensureByPurpose(companion);
  const b = await store.ensureByPurpose(editor);

  await store.heads();

  const reads = watchHistories(t, chatsDir);

  for (const [request, expected] of [[companion, a], [editor, b]]) {
    const result = await store.ensureByPurpose(request);

    assert.equal(result.chat.id, expected.chat.id);
    assert.deepEqual(reads.splice(0), [expected.chat.id + '.json']);
  }
});

test('отказ манифеста не публикует часть миграции и не оставляет временные файлы', async (t) => {
  const chatsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'history-migration-'));
  const month = path.join(chatsDir, '2026-09');
  const store = new ChatHistoryStore({ chatsDir });

  t.after(async () => {
    store.closeCatalog();
    await fs.rm(chatsDir, { recursive: true, force: true });
  });

  await fs.mkdir(month);

  for (const id of ['one', 'two']) {
    await fs.writeFile(path.join(month, id + '.json'), JSON.stringify(sampleChat(id)));
  }

  const write = fs.writeFile;
  const mock = t.mock.method(fs, 'writeFile', async (file, ...args) => {
    if (path.basename(file) === 'manifest.json') {
      throw new Error('Нет места под манифест');
    }

    return write(file, ...args);
  });

  await assert.rejects(store.ensureMigrated(), /Нет места под манифест/);
  mock.mock.restore();
  assert.deepEqual((await fs.readdir(month)).sort(), ['one.json', 'two.json']);

  for (const id of ['one', 'two']) {
    const source = await fs.readFile(path.join(month, id + '.json'), 'utf8');

    assert.equal(source, JSON.stringify(sampleChat(id)));
  }

  assert.equal((await store.ensureMigrated()).changed, true);
  assert.equal((await store.heads()).length, 2);
});

test('DELETE среди 3544 историй при малом лимите памяти', {
  skip: process.env.GRIGDESK_TEST_LARGE_HISTORY !== '1',
}, async (t) => {
  const fixture = await listFixture(t, [sampleChat('target')]);
  const { config, app } = fixture;

  await jsonRequest(app, 'GET', '/api/chat/store/list');

  // Подкладываем архив после прогрева, чтобы замер включал только операцию удаления.
  // Большой файл пишем кусками и не создаём в тесте строку со всем его содержимым.
  const month = path.join(config.chatsDir, '2025-11');
  const chunk = Buffer.from('x'.repeat(1024 * 1024));
  const large = path.join(month, 'large.json');

  await fs.mkdir(month);
  await fs.writeFile(large, '{"id":"large","messages":[{"role":"user","text":"');

  for (let i = 0; i < 412; i += 1) {
    await fs.appendFile(large, chunk);
  }

  await fs.appendFile(large, '"}]}');

  let bytes = (await fs.stat(large)).size;
  const text = 'я'.repeat(198 * 1024);

  for (let i = 0; i < 3543; i += 1) {
    const id = 'archive-' + i;
    const source = JSON.stringify({
      id,
      archived: true,
      messages: [{ role: 'user', text }],
    });

    bytes += Buffer.byteLength(source);
    await fs.writeFile(path.join(month, id + '.json'), source);
  }

  const reads = watchHistories(t, config.chatsDir);
  const started = performance.now();
  const result = await jsonRequest(app, 'DELETE', '/api/chat/store/chat/target');

  const elapsed = Math.round(performance.now() - started);

  t.diagnostic(`Архив ${(bytes / 1024 ** 3).toFixed(2)} ГиБ, DELETE ${elapsed} мс`);
  assert.equal(result.removed, true);
  assert.deepEqual(reads, []);
});

test('миграция каталога крупнее кучи V8 сохраняет исходные байты и новые карточки', {
  skip: process.env.GRIGDESK_TEST_LARGE_HISTORY !== '1',
}, async (t) => {
  const chatsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'history-migration-load-'));
  const month = path.join(chatsDir, '2026-09');
  const store = new ChatHistoryStore({ chatsDir });
  const text = 'я'.repeat(512 * 1024);

  t.after(async () => {
    store.closeCatalog();
    await fs.rm(chatsDir, { recursive: true, force: true });
  });

  await fs.mkdir(month);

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

  const { backupDir } = await store.ensureMigrated();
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
