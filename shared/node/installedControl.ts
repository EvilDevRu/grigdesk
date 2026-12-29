import { lstat } from 'node:fs/promises';

import { assertInstallationPath, readInstallation, readInstallationJson,
  verifyInstallPublication } from './installedLayout.ts';

/**
 * Сверяет приватную привязку служебной программы и байты её файла.
 * До проверки пути, владельца и контрольной суммы запуск недопустим.
 */
export async function installedMaintenanceExecutable(root: string): Promise<string> {
  const receipt = await readInstallation(root);
  const helper = await assertInstallationPath(root, 'update/maintenance');
  const binding = await readInstallationJson(root, 'update/maintenance.json') as {
    schema: number;
    installationId: string;
    size: number;
    sha256: string;
  };

  if (!binding || typeof binding !== 'object'
    || Object.keys(binding).sort().join(',') !== 'installationId,schema,sha256,size'
    || binding.schema !== 1 || binding.installationId !== receipt.installationId
    || !Number.isSafeInteger(binding.size) || binding.size <= 0 || !/^[a-f0-9]{64}$/u.test(binding.sha256)) {
    throw new Error('maintenance_binding_invalid');
  }

  const stat = await lstat(helper);

  if (!stat.isFile() || stat.uid !== process.getuid!() || (stat.mode & 0o177) !== 0o100
    || stat.size !== binding.size) {
    throw new Error('maintenance_executable_invalid');
  }

  await verifyInstallPublication(helper, { mode: stat.mode & 0o7777, size: binding.size, sha256: binding.sha256 })
    .catch(() => { throw new Error('maintenance_executable_invalid'); });

  return helper;
}
