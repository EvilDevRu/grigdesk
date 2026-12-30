import fs from 'node:fs/promises';
import path from 'node:path';

import { apiContractFingerprint } from './api-version.mjs';

/**
 * В одноразовой копии закрепляем открытый ключ тестового комплекта до запуска сборщиков.
 * Ключ входит в отпечаток API. Номер API сохраняется, исходный отпечаток обязан совпасть.
 */
export async function installTestPublicKey(root: string, publicKey: string): Promise<void> {
  const versionFile = path.join(root, 'shared/client/apiVersion.ts');
  const version = await fs.readFile(versionFile, 'utf8');
  const fingerprint = `API_CONTRACT_FINGERPRINT = '${apiContractFingerprint(root)}';`;

  if (!version.includes(fingerprint)) {
    throw new Error('dist_source_api_fingerprint_mismatch');
  }

  const file = path.join(root, 'shared/runtime/releaseChannelContracts.ts');
  const source = await fs.readFile(file, 'utf8');
  const substituted = source.replace(/export const RELEASE_SIGNING_PUBLIC_KEY = [^;]+;/u,
    `export const RELEASE_SIGNING_PUBLIC_KEY = ${JSON.stringify(publicKey)};`);

  if (substituted === source) {
    throw new Error('dist_test_key_anchor_missing');
  }

  await fs.writeFile(file, substituted);

  const updated = `API_CONTRACT_FINGERPRINT = '${apiContractFingerprint(root)}';`;

  await fs.writeFile(versionFile, version.replace(fingerprint, updated));
}
