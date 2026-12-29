import { createHash } from 'node:crypto';
import {
  chmodSync, closeSync, constants, copyFileSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, opendirSync, realpathSync, renameSync, rmSync, writeSync,
} from 'node:fs';
import path from 'node:path';

import { ChatHistoryError } from '../historyError.ts';
import { fileHash, requireSpace, spaceAt } from './inventory.ts';
import { syncDirectory } from './migration.ts';
import { OWNER_FILE } from './ownership.ts';
import { storagePaths } from './paths.ts';
import { mismatch } from './verification.ts';

const RESERVE = 64 * 1024 ** 2;

interface Tree {
  root: string;
  legacy: boolean;
  rewrite?: (source: string, target: string) => boolean;
}

/**
 * Ошибка одна для всех отказов при обходе каталога.
 * В публичный отчёт не включаем локальные имена файлов и цели ссылок.
 */
export function unsafePath() {
  return new ChatHistoryError('history_path', 'Нужны обычные файлы и каталоги без ссылок.');
}

function destinationError() {
  return new ChatHistoryError('history_destination', 'Укажите отдельную новую папку вне источника.');
}

/**
 * Проверяем через lstat, чтобы даже висячая ссылка не считалась
 * свободным именем. Путь назначения определяется физическим родителем.
 */
function destination(root: string, out: string) {
  const parent = realpathSync(path.dirname(out));
  const file = path.join(parent, path.basename(out));
  const relative = path.relative(root, file);

  if (!relative || !(path.isAbsolute(relative) || relative.startsWith('..' + path.sep))) {
    throw destinationError();
  }

  try {
    lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return file;
    }

    throw error;
  }

  throw destinationError();
}

/**
 * Приватный каталог публикуется одним rename в пределах одной ФС.
 * Убираем при отказе только созданный этой попыткой временный каталог.
 */
export async function publishTree(
  root: string, out: string, bytes: number, populate: (folder: string) => Promise<void>,
) {
  const file = destination(root, out);
  const parent = path.dirname(file);

  requireSpace(spaceAt(parent), bytes + RESERVE);

  const folder = mkdtempSync(path.join(parent, '.history-pending-'));
  let published = false;

  try {
    await populate(folder);
    syncDirectory(folder);
    destination(root, file);
    renameSync(folder, file);
    published = true;
    syncDirectory(parent);
  } finally {
    if (!published) {
      rmSync(folder, { recursive: true, force: true });
    }
  }
}

/**
 * База копируется только на остановленной записи после checkpoint(TRUNCATE).
 * Дескриптор владельца, временные ответы и служебные файлы WAL непереносимы.
 */
function skip(tree: Tree, entry: string) {
  const paths = storagePaths(tree.root);

  const owner = path.join(tree.root, OWNER_FILE);

  if (['', '-journal', '-shm', '-wal'].some((suffix) => entry === owner + suffix)) {
    return true;
  }
  if (tree.legacy) {
    return entry === paths.dir || entry === paths.active || entry === path.join(tree.root, '.web-heads.json');
  }

  return entry === paths.spool || entry === paths.file + '-shm' || entry === paths.file + '-wal';
}

/**
 * Копируем байты из источника с отдельной проверкой назначения.
 * Размер и ctime также ловят изменение одновременным старым процессом.
 */
function copyVerified(source: string, target: string) {
  const before = lstatSync(source);

  copyFileSync(source, target, constants.COPYFILE_EXCL);
  chmodSync(target, 0o600);

  const fd = openSync(target, 'r+');

  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }

  const hash = fileHash(target);
  const expected = fileHash(source);
  const end = lstatSync(source);

  if (hash !== expected || before.ctimeMs !== end.ctimeMs || before.ino !== end.ino
    || before.size !== end.size) {
    throw mismatch();
  }
}

/**
 * Одинаковый обход для оценки места и переноса. Копируем и неизвестные
 * служебные каталоги, но никогда не разыменовываем ссылки на внешние данные.
 */
export function copyTree(tree: Tree, target?: string, directory = tree.root): number {
  const source = opendirSync(directory);
  let bytes = 0;

  try {
    for (let item = source.readSync(); item; item = source.readSync()) {
      const file = path.join(directory, item.name);

      if (skip(tree, file)) {
        continue;
      }

      const stat = lstatSync(file);
      const output = target && path.join(target, item.name);

      if (stat.isDirectory()) {
        if (output) {
          mkdirSync(output, { mode: 0o700 });
        }

        bytes += copyTree(tree, output, file);
      } else if (stat.isFile() && stat.nlink === 1) {
        bytes += stat.size;

        if (output && !tree.rewrite?.(file, output)) {
          copyVerified(file, output);
        }
      } else {
        throw unsafePath();
      }
    }
  } finally {
    source.closeSync();
  }

  if (target) {
    syncDirectory(target);
  }

  return bytes;
}

/**
 * Запись идёт ограниченными частями. Обрабатываем короткую запись,
 * а вызывающий сверяет SHA-256 по независимому проходу результирующего файла.
 */
export function writeParts(file: string, parts: Iterable<string>) {
  const hash = createHash('sha256');
  const fd = openSync(file, 'wx', 0o600);

  try {
    for (const piece of parts) {
      const data = Buffer.from(piece);

      hash.update(data);

      for (let offset = 0; offset < data.length;) {
        const size = writeSync(fd, data, offset, data.length - offset);

        if (!size) {
          throw new Error('Неполная запись истории.');
        }

        offset += size;
      }
    }

    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }

  return hash.digest('hex');
}
