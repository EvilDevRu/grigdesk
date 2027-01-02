import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { isRecord } from '../../../../shared/lib/objects.ts';
import {
  MAX_STORAGE_GIB, MAX_STORAGE_SELECTION, STORAGE_CATEGORIES, STORAGE_CLEANUP_ACTIONS,
  STORAGE_RUN_ACTIONS, validStoragePolicy,
  type StorageLimits, type StoragePageView, type StorageProjectChoice,
  type StorageSelection, type StorageFolderRequest, type StorageFolderChoice, type StorageMachineEdit,
  type StorageCategory,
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
const selectionIds = {
  type: 'array',
  minItems: 1,
  maxItems: MAX_STORAGE_SELECTION,
  items: { type: 'integer', minimum: 1 },
};
const folderActions = {
  type: 'string',
  enum: STORAGE_RUN_ACTIONS,
};
const choiceSchema = {
  params: projectParams,
  body: {
    type: 'object',
    required: ['previewId', 'mode'],
    additionalProperties: false,
    properties: {
      previewId: id,
      mode: { type: 'string', enum: ['safe', 'selective', 'full', 'runs'] },
      fileIds: selectionIds,
      runIds: selectionIds,
      action: folderActions,
      acceptLoss: { type: 'boolean' },
    },
  },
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
  const numeric = ['revision', 'reserveGiB', 'maxRunGiB', 'projectGiB', 'runGiB', 'cacheDays',
    'olderThanMs', 'keepGenerations'];

  return async (request: FastifyRequest, reply: FastifyReply) => {
    const data = request.body;

    if (!isRecord(data) || Object.keys(data).some((key) => !fields.includes(key))
      || numeric.some((key) => key in data && !Number.isSafeInteger(data[key]))
      || data.interrupted !== undefined && data.interrupted !== true
      || data.scope !== undefined && typeof data.scope !== 'string'
      || data.category !== undefined && typeof data.category !== 'string'
      || data.projectId != null && typeof data.projectId !== 'string'
      || data.runNames !== undefined && (!Array.isArray(data.runNames)
        || data.runNames.some((name) => typeof name !== 'string'))
      || data.previewId !== undefined && typeof data.previewId !== 'string'
      || data.confirmation !== undefined && typeof data.confirmation !== 'string'
      || data.runDays != null && !Number.isInteger(data.runDays)
      || data.compare !== undefined && typeof data.compare !== 'boolean'
      || data.policy !== undefined && !validStoragePolicy(data.policy)
      || data.projects !== undefined && !Array.isArray(data.projects)
      || data.grouped !== undefined && typeof data.grouped !== 'boolean'
      || data.mode !== undefined && typeof data.mode !== 'string'
      || data.action !== undefined && typeof data.action !== 'string'
      || data.acceptLoss !== undefined && typeof data.acceptLoss !== 'boolean'
      || [data.fileIds, data.runIds, data.ids].some((ids) => ids !== undefined
        && (!Array.isArray(ids) || !ids.every(Number.isSafeInteger)))) {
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
 * Контракт папок использует короткую локальную сессию и тот же слот заданий.
 * Клиенты передают номера строк своего снимка. Сервер не принимает пути с диска.
 */
function registerFolderRoutes(app: FastifyInstance, service: StorageCleanupService) {
  const base = STORAGE_API + '/folders';
  const positive = {
    type: 'integer',
    minimum: 1,
    maximum: Number.MAX_SAFE_INTEGER,
  };

  app.get(base, { onRequest: gate }, (_request, reply) => respond(reply, () => service.folderSources()));

  app.post<{ Body: StorageFolderRequest }>(`${base}/previews`, {
    onRequest: gate,
    preValidation: exactFields('scope', 'projectId', 'runNames', 'olderThanMs', 'keepGenerations',
      'interrupted', 'action'),
    schema: { body: {
      type: 'object',
      required: ['scope'],
      additionalProperties: false,
      properties: {
        scope: { type: 'string', enum: ['runs', 'topics'] },
        action: { type: 'string', enum: STORAGE_CLEANUP_ACTIONS },
        interrupted: { const: true },
        projectId: { type: ['string', 'null'], pattern: projectParams.properties.projectId.pattern },
        runNames: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_STORAGE_SELECTION,
          items: { type: 'string', maxLength: 70 },
        },
        olderThanMs: positive,
        keepGenerations: positive,
      },
    } },
  }, (request, reply) => respond(reply, async () => ({
    operationId: await service.previewFolders(request.body, owner(request)),
  }), 202));

  app.post<{ Body: { previewId: string; category: StorageCategory } }>(`${base}/plan`, {
    onRequest: gate,
    preValidation: exactFields('previewId', 'category'),
    schema: { body: {
      type: 'object',
      required: ['previewId', 'category'],
      additionalProperties: false,
      properties: {
        previewId: id,
        category: { type: 'string', enum: STORAGE_CATEGORIES },
      },
    } },
  }, (request, reply) => respond(reply, () =>
    service.categoryPlan(request.body.previewId, owner(request), request.body.category)));

  const fields = ['previewId', 'action', 'ids'];
  const properties = {
    previewId: id,
    action: folderActions,
    ids: selectionIds,
  };

  app.post<{ Body: { previewId: string } }>(`${base}/release`, {
    onRequest: gate,
    preValidation: exactFields('previewId'),
    schema: { body: {
      type: 'object',
      required: ['previewId'],
      additionalProperties: false,
      properties: { previewId: id },
    } },
  }, (request, reply) => respond(reply, () =>
    service.releaseFolders(request.body.previewId, owner(request))));

  app.post<{ Body: StorageFolderChoice }>(`${base}/estimate`, {
    onRequest: gate,
    preValidation: exactFields(...fields),
    schema: { body: {
      type: 'object',
      required: fields,
      additionalProperties: false,
      properties,
    } },
  }, (request, reply) => respond(reply, () => service.estimateSelection(request.body, owner(request))));

  app.post<{ Body: StorageFolderChoice }>(`${base}/cleanups`, {
    onRequest: gate,
    preValidation: exactFields(...fields, 'confirmation', 'acceptLoss'),
    schema: { body: {
      type: 'object',
      required: [...fields, 'confirmation'],
      additionalProperties: false,
      properties: {
        ...properties,
        confirmation: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        acceptLoss: { type: 'boolean' },
      },
    } },
  }, (request, reply) => respond(reply, async () => ({
    operationId: await service.confirm(request.body.previewId, owner(request), undefined, request.body),
  }), 202));
}

/**
 * Все обходы запускаются явными POST. Подтверждение принимает только ID,
 * а постраничный GET позволяет восстановить состояние при повторном входе.
 */
export function registerStorageRoutes(app: FastifyInstance, service: StorageCleanupService) {
  app.addHook('onClose', () => service.close());
  registerFolderRoutes(app, service);

  app.get(STORAGE_API, { onRequest: gate }, (request, reply) =>
    respond(reply, () => service.summary(owner(request))));

  const settings = STORAGE_API + '/settings';
  const fields = ['revision', 'reserveGiB', 'maxRunGiB', 'policy', 'projects'];

  app.get(settings, { onRequest: gate }, (_request, reply) =>
    respond(reply, () => service.machineSettings()));

  app.post<{ Body: StorageMachineEdit }>(settings, {
    onRequest: gate,
    preValidation: exactFields(...fields),
    schema: { body: {
      type: 'object',
      required: fields,
      additionalProperties: false,
      properties: {
        revision: {
          type: 'integer',
          minimum: 0,
          maximum: Number.MAX_SAFE_INTEGER,
        },
        reserveGiB: limit,
        maxRunGiB: limit,
        policy: { type: 'object' },
        projects: { type: 'array', maxItems: MAX_STORAGE_SELECTION },
      },
    } },
  }, (request, reply) => respond(reply, () => service.machineSettings(request.body)));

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
    preValidation: exactFields('revision', 'reserveGiB', 'projectGiB', 'runGiB', 'policy'),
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
          policy: { type: 'object' },
        },
      },
    },
  }, (request, reply) => respond(reply, () =>
    service.projectSettings(request.params.projectId, request.body)));

  // Отдельный адрес гарантирует, что старая версия сервера не отбросит
  // незнакомый фильтр и не подменит его глобальной уборкой всех проектов.
  type Review = ProjectRequest & {
    Body: {
      compare?: boolean;
      grouped?: boolean;
      interrupted?: true;
    };
  };

  app.post<Review>(`${projectRoute}/previews`, {
    onRequest: gate,
    preValidation: exactFields('compare', 'grouped', 'interrupted'),
    schema: {
      params: projectParams,
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          compare: { type: 'boolean' },
          grouped: { type: 'boolean' },
          interrupted: { const: true },
        },
      },
    },
  }, (request, reply) => respond(reply, async () => ({
    operationId: await service.previewJob(
      { runDays: null }, owner(request), request.params.projectId,
      request.body.compare ?? !request.body.grouped, request.body.grouped, request.body.interrupted,
    ),
  }), 202));

  const choiceOptions = {
    onRequest: gate,
    preValidation: exactFields('previewId', 'mode', 'fileIds', 'runIds', 'action', 'acceptLoss'),
    schema: choiceSchema,
  };

  app.post<ProjectConfirm>(`${projectRoute}/estimate`, choiceOptions, (request, reply) =>
    respond(reply, () => service.estimate(request.body.previewId, owner(request), {
      projectId: request.params.projectId,
      choice: request.body,
    })));

  app.get<ProjectRequest & {
    Querystring: {
      previewId: string;
      run: number;
      relative?: string;
      offset?: number;
    };
  }>(`${projectRoute}/folder`, {
    onRequest: gate,
    schema: {
      params: projectParams,
      querystring: {
        type: 'object',
        required: ['previewId', 'run'],
        additionalProperties: false,
        properties: {
          previewId: id,
          run: { type: 'integer', minimum: 1 },
          relative: { type: 'string', maxLength: 4096 },
          offset: { type: 'integer', minimum: 0 },
        },
      },
    },
  }, (request, reply) => respond(reply, () => service.browse(
    request.query.previewId, owner(request), request.params.projectId, request.query.run,
    request.query.relative ?? '', request.query.offset ?? 0,
  )));

  app.post<ProjectConfirm>(`${projectRoute}/cleanups`, choiceOptions, (request, reply) =>
    respond(reply, async () => ({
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
