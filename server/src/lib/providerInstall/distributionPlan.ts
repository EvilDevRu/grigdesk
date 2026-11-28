import type { ProviderDistributionResult } from '../../../../shared/chat/providersContracts.ts';
import type { ProviderDownloadProgress } from '../../../../shared/chat/providerLifecycleContracts.ts';

export type DistributionOperation = 'install' | 'update' | 'reinstall' | 'uninstall';
export type DistributionPhase = 'download-install' | 'version';
export type DistributionProgress = (
  phase: DistributionPhase, download?: ProviderDownloadProgress,
) => Promise<void>;

export interface DistributionPlan {
  target: string;
  external: boolean;
  fromVersion: string | null;
  targetVersion: string | null;
  run(signal: AbortSignal, progress: DistributionProgress): Promise<ProviderDistributionResult | void>;
}
