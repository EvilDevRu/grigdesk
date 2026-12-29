import { createHash } from 'node:crypto';
import {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, renameSync,
} from 'node:fs';
import path from 'node:path';

import { canonicalJson } from '../../../../../shared/lib/canonicalJson.ts';
import { sha256 } from '../../../../../shared/node/hash.ts';
import { ChatHistoryError } from '../historyError.ts';
import type { MigrationReport } from './contract.ts';
import type { HistoryDatabase } from './database.ts';
import { rememberDeletion } from './tombstones.ts';
import { fileHash, inventory, orphanedJournal, requireSpace, spaceAt } from './inventory.ts';
import type { Inventory, Original } from './inventory.ts';
import { InvalidHistory } from './jsonInput.ts';
import { readLegacy } from './legacyReader.ts';
import { insertMessage } from './messages.ts';
import { storagePaths } from './paths.ts';
import { textSink } from './payload.ts';
import { newTape, publish } from './repository.ts';
import { manifestHash, mismatch, verifyDatabase, verifyTape } from './verification.ts';
import type { Receipt } from './verification.ts';

/**
 * Сбой исходного JSON не отменяет проверку остальных файлов.
 * Ошибка I/O или SQLite останавливает работу с сохранёнными квитанциями.
 */
function checkEach(input: Inventory, operation: (file: Original) => number) {
  for (const original of input.files) {
    try {
      input.report.messages += operation(original);
    } catch (error) {
      if (!(error instanceof InvalidHistory)) {
        throw error;
      }

      input.report.errors.push({ file: original.file, code: error.message });
    }
  }
}

/**
 * Пробная проверка не создаёт ни базы, ни блокировки, ни отчёта в папке
 * данных. Размер — оценка с запасом, свободное место проверяется и в migrate.
 */
export function dryRun(root: string) {
  const input = inventory(root);

  input.report.state = 'dry-run';

  if (!input.entries.length) {
    const file = orphanedJournal(root, readdirSync(root));

    if (file) {
      input.report.errors.push({ file, code: 'missing_archive' });
    }
  }

  checkEach(input, (file) => {
    const source = readLegacy(file.path);

    if (source.metadata.id !== file.id) {
      throw new InvalidHistory('id_mismatch');
    }

    return source.messages;
  });

  if (input.report.available < input.report.required) {
    input.report.errors.push({ file: '', code: 'ENOSPC' });
  }

  return input.report;
}

/**
 * Квитанция не может опередить последнее сообщение. При обрыве
 * SQLite отбрасывает незаконченный файл вместе с его индексами.
 */
function transfer(db: HistoryDatabase, file: Original) {
  const tape = newTape(db);
  const legacy = createHash('sha256').update('[');
  const sink = textSink(db);
  let pos = 0;

  const source = readLegacy(file.path, {
    onText: sink.append,
    onMessage(row, large) {
      insertMessage(db, tape, pos++, row, {
        id: sink.take(),
        large,
        legacy,
      });
    },
  });

  if (source.metadata.id !== file.id || file.bytes !== source.bytes) {
    throw new InvalidHistory('id_mismatch');
  }

  const receipt: Receipt = {
    chat: file.id,
    file: file.file,
    hash: source.hash,
    bytes: source.bytes,
    digest: source.digest,
    metadata: sha256(canonicalJson(source.metadata)),
    messages: source.messages,
  };

  publish(db, tape, source.metadata, undefined, receipt.hash);
  verifyTape(db, file.id, receipt);
  db.run(`INSERT INTO migrations(file,hash,chat,bytes,messages,digest,metadata)
    VALUES(?,?,?,?,?,?,?)`, file.file, receipt.hash, file.id, source.bytes, receipt.messages,
  receipt.digest, receipt.metadata);

  return source.messages;
}

/**
 * После сбоя доверяем лишь той квитанции, у которой сохранился исходный
 * файл с тем же хэшем. Изменённые и пропавшие данные требуют разбирательства.
 */
function resume(db: HistoryDatabase, input: Inventory) {
  const known = Number(db.get('SELECT count(*) AS n FROM migrations')!.n);

  if (!known) {
    requireSpace(input.report.available, input.report.required);
  }

  for (const files of batches(input.files)) {
    db.transaction(() => checkEach({ ...input, files }, (file) => restore(db, input, file)));
  }

  if (known !== input.report.reused && !input.report.errors.length) {
    input.report.errors.push({ file: '', code: 'source_missing' });
  }

  if (input.report.errors.length) {
    throw new ChatHistoryError('history_invalid', 'Ошибки переноса истории. Исходные данные сохранены.', {
      conflicts: [input.report],
    });
  }
}

/**
 * Один fsync на несколько маленьких документов. После аварии повторится
 * максимум одна порция. Крупный файл всегда остаётся в своей транзакции.
 */
function* batches(files: Original[]) {
  let batch: Original[] = [];
  let bytes = 0;

  for (const file of files) {
    if (batch.length && (batch.length >= 64 || bytes + file.bytes > 8 * 1024 ** 2)) {
      yield batch;
      bytes = 0;
      batch = [];
    }

    batch.push(file);
    bytes += file.bytes;
  }

  if (batch.length) {
    yield batch;
  }
}

/**
 * Проверки состояния и дискового запаса действуют для каждого файла.
 * Локальный откат нужен только при вставке ещё не перенесённой истории.
 */
function restore(db: HistoryDatabase, input: Inventory, file: Original) {
  const receipt = db.get<Receipt>('SELECT * FROM migrations WHERE chat=?', file.id);

  if (receipt) {
    if (receipt.file !== file.file || receipt.bytes !== file.bytes || receipt.hash !== fileHash(file.path)) {
      throw new InvalidHistory('file_changed');
    }

    verifyTape(db, file.id, receipt);
    input.report.reused++;

    return receipt.messages;
  }

  requireSpace(spaceAt(db.root), file.bytes * 2 + 32 * 1024 ** 2);

  const messages = db.savepoint(() => transfer(db, file));

  input.report.imported++;

  return messages;
}

/**
 * Снимок перед переключением сверяется заново после перемещения.
 * Каждому файлу соответствует одна строка базы. Конфликтов с удалёнными id нет.
 */
function validateSources(db: HistoryDatabase, input: Inventory) {
  if (input.report.errors.length
    || db.setting('source_settings') !== canonicalJson(input.settings)
    || db.setting('source_names') !== JSON.stringify(input.entries.sort())
    || input.files.length !== db.get('SELECT count(*) AS n FROM migrations')!.n) {
    throw mismatch();
  }

  for (const [id, at] of input.deleted) {
    if (!db.get('SELECT 1 FROM tombstones WHERE id=? AND deleted_at=?', id, at)) {
      throw mismatch();
    }
  }

  for (const original of input.files) {
    const receipt = db.get<Receipt>('SELECT * FROM migrations WHERE file=?', original.file);

    if (!receipt || receipt.chat !== original.id || receipt.bytes !== original.bytes
      || receipt.hash !== fileHash(original.path)) {
      throw mismatch();
    }

    input.report.messages += receipt.messages;
  }
}

/**
 * Отдельная проверка архивных исходников не сравнивает их с текущими
 * сообщениями, которые могли измениться или быть удалены за время работы.
 * Сервер отдаёт ленту и без оригиналов, поэтому их пропажа — не сбой диска:
 * оператор должен увидеть причину отказа verify, backup и export.
 */
export function verifyOriginals(db: HistoryDatabase) {
  const { originals } = storagePaths(db.root);

  if (!existsSync(originals)) {
    throw new ChatHistoryError(
      'history_originals',
      'Проверенные оригиналы историй отсутствуют. Восстановите .history-v2/legacy из резервной копии.',
    );
  }

  if (!lstatSync(originals).isDirectory()) {
    throw mismatch();
  }

  const input = inventory(db.root, originals);

  validateSources(db, input);

  return input.report;
}

/**
 * На системах с fsync каталогов гарантируем сохранность обеих сторон
 * rename. В Windows Node не предоставляет дескриптор для синхронизации папки.
 */
export function syncDirectory(directory: string) {
  if (process.platform === 'win32') {
    return;
  }

  const fd = openSync(directory, 'r');

  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Перемещаем байты без повторного копирования и удаления. При обрыве
 * очередной проход принимает ровно один из двух путей каждой исходной папки.
 */
function archiveOriginals(db: HistoryDatabase, resuming: boolean) {
  const paths = storagePaths(db.root);

  mkdirSync(paths.originals, { recursive: true, mode: 0o700 });

  if (!lstatSync(paths.originals).isDirectory()) {
    throw mismatch();
  }

  syncDirectory(paths.dir);

  const input = inventory(db.root, paths.originals);

  validateSources(db, input);

  if (resuming) {
    for (const receipt of db.rows<Receipt>('SELECT * FROM migrations')) {
      verifyTape(db, receipt.chat, receipt);
    }
  }

  for (const name of input.entries) {
    const from = path.join(db.root, name);
    const to = path.join(paths.originals, name);

    if (existsSync(from)) {
      if (existsSync(to)) {
        throw mismatch();
      }

      renameSync(from, to);
      syncDirectory(paths.originals);
      syncDirectory(db.root);
    }
  }

  validateSources(db, inventory(db.root, paths.originals));

  return input.report;
}

/**
 * До фазы sealing файлы не перемещаются вообще. Дальше возможна
 * только проверенная доработка того же набора до активации.
 */
export function migrateArchive(db: HistoryDatabase): MigrationReport {
  const resuming = db.setting('state') === 'sealing';
  const input = resuming ? null : inventory(db.root);

  if (input) {
    resume(db, input);

    if (verifyDatabase(db, false).chats !== input.files.length) {
      throw mismatch();
    }

    db.transaction(() => {
      db.set('source_names', JSON.stringify(input.entries.sort()));
      db.set('source_settings', canonicalJson(input.settings));
      db.set('source_hash', manifestHash(db));
      db.setMeta(JSON.stringify(input.meta));

      for (const [id, at] of input.deleted) {
        rememberDeletion(db, id, at);
      }

      db.set('state', 'sealing');
    });
  }

  if (resuming && db.setting('source_hash') !== manifestHash(db)) {
    throw mismatch();
  }

  const report = archiveOriginals(db, resuming);

  if (verifyDatabase(db, false).chats !== report.files) {
    throw mismatch();
  }

  if (resuming) {
    report.reused = report.files;
  }

  return input?.report ?? report;
}
