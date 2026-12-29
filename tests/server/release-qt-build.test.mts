import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { qtBuildEnvironment } from '../../tools/releaseEnvironment.mts';
import { buildQtRelease } from '../../tools/buildQtRelease.mts';

const supported = process.platform === 'linux' && ['x64', 'arm64'].includes(process.arch);
const commit = 'a'.repeat(40);

// Имитируем только внешние инструменты. Записи AppDir, ссылки, проверка модулей,
// склейка runtime с образом и итоговый режим остаются обязанностью сборщика.
for (const scenario of [
  'valid', 'without-player', 'wrong-identity', 'missing-lib', 'failed-compression',
  'missing-media', 'missing-qml', 'missing-backend', 'probe-failed',
  'stable', 'stable-alt-backend', 'stable-empty-ffmpeg', 'stable-no-player',
]) {
  test(`RELEASE-QT: ${scenario}`, { skip: !supported }, async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gd-qt-builder-'));
    const outDir = path.join(root, 'out');
    const cacheDir = path.join(root, 'cache');
    const prefix = path.join(root, 'qt');
    const channel = scenario.startsWith('stable') ? 'release' : 'dev';
    const version = channel === 'release' ? '0.2.0' : '0.2.0-dev.8';
    const releaseId = `${channel}/${version}/${commit}`;
    const media = !['without-player', 'stable-no-player'].includes(scenario);
    const env = {
      GRIGDESK_QT_PREFIX: prefix,
      GRIGDESK_RELEASE_VERSION: version,
      GRIGDESK_RELEASE_CHANNEL: channel,
      GRIGDESK_RELEASE_COMMIT: commit,
      GRIGDESK_RELEASE_ID: scenario === 'wrong-identity' ? 'wrong' : releaseId,
    };
    const calls: string[] = [];
    const output = path.join(outDir, 'GrigDesk');
    const runtime = process.arch === 'arm64' ? 'runtime-aarch64' : 'runtime-x86_64';

    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.mkdir(outDir);
    await fs.mkdir(cacheDir);
    await fs.mkdir(path.join(root, 'bin'));
    await fs.writeFile(path.join(root, 'bin/grigdesk.png'), 'icon');

    if (media) {
      const file = path.join(prefix, 'lib/cmake/Qt6Multimedia/Qt6MultimediaConfig.cmake');

      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, 'fixture');
    }

    const building = buildQtRelease({
      root,
      outDir,
      cacheDir,
      env,
    }, async (file, args, input) => {
      calls.push(file);
      assert.equal(input.env.GOWORK, 'off');

      if (file === 'bash') {
        assert.equal(args[0], 'tools/ci/prepare-appimage-runtime.sh');
        assert.equal(args[1], path.join(cacheDir, 'appimage-runtime'));
        await fs.mkdir(args[1]);
        await fs.writeFile(path.join(args[1], runtime), 'runtime');
      } else if (args[0] === '-S') {
        assert.ok(args.includes(`-DGRIGDESK_RELEASE_VERSION=${version}`));
        assert.ok(args.includes(`-DGRIGDESK_RELEASE_ID=${releaseId}`));
        assert.ok(args.includes(path.join(root, 'client')));
        assert.ok(args.includes(`-DCMAKE_PREFIX_PATH=${prefix}`));
      } else if (args[0] === '--build') {
        assert.ok(args.includes('grigdesk-qt'));
      } else if (args[0] === '--install') {
        const files = [
          'bin/grigdesk-qt', 'bin/qt.conf', 'plugins/platforms/libqoffscreen.so',
          'plugins/platforms/libqxcb.so', 'plugins/platforms/libqwayland.so', 'lib/libQt6Quick.so.6',
          'qml/QtQuick/Controls/qmldir',
          ...(scenario === 'missing-lib' ? [] : ['lib/libgrigdesk_core.so']),
        ];

        if (media && scenario !== 'missing-media') {
          files.push('lib/libQt6Multimedia.so.6', 'qml/QtMultimedia/qmldir');

          if (scenario !== 'missing-qml') {
            files.push('qml/QtMultimedia/libquickmultimediaplugin.so');
          }

          if (scenario === 'missing-backend') {
            files.push('plugins/multimedia/readme');
          } else if (scenario === 'stable-alt-backend') {
            files.push('plugins/multimedia/libothermediaplugin.so');
          } else {
            files.push('plugins/multimedia/libffmpegmediaplugin.so');
          }
        }

        for (const entry of files) {
          const installed = path.join(args.at(-1)!, entry);
          const empty = scenario === 'stable-empty-ffmpeg' && entry.endsWith('/libffmpegmediaplugin.so');

          await fs.mkdir(path.dirname(installed), { recursive: true });
          await fs.writeFile(installed, empty ? '' : entry, { mode: 0o755 });
        }
      } else if (file === path.join(cacheDir, 'AppDir/AppRun')) {
        assert.deepEqual(args, ['--grigdesk-release-probe']);
        assert.equal(await fs.readFile(file, 'utf8'), 'bin/grigdesk-qt');

        if (scenario === 'probe-failed') {
          throw new Error('probe_failed');
        }
      } else if (file === 'mksquashfs') {
        assert.equal(await fs.readlink(path.join(args[0]!, 'AppRun')), 'grigdesk');
        assert.equal(await fs.readFile(path.join(args[0]!, 'qt.conf'), 'utf8'), '[Paths]\nPrefix=.\n');
        assert.equal(await fs.readFile(path.join(args[0]!, '.DirIcon'), 'utf8'), 'icon');

        if (scenario === 'failed-compression') {
          throw new Error('compression_failed');
        }

        await fs.writeFile(args[1]!, 'payload');
      }
    });

    const failures: Record<string, RegExp> = {
      'wrong-identity': /release_identity_invalid/u,
      'probe-failed': /probe_failed/u,
      'failed-compression': /compression_failed/u,
      'missing-lib': /libgrigdesk_core/u,
      'missing-media': /libQt6Multimedia/u,
      'missing-qml': /libquickmultimediaplugin/u,
      'missing-backend': /release_qt_media_backend_missing/u,
      'stable-no-player': /libQt6Multimedia|libffmpegmediaplugin/u,
      'stable-alt-backend': /libffmpegmediaplugin/u,
      'stable-empty-ffmpeg': /release_qt_file_empty:plugins\/multimedia\/libffmpegmediaplugin/u,
    };

    if (failures[scenario]) {
      await assert.rejects(building, failures[scenario]);
      await assert.rejects(fs.stat(output), { code: 'ENOENT' });

      if (scenario === 'wrong-identity') {
        assert.deepEqual(calls, []);
      }

      return;
    }

    assert.equal(await building, output);
    assert.deepEqual(calls, ['bash', 'cmake', 'cmake', 'cmake', 'desktop-file-validate',
      path.join(cacheDir, 'AppDir/AppRun'), 'chmod', 'mksquashfs']);
    assert.equal(await fs.readFile(output, 'utf8'), 'runtimepayload');
    assert.equal((await fs.stat(output)).mode & 0o777, 0o755);
  });
}

test('RELEASE-LINUX-QT: из checkout передаются только пути к CMake и Qt', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gd-qt-sdk-'));
  const wrapper = path.join(root, 'bin/qt-toolchain/bin/cmake');

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.dirname(wrapper), { recursive: true });
  await fs.writeFile(wrapper, '', { mode: 0o700 });
  assert.deepEqual(await qtBuildEnvironment(root, { HOME: root, GRIGDESK_RELEASE_SIGNING_KEY: 'test' }),
    { GRIGDESK_QT_CMAKE: wrapper });

  const explicit = { GRIGDESK_QT_CMAKE: '/opt/cmake', CMAKE_PREFIX_PATH: '/opt/qt' };

  assert.deepEqual(await qtBuildEnvironment(root, explicit), explicit);
  await assert.rejects(qtBuildEnvironment(root, { GRIGDESK_QT_CMAKE: 'cmake' }), /абсолютным/u);
});
