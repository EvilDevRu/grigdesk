import assert from 'node:assert/strict';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { Worker } from 'node:worker_threads';

import { HistoryClient } from '../../server/src/lib/chat/storage/client.ts';
import type { Response } from '../../server/src/lib/chat/storage/contract.ts';
import { HistoryDatabase } from '../../server/src/lib/chat/storage/database.ts';
import { claimHistory } from '../../server/src/lib/chat/storage/ownership.ts';
import { storagePaths } from '../../server/src/lib/chat/storage/paths.ts';
import { SCHEMA_VERSION } from '../../server/src/lib/chat/storage/schema.ts';
import { inspectHistory, seedChat, storedChat } from './helpers/history.mts';

const worker = new URL('../../server/src/lib/chat/storage/worker.ts', import.meta.url);
const fixture = new URL('./helpers/history-schema.mts', import.meta.url);

/**
 * Настоящий worker получает изменённую поставку только в своём потоке.
 * Как у клиента, блокировка удерживается до закрытия соединения SQLite.
 */
async function start(root: string, scenario = 'ok', options: Record<string, unknown> = {}) {
  // Счётчики остаются доступны даже при откате всех изменений в SQLite.
  const attempts = new Int32Array(new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT));
  const release = options.maintenance ? null : await claimHistory(root);

  try {
    const thread = new Worker(worker, {
      execArgv: ['--import', fixture.href],
      workerData: {
        root,
        release: SCHEMA_VERSION,
        scenario,
        attempts,
        ...options,
      },
    });

    try {
      const first = await new Promise<Response>((resolve, reject) => {
        thread.once('message', resolve);
        thread.once('error', reject);
        thread.once('exit', (code) => reject(new Error('worker exit ' + code)));
      });

      if (!first.failure && !options.maintenance) {
        const closed = once(thread, 'message');

        thread.postMessage({ id: 1, op: 'close' });
        assert.deepEqual((await closed)[0], { id: 1, result: undefined });
      }

      return { ...first, attempts: Array.from(attempts) };
    } finally {
      await thread.terminate();
    }
  } finally {
    release?.();
  }
}

/**
 * Стартуем с реальной текущей версии. Сравнение после обновления
 * охватывает исходные сообщения, шаги, черновик, ревизию и UUID архива.
 */
async function directory(t: TestContext, empty = false) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'history-schema-'));

  t.after(() => fs.rm(root, {
    force: true,
    recursive: true,
    maxRetries: 5,
  }));

  if (!empty) {
    await seedChat(root, {
      id: 'item',
      draft: 'Черновик',
      messages: [
        { role: 'user', text: 'Вопрос' },
        {
          role: 'assistant',
          text: 'Ответ',
          steps: [{
            k: 'text',
            text: 'Шаг',
            at: 1,
          }],
        },
      ],
    });
  }

  return root;
}

/**
 * Номер читаем независимо от поведения сервера. Проверяем следы
 * каждого из двух изменений, включая перенос значения в новый столбец.
 */
function state(root: string) {
  return inspectHistory(root, (db) => {
    const added = db.get("SELECT 1 FROM pragma_table_info('chats') WHERE name='next_title'");

    return {
      version: db.get('PRAGMA user_version')?.user_version,
      column: !!added,
      index: !!db.get("SELECT 1 FROM sqlite_schema WHERE name='next_title_index'"),
      value: added ? db.get('SELECT next_title FROM chats')?.next_title : undefined,
    };
  });
}

test('сервер сам применяет пропущенные версии один раз, старый выпуск не понижает схему', async (t) => {
  const root = await directory(t);
  const marker = await fs.readFile(storagePaths(root).active, 'utf8');
  const chat = storedChat(root, 'item');

  assert.ok(chat?.draft && chat.messages[1]?.steps);
  assert.equal(state(root).version, SCHEMA_VERSION);

  for (let count = 0; count < 2; count++) {
    const opened = await start(root);

    assert.equal(opened.result, marker);
    assert.deepEqual(opened.attempts, count ? [0, 0] : [1, 1]);
    assert.deepEqual(state(root), {
      version: SCHEMA_VERSION + 2,
      column: true,
      index: true,
      value: 'item',
    });
    assert.deepEqual(storedChat(root, 'item'), chat);
    assert.equal(await fs.readFile(storagePaths(root).active, 'utf8'), marker);
  }

  await assert.rejects(HistoryClient.open(root), { code: 'history_schema' });
  assert.equal(state(root).version, SCHEMA_VERSION + 2);
});

test('промежуточный выпуск пропускает ранее выполненное изменение', async (t) => {
  const root = await directory(t);
  const first = await start(root, 'first');

  assert.equal(first.failure, undefined);
  assert.deepEqual(first.attempts, [1, 0]);
  assert.equal(state(root).version, SCHEMA_VERSION + 1);
  assert.equal(state(root).index, false);

  const second = await start(root);

  assert.equal(second.failure, undefined);
  assert.deepEqual(second.attempts, [0, 1]);
  assert.equal(state(root).version, SCHEMA_VERSION + 2);
  assert.equal(state(root).index, true);
});

test('на пустой установке сразу создаётся полная схема нового выпуска', async (t) => {
  const root = await directory(t, true);

  assert.equal((await start(root)).failure, undefined);
  assert.deepEqual(state(root), {
    version: SCHEMA_VERSION + 2,
    column: true,
    index: true,
    value: undefined,
  });
});

test('ошибка в новом шаге не активирует пустую установку с чужим UUID', async (t) => {
  const root = await directory(t, true);
  const { active } = storagePaths(root);

  assert.equal((await start(root, 'identity')).failure?.code, 'history_inconsistent');
  await assert.rejects(fs.stat(active), { code: 'ENOENT' });
  assert.equal(state(root).version, 0);
  assert.equal((await start(root)).failure, undefined);
  assert.equal(state(root).version, SCHEMA_VERSION + 2);
});

const problems = {
  failure: 'history_io',
  exit: 'worker',
  identity: 'history_inconsistent',
  state: 'history_inconsistent',
  deletions: 'history_inconsistent',
  search: 'history_schema',
  gap: 'history_schema',
  full: 'ENOSPC',
};

for (const [scenario, code] of Object.entries(problems)) {
  test('срыв обновления сохраняет исходную версию, следующий старт повторяет всё — ' + scenario,
    async (t) => {
      const root = await directory(t);
      const before = state(root);
      const chat = storedChat(root, 'item');

      if (scenario === 'exit') {
        await assert.rejects(start(root, scenario), /worker exit 79/);
      } else {
        const failed = await start(root, scenario);

        assert.equal(failed.failure?.code, code, 'сервер открыл неполную или повреждённую схему');
        assert.deepEqual(failed.attempts, scenario === 'gap' ? [0, 0] : [1, 1]);

        if (scenario === 'full') {
          assert.equal(failed.failure?.statusCode, 507);
        }
      }

      assert.deepEqual(state(root), before);
      assert.deepEqual(storedChat(root, 'item'), chat);
      assert.equal((await start(root)).failure, undefined);
      assert.equal(state(root).version, SCHEMA_VERSION + 2);
    });
}

test('подмена маркера, сверка резервной копии и перезапуск канала не обновляют архив', async (t) => {
  const root = await directory(t);
  const marker = storagePaths(root).active;
  const id = await fs.readFile(marker, 'utf8');
  const before = state(root);

  await fs.writeFile(marker, '00000000-0000-0000-0000-000000000000');

  const wrong = await start(root);

  assert.equal(wrong.failure?.code, 'history_inconsistent');
  assert.deepEqual(wrong.attempts, [0, 0]);
  assert.deepEqual(state(root), before);
  await fs.writeFile(marker, id);

  const target = await directory(t, true);

  for (const op of ['verify', 'backup', 'export']) {
    const maintenance = {
      op,
      root,
      out: path.join(target, op),
    };
    const result = await start(root, 'ok', { maintenance });

    assert.equal(result.failure?.code, 'history_schema');
    assert.deepEqual(result.attempts, [0, 0]);
    assert.deepEqual(state(root), before);
  }

  const reconnect = await start(root, 'ok', { expectedId: id });

  assert.equal(reconnect.failure?.code, 'history_schema');
  assert.deepEqual(reconnect.attempts, [0, 0]);
  assert.deepEqual(state(root), before);
});

test('неизвестную нулевую версию с таблицами нельзя принять за чистую установку', async (t) => {
  const root = await directory(t);
  const db = new HistoryDatabase(root, storagePaths(root).file);

  try {
    db.raw.exec('PRAGMA user_version=0');
  } finally {
    db.close();
  }

  const before = state(root);

  assert.equal((await start(root)).failure?.code, 'history_schema');
  assert.deepEqual(state(root), before);
});
