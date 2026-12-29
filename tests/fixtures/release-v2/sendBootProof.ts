import { spawn } from 'node:child_process';
import path from 'node:path';

import { installedMaintenanceExecutable } from '../../../shared/node/installedControl.ts';

/**
 * Фикстура поколения v2 передаёт свидетельство запуска в проверенный Go helper.
 * Ответ ограничен по времени и объёму, отказ сохраняет код программы обслуживания.
 */
export async function sendBootProof(root: string, input: Readonly<Record<string, unknown>>): Promise<void> {
  const helper = await installedMaintenanceExecutable(root);
  const env = { ...process.env };

  for (const variable of ['NODE_OPTIONS', 'NODE_PATH', 'APPIMAGE', 'APPDIR']) {
    delete env[variable];
  }

  const work = path.resolve(root);
  const signal = AbortSignal.timeout(40_000);

  return new Promise((resolve, reject) => {
    const child = spawn(helper, ['control', 'boot-proof', '--json'], {
      cwd: work,
      env,
      signal,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let bytes = 0;

    const push = (target: Buffer[], data: Buffer) => {
      bytes += data.length;

      if (bytes > 2 * 1024 * 1024) {
        child.kill();
        reject(new Error('maintenance_response_limit'));
      } else {
        target.push(data);
      }
    };

    child.stdout.on('data', (data: Buffer) => push(stdout, data));
    child.stderr.on('data', (data: Buffer) => push(stderr, data));
    child.once('error', reject);
    child.stdin.on('error', reject);
    child.once('close', (code) => {
      try {
        if (code !== 0) {
          const failure: { code?: unknown } = JSON.parse(Buffer.concat(stderr).toString());

          reject(new Error(typeof failure.code === 'string' ? failure.code : 'maintenance_failed'));

          return;
        }

        JSON.parse(Buffer.concat(stdout).toString());
        resolve();
      } catch (error) {
        reject(new Error('maintenance_response_invalid', { cause: error }));
      }
    });
    child.stdin.end(JSON.stringify({ ...input, schema: 1 }));
  });
}
