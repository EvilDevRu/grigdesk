import { createHash, randomUUID } from 'node:crypto';

import { ChatHistoryError } from './historyError.ts';
import type { HistoryDatabase } from './storage/database.ts';

const LIFETIME = 600000;
const CACHE_SIZE = 16;
const GROUP_SIZE = 512;

interface Group {
  id: string;
  pinned: number;
  waiting: number;
  stamp: number;
}

interface Plain {
  archived: number;
  generation: string;
}

interface Snapshot {
  key: string;
  scope: string;
  digest: string;
  generation?: string;
  until: number;
  size: number;
}

type Row = { id: string };

/**
 * В SQLite нет сопоставления JS localeCompare. Для большой группы
 * одинаковых дат сливаем отсортированные серии через временную таблицу.
 */
function merge(db: HistoryDatabase, left: number, right: number, dest: number) {
  const values = (part: number) => db.raw.prepare(
    'SELECT id FROM ties WHERE part=? ORDER BY pos',
  ).iterate(part) as IterableIterator<Row>;
  const first = values(left);
  const second = values(right);
  let a = first.next();
  let b = second.next();
  let pos = 0;

  while (!a.done || !b.done) {
    if (b.done || (!a.done && a.value.id.localeCompare(b.value.id) <= 0)) {
      db.run('INSERT INTO ties VALUES(?,?,?)', dest, pos++, a.value.id);
      a = first.next();
    } else {
      db.run('INSERT INTO ties VALUES(?,?,?)', dest, pos++, b.value.id);
      b = second.next();
    }
  }

  db.run('DELETE FROM ties WHERE part IN (?,?)', left, right);
}

/**
 * В памяти не больше одной порции id. Редкая большая группа встречается
 * при импорте старых карточек без времени или с общей датой создания.
 */
class SameStamp {
  private db: HistoryDatabase;
  private ids: string[] = [];
  private parts = 0;

  constructor(db: HistoryDatabase) {
    this.db = db;
  }

  push(id: string) {
    if (this.ids.length === GROUP_SIZE) {
      this.spill();
    }

    this.ids.push(id);
  }

  /**
   * Только очень большая группа потребует временного файла.
   * В каждой серии сохраняется привычный клиенту порядок строк.
   */
  private spill() {
    this.ids.sort((a, b) => a.localeCompare(b));

    for (const [pos, id] of this.ids.entries()) {
      this.db.run('INSERT INTO ties VALUES(?,?,?)', this.parts, pos, id);
    }

    this.ids.length = 0;
    this.parts++;
  }

  /**
   * Каждая пара очереди даёт новую серию в хвосте. Ссылок на тексты
   * карточек в этом итераторе нет, число промежуточных серий ограничено диском.
   */
  *sorted() {
    if (!this.parts) {
      yield* this.ids.sort((a, b) => a.localeCompare(b));
      this.ids.length = 0;

      return;
    }

    this.spill();

    let part = 0;

    while (part + 1 < this.parts) {
      merge(this.db, part, part + 1, this.parts++);
      part += 2;
    }

    for (const row of this.db.rows<Row>('SELECT id FROM ties WHERE part=? ORDER BY pos', part)) {
      yield row.id;
    }

    this.db.run('DELETE FROM ties');
    this.parts = 0;
  }
}

/**
 * Четыре ключа прежнего compareChatListRows. SQLite упорядочивает
 * по трём числовым, локаль важна только при полном равенстве остальных.
 */
function* sortedIds(db: HistoryDatabase, token: string, plain?: Plain) {
  const rows = plain ? db.rows<Group>(`SELECT id,pinned,0 AS waiting,stamp FROM chats
    WHERE purpose<>'route-editor' AND archived=? ORDER BY pinned DESC,stamp DESC`, plain.archived)
    : db.rows<Group>(`SELECT id,pinned,waiting,stamp FROM selected
      WHERE token=? ORDER BY pinned DESC,waiting DESC,stamp DESC`, token);
  const group = new SameStamp(db);
  let previous: Group | undefined;

  for (const row of rows) {
    if (previous && (row.pinned !== previous.pinned || row.waiting !== previous.waiting
      || row.stamp !== previous.stamp)) {
      yield* group.sorted();
    }

    group.push(row.id);
    previous = row;
  }

  yield* group.sorted();
}

/**
 * Ошибочный курсор и истёкший снимок имеют разные публичные коды.
 * Смещение не меняет общее состояние других читателей.
 */
function locate(cursor: string, scope: string, snapshots: Map<string, Snapshot>) {
  const match = /^([a-f0-9-]{36}):([0-9]{1,10})$/.exec(cursor);
  const invalid = new ChatHistoryError('bad_chat_cursor', 'Некорректный курсор списка.', { statusCode: 400 });

  if (!match) {
    throw invalid;
  }

  const snapshot = snapshots.get(match[1]!);
  const offset = Number(match[2]);

  if (!snapshot) {
    throw new ChatHistoryError('chat_page_expired', 'Срок действия страницы истёк.', { statusCode: 410 });
  }
  if (snapshot.scope !== scope || offset > snapshot.size) {
    throw invalid;
  }

  return { snapshot, offset };
}

export class ChatListPager {
  private snapshots = new Map<string, Snapshot>();
  private db: HistoryDatabase;

  constructor(db: HistoryDatabase) {
    this.db = db;
    db.raw.exec(`CREATE TEMP TABLE slots(
      key TEXT NOT NULL, pos INTEGER NOT NULL, id TEXT NOT NULL, PRIMARY KEY(key,pos)
    ) WITHOUT ROWID;
    CREATE TEMP TABLE ties(
      part INTEGER NOT NULL, pos INTEGER NOT NULL, id TEXT NOT NULL, PRIMARY KEY(part,pos)
    ) WITHOUT ROWID;`);
  }

  private remove(key: string) {
    this.db.run('DELETE FROM slots WHERE key=?', key);
    this.snapshots.delete(key);
  }

  /**
   * У записей с разным временем достаточно порядка из покрывающего индекса.
   * Временные слоты заполняются одним проходом SQLite без копирования id в JS.
   * Даже одна ничья требует прежнего сравнения по локали.
   */
  private orderedSnapshot(scope: string, now: number, plain: Plain) {
    for (const previous of this.snapshots.values()) {
      if (previous.scope === scope && previous.generation === plain.generation) {
        return previous;
      }
    }

    if (this.db.get(`SELECT 1 FROM chats WHERE purpose<>'route-editor' AND archived=?
      GROUP BY pinned,stamp HAVING count(*)>1 LIMIT 1`, plain.archived)) {
      return;
    }

    const key = randomUUID();
    const result = this.db.run(`INSERT INTO slots
      SELECT ?,row_number() OVER (ORDER BY pinned DESC,stamp DESC)-1,id
      FROM chats WHERE purpose<>'route-editor' AND archived=?`, key, plain.archived);

    return this.cache({
      key,
      scope,
      digest: '',
      generation: plain.generation,
      size: Number(result.changes),
      until: now + LIFETIME,
    });
  }

  private cache(snapshot: Snapshot) {
    if (this.snapshots.size >= CACHE_SIZE) {
      this.remove(this.snapshots.keys().next().value!);
    }

    this.snapshots.set(snapshot.key, snapshot);

    return snapshot;
  }

  /**
   * Подключения с одним и тем же порядком используют общий снимок.
   * Сводка id вычисляется на ходу, данные карточек остаются в основной таблице.
   */
  private remember(token: string, scope: string, now: number, plain?: Plain) {
    const ordered = plain && this.orderedSnapshot(scope, now, plain);

    if (ordered) {
      return ordered;
    }

    const hash = createHash('sha256');
    const key = randomUUID();
    let size = 0;

    try {
      for (const id of sortedIds(this.db, token, plain)) {
        hash.update(id + '\0');
        this.db.run('INSERT INTO slots VALUES(?,?,?)', key, size++, id);
      }
    } catch (error) {
      this.remove(key);

      throw error;
    } finally {
      this.db.run('DELETE FROM ties');
    }

    const digest = hash.digest('hex');

    for (const item of this.snapshots.values()) {
      if (item.scope === scope && item.digest === digest) {
        this.remove(key);
        item.generation = plain?.generation;

        return item;
      }
    }

    return this.cache({
      key,
      scope,
      digest,
      size,
      until: now + LIFETIME,
      generation: plain?.generation,
    });
  }

  /**
   * Top не выделяет снимка. Повторный курсор читает сохранённый порядок,
   * проверяя текущее вхождение в scope перед выдачей каждого id.
   */
  page(
    token: string, scope: string, cursor: string, limit: number, now: number, top: boolean, plain?: Plain,
  ) {
    const ids: string[] = [];

    for (const item of this.snapshots.values()) {
      if (item.until <= now) {
        this.remove(item.key);
      }
    }

    if (top) {
      try {
        for (const id of sortedIds(this.db, token, plain)) {
          ids.push(id);

          if (ids.length === limit) {
            break;
          }
        }
      } finally {
        this.db.run('DELETE FROM ties');
      }

      return { ids, page: null };
    }

    const { snapshot, offset } = cursor ? locate(cursor, scope, this.snapshots)
      : { snapshot: this.remember(token, scope, now, plain), offset: 0 };
    const source = plain
      ? "chats f ON f.archived=? AND f.purpose<>'route-editor' AND f.id=s.id"
      : 'selected f ON f.token=? AND f.id=s.id';
    const rows = this.db.all<{ id: string; pos: number }>(`SELECT s.id,s.pos
      FROM slots s CROSS JOIN ${source} WHERE s.key=? AND s.pos>=? ORDER BY s.pos LIMIT ?`,
    plain?.archived ?? token, snapshot.key, offset, limit);
    const next = rows.length === limit ? rows.at(-1)!.pos + 1 : snapshot.size;
    const hasMore = next < snapshot.size;

    return {
      ids: rows.map((row) => row.id),
      page: { hasMore, nextCursor: hasMore ? `${snapshot.key}:${next}` : null },
    };
  }
}
