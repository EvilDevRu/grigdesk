// Загружается через --import только в рабочем потоке с искусственным архивом.
// Эмулируем два следующих выпуска, не меняя код, номер или схему поставляемой базы.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { isMainThread, workerData } from 'node:worker_threads';

import type { HistoryDatabase } from '../../../server/src/lib/chat/storage/database.ts';

const folder = new URL('../../../server/src/lib/chat/storage/', import.meta.url);
const { root, release, scenario } = workerData;

assert.ok(!isMainThread && Number.isSafeInteger(release));
assert.match(path.basename(root), /^history-schema-/);

const fixture = import.meta.url.endsWith('?future');

if (!fixture) {
  registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === new URL('schema.ts', folder).href && specifier === './schemaVersions.ts') {
        return { url: import.meta.url + '?future', shortCircuit: true };
      }

      return next(specifier, context);
    },
  });
}

/**
 * Первая операция намеренно неидемпотентна. Её повтор на той же версии
 * ловит как лишний вызов, так и потерю номера при завершении транзакции.
 */
function extend(db: HistoryDatabase) {
  Atomics.add(workerData.attempts, 0, 1);
  assert.equal(db.searchable, db.setting('fts') === 'pairs', 'режим поиска до первого нового шага');
  db.raw.exec("ALTER TABLE chats ADD COLUMN next_title TEXT NOT NULL DEFAULT ''");
  db.raw.exec('UPDATE chats SET next_title=id');
}

/**
 * Последняя операция зависит от первой. Ошибка и выход проверяют откат
 * всех изменений, включая уже выполненный ALTER TABLE и запись данных.
 */
function index(db: HistoryDatabase) {
  Atomics.add(workerData.attempts, 1, 1);
  db.raw.exec('CREATE INDEX next_title_index ON chats(next_title)');

  if (scenario === 'exit') {
    process.exit(79);
  }
  if (scenario === 'failure') {
    db.raw.exec("INSERT INTO drafts(chat,data) VALUES('missing','{}')");
  }
  if (scenario === 'full') {
    const limit = db.get('PRAGMA page_count')!.page_count;

    db.raw.exec('PRAGMA max_page_count=' + limit);
    db.raw.exec("INSERT INTO settings VALUES('no_space',zeroblob(1048576))");
  }
  if (scenario === 'identity') {
    db.set('id', 'invalid');
  }
  if (scenario === 'state') {
    db.set('state', 'sealing');
  }
  if (scenario === 'deletions') {
    db.set('deleted_count', '1');
  }
  if (scenario === 'search') {
    db.set('fts', 'invalid');
  }
}

const shipped = fixture
  ? (await import('../../../server/src/lib/chat/storage/schemaVersions.ts')).schemaVersions
  : [];

export const schemaVersions = [
  ...shipped,
  { version: release + 1, apply: extend },
  ...(scenario === 'first' ? [] : [{
    version: release + (scenario === 'gap' ? 3 : 2),
    apply: index,
  }]),
];
