import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import type { StorageSelection } from '../../../../shared/runtime/storageCleanup.ts';
import { sha256 } from '../../../../shared/node/hash.ts';
import { StorageCleanupService, StorageRequestError } from '../../lib/storageCleanup.ts';
import { readCookie, SESSION_COOKIE } from '../../plugins/auth.ts';

export const STORAGE_API = '/api/system/storage';

const age = {
  type: 'integer',
  minimum: 1,
  maximum: 3650,
};
const previewSchema = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: { runDays: { anyOf: [age, { type: 'null' }] }, cacheDays: age },
};
const id = { type: 'string', pattern: '^[a-f0-9-]{36}$' };

/**
 * Привязывает подтверждение к сессии или устройству. В журнале остаётся хеш,
 * из которого нельзя восстановить cookie окна.
 */
function owner(request: FastifyRequest): string {
  const principal = request.authPrincipal;

  if (principal?.kind === 'device') {
    return sha256(`device:${principal.deviceId}`);
  }

  return sha256(`session:${readCookie(request.headers.cookie, SESSION_COOKIE) ?? ''}`);
}

/**
 * JSON-запросы мутаций принимает только приложение с действующей сессией.
 * Проверка заголовка дополняет штатный session-only гард маршрута.
 */
async function gate(request: FastifyRequest, reply: FastifyReply) {
  reply.header('Cache-Control', 'private, no-store');

  if (request.authKind !== 'session') {
    return reply.code(403).send({ error: 'session-required' });
  }

  if (request.method === 'POST' && request.headers['sec-fetch-site'] === 'cross-site') {
    return reply.code(403).send({ error: 'session-required' });
  }

  if (request.method === 'POST' && request.headers['content-type']?.split(';')[0] !== 'application/json') {
    return reply.code(415).send({ error: 'unsupported-media-type' });
  }
}

/**
 * Тонкий HTTP-слой возвращает только машинные причины и идентификаторы.
 * Сбой хранилища не раскрывает абсолютный путь к файлу журнала.
 */
async function respond<T>(reply: FastifyReply, action: () => Promise<T>, status = 200) {
  try {
    return reply.code(status).send(await action());
  } catch (error) {
    if (error instanceof StorageRequestError) {
      return reply.code(error.status).send({ error: error.code });
    }

    return reply.code(500).send({ error: 'io-error' });
  }
}

/**
 * Все обходы запускаются явными POST. Подтверждение принимает только ID,
 * а постраничный GET позволяет восстановить состояние при повторном входе.
 */
export function registerStorageRoutes(app: FastifyInstance, service: StorageCleanupService) {
  app.addHook('onClose', () => service.close());

  app.get(STORAGE_API, { onRequest: gate }, (request, reply) =>
    respond(reply, () => service.summary(owner(request))));

  app.post(`${STORAGE_API}/inventory`, { onRequest: gate }, (request, reply) => respond(reply, async () => ({
    operationId: await service.inventoryJob(owner(request)),
  }), 202));

  app.post<{ Body: StorageSelection }>(`${STORAGE_API}/previews`, {
    onRequest: gate, schema: { body: previewSchema },
  }, (request, reply) => respond(reply, async () => ({
    operationId: await service.previewJob(request.body, owner(request)),
  }), 202));

  app.post<{ Body: { previewId: string } }>(`${STORAGE_API}/cleanups`, {
    onRequest: gate,
    schema: { body: {
      type: 'object',
      required: ['previewId'],
      additionalProperties: false,
      properties: { previewId: id },
    } },
  }, (request, reply) => respond(reply, async () => ({
    operationId: await service.confirm(request.body.previewId, owner(request)),
  }), 202));

  app.get<{ Params: { id: string }; Querystring: { offset?: number } }>(`${STORAGE_API}/operations/:id`, {
    onRequest: gate,
    schema: {
      params: {
        type: 'object',
        required: ['id'],
        properties: { id },
      },
      querystring: { type: 'object', properties: { offset: { type: 'integer', minimum: 0 } } },
    },
  }, (request, reply) => respond(reply, () =>
    service.page(request.params.id, request.query.offset ?? 0, owner(request))));
}
