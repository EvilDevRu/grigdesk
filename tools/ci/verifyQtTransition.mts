import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { removePrivateTree } from '../../shared/node/files.ts';
import { sha256File } from '../../shared/node/hash.ts';
import { verifyReleaseEnvelope } from '../../shared/node/releaseTrust.ts';
import { RELEASE_SIGNING_PUBLIC_KEY } from '../../shared/runtime/releaseChannelContracts.ts';
import { checkQtTransition, installModes, publishedLinux, qtTransitionTarget }
  from '../qtReleaseEvidence.mts';
import type { QtTransition } from '../qtReleaseEvidence.mts';
import { isRehearsalRef } from '../release-identity.mts';
import { verifyDistributionArtifacts } from '../releaseArtifactVerification.mts';
import { gzipDownload } from '../verifyGoReleaseSize.mts';
import { verifyInstallation } from '../verifyInstallation.mts';
import type { InstallationModeProof, VerifyInstallationOptions } from '../verifyInstallation.mts';
import { verifyPublishedInstaller } from './legacyLinux.mts';
import { rehearsalPublicKey } from './rehearsalKey.mts';

const execute = promisify(execFile);

type Legacy = Awaited<ReturnType<typeof verifyPublishedInstaller>>;
type Target = ReturnType<typeof qtTransitionTarget>;
type Profile = Parameters<NonNullable<VerifyInstallationOptions['prepareMigration']>>[0];

/**
 * Все пути создаёт проверяющее задание внутри одноразового профиля. У прежнего ELF нет
 * доступа к командам регистрации служб. Перед переходом проверяем и сохраняем исходный указатель.
 */
async function installPublished(legacy: Legacy, key: string, signature: string, profile: Profile) {
  const { paths, env, mode } = profile;
  const root = paths[paths.indexOf('--root') + 1]!;
  const metadata = path.join(root, 'generations', publishedLinux.version, 'release.json');

  await execute(legacy.installer, ['install', mode, ...paths], {
    cwd: env.HOME,
    env: { ...env, PATH: path.join(env.HOME!, 'empty') },
    timeout: 300_000,
  });

  const previous = JSON.parse(await fs.readFile(metadata, 'utf8'));
  const current = path.join(root, 'current.json');
  const pointer = JSON.parse(await fs.readFile(current, 'utf8'));

  assert.deepEqual(previous, legacy.envelope);
  assert.equal(pointer.format, 1);
  assert.equal(await sha256File(path.join(root, 'update/maintenance')), publishedLinux.installerSha256);

  if (signature) {
    const temporary = { ...previous, signature };

    assert.equal(verifyReleaseEnvelope(temporary, key), publishedLinux.digest);
    await fs.writeFile(metadata, JSON.stringify(temporary) + '\n');
  }

  const marker = randomUUID();
  const data = [env.GRIGDESK_HOME!, paths[paths.indexOf('--user-data') + 1]!];

  for (const dir of data) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(dir, 'migration-marker'), marker, { flag: 'wx', mode: 0o600 });
  }

  return {
    id: pointer.installationId,
    before: await sha256File(current),
    receipt: await sha256File(path.join(root, 'installation.json')),
    marker,
    data,
  };
}

/**
 * Проверяем итог журнала и фактическую смену поколения. Чтение обоих маркеров и старого
 * манифеста в карантине дополняет реальные пробы клиента и сервера из verifyInstallation.
 */
async function inspectTransition(target: Target, key: string, proof: InstallationModeProof,
  old: Awaited<ReturnType<typeof installPublished>>): Promise<QtTransition['modes'][number]> {
  const { root, mode, probes } = proof;
  const current = path.join(root, 'current.json');
  const pointer = JSON.parse(await fs.readFile(current, 'utf8'));
  const journal = JSON.parse(await fs.readFile(path.join(root, 'update/go-cutover.json'), 'utf8'));
  const quarantine = path.join(root, 'update/go-cutover', target.version, publishedLinux.version);
  const oldEnvelope = JSON.parse(await fs.readFile(path.join(quarantine, 'release.json'), 'utf8'));
  const generation = 'generations/' + target.version;
  const installed = JSON.parse(await fs.readFile(path.join(root, generation, 'release.json'), 'utf8'));

  assert.equal(proof.completed, true);
  assert.equal(proof.digest, target.digest);
  assert.equal(proof.installationId, old.id);
  assert.equal(await sha256File(path.join(root, 'installation.json')), old.receipt);
  assert.equal(verifyReleaseEnvelope(oldEnvelope, key), publishedLinux.digest);
  assert.equal(verifyReleaseEnvelope(installed, key), target.digest);
  assert.equal(journal.stage, 'generation_active');
  assert.equal(journal.expectedCurrentSha, old.before);
  assert.equal(journal.targetDigest, target.digest);
  assert.equal(pointer.format, 2);
  assert.equal(pointer.floor, target.version);
  assert.equal(pointer.control, generation);
  assert.equal(pointer.desktop, mode === 'server' ? null : generation + '/desktop');
  assert.equal(pointer.server, mode === 'remote' ? null : generation + '/server');
  await assert.rejects(fs.lstat(path.join(root, 'generations', publishedLinux.version)), { code: 'ENOENT' });

  for (const dir of old.data) {
    assert.equal(await fs.readFile(path.join(dir, 'migration-marker'), 'utf8'), old.marker);
  }

  return {
    mode,
    before: old.before,
    after: await sha256File(current),
    dataPreserved: true,
    quarantined: true,
    probes,
  };
}

/**
 * Измеряем старый и новый tracker непосредственно после перехода local. Источники загрузки
 * различаются по формату, у нового клиента берём размеры из проверенного bootstrap.
 */
async function measureTransition(root: string, version: string,
  download: QtTransition['size']['current']['download']): Promise<QtTransition['size']> {
  const quarantine = path.join(root, 'update/go-cutover', version, publishedLinux.version);
  const previous = path.join(quarantine, 'server/bin/tracker');
  const current = path.join(root, 'generations', version, 'server/bin/tracker');
  const { bytes } = publishedLinux;

  return {
    legacy: {
      raw: (await fs.stat(previous)).size,
      gzip: await gzipDownload(previous),
      download: {
        local: bytes,
        remote: bytes,
        server: bytes,
      },
    },
    current: {
      raw: (await fs.stat(current)).size,
      gzip: await gzipDownload(current),
      download,
    },
  };
}

/**
 * Для каждого режима создаётся новая установка из опубликованного ELF. Между режимами
 * удаляем только выделенный каталог проверки, чтобы не держать три копии на одном раннере.
 */
async function transition(directory: string, source: string, key: string, signature: string,
  target: Target, download: QtTransition['size']['current']['download']): Promise<QtTransition> {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-transition-'));
  const modes: QtTransition['modes'] = [];
  let size: QtTransition['size'] | undefined;

  try {
    const legacy = await verifyPublishedInstaller(source, work);

    for (const mode of installModes) {
      const installRoot = path.join(work, mode);
      let old: Awaited<ReturnType<typeof installPublished>> | undefined;

      process.stdout.write('Проверка перехода Linux 0.2.0 → ' + target.version + ' (' + mode + ')\n');

      const [proof] = await verifyInstallation(directory, target.commit, {
        modes: [mode],
        installRoot,
        trust: {
          purpose: 'official',
          publicKeyPem: key,
          expectedCommit: target.commit,
          expectedManifestDigest: target.digest,
        },
        async prepareMigration(profile) {
          old = await installPublished(legacy, key, signature, profile);

          return old.before;
        },
      });

      assert.ok(old && proof);
      modes.push(await inspectTransition(target, key, proof, old));

      if (mode === 'local') {
        size = await measureTransition(proof.root, target.version, download);
      }

      await removePrivateTree(installRoot);
    }
  } finally {
    await removePrivateTree(work);
  }

  assert.ok(size);

  return {
    format: 1,
    legacy: publishedLinux,
    target,
    modes,
    size,
  };
}

/**
 * Проверка начинается на чистом checkout с ключом опубликованного Linux. Только тестовая
 * ветка принимает отдельный ключ кандидата и подпись неизменной описи прежнего поколения.
 */
async function main() {
  const [directory, source, ...rest] = process.argv.slice(2);
  const env = process.env;
  const rehearsal = isRehearsalRef(env.GITHUB_REF ?? '');
  const signature = env.REHEARSAL_LEGACY_SIGNATURE ?? '';
  const encoded = env.REHEARSAL_PUBLIC_KEY ?? '';

  if (!directory || !source || rest.length || env.RUNNER_ENVIRONMENT !== 'github-hosted'
    || (!rehearsal && env.GITHUB_REF !== 'refs/heads/main')
    || rehearsal !== Boolean(signature) || rehearsal !== Boolean(encoded)) {
    throw new Error('qt_transition_source_invalid');
  }

  const key = rehearsal ? rehearsalPublicKey(encoded) : RELEASE_SIGNING_PUBLIC_KEY;
  const candidate = await verifyDistributionArtifacts(directory, {
    purpose: 'official',
    publicKeyPem: key,
    expectedCommit: env.GITHUB_SHA ?? '',
  });
  const target = qtTransitionTarget(candidate.envelope, key, {
    runId: env.GITHUB_RUN_ID ?? '',
    attempt: env.GITHUB_RUN_ATTEMPT ?? '',
    artifactId: env.LINUX_BUILD_ARTIFACT_ID ?? '',
    route: rehearsal ? 'rehearsal' : 'official',
  });

  assert.equal(target.version, env.GRIGDESK_RELEASE_VERSION);

  const report = await transition(path.resolve(directory), path.resolve(source), key,
    signature, target, candidate.bootstrap.downloadBytes);

  checkQtTransition(report, target);
  await fs.writeFile(path.join(directory, 'qt-transition.json'), JSON.stringify(report, null, 2) + '\n',
    { flag: 'wx' });
  process.stdout.write(JSON.stringify(report) + '\n');
}

if (import.meta.main) {
  await main();
}
