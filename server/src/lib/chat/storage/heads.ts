import type { WebChatHead } from '../../../../../shared/chat/chatListProjection.ts';
import { sha256 } from '../../../../../shared/node/hash.ts';
import type { HistoryDatabase } from './database.ts';
import { shortHead } from './projections.ts';

interface Card {
  web: string;
  hints: string;
}

export interface Scope {
  purpose: string;
  key: string;
  task: string | null;
}

/**
 * Чтение одной карточки сохраняет формат старого API.
 * Предпросмотр уже вычислен в транзакции изменения ленты.
 */
export function readHead(db: HistoryDatabase, id: string) {
  const card = db.get<Card>('SELECT web,hints FROM chats WHERE id=?', id);

  return card ? shortHead(JSON.parse(card.web), JSON.parse(card.hints).preview) : null;
}

/**
 * Список проекций нужен для прежнего полного формата и отдельных
 * служебных клиентов. Пагинация не пользуется этим запросом.
 */
export function webHeads(db: HistoryDatabase) {
  const cards = db.rows<Card>("SELECT web FROM chats WHERE purpose<>'route-editor' ORDER BY id");
  const heads: WebChatHead[] = [];

  for (const card of cards) {
    heads.push(JSON.parse(card.web));
  }

  return heads;
}

/**
 * Проверяем обе стороны связи ключа с задачей, включая конфликтующие
 * старые записи. У маршрута область задаёт только защищённый ключ.
 */
export function findScope(db: HistoryDatabase, { purpose, key, task }: Scope) {
  const rows = db.all<Card>(`SELECT web,hints FROM chats WHERE id IN (
    SELECT id FROM chats WHERE purpose=? AND identity_key=?
    UNION SELECT id FROM chats WHERE purpose=? AND task=? AND ?<>'route-editor'
  ) ORDER BY id`, purpose, key, purpose, task ?? '', purpose);

  return rows.map(({ web, hints }) => shortHead(JSON.parse(web), JSON.parse(hints).preview));
}

/**
 * Для редактора достаточно количества активных разговоров по каждому
 * запрошенному пути, без возврата заголовков и полей задачи.
 */
export function worktreeCounts(db: HistoryDatabase, roots: string[]) {
  const counts = new Map<string, number>();

  for (const root of roots) {
    const row = db.get("SELECT count(*) AS n FROM chats WHERE worktree<>'' AND worktree=? AND archived=0",
      sha256(root));

    counts.set(root, Number(row!.n));
  }

  return counts;
}

/**
 * Совместимость со служебными потребителями полного каталога.
 * Из БД выходят только карточки с короткими предпросмотрами.
 */
export function allHeads(db: HistoryDatabase) {
  const rows = db.all<Card>('SELECT web,hints FROM chats ORDER BY id');

  return rows.map(({ web, hints }) => shortHead(JSON.parse(web), JSON.parse(hints).preview));
}

export interface RecipientCursor {
  id: string;
  created: number;
}

export interface Recipient extends RecipientCursor {
  taskId?: unknown;
  archived?: boolean;
}

/**
 * В прежнем списке head сортировались по createdAt и читались с конца.
 * Время часто совпадает. Второй ключ удерживает порядок без OFFSET и
 * исключает повтор одного чата при переходе к следующей порции.
 */
export function recipients(db: HistoryDatabase, cursor?: RecipientCursor) {
  const page = db.all<{
    id: string;
    created: number;
    web: string;
  }>(
    `SELECT id,created,web FROM chats WHERE archived=0 ${cursor ? 'AND (created,id)<(?,?)' : ''}
    ORDER BY created DESC,id DESC LIMIT 128`,
    ...cursor ? [cursor.created, cursor.id] : [],
  );

  return page.map(({ id, created, web }) => ({
    id,
    created,
    taskId: JSON.parse(web).taskId,
  }));
}
