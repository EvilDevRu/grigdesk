import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { isRecord } from '../../../../shared/lib/objects.ts';
import {
  MAX_STORAGE_GIB, type StorageLimits, type StoragePageView, type StorageProjectChoice, type StorageSelection,
} from '../../../../shared/runtime/storageCleanup.ts';
import { sha256 } from '../../../../shared/node/hash.ts';
import { StorageCleanupService, StorageRequestError } from '../../lib/storageCleanup.ts';
import { StorageBudgetError } from '../../lib/storageBudget.ts';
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
const projectRoute = `${STORAGE_API}/projects/:projectId`;
const limit = {
  type: 'integer',
  minimum: 0,
  maximum: MAX_STORAGE_GIB,
};
const projectParams = {
  type: 'object',
  required: ['projectId'],
  properties: { projectId: { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,40}$' } },
};

interface ProjectRequest {
  Params: { projectId: string };
}

interface ProjectConfirm extends ProjectRequest {
  Body: StorageProjectChoice & { previewId: string };
}

/**
 * До нормализации схемы запрещаем потерю незнакомого фильтра. В частности,
 * строка или число не должны превращаться в согласие на удаление оригиналов.
 */
function exactFields(...fields: string[]) {
  const numeric = ['revision', 'reserveGiB', 'projectGiB', 'runGiB', 'cacheDays'];

  return async (request: FastifyRequest, reply: FastifyReply) => {
    const data = request.body;

    if (!isRecord(data) || Object.keys(data).some((key) => !fields.includes(key))
      || numeric.some((key) => key in data && !Number.isInteger(data[key]))
      || data.runDays != null && !Number.isInteger(data.runDays)
      || data.compare !== undefined && typeof data.compare !== 'boolean'
      || data.acceptLoss !== undefined && typeof data.acceptLoss !== 'boolean'
      || data.fileIds !== undefined
        && (!Array.isArray(data.fileIds) || !data.fileIds.every(Number.isInteger))) {
      return reply.code(400).send({ error: 'invalid-selection' });
    }
  };
}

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

    if (error instanceof StorageBudgetError) {
      return reply.code(error.code === 'invalid-limits' ? 400 : 409).send({ error: error.code });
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
    onRequest: gate,
    preValidation: exactFields('runDays', 'cacheDays'),
    schema: { body: previewSchema },
  }, (request, reply) => respond(reply, async () => ({
    operationId: await service.previewJob(request.body, owner(request)),
  }), 202));

  app.post<{ Body: { previewId: string } }>(`${STORAGE_API}/cleanups`, {
    onRequest: gate,
    preValidation: exactFields('previewId'),
    schema: { body: {
      type: 'object',
      required: ['previewId'],
      additionalProperties: false,
      properties: { previewId: id },
    } },
  }, (request, reply) => respond(reply, async () => ({
    operationId: await service.confirm(request.body.previewId, owner(request)),
  }), 202));

  app.get<ProjectRequest>(projectRoute, {
    onRequest: gate,
    schema: { params: projectParams },
  }, (request, reply) => respond(reply, () => service.projectSettings(request.params.projectId)));

  app.post<ProjectRequest & { Body: StorageLimits }>(`${projectRoute}/limits`, {
    onRequest: gate,
    preValidation: exactFields('revision', 'reserveGiB', 'projectGiB', 'runGiB'),
    schema: {
      params: projectParams,
      body: {
        type: 'object',
        required: ['revision', 'reserveGiB', 'projectGiB', 'runGiB'],
        additionalProperties: false,
        properties: {
          revision: { type: 'integer', minimum: 0 },
          reserveGiB: limit,
          projectGiB: limit,
          runGiB: limit,
        },
      },
    },
  }, (request, reply) => respond(reply, () =>
    service.projectSettings(request.params.projectId, request.body)));

  // Отдельный адрес гарантирует, что старая версия сервера не отбросит
  // незнакомый фильтр и не подменит его глобальной уборкой всех проектов.
  app.post<ProjectRequest & { Body: { compare?: boolean } }>(`${projectRoute}/previews`, {
    onRequest: gate,
    preValidation: exactFields('compare'),
    schema: {
      params: projectParams,
      body: {
        type: 'object',
        additionalProperties: false,
        properties: { compare: { type: 'boolean' } },
      },
    },
  }, (request, reply) => respond(reply, async () => ({
    operationId: await service.previewJob(
      { runDays: null }, owner(request), request.params.projectId, request.body.compare,
    ),
  }), 202));

  app.post<ProjectConfirm>(`${projectRoute}/cleanups`, {
    onRequest: gate,
    preValidation: exactFields('previewId', 'mode', 'fileIds', 'acceptLoss'),
    schema: {
      params: projectParams,
      body: {
        type: 'object',
        required: ['previewId', 'mode'],
        additionalProperties: false,
        properties: {
          previewId: id,
          mode: { type: 'string', enum: ['safe', 'selective', 'full'] },
          fileIds: {
            type: 'array',
            maxItems: 5000,
            items: { type: 'integer', minimum: 1 },
          },
          acceptLoss: { type: 'boolean' },
        },
      },
    },
  }, (request, reply) => respond(reply, async () => ({
    operationId: await service.confirm(request.body.previewId, owner(request), {
      projectId: request.params.projectId,
      choice: request.body,
    }),
  }), 202));

  app.get<{
    Params: { id: string };
    Querystring: { offset?: number; view?: StoragePageView };
  }>(`${STORAGE_API}/operations/:id`, {
    onRequest: gate,
    schema: {
      params: {
        type: 'object',
        required: ['id'],
        properties: { id },
      },
      querystring: {
        type: 'object',
        properties: {
          offset: { type: 'integer', minimum: 0 },
          view: { type: 'string', enum: ['all', 'copies', 'other', 'issues'] },
        },
      },
    },
  }, (request, reply) => respond(reply, () =>
    service.page(request.params.id, request.query.offset ?? 0, owner(request), request.query.view)));
}
