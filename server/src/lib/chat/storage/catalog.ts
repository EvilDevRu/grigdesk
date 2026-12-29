import type { WebChatHead } from '../../../../../shared/chat/chatListProjection.ts';
import { hasChatFilters } from '../../../../../shared/chat/chatPaging.ts';
import type { ChatListFilters } from '../../../../../shared/chat/chatPaging.ts';
import { ChatHistoryError } from '../historyError.ts';
import { ChatListPager } from '../listPaging.ts';
import type { ModelRegistry } from '../modelRef.ts';
import { resolveLegacyModel } from '../modelRef.ts';
import type { HistoryDatabase } from './database.ts';
import { findMatches } from './search.ts';

export interface CatalogSelection {
  scope: string;
  top: boolean;
  cursor: string;
  archived: boolean;
  limit: number;
  search: string;
  filters: ChatListFilters;
  freshBefore: number;
  working: string[];
  registry: ModelRegistry;
}

export interface CatalogRequest {
  token: string;
  waiting: string[];
  now: number;
  selection?: CatalogSelection;
  targetProject?: string;
  delta?: { known: Record<string, unknown>; onlyKnown: boolean };
  resolved?: { generation: string; tasks: Array<[string, string | null]> };
}

export interface Counts {
  active: number;
  archived: number;
  unread: number;
  generation: string;
}

export interface ProjectTarget {
  id: string;
  catalogProjectId?: string | null;
  title?: unknown;
  archived?: unknown;
  updatedAt?: unknown;
}

export interface CatalogResult {
  targets?: ProjectTarget[];
  counts: Counts;
  changed: WebChatHead[];
  gone: string[];
  items: WebChatHead[];
  page: { hasMore: boolean; nextCursor: string | null } | null;
}

export type CatalogProgress = CatalogResult | { tasks: string[]; generation: string };

const summaries = new WeakMap<HistoryDatabase, Counts>();
const pagers = new WeakMap<HistoryDatabase, ChatListPager>();

/**
 * Идентификатор запроса разделяет параллельные проверки доверенных задач.
 * Промежуточные кандидаты живут в temp_store, не удерживают ленты и карточки.
 */
function pagerFor(db: HistoryDatabase) {
  const previous = pagers.get(db);

  if (previous) {
    return previous;
  }

  db.raw.exec(`CREATE TEMP TABLE selected(
    token TEXT NOT NULL, id TEXT NOT NULL, pinned INTEGER, waiting INTEGER, stamp INTEGER,
    snippet TEXT, task TEXT, project TEXT, PRIMARY KEY(token,id)
  ) WITHOUT ROWID;
  CREATE INDEX temp.page_order ON selected(token,pinned DESC,waiting DESC,stamp DESC);
  CREATE TEMP TABLE activity(id TEXT PRIMARY KEY, waiting INTEGER, working INTEGER) WITHOUT ROWID;
  CREATE TEMP TABLE scopes(
    token TEXT NOT NULL, task TEXT NOT NULL, project TEXT, PRIMARY KEY(token,task)
  ) WITHOUT ROWID;
  CREATE INDEX temp.unresolved ON scopes(token,task) WHERE project IS NULL;`);

  const pager = new ChatListPager(db);

  pagers.set(db, pager);

  return pager;
}

/**
 * Фильтр legacy-модели рассчитываем только при отсутствии явного
 * исполнителя. Динамический реестр не кешируется как постоянное разрешение.
 */
function filterLegacy(db: HistoryDatabase, token: string, selection: CatalogSelection) {
  const rows = db.rows<{ id: string; web: string }>(`SELECT c.id,c.web FROM chats c
    WHERE c.provider='' AND EXISTS (SELECT 1 FROM selected WHERE token=? AND id=c.id)`, token);

  for (const row of rows) {
    const model = JSON.parse(row.web).model;
    const result = resolveLegacyModel(model, selection.registry);

    if (!result.ok || result.modelRef.provider !== selection.filters.provider) {
      db.run('DELETE FROM selected WHERE token=? AND id=?', token, row.id);
    }
  }
}

/**
 * Только значения имеют привязку к параметрам. В ответ не попадают
 * редакторы маршрутов, даже если их id известен старому клиенту.
 */
function selectCandidates(db: HistoryDatabase, token: string, waiting: string[], input: CatalogSelection) {
  const { archived, search, filters, working, freshBefore } = input;
  const { unread, provider, task } = filters;

  db.run('DELETE FROM activity');

  for (const id of waiting) {
    db.run('INSERT OR IGNORE INTO activity VALUES(?,1,0)', id);
  }

  if (filters.working) {
    for (const id of working) {
      db.run(`INSERT INTO activity VALUES(?,0,1) ON CONFLICT(id) DO UPDATE SET working=1`, id);
    }
  }
  if (search) {
    findMatches(db, search, archived);
  }

  db.run(`INSERT INTO selected(token,id,pinned,waiting,stamp,snippet,task,project)
    SELECT ?,c.id,c.pinned,coalesce(a.waiting,0),c.stamp,${search ? 'h.snippet' : 'NULL'},
      CASE WHEN c.task_exact=1 THEN c.task ELSE '' END,c.project
    FROM chats c LEFT JOIN activity a ON a.id=c.id ${search ? 'JOIN hits h ON c.id=h.id' : ''}
    WHERE c.purpose<>'route-editor' AND c.archived=?
      AND (?=0 OR c.unread=1) AND (?=0 OR a.waiting=1) AND (?=0 OR a.working=1)
      AND (?='' OR c.provider='' OR c.provider=?)
      AND CASE ? WHEN '' THEN 1 WHEN 'any' THEN c.task<>'' WHEN 'none' THEN c.task='' ELSE c.task=? END
      AND (?=0 OR c.stamp>=?)`,
  token, Number(archived), Number(unread), Number(filters.waiting), Number(filters.working),
  provider, provider, task, task, freshBefore, freshBefore);

  if (provider) {
    filterLegacy(db, token, input);
  }
  if (filters.project) {
    collectScopes(db, token);
  }
}

function collectScopes(db: HistoryDatabase, token: string) {
  db.run(`INSERT OR IGNORE INTO scopes(token,task)
    SELECT token,task FROM selected WHERE token=? AND task<>''`, token);
}

/**
 * Для выбора получателя сессии проверяются все активные задачи и
 * свободные чаты указанного проекта. Вне worker уходят только подписи
 * совпавших карточек. Выдача прав дополнительно проверит выбранный чат.
 */
function projectTargets(db: HistoryDatabase, request: CatalogRequest, project: string) {
  const { token } = request;

  if (!request.resolved) {
    db.run(`INSERT INTO selected(token,id,task,project)
      SELECT ?,id,CASE WHEN task_exact=1 THEN task ELSE '' END,project
      FROM chats WHERE archived=0 AND purpose<>'route-editor'
        AND (project=? OR task_exact=1)`, token, project);
    collectScopes(db, token);
  }

  const tasks = filterProjects(db, request, project);

  if (tasks) {
    return { tasks };
  }

  const targets: ProjectTarget[] = [];
  const matches = db.rows<{ web: string }>(`SELECT c.web FROM selected s JOIN chats c USING(id)
    WHERE s.token=? ORDER BY s.id`, token);

  for (const { web } of matches) {
    const head: WebChatHead = JSON.parse(web);

    targets.push({
      id: head.id,
      title: String(head.title || head.id).slice(0, 160),
      updatedAt: head.updatedAt,
      catalogProjectId: project,
    });
  }

  return { targets };
}

/**
 * Доверенный проект берётся снаружи worker порциями по 128 уникальных
 * задач. Отсутствие результата оставляет явную папку разговора.
 */
function filterProjects(db: HistoryDatabase, request: CatalogRequest, project: string) {
  const { token, resolved } = request;

  for (const [task, value] of resolved?.tasks ?? []) {
    db.run('UPDATE scopes SET project=? WHERE token=? AND task=?', value || '', token, task);
  }

  const next = db.all<{ task: string }>(`SELECT task FROM scopes
    WHERE token=? AND project IS NULL ORDER BY task LIMIT 128`, token);

  if (next.length) {
    return next.map((row) => row.task);
  }

  db.run(`UPDATE selected AS s SET project=coalesce((
    SELECT nullif(t.project,'') FROM scopes t WHERE t.token=s.token AND t.task=s.task
  ),project) WHERE token=?`, token);
  db.run('DELETE FROM selected WHERE token=? AND project<>?', token, project === '@none' ? '' : project);

  return null;
}

/**
 * Сводка и отобранные строки видят одну версию. Внешние разрешения,
 * которые ждали между запросами, применяются лишь после проверки поколения.
 */
function counts(db: HistoryDatabase, generation: string): Counts {
  const last = summaries.get(db);

  if (last?.generation === generation) {
    return last;
  }

  const row = db.get(`SELECT count(*) AS total,sum(archived) AS archived,sum(unread) AS unread
    FROM chats WHERE purpose<>'route-editor'`)!;
  const archived = Number(row.archived);

  const result = {
    active: Number(row.total) - archived,
    archived,
    unread: Number(row.unread),
    generation,
  };

  summaries.set(db, result);

  return result;
}

/**
 * Дельта только известных id обращается к первичному ключу. Полная
 * синхронизация декодирует только изменившиеся публичные проекции.
 */
function changes(db: HistoryDatabase, delta: NonNullable<CatalogRequest['delta']>) {
  const { known, onlyKnown } = delta;
  const changed: WebChatHead[] = [];
  const gone = [];

  for (const id of Object.keys(known)) {
    const row = db.get<{ web: string; version: string }>(
      "SELECT web,version FROM chats WHERE id=? AND purpose<>'route-editor'", id,
    );

    if (!row) {
      gone.push(id);
    } else if (onlyKnown && known[id] !== row.version) {
      changed.push(JSON.parse(row.web));
    }
  }

  if (!onlyKnown) {
    const rows = db.rows<{
      id: string;
      web: string;
      version: string;
    }>(
      "SELECT id,web,version FROM chats WHERE purpose<>'route-editor' ORDER BY id",
    );

    for (const row of rows) {
      if (known[row.id] !== row.version) {
        changed.push(JSON.parse(row.web));
      }
    }
  }

  return { changed, gone };
}

/**
 * Полные карточки поднимаем лишь для выбранных строк страницы. Сниппет
 * и фильтр проектов принадлежат конкретному запросу, не версии карточки.
 */
function currentHeads(db: HistoryDatabase, ids: string[], token: string, scoped: boolean) {
  return ids.map((id) => {
    const row = db.get<{
      web: string;
      snippet?: string;
      project: string;
    }>(
      'SELECT web,s.snippet,s.project FROM chats JOIN selected s USING(id) WHERE s.token=? AND s.id=?',
      token, id,
    )!;
    const head: WebChatHead = JSON.parse(row.web);

    if (row.snippet) {
      head.snippetSource = JSON.parse(row.snippet);
    }
    if (scoped) {
      head.catalogProjectId = row.project || null;
    }

    return head;
  });
}

/**
 * Удаляем только рабочие строки запроса после завершения или отмены.
 * Снимки для уже выданных клиентам курсоров имеют собственный срок жизни.
 */
export function forgetCatalog(db: HistoryDatabase, token: string) {
  if (pagers.has(db)) {
    db.run('DELETE FROM selected WHERE token=?', token);
    db.run('DELETE FROM scopes WHERE token=?', token);
  }
}

/**
 * До завершения внешней сверки не выдаём ни одну строку страницы.
 * Top, onlyKnown, счётчики и курсор в окончательном ответе читаются вместе.
 */
export function catalog(db: HistoryDatabase, request: CatalogRequest): CatalogProgress {
  const { token, selection, waiting, now, delta, resolved } = request;
  const pager = pagerFor(db);
  const generation = db.setting('generation')!;
  let pending = false;

  try {
    if (resolved && (resolved.generation !== generation
      || !db.get('SELECT 1 FROM scopes WHERE token=? LIMIT 1', token))) {
      throw new ChatHistoryError('catalog_changed', 'Список изменился во время проверки проектов.');
    }

    const result: CatalogResult = {
      counts: counts(db, generation),
      items: [],
      page: null,
      changed: [],
      gone: [],
    };

    if (request.targetProject) {
      const match = projectTargets(db, request, request.targetProject);

      if (match.tasks) {
        pending = true;

        return { tasks: match.tasks, generation };
      }

      result.targets = match.targets;
    }
    if (selection) {
      const { filters, scope, limit, cursor, top } = selection;

      const plain = !selection.search && !hasChatFilters(filters) && !waiting.length
        ? { archived: Number(selection.archived), generation } : undefined;

      if (!plain && !resolved) {
        selectCandidates(db, token, waiting, selection);
      }
      if (filters.project) {
        const tasks = filterProjects(db, request, filters.project);

        if (tasks) {
          pending = true;

          return { tasks, generation };
        }
      }

      const page = pager.page(token, scope, cursor, limit, now, top, plain);

      result.items = plain ? page.ids.map((id) => (
        JSON.parse(db.get<{ web: string }>('SELECT web FROM chats WHERE id=?', id)!.web)
      )) : currentHeads(db, page.ids, token, !!filters.project);
      result.page = page.page;
    }
    if (delta) {
      Object.assign(result, changes(db, delta));
    }

    return result;
  } finally {
    if (!pending) {
      forgetCatalog(db, token);
    }
  }
}
