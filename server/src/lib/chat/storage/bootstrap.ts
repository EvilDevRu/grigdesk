import { promises as fs } from 'node:fs';
import path from 'node:path';

import { writeDurableFile } from '../../durableFile.ts';
import { ChatHistoryError } from '../historyError.ts';
import { verifyDeletions } from './tombstones.ts';
import { HistoryDatabase } from './database.ts';
import { orphanedJournal, unexpectedLayout } from './inventory.ts';
import { regularFile } from './ownership.ts';
import { migrateArchive, syncDirectory } from './migration.ts';
import { MONTH, storagePaths } from './paths.ts';
import { checkSchema, createSchema, openActiveSchema } from './schema.ts';

/**
 * При нестыковке двух признаков активации нельзя ни открыть другой
 * архив, ни молча принять папку за новую установку.
 */
function mismatch() {
  return new ChatHistoryError('history_inconsistent', 'Проверьте целостность базы истории и её маркера.');
}

/**
 * Локальный маркер содержит только идентификатор базы. Публикация происходит
 * после всех проверок, прерванную фазу sealing завершает офлайн-команда.
 */
export async function activate(db: HistoryDatabase) {
  const paths = storagePaths(db.root);
  const marker = db.setting('id');

  if (!marker) {
    throw mismatch();
  }

  if (db.setting('state') !== 'sealing') {
    throw mismatch();
  }

  await writeDurableFile(paths.active, marker);
  db.transaction(() => db.set('state', 'active'));
}

/**
 * Наследуем защиту каталога от случайного добавления переписки в Git.
 * Собственный файл владельца не меняем и по ссылкам не переходим.
 */
async function protectArchive(root: string) {
  const file = path.join(root, '.gitignore');

  if (!await regularFile(file)) {
    await fs.writeFile(file, '*\n!.gitignore\n', {
      mode: 0o600,
      flag: 'wx',
      flush: true,
    });
    syncDirectory(root);
  }
}

/**
 * Сервер обновляет активную схему до приёма запросов. При повторном
 * подключении и проверке копии ожидаем уже готовую базу с известным UUID.
 * Импорт исходных JSON по-прежнему требует явного запуска migrate.
 */
export async function openDatabase(root: string, migrate = false, expectedId?: string) {
  const paths = storagePaths(root);
  const marker = await regularFile(paths.active);
  const activeId = marker?.size === 36 ? await fs.readFile(paths.active, 'utf8') : undefined;

  if (expectedId !== undefined && activeId !== expectedId) {
    throw mismatch();
  }

  const names = await fs.readdir(root);

  if (unexpectedLayout(names)) {
    throw new ChatHistoryError('history_layout', 'Укажите каталог помесячных историй чата.');
  }

  const original = names.some((name) =>
    MONTH.test(name) || name === 'meta.json' || name === 'deleted.json');
  const required = new ChatHistoryError(
    'history_migration_required',
    'Перед запуском сервера выполните офлайн-перенос истории чатов.',
    { statusCode: 503 },
  );

  if (original && !migrate && !marker) {
    throw required;
  }

  const found = names.includes(path.basename(paths.dir));

  if (found && !(await fs.lstat(paths.dir)).isDirectory()) {
    throw mismatch();
  }

  const stat = found ? await regularFile(paths.file) : null;

  if (!marker && !original && !stat?.size && orphanedJournal(root, names)) {
    throw mismatch();
  }
  if (marker && (!stat?.size || marker.size !== 36 || original)) {
    throw mismatch();
  }

  await fs.mkdir(paths.dir, {
    recursive: true,
    mode: 0o700,
  });

  if (!(await fs.lstat(paths.dir)).isDirectory()) {
    throw mismatch();
  }

  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (await regularFile(paths.file + suffix) && !stat) {
      throw mismatch();
    }
  }

  await protectArchive(root);

  const db = new HistoryDatabase(root, paths.file);

  try {
    await fs.chmod(paths.file, 0o600);

    // После SIGKILL во время создания схемы SQLite может восстановить
    // файл с одним служебным заголовком. Чужую непустую схему не трогаем.
    const empty = !marker && db.get('PRAGMA user_version')?.user_version === 0
      && !db.get('SELECT 1 FROM sqlite_schema LIMIT 1');

    if (empty && !await fs.lstat(paths.originals).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        throw error;
      }

      return false;
    })) {
      createSchema(db);
    } else if (activeId !== undefined && expectedId === undefined) {
      openActiveSchema(db, activeId);
    } else {
      checkSchema(db);
    }

    if (marker && db.setting('id') !== activeId) {
      throw mismatch();
    }

    if (db.setting('state') !== 'active') {
      if (!['importing', 'sealing'].includes(db.setting('state') || '')) {
        throw mismatch();
      }
      if (!migrate && (original || stat?.size)) {
        throw required;
      }

      db.report = migrateArchive(db);
      await activate(db);
      db.report.state = 'active';
    } else if (!marker) {
      throw mismatch();
    }

    verifyDeletions(db);
    db.startWal();

    return db;
  } catch (error) {
    db.close();

    throw error;
  }
}
