import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { ChatMessage } from '../../server/src/lib/chat/historyStore.ts';
import type { Mutation } from '../../server/src/lib/chat/storage/contract.ts';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { pushChatStep } from '../../server/src/lib/chat/streamSteps.ts';
import type { ChatStep } from '../../server/src/lib/chat/streamSteps.ts';
import { openDatabase } from '../../server/src/lib/chat/storage/bootstrap.ts';
import { HistoryClient } from '../../server/src/lib/chat/storage/client.ts';
import { requireSpace } from '../../server/src/lib/chat/storage/inventory.ts';
import { storagePaths } from '../../server/src/lib/chat/storage/paths.ts';
import { write } from '../../server/src/lib/chat/storage/write.ts';
import { waitFor } from './helpers/chat-turns.js';
import { inspectHistory, migrateFixture, seedChat, storedChat } from './helpers/history.mts';

const cli = fileURLToPath(new URL('../../server/scripts/chatStorage.mts', import.meta.url));
const kill = fileURLToPath(new URL('./helpers/history-crash.mts', import.meta.url));
const original = {
  id: 'item',
  draft: 'Есть продолжение',
  createdAt: Date.UTC(2026, 8, 1),
  messages: [],
};
const json = async (file: string) => JSON.parse(await fs.readFile(file, 'utf8'));

/**
 * Оператор и сервер получают разные имена для входа, копии и отката.
 * Все проверки проходят внутри одной временной папки теста.
 */
async function sandbox(t: TestContext) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'history-restart-'));
  const root = path.join(base, 'chats');
  const backup = path.join(base, 'saved');
  const out = path.join(base, 'export');
  const dir = path.join(root, '2026-09');

  t.after(() => fs.rm(base, { recursive: true, force: true }));
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'item.json'), JSON.stringify(original));

  return {
    root,
    dir,
    out,
    backup,
  };
}

/**
 * Проверяется настоящая команда с кодом выхода и только машинным отчётом.
 * Никакая ошибка не должна печатать произвольный фрагмент истории.
 */
function command(operation: string, root: string, out?: string | null, expected = 0) {
  const args = [cli, operation, '--chats-dir', root, ...(out ? ['--out', out] : [])];
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 30000 });

  assert.equal(result.status, expected, result.stderr + result.stdout);
  assert.doesNotMatch(result.stdout + result.stderr, /Есть продолжение|Испытание восстановления/);

  return JSON.parse(result.stdout);
}

test('режимы CLI, копия, откат с новыми записями и повторный импорт', async (t) => {
  const { root, dir, backup, out } = await sandbox(t);
  const old = path.join(dir, 'item.json');
  const deleted = { ...original, id: 'gone' };
  const assets = ['attachments/a.bin', '.bindings/b.json', 'in-turn/item/r.json', 'project-workspaces.json'];

  for (const file of assets) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), 'данные ' + file);
  }

  await fs.writeFile(path.join(dir, 'gone.json'), JSON.stringify(deleted));
  await fs.writeFile(path.join(root, 'meta.json'), '{"activeId":"item"}');

  const names = await fs.readdir(root);
  const dry = command('dry-run', root);

  assert.equal(dry.report.files, 2);
  assert.deepEqual(await fs.readdir(root), names);
  assert.deepEqual(await json(old), original);
  assert.equal(command('migrate', root).report.imported, 2);
  assert.equal(command('migrate', root).report.reused, 2);
  assert.equal(command('verify', root).verified.chats, 2);

  const client = await HistoryClient.open(root);

  try {
    assert.equal(command('backup', root, backup, 1).error, 'history_busy');
    await client.call('remove', { id: 'gone', at: Date.now() });
  } finally {
    await client.close();
  }

  const long = 'Длинная строка\n🪶"'.repeat(32000);
  const next = {
    ...original,
    title: 'Второе окно',
    sessionId: 'after',
    draft: 'Изменённый черновик',
    messages: [
      {
        role: 'assistant',
        text: long,
        steps: [{ k: 'res', text: 'результат' }],
      },
      {
        role: 'user',
        text: 'следом',
        attachments: [{ name: 'a', file: 'a.bin' }],
      },
    ],
  };

  await seedChat(root, next);

  const expected = storedChat(root, 'item');

  assert.equal(command('backup', root, backup).verified.messages, 2);
  assert.equal(command('verify', backup).verified.chats, 1);
  assert.deepEqual(storedChat(backup, 'item'), expected);
  assert.equal(command('export', root, out).verified.messages, 2);

  for (const copy of [root, backup, out]) {
    for (const file of assets) {
      assert.equal(await fs.readFile(path.join(copy, file), 'utf8'), 'данные ' + file);
    }
  }

  assert.equal((await json(path.join(out, 'meta.json'))).activeId, 'item');
  assert.equal((await json(path.join(out, 'deleted.json'))).deleted[0].id, 'gone');
  assert.deepEqual(await json(path.join(out, '2026-09/item.json')), expected);
  assert.deepEqual(await json(path.join(storagePaths(root).originals, '2026-09/item.json')), original);
  assert.equal(command('migrate', out).report.files, 1);

  const returned = await HistoryClient.open(out);

  try {
    assert.equal(await returned.call('deleted', 'gone'), true);
  } finally {
    await returned.close();
  }

  assert.equal(command('export', root, out, 1).error, 'history_destination');

  const second = path.join(path.dirname(out), 'return');

  command('export', out, second);
  assert.deepEqual(await json(path.join(second, '2026-09/item.json')), expected);
});

test('пропажа, посторонний файл и небезопасные каталоги не становятся пустой базой', async (t) => {
  const { root, dir, out } = await sandbox(t);

  assert.equal(command('verify', root, null, 1).error, 'history_migration_required');
  assert.equal(command('dry-run', 'relative', null, 2).error, 'usage');
  await fs.writeFile(path.join(dir, 'invalid.json'), '{"id":"invalid","messages":["Есть продолжение"]}');
  assert.equal(command('dry-run', root, null, 1).report.errors[0].file, '2026-09/invalid.json');
  assert.equal(command('migrate', root, null, 1).error, 'history_invalid');
  await fs.writeFile(path.join(dir, 'invalid.json'), '{"id":"invalid","messages":[]}');
  assert.equal(command('migrate', root).report.reused, 1);
  assert.equal(command('dry-run', root, null, 1).error, 'history_active');
  assert.equal(command('export', root, path.join(root, 'inside'), 1).error, 'history_destination');
  await fs.symlink(storagePaths(root).active, path.join(root, 'outside'));
  assert.equal(command('backup', root, out, 1).error, 'history_path');
  await assert.rejects(fs.stat(out), { code: 'ENOENT' });
  await fs.unlink(storagePaths(root).file);
  assert.equal(command('verify', root, null, 1).error, 'history_inconsistent');
  await assert.rejects(fs.stat(storagePaths(root).file), { code: 'ENOENT' });
});

for (const phase of ['schema', 'migrating', 'moving']) {
  test(`SIGKILL при переносе (${phase}), повтор использует только подтверждённые порции`, async (t) => {
    const { root, dir } = await sandbox(t);

    for (let i = 0; i < 75; i++) {
      const row = { ...original, id: 'chat' + i };

      await fs.writeFile(path.join(dir, row.id + '.json'), JSON.stringify(row));
    }

    await fs.writeFile(path.join(root, 'meta.json'), '{}');

    const killed = spawnSync(process.execPath, [kill, phase, root], { timeout: 15000 });

    assert.equal(killed.signal, 'SIGKILL', String(killed.stderr));
    assert.equal(killed.error, undefined);

    const report = command('migrate', root).report;

    assert.equal(report.reused, {
      schema: 0,
      migrating: 64,
      moving: 76,
    }[phase]);
    assert.equal(report.reused + report.imported, 76);
    assert.equal(command('verify', root).verified.chats, 76);
  });
}

test('переполнение диска при записи сохраняет старую ревизию и допускает повтор', async (t) => {
  const { root } = await sandbox(t);

  await migrateFixture(root);

  const db = await openDatabase(root);
  const change: Mutation = {
    type: 'user',
    message: {
      role: 'user',
      text: 'a'.repeat(250000),
      turnId: 'full-disk',
      sentAt: Date.now(),
    },
  };
  const post = () => write(db, {
    id: 'item',
    change,
    now: Date.now(),
    surface: 'web',
  });

  try {
    assert.throws(() => requireSpace(1, 200000), { code: 'ENOSPC' });

    const limit = Number(db.get('PRAGMA page_count')!.page_count);

    db.raw.exec(`PRAGMA max_page_count=${limit}`);
    assert.throws(post, { errcode: 13 });
    assert.deepEqual(storedChat(root, 'item'), original);
    db.raw.exec(`PRAGMA max_page_count=${limit + 1000}`);
    post();
    db.checkpoint();
  } finally {
    db.close();
  }

  assert.equal(storedChat(root, 'item')!.messages.length, 1);
  assert.equal(command('verify', root).verified.messages, 1);
});

/**
 * Базовый Fastify-модуль берётся из отдельного git archive. Проверяем
 * старый реальный startup, у которого нет понятия о резервах новой версии.
 */
async function checkLegacy(t: TestContext, out: string, committed: boolean) {
  const relative = 'tests/server/helpers/chat-turns.js';
  const file = path.join(process.env.GRIGDESK_TEST_V1_ROOT!, relative);
  const { chatAppFixture, controlledExecutor } = await import(pathToFileURL(file).href);
  const { executor, runs } = controlledExecutor();
  const { app } = await chatAppFixture(t, {
    executor,
    configOverrides: { chatsDir: out },
  });
  const result = await app.inject('/api/chat/store/chat/item');

  assert.equal(result.statusCode, 200);

  const messages: ChatMessage[] = result.json().chat.messages;

  assert.deepEqual(messages.map((row) => row.role), committed ? ['user', 'error'] : []);
  assert.equal(runs.length, 0);
  await app.close();
}

for (const phase of ['before', 'after']) {
  test(`немедленный export после SIGKILL ${phase} COMMIT вопроса без перезапуска v2`, async (t) => {
    const { root, out } = await sandbox(t);
    const killed = spawnSync(process.execPath, [kill, phase, root], { timeout: 15000 });

    assert.equal(killed.signal, 'SIGKILL', String(killed.stderr));
    assert.equal(killed.error, undefined);

    const file = path.join('turns', 'question-kill.json');
    const before = await json(path.join(root, file));
    const committed = phase === 'after';

    assert.equal(before.reservation, true);
    assert.equal(command('export', root, out).verified.messages, Number(committed));
    assert.deepEqual(await json(path.join(root, file)), before);

    if (committed) {
      const queued = await json(path.join(out, file));

      assert.equal(queued.reservation, undefined);
      assert.equal(queued.state, 'queued');
      assert.equal(queued.userText, before.userText);
    } else {
      await assert.rejects(fs.stat(path.join(out, file)), { code: 'ENOENT' });
    }
    if (process.env.GRIGDESK_TEST_V1_ROOT) {
      await checkLegacy(t, out, committed);
    }
  });
}

test('откат отказывается от подменённого вопроса и не публикует часть данных', async (t) => {
  const { root, out } = await sandbox(t);
  const killed = spawnSync(process.execPath, [kill, 'after', root], { timeout: 15000 });

  assert.equal(killed.signal, 'SIGKILL', String(killed.stderr));

  const file = path.join(root, 'turns/question-kill.json');
  const before = await json(file);

  for (const bad of [{ chatKey: 'foreign' }, { userText: 'Другой' }, { historyClearId: 'stale' }]) {
    const record = JSON.stringify({ ...before, ...bad });

    await fs.writeFile(file, record);
    assert.equal(command('export', root, out, 1).error, 'turn_conflict');
    await assert.rejects(fs.stat(out), { code: 'ENOENT' });
    assert.equal(await fs.readFile(file, 'utf8'), record);
  }

  await fs.writeFile(file, '{');
  assert.equal(command('export', root, out, 1).error, 'turn_conflict');
  await assert.rejects(fs.stat(out), { code: 'ENOENT' });
});

test('verify обнаруживает логические изменения, которые не нарушают структуру SQLite', async (t) => {
  const { root, dir } = await sandbox(t);

  await fs.writeFile(path.join(dir, 'item.json'), JSON.stringify({
    ...original,
    messages: [
      { role: 'user', text: 'первый' },
      {
        role: 'assistant',
        text: 'второй',
        steps: [{ k: 'res', text: 'итог' }],
      },
    ],
  }));
  await migrateFixture(root);

  const db = await openDatabase(root);
  const { verifyDatabase } = await import('../../server/src/lib/chat/storage/verification.ts');

  try {
    assert.deepEqual(verifyDatabase(db), { chats: 1, messages: 2 });

    for (const sql of [
      `UPDATE messages SET text_json='"третий"' WHERE pos=0`,
      `UPDATE messages SET prefix=printf('%064d',0) WHERE pos=1`,
      `UPDATE drafts SET data='{"draft":"Чужой"}'`,
      `UPDATE steps SET data=cast('{"k":"res","text":"тест"}' AS blob)`,
      `UPDATE messages SET step_from=1 WHERE pos=1`,
      `UPDATE messages SET reply=0 WHERE pos=1`,
      `UPDATE messages SET abandoned=1 WHERE pos=1`,
      `UPDATE messages SET seq=100 WHERE pos=0`,
      `UPDATE messages SET block=1 WHERE pos=0`,
      `UPDATE chats SET unread=1-unread`,
      `UPDATE chats SET created=created+1`,
      `UPDATE chats SET task='неверная область'`,
      `UPDATE chats SET revision=revision+1`,
      `UPDATE chats SET title_search=x'00'`,
      `UPDATE migrations SET bytes=bytes+1`,
      `UPDATE migrations SET digest=printf('%064d',0)`,
      `UPDATE migrations SET file='2026-03/other.json'`,
      `UPDATE settings SET value='[]' WHERE key='source_names'`,
      `UPDATE settings SET value='null' WHERE key='source_settings'`,
      `UPDATE settings SET value='{"activeId":"unknown"}' WHERE key='meta'`,
      ...(db.searchable ? [
        'DELETE FROM search_terms WHERE rowid=1',
        `INSERT OR REPLACE INTO search_terms(rowid,text) VALUES(1,'другой индекс')`,
      ] : []),
    ]) {
      db.raw.exec('BEGIN IMMEDIATE');

      try {
        db.raw.exec(sql);
        assert.equal(db.get('PRAGMA integrity_check')!.integrity_check, 'ok');
        assert.throws(() => verifyDatabase(db), sql);
      } finally {
        db.raw.exec('ROLLBACK');
      }
    }
  } finally {
    db.close();
  }
});

test('экспорт считает живые действия вне объединения окон без раскрытия содержимого', async (t) => {
  const { root, out, backup } = await sandbox(t);

  await migrateFixture(root);

  const client = await HistoryClient.open(root);
  const event = {
    k: 'tool',
    text: 'Испытание восстановления',
    at: 100,
  };
  const id = 'item';
  const save = (change: Mutation) => client.call('write', {
    id,
    surface: 'chats',
    change,
    now: 100,
  });
  const runId = 'running';

  try {
    await client.call('events', {
      id,
      generation: '',
      batch: {
        runId,
        from: 0,
        events: Array.from({ length: 2000 }, () => event),
      },
    });

    for (const end of [40, 100, 100]) {
      await save({
        type: 'block',
        span: { from: 0, end },
        block: {
          role: 'assistant',
          runId,
          assistantMessageId: 'block-' + end,
          startedAt: 100,
          text: 'Фрагмент ' + end,
        },
      });
    }

    await save({
      type: 'final',
      final: {
        role: 'assistant',
        runId,
        turnId: 'question',
        interruptedBy: 'server_shutdown',
        text: 'Прервано',
        at: 123,
      },
    });
  } finally {
    await client.close();
  }

  command('backup', root, backup);

  const result = command('export', backup, out);
  const exported = await json(path.join(out, '2026-09/item.json'));

  assert.deepEqual(exported.messages.map((row: { steps: unknown[] }) => row.steps.length), [40, 100, 400]);
  assert.equal(result.projection.stepsOutsideWindows, 1501);
  assert.equal(result.projection.keepFullBackup, true);
});

test('авария посреди фоновой уборки откатывает порцию, исключает удалённый чат и сохраняет соседа',
  async (t) => {
    const { root, dir } = await sandbox(t);
    const keep = {
      id: 'keep',
      messages: [{ role: 'user', text: 'Общее слово' }],
    };
    const steps = Array.from({ length: 1300 }, (_, i) => ({
      k: 'res',
      text: 'Вывод ' + i,
    }));
    const item = {
      ...original,
      messages: [
        { role: 'assistant', text: 'x'.repeat(4 * 1024 ** 2) },
        ...Array.from({ length: 130 }, (_, i) => ({
          role: 'user',
          text: 'Общее слово ' + i,
          attachments: [{ name: 'Файл ' + i }],
        })),
        { role: 'assistant', steps },
      ],
    };

    await fs.writeFile(path.join(dir, 'item.json'), JSON.stringify(item));
    await fs.writeFile(path.join(dir, 'keep.json'), JSON.stringify(keep));
    await migrateFixture(root);

    const chunks = () => inspectHistory(root, (db) => (
      Number(db.get('SELECT count(*) n FROM text_chunks')!.n)
    ));
    const total = chunks();
    const killed = spawnSync(process.execPath, [kill, 'cleanup', root], { timeout: 15000 });

    assert.equal(killed.signal, 'SIGKILL', String(killed.stderr));
    assert.equal(chunks(), total - 8);
    assert.deepEqual(command('verify', root).verified, { chats: 1, messages: 1 });

    const client = await HistoryClient.open(root);

    try {
      assert.equal(await client.call('deleted', 'item'), true);
      assert.equal(await client.call('snapshot', 'item'), null);
      assert.deepEqual(await client.call('search', { query: 'слово', archived: false }), [
        { id: 'keep', snippetSource: 'Общее слово' },
      ]);
      await waitFor(async () => !(await client.call('stats', undefined)).cleanupPending, {
        what: 'освобождение удалённой ленты',
        timeoutMs: 15000,
      });
      assert.deepEqual(await client.call('verify', undefined), { chats: 1, messages: 1 });
    } finally {
      await client.close();
    }

    assert.deepEqual(storedChat(root, 'keep'), keep);
    inspectHistory(root, (db) => {
      for (const empty of ['text_chunks', 'text_lookup', 'turns', 'steps', 'attachments']) {
        assert.equal(db.get('SELECT count(*) AS n FROM ' + empty)!.n, 0, empty);
      }

      assert.equal(db.get('SELECT count(*) AS n FROM tapes')!.n, 1);
      assert.ok(Number(db.get('PRAGMA freelist_count')!.freelist_count) > 0);
    });
  });

test('подмена ID или времени нового удаления блокирует проверку, экспорт и открытие', async (t) => {
  const { root, out } = await sandbox(t);

  await migrateFixture(root);

  const db = await openDatabase(root);
  const { verifyDatabase } = await import('../../server/src/lib/chat/storage/verification.ts');
  const { removeChat } = await import('../../server/src/lib/chat/storage/repository.ts');

  try {
    write(db, {
      id: 'temporary',
      change: { type: 'create', seed: { id: 'temporary' } },
      now: 1,
      surface: 'chats',
    });
    assert.equal(removeChat(db, 'temporary', 123), true);
    assert.deepEqual(verifyDatabase(db), { chats: 1, messages: 0 });
    db.run('UPDATE tombstones SET deleted_at=124');
    assert.throws(() => verifyDatabase(db), { code: 'history_inconsistent' });
    db.run("UPDATE tombstones SET id='another',deleted_at=123");
    assert.equal(db.get('PRAGMA integrity_check')!.integrity_check, 'ok');
    assert.throws(() => verifyDatabase(db), { code: 'history_inconsistent' });
  } finally {
    db.close();
  }

  await assert.rejects(HistoryClient.open(root), { code: 'history_inconsistent' });
  assert.equal(command('export', root, out, 1).error, 'history_inconsistent');
  await assert.rejects(fs.stat(out), { code: 'ENOENT' });
});

test('копия без скрытых файлов, но с журналом ходов, не становится пустым архивом', async (t) => {
  const { root, out } = await sandbox(t);

  await migrateFixture(root);
  await fs.mkdir(path.join(out, 'turns'), { recursive: true });

  const sidecar = path.join(out, 'turns', 'turn-conversation.json');
  const value = '{"turnId":"turn-conversation","chatKey":"item","acceptedAt":100,"state":"done"}';

  await fs.writeFile(sidecar, value);

  const check = command('dry-run', out, null, 1);

  assert.deepEqual(check.report.errors, [{ file: 'turns', code: 'missing_archive' }]);
  assert.equal(command('migrate', out, null, 1).error, 'history_inconsistent');
  await assert.rejects(HistoryClient.open(out), { code: 'history_inconsistent' });
  assert.equal(await fs.readFile(sidecar, 'utf8'), value);
  await assert.rejects(fs.stat(storagePaths(out).dir), { code: 'ENOENT' });
});

test('вложения проверяются без выдачи путей, отсутствующие ссылки остаются в архиве', async (t) => {
  const { root, dir, backup } = await sandbox(t);
  const uploads = path.join(root, 'attachments');
  const month = path.join(uploads, '2026-09');
  const uploaded = '0123456789ab-picture.png';
  const file = '2026-09-' + uploaded;
  const chat = {
    ...original,
    draftAttachments: [{ file: 'missing.bin' }, { file }],
    messages: [{
      role: 'user',
      attachments: [{ file: 'legacy.bin' }, { file }, { path: '/old' }, { file: '../outside' }],
    }],
  };

  await fs.mkdir(month, { recursive: true });
  await fs.writeFile(path.join(uploads, 'legacy.bin'), 'Старый файл');
  await fs.writeFile(path.join(month, uploaded), 'Фотография');
  await fs.writeFile(path.join(root, 'outside'), 'не вложение');
  await fs.writeFile(path.join(dir, 'item.json'), JSON.stringify(chat));

  const expected = {
    references: 6,
    missing: 2,
    unidentified: 1,
  };

  const reports = [command('migrate', root), command('backup', root, backup), command('verify', backup)];

  for (const result of reports) {
    assert.deepEqual(result.attachments, expected);
    assert.doesNotMatch(JSON.stringify(result), /picture|legacy.bin|missing.bin|outside/u);
  }

  assert.deepEqual(storedChat(backup, 'item')?.messages, chat.messages);
  await fs.unlink(path.join(uploads, 'legacy.bin'));
  assert.equal(command('verify', root).attachments.missing, 3);
  assert.equal(command('verify', backup).attachments.missing, 2);
});

test('verify сверяет служебные поля очень длинной реплики, даже когда карточка их не показывает',
  async (t) => {
    const { root, dir } = await sandbox(t);
    const messages = [
      { role: 'assistant', text: ' '.repeat(350000) + 'длинный 🪶 ответ' },
      { role: 'assistant', text: 'Следующий' },
    ];

    await fs.writeFile(path.join(dir, 'item.json'), JSON.stringify({ ...original, messages }));
    await migrateFixture(root);

    const db = await openDatabase(root);
    const { verifyDatabase } = await import('../../server/src/lib/chat/storage/verification.ts');

    try {
      assert.deepEqual(verifyDatabase(db), { chats: 1, messages: 2 });

      for (const sql of [
        `UPDATE messages SET text_json='"замена"' WHERE pos=0`,
        `UPDATE messages SET preview='"другое"' WHERE pos=0`,
        'UPDATE messages SET legacy_reply=legacy_reply+1 WHERE pos=0',
        'UPDATE text_lookup SET folded_offset=folded_offset+1',
        'UPDATE text_lookup SET raw_offset=raw_offset+1',
        'UPDATE text_lookup SET cased=1-cased',
        'UPDATE text_lookup SET mask=zeroblob(6656)',
        'DELETE FROM text_lookup',
      ]) {
        db.raw.exec('BEGIN IMMEDIATE');

        try {
          db.raw.exec(sql);
          assert.throws(() => verifyDatabase(db), sql);
        } finally {
          db.raw.exec('ROLLBACK');
        }
      }
    } finally {
      db.close();
    }
  });

test('повтор финала после смены сессии сверяет все попытки и экспортирует только видимые диапазоны',
  async (t) => {
    const { root, out, backup } = await sandbox(t);

    await migrateFixture(root);

    const client = await HistoryClient.open(root);
    const id = 'item';
    const runId = 'running';
    const note = {
      k: 'note',
      at: 1,
      text: 'Новая сессия',
    };
    const repeated = {
      k: 'tool',
      text: 'Испытание восстановления',
      at: 100,
    };
    const events = [note] as ChatStep[];
    const steps: ChatStep[] = [];

    for (const count of [402, 2, 501]) {
      const current: ChatStep[] = [];

      for (let i = 0; i < count; i++) {
        events.push(repeated);
        pushChatStep(current, repeated, 400, () => count);
      }

      steps.push(...current);
    }

    try {
      await client.call('events', {
        id,
        generation: '',
        batch: {
          runId,
          from: 0,
          events,
        },
      });

      const save = () => client.call('write', {
        id,
        now: 50,
        surface: 'chats',
        change: {
          type: 'final',
          final: {
            role: 'assistant',
            text: 'Готово',
            at: 123,
            turnId: 'turn',
            replay: true,
            runId,
            steps,
          },
        },
      });

      await save();

      const first = await client.call('page', { id, limit: 1 });

      await save();

      const second = await client.call('page', { id, limit: 1 });

      assert.deepEqual(first?.chat.messages?.[0]?.steps, steps);
      assert.equal(first?.version, second?.version);
      await client.call('verify', undefined);
    } finally {
      await client.close();
    }

    assert.equal(inspectHistory(root, (db) => db.get('SELECT count(*) AS n FROM steps')!.n), events.length);
    command('backup', root, backup);

    const result = command('export', backup, out);
    const exported = await json(path.join(out, '2026-09/item.json'));

    assert.deepEqual(exported.messages[0].steps, steps);
    assert.equal(result.projection.stepsOutsideWindows, 106);

    const db = await openDatabase(root);
    const { verifyDatabase } = await import('../../server/src/lib/chat/storage/verification.ts');

    try {
      db.run('DELETE FROM attempt_windows');
      assert.throws(() => verifyDatabase(db));
    } finally {
      db.close();
    }
  });

test('ошибка адреса переноса не создаёт базу или исключения Git в чужой непустой папке', async (t) => {
  const { out } = await sandbox(t);

  await fs.mkdir(out);
  await fs.writeFile(path.join(out, 'record.json'), '{"id":"item","messages":[]}');

  const before = await fs.stat(out);
  const report = command('dry-run', out, null, 1);

  assert.deepEqual(report.report.errors, [{ file: 'record.json', code: 'unknown_layout' }]);
  assert.equal(command('migrate', out, null, 1).error, 'history_layout');
  assert.equal((await fs.stat(out)).mode, before.mode);
  assert.deepEqual(await fs.readdir(out), ['record.json']);
});
