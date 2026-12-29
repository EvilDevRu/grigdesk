import { createHash } from 'node:crypto';
import {
  closeSync, constants, lstatSync, openSync, opendirSync, readSync, readdirSync, statfsSync,
} from 'node:fs';
import path from 'node:path';

import { ChatHistoryError } from '../historyError.ts';
import type { ChatMeta } from '../historyStore.ts';
import type { MigrationReport } from './contract.ts';
import { isChatId } from './identity.ts';
import { InvalidHistory, JsonInput } from './jsonInput.ts';
import { MONTH } from './paths.ts';

export interface Original {
  path: string;
  file: string;
  id: string;
  bytes: number;
}

export interface Inventory {
  files: Original[];
  entries: string[];
  meta: ChatMeta;
  deleted: Map<string, number>;
  settings: Record<string, string>;
  report: MigrationReport;
}

/**
 * Один буфер на последовательную проверку оригинала. Отпечаток
 * сопоставляется с прочитанным при переносе до перемещения папки.
 */
export function fileHash(file: string) {
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  const hash = createHash('sha256');
  const bytes = Buffer.allocUnsafe(256 * 1024);

  try {
    for (let size = readSync(fd, bytes); size; size = readSync(fd, bytes)) {
      hash.update(bytes.subarray(0, size));
    }

    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}

/**
 * До появления нового файла проверяется доступный пользователю объём.
 * Запас не отменяет обработки SQLITE_FULL при конкуренции за место.
 */
export function spaceAt(root: string) {
  const { bavail, bsize } = statfsSync(root);

  return bavail * bsize;
}

/**
 * Перенос и публикация копии оставляют запас на журнал SQLite.
 * Если свободной ёмкости недостаточно, прерываемся до следующей записи.
 */
export function requireSpace(available: number, minimum: number) {
  if (available < minimum) {
    throw new ChatHistoryError('ENOSPC', 'Недостаточно места для переноса истории.', { statusCode: 507 });
  }
}

/**
 * Памятки читаем отдельно по одной записи. Даже после обратной выгрузки
 * многолетнего архива не создаём сверх карты вторую копию всего массива.
 */
function removedEntries(input: JsonInput, deleted: Map<string, number>) {
  const tokens = input.tokens;

  input.expect('[');

  while (input.peek() !== ']') {
    if (deleted.size) {
      input.expect(',');
    }

    input.tokens = 0;

    const item = input.field() as { id?: unknown; at?: unknown } | null;

    if (!isChatId(item?.id) || typeof item.at !== 'number'
      || !Number.isSafeInteger(item.at) || deleted.has(item.id)) {
      throw new InvalidHistory('invalid_tombstones');
    }

    deleted.set(item.id, item.at);
  }

  input.expect(']');
  input.tokens = tokens;
}

/**
 * Повреждённые настройки и памятки нельзя заменить пустым объектом.
 * Проверяем в том числе повторные имена, скрывающие удалённый ID.
 */
function setting(file: string, deleted?: Map<string, number>) {
  const stat = lstatSync(file);

  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32 * 1024 * 1024) {
    throw new InvalidHistory('unsafe_settings');
  }

  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));

  try {
    const input = new JsonInput(fd);
    const data: Record<string, unknown> = Object.create(null);
    let found = false;

    input.object((key) => {
      if (key === 'deleted' && deleted) {
        removedEntries(input, deleted);
        found = true;
      } else {
        data[key] = input.field();
      }
    });

    if (input.peek() || input.bytes !== stat.size) {
      throw new InvalidHistory('invalid_settings');
    }
    if (deleted && !found) {
      throw new InvalidHistory('invalid_tombstones');
    }

    return { data, hash: input.hash.digest('hex') };
  } finally {
    closeSync(fd);
  }
}

/**
 * Месяцы не смешиваются с папками вложений, привязок и журналов.
 * Ссылку или конфликт идентичности регистрируем, остальные файлы проверяем дальше.
 */
function inspectMonth(input: Inventory, dir: string, month: string, ids: Set<string>) {
  if (!lstatSync(dir).isDirectory()) {
    input.report.errors.push({ file: month, code: 'unsafe_month' });

    return;
  }

  for (const name of readdirSync(dir).sort()) {
    const file = month + '/' + name;
    const source = path.join(dir, name);
    const stat = lstatSync(source);

    if (!stat.isFile() || stat.nlink !== 1) {
      input.report.errors.push({ file, code: 'unsafe_file' });
      continue;
    }
    if (!name.endsWith('.json')) {
      continue;
    }

    const id = name.slice(0, -5);

    input.report.bytes += stat.size;
    input.report.files++;

    if (!isChatId(id) || ids.has(id)) {
      input.report.errors.push({ file, code: ids.has(id) ? 'duplicate_id' : 'invalid_id' });
      continue;
    }

    ids.add(id);
    input.files.push({
      path: source,
      file,
      id,
      bytes: stat.size,
    });
  }
}

/**
 * Корень данных и прежний общий файл нельзя считать пустой историей.
 * При ошибке пути не создаём схему и не переносим ни одного месяца.
 */
export function unexpectedLayout(names: string[]) {
  const misplaced = names.find((name) => name === 'chats' || name === 'chats.json');

  if (misplaced || names.some((name) => MONTH.test(name) || name === 'meta.json'
    || name === 'deleted.json' || name === '.history-v2' || name === '.history-active')) {
    return misplaced;
  }

  // Новая установка может уже содержать каталоги соседних служб.
  // Произвольный непустой каталог ошибочно считать новым хранилищем.
  const auxiliary = new Set([
    '.gitignore', '.history-owner.sqlite', '.bindings', 'attachments', 'project-workspaces.json',
    'turns', 'turn-results', 'in-turn', 'in-turn-assistant', 'pending', 'scheduled-turns', '.DS_Store',
  ]);

  return names.find((name) => !auxiliary.has(name));
}

/**
 * При копировании без скрытых файлов теряются сразу база и маркер.
 * Сохранившийся журнал закрывает путь к автоматической пустой установке.
 * Достаточно первого элемента в папке, содержимое файлов не читаем.
 */
export function orphanedJournal(root: string, names: string[]) {
  const journals = ['turns', 'turn-results', 'in-turn', 'in-turn-assistant', 'pending', 'scheduled-turns'];

  for (const name of journals) {
    if (!names.includes(name)) {
      continue;
    }

    const file = path.join(root, name);

    if (!lstatSync(file).isDirectory()) {
      return name;
    }

    const dir = opendirSync(file);

    try {
      if (dir.readSync()) {
        return name;
      }
    } finally {
      dir.closeSync();
    }
  }
}

/**
 * Инвентарь содержит только относительные пути, размеры и настройки.
 * При продолжении sealing каждый вход должен находиться ровно в одном месте.
 */
export function inventory(root: string, originals?: string): Inventory {
  const ids = new Set<string>();
  const input: Inventory = {
    files: [],
    entries: [],
    meta: {},
    settings: {},
    deleted: new Map(),
    report: {
      files: 0,
      imported: 0,
      reused: 0,
      messages: 0,
      bytes: 0,
      available: spaceAt(root),
      required: 0,
      errors: [],
      state: 'importing',
    },
  };

  for (const parent of originals ? [root, originals] : [root]) {
    const names = readdirSync(parent).sort();
    const wrong = unexpectedLayout(names);

    if (wrong) {
      input.report.errors.push({ file: wrong, code: 'unknown_layout' });
    }

    for (const name of names) {
      if (!MONTH.test(name) && !['meta.json', 'deleted.json'].includes(name)) {
        continue;
      }

      const file = path.join(parent, name);

      if (input.entries.includes(name)) {
        input.report.errors.push({ file: name, code: 'duplicate_entry' });
        continue;
      }

      input.entries.push(name);

      if (MONTH.test(name)) {
        inspectMonth(input, file, name, ids);
        continue;
      }

      try {
        const { data, hash } = setting(file, name === 'deleted.json' ? input.deleted : undefined);

        input.settings[name] = hash;

        if (name === 'meta.json') {
          input.meta = data;
        }
      } catch (error) {
        if (!(error instanceof InvalidHistory)) {
          throw error;
        }

        input.report.errors.push({ file: name, code: error.message });
      }
    }
  }

  for (const { id, file } of input.files) {
    if (input.deleted.has(id)) {
      input.report.errors.push({ file, code: 'deleted_conflict' });
    }
  }

  input.report.required = input.report.bytes * 2 + input.report.files * 8192 + 64 * 1024 ** 2;

  return input;
}
