// Модуль трекера — доска «Рабочего стола», детали задач и управляемые мутации портала.
// Все действия проходят через единый сериализованный фасад трекера с общей сессией.
import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import type { TrackerFacade } from '../../lib/trackers/facade.ts';
import { TrackerError } from '../../lib/trackers/contract.ts';
import type { TrackerReadOptions } from '../../lib/trackers/contract.ts';
import { withTrackerRequestRead } from '../../lib/trackers/requestRead.ts';
import {
  TrackerValidationError,
  normalizeTaskUpdateFields,
  checklistItemId,
  normalizeChecklistAdd,
  normalizeChecklistUpdate,
  normalizeTaskTags,
} from '../../lib/trackers/taskFields.ts';

export interface TrackerModuleOptions {
  tracker: TrackerFacade;
}

// Свободная запись портала: форму задаёт внешний драйвер.
type Payload = Record<string, unknown>;

// Маршруты этого модуля: у всех задачных ручек один и тот же параметр адреса.
type TaskRoute = {
  Params: {
    id: string;
    driverId?: string;
    action?: string;
    itemId?: string;
  };
  Querystring: { q?: string };
  Body: unknown;
};

/** Текст отказа портала: до сюда доезжают и ошибки сети, и брошенные строки. */
function failureText(error: unknown): string {
  return String((error as { message?: unknown } | null)?.message || error);
}

/**
 * Прежние HTTP-пути делегируют операции общему фасаду выбранного трекера.
 * Сервер сохраняет разрешение media-имён и проверку поколения новых клиентов.
 */
async function trackerModule(fastify: FastifyInstance, opts: TrackerModuleOptions): Promise<void> {
  const targets = new WeakMap<FastifyRequest, TrackerFacade>();

  /**
   * Цель разрешается один раз до заголовка поколения и любых вложений.
   * Readback использует тот же фасад даже после асинхронного эффекта.
   */
  const targetOf = (request: FastifyRequest): TrackerFacade => {
    const cached = targets.get(request);

    if (cached) {
      return cached;
    }

    const params = request.params as { driverId?: string };
    const routeId = params.driverId ?? (request.routeOptions.url?.startsWith('/api/tracker/task/')
      && request.routeOptions.url !== '/api/tracker/task/:id'
      && !request.routeOptions.url?.startsWith('/api/tracker/task/:id/') ? 'task' : undefined);
    const body = request.body as Payload | null;
    const board = request.method === 'POST' && request.url.endsWith('/tasks') ? body?.board : undefined;

    if (board !== undefined && (typeof board !== 'string' || (routeId && routeId !== board))) {
      throw new TrackerError('tracker_target_conflict', 'Адрес и доска задачи не совпадают', 400);
    }

    const id = routeId ?? board;
    const target = typeof id === 'string' ? opts.tracker.forDriver(id) : opts.tracker;

    target.captureContext?.();
    targets.set(request, target);

    return target;
  };

  registerTrackerRoutes(fastify, targetOf, '/api/tracker');
  registerTrackerRoutes(fastify, targetOf, '/api/tracker/:driverId', true);
  registerTrackerRoutes(fastify, targetOf, '/api/tracker/task', true);
}

/**
 * Обе семьи маршрутов используют одни обработчики и один контекст запроса.
 * Статический префикс task сохраняет допустимое имя драйвера без перехвата legacy detail.
 */
function registerTrackerRoutes(
  fastify: FastifyInstance,
  targetOf: (request: FastifyRequest) => TrackerFacade,
  prefix: string,
  addressed = false,
): void {

  // Новые клиенты фиксируют поколение при подготовке мутации.
  // Legacy HTTP и CLI без заголовка продолжают обращаться к текущему выбору.
  const assertGeneration = (request: FastifyRequest) => {
    if (!request.url.startsWith('/api/tracker/')) {
      return;
    }

    const generation = request.headers['x-grigdesk-tracker-generation'];

    if (generation !== undefined) {
      if (typeof generation !== 'string' || !/^\d+$/.test(generation)) {
        throw new TrackerError('tracker_context_changed', 'Некорректное поколение трекера', 409);
      }

      if (!Number.isSafeInteger(Number(generation))) {
        throw new TrackerError('tracker_context_changed', 'Некорректное поколение трекера', 409);
      }

      targetOf(request).assertContext?.(Number(generation));
    }
  };

  /**
   * Дополняет неизменённые данные портала разрешёнными Telegram-обсуждениями.
   * Одна функция обслуживает чтение и ответ после редактирования, чтобы DTO не расходились.
   */
  const taskWithDiscussion = async (
    tracker: TrackerFacade,
    id: string,
    options: TrackerReadOptions = {},
  ): Promise<unknown> => {
    const task = await tracker.taskDetail(id, options) as Payload | null;

    if (typeof fastify.telegramDiscussion !== 'function' || !task) {
      return task;
    }

    const text = [task.title, task.description].filter(Boolean).join('\n');
    const telegram = await fastify.telegramDiscussion(text) as { links?: unknown[] };

    return telegram?.links?.length ? { ...task, telegram } : task;
  };

  if (addressed) {
    fastify.get(`${prefix}/context`, wrapContext);
  }

  /**
   * Прямая ссылка подтверждает источник даже при отсутствии задачи на доске.
   * Ошибка адресной цели сохраняет свой HTTP-статус и не обращается к дефолту.
   */
  async function wrapContext(request: FastifyRequest, reply: FastifyReply) {
    try {
      return await targetOf(request).context();
    } catch (error) {
      return reply.code(error instanceof TrackerError ? error.status : 503).send({
        error: error instanceof TrackerError ? error.code : 'tracker_unavailable',
        message: failureText(error),
      });
    }
  }

  // Полный дашборд: задачи + на контроле + я поставил + показатели + графики.
  fastify.get(`${prefix}/dashboard`, async (request, reply) => {
    try {
      const background = request.headers['x-grigdesk-tracker-refresh'] === 'background';

      return await withTrackerRequestRead(request, reply,
        (options) => targetOf(request).getDashboard(background ? { ...options, background } : options));
    } catch (err) {
      const message = failureText(err);
      const known = err instanceof TrackerError;

      return reply.code(known ? err.status : 502).send({
        error: known ? err.code : 'tracker_error',
        message,
      });
    }
  });

  // Детали одной задачи.
  //
  // Плюс разворот телеграм-ссылок из текста задачи — ОТДЕЛЬНЫМ полем `telegram`.
  // Тело задачи при этом не меняется ни на байт: человек читает описание из
  // портала, а не нашу версию описания. Нашлось нечего — поля нет вовсе, чтобы
  // ответ обычной задачи остался прежним.
  //
  // Ссылка на декоратор ленивая (проверка в момент запроса): модуль telegram
  // регистрируется ПОЗЖЕ tracker, а к первому запросу он уже на месте. Выключенный
  // плагин, сломанный архив или молчащий Телеграм отдают пустоту — карточка
  // задачи открывается в любом случае (см. modules/telegram).
  fastify.get<TaskRoute>(`${prefix}/task/:id`, async (request, reply) => {
    const id = addressed && !/^\d+$/.test(request.params.id) ? ''
      : String(request.params.id).replace(/[^0-9]/g, '');

    if (!id) {
      return reply.code(400).send({ error: 'bad_task_id' });
    }

    try {
      assertGeneration(request);

      const context = targetOf(request).captureContext?.();
      const result = await withTrackerRequestRead(request, reply,
        (options) => taskWithDiscussion(targetOf(request), id, options));

      if (context) {
        targetOf(request).assertContext(context);
      }

      return result;
    } catch (err) {
      if (err instanceof TrackerError) {
        return reply.code(err.status).send({ error: err.code, message: err.message });
      }

      return reply.code(err instanceof TrackerError ? err.status : 502).send({
        error: err instanceof TrackerError ? err.code : 'tracker_error', message: failureText(err),
      });
    }
  });

  // Поиск пользователей (для выбора исполнителя).
  fastify.get<TaskRoute>(`${prefix}/users`, async (request, reply) => {
    try {
      const users = await withTrackerRequestRead(request, reply,
        (options) => targetOf(request).findUsers(request.query.q || '', options));

      return { users };
    } catch (err) {
      return reply.code(err instanceof TrackerError ? err.status : 502).send({
        error: err instanceof TrackerError ? err.code : 'tracker_error', message: failureText(err),
      });
    }
  });

  // Доступные текущему пользователю проекты/рабочие группы для поля GROUP_ID задачи.
  fastify.get(`${prefix}/groups`, async (request, reply) => {
    try {
      const groups = await withTrackerRequestRead(request, reply,
        (options) => targetOf(request).listGroups(options));

      return { groups };
    } catch (err) {
      return reply.code(err instanceof TrackerError ? err.status : 502).send({
        error: err instanceof TrackerError ? err.code : 'tracker_error', message: failureText(err),
      });
    }
  });

  // --- Действия (мутации; требуют токен, если задан). ---
  const wrap = (
    fn: (request: FastifyRequest<TaskRoute>) => Promise<unknown> | unknown,
  ) => async (request: FastifyRequest<TaskRoute>, reply: FastifyReply) => {
    try {
      targetOf(request);
      assertGeneration(request);

      return await fn(request);
    } catch (err) {
      const badRequest = err instanceof TrackerValidationError;
      const trackerError = err instanceof TrackerError;

      return reply.code(trackerError ? err.status : badRequest ? 400 : 502).send({
        error: trackerError || badRequest ? err.code : 'tracker_error',
        message: failureText(err),
      });
    }
  };
  const taskId = (request: FastifyRequest<TaskRoute>) => {
    if (addressed && !/^\d+$/.test(request.params.id)) {
      throw new TrackerValidationError('Некорректный номер задачи');
    }

    return String(request.params.id).replace(/[^0-9]/g, '');
  };

  /**
   * Новые мутации не превращают повреждённый адрес в номер другой задачи.
   * Прежняя очистка legacy-путей остаётся в их существующем обработчике.
   */
  const mutationTaskId = (request: FastifyRequest<TaskRoute>) => {
    const id = request.params.id;

    if (!/^\d+$/u.test(id)) {
      throw new TrackerValidationError('Некорректный номер задачи');
    }

    return id;
  };

  // Создание задачи. `frames` — кадры записи из раздела «Видео»: браузер присылает
  // ИМЯ кадра, а путь на диске подставляет сам media (декоратор `mediaFramePath`).
  // Принимать путь от клиента здесь нельзя: это ручка, которая грузит файлы на портал,
  // и произвольный путь означал бы «залей туда что скажу». Ссылка ленивая — модуль
  // media регистрируется отдельно, а при выключенном плагине кадров просто нет.
  fastify.post<TaskRoute>(`${prefix}/tasks`, wrap((r) => {
    const body = { ...((r.body || {}) as Payload) };

    delete body.board;
    targetOf(r).assertAttachments?.(body);

    const names = Array.isArray(body.frames) ? body.frames : [];
    const clips = Array.isArray(body.clips) ? body.clips : [];

    delete body.frames;
    delete body.clips;
    // Фрагмент записи — такое же вложение по ИМЕНИ, что и кадр, и путь ему так же
    // подставляет сам media. На портал уезжает только вырезанный кусок вокруг места
    // задачи: сама встреча остаётся в GrigDesk, и «залей запись целиком» этот путь не
    // умеет — длину куска ограничивает нарезка, а имя проверяется буквально.
    if (clips.length && typeof fastify.mediaClipPath === 'function') {
      const paths = clips
        .map((name) => fastify.mediaClipPath?.(String(name)))
        .filter((value): value is string => Boolean(value));
      const files = paths.map((path, i) => ({
        path,
        name: i ? `фрагмент-${i + 1}.mp4` : 'фрагмент.mp4',
      }));

      if (files.length) {
        body.images = [...(Array.isArray(body.images) ? body.images : []), ...files];
      }
    }
    if (names.length && typeof fastify.mediaFramePath === 'function') {
      const paths = names
        .map((name) => fastify.mediaFramePath?.(String(name)))
        .filter((value): value is string => Boolean(value));
      // На портале у вложения видно ИМЯ, а служебное `p0-00272s.jpg` читается мусором.
      // Таймкод в него не кладём: имя кадра несёт локальную секунду своей части, а в
      // описании задачи стоит сквозная — два разных числа сбивали бы с толку сильнее,
      // чем их отсутствие.
      const files = paths.map((path, i) => ({ path, name: i ? `запись-${i + 1}.jpg` : 'запись.jpg' }));
      // Исчезнувший кадр (истёк TTL, сменился разбор) задачу не отменяет: описание с
      // таймкодом на месте, и терять из-за картинки уже готовую постановку незачем.
      if (files.length) {
        body.images = [...(Array.isArray(body.images) ? body.images : []), ...files];
      }
    }

    return targetOf(r).createTask(body);
  }));

  fastify.put<TaskRoute>(`${prefix}/task/:id`, wrap(async (r) => {
    const id = taskId(r);

    if (!id) {
      throw new TrackerValidationError('Некорректный номер задачи');
    }

    const fields = normalizeTaskUpdateFields(r.body);
    const context = targetOf(r).captureContext?.();

    await targetOf(r).updateTask(id, fields);

    if (context) {
      targetOf(r).assertContext(context);
    }

    return taskWithDiscussion(targetOf(r), id);
  }));
  fastify.post<TaskRoute>(`${prefix}/task/:id/comment`, wrap((r) => targetOf(r).addComment(
    taskId(r),
    ((r.body || {}) as Payload).text || '',
  )));

  // Комментарии задачи (для таба в модалке): без системных, свежие снизу.
  fastify.get<TaskRoute>(`${prefix}/task/:id/comments`, async (request, reply) => {
    try {
      const page = await withTrackerRequestRead(request, reply,
        (options) => targetOf(request).taskPageData(taskId(request), options)) as Payload;
      const comments = Array.isArray(page.comments) ? page.comments as Payload[] : [];

      return {
        comments: comments.filter((comment) => !comment.isSystem),
        ...(Array.isArray(page.tags) ? { tags: page.tags } : {}),
        ...(Array.isArray(page.subtasks) ? { subtasks: page.subtasks } : {}),
      };
    } catch (error) {
      return reply.code(502).send({ error: 'tracker_error', message: failureText(error) });
    }
  });

  fastify.post<TaskRoute>(`${prefix}/task/:id/timer/:action`, wrap((r) => {
    const a = String(r.params.action ?? '');

    if (!['start', 'pause', 'stop'].includes(a)) {
      throw new Error(`неизвестное действие таймера: ${a}`);
    }

    return targetOf(r).timer(a, taskId(r));
  }));

  fastify.delete<TaskRoute>(`${prefix}/task/:id`, wrap(async (r) => {
    const id = taskId(r);

    if (!id) {
      throw new TrackerValidationError('Некорректный номер задачи');
    }

    await targetOf(r).deleteTask(id);

    return { ok: true };
  }));

  fastify.post<TaskRoute>(`${prefix}/task/:id/complete`, wrap((r) => targetOf(r).completeTask(taskId(r))));
  fastify.post<TaskRoute>(`${prefix}/task/:id/renew`, wrap((r) => targetOf(r).renewTask(taskId(r))));

  fastify.post<TaskRoute>(`${prefix}/task/:id/checklist`, wrap((r) => (
    targetOf(r).addChecklistItem(mutationTaskId(r), normalizeChecklistAdd(r.body))
  )));
  fastify.put<TaskRoute>(`${prefix}/task/:id/checklist/:itemId`, wrap((r) => (
    targetOf(r).updateChecklistItem(mutationTaskId(r), checklistItemId(r.params.itemId),
      normalizeChecklistUpdate(r.body))
  )));
  fastify.delete<TaskRoute>(`${prefix}/task/:id/checklist/:itemId`, wrap((r) => (
    targetOf(r).deleteChecklistItem(mutationTaskId(r), checklistItemId(r.params.itemId))
  )));
  fastify.put<TaskRoute>(`${prefix}/task/:id/tags`, wrap((r) => (
    targetOf(r).updateTaskTags(mutationTaskId(r), normalizeTaskTags(r.body))
  )));
  fastify.post<TaskRoute>(`${prefix}/task/:id/approve`, wrap((r) => (
    targetOf(r).approveTask(mutationTaskId(r))
  )));
  fastify.post<TaskRoute>(`${prefix}/task/:id/disapprove`, wrap((r) => (
    targetOf(r).disapproveTask(mutationTaskId(r))
  )));
}

export default fp(trackerModule, { name: 'module-tracker' });
