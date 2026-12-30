import fs from 'node:fs/promises';
import path from 'node:path';

import { parseReleaseChannelIndex } from '../shared/runtime/installedUpdateContracts.ts';
import { RELEASE_SIGNING_PUBLIC_KEY } from '../shared/runtime/releaseChannelContracts.ts';
import { verifyReleaseEnvelope } from '../shared/node/releaseTrust.ts';
import { assertStableLinuxFiles, readStablePromotionProof } from './promoteArtifact.mts';
import { checkQtInstallation, checkQtTransition, qtTransitionTarget } from './qtReleaseEvidence.mts';

/**
 * Сайт принимает только пакеты Linux, проверенные в том же запуске. Для стабильного канала
 * полный комплект включает переход с опубликованной установки. DMG проверяются отдельно.
 */
export async function verifyGoReleaseEvidence(directory: string): Promise<void> {
  const names = (await fs.readdir(directory)).filter((name) => /^(release|dev)\.json$/u.test(name));

  if (names.length !== 1) {
    throw new Error('release_distribution_ambiguous');
  }

  const index = parseReleaseChannelIndex(await fs.readFile(path.join(directory, names[0]!), 'utf8'));

  if (!index.latest || index.format !== 3 || names[0] !== index.channel + '.json') {
    throw new Error('release_go_target_required');
  }

  const file = path.join(directory, 'verified-proof.json');
  const stat = await fs.lstat(file).catch(() => null);

  if (!stat?.isFile() || stat.size <= 0 || stat.size > 1 << 20) {
    throw new Error('qt_installation_evidence_missing');
  }

  const key = RELEASE_SIGNING_PUBLIC_KEY;
  const source = {
    runId: process.env.GRIGDESK_GO_SOURCE_RUN_ID ?? '',
    attempt: process.env.GRIGDESK_GO_SOURCE_ATTEMPT ?? '',
    artifactId: process.env.GRIGDESK_GO_LINUX_ARTIFACT_ID ?? '',
    route: 'official' as const,
  };

  checkQtInstallation(JSON.parse(await fs.readFile(file, 'utf8')), index.latest, key, source);

  if (index.channel === 'release') {
    const { commit, version } = index.latest.payload;
    const proof = await readStablePromotionProof(process.env.GRIGDESK_STABLE_PROOF_DIR ?? '', {
      runId: source.runId,
      artifactId: source.artifactId,
      commit,
      version,
      digest: verifyReleaseEnvelope(index.latest, key),
    });

    checkQtTransition(proof.qtTransition, qtTransitionTarget(index.latest, key, source));
    await assertStableLinuxFiles(directory, proof);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const directory = path.resolve(process.argv[2] ?? 'release-artifacts');

  await verifyGoReleaseEvidence(directory).catch((error: unknown) => {
    process.stderr.write((error as Error).message + '\n');
    process.exitCode = 1;
  });
}
