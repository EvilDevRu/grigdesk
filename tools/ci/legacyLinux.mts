import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { sha256File } from '../../shared/node/hash.ts';
import { verifyReleaseEnvelope } from '../../shared/node/releaseTrust.ts';
import { parseReleaseChannelIndex } from '../../shared/runtime/installedUpdateContracts.ts';
import { verifyReleaseInstaller } from '../installerProof.mts';
import { publishedLinux } from '../qtReleaseEvidence.mts';

const execute = promisify(execFile);

/**
 * Загруженный индекс обязан соответствовать зафиксированному выпуску и ключу проекта.
 * Вызов происходит до установки тестового открытого ключа в копии сборщика.
 */
export async function publishedEnvelope(directory: string) {
  const index = parseReleaseChannelIndex(await fs.readFile(path.join(directory, 'release.json'), 'utf8'));

  assert.equal(index.format, 2);
  assert.ok(index.latest);
  assert.equal(verifyReleaseEnvelope(index.latest), publishedLinux.digest);
  assert.equal(index.latest.payload.commit, publishedLinux.commit);
  assert.equal(index.latest.payload.version, publishedLinux.version);

  return index.latest;
}

/**
 * Файл получает право на запуск только после проверки подписи, размера и закреплённой суммы.
 * Встроенная команда старой версии затем проверяет оба архива внутри исполняемого файла.
 */
export async function verifyPublishedInstaller(directory: string, work: string) {
  const envelope = await publishedEnvelope(directory);
  const installer = path.join(directory, 'grigdesk-install');
  const stat = await fs.lstat(installer);

  assert.ok(stat.isFile());
  assert.equal(stat.size, publishedLinux.bytes);
  assert.equal(await sha256File(installer), publishedLinux.installerSha256);
  await verifyReleaseInstaller(installer, envelope,
    await fs.readFile(installer + '.sha256', 'utf8'), await fs.readFile(installer + '.sig', 'utf8'));
  await fs.chmod(installer, 0o500);

  const { stdout } = await execute(installer, ['--verify', '--json'], {
    cwd: work,
    env: {
      HOME: work,
      TMPDIR: work,
      PATH: '/usr/bin:/bin',
    },
    timeout: 180_000,
  });

  assert.deepEqual(JSON.parse(stdout), {
    verified: true,
    version: publishedLinux.version,
    commit: publishedLinux.commit,
    archiveHashesValid: true,
  });

  return { installer, envelope };
}
