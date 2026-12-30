import installRoutes from '../plugins/installRoutes.ts';
import type { PluginInstallPort } from '../../lib/packageInstall/service.ts';

import type { FastifyInstance, FastifyReply } from 'fastify';

import { objectOrEmpty } from '../../../../shared/lib/objects.ts';

import { isLocalRequest, isSecureRequest } from '../../plugins/auth.ts';

type Payload = Record<string, unknown>;

/**
 * Служба баз собирается в приложении из реестра движков, хранилища профилей,
 * менеджера сессий и журнала. Здесь она описана снаружи — тем, что реально зовут
 * маршруты. Всё необязательно: тесты подставляют неполную службу, и отсутствие
 * метода обязано давать пустой ответ, а не падение всего раздела.
 */
export interface DbService {
  listEngines?: () => unknown;
  engineSnapshot?: () => unknown;
  listProfiles?: () => unknown;
  createProfile?: (input: unknown) => unknown;
  updateProfile?: (id: string, input: unknown) => unknown;
  deleteProfile?: (id: string) => unknown;
  openSession?: (id: string, password: Buffer, sshSessionId: string, chatOnly: boolean) => unknown;
  checkConnection?: (id: string, password: Buffer, ssh: string, test: 'database' | 'tunnel') => unknown;
  listSessions?: () => unknown;
  listTargets?: (id: string) => unknown;
  grantChatAccess?: (id: string, input: Payload) => unknown;
  changeChatScope?: (id: string, input: Payload) => unknown;
  listRequests?: () => unknown;
  getRequest?: (pid: string) => unknown;
  answerRequest?: (pid: string, input: Payload) => unknown;
  setAgentAccess?: (id: string, allowed: boolean) => unknown;
  closeSession?: (id: string) => unknown;
  schema?: (id: string) => unknown;
  metadata?: (id: string, input: Payload) => unknown;
  previewCell?: (id: string, input: Payload) => unknown;
  query?: (id: string, input: unknown) => unknown;
  listQueries?: () => unknown;
  getQuery?: (id: string) => unknown;
  cancelQuery?: (id: string) => unknown;
  listAudit?: (query: unknown) => unknown;
  answerApproval?: (pid: string, body: Payload) => unknown;
  disable?: () => Promise<void>;
}

export interface DbModuleOptions {
  installs?: PluginInstallPort;
  service?: DbService;
}

interface IdRoute {
  Params: {
    id: string;
  };
  Body: unknown;
}

interface SessionRoute {
  Params: {
    sid: string;
  };
  Body: unknown;
}

interface QueryRoute {
  Params: {
    qid: string;
  };
  Body: unknown;
}

interface ApprovalRoute {
  Params: {
    pid: string;
  };
  Body: unknown;
}

/**
 * Вызов метода службы с запасным ответом. Служба приходит извне и может оказаться
 * неполной; результат остаётся unknown — маршрут разбирает его сам, а не принимает
 * форму чужого объекта на веру.
 */
function operation(
  service: DbService | undefined,
  name: keyof DbService,
  fallback: unknown,
): (...args: unknown[]) => Promise<unknown> {
  const method = service?.[name] as ((...args: unknown[]) => unknown) | undefined;

  return typeof method === 'function'
    ? (...args: unknown[]) => Promise.resolve(method.apply(service, args))
    : async () => fallback;
}

// Машинный код отказа переводится в статус ответа: панель решает по коду, а не по
// тексту — «сессия потеряна» и «так нельзя» ведут человека к разным шагам.
function sendError(reply: FastifyReply, error: unknown) {
  const source = objectOrEmpty(error);
  const value = source.code || source.error;
  const code = typeof value === 'string' && value ? value : 'db_error';
  const status: Record<string, number> = {
    not_found: 404,
    session_not_found: 404,
    session_lost: 409,
    session_busy: 409,
    ambiguous_session: 409,
    chat_access_required: 409,
    engine_not_found: 409,
    ssh_session_not_found: 409,
    ssh_forward_unavailable: 409,
    turn_lost: 409,
    read_only_required: 409,
    chat_scope_unavailable: 409,
    invalid_grant: 400,
    invalid_fields: 400,
    invalid_metadata: 400,
    cell_unavailable: 409,
    metadata_unavailable: 409,
    engine_replacing: 409,
    engine_restart_required: 409,
    engine_recovery_required: 409,
    origin_mismatch: 409,
    already_resolved: 409,
    duplicate_selector: 409,
    invalid_profile: 400,
    connection_failed: 409,
    project_not_found: 400,
    secure_connect_required: 403,
  };

  return reply.code(status[code] || 500).send({
    error: code,
    ...(typeof source.message === 'string' && source.message ? { message: source.message } : {}),
  });
}

/**
 * Session-only HTTP API живо проверяет плагин до каждой операции.
 * Вложенный установщик наследует допуск раздела и сохраняет собственные строгие схемы.
 */
export default async function dbModule(
  fastify: FastifyInstance,
  { service, installs }: DbModuleOptions = {},
): Promise<void> {
  if (!fastify.hasContentTypeParser('application/octet-stream')) {
    fastify.addContentTypeParser(
      'application/octet-stream',
      { parseAs: 'buffer', bodyLimit: 16 * 1_024 },
      (_request, body, done) => done(null, body),
    );
  }
  fastify.addHook('onRequest', async (request, reply) => {
    if (!fastify.pluginEnabled('db')) return reply.code(404).send({ error: 'plugin_disabled' });
    if (request.authKind !== 'session') return reply.code(403).send({ error: 'session_required' });
  });

  const call = (name: keyof DbService, fallback: unknown) => operation(service, name, fallback);

  if (installs) {
    await fastify.register(installRoutes, {
      installs,
      basePath: '/api/db/engine-installs',
      itemSegment: 'engines',
    });
  }

  fastify.get('/api/db/engines', async () => service?.engineSnapshot
    ? service.engineSnapshot() : { engines: await call('listEngines', [])() });
  fastify.get('/api/db/profiles', async () => ({ profiles: await call('listProfiles', [])() }));
  fastify.post<IdRoute>('/api/db/profiles', async (request, reply) => {
    try { return await call('createProfile', null)(request.body || {}); } catch (error) {
      return sendError(reply, error);
    }
  });
  fastify.put<IdRoute>('/api/db/profiles/:id', async (request, reply) => {
    try { return await call('updateProfile', null)(String(request.params.id), request.body || {}); }
    catch (error) { return sendError(reply, error); }
  });
  fastify.delete<IdRoute>('/api/db/profiles/:id', async (request, reply) => {
    try { return { ok: await call('deleteProfile', false)(String(request.params.id)) }; }
    catch (error) { return sendError(reply, error); }
  });
  fastify.post<IdRoute>('/api/db/profiles/:id/check', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');

    const password = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
    const test = objectOrEmpty(request.query).test;

    try {
      if (!isLocalRequest(request) && !isSecureRequest(request)) {
        return sendError(reply, { code: 'secure_connect_required' });
      }
      if (!service?.checkConnection || (test !== 'tunnel' && test !== 'database')
        || !Buffer.isBuffer(request.body) || (test === 'tunnel' && password.length)) {
        return sendError(reply, { code: 'invalid_profile' });
      }

      const ssh = String(request.headers['x-grigdesk-ssh-session-id'] || '');

      return await service.checkConnection(request.params.id, password, ssh, test);
    } catch {
      // Ошибка драйвера может содержать адрес, логин и параметры входа.
      // Пользователю достаточно знать, на каком этапе прервалась проверка.
      return sendError(reply, { code: 'connection_failed' });
    } finally {
      password.fill(0);
    }
  });
  fastify.post<IdRoute>('/api/db/profiles/:id/sessions', async (request, reply) => {
    if (!isLocalRequest(request) && !isSecureRequest(request)) {
      return reply.code(403).send({ error: 'secure_connect_required' });
    }
    const password = Buffer.isBuffer(request.body)
      ? request.body
      : Buffer.from((request.body || '') as string);

    try {
      return await call('openSession', null)(
        String(request.params.id),
        password,
        String(request.headers['x-grigdesk-ssh-session-id'] || ''),
        objectOrEmpty(request.query).access === 'chat',
      );
    } catch (error) {
      return sendError(reply, error);
    } finally {
      password.fill(0);
    }
  });
  fastify.get('/api/db/sessions', async () => ({
    sessions: await call('listSessions', [])(),
    scopedGrants: !!service?.changeChatScope,
  }));
  fastify.get<SessionRoute>('/api/db/sessions/:sid/targets', async (request, reply) => {
    try {
      return { targets: await call('listTargets', [])(request.params.sid) };
    } catch (error) {
      return sendError(reply, error);
    }
  });
  fastify.put<SessionRoute>('/api/db/sessions/:sid/chat-access', async (request, reply) => {
    try {
      return await call('grantChatAccess', { ok: false, error: 'not_available' })(
        request.params.sid, objectOrEmpty(request.body),
      );
    } catch (error) {
      return sendError(reply, error);
    }
  });
  // Отдельный адрес обязателен: старый сервер проигнорировал бы новое поле
  // и открыл доступ к чтению, когда человек разрешил только схему.
  fastify.route<SessionRoute>({
    method: ['PUT', 'PATCH'],
    url: '/api/db/sessions/:sid/chat-permissions',
    // Новый допуск и переключение уже выданного используют разные методы.
    // При отсутствии возможностей сервера старый допуск не запрашиваем.
    async handler(request, reply) {
      const input = objectOrEmpty(request.body);

      if (input.scope !== 'schema' && input.scope !== 'read') {
        return sendError(reply, { code: 'invalid_grant' });
      }
      if (!service?.changeChatScope || !service.grantChatAccess) {
        return sendError(reply, { code: 'not_found' });
      }

      try {
        return request.method === 'PUT'
          ? await service.grantChatAccess(request.params.sid, input)
          : await service.changeChatScope(request.params.sid, input);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  });
  fastify.get('/api/db/requests', async () => ({ waiting: await call('listRequests', [])() }));
  // Фоновый опрос получает только идентификаторы. Поля конкретной
  // карточки читаются при открытии и не должны остаться в кэше.
  fastify.get<ApprovalRoute>('/api/db/requests/:pid', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');

    const detail = await call('getRequest', null)(request.params.pid);

    return detail ? { detail } : sendError(reply, { code: 'already_resolved' });
  });
  fastify.post<ApprovalRoute>('/api/db/requests/:pid', async (request, reply) => {
    const result = await call('answerRequest', { ok: false, error: 'not_found' })(
      request.params.pid, objectOrEmpty(request.body),
    );

    return objectOrEmpty(result).ok === false ? sendError(reply, result) : result;
  });
  fastify.put<SessionRoute>('/api/db/sessions/:sid/agent-access', async (request, reply) => {
    try {
      return await call('setAgentAccess', null)(
        String(request.params.sid), objectOrEmpty(request.body).allowed === true,
      );
    } catch (error) { return sendError(reply, error); }
  });
  fastify.delete<SessionRoute>('/api/db/sessions/:sid', async (request, reply) => {
    try { return { ok: await call('closeSession', false)(String(request.params.sid)) }; }
    catch (error) { return sendError(reply, error); }
  });
  fastify.get<SessionRoute>('/api/db/sessions/:sid/schema', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');

    try {
      return await call('schema', null)(String(request.params.sid));
    } catch (error) {
      return sendError(reply, error);
    }
  });
  fastify.post<SessionRoute>('/api/db/sessions/:sid/metadata', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');

    if (!service?.metadata) {
      return sendError(reply, { code: 'metadata_unavailable' });
    }

    try {
      return await service.metadata(request.params.sid, objectOrEmpty(request.body));
    } catch (error) {
      return sendError(reply, error);
    }
  });
  fastify.post<SessionRoute>('/api/db/sessions/:sid/cell-preview', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');

    if (!service?.previewCell) {
      return sendError(reply, { code: 'cell_unavailable' });
    }

    try {
      return await service.previewCell(request.params.sid, objectOrEmpty(request.body));
    } catch (error) {
      return sendError(reply, error);
    }
  });
  fastify.post<SessionRoute>('/api/db/sessions/:sid/query', async (request, reply) => {
    try {
      const result = await call('query', null)(String(request.params.sid), request.body || {});
      return reply.code(202).send(result);
    } catch (error) { return sendError(reply, error); }
  });
  fastify.get('/api/db/queries', async () => ({ queries: await call('listQueries', [])() }));
  fastify.get<QueryRoute>('/api/db/queries/:qid', async (request, reply) => {
    try { return await call('getQuery', null)(String(request.params.qid)); }
    catch (error) { return sendError(reply, error); }
  });
  fastify.post<QueryRoute>('/api/db/queries/:qid/cancel', async (request, reply) => {
    try { return await call('cancelQuery', null)(String(request.params.qid)); }
    catch (error) { return sendError(reply, error); }
  });
  fastify.get('/api/db/audit', async (request) => call('listAudit', { items: [] })(request.query));
  fastify.post<ApprovalRoute>('/api/db/approvals/:pid', async (request, reply) => {
    try {
      const result = await call('answerApproval', { ok: false, error: 'not_found' })(
        String(request.params.pid), { allow: objectOrEmpty(request.body).allow === true },
      );

      return objectOrEmpty(result).ok === false ? sendError(reply, result) : result;
    } catch (error) { return sendError(reply, error); }
  });
}
