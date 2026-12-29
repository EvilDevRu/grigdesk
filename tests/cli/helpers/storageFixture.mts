import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TestContext } from 'node:test';
import fastify from '../../../server/node_modules/fastify/fastify.js';

import { AuthStore } from '../../../server/src/lib/authStore.ts';
import { ChatArtifactRuns } from '../../../server/src/lib/chat/artifactRuns.ts';
import { StorageCleanupService } from '../../../server/src/lib/storageCleanup.ts';
import authModule from '../../../server/src/modules/auth/index.ts';
import { registerStorageRoutes, STORAGE_API } from '../../../server/src/modules/system/storageRoutes.ts';
import authPlugin from '../../../server/src/plugins/auth.ts';
import { down } from './menuFixture.mts';
import type { startPty } from './pty.mts';
import { createSandbox } from './sandbox.mts';

export const enterCleanup = down.repeat(7 + Number(process.platform === 'linux')) + '\r';

/**
 * Проверяем реальный Go-клиент и маршруты хранилища в изолированном HOME.
 * Локальный ключ, сессии штатного модуля входа и реестр не выходят за пределы фикстуры.
 */
export async function storageFixture(t: TestContext) {
  const box = await createSandbox(t, { go: true });
  const dataHome = path.join(box.home, '.grigdesk');
  const dataStateDir = path.join(dataHome, 'state');
  const artifacts = path.join(dataHome, 'artifacts');
  const env = {
    GRIGDESK_WINDOW_KEY_PATH: path.join(box.home, 'window-key'),
    LC_ALL: 'ru_RU.UTF-8',
  };
  const runs = new ChatArtifactRuns(path.join(dataStateDir, 'chat-artifact-runs'), artifacts);
  const project = {
    id: 'alpha',
    title: 'Пробный проект',
    revision: 1,
    repos: [],
  };
  const service = new StorageCleanupService({
    machine: 'fixture',
    dataHome,
    dataStateDir,
    artifacts,
    runs,
    areas: {
      artifacts: [artifacts],
      factory: [],
      runtimes: [],
      speech: [],
    },
    protectedPaths: [dataStateDir],
    projects: async () => [project],
    project: async () => project,
  });
  const app = fastify();
  const key = 'sample-window-key'.padEnd(43, '_');
  const origin = 'http://127.0.0.1:' + box.port;
  const authStore = new AuthStore({
    legacyAccountPath: path.join(dataStateDir, 'auth/account.json'),
    sessionsPath: path.join(dataStateDir, 'auth/sessions.json'),
  });
  const calls: string[] = [];

  await mkdir(artifacts);
  await writeFile(env.GRIGDESK_WINDOW_KEY_PATH, key, { mode: 0o600 });
  app.addHook('onRequest', async (request) => {
    calls.push(request.url);

    if (request.url.startsWith(STORAGE_API)) {
      assert.equal(request.headers.authorization, undefined);
      assert.equal(request.headers['x-grigdesk-token'], undefined);
      assert.equal(request.headers['x-grigdesk-window-key'], undefined);
    }
  });
  await app.register(authPlugin, {
    authStore,
    cliToken: 'sandbox-cli-token',
    sessionOnlyPrefixes: [STORAGE_API],
  });
  await app.register(authModule, { authStore, windowAuth: { origin, key } });
  registerStorageRoutes(app, service);
  app.addHook('onClose', () => service.close());
  await app.listen({ port: box.port, host: '127.0.0.1' });
  t.after(() => app.close());

  const invoke = (...flags: string[]) => box.run(['artifacts-cleanup', ...flags], env);

  return {
    box,
    runs,
    artifacts,
    invoke,
    env,
    calls,
    sessions: authStore.sessions,
  };
}

/**
 * После каждого ввода учитывается только заново нарисованный экран.
 * В частности повторная отмена не может совпасть со старой строкой в буфере.
 */
export async function step(session: ReturnType<typeof startPty>, keys: string, match: RegExp) {
  const offset = session.output().length;

  session.write(keys);
  await session.wait(match, 5000, offset);
}
