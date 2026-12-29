import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue, StatementSync } from 'node:sqlite';

import { sha256 } from '../../../../../shared/node/hash.ts';
import type { MigrationReport } from './contract.ts';
import { ChatHistoryError } from '../historyError.ts';

type Value = SQLInputValue;
type SqlRow = Record<string, string | number | null>;

// Сервер общается с этим соединением только через worker. Размеры считаются
// при восстановлении тел, чтобы отличить чтение окна от прохода всей ленты.
export class HistoryDatabase {
  readonly raw: DatabaseSync;
  readonly root: string;
  readonly statements = new Map<string, StatementSync>();
  readonly reads = {
    messages: 0,
    steps: 0,
    bytes: 0,
  };

  commits = 0;
  searchable = false;
  report?: MigrationReport;

  constructor(root: string, file: string, readOnly = false) {
    this.root = root;
    this.raw = new DatabaseSync(file, { readOnly });

    try {
      this.raw.exec(`
        PRAGMA foreign_keys=ON;
        PRAGMA busy_timeout=1500;
        PRAGMA synchronous=FULL;
        PRAGMA cache_size=-12288;
        PRAGMA temp_store=FILE;
        PRAGMA temp.cache_size=-4096;
        PRAGMA journal_size_limit=8388608;
        PRAGMA wal_autocheckpoint=768;
        PRAGMA trusted_schema=OFF;
      `);
    } catch (error) {
      this.raw.close();

      throw error;
    }
  }

  /**
   * Повторяются только запросы шаблонов репозиториев. Значения передаются
   * параметрами, текст пользователя в ключ кэша никогда не попадает.
   */
  private statement(sql: string) {
    const known = this.statements.get(sql);

    if (known) {
      return known;
    }

    const statement = this.raw.prepare(sql);

    if (this.statements.size < 256) {
      this.statements.set(sql, statement);
    }

    return statement;
  }

  get<Row = SqlRow>(sql: string, ...args: Value[]): Row | undefined {
    return this.statement(sql).get(...args) as Row | undefined;
  }

  all<Row = SqlRow>(sql: string, ...args: Value[]): Row[] {
    return this.statement(sql).all(...args) as Row[];
  }

  *rows<Row = SqlRow>(sql: string, ...args: Value[]): IterableIterator<Row> {
    yield* this.statement(sql).iterate(...args) as IterableIterator<Row>;
  }

  run(sql: string, ...args: Value[]) {
    return this.statement(sql).run(...args);
  }

  setting(key: string) {
    return this.get<{ value: string }>('SELECT value FROM settings WHERE key=?', key)?.value;
  }

  set(key: string, value: string) {
    this.run('INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)', key, value);
  }

  /**
   * Настройки окна отделены от карточек. Сохраняем их контрольную сумму
   * в той же транзакции для сверки перед резервным копированием и откатом.
   */
  setMeta(raw: string) {
    this.set('meta', raw);
    this.set('meta_hash', sha256(raw));
  }

  /**
   * Между чтением версии и фиксацией нет await и внешних эффектов.
   * При SQLITE_FULL SQLite может сама откатить транзакцию до входа в catch.
   */
  transaction<T>(job: () => T): T {
    this.raw.exec('BEGIN IMMEDIATE');

    try {
      const result = job();

      if (result instanceof Promise) {
        throw new TypeError('Асинхронная операция внутри транзакции истории');
      }

      this.raw.exec('COMMIT');
      this.commits++;

      return result;
    } catch (error) {
      try {
        this.raw.exec('ROLLBACK');
      } catch {
        // При автоматическом откате важна первая ошибка операции.
      }

      throw error;
    }
  }

  /**
   * Внутри порции отбрасываем только один невалидный документ или изменение.
   * Сбой отката или ввода-вывода завершает внешнюю транзакцию.
   */
  savepoint<T>(job: () => T): T {
    this.raw.exec('SAVEPOINT single_change');

    try {
      const result = job();

      this.raw.exec('RELEASE single_change');

      return result;
    } catch (error) {
      try {
        this.raw.exec('ROLLBACK TO single_change; RELEASE single_change');
      } catch (rollback) {
        // SQLITE_FULL мог откатить всю порцию автоматически. Скрывать
        // ошибку сохранения за "no such savepoint" нельзя.
        if (typeof (error as { errcode?: number }).errcode !== 'number') {
          throw rollback;
        }
      }

      throw error;
    }
  }

  /**
   * Выполняется после миграции. Не разрешаем случайно работать с другими
   * гарантиями журнала, например на ФС без разделяемой памяти для WAL.
   */
  startWal() {
    const mode = this.raw.prepare('PRAGMA journal_mode=WAL').get();

    if (mode?.journal_mode !== 'wal') {
      throw new ChatHistoryError('history_wal', 'Невозможно включить WAL для истории.');
    }

    this.raw.exec('PRAGMA synchronous=FULL');
  }

  /**
   * Снимок для копирования разрешён только после полного сброса журнала.
   * Занятый читателем checkpoint не считается завершением операции.
   */
  checkpoint() {
    const result = this.raw.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();

    if (Number(result?.busy) !== 0) {
      throw new ChatHistoryError('history_busy', 'Журнал истории ещё используется.');
    }
  }

  close() {
    this.statements.clear();
    this.raw.close();
  }
}
