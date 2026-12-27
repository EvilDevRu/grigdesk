import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, copyFile, mkdir, readFile, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { sha256File } from '../../shared/node/hash.ts';
import { writeInstallationJson } from '../../shared/node/installedLayout.ts';
import {
  pinRelayArtifact, readRelayPin, resolveRelayArtifact,
} from '../../server/src/lib/mobile/relayDeployment/artifact.ts';
import { relayArtifactOptions } from '../../server/src/lib/mobile/relayDeployment/artifactSource.ts';
import { fixtureGo } from '../helpers/goBuildFixture.mts';
import { temporary } from '../relay/helpers.js';
import { prepareDeployment, setupInput, startDeployment, waitDeployment } from './helpers/relayDeployment.js';
import { channelFixture } from './helpers/relayDeploymentChannel.js';
import { relayRelease } from './helpers/relayDeploymentRelease.js';

/**
 * Рабочая копия и её бинарник принадлежат только одному тесту. После подтверждения
 * можно заменить файл или удалить его без влияния на сборку разработчика.
 */
async function checkout(t) {
  const root = await temporary(t);
  const bin = path.join(root, 'bin');
  const file = path.join(bin, 'utilities/relay');
  const version = (await readFile(new URL('../../VERSION', import.meta.url), 'utf8')).trim();

  for (const marker of ['server/src/app.ts', 'web/package.json', 'desktop/package.json',
    'tools/build-go-utilities.sh']) {
    const name = path.join(root, marker);

    await mkdir(path.dirname(name), { recursive: true });
    await writeFile(name, '');
  }

  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(path.join(root, 'VERSION'), version);
  await copyFile(fixtureGo('grigdesk-relay'), file);
  await chmod(file, 0o755);

  return {
    root,
    bin,
    file,
    version,
  };
}

test('Локальный ELF из рабочей копии доходит до TLS без загрузки выпуска', {
  timeout: 90000,
}, async (t) => {
  const { bin, file, version } = await checkout(t);
  const digest = await sha256File(file);
  const f = await channelFixture(t, {
    native: true,
    deployment: relayArtifactOptions('packaged', bin),
  });
  const job = await prepareDeployment(f, setupInput(f, {
    ssh: {
      host: '127.0.0.1',
      port: f.ssh.port,
      user: 'root',
    },
    public: {
      host: '127.0.0.1',
      port: f.port,
    },
  }), { password: f.ssh.password });

  assert.equal(job.state, 'awaiting_confirmation');
  assert.equal(job.preview.artifact.digest, digest);
  assert.equal(job.preview.artifact.version, version);
  assert.equal(f.ssh.writes.length, 0);
  await unlink(file);
  await startDeployment(f, job);

  const ready = await waitDeployment(f, job.id, ['ready', 'recovery_required', 'failed'], 55000);

  assert.equal(ready.state, 'ready', f.serviceErrors.join('\n') || JSON.stringify(ready));
  assert.equal(ready.channel.state, 'verified');
  assert.equal(f.release.requests.length, 0);
});

test('Только рабочая копия принимает свой закреплённый файл, даже после пересборки', async (t) => {
  const { root, bin, file } = await checkout(t);
  const source = relayArtifactOptions('source', bin);
  const artifact = await resolveRelayArtifact(root, source);
  const id = randomUUID();
  const pin = await pinRelayArtifact(root, id, artifact);

  await writeFile(file, 'замена');

  const restored = await readRelayPin(root, id, pin, source);

  assert.equal(await sha256File(restored.file), artifact.digest);
  await assert.rejects(readRelayPin(root, id, pin, {}), /relay_artifact_pin_invalid/);
  await assert.rejects(readRelayPin(root, id, { ...pin, version: '88.0.0' }, source),
    /relay_artifact_pin_invalid/);
  await writeFile(restored.file, 'изменённая копия');
  await assert.rejects(readRelayPin(root, id, pin, source), /relay_artifact_pin_invalid/);
});

test('Повреждение, смена версии, ссылка или отсутствие файла не ведут к запросу сайта', async (t) => {
  const { root, bin, file, version } = await checkout(t);
  const release = relayRelease();
  const options = {
    ...relayArtifactOptions('source', bin),
    release: release.release,
  };
  const resolve = () => resolveRelayArtifact(root, options);

  await writeFile(path.join(root, 'VERSION'), '88.0.0');
  await assert.rejects(resolve, /relay_local_invalid/);
  await writeFile(path.join(root, 'VERSION'), version);
  await writeFile(file, 'повреждён');
  await assert.rejects(resolve, /relay_local_invalid/);
  await unlink(file);
  await assert.rejects(resolve, /relay_local_invalid/);
  await symlink(fixtureGo('grigdesk-relay'), file);
  await assert.rejects(resolve, /relay_local_invalid/);
  assert.equal(release.requests.length, 0);
});

test('Переносимый комплект рядом с исходниками использует подписанный release', async (t) => {
  const { root, bin } = await checkout(t);
  const release = relayRelease();

  await writeFile(path.join(bin, 'bundle.json'), JSON.stringify({ format: 1, kind: 'portable' }));

  const artifact = await resolveRelayArtifact(root, {
    ...relayArtifactOptions('packaged', bin),
    release: release.release,
  });

  assert.ok(release.requests[0].url.endsWith('/release.json'));
  assert.equal(artifact.binding.releaseId, release.identity.releaseId);
  assert.ok(artifact.binding.envelope);
});

test('Установленный сервер перечитывает канал между попытками и не подменяет ошибку каналом release',
  async (t) => {
    const root = await temporary(t);
    const bin = path.join(root, 'generations/1.0.0/server/bin');
    const options = relayArtifactOptions('packaged', bin);
    const receipt = {
      format: 1,
      installationId: randomUUID(),
      mode: 'server',
      root,
      uid: process.getuid(),
      dataHome: root + '-data',
      userData: root + '-user',
    };

    for (const channel of ['dev', 'release']) {
      const release = relayRelease({ channel });

      await writeInstallationJson(root, 'installation.json', { ...receipt, channel });

      const artifact = await resolveRelayArtifact(root, {
        ...options,
        release: release.release,
      });

      assert.equal(artifact.version, release.identity.version);
      assert.ok(release.requests[0].url.endsWith('/' + channel + '.json'));
    }

    await writeInstallationJson(root, 'installation.json', { ...receipt, channel: 'invalid' });
    await assert.rejects(resolveRelayArtifact(root, options), /installation_receipt_invalid/);
  });
