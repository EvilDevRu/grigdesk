import type { PermissionQueue, PermissionEntry } from '../chat/permissionQueue.ts';
import { normalizeDbResult } from './result.ts';
import type { LimitedDbResult } from './result.ts';

type Payload = Record<string, unknown>;

function record(row: unknown): Payload {
  return row && typeof row === 'object' && !Array.isArray(row) ? row as Payload : { value: row };
}

/**
 * Для схемы и обычного результата действует одинаковый отбор верхнего уровня.
 * Даже единственная строка без именованных полей требует выбора значения.
 */
export function reviewRows(result: LimitedDbResult) {
  const rows = result.rows.map(record);
  const fields = [...new Set(rows.flatMap((row) => Object.keys(row)))];

  return {
    ...result,
    rows,
    fields,
  };
}

type Preview = ReturnType<typeof reviewRows>;

/**
 * Ошибочный выбор не закрывает вопрос. Отдельная проверка в посреднике
 * сохраняет тот же запрет, если решение пришло не через HTTP.
 */
function validFields(preview: Preview, fields: unknown): fields is string[] {
  return Array.isArray(fields) && (fields.length > 0 || !preview.rows.length)
    && fields.every((key) => typeof key === 'string' && preview.fields.includes(key));
}

/**
 * В ответ модели не попадают имена скрытых полей или исходный объём в байтах.
 * Нормализация выполняется заново после отбора, включая ограничение размера.
 */
export async function selectedResult(
  preview: Preview,
  fields: unknown[],
  limits: Payload,
) {
  if (!validFields(preview, fields)) {
    return null;
  }

  const selected = new Set(fields);
  const rows = preview.rows.map((row) => Object.fromEntries(
    Object.entries(row).filter(([key]) => selected.has(key)),
  ));

  return normalizeDbResult(rows, {
    maxRows: Number(limits.maxRows) || 1000,
    maxBytes: Number(limits.maxBytes) || 256 * 1024,
    completed: !preview.truncated,
  });
}

/**
 * Предпросмотр находится только в записи очереди до решения человека.
 * В общий поток событий, историю чата и обычную карточку он не копируется.
 */
function requestHeader(entry: PermissionEntry) {
  return {
    pid: entry.pid,
    sessionId: entry.sessionId,
    chatKey: entry.chatKey,
    phase: entry.dbPreview ? 'release' : 'execute',
  };
}

function requestView(entry: PermissionEntry) {
  const presentation = entry.presentation as Payload;

  return {
    ...requestHeader(entry),
    query: presentation.query,
    params: entry.dbParams,
    preview: entry.dbPreview,
  };
}

/**
 * Обычное разрешение БД не подтверждает отправку результата. Проверяем
 * этап до извлечения из очереди, чтобы устаревшее окно не сняло вопрос.
 */
export function createDbReview(queue: PermissionQueue) {
  const pending = () => queue.waiting().filter((entry) => entry.origin === 'db' && entry.dbReview);

  return {
    list: () => pending().map(requestHeader),
    get(pid: string) {
      const entry = queue.get(pid);

      return entry?.origin === 'db' && entry.dbReview ? requestView(entry) : null;
    },
    // Только текущий этап адресной карточки может закрыть вопрос.
    // Для непустого результата обязательно явное указание доступных полей.
    async answer(pid: string, input: Payload) {
      const entry = queue.get(pid);

      if (entry?.origin !== 'db' || !entry.dbReview || typeof input.allow !== 'boolean'
        || input.phase !== (entry.dbPreview ? 'release' : 'execute')) {
        return { ok: false, error: 'origin_mismatch' };
      }

      if (entry.dbPreview && input.allow && !validFields(entry.dbPreview as Preview, input.fields)) {
        return { ok: false, error: 'invalid_fields' };
      }

      return queue.answer(pid, 'db', { allow: input.allow, answers: input.fields });
    },
    answerLegacy(pid: string, input: Payload) {
      if (queue.get(pid)?.dbReview) {
        return { ok: false, error: 'origin_mismatch' };
      }

      return queue.answer(pid, 'db', input);
    },
  };
}
