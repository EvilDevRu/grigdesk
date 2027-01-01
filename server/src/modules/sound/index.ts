import type { FastifyPluginAsync } from 'fastify';

import { isRecord } from '../../../../shared/lib/objects.ts';
import { SoundError } from '../../lib/sound/errors.ts';
import type { SoundService } from '../../lib/sound/service.ts';

interface SoundOptions {
  service: SoundService;
}

interface TakeRoute {
  Params: { id: string };
  Body: unknown;
}

/**
 * Прерванный запрос узнаём по ошибке Node: сигнал доходит до пакетного процесса,
 * FFmpeg и потока чтения в виде AbortError, не связанной с библиотекой.
 */
function isAbort(error: unknown) {
  return isRecord(error) && (error.name === 'AbortError' || error.code === 'ABORT_ERR');
}

/**
 * Изолированный контекст Fastify дополняет общий auth guard. Прослушивание,
 * передача текста в облако и изменение библиотеки разрешены только человеку.
 */
const soundModule: FastifyPluginAsync<SoundOptions> = async (fastify, { service }) => {
  fastify.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    reply.header('X-Content-Type-Options', 'nosniff');

    if (!fastify.pluginEnabled('sound')) {
      return reply.code(403).send({ error: 'plugin_disabled' });
    }

    if (request.authKind !== 'session') {
      return reply.code(403).send({ error: 'session_required' });
    }
  });

  fastify.setErrorHandler((error, _request, reply) => {
    if (error instanceof SoundError) {
      return reply.code(error.status).send({ error: error.message });
    }

    // Выключение инструмента или остановка сервера прерывают операцию. Подсказка
    // о месте на диске или квоте здесь была бы неверной: называем причину прямо.
    if (isAbort(error)) {
      return reply.code(499).send({ error: 'cancelled' });
    }

    if (isRecord(error) && (error.statusCode === 400 || error.statusCode === 413)) {
      return reply.code(error.statusCode).send({ error: 'bad_input' });
    }

    return reply.code(500).send({ error: 'library_error' });
  });

  fastify.addHook('onClose', async () => {
    service.cancel();
  });

  fastify.get('/api/sound', async () => ({ takes: await service.list() }));
  fastify.get('/api/sound/voices', async () => service.catalog());

  for (const action of ['speak', 'import']) {
    fastify.post<TakeRoute>('/api/sound/takes/:id/' + action, {
      bodyLimit: 32 * 1024,
    }, async (request) => service.create(request.params.id, request.body, action === 'import'));
  }

  fastify.get<TakeRoute>('/api/sound/takes/:id/audio', async (request, reply) => {
    const audio = await service.audio(request.params.id);

    return reply.type('audio/wav')
      .header('Content-Length', audio.size)
      .header('Content-Disposition', 'attachment')
      .send(audio.stream);
  });

  fastify.put<TakeRoute>('/api/sound/takes/:id', async (request) => {
    if (!isRecord(request.body) || typeof request.body.saved !== 'boolean') {
      throw new SoundError('bad_take');
    }

    return service.change(request.params.id, request.body.saved);
  });

  fastify.delete<TakeRoute>('/api/sound/takes/:id', async (request) => (
    service.change(request.params.id, null)
  ));
};

export default soundModule;
