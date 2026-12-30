import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { ProviderInstallError, ProviderInstallService } from '../../lib/providerInstall/service.ts';
import { readCookie, SESSION_COOKIE } from '../../plugins/auth.ts';
import type {
  ProviderInstallOperation,
  ProviderInstallPreparation,
} from '../../../../shared/chat/providerInstallContracts.ts';

interface PrepareLifecycleRoute {
  Params: { id: string };
  Body: { installationId?: string; tag?: string };
}

interface StartRoute {
  Params: { id: string };
  Body: { preparationToken?: string };
}

/**
 * Область подготовок — авторизованная identity, а не вкладка браузера.
 * Значение хэшируется: сырая cookie и device id не остаются в памяти сервиса.
 */
function authScopeOf(request: FastifyRequest): string {
  const kind = String(request.authKind ?? 'anonymous');
  const principal = request.authPrincipal as { deviceId?: unknown } | null;
  const cookie = readCookie(request.headers.cookie, SESSION_COOKIE);
  const identity = typeof principal?.deviceId === 'string'
    ? `device:${principal.deviceId}`
    : cookie ? `session:${cookie}` : kind;

  return createHash('sha256').update(`${kind}:${identity}`).digest('hex');
}

/**
 * Общий auth guard уже защищает эти маршруты до обращения к сервису.
 * URL задаёт действие; тело prepare пустое, тело старта несёт только выданный token.
 */
export function registerProviderInstallations(fastify: FastifyInstance,
  service: ProviderInstallService): void {
  fastify.get('/api/providers/installations/current', () => service.current());

  fastify.get('/api/providers/installations/v2/current', () => service.currentLifecycle());

  for (const operation of ['install', 'update', 'reinstall', 'uninstall', 'rollback'] as const) {
    const route = `/api/providers/installations/v2/:id/${operation}`;

    fastify.post<PrepareLifecycleRoute>(`${route}/prepare`, {
      schema: {
        body: {
          type: 'object',
          propertyNames: { enum: operation === 'uninstall' || operation === 'reinstall'
            ? ['installationId'] : ['installationId', 'tag'] },
          properties: {
            installationId: { type: 'string', pattern: '^[0-9a-f]{64}$' },
            tag: {
              type: 'string',
              maxLength: 100,
              pattern: '^(latest|v[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?)$',
            },
          },
          additionalProperties: false,
        },
      },
    }, async (request, reply) => {
      // Тело POST уже получено. До подтверждения обрыв ответа отменяет подготовку,
      // а запущенное через отдельный start задание принадлежит сервису.
      const controller = new AbortController();
      const disconnect = () => controller.abort();

      if (reply.raw.destroyed) {
        return;
      }

      reply.raw.once('close', disconnect);

      try {
        return await service.prepareLifecycle(request.params.id, operation, authScopeOf(request),
          request.body.installationId, request.body.tag, controller.signal);
      } catch (error) {
        if (controller.signal.aborted) {
          return;
        }
        if (!(error instanceof ProviderInstallError)) {
          throw error;
        }

        return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      } finally {
        reply.raw.off('close', disconnect);
      }
    });

    fastify.post<StartRoute>(`${route}/start`, {
      schema: {
        body: {
          type: 'object',
          required: ['preparationToken'],
          propertyNames: { enum: ['preparationToken'] },
          properties: {
            preparationToken: {
              type: 'string',
              minLength: 1,
              maxLength: 128,
            },
          },
          additionalProperties: false,
        },
      },
    }, async (request, reply) => {
      try {
        const started = await service.startLifecycle(request.params.id, operation,
          request.body.preparationToken!, authScopeOf(request));

        return reply.code(202).send(started.snapshot);
      } catch (error) {
        if (!(error instanceof ProviderInstallError)) {
          throw error;
        }

        return reply.code(error.statusCode).send({
          error: error.code,
          message: error.message,
          holders: error.holders ?? [],
          snapshot: await service.currentLifecycle(),
        });
      }
    });
  }

  // Подтверждённое закрытие живых сессий исполнителя перед повтором операции.
  // Тело пустое: цель закрывается адресом провайдера, а процессы — записями lease-журнала.
  fastify.post<{ Params: { id: string } }>(
    '/api/providers/installations/v2/:id/sessions/close',
    {
      schema: {
        body: {
          type: 'object',
          propertyNames: false,
          additionalProperties: false,
        },
      },
    }, async (request, reply) => {
      try {
        return await service.closeLifecycleSessions(request.params.id);
      } catch (error) {
        if (!(error instanceof ProviderInstallError)) {
          throw error;
        }

        return reply.code(error.statusCode).send({
          error: error.code,
          message: error.message,
        });
      }
    });

  fastify.post('/api/providers/installations/v2/recovery/resolve', async (_request, reply) => {
    try {
      return await service.resolveLifecycleRecovery();
    } catch (error) {
      if (!(error instanceof ProviderInstallError)) {
        throw error;
      }

      return reply.code(error.statusCode).send({
        error: error.code,
        message: error.message,
        snapshot: await service.currentLifecycle(),
      });
    }
  });

  for (const operation of ['install', 'update'] as const) {
    fastify.post<{ Params: { id: string } }>(`/api/providers/:id/${operation}/prepare`, {
      preValidation: async (request) => {
        if (request.body === undefined) {
          request.body = {};
        }
      },
      schema: {
        body: {
          type: 'object',
          propertyNames: false,
          additionalProperties: false,
        },
      },
    }, async (request, reply) => {
      try {
        const preparation: ProviderInstallPreparation = await service.prepare(
          request.params.id, operation, authScopeOf(request));

        return reply.code(200).send(preparation);
      } catch (error) {
        if (!(error instanceof ProviderInstallError)) {
          throw error;
        }

        return reply.code(error.statusCode).send({
          error: error.code,
          message: error.message,
        });
      }
    });

    fastify.post<StartRoute>(`/api/providers/:id/${operation}/start`, {
      preValidation: async (request) => {
        if (request.body === undefined) {
          request.body = {};
        }
      },
      schema: {
        body: {
          type: 'object',
          propertyNames: { enum: ['preparationToken'] },
          properties: {
            preparationToken: { type: 'string', minLength: 1 },
          },
          additionalProperties: false,
        },
      },
    }, async (request, reply) => {
      try {
        const started = await service.start(request.params.id, operation, {
          token: request.body?.preparationToken,
          scope: authScopeOf(request),
        });

        return reply.code(202).send(started.snapshot);
      } catch (error) {
        if (!(error instanceof ProviderInstallError)) {
          throw error;
        }

        return reply.code(error.statusCode).send({
          error: error.code,
          message: error.message,
          snapshot: await service.current(),
        });
      }
    });
  }

  fastify.post<StartRoute>('/api/providers/:id/update', async (request, reply) => {
    try {
      const started = await service.start(request.params.id, 'update' as ProviderInstallOperation, {
        legacy: true,
        scope: authScopeOf(request),
      });

      return await started.completion;
    } catch (error) {
      if (!(error instanceof ProviderInstallError)) {
        throw error;
      }

      return reply.code(error.statusCode).send({
        error: error.code,
        message: error.message,
        snapshot: await service.current(),
      });
    }
  });

  fastify.addHook('preClose', async () => service.dispose());
}
