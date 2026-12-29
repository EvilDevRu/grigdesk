import { createPublicKey } from 'node:crypto';
import path from 'node:path';

import {
  RELEASE_DISTRIBUTION_SOURCE, RELEASE_SIGNING_PUBLIC_KEY, type ReleaseDistributionSource,
} from '../../../shared/runtime/releaseChannelContracts.ts';
import { acquireInstallLock } from '../../../shared/node/binaryInstall.ts';
import type { InstallationReceipt, InstallationTrust } from '../../../shared/node/bundleLayout.ts';
import { sha256 } from '../../../shared/node/hash.ts';
import { assertInstallationPath } from '../../../shared/node/installedLayout.ts';

/**
 * Хеш вычисляется из нормализованного SPKI PEM. Иной тип ключа
 * отклоняется, даже если Node умеет импортировать его как public key.
 */
function installedReleaseKeyFingerprint(publicKeyPem = RELEASE_SIGNING_PUBLIC_KEY): string {
  const key = createPublicKey(publicKeyPem);

  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error('installation_release_trust_mismatch');
  }

  return sha256(String(key.export({ type: 'spki', format: 'pem' })));
}

/**
 * Источник доставки закрепляется в собранном приложении. У сетевого
 * выпуска сохраняется форма v1, у двух offline источников — форма v2.
 */
export function installationTrustFields(
  source: ReleaseDistributionSource = RELEASE_DISTRIBUTION_SOURCE, publicKeyPem?: string,
): InstallationTrust {
  if (source === 'channel') {
    return { format: 1 };
  }

  return {
    format: 2,
    source,
    trustKeySha256: installedReleaseKeyFingerprint(publicKeyPem),
  };
}

/**
 * При смене канала, подготовке или применении нельзя перейти на другое
 * происхождение пакета или на ключ другой сборки.
 */
export function assertInstallationReleaseTrust(
  receipt: InstallationReceipt, publicKeyPem?: string,
): void {
  const expected = installationTrustFields(RELEASE_DISTRIBUTION_SOURCE, publicKeyPem);

  if (expected.format !== receipt.format || expected.format === 2 && receipt.format === 2
      && (expected.source !== receipt.source || expected.trustKeySha256 !== receipt.trustKeySha256)) {
    throw new Error('installation_release_trust_mismatch');
  }
}

/**
 * Все владельцы обновления используют одну блокировку установки.
 * В macOS захват блокировки выполняет штатный maintenance.
 */
export async function acquireInstalledUpdateLock(root: string) {
  await assertInstallationPath(root, 'update');

  return acquireInstallLock(path.join(root, 'update/installation'), {
    waitMs: 0,
    darwinMaintenance: path.join(root, 'update/maintenance'),
  });
}
