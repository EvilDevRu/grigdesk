import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { canonicalJson } from '../../../../../shared/lib/canonicalJson.ts';
import { ChatHistoryError } from '../historyError.ts';
import { isTurnEntry } from '../turnLedger.ts';
import { admissionState } from './admissions.ts';
import { copyTree, publishTree, writeParts } from './archiveFiles.ts';
import type { HistoryDatabase } from './database.ts';
import { isChatId } from './identity.ts';
import { fileHash, inventory } from './inventory.ts';
import { readLegacy } from './legacyReader.ts';
import { syncDirectory } from './migration.ts';
import { MONTH } from './paths.ts';
import { materialize, messageParts } from './payload.ts';
import type { MessageRow } from './payload.ts';
import { snapshot } from './repository.ts';
import type { RecordSnapshot } from './repository.ts';
import { mismatch } from './verification.ts';

function conflict() {
  return new ChatHistoryError('turn_conflict', 'Не удалось однозначно сверить журнал приёма ходов.');
}

/**
 * Старая версия принимает queued за принятый вопрос. Никогда не передаём
 * ей неподтверждённый резерв. Файл внутри действующего v2 не меняется.
 */
function rewriteTurn(db: HistoryDatabase, source: string, target: string) {
  if (path.dirname(source) !== path.join(db.root, 'turns') || !source.endsWith('.json')) {
    return false;
  }

  let record: unknown;

  try {
    if (lstatSync(source).size > 32 * 1024 ** 2) {
      throw conflict();
    }

    record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(source)));
  } catch {
    throw conflict();
  }

  if (!isTurnEntry(record) || path.basename(source) !== record.turnId + '.json'
    || !isChatId(record.chatKey)) {
    throw conflict();
  }
  if (!('reservation' in record)) {
    return false;
  }

  const { reservation: _reservation, ...entry } = record;

  const result = admissionState(db, entry);

  if (result === 'conflict') {
    throw conflict();
  }
  if (result === 'absent') {
    return true;
  }
  if (result === 'obsolete') {
    entry.state = 'done';
    entry.finishedAt = Date.now();
    entry.outcome = 'interrupted';
    delete entry.userText;
    delete entry.attachments;
  }

  if (writeParts(target, [JSON.stringify(entry)]) !== fileHash(target)) {
    throw mismatch();
  }

  return true;
}

/**
 * Экспортируем исходные поля, включая видимые в старом API снимки шагов
 * каждого блока. Длинное тело читаем по частям без склейки на стороне сервера.
 */
function* legacyParts(db: HistoryDatabase, record: RecordSnapshot) {
  yield JSON.stringify(record.chat).slice(0, -1) + ',"messages":[';

  const rows = db.rows<MessageRow>('SELECT * FROM messages WHERE tape=? ORDER BY pos', record.tape);

  for (const row of rows) {
    if (row.pos) {
      yield ',';
    }

    yield* messageParts(db, materialize(db, row), row.large ? row.id : undefined);
  }

  yield ']}';
}

/**
 * Старый путь заимствуем только после проверки имени. Для новых чатов
 * используем UTC-месяц создания, как при записи прежним хранилищем.
 */
function exportRecord(db: HistoryDatabase, id: string, folder: string, previous: string | null) {
  const record = snapshot(db, id, true);

  if (!record || record.chat.id !== id || !isChatId(id)) {
    throw mismatch();
  }

  const date = new Date(record.chat.createdAt || record.chat.updatedAt || Date.now());
  const month = previous?.split('/')[0] || date.toISOString().slice(0, 7);

  if (!MONTH.test(month)) {
    throw mismatch();
  }

  const directory = path.join(folder, month);
  const target = path.join(directory, id + '.json');

  mkdirSync(directory, { recursive: true, mode: 0o700 });

  const expected = writeParts(target, legacyParts(db, record));
  const result = readLegacy(target);

  if (result.hash !== expected || !result.present || result.messages !== record.total
    || canonicalJson(result.metadata) !== canonicalJson(record.chat)) {
    throw mismatch();
  }

  syncDirectory(directory);
}

/**
 * Не сокращаем список постоянных памяток по старому сроку хранения.
 * Политика прежнего сервера после возврата зависит от его версии.
 */
function* deleted(db: HistoryDatabase) {
  yield '{"schema":1,"deleted":[';

  let separator = '';

  for (const row of db.rows('SELECT id,deleted_at AS at FROM tombstones ORDER BY id')) {
    yield separator + JSON.stringify(row);
    separator = ',';
  }

  yield ']}';
}

/**
 * Точная нижняя оценка включает логические размеры сообщений до сжатия
 * и разворачивания ссылок, сверху резервируем место под заголовки и папки.
 */
function estimate(db: HistoryDatabase) {
  const results = db.get(`SELECT sum(t.bytes+t.total+length(c.metadata)*4+8192
    +coalesce(length(d.data)*4,0)) AS bytes FROM chats c JOIN tapes t ON t.id=c.tape
    LEFT JOIN drafts d ON d.chat=c.id`);
  const removed = db.get('SELECT count(*) AS n FROM tombstones');

  return Number(results?.bytes || 0) + Number(removed?.n || 0) * 112 + Buffer.byteLength(db.setting('meta')!);
}

/**
 * Прежний формат видит только опубликованные снимки шагов. Считаем
 * дополнение к объединению их интервалов, чтобы оператор знал о данных,
 * доступных лишь в резервной копии. Тела и идентификаторы не нужны.
 */
function projection(db: HistoryDatabase) {
  const ranges = db.rows<{
    id: number;
    high: number;
    start: number | null;
    end: number | null;
  }>(`SELECT t.id,t.high,m.step_from AS start,m.step_end AS end
    FROM turns t JOIN chats c ON c.tape=t.tape
    LEFT JOIN messages m ON m.segment=t.id
    WHERE t.origin='live'
    UNION ALL SELECT t.id,t.high,w.step_from,w.step_end FROM attempt_windows w
    JOIN messages m ON m.id=w.message JOIN turns t ON t.id=m.segment
    JOIN chats c ON c.tape=t.tape WHERE t.origin='live'
    ORDER BY 1,3,4`);
  let current = null;
  let through = 0;
  let stepsOutsideWindows = 0;

  for (const { id, high, start, end } of ranges) {
    if (current !== id) {
      current = id;
      through = 0;
      stepsOutsideWindows += high;
    }
    if (start !== null && end !== null && end > through) {
      stepsOutsideWindows -= end - Math.max(start, through);
      through = end;
    }
  }

  return { stepsOutsideWindows, keepFullBackup: true };
}

/**
 * Проверяем согласованность каждого JSON при записи и всего дерева перед
 * публикацией. Откат включает изменения, случившиеся уже после миграции.
 */
export async function exportLegacy(db: HistoryDatabase, out: string) {
  const tree = {
    root: db.root,
    legacy: true,
    rewrite: (source: string, target: string) => rewriteTurn(db, source, target),
  };

  const report = projection(db);

  await publishTree(db.root, out, estimate(db) + copyTree(tree), async (folder) => {
    copyTree(tree, folder);

    const files = db.rows<{ id: string; file: string | null }>(`SELECT c.id,m.file
      FROM chats c LEFT JOIN migrations m ON c.id=m.chat ORDER BY c.id`);
    let count = 0;

    for (const row of files) {
      exportRecord(db, row.id, folder, row.file);
      count++;
    }

    const meta = path.join(folder, 'meta.json');
    const tombstones = path.join(folder, 'deleted.json');

    if (writeParts(meta, [db.setting('meta')!]) !== fileHash(meta)
      || writeParts(tombstones, deleted(db)) !== fileHash(tombstones)) {
      throw mismatch();
    }

    const input = inventory(folder);

    if (input.report.errors.length || input.files.length !== count
      || input.deleted.size !== db.get('SELECT count(*) AS n FROM tombstones')!.n) {
      throw mismatch();
    }
  });

  return report;
}
