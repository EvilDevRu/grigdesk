import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';

import { HistoryDatabase } from '../../server/src/lib/chat/storage/database.ts';
import { claimHistory, OWNER_FILE } from '../../server/src/lib/chat/storage/ownership.ts';
import { checkSchema, createSchema } from '../../server/src/lib/chat/storage/schema.ts';

/**
 * Синтетическая папка принадлежит только одному тесту. Дочерние процессы
 * получают физический путь явно и не читают окружение рабочего сервера.
 */
async function scratch(t: TestContext) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'history-worker-')));

  t.after(() => fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
  }));

  return root;
}

/**
 * Владелец ждёт завершения процесса, чтобы освободить lock без finally.
 * Сигнал готовности приходит после попытки захвата каталога.
 */
function contender(t: TestContext, root: string) {
  const entry = new URL('../../server/src/lib/chat/storage/ownership.ts', import.meta.url);
  const code = `
    import { claimHistory } from '${entry.href}';

    try {
      const release = await claimHistory(process.argv[1]);

      process.send('owner');
      process.on('message', () => release());
    } catch (error) {
      process.send(error.code);
    }
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, root], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });

  t.after(() => {
    if (child.exitCode === null && !child.signalCode) {
      child.kill('SIGKILL');
    }
  });

  return child;
}

test('временное чтение файла владения оставляет место одному писателю', {
  timeout: 10000,
}, async (t) => {
  const dir = await scratch(t);
  const reader = new DatabaseSync(path.join(dir, OWNER_FILE));

  try {
    // Удерживаем промежуток, в котором второй претендент ещё читает схему.
    // Реальные владельцы работают в других процессах и не делят дескрипторы.
    reader.exec('BEGIN; SELECT count(*) FROM sqlite_schema');

    const first = contender(t, dir);

    assert.equal((await once(first, 'message'))[0], 'owner', 'первый владелец при чужом чтении');

    const other = contender(t, dir);

    assert.equal((await once(other, 'message'))[0], 'history_busy');

    const exited = once(first, 'exit');

    first.kill('SIGKILL');
    await exited;
  } finally {
    reader.close();
  }
});

test('блокировка одного каталога переживает остановку конкурента и освобождается ядром', {
  timeout: 10000,
}, async (t) => {
  const dir = await scratch(t);
  const a = contender(t, dir);
  const b = contender(t, dir);
  const [left, right] = await Promise.all([once(a, 'message'), once(b, 'message')]);

  assert.deepEqual([left[0], right[0]].sort(), ['history_busy', 'owner']);

  const active = left[0] === 'owner' ? a : b;

  await assert.rejects(claimHistory(dir), { code: 'history_busy' });

  const exited = once(active, 'exit');

  active.kill('SIGKILL');
  await exited;

  const release = await claimHistory(dir);

  try {
    await assert.rejects(claimHistory(dir), { code: 'history_busy' });
    assert.equal((await fs.stat(path.join(dir, OWNER_FILE))).size, 0);
  } finally {
    release();
  }
});

test('ошибка после первого изменения откатывает всё, подтверждённая версия переживает checkpoint',
  async (t) => {
    const dir = await scratch(t);
    const file = path.join(dir, 'history.sqlite');
    const storage = new HistoryDatabase(dir, file);

    try {
      createSchema(storage);
      storage.startWal();
      storage.transaction(() => storage.set('meta', '{"activeId":"first"}'));

      assert.throws(() => storage.transaction(() => {
        storage.set('meta', '{}');
        storage.run("INSERT INTO drafts(chat,data) VALUES ('missing','{}')");
      }), /FOREIGN KEY/);

      assert.equal(storage.setting('meta'), '{"activeId":"first"}');
      storage.checkpoint();
      assert.equal((await fs.stat(file + '-wal')).size, 0);
    } finally {
      storage.close();
    }

    const reopened = new HistoryDatabase(dir, file);

    try {
      checkSchema(reopened);
      assert.equal(reopened.setting('meta'), '{"activeId":"first"}');
      assert.equal(reopened.get('PRAGMA integrity_check')!.integrity_check, 'ok');
    } finally {
      reopened.close();
    }
  });

test('авария worker не отдаёт каталог конкуренту и отклоняет все ожидающие запросы', async (t) => {
  const { HistoryClient } = await import('../../server/src/lib/chat/storage/client.ts');
  const root = await scratch(t);
  const client = await HistoryClient.open(root);

  try {
    assert.equal((await client.call('stats', undefined)).wal, true);

    const worker = client['channel'].worker;
    const calls = Array.from({ length: 64 }, () => client.call('stats', undefined));
    const outcomes = Promise.allSettled(calls);

    await worker.terminate();

    const rejected = (await outcomes).filter((result) => result.status === 'rejected');

    assert.ok(rejected.length);
    assert.ok(rejected.every((result) => result.reason.code === 'history_uncertain'));
    await assert.rejects(HistoryClient.open(root), { code: 'history_busy' });
    assert.equal((await client.call('stats', undefined)).wal, true);
    await client.call('checkpoint', undefined);
  } finally {
    await client.close();
  }
});

for (const missing of [true, false]) {
  const operation = missing ? 'пропавшую' : 'чужую';

  test(`перезапуск worker не принимает ${operation} базу вместе с маркером за свой архив`, async (t) => {
    const { HistoryClient } = await import('../../server/src/lib/chat/storage/client.ts');
    const root = await scratch(t);
    const spare = await scratch(t);
    const current = await HistoryClient.open(root);
    const other = await HistoryClient.open(spare);

    await other.close();
    await current['channel'].worker.terminate();

    try {
      for (const name of ['.history-v2', '.history-active']) {
        await fs.rename(path.join(root, name), path.join(root, name + '-saved'));

        if (!missing) {
          await fs.rename(path.join(spare, name), path.join(root, name));
        }
      }

      await assert.rejects(current.call('saveMeta', { activeId: 'other' }), { code: 'history_inconsistent' });

      if (missing) {
        await assert.rejects(fs.stat(path.join(root, '.history-v2')), { code: 'ENOENT' });
      }
    } finally {
      await current.close();
    }
  });
}

test('параллельные авторы используют общий COMMIT и отдельные точки отката до чтения', async (t) => {
  const { HistoryClient } = await import('../../server/src/lib/chat/storage/client.ts');
  const root = await scratch(t);
  const client = await HistoryClient.open(root);
  const create = (id: string) => client.call('write', {
    id,
    now: 1,
    surface: 'chats',
    change: { type: 'create', seed: { id } },
  });

  try {
    const before = await client.call('stats', undefined);
    const pending = Array.from({ length: 64 }, (_, n) => create('worker-' + n));
    const conflict = client.call('events', {
      id: 'worker-1',
      generation: '',
      batch: {
        runId: 'invalid',
        from: 4,
        events: [{ k: 'res', at: 1 }],
      },
    });
    const check = assert.rejects(conflict, { code: 'history_step_conflict' });
    const first = client.call('snapshot', 'worker-1');
    const accepted = client.call('events', {
      id: 'worker-1',
      generation: '',
      batch: {
        runId: 'valid',
        from: 0,
        events: [{ k: 'res', at: 2 }],
      },
    });

    await Promise.all([...pending, check, accepted]);
    assert.equal((await first)?.chat.revision, 1);

    const after = await client.call('stats', undefined);

    assert.ok(after.commits - before.commits < pending.length, 'все запросы ждут отдельный fsync');
    assert.equal((await client.call('verify', undefined)).chats, 64);
  } finally {
    await client.close();
  }

  const db = new HistoryDatabase(root, path.join(root, '.history-v2/history.sqlite'));

  try {
    assert.equal(db.get('SELECT count(*) AS n FROM turns')!.n, 1);
    assert.equal(db.get('SELECT count(*) AS n FROM steps')!.n, 1);
  } finally {
    db.close();
  }
});

test('длительная серия независимых транзакций ограничивает WAL и подтверждает последнюю запись',
  async (t) => {
    const { HistoryClient } = await import('../../server/src/lib/chat/storage/client.ts');
    const { storagePaths } = await import('../../server/src/lib/chat/storage/paths.ts');
    const root = await scratch(t);
    const file = storagePaths(root).file;
    const client = await HistoryClient.open(root);
    const id = 'active';
    const draft = 'a'.repeat(128 * 1024);
    let largest = 0;
    let version = '';

    try {
      await client.call('checkpoint', undefined);

      for (let i = 0; i < 128; i++) {
        const { receipt } = await client.call('write', {
          id,
          change: {
            type: 'edit',
            base: version,
            patch: { draft: draft + i },
          },
          now: 100 + i,
          surface: 'chats',
        });

        version = receipt.version;
        largest = Math.max(largest, (await fs.stat(file + '-wal')).size);
      }

      assert.ok(largest > 0 && largest <= 8 * 1024 ** 2, String(largest));
      await client.call('checkpoint', undefined);
      assert.equal((await fs.stat(file + '-wal')).size, 0);
    } finally {
      await client.close();
    }

    const reopened = await HistoryClient.open(root);

    try {
      const row = await reopened.call('snapshot', id);

      assert.equal(row?.version, version);
      assert.equal(row?.chat.draft === draft + 127, true);
      assert.equal(row?.chat.revision, 128);
    } finally {
      await reopened.close();
    }
  });

test('лимит одновременных выдач переживает смену worker и сбрасывается только новым владельцем',
  async (t) => {
    const { HistoryClient } = await import('../../server/src/lib/chat/storage/client.ts');
    const { storagePaths } = await import('../../server/src/lib/chat/storage/paths.ts');
    const root = await scratch(t);
    const client = await HistoryClient.open(root);
    const id = 'spooled';
    const dir = storagePaths(root).spool;
    const page = () => client.call('page', { id, web: true });
    const text = 'д'.repeat(300000);

    try {
      await client.call('write', {
        id,
        now: 1,
        surface: 'chats',
        change: {
          type: 'user',
          message: {
            role: 'user',
            turnId: 'old-question',
            sentAt: 1,
            text,
          },
        },
      });

      const pages = await Promise.all(Array.from({ length: 8 }, page));

      await assert.rejects(page(), { code: 'history_capacity', statusCode: 503 });
      await client['channel'].worker.terminate();
      await assert.rejects(page(), { code: 'history_capacity' });
      assert.equal((await fs.readdir(dir)).length, 8);

      for (const response of pages) {
        const { file, size } = response!.spool!;
        const data = await fs.readFile(file);

        assert.equal(data.length, size);
        assert.equal(JSON.parse(data.toString('utf8'))[0].text, text);
      }

      await fs.unlink(pages[0]!.spool!.file);
      assert.ok((await page())?.spool);
    } finally {
      await client.close();
    }

    const next = await HistoryClient.open(root);

    try {
      assert.deepEqual(await fs.readdir(dir), []);
      assert.equal((await next.call('verify', undefined)).messages, 1);
    } finally {
      await next.close();
    }
  });

test('уборка выдач сохраняет посторонний файл даже при похожем имени', async (t) => {
  const { HistoryClient } = await import('../../server/src/lib/chat/storage/client.ts');
  const { storagePaths } = await import('../../server/src/lib/chat/storage/paths.ts');
  const root = await scratch(t);
  const client = await HistoryClient.open(root);

  await client.close();

  const file = path.join(storagePaths(root).spool, 'a'.repeat(36) + '.json');

  await fs.writeFile(file, '{}');
  await assert.rejects(HistoryClient.open(root), { code: 'history_path' });
  assert.equal(await fs.readFile(file, 'utf8'), '{}');
});
