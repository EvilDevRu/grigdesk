import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import { withWorkDirectory } from '../../shared/node/files.ts';

/**
 * Сторож памяти запускает этот процесс и следит за всей его группой снаружи.
 * Внутри общего пространства PID двух установщиков нет коротких команд ps и awk,
 * которые могли исчезнуть во время сверки владельцев прежней установки.
 */
async function runQtTransition(): Promise<number> {
  const runner = process.env.RUNNER_TEMP;

  if (!runner || !path.isAbsolute(runner) || process.argv.length !== 2) {
    throw new Error('qt_transition_paths_invalid');
  }

  const legacy = path.join(runner, 'legacy-linux');
  const output = path.resolve('release-artifacts');
  const verify = path.join(import.meta.dirname, 'verifyQtTransition.mts');

  return withWorkDirectory(os.tmpdir(), async (work) => {
    const result = spawnSync('bwrap', [
      '--unshare-pid', '--unshare-net', '--die-with-parent',
      '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc',
      '--bind', work, work, '--setenv', 'TMPDIR', work,
      '--bind', legacy, legacy, '--bind', output, output,
      '--', process.execPath, verify, output, legacy,
    ], { stdio: 'inherit' });

    if (result.error) {
      throw result.error;
    }

    return result.status ?? 1;
  });
}

if (import.meta.main) {
  process.exitCode = await runQtTransition();
}
