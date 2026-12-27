import { execFile } from 'node:child_process';
import { constants, existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

import { installationCandidate } from '../../../../../shared/node/bundleLayout.ts';
import { sha256 } from '../../../../../shared/node/hash.ts';
import { readInstallation } from '../../../../../shared/node/installedLayout.ts';
import { parseProductVersion } from '../../../../../shared/runtime/productReleaseVersion.ts';
import { runtimeInstallationBin, runtimeKind } from '../../runtimePaths.ts';
import type { ArtifactOptions, RelayArtifact } from './artifact.ts';

const execute = promisify(execFile);

/**
 * Физический bin известен из контекста запуска. Зарегистрированная установка всегда
 * читает канал из своей квитанции, даже если рядом оказались исходники или утилиты.
 */
export function relayArtifactOptions(kind = runtimeKind(), bin = runtimeInstallationBin()): ArtifactOptions {
  const root = path.dirname(bin);
  const installation = installationCandidate(path.join(bin, 'grigdesk-server'));

  if (kind === 'packaged' && installation) {
    return { readChannel: async () => (await readInstallation(installation)).channel };
  }

  // Собранный в рабочей копии ELF тоже запускается в режиме packaged.
  // Одиночный бинарник и переносимый комплект сохраняют канал release.
  const markers = ['server/src/app.ts', 'web/package.json', 'desktop/package.json',
    'tools/build-go-utilities.sh'];
  const checkout = !existsSync(path.join(root, 'release.json')) && !existsSync(path.join(bin, 'bundle.json'))
    && markers.every((item) => existsSync(path.join(root, item)));

  if (process.platform === 'linux' && process.arch === 'x64' && (kind === 'source' || checkout)) {
    return { sourceRoot: root };
  }

  return {};
}

/**
 * Одна проверка метаданных служит локальной копии и кандидату после передачи на VPS.
 * Номер берётся из VERSION рабочей копии либо из проверенной описи выпуска.
 */
export function checkRelayRuntime(output: string, version: string): void {
  const info = JSON.parse(output);

  if (info?.schema !== 1 || info.kind !== 'grigdesk-relay' || info.version !== version
    || info.runtime !== 'go' || info.os !== 'linux' || info.arch !== 'amd64') {
    throw new Error('relay_artifact_incompatible');
  }
}

/**
 * Закрепляем содержимое открытого файла до запуска пробы. Замена бинарника сборщиком
 * после открытия не меняет ни проверяемую версию, ни последующую передачу.
 */
async function localBytes(root: string): Promise<Buffer> {
  const file = path.join(root, 'bin/utilities/relay');

  if (await fs.realpath(file) !== file) {
    throw new Error('relay_local_invalid');
  }

  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

  try {
    const stat = await handle.stat();

    if (!stat.isFile() || stat.uid !== process.getuid!() || !(stat.mode & 0o100)
      || stat.mode & 0o022 || stat.size > 128 * 1024 * 1024) {
      throw new Error('relay_local_invalid');
    }

    const bytes = await handle.readFile();

    if (bytes.length !== stat.size || bytes.toString('hex', 0, 6) !== '7f454c460201'
      || bytes.readUInt16LE(18) !== 62) {
      throw new Error('relay_local_invalid');
    }

    return bytes;
  } finally {
    await handle.close();
  }
}

/**
 * Рабочая копия даёт ровно один файл. Проба запускается без окружения сервера,
 * а приватная копия живёт до отмены, истечения подтверждения или конца установки.
 */
export async function localRelayArtifact(directory: string, root: string): Promise<RelayArtifact> {
  const cache = path.join(directory, 'relay-artifacts');
  let staging: string | undefined;

  try {
    const version = (await fs.readFile(path.join(root, 'VERSION'), 'utf8')).trim();

    if (!parseProductVersion(version)) {
      throw new Error('relay_local_invalid');
    }

    const bytes = await localBytes(root);
    const digest = sha256(bytes);

    await fs.mkdir(cache, { recursive: true, mode: 0o700 });
    staging = await fs.mkdtemp(path.join(cache, 'local-'));

    const file = path.join(staging, 'grigdesk-relay');

    await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o500 });

    const { stdout } = await execute(file, ['--runtime-info', '--json'], {
      cwd: staging,
      env: {},
      timeout: 5000,
      maxBuffer: 4096,
    });

    checkRelayRuntime(stdout, version);

    return {
      file,
      digest,
      version,
      staging,
      binding: {
        version,
        releaseId: `source/${version}/${digest}`,
        artifactSha: digest,
        manifestSha: digest,
        fileSha: digest,
        entry: 'bin/grigdesk-relay',
        platform: 'linux-x64',
      },
    };
  } catch {
    if (staging) {
      await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
    }

    throw new Error('relay_local_invalid');
  }
}
