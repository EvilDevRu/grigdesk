import type { ReleaseEnvelope } from '../../shared/runtime/installedUpdateContracts.ts';
import { installModes, publishedLinux, qtTransitionTarget } from '../../tools/qtReleaseEvidence.mts';
import { resolveReleaseChecks } from '../../tools/releaseChecks.mts';

/**
 * Синтетические квитанции используются только в тестах передачи между заданиями.
 * Подписанный индекс и ключ создаются тестовым сборщиком для каждого примера.
 */
export function qtTransitionFixture(envelope: ReleaseEnvelope, key: string, rehearsal = false) {
  const { commit, version, artifacts } = envelope.payload;
  const source = {
    runId: '42',
    attempt: '1',
    artifactId: '8',
  };
  const target = qtTransitionTarget(envelope, key, {
    ...source,
    route: rehearsal ? 'rehearsal' : 'official',
  });
  const testValidation = resolveReleaseChecks({
    testMode: 'full',
    reason: '',
    validationRun: '',
    commit,
    version,
    ref: rehearsal ? 'refs/heads/ci/rehearse-all' : 'refs/heads/main',
  });
  const modes = installModes.map((mode, index) => ({
    mode,
    before: String(index).repeat(64),
    after: String(index + 3).repeat(64),
    dataPreserved: true,
    quarantined: true,
    probes: {
      server: mode !== 'remote',
      desktop: mode === 'server' ? 'not-installed' : 'direct',
    },
  }));
  const transition = {
    format: 1,
    legacy: { ...publishedLinux },
    target,
    modes,
    size: {
      legacy: {
        raw: 100,
        gzip: 50,
        download: {
          local: publishedLinux.bytes,
          remote: publishedLinux.bytes,
          server: publishedLinux.bytes,
        },
      },
      current: {
        raw: 30,
        gzip: 15,
        download: {
          local: 500,
          remote: 200,
          server: 300,
        },
      },
    },
  };
  const identity = {
    commit,
    version,
    digest: target.digest,
    channel: 'release',
  };
  const proof = {
    ...identity,
    signatureValid: true,
    installerSignatureValid: true,
    archiveHashesValid: true,
    inventoriesValid: true,
    source,
    testValidation,
    runtime: {
      server: {
        verified: true,
        packageId: artifacts.server.packageId,
      },
      installation: modes.map(({ mode, probes }) => ({
        ...identity,
        mode,
        probes,
        completed: true,
        archiveSha256: {
          desktop: artifacts.desktop.sha256,
          server: artifacts.server.sha256,
        },
        components: {
          desktop: mode !== 'server',
          server: mode !== 'remote',
        },
      })),
    },
  };

  return { proof, transition };
}
