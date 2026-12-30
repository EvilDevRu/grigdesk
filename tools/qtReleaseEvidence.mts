import { createPublicKey } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { sha256 } from '../shared/node/hash.ts';
import { verifyReleaseEnvelope } from '../shared/node/releaseTrust.ts';
import type { ReleaseEnvelope } from '../shared/runtime/installedUpdateContracts.ts';
import { compareProductVersions } from '../shared/runtime/productReleaseVersion.ts';
import { decodeReleaseChecks } from './releaseChecks.mts';
import { isRehearsalRef } from './release-identity.mts';
import { publishedLinuxVersion } from './stablePlatformRelease.mts';
import type { InstallationModeProof } from './verifyInstallation.mts';
import { requireGoSizeReduction, type SizeMeasures } from './verifyGoReleaseSize.mts';

// Это последняя опубликованная установка Linux формата 2. Старый ELF уже содержит оба архива,
// поэтому для любого режима предыдущая загрузка равна полному размеру установщика.
export const publishedLinux = {
  version: publishedLinuxVersion,
  commit: '557198eea9af1b42a69db2c439c023361a1db4ce',
  digest: '233cf3aa894fe237d93be63643547e42045d58ec1169bb59b175aaf20c733ec7',
  installerSha256: 'f125a35a7beeaa171738d85cb2b7dc611a4166bc03b07b31fa1c4dc7834a9474',
  bytes: 762703672,
} as const;

export const installModes = ['local', 'remote', 'server'] as const;

interface Source {
  runId: string;
  attempt: string;
  artifactId: string;
  route: 'official' | 'rehearsal';
}

type Target = ReturnType<typeof qtTransitionTarget>;

export interface QtTransition {
  format: 1;
  legacy: typeof publishedLinux;
  target: Target;
  modes: {
    mode: string;
    before: string;
    after: string;
    dataPreserved: true;
    quarantined: true;
    probes: { server: boolean; desktop: string };
  }[];
  size: { legacy: SizeMeasures; current: SizeMeasures };
}

/**
 * Координаты запуска поступают из задания, а выпуск определяется подписью и полным индексом.
 * Для тестового маршрута сборщик и получатель независимо указывают отдельную область доверия.
 */
export function qtTransitionTarget(envelope: ReleaseEnvelope, key: string, source: Source) {
  const { version, commit, channel, platform, artifacts } = envelope.payload;

  if (envelope.format !== 3 || channel !== 'release' || platform.os !== 'linux' || platform.arch !== 'x64'
    || compareProductVersions(version, publishedLinux.version) <= 0
    || !/^[1-9][0-9]*$/u.test(source.runId) || !/^[1-9][0-9]*$/u.test(source.artifactId)
    || source.attempt !== '1' || !['rehearsal', 'official'].includes(source.route)) {
    throw new Error('qt_transition_target_invalid');
  }

  return {
    ...source,
    platform: 'linux-x64',
    commit,
    version,
    digest: verifyReleaseEnvelope(envelope, key),
    signerFingerprint: sha256(createPublicKey(key).export({ type: 'spki', format: 'der' })),
    origin: new URL(artifacts.server.url).origin,
  };
}

/**
 * Нужны три самостоятельных перехода с сохранением данных и проверкой реальных компонентов.
 * Та же проверка повторяется при сборе загрузок и перед доступом к серверу публикации.
 */
export function checkQtTransition(value: unknown, target: Target): asserts value is QtTransition {
  const report = value as QtTransition;
  const hash = /^[a-f0-9]{64}$/u;

  if (report?.format !== 1 || !isDeepStrictEqual(report.legacy, publishedLinux)
    || !isDeepStrictEqual(report.target, target) || !Array.isArray(report.modes)
    || report.modes.length !== installModes.length
    || new Set(report.modes.flatMap((entry) => [entry?.before, entry?.after])).size !== 6
    || installModes.some((mode, index) => {
      const row = report.modes[index];

      return row?.mode !== mode || !hash.test(row.before) || !hash.test(row.after)
        || row.dataPreserved !== true || row.quarantined !== true
        || row.probes?.server !== (mode !== 'remote')
        || row.probes.desktop !== (mode === 'server' ? 'not-installed' : 'direct')
        || report.size?.legacy?.download?.[mode] !== publishedLinux.bytes;
    }) || !report.size?.current?.download) {
    throw new Error('qt_transition_evidence_invalid');
  }

  requireGoSizeReduction(report.size.legacy, report.size.current);
}

interface InstallationProof {
  source: Omit<Source, 'route'>;
  channel: string;
  version: string;
  commit: string;
  digest: string;
  signatureValid: boolean;
  installerSignatureValid: boolean;
  archiveHashesValid: boolean;
  inventoriesValid: boolean;
  testValidation: unknown;
  runtime: {
    installation: InstallationModeProof[];
    server: { packageId: string; verified: boolean };
  };
}

/**
 * Квитанция verify должна относиться к скачанному архиву, исходному запуску и выбранному каналу.
 * При проверке кандидата из main требуем полный прогон и пробы трёх чистых установок Linux.
 */
export function checkQtInstallation(value: unknown, envelope: ReleaseEnvelope, key: string, input: Source) {
  const { route, ...source } = input;
  const { channel, version, commit, artifacts, platform } = envelope.payload;
  const digest = verifyReleaseEnvelope(envelope, key);
  const proof = value as InstallationProof;
  const rows = proof?.runtime?.installation;
  const id = /^[1-9][0-9]*$/u;

  if (envelope.format !== 3 || platform.os !== 'linux' || platform.arch !== 'x64'
    || !id.test(source.runId) || !id.test(source.artifactId) || !id.test(source.attempt)
    || !isDeepStrictEqual(proof?.source, source) || proof.commit !== commit || proof.version !== version
    || proof.channel !== channel || proof.digest !== digest || proof.signatureValid !== true
    || proof.installerSignatureValid !== true || proof.archiveHashesValid !== true
    || proof.inventoriesValid !== true || proof.runtime?.server?.verified !== true
    || proof.runtime.server.packageId !== artifacts.server.packageId
    || !Array.isArray(rows) || rows.length !== installModes.length
    || installModes.some((mode, index) => {
      const row = rows[index];

      return row?.mode !== mode || row.completed !== true || row.commit !== commit
        || row.version !== version || row.channel !== channel || row.digest !== digest
        || row.archiveSha256?.desktop !== artifacts.desktop.sha256
        || row.archiveSha256?.server !== artifacts.server.sha256
        || row.components?.desktop !== (mode !== 'server') || row.components?.server !== (mode !== 'remote')
        || row.probes?.server !== (mode !== 'remote')
        || row.probes?.desktop !== (mode === 'server' ? 'not-installed' : 'direct');
    })) {
    throw new Error('qt_installation_evidence_invalid');
  }

  const checks = decodeReleaseChecks(proof.testValidation);
  const branch = channel === 'release' ? 'refs/heads/main' : 'refs/heads/dev';

  if (checks.commit !== commit || checks.version !== version
    || channel === 'release' && checks.mode !== 'full'
    || (route === 'rehearsal' ? !isRehearsalRef(checks.ref) : checks.ref !== branch)) {
    throw new Error('qt_installation_source_invalid');
  }
}
