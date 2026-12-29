import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { inspectHistory, migrateFixture } from './helpers/history.mts';
import { storagePaths } from '../../server/src/lib/chat/storage/paths.ts';
import { sha256 } from '../../shared/node/hash.ts';
import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';

const registry = {
  claude: [{ id: 'claude-opus-5', aliases: ['opus'], tier: 100 }],
  codex: [{ id: 'gpt-5.6-sol', family: 'sol', tier: 100 }],
};

async function tempChats(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-backup-scope-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return path.join(root, 'chats');
}

/**
 * Служебная нормализация поверх активной базы не должна создавать
 * ещё одну месячную копию. Сравниваем закрытые между запусками состояния.
 */
async function prepare(chatsDir) {
  const store = new ChatHistoryStore({ chatsDir, registryProvider: async () => registry });

  try {
    await store.prepareWeb();

    return await store.readMetaRaw();
  } finally {
    await store.closeCatalog();
  }
}

/**
 * Входным документам задаём известное содержимое и месяц.
 * Оригиналы сверяем и по байтам, и по номеру файла после rename.
 */
async function writeChat(chatsDir, id, extra = {}) {
  const dir = path.join(chatsDir, '2026-08');
  await fs.mkdir(dir, { recursive: true });
  const chat = {
    id,
    title: `Чат ${id}`,
    messages: [{ role: 'user', text: 'Привет' }],
    createdAt: Date.UTC(2026, 7, 1),
    updatedAt: Date.UTC(2026, 7, 1),
    ...extra,
  };
  await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify(chat), { mode: 0o600 });
  return chat;
}

test('повторная нормализация не создаёт лишних копий и не переписывает оригиналы', async (t) => {
  const dir = await tempChats(t);

  await writeChat(dir, 'chat-a', { model: 'opus' });
  await writeChat(dir, 'chat-b', { model: 'opus' });

  const previous = await fs.stat(path.join(dir, '2026-08', 'chat-a.json'));

  await migrateFixture(dir);
  await prepare(dir);
  await prepare(dir);

  const backups = path.join(storagePaths(dir).originals, '2026-08');

  assert.deepEqual((await fs.readdir(backups)).sort(), ['chat-a.json', 'chat-b.json']);
  assert.equal((await fs.stat(path.join(backups, 'chat-a.json'))).ino, previous.ino);
  await assert.rejects(fs.stat(path.join(dir, '.migration-backups')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(dir, '2026-08')), { code: 'ENOENT' });
});

test('оригинал сохраняет исходные байты, модель меняется только в рабочей БД', async (t) => {
  const dir = await tempChats(t);
  const legacy = await writeChat(dir, 'chat-a', { model: 'opus' });
  const expected = JSON.stringify(legacy, null, 2) + '\n';
  const file = path.join('2026-08', 'chat-a.json');

  await fs.writeFile(path.join(dir, file), expected);
  await migrateFixture(dir);
  await prepare(dir);

  assert.equal(await fs.readFile(path.join(storagePaths(dir).originals, file), 'utf8'), expected);

  const row = inspectHistory(dir, (db) => db.get('SELECT metadata FROM chats'));

  assert.equal(JSON.parse(row.metadata).modelRef.model, 'claude-opus-5');
});

test('квитанция подтверждает размер, число сообщений и SHA-256 каждого файла', async (t) => {
  const dir = await tempChats(t);
  const first = await writeChat(dir, 'chat-a', { model: 'opus' });

  await writeChat(dir, 'chat-b');
  await migrateFixture(dir);

  const rows = inspectHistory(dir, (db) => db.all('SELECT * FROM migrations ORDER BY chat'));

  assert.equal(rows.length, 2);
  assert.equal(rows[0].chat, first.id);
  assert.equal(rows[0].bytes, Buffer.byteLength(JSON.stringify(first)));
  assert.equal(rows[0].hash, sha256(JSON.stringify(first)));
  assert.equal(rows[0].messages, 1);
});

test('устаревший JSON рядом с активной БД блокирует запуск до явного выбора копии', async (t) => {
  const dir = await tempChats(t);

  await writeChat(dir, 'chat-a');
  await migrateFixture(dir);
  await prepare(dir);

  const ledger = inspectHistory(dir, (db) => db.all('SELECT * FROM migrations'));
  const stale = await writeChat(dir, 'chat-b');

  await assert.rejects(prepare(dir), { code: 'history_inconsistent' });
  await assert.rejects(migrateFixture(dir), { code: 'history_inconsistent' });

  assert.deepEqual(inspectHistory(dir, (db) => db.all('SELECT * FROM migrations')), ledger);
  assert.equal(await fs.readFile(path.join(dir, '2026-08', 'chat-b.json'), 'utf8'), JSON.stringify(stale));
});

test('нормализация только meta.json сохраняет исходные настройки без копии чата', async (t) => {
  const dir = await tempChats(t);
  const source = JSON.stringify({ schema: 2, defModel: 'opus' });

  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, 'meta.json'), source);
  await migrateFixture(dir);

  const meta = await prepare(dir);
  const { originals } = storagePaths(dir);

  assert.deepEqual(await fs.readdir(originals), ['meta.json']);
  assert.equal(await fs.readFile(path.join(originals, 'meta.json'), 'utf8'), source);
  assert.equal(meta.defModelRef.model, 'claude-opus-5');
  assert.equal(inspectHistory(dir, (db) => db.get('SELECT count(*) AS n FROM migrations').n), 0);
});
