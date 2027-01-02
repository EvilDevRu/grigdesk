import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isRecord } from '../../../../shared/lib/objects.ts';
import { artifactsPath, dataHome } from '../../../../shared/runtime/dataHome.ts';
import type { ExecutorAdapter } from '../executors/index.ts';
import { discoverExternalCli } from './inventory.ts';
import { executableIdentity } from './executableIdentity.ts';
import { resolveExternalCliEnvironment } from './userCliEnvironment.ts';
import { InstallEnvironmentError } from './npmEnvironment.ts';
import type { ExternalCliProcessContext } from './externalCliProcess.ts';

export interface ExternalCliRuntime {
  config: Record<string, unknown>;
  process: ExternalCliProcessContext;
}

/**
 * Единый выбор внешнего CLI следует новому пользовательскому shell, сохраняя явный absolute-bin.
 * Окружение, приватная identity и корень leases остаются внутренними данными сервера.
 */
export async function prepareExternalCliRuntime(adapter: ExecutorAdapter, config: unknown,
  parent: NodeJS.ProcessEnv = process.env): Promise<ExternalCliRuntime | null> {
  const home = parent.HOME || os.homedir();
  const definition = adapter.externalCli?.(config, home);

  if (!definition) {
    return null;
  }

  const values = isRecord(config) ? config : {};
  const input = { env: parent, home };
  const artifacts = typeof values.artifactsDir === 'string' ? values.artifactsDir : artifactsPath(input);
  const data = typeof values.dataHome === 'string' ? values.dataHome : dataHome(input);
  const shell = await resolveExternalCliEnvironment({
    env: parent,
    cliName: definition.binName,
    definition,
    scratch: path.join(artifacts, 'provider-install-probes'),
  });
  const inventory = await discoverExternalCli({
    providerId: adapter.id,
    definition,
    configuredBin: String(adapter.bin(config)),
    env: shell.env,
    home,
  });
  const selected = inventory.installations.find((item) => item.installationId === inventory.selectedId);

  const windows = process.platform === 'win32';
  const extension = path.extname(selected?.realpath || '').toLowerCase();
  const android = process.platform === 'android';
  const useNode = (windows || android) && selected?.source === 'npm'
    && ['.js', '.cjs', '.mjs'].includes(extension);

  if (!selected?.realpath || ['missing', 'broken'].includes(selected.state)
    || windows && !useNode && extension !== '.exe'
    || useNode && (selected.state !== 'ready' || shell.node.kind !== 'file')) {
    throw new InstallEnvironmentError('cli_missing', 'Выбранная программа исполнителя отсутствует');
  }

  return {
    config: { ...values, [definition.configKey]: selected.path },
    process: {
      providerId: adapter.id,
      ...useNode ? { node: android ? process.execPath : await fs.realpath(shell.node.path) } : {},
      executable: selected.path,
      executableIdentity: await executableIdentity(selected.path),
      resourceKey: selected.resourceKey,
      leaseDirectory: path.join(data, 'provider-cli-leases'),
      env: shell.env,
    },
  };
}
