import { randomUUID } from 'node:crypto';

import { cancelDbQuery } from './broker.ts';
import { isSingleRead } from './readPolicy.ts';
import { normalizeDbFailure, normalizeDbResult } from './result.ts';
import type { DbQueryFailure, LimitedDbResult, LimitOptions } from './result.ts';
import type { createDbSessionManager } from './sessionManager.ts';

export interface DbQueryRecord extends Record<string, unknown> {
  id: string;
  sessionId: string;
  actor: string;
  text: string;
  queryClass: string | null;
  tables: string[];
  state: 'running' | 'done' | 'error' | 'cancelled';
  startedAt: string;
  finishedAt: string | null;
  error?: string | null;
  result: LimitedDbResult | DbQueryFailure | null;
}

type Sessions = Pick<ReturnType<typeof createDbSessionManager>, 'find' | 'trackRun' | 'close'>;
type Session = NonNullable<ReturnType<Sessions['find']>>;
type Cancellation = Awaited<ReturnType<typeof cancelDbQuery>>;

interface HumanQueriesOptions {
  sessions: Sessions;
  queries: Map<string, DbQueryRecord>;
  settings: () => LimitOptions & Record<string, unknown>;
  audit: { append(entry: Record<string, unknown>): Promise<unknown> };
  publish(queryId: string): void;
  onAuditError(error: unknown): void;
}

/**
 * Человеческая консоль владеет выполнением и конечным статусом своих запросов.
 * Ответ отмены согласуется с поздним ответом движка до публикации результата и аудита.
 */
export function createHumanDbQueries(options: HumanQueriesOptions) {
  const { sessions, queries, settings, audit, publish, onAuditError } = options;
  const cancellations = new Map<string, Promise<Cancellation>>();
  const editable = new WeakSet<object>();

  /**
   * Выполнение ждёт уже начатую отмену, даже если движок завершился раньше KILL.
   * Неудачная отмена не превращает успешно выполненный запрос в прерванный.
   */
  async function cancelled(query: DbQueryRecord): Promise<boolean> {
    try {
      await cancellations.get(query.id);
    } catch {
      // Отказ отмены вернётся её вызывающему; результат самого SQL остаётся законным.
    }

    return query.state === 'cancelled';
  }

  /**
   * Завершение SQL и запись журнала разделены: отказ аудита не меняет исход запроса.
   * После подтверждённой отмены ни строки, ни ошибка драйвера не заменяют cancelled.
   */
  async function execute(
    query: DbQueryRecord,
    session: Session,
    params: unknown[],
    untrack: () => void,
  ): Promise<void> {
    try {
      if (session.chatOnly && session.profile.role === 'read') {
        const analyze = session.engine.analyze as (
          text: string,
          handle: unknown,
        ) => Promise<Record<string, unknown>>;
        const analysis = await analyze.call(session.engine, query.text, session.handle);

        if (!session.readOnlyActive || !isSingleRead(analysis)) {
          throw Object.assign(new Error('Разрешён только одиночный запрос чтения.'), {
            code: 'read_only_required',
          });
        }

        if (await cancelled(query) || sessions.find(query.sessionId) !== session) {
          throw Object.assign(new Error('Сессия БД закрыта.'), { code: 'session_lost' });
        }

        query.queryClass = 'read';
      }

      const run = session.engine.execute as (
        handle: unknown,
        request: Record<string, unknown>,
      ) => Promise<unknown>;
      const raw = await run.call(session.engine, session.handle, {
        text: query.text,
        params,
        queryId: query.id,
        limits: settings(),
      });
      const result = await normalizeDbResult(raw, { ...settings(), completed: true });

      if (!await cancelled(query)) {
        // После удаления управляющих символов ключ мог начать указывать на
        // другую строку. Помечаем только точные копии, без хранения сырых данных.
        if (session.profile.role === 'write' && typeof session.engine.previewCell === 'function'
          && Array.isArray(raw)) {
          result.rows.forEach((row, i) => {
            if (row && typeof row === 'object' && JSON.stringify(row) === JSON.stringify(raw[i])) {
              editable.add(row);
            }
          });
        }

        query.result = result;
        query.state = 'done';
      }
    } catch (error) {
      if (!await cancelled(query)) {
        query.state = 'error';
        query.result = normalizeDbFailure(error);
        query.error = query.result.error;
      }
    } finally {
      query.finishedAt ??= new Date().toISOString();
      untrack();
      publish(query.id);
    }

    const result = query.result as LimitedDbResult | null;
    const outcome = query.state === 'done' ? 'success'
      : query.state === 'cancelled' ? 'cancelled' : 'query_failed';

    try {
      await audit.append({
        projectId: session.profile.projectId,
        sessionId: session.id,
        actor: 'human',
        query: query.text,
        outcome,
        ...(query.state === 'done' ? {
          rows: result?.totalRows ?? 0,
          bytes: result?.totalBytes ?? 0,
          truncated: result?.truncated === true,
        } : {}),
        ...(query.error ? { error: query.error } : {}),
      });
    } catch (error) {
      onAuditError(error);
    }
  }

  /**
   * Проверка и захват соединения происходят в одном такте. При отзыве
   * разрешения запаздывающая отмена не заденет новую команду человека.
   */
  function reserve(session: Session, id: string) {
    const release = sessions.trackRun(session.id, { id, queryId: id });

    if (release) {
      return release;
    }
    if (sessions.find(session.id)) {
      throw Object.assign(new Error('Подключение занято.'), { code: 'session_busy' });
    }

    throw Object.assign(new Error('DB-сессия не найдена'), { code: 'session_not_found' });
  }

  /**
   * Чтение схемы и консоль используют один и тот же сокет драйвера.
   * Закрытие соединения во время ожидания аннулирует и снимок схемы.
   */
  async function schema(id: string, section?: { part: string; name: string }) {
    const session = sessions.find(id);

    if (!session) {
      throw Object.assign(new Error('DB-сессия не найдена'), { code: 'session_not_found' });
    }

    const read = session.engine.schema as (handle: unknown) => Promise<unknown>;
    const details = session.engine.metadata as (
      handle: unknown,
      part: string,
      name: string,
    ) => Promise<unknown>;
    const capabilities = session.engine.capabilities as Record<string, unknown> | undefined;
    const parts = capabilities?.metadata;

    if (section && (typeof details !== 'function' || !Array.isArray(parts)
      || !parts.includes(section.part))) {
      throw Object.assign(new Error('Раздел метаданных недоступен.'), { code: 'metadata_unavailable' });
    }

    const release = reserve(session, randomUUID());
    let raw: unknown;

    try {
      raw = section ? await details.call(session.engine, session.handle, section.part, section.name)
        : await read.call(session.engine, session.handle);
    } finally {
      release();
    }

    const result = await normalizeDbResult(raw, { ...settings(), completed: true });

    await audit.append({
      projectId: session.profile.projectId,
      sessionId: session.id,
      actor: 'human',
      query: section ? 'Свойства объекта · ' + section.part : 'Просмотр схемы',
      queryClass: 'read',
      outcome: 'success',
      rows: result.totalRows,
      bytes: result.totalBytes,
      truncated: result.truncated,
    });

    if (sessions.find(id) !== session) {
      throw Object.assign(new Error('Сессия БД закрыта.'), { code: 'session_lost' });
    }

    return { schema: result };
  }

  /**
   * Человеческий каталог отделён от schema агента. Произвольный SQL,
   * путь к базе или выбор метода драйвера через этот вход не принимаются.
   */
  function metadata(id: string, input: Record<string, unknown>) {
    const { part, name = '' } = input;
    const sections = ['objects', 'columns', 'indexes', 'relations', 'ddl'];

    if (typeof part !== 'string' || !sections.includes(part) || typeof name !== 'string'
      || name.length > 256 || /[\u0000-\u001f]/u.test(name) || (part === 'objects') !== !name) {
      throw Object.assign(new Error('Проверьте раздел и имя объекта.'), { code: 'invalid_metadata' });
    }

    return schema(id, { part, name });
  }

  /**
   * Источником для изменения служит только неизменённая строка запроса
   * человека из той же сессии. Позиция относится к исходному ответу до
   * сортировки на экране. При обрыве сессии план не выдаётся.
   */
  async function previewCell(id: string, input: Record<string, unknown>) {
    const session = sessions.find(id);

    if (!session) {
      throw Object.assign(new Error('DB-сессия не найдена'), { code: 'session_not_found' });
    }

    const { queryId, index, field, value } = input;
    const source = typeof queryId === 'string' ? queries.get(queryId) : null;
    const result = source?.result as LimitedDbResult | null;
    const row = typeof index === 'number' && Number.isSafeInteger(index) ? result?.rows?.[index] : null;
    const preview = session.engine.previewCell as (handle: unknown, data: unknown) => Promise<unknown>;

    if (session.profile.role !== 'write' || session.readOnlyActive || typeof preview !== 'function'
      || source?.actor !== 'human' || source.sessionId !== id || source.state !== 'done'
      || !row || typeof row !== 'object' || !editable.has(row)
      || typeof field !== 'string' || !Object.hasOwn(row, field)
      || (value !== null && (typeof value !== 'string' || value.length > 65536))) {
      throw Object.assign(new Error('Ячейку нельзя изменить.'), { code: 'cell_unavailable' });
    }

    const release = reserve(session, randomUUID());

    try {
      const plan = await preview.call(session.engine, session.handle, {
        database: session.profile.database,
        query: source.text,
        row,
        field,
        value,
      });

      if (sessions.find(id) !== session) {
        throw Object.assign(new Error('Сессия БД закрыта.'), { code: 'session_lost' });
      }

      return { plan };
    } finally {
      release();
    }
  }

  /**
   * HTTP получает ID сразу, а параметры остаются только в замыкании выполнения.
   * Сессия и лента принадлежат серверу; повторной команды при обновлении UI нет.
   */
  async function query(id: string, input: { text?: unknown; params?: unknown[] }) {
    const session = sessions.find(id);

    if (!session) {
      throw Object.assign(new Error('DB-сессия не найдена'), { code: 'session_not_found' });
    }

    const item: DbQueryRecord = {
      id: randomUUID(),
      sessionId: session.id,
      actor: 'human',
      text: String(input.text || ''),
      queryClass: null,
      tables: [],
      state: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      result: null,
    };

    const untrack = reserve(session, item.id);

    queries.set(item.id, item);
    publish(item.id);
    void execute(item, session, input.params || [], untrack);

    return { queryId: item.id };
  }

  /**
   * Повторные отмены ждут одну операцию движка. Конечный статус меняется лишь после
   * её подтверждения; позднее выполнение ждёт ту же операцию и сохраняет результат отмены.
   */
  function cancel(id: string): Promise<Cancellation> {
    const pending = cancellations.get(id);

    if (pending) {
      return pending;
    }

    const item = queries.get(id);
    const session = item ? sessions.find(item.sessionId) : null;
    const operation = cancelDbQuery({
      query: item,
      session: session as unknown as Record<string, unknown> | null,
      sessions: sessions as unknown as Record<string, unknown>,
    }).then((outcome) => {
      if (outcome.ok && item) {
        item.state = 'cancelled';
        item.result = null;
        item.finishedAt = new Date().toISOString();
        publish(item.id);
      }

      return outcome;
    }).finally(() => cancellations.delete(id));

    cancellations.set(id, operation);

    return operation;
  }

  return {
    query,
    schema,
    metadata,
    previewCell,
    cancel,
  };
}
