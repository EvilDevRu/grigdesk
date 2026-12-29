import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';

import { shellQuote } from '../../shared/lib/shellQuote.ts';
import { sha256File } from '../../shared/node/hash.ts';
import { buildStableLinuxZip } from '../../tools/linuxOfflinePackage.mts';
import { buildDeb } from '../../tools/buildDeb.mts';
import { qtBuildEnvironment } from '../../tools/releaseEnvironment.mts';
import { buildQtRelease } from '../../tools/buildQtRelease.mts';
import { run } from '../../tools/bundle.mts';
import type { BundleBuildInput } from '../../tools/installedBundle.mts';
import { resolveReleaseChecks } from '../../tools/releaseChecks.mts';
import { installedBuild, loadInstalledModule } from '../helpers/installedBuildFixture.mjs';

interface FixtureBinaryMetadata {
  version: string;
  packageId?: string;
  releaseId?: string;
}

const root = path.resolve(import.meta.dirname, '../..');

/**
 * Нативная проверка проходит через опубликованный launcher и maintenance.
 * Чистый профиль и распаковка AppImage позволяют запустить пробу на машине без FUSE.
 */
async function checkInstalledQt(directory: string, home: string, releaseId: string): Promise<void> {
  const env = {
    HOME: home,
    TMPDIR: home,
    PATH: '/usr/bin:/bin',
    LANG: 'C.UTF-8',
    APPIMAGE_EXTRACT_AND_RUN: '1',
    QT_QPA_PLATFORM: 'offscreen',
  };
  const options = {
    env,
    cwd: home,
    encoding: 'utf8' as const,
    timeout: 60_000,
  };

  await fs.mkdir(home, { mode: 0o700 });
  execFileSync('sh', [path.join(directory, 'grigdesk-install'), '--yes', '--mode', 'remote',
    '--source-dir', directory, '--root', path.join(home, 'program'), '--data-home', path.join(home, 'data'),
    '--user-data', path.join(home, 'profile')], options);

  const command = path.join(home, '.local/bin/grigdesk');
  const output = execFileSync(command, ['--grigdesk-release-probe'], options);
  // Runtime AppImage может допечатать буфер со списком файлов уже после выхода Qt.
  const records = output.match(/\{"version":"[^"\n]+","releaseId":"[^"\n]+"\}/gu);

  assert.ok(records && records.length === 1);
  assert.equal(JSON.parse(records[0]!).releaseId, releaseId);

  const usage = execFileSync(command, ['--help'], options);

  assert.match(usage, /--demo\s+Offline example/u);
  assert.match(usage, /--local <port>/u);
  assert.match(usage, /--apply-update/u);
}

/**
 * Компиляторы дают исполняемые программы с настоящими публичными протоколами проб.
 * Подписи, tar, deb, внешний verifier и три установки остаются production-кодом.
 */
test('VERIFY-BUILT-INSTALLATION: официальный verifier доказывает три завершённые установки', async (t) => {
  const built = await installedBuild(t, 'release', {
    realGoUtilities: true,
    builderSource: async (name: string, input: BundleBuildInput, metadata: FixtureBinaryMetadata) => {
      // На машине с SDK проверяем тем же сценарием настоящий клиент и загрузку QML.
      // Обычная серверная проверка не скачивает Qt и инструменты AppImage.
      if (name === 'window' && process.env.GRIGDESK_TEST_QT_RELEASE === '1') {
        const modules = execFileSync('go', ['env', 'GOMODCACHE'], { encoding: 'utf8' }).trim();
        const image = await buildQtRelease({
          ...input,
          env: {
            ...input.env,
            ...await qtBuildEnvironment(root),
            GRIGDESK_QT_PREFIX: process.env.GRIGDESK_QT_PREFIX,
            GRIGDESK_APPIMAGE_TOOLS_PATH: process.env.GRIGDESK_APPIMAGE_TOOLS_PATH,
            GOMODCACHE: modules,
            GOPROXY: 'off',
          },
          root,
        }, run);

        return fs.readFile(image);
      }

      if (['tracker', 'pipeline', 'routes', 'voice', 'relay'].includes(name)) {
        const info = {
          schema: 1,
          kind: name === 'relay' ? 'grigdesk-relay' : name,
          version: metadata.version,
          runtime: 'go',
          go: 'go1.27.4',
          os: 'linux',
          arch: 'amd64',
        };

        return `#!/bin/sh\nprintf '%s\\n' ${shellQuote(JSON.stringify(info))}\n`;
      }

      if (name === 'window') {
        // Проба должна пройти через распакованный AppRun. Запуск прямо
        // из образа не получит каталог приложения и завершится ошибкой.
        return [
          '#!/bin/sh',
          'set -eu',
          'case "$1" in',
          '  --appimage-extract)',
          '    mkdir -p squashfs-root',
          '    cp "$0" squashfs-root/grigdesk',
          '    ln -s grigdesk squashfs-root/AppRun',
          '    ;;',
          '  --grigdesk-release-probe)',
          '    test "$0" = "$APPDIR/AppRun"',
          '    test -x "$APPIMAGE"',
          `    printf '%s\\n' ${shellQuote(JSON.stringify(metadata))}`,
          '    ;;',
          '  *) exit 1 ;;',
          'esac',
          '',
        ].join('\n');
      }

      assert.equal(name, 'server');

      const server = {
        format: 1,
        hostContract: 1,
        version: metadata.version,
        packagingVersion: 2,
        packageId: metadata.packageId,
        runtime: {
          node: '24.21.0',
          abi: '137',
          platform: 'linux',
          arch: 'x64'
        },
        capabilities: ['api', 'ipc', 'helpers', 'engine'],
        engine: { protocol: 'route-v2', sha256: 'a'.repeat(64) },
        payload: {
          sha256: 'c'.repeat(64),
          size: 1,
          entryCount: 1
        },
      };
      const proof = {
        verified: true,
        version: metadata.version,
        packageId: metadata.packageId,
        nativeBindingsVerified: 2,
        filesVerified: 1,
      };

      return '#!/bin/sh\ncase "$1" in\n'
        + `--runtime-info) printf '%s\\n' ${shellQuote(JSON.stringify(server))} ;;\n`
        + `--verify) printf '%s\\n' ${shellQuote(JSON.stringify(proof))} ;;\n`
        + `*) printf '%s\\n' ${shellQuote(JSON.stringify(metadata))} ;;\nesac\n`;
    },
  });
  const checks = resolveReleaseChecks({
    testMode: 'full',
    reason: '',
    validationRun: '',
    version: built.index.latest.payload.version,
    commit: built.index.latest.payload.commit,
    ref: 'refs/heads/main',
  });
  const acceptanceFile = path.join(built.directory, 'release-acceptance.json');
  const acceptance = JSON.parse(await fs.readFile(acceptanceFile, 'utf8'));

  acceptance.testValidation = checks;
  await fs.writeFile(acceptanceFile, JSON.stringify(acceptance));
  await fs.writeFile(path.join(built.directory, 'release-checks.json'), JSON.stringify(checks));
  await buildDeb({
    root: built.root,
    artifacts: built.directory,
    offline: true,
  });

  const zip = await buildStableLinuxZip(built.directory, built.index.latest.payload.version);

  const baseline = process.env.VERIFY_RELEASE_BASELINE === '1' ? {
    'tools/verifyRelease.mts': execFileSync('git', ['show', 'HEAD:tools/verifyRelease.mts'],
      { cwd: root, encoding: 'utf8' }),
  } : {};
  const { verifyBuiltRelease } = await loadInstalledModule(t, 'tools/verifyRelease.mts',
    built.signer.publicKeyPem, baseline);

  // Fixture собран в канале release; verifier сверяет канал с env CI, поэтому
  // тест фиксирует канал под свой fixture и восстанавливает окружение после.
  const channelBefore = process.env.GRIGDESK_RELEASE_CHANNEL;

  process.env.GRIGDESK_RELEASE_CHANNEL = 'release';
  t.after(() => {
    if (channelBefore === undefined) {
      delete process.env.GRIGDESK_RELEASE_CHANNEL;
    } else {
      process.env.GRIGDESK_RELEASE_CHANNEL = channelBefore;
    }
  });

  const proof = await verifyBuiltRelease(built.directory, built.index.latest.payload.commit);

  if (process.env.GRIGDESK_TEST_QT_RELEASE === '1') {
    await checkInstalledQt(built.directory, path.join(built.temporary, 'qt-profile'),
      built.index.latest.payload.releaseId);
  }

  assert.equal(proof.runtime.installation.length, 3);

  for (const mode of proof.runtime.installation) {
    assert.equal(mode.completed, true);
    assert.equal(mode.guiAcceptance, 'not-performed');
    assert.equal(mode.digest, acceptance.manifestDigest);
  }

  assert.ok(Array.isArray(proof.publicAssets));

  const expected = [
    'grigdesk-install', path.basename(zip),
    `grigdesk_${built.index.latest.payload.version}_amd64.deb`,
  ];

  assert.deepEqual(proof.publicAssets.map((asset: { name: string }) => asset.name), expected);

  for (const asset of proof.publicAssets) {
    const file = path.join(built.directory, asset.name);

    assert.equal(asset.sha256, await sha256File(file));
    assert.equal(asset.size, (await fs.stat(file)).size);
  }

  const resultFile = path.join(built.directory, 'verified-proof.json');

  await fs.stat(resultFile);
  await fs.writeFile(path.join(built.directory, 'unexpected.json'), '[]');
  execFileSync('7z', ['a', '-tzip', zip, 'unexpected.json'], { cwd: built.directory });
  await assert.rejects(verifyBuiltRelease(built.directory, built.index.latest.payload.commit),
    /offline_zip_inventory_invalid/u);
  await assert.rejects(fs.stat(resultFile), { code: 'ENOENT' });

  await buildStableLinuxZip(built.directory, built.index.latest.payload.version);
  await verifyBuiltRelease(built.directory, built.index.latest.payload.commit);
  await fs.stat(resultFile);

  const deb = path.join(built.directory, expected[2]!);
  const tree = path.join(built.root, 'wrong-deb');
  const changed = path.join(built.root, 'different.deb');

  await fs.mkdir(tree);
  execFileSync('dpkg-deb', ['--raw-extract', deb, tree]);
  await fs.chmod(path.join(tree, 'usr/bin/grigdesk'), 0o644);
  execFileSync('dpkg-deb', ['--build', '--root-owner-group', '-Znone', tree, changed]);
  await fs.copyFile(changed, deb);

  await assert.rejects(verifyBuiltRelease(built.directory, built.index.latest.payload.commit),
    /offline_deb_entry_invalid/u);
  await assert.rejects(fs.stat(resultFile), { code: 'ENOENT' });

  await fs.chmod(path.join(tree, 'usr/bin/grigdesk'), 0o755);

  const maintainerScript = path.join(tree, 'DEBIAN/postinst');

  await fs.writeFile(maintainerScript, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await fs.chmod(maintainerScript, 0o755);
  await fs.rm(changed);
  execFileSync('dpkg-deb', ['--build', '--root-owner-group', '-Znone', tree, changed]);
  await fs.copyFile(changed, deb);
  await assert.rejects(verifyBuiltRelease(built.directory, built.index.latest.payload.commit),
    /offline_deb_inventory_invalid/u);
  await fs.rm(maintainerScript);

  const serverArchive = path.join(tree, 'usr/lib/grigdesk/server.tar.gz');
  const originalServer = await fs.readFile(serverArchive);

  await fs.writeFile(serverArchive, 'other content');
  await fs.rm(changed);
  execFileSync('dpkg-deb', ['--build', '--root-owner-group', '-Znone', tree, changed]);
  await fs.copyFile(changed, deb);
  await assert.rejects(verifyBuiltRelease(built.directory, built.index.latest.payload.commit),
    /offline_package_bytes_mismatch/u);

  await fs.writeFile(serverArchive, originalServer);
  await fs.chmod(path.join(tree, 'usr/lib/grigdesk/grigdesk-maintenance.gz'), 0o600);
  await fs.rm(changed);
  execFileSync('dpkg-deb', ['--build', '--root-owner-group', '-Znone', tree, changed]);
  await fs.copyFile(changed, deb);
  await assert.rejects(verifyBuiltRelease(built.directory, built.index.latest.payload.commit),
    /offline_deb_inventory_invalid/u);
  await assert.rejects(fs.stat(resultFile), { code: 'ENOENT' });
});
