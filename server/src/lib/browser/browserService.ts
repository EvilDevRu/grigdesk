import type { PrefsStore } from '../prefsStore.ts';
import type { FactoryBrowserAuthority } from './factoryBrowserIdentity.ts';

import { createBrowserAccess } from './browserAccess.ts';
import { createBrowserBroker } from './browserBroker.ts';
import { createBrowserEvidence } from './browserEvidence.ts';
import { factoryBrowserOwner } from './factoryBrowserIdentity.ts';
import { browserRelaySocket } from './factoryBrowserRuntime.ts';
import { createBrowserOwners } from './browserOwners.ts';
import { createServerBrowser } from './serverBrowser.ts';
import { createBrowserRouting } from './browserRouting.ts';
import { startBrowserSocket } from './browserSocket.ts';
import { prepareBrowserSocket } from './browserSocketDirectory.ts';

/**
 * Серверный Chromium и Electron используют одну очередь, проверку прав и
 * протокол фабрики. Сохранённый режим определяет единственного исполнителя.
 */
export async function createBrowserService(options: {
  prefs: PrefsStore;
  dataHome: string;
  artifactsDir: string;
  authority: FactoryBrowserAuthority;
  port?: number;
}) {
  const owners = createBrowserOwners();
  const routing = createBrowserRouting(options.prefs);
  const broker = createBrowserBroker({ validateOwner: (owner) => owners.exists(owner) });
  const access = createBrowserAccess({
    generation: broker.generation,
    exists: async (owner) => routing.mode() === 'grigdesk' && await owners.exists(owner),
    queue: (owner, input, value) => broker.invoke(owner, input, value.signal, value.authorize,
      { grantEpoch: value.grantEpoch }),
  });
  const file = browserRelaySocket(options.dataHome);

  if (file) {
    await prepareBrowserSocket(file);
  }

  const evidence = createBrowserEvidence(options.artifactsDir);
  const socket = file ? await startBrowserSocket({
    file,
    owner: async (proof) => {
      const owner = await factoryBrowserOwner(options.authority, proof);

      return JSON.stringify([owner.kind, owner.projectId, owner.key, owner.attemptId]);
    },
    probe: async (proof) => ({
      mode: routing.mode(),
      available: broker.available(),
      evidenceRoot: await evidence.prepare(proof),
    }),
    invoke: (owner, input, signal, authorize) => access.invoke(owner, input, { signal, authorize }),
    evidence,
  }) : null;

  const serverBrowser = createServerBrowser({
    routing,
    broker,
    access,
    owners,
    port: options.port ?? 0,
  });

  return {
    serverBrowser,
    owners,
    routing,
    broker,
    access,
    async close() {
      access.clear();
      broker.close();
      await Promise.all([serverBrowser.close(), socket?.close()]);
    },
  };
}

export type BrowserService = Awaited<ReturnType<typeof createBrowserService>>;
