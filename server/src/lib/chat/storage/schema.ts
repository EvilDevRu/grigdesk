import { ChatHistoryError } from '../historyError.ts';
import type { HistoryDatabase } from './database.ts';
import { schemaVersions } from './schemaVersions.ts';
import { verifyDeletions } from './tombstones.ts';

export const SCHEMA_VERSION = schemaVersions.length;

function unsupported() {
  return new ChatHistoryError('history_schema', 'Неизвестная версия базы истории.');
}

/**
 * Номера шагов зафиксированы в исходниках. Пропущенный, повторный
 * или переставленный шаг блокирует запуск до исполнения первого DDL.
 */
function versionOf(db: HistoryDatabase) {
  if (!SCHEMA_VERSION || schemaVersions.some((step, index) => step.version !== index + 1)) {
    throw unsupported();
  }

  return db.get('PRAGMA user_version')?.user_version;
}

/**
 * Признак наличия триграмм фиксируется в самой базе, чтобы смена Node
 * не оставила устаревший индекс. Проверяем и при переходе между версиями.
 */
function checkSearch(db: HistoryDatabase) {
  const index = db.setting('fts');

  if ((index !== 'pairs' && index !== '0')
    || (index === '0' && db.get("SELECT 1 FROM sqlite_schema WHERE name='search_terms'"))) {
    throw new ChatHistoryError('history_schema', 'Неизвестный формат поискового индекса.');
  }

  db.searchable = index === 'pairs';

  if (db.searchable) {
    db.get('SELECT rowid FROM search_terms LIMIT 1');
  }
}

/**
 * Проверки и повторное подключение worker допускают только готовую схему.
 * Указание номера в файле SQLite само по себе не разрешает его менять.
 */
export function checkSchema(db: HistoryDatabase) {
  if (versionOf(db) !== SCHEMA_VERSION) {
    throw unsupported();
  }

  checkSearch(db);
}

/**
 * Схема принадлежит тому же архиву до и после обновления. Перенос
 * из JSON имеет отдельную границу активации и собственные квитанции.
 */
function checkArchive(db: HistoryDatabase, id: string | undefined, state: 'active' | 'importing') {
  if (id?.length !== 36 || db.setting('id') !== id || db.setting('state') !== state) {
    throw new ChatHistoryError('history_inconsistent', 'Нарушена идентичность или фаза архива истории.');
  }

  verifyDeletions(db);
}

/**
 * Вся цепочка и номера версий фиксируются одним COMMIT. При ошибке
 * последнего шага следующий запуск увидит исходную схему и исходные данные.
 */
function advance(db: HistoryDatabase, from: number, marker?: string) {
  db.transaction(() => {
    let id = marker;

    if (versionOf(db) !== from) {
      throw unsupported();
    }
    if (marker !== undefined) {
      checkArchive(db, marker, 'active');
    }

    for (const step of schemaVersions.slice(from)) {
      // На чистой установке режим поиска становится известен после шага 1.
      if (step.version > 1) {
        checkSearch(db);
      }
      if (step.apply(db) !== undefined) {
        throw unsupported();
      }
      if (step.version === 1) {
        id = db.setting('id');
      }

      db.raw.exec(`PRAGMA user_version=${step.version}`);
    }

    checkSchema(db);
    checkArchive(db, id, from === 0 ? 'importing' : 'active');
  });
}

/**
 * Только первый запуск с проверенным маркером допускает обновление.
 * Неизвестный или нулевой номер непустой базы не подменяем текущим.
 */
export function openActiveSchema(db: HistoryDatabase, marker: string) {
  const version = versionOf(db);

  if (version === SCHEMA_VERSION) {
    checkSearch(db);

    return;
  }
  if (typeof version !== 'number' || version < 1 || version > SCHEMA_VERSION) {
    throw unsupported();
  }

  advance(db, version, marker);
}

/**
 * Первичная схема создаётся до загрузки первого чата. При прерывании
 * SQLite вернёт пустую базу либо полную схему в фазе импорта.
 */
export function createSchema(db: HistoryDatabase) {
  advance(db, 0);
}
