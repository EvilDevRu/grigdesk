import path from 'node:path';
import type { FastifyInstance } from 'fastify';

import type { ExecutorAdapter } from '../../../server/src/lib/executors/index.ts';
import providersModule from '../../../server/src/modules/providers/index.ts';

/**
 * Настоящий реестр над двумя синтетическими исполнителями с одинаковой моделью.
 * Недоступность одного профиля и число проверок задаёт сам тест.
 */
export async function registerChatProviders(app: FastifyInstance, root: string) {
  const state = {
    available: true,
    probes: 0,
  };
  const adapter: ExecutorAdapter = {
    id: 'test-provider',
    name: 'Test',
    bin: () => '/bin/true',
    run: async () => ({}),
    latestVersion: async () => '',
    auth: async () => ({
      mode: 'none',
      label: 'ok',
      available: state.available,
    }),
    probe: async () => {
      state.probes++;

      return { ok: true, version: '1' };
    },
    chatSpeed: {
      modes: ['standard', 'fast', 'ultrafast'],
      apply: (settings, speed) => ({ ...settings, speed }),
    },
    modes: () => [
      { id: 'default', label: 'По умолчанию' },
      { id: 'read', label: 'Только чтение' },
      { id: 'explicit', requiresExplicitSelection: true },
      { id: 'reserved' },
    ],
    permissionModesRequiringExplicitSelection: ['reserved'],
  };
  const other: ExecutorAdapter = {
    ...adapter,
    id: 'other',
    name: 'Other',
    modes: () => [{ id: 'read', label: 'Только чтение' }],
    auth: async () => ({
      mode: 'none',
      label: 'ok',
      available: true,
    }),
  };

  await app.register(providersModule, {
    config: {
      modelsPath: path.join(root, 'models.json'),
      providerUsageSeenPath: path.join(root, 'usage.json'),
    },
    env: {},
    getProviderAdapters: async () => new Map([[adapter.id, adapter], [other.id, other]]),
    getModelsRegistry: async () => ({
      [adapter.id]: [
        {
          id: 'test-model',
          name: 'Первая',
          efforts: ['low', 'high'],
          chatSpeedModes: ['fast'],
        },
        { id: 'image', nonChat: true },
        { id: 'hidden', hidden: true },
      ],
      [other.id]: [{
        id: 'test-model',
        name: 'Вторая',
        efforts: ['high'],
      }],
    }),
  });

  return state;
}
