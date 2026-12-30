import type {
  ProviderDistributionRequest, ProviderDistributionResult,
} from '../../../../shared/chat/providersContracts.ts';
import type { ProviderInstallNotice } from '../../../../shared/chat/providerInstallContracts.ts';
import type { InstallRoots } from './npmEnvironment.ts';
import type { ActiveBinding } from './installContext.ts';

export type DistributionOperation = ProviderDistributionRequest['action'];
export type DistributionPhase = 'download-install' | 'version' | 'terminal' | 'cleanup';
export type DistributionProgress = (phase: DistributionPhase) => Promise<void>;

export interface DistributionEnvironment {
  env: NodeJS.ProcessEnv;
  roots: InstallRoots;
  home: string;
  scratch: string;
  activeBindings: readonly ActiveBinding[];
  signal?: AbortSignal;
}

export interface DistributionPlan {
  target: string;
  external: boolean;
  fromVersion: string | null;
  targetVersion: string | null;
  command: string;
  prefix: string;
  warnings: ProviderInstallNotice[];
  run(signal: AbortSignal, progress: DistributionProgress): Promise<ProviderDistributionResult>;
}

/**
 * Группа запускает подтверждённый план через адаптер, которому он принадлежит.
 * Повторный выбор релиза или префикса здесь не производится.
 */
export function runPreparedDistribution(plan: DistributionPlan, signal: AbortSignal,
  progress: DistributionProgress): Promise<ProviderDistributionResult> {
  return plan.run(signal, progress);
}
