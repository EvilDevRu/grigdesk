// Маршрут окна «Ключи доступа» в плашке исполнителя. Какие переменные можно задать,
// объявляет адаптер; запись идёт в корневой .env общим писателем и сразу в окружение
// процесса. Кэши реестра и лимитов принадлежат модулю providers: маршрут только просит
// их сбросить и перечитать каталог моделей.
import type { FastifyInstance } from 'fastify';

import {
  applyCredentialValues,
  BrowserCredentialError,
  credentialViews,
  declaredCredentials,
  envFileNames,
} from '../../lib/executorCredentials.ts';
import type { ExecutorAdapter } from '../../lib/executors/index.ts';

export interface ProviderCredentialsOptions {
  config: { envPath?: string };
  adaptersOf: () => Promise<Map<string, ExecutorAdapter>>;
  // Окружение, которое видят исполнители; в тестах — подменённый объект.
  env: NodeJS.ProcessEnv;
  resetRegistry: (providerId: string) => void;
  resetUsage: (providerId: string) => void;
  refreshModels: () => Promise<unknown>;
}

interface ProviderCredentialsRoute {
  Params: { id: string };
  Body: { values?: unknown };
}

/**
 * Регистрирует `POST /api/providers/:id/credentials`. Принимаются только объявленные
 * адаптером переменные. Каталог моделей перечитывается с новым ключом в фоне: окно не
 * ждёт CLI и сеть всех исполнителей, свежий список приходит событием providers-update.
 */
export function registerProviderCredentials(
  fastify: FastifyInstance,
  { config, adaptersOf, env, resetRegistry, resetUsage, refreshModels }: ProviderCredentialsOptions,
): void {
  /**
   * Публикуем новый доступ только после записи. И ручной ввод, и мастер
   * инвалидируют прежний снимок вместе с квотой и перечитывают каталог.
   */
  const changed = (providerId: string) => {
    resetRegistry(providerId);
    resetUsage(providerId);
    fastify.sse?.broadcast?.('providers-update', { credentials: providerId });
    void Promise.resolve()
      .then(() => refreshModels())
      .catch(() => null)
      .finally(() => {
        // Снимок, собранный во время перечитывания, мог взять прежний каталог.
        resetRegistry(providerId);
        fastify.sse?.broadcast?.('providers-update', {});
      });
  };

  fastify.post<ProviderCredentialsRoute>(
    '/api/providers/:id/browser-credentials',
    { bodyLimit: 16_384 },
    async (request, reply) => {
      const adapter = (await adaptersOf()).get(request.params.id);
      const capability = adapter?.browserCredentials;
      const envPath = config.envPath;

      reply.header('Cache-Control', 'no-store');

      if (!adapter || !capability?.available(config) || !envPath) {
        return reply.code(404).send({ error: 'unsupported' });
      }

      try {
        const result = await capability.handle(request.body, {
          config,
          envPath,
          env,
        });

        if (result.state === 'saved') {
          changed(adapter.id);
        }

        return result;
      } catch (error) {
        // Ошибки внешнего HTTP и записи могут включать приватные данные.
        const code = error instanceof BrowserCredentialError ? error.message : 'unavailable';

        return reply.code(code === 'invalid' ? 400 : 409).send({ error: code });
      }
    },
  );

  fastify.post<ProviderCredentialsRoute>('/api/providers/:id/credentials', async (request, reply) => {
    const adapter = (await adaptersOf()).get(String(request.params.id));

    if (!adapter) {
      return reply.code(404).send({ error: 'unknown_provider' });
    }

    if (adapter.accessProfiles) {
      return reply.code(409).send({
        error: 'profile_access_required',
        message: 'Откройте мастер профилей доступа исполнителя.',
      });
    }

    const declarations = await declaredCredentials(adapter, config);

    if (!declarations.length) {
      return reply.code(400).send({
        error: 'no_credentials',
        message: `исполнитель ${adapter.name} не объявляет ключей доступа`,
      });
    }

    if (!config.envPath) {
      return reply.code(503).send({ error: 'env_file_unconfigured', message: 'Путь к .env не задан.' });
    }

    const result = await applyCredentialValues({
      declarations,
      input: request.body?.values,
      envPath: config.envPath,
      env,
    });

    if (!result.ok) {
      return reply.code(result.status).send({ error: result.error, message: result.message });
    }

    fastify.log.info(
      { provider: adapter.id, changed: result.changed },
      'ключи доступа исполнителя обновлены',
    );
    changed(adapter.id);

    return {
      ok: true,
      changed: result.changed,
      credentials: credentialViews(declarations, env, await envFileNames(config.envPath),
        adapter.credentialConnection),
    };
  });
}
