import { chatMessageSnippet, chatSearchSnippet } from '../../../../../shared/chat/chatListProjection.ts';
import type { HistoryDatabase } from './database.ts';
import { searchTerms } from './searchTerms.ts';
import { largeSnippet } from './textSearch.ts';

export interface Match {
  id: string;
  snippetSource: string;
}

interface Candidate {
  id: string;
  message: number;
  pos: number;
  large: number;
}

interface SearchKey {
  query: string;
  generation: string;
  archived: boolean;
  indexed: boolean;
}

const latest = new WeakMap<HistoryDatabase, SearchKey>();

/**
 * Принудительный порядок соединений у MATCH начинает с индекса.
 * Не передаём текст из SQLite, пока не проверили, нужен ли он для фрагмента.
 */
function* candidates(db: HistoryDatabase, query: string, archived: number) {
  const token = db.searchable && searchTerms(query);
  const fields = 'c.id,m.id AS message,m.pos,m.large';
  const scope = "c.archived=? AND c.purpose<>'route-editor'";

  if (token) {
    yield* db.rows<Candidate>(`SELECT ${fields} FROM search_terms f
      CROSS JOIN messages m ON m.id=f.rowid CROSS JOIN chats c ON c.tape=m.tape
      WHERE search_terms MATCH ? AND ${scope}`, token, archived);
  }

  yield* db.rows<Candidate>(`SELECT ${fields} FROM chats c JOIN messages m ON c.tape=m.tape
    WHERE ${scope} AND ${token ? 'm.large=1' : 'm.text_json IS NOT NULL'}`, archived);
}

/**
 * Совпадений в одном чате может быть много. Читаем текст кандидата,
 * только если он способен изменить позицию первого совпадения этого чата.
 */
function snippetFor(db: HistoryDatabase, row: Candidate, query: string) {
  if (row.large) {
    return largeSnippet(db, row.message, query);
  }

  const { text_json } = db.get<{ text_json: string }>(
    'SELECT text_json FROM messages WHERE id=?', row.message,
  )!;

  db.reads.bytes += Buffer.byteLength(text_json);

  return chatMessageSnippet(String(JSON.parse(text_json) || ''), query);
}

/**
 * TEMP хранит лишь первое совпадение чата. При позднем попадании
 * в более ранний длинный текст он вытесняет найденную короткую реплику.
 * Продолжение страницы повторно использует таблицу ровно одного запроса
 * того же поколения. Фильтры и права проверяются для каждой страницы.
 */
export function findMatches(db: HistoryDatabase, query: string, archived: boolean) {
  const generation = db.setting('generation')!;
  const previous = latest.get(db);

  if (previous?.generation === generation && previous.archived === archived
    && previous.query === query && previous.indexed === db.searchable) {
    return;
  }

  latest.delete(db);
  db.raw.exec(`CREATE TEMP TABLE IF NOT EXISTS hits(
    id TEXT PRIMARY KEY, pos INTEGER NOT NULL, snippet TEXT NOT NULL
  ) WITHOUT ROWID;
  DELETE FROM hits;`);

  for (const row of candidates(db, query, Number(archived))) {
    if (db.get('SELECT 1 FROM hits WHERE id=? AND pos<=?', row.id, row.pos)) {
      continue;
    }

    const snippet = snippetFor(db, row, query);

    if (snippet !== null) {
      db.run('INSERT OR REPLACE INTO hits VALUES(?,?,?)', row.id, row.pos, JSON.stringify(snippet));
    }
  }

  // Узкий индекс заголовков пропускает данные карточки. По байтам UTF-16
  // возможен лишний кандидат на нечётной границе, его исключит точная проверка.
  const missing = db.rows<{ id: string; web: string }>(`SELECT id,web FROM chats INDEXED BY titles
    WHERE archived=? AND purpose<>'route-editor' AND instr(title_search,?)>0 AND NOT EXISTS
    (SELECT 1 FROM hits WHERE hits.id=chats.id)`, Number(archived), Buffer.from(query, 'utf16le'));

  for (const { id, web } of missing) {
    if (chatSearchSnippet(JSON.parse(web), query) !== null) {
      db.run('INSERT INTO hits VALUES(?,-1,?)', id, JSON.stringify(''));
    }
  }

  if (query.length <= 512) {
    latest.set(db, {
      query,
      generation,
      archived,
      indexed: db.searchable,
    });
  }
}

/**
 * Старый GET запрашивает все совпадения. Обычная страница каталога
 * отбирает строки прямо из временной таблицы без копии результатов в JS.
 */
export function search(db: HistoryDatabase, query: string, archived: boolean): Match[] {
  const needle = query.trim().toLowerCase();

  if (!needle) {
    return [];
  }

  findMatches(db, needle, archived);

  const items = db.all<{ id: string; snippet: string }>('SELECT id,snippet FROM hits ORDER BY id');

  return items.map(({ id, snippet }) => ({ id, snippetSource: JSON.parse(snippet) }));
}
