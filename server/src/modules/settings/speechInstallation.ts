import type { FastifyInstance } from 'fastify';

import {
  SPEECH_INSTALL_OPERATIONS,
  type SpeechInstallOperation,
} from '../../../../shared/media/speechInstallation.ts';
import { SpeechInstallError, type SpeechInstallationService } from '../../lib/speech/installation.ts';
import { ModelJobError } from '../../lib/speech/modelJobs.ts';
import { SpeechRuntimeError } from '../../lib/speech/errors.ts';
import { speechDrivers } from '../../lib/speech/driverCatalog.ts';

/**
 * Роуты установки принимают закрытые операции, модель allowlist и выбор CUDA.
 * Пути, команды и окружение определяет сервер; общий auth guard закрывает весь API.
 */
export function registerSpeechInstallation(
  fastify: FastifyInstance,
  service: SpeechInstallationService,
): void {
  const querystring = {
    type: 'object',
    propertyNames: { enum: ['driver'] },
    properties: {
      driver: { enum: speechDrivers.map((driver) => driver.id) },
    },
  };

  fastify.get<{ Querystring: { driver?: string } }>('/api/settings/speech/installation', {
    schema: { querystring },
  }, (request) => service.forDriver(request.query.driver).current());
  fastify.post<{
    Params: { operation: SpeechInstallOperation };
    Querystring: { driver?: string };
    Body: {
      driver?: string;
      cuda?: boolean;
      modelId?: string;
    };
  }>('/api/settings/speech/installation/:operation', {
    schema: {
      querystring,
      params: {
        type: 'object',
        required: ['operation'],
        properties: { operation: { enum: [...SPEECH_INSTALL_OPERATIONS] } },
      },
      body: {
        type: 'object',
        propertyNames: { enum: ['cuda', 'modelId', 'driver'] },
        properties: {
          driver: querystring.properties.driver,
          cuda: { type: 'boolean' },
          modelId: { enum: [...new Set(speechDrivers.flatMap((driver) => driver.models))] },
        },
      },
    },
  }, async (request, reply) => {
    try {
      const { driver } = request.query;

      if (driver && request.body?.driver && request.body.driver !== driver) {
        throw new SpeechInstallError('Движок в запросе не совпадает с выбранным в форме.', 400);
      }

      return reply.code(202).send(await service.forDriver(driver ?? request.body?.driver).start(
        request.params.operation, request.body?.cuda, request.body?.modelId,
      ));
    } catch (error) {
      if (error instanceof SpeechInstallError || error instanceof ModelJobError
        || error instanceof SpeechRuntimeError) {
        const status = error instanceof SpeechRuntimeError ? 409 : error.statusCode;

        return reply.code(status).send({ error: 'speech_install_unavailable', message: error.message });
      }

      throw error;
    }
  });
}
