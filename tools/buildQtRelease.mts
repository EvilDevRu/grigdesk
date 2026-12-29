import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

import { buildReleaseIdentity } from '../shared/runtime/productReleaseVersion.ts';
import { seaHostTarget } from '../shared/node/nodeRuntime.ts';
import type { BundleBuildInput } from './installedBundle.mts';

type BuildRun = (file: string, args: string[], input: BundleBuildInput) => Promise<void>;

/**
 * Проверяем план до получения зависимостей. Сборка приложения и сервера
 * на разных коммитах не должна давать устанавливаемую пару.
 */
function releasePlan(env: NodeJS.ProcessEnv) {
  const identity = buildReleaseIdentity(env.GRIGDESK_RELEASE_CHANNEL === 'dev' ? 'dev' : 'release',
    env.GRIGDESK_RELEASE_VERSION ?? '', env.GRIGDESK_RELEASE_COMMIT ?? '');

  if (identity.channel !== env.GRIGDESK_RELEASE_CHANNEL || identity.releaseId !== env.GRIGDESK_RELEASE_ID) {
    throw new Error('release_identity_invalid');
  }

  return identity;
}

/**
 * При прерванном развёртывании Qt файлы модулей могут остаться пустыми.
 * Проверяем цель ссылки, поскольку библиотеки с суффиксом .so.6 обычно являются ссылками.
 */
async function checkQtFile(app: string, file: string): Promise<void> {
  const name = path.join(app, file);
  const info = await fs.stat(name);

  if (!info.isFile() || !info.size) {
    throw new Error(`release_qt_file_empty:${file}`);
  }

  await fs.access(name, fs.constants.R_OK);
}

/**
 * Локальная сборка допускает SDK без плеера или с другим движком.
 * В стабильный выпуск обязательно входят Qt Multimedia, модуль QML и FFmpeg.
 */
async function checkMultimedia(app: string, qtPrefix: string | undefined, stable: boolean): Promise<void> {
  const library = 'lib/libQt6Multimedia.so.6';
  const config = 'lib/cmake/Qt6Multimedia/Qt6MultimediaConfig.cmake';
  const inSdk = qtPrefix && existsSync(path.join(qtPrefix, config));

  if (!stable && !inSdk && !existsSync(path.join(app, library))) {
    return;
  }

  await checkQtFile(app, library);
  await checkQtFile(app, 'qml/QtMultimedia/qmldir');
  await checkQtFile(app, 'qml/QtMultimedia/libquickmultimediaplugin.so');

  if (stable) {
    await checkQtFile(app, 'plugins/multimedia/libffmpegmediaplugin.so');

    return;
  }

  const plugins = await fs.readdir(path.join(app, 'plugins/multimedia'), { withFileTypes: true });

  if (!plugins.some(entry => entry.isFile() && entry.name.endsWith('.so'))) {
    throw new Error('release_qt_media_backend_missing');
  }
}

/**
 * Установщик сверяет путь запущенного процесса внутри AppImage. Бинарник
 * располагается в корне рядом с qt.conf, плагины и QML остаются на своих местах.
 */
async function prepareAppDir(root: string, dir: string): Promise<void> {
  const binary = path.join(dir, 'bin/grigdesk-qt');

  await fs.access(binary, fs.constants.X_OK);

  for (const file of ['lib/libgrigdesk_core.so', 'lib/libQt6Quick.so.6', 'plugins/platforms/libqoffscreen.so',
    'plugins/platforms/libqxcb.so', 'plugins/platforms/libqwayland.so', 'qml/QtQuick/Controls/qmldir']) {
    await checkQtFile(dir, file);
  }

  await fs.rename(binary, path.join(dir, 'grigdesk'));
  await fs.writeFile(path.join(dir, 'qt.conf'), '[Paths]\nPrefix=.\n');
  await fs.symlink('grigdesk', path.join(dir, 'AppRun'));
  await fs.copyFile(path.join(root, 'bin/grigdesk.png'), path.join(dir, 'grigdesk.png'));
  await fs.symlink('grigdesk.png', path.join(dir, '.DirIcon'));
  await fs.writeFile(path.join(dir, 'grigdesk.desktop'), [
    '[Desktop Entry]',
    'Type=Application',
    'Name=GrigDesk',
    'Exec=grigdesk',
    'Icon=grigdesk',
    'Categories=Development;',
    'Terminal=false',
    '',
  ].join('\n'));
}

/**
 * Release и локальный dist собирают один нативный Qt-клиент для Linux.
 * Проверяем закреплённый runtime даже при повторном использовании кэша CI.
 */
export async function buildQtRelease(input: BundleBuildInput & { root: string }, run: BuildRun) {
  const target = seaHostTarget();

  if (target !== 'linux-x64' && target !== 'linux-arm64') {
    throw new Error('release_qt_linux_required');
  }

  const { root, outDir, cacheDir, env } = input;
  const { version, releaseId, channel } = releasePlan(env);
  const cmake = env.GRIGDESK_QT_CMAKE || 'cmake';
  const tools = env.GRIGDESK_APPIMAGE_TOOLS_PATH ?? path.join(cacheDir, 'appimage-runtime');
  const runtime = path.join(tools, target === 'linux-x64' ? 'runtime-x86_64' : 'runtime-aarch64');
  const build = path.join(cacheDir, 'build');
  const app = path.join(cacheDir, 'AppDir');
  const payload = path.join(cacheDir, 'client.squashfs');
  const output = path.join(outDir, 'GrigDesk');
  const qtPrefix = env.GRIGDESK_QT_PREFIX;

  if (qtPrefix && !path.isAbsolute(qtPrefix)) {
    throw new Error('release_qt_prefix_invalid');
  }

  const stage = {
    ...input,
    env: {
      ...env,
      GOTOOLCHAIN: 'local',
      GOENV: 'off',
      GOWORK: 'off',
      GOFLAGS: '-modcacherw',
      GOPATH: path.join(cacheDir, '../go/modules'),
      GOCACHE: path.join(cacheDir, '../go/build'),
    },
  };

  await run('bash', ['tools/ci/prepare-appimage-runtime.sh', tools], stage);
  await run(cmake, ['-S', path.join(root, 'client'), '-B', build, '-G', 'Ninja',
    '-DCMAKE_BUILD_TYPE=Release', '-DBUILD_TESTING=OFF', '-DGRIGDESK_KSYNTAX=OFF',
    '-DCMAKE_INSTALL_LIBDIR=lib', `-DGRIGDESK_RELEASE_VERSION=${version}`,
    `-DGRIGDESK_RELEASE_ID=${releaseId}`, ...(qtPrefix ? [`-DCMAKE_PREFIX_PATH=${qtPrefix}`] : [])], stage);
  await run(cmake, ['--build', build, '--target', 'grigdesk-qt', '--parallel', '3'], stage);
  await fs.mkdir(app);
  await run(cmake, ['--install', build, '--prefix', app], stage);
  await prepareAppDir(root, app);
  await checkMultimedia(app, qtPrefix, channel === 'release');

  await run('desktop-file-validate', [path.join(app, 'grigdesk.desktop')], stage);
  await run(path.join(app, 'AppRun'), ['--grigdesk-release-probe'], stage);
  await run('chmod', ['-R', 'a+rX,go-w', app], stage);
  await run('mksquashfs', [app, payload, '-noappend', '-all-root', '-no-xattrs',
    '-processors', '2', '-no-progress'], stage);
  await fs.copyFile(runtime, output, fs.constants.COPYFILE_EXCL);
  await pipeline(createReadStream(payload), createWriteStream(output, { flags: 'a' }));
  await fs.chmod(output, 0o755);

  return output;
}
