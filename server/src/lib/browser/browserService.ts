import type { FactoryBrowserAuthority } from './factoryBrowserIdentity.ts';

import { createBrowserAccess } from './browserAccess.ts';
import { createBrowserBroker } from './browserBroker.ts';
import { createServerWorkspace } from './serverWorkspace.ts';
import { createBrowserEvidence } from './browserEvidence.ts';
import { factoryBrowserOwner } from './factoryBrowserIdentity.ts';
import { browserRelaySocket } from './factoryBrowserRuntime.ts';
import { createBrowserOwners } from './browserOwners.ts';
import { startBrowserSocket } from './browserSocket.ts';
import { prepareBrowserSocket } from './browserSocketDirectory.ts';

/**
 * Чат и фабрика направляют команды в общую очередь серверного Chromium.
 * Инструмент проверяет права конкретного владельца на каждой команде.
 */
export async function createBrowserService(options: {
  dataHome: string;
  artifactsDir: string;
  authority: FactoryBrowserAuthority;
  port?: number;
}) {
  const owners = createBrowserOwners();
  const access = createBrowserAccess({
    exists: owners.exists,
    queue: (owner, input, permit): Promise<unknown> => broker.invoke(owner, input, permit),
  });
  const workspace = createServerWorkspace({
    port: options.port ?? 0,
    access,
    exists: owners.exists,
  });
  const broker = createBrowserBroker(workspace.execute);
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
    evidenceRoot: evidence.prepare,
    invoke: (owner, input, signal, authorize) => access.invoke(owner, input, { signal, authorize }),
    evidence,
  }) : null;

  return {
    workspace,
    owners,
    access,
    async close() {
      access.close();
      broker.close();
      await Promise.all([workspace.close(), socket?.close()]);
    },
  };
}

export type BrowserService = Awaited<ReturnType<typeof createBrowserService>>;
