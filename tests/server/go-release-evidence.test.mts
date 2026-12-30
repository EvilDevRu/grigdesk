import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { checkQtInstallation, checkQtTransition, qtTransitionTarget }
  from '../../tools/qtReleaseEvidence.mts';
import { stableAssetNames, stablePlatforms } from '../../tools/stablePlatformRelease.mts';
import { publicReleaseFile } from '../../tools/verifyLinuxPackages.mts';
import { installedBuild, loadInstalledModule } from '../helpers/installedBuildFixture.mjs';
import { qtTransitionFixture } from '../helpers/qtTransitionFixture.mts';

test('QT-GATE: тестовые ключи, другие запуски и неполные режимы не дают допуска к публикации', async (t) => {
  const built = await installedBuild(t, 'release');
  const envelope = built.index.latest;
  const key = built.signer.publicKeyPem;
  const { proof, transition } = qtTransitionFixture(envelope, key);
  const input = {
    ...proof.source,
    route: 'official' as const,
  };
  const expected = qtTransitionTarget(envelope, key, input);

  checkQtInstallation(proof, envelope, key, input);
  checkQtTransition(transition, expected);

  const rehearsal = qtTransitionFixture(envelope, key, true);

  assert.throws(() => checkQtTransition(rehearsal.transition, expected));
  assert.throws(() => checkQtInstallation(rehearsal.proof, envelope, key, input));
  assert.throws(() => qtTransitionTarget(envelope, key, { ...input, attempt: '2' }));
  assert.throws(() => checkQtInstallation(proof, envelope, key, { ...input, artifactId: '4' }));

  for (const patch of [
    { runId: '1' },
    { artifactId: '15' },
    { commit: 'a'.repeat(40) },
    { digest: 'c'.repeat(64) },
    { signerFingerprint: 'd'.repeat(64) },
    { origin: 'https://other.invalid' },
  ]) {
    assert.throws(() => checkQtTransition({
      ...transition,
      target: { ...expected, ...patch },
    }, expected), /qt_transition_evidence_invalid/u);
  }

  for (const patch of [
    { legacy: { ...transition.legacy, commit: 'e'.repeat(40) } },
    { modes: transition.modes.slice(0, 2) },
    { modes: transition.modes.map((entry) => ({ ...entry, dataPreserved: false })) },
    { modes: transition.modes.map((entry) => ({ ...entry, before: entry.after })) },
    { modes: transition.modes.map((entry) => ({ ...entry, quarantined: false })) },
  ]) {
    assert.throws(() => checkQtTransition({ ...transition, ...patch }, expected),
      /qt_transition_evidence_invalid/u);
  }

  transition.size.current.gzip = transition.size.legacy.gzip;
  assert.throws(() => checkQtTransition(transition, expected), /release_go_size_gate/u);
  proof.runtime.installation[0]!.probes.server = false;
  assert.throws(() => checkQtInstallation(proof, envelope, key, input), /qt_installation_evidence_invalid/u);
});

test('QT-GATE: при продвижении Linux требует общий отчёт и точные байты, Mac проверяется отдельно',
  async (t) => {
    const built = await installedBuild(t, 'release');
    const key = built.signer.publicKeyPem;
    const { proof, transition } = qtTransitionFixture(built.index.latest, key);
    const { verifyGoReleaseEvidence } = await loadInstalledModule(t,
      'tools/verifyGoReleaseEvidence.mts', key);
    const directory = built.directory;
    const report = path.join(built.temporary, 'stable-assets-proof.json');
    const names = stablePlatforms.flatMap((platform) => stableAssetNames(platform, proof.version));

    for (const file of names.slice(1)) {
      await fs.writeFile(path.join(directory, file), 'test-' + file);
    }

    const receipt = {
      version: proof.version,
      commit: proof.commit,
      channel: proof.channel,
      signatureValid: true,
      runId: proof.source.runId,
      linuxBuildArtifactId: proof.source.artifactId,
      linuxManifestDigest: proof.digest,
      planDigest: 'a'.repeat(64),
      assets: await Promise.all(names.map((name) => publicReleaseFile(directory, name))),
    };

    for (const [name, value] of Object.entries({
      GRIGDESK_GO_SOURCE_RUN_ID: proof.source.runId,
      GRIGDESK_GO_LINUX_ARTIFACT_ID: proof.source.artifactId,
      GRIGDESK_GO_SOURCE_ATTEMPT: proof.source.attempt,
      GRIGDESK_STABLE_PROOF_DIR: built.temporary,
    })) {
      const previous = process.env[name];

      t.after(() => {
        if (previous === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = previous;
        }
      });
      process.env[name] = value;
    }

    await assert.rejects(verifyGoReleaseEvidence(directory), /qt_installation_evidence_missing/u);
    await fs.writeFile(path.join(directory, 'verified-proof.json'), JSON.stringify(proof));
    await assert.rejects(verifyGoReleaseEvidence(directory), /stable_promotion_proof_invalid/u);
    await fs.writeFile(report, JSON.stringify(receipt));
    await assert.rejects(verifyGoReleaseEvidence(directory), /qt_transition_evidence_invalid/u);
    await fs.writeFile(report, JSON.stringify({ ...receipt, qtTransition: transition }));
    await verifyGoReleaseEvidence(directory);
    await fs.appendFile(path.join(directory, names[2]!), 'changed');
    await assert.rejects(verifyGoReleaseEvidence(directory), /stable_promotion_linux_bytes_mismatch/u);
  });
