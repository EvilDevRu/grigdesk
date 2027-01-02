import assert from 'node:assert/strict';
import test from 'node:test';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SOURCE_RUNTIME_FILES } from './helpers/sourceRuntimeFiles.mts';

const execute = promisify(execFile);
const root = path.resolve(import.meta.dirname, '../..');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const contents = (file) => readFile(file, 'utf8');

/**
 * Запускаем настоящую оболочку и проверку результата с локальным набором команд.
 * Поддельные SDK, Qt и ключ изолированы от рабочей машины и не требуют сети.
 */
async function fixture(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'grigdesk-android-'));
  const project = path.join(home, 'checkout');
  const data = path.join(home, 'data');
  const sdk = path.join(home, 'sdk');
  const jdk = path.join(home, 'jdk');
  const commands = path.join(home, 'commands');
  const qt = path.join(home, 'Qt');
  const wrapper = path.join(qt, 'src/3rdparty/gradle/gradle/wrapper/gradle-wrapper.jar');
  const logs = path.join(home, 'commands.log');
  const key = path.join(home, 'test.jks');
  const ledger = path.join(data, 'state/mobile-apk');
  const lockFile = 'client/android/toolchain.lock.json';
  const lock = JSON.parse(await contents(path.join(root, lockFile)));
  const tools = path.join(sdk, 'build-tools', lock.buildTools);

  t.after(() => rm(home, { recursive: true, force: true }));

  for (const file of [
    'deploy/lib/runtime-env.sh', 'shared/runtime/dataHome.ts', 'shared/package.json',
    'server/scripts/dataHomeCheck.mts', 'server/src/lib/dataHomeBoot.ts',
    ...SOURCE_RUNTIME_FILES, 'tools/mobile', 'tools/mobile-client.mts', lockFile,
    'tools/android/probe-apk/build-provider-apk.sh',
  ]) {
    const target = path.join(project, file);

    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(root, file), target);
  }

  await cp(path.join(root, 'shared/i18n'), path.join(project, 'shared/i18n'), { recursive: true });
  await mkdir(ledger, { recursive: true });
  await writeFile(key, 'existing-key');
  await writeFile(logs, '');
  await writeFile(path.join(ledger, 'grigdesk-mobile-release.apk'), 'previous');
  await writeFile(path.join(ledger, 'grigdesk-mobile-release.json'), '{}');
  lock.gradleWrapperJar.sha256 = sha('wrapper');
  await writeFile(path.join(project, lockFile), JSON.stringify(lock));

  for (const file of [
    wrapper, path.join(qt, 'lib/libQt6Core_arm64-v8a.so'), path.join(qt, 'lib/libQt6Core_x86_64.so'),
    path.join(qt, 'lib/libQt6Multimedia_arm64-v8a.so'), path.join(qt, 'lib/libQt6Multimedia_x86_64.so'),
    path.join(sdk, 'platforms', 'android-' + lock.compileSdk, 'android.jar'),
    path.join(sdk, 'ndk', lock.ndk, 'build/cmake/android.toolchain.cmake'),
  ]) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, 'wrapper');
  }

  const unsigned = '[[ -z "${GRIGDESK_ANDROID_STORE_PASSWORD:-}" && -z "${GRIGDESK_ANDROID_KEY_ALIAS:-}" ]]';
  const note = 'printf "%s %s\\n" "$(basename "$0")" "$*" >> "$CALLS"';
  const compile = `
    ${unsigned}
    [[ "$1" == --build && "$3" == --target && "$4" == apk ]]
    [[ "$FAIL" != build ]] || exit 19
    mkdir -p "$2/android-build"
    echo "\${2##*/}-$ARCH" > "$2/android-build/grigdesk-qt.apk"
    printf '{"mode":"%s","abi":"%s","version":"0.3.8","versionCode":12}' \\
      "\${2##*/}" "$ARCH" > "$2/apk-identity.json"`;
  const manifest = `
    [[ "$1 $2" == 'dump badging' ]]
    package=local.grigdesk.qtpreview
    activity=org.qtproject.qt.android.bindings.QtActivity
    if grep -q '^Probe' "$3" && [[ "$FAIL" != normal ]]; then
      package=local.grigdesk.mobile.probe
      activity=local.grigdesk.client.ProbeLauncherActivity
    fi
    echo "package: name='$package' versionCode='12' versionName='0.3.8'"
    echo "launchable-activity: name='$activity'"
    if grep -qE '^(Debug|Probe)' "$3"; then echo application-debuggable; fi
    if [[ "$FAIL" == abi ]]; then ARCH=x86; fi
    echo "native-code: '$ARCH'"`;

  for (const [file, command] of [
    [path.join(jdk, 'bin/java'), unsigned + '\n[[ "$FAIL" != jdk ]]\necho \'version "21.0.12"\' >&2'],
    [path.join(qt, 'bin/androiddeployqt'), 'exit 1'],
    [path.join(qt, 'bin/qt-cmake'), unsigned + '\n[[ "$*" == *"-DANDROID_ABI=$ARCH"* ]]'],
    [path.join(commands, 'go'), 'exit 1'],
    [path.join(commands, 'ninja'), 'exit 1'],
    [path.join(commands, 'cmake'), compile],
    [path.join(commands, 'npm'), 'exit 1'],
    [path.join(jdk, 'bin/keytool'), `
      [[ "$1" == -exportcert && "$GRIGDESK_ANDROID_STORE_PASSWORD" == fixture-pass ]]
      printf cert > "\${!#}"`],
    [path.join(tools, 'apksigner'), `
      if [[ "$1" == sign ]]; then
        [[ "$*" == *"env:GRIGDESK_ANDROID_KEY_PASSWORD"* ]]
      else
        digest=${sha('cert')}
        if [[ "$FAIL" == certificate ]]; then digest=${sha('other')}; fi
        echo "Signer #1 certificate SHA-256 digest: $digest"
      fi`],
    [path.join(tools, 'aapt2'), manifest],
    [path.join(tools, 'zipalign'), '[[ "$*" == "-c -P 16 4 "* && "$FAIL" != align ]]'],
  ]) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, `#!/usr/bin/env bash\nset -eu\n${note}\n${command}\n`, { mode: 0o755 });
  }

  const run = (command, extra = {}) => execute('bash', ['tools/mobile', command], {
    cwd: project,
    env: {
      HOME: home,
      GRIGDESK_HOME: data,
      NODE_ENV: 'test',
      PATH: commands + ':' + process.env.PATH,
      GRIGDESK_ANDROID_HOME: sdk,
      GRIGDESK_ANDROID_JDK: jdk,
      GRIGDESK_ANDROID_STORE_FILE: key,
      GRIGDESK_ANDROID_STORE_PASSWORD: 'fixture-pass',
      GRIGDESK_ANDROID_KEY_PASSWORD: 'fixture-pass',
      GRIGDESK_ANDROID_KEY_ALIAS: 'grigdesk',
      GRIGDESK_QT_ANDROID_PREFIX: qt,
      QT_HOST_PATH: qt,
      CALLS: logs,
      FAIL: '',
      ARCH: extra.GRIGDESK_ANDROID_ABI || 'arm64-v8a',
      ...extra,
    },
  });

  return {
    key,
    wrapper,
    logs,
    project,
    data,
    ledger,
    run,
    home,
  };
}

test('MB-24: единая сборка Qt проверяет Gradle и не запускает сборщик HTML', async () => {
  await execute('bash', ['-n', path.join(root, 'tools/mobile')]);

  const script = await contents(path.join(root, 'tools/mobile'));
  const manifest = await contents(path.join(root, 'client/android/AndroidManifest.xml'));
  const cmake = await contents(path.join(root, 'client/CMakeLists.txt'));
  const wrapper = await contents(path.join(root, 'client/android/gradle-wrapper.properties.in'));

  assert.doesNotMatch(script, /^\s*sudo\b|npm |web\/|:client:|client-ui\.mts/m);
  assert.match(script, /--target apk/);
  assert.match(wrapper, /distributionSha256Sum=@gradle_sha256@/);
  assert.match(cmake, /set\(qt_activity "org\.qtproject\.qt\.android\.bindings\.QtActivity"\)/);
  assert.match(manifest, /android:name="@qt_activity@"/);
  assert.match(manifest, /android:allowBackup="false"/);
  assert.match(manifest, /android\.permission\.RECORD_AUDIO/);
  assert.match(manifest, /android\.hardware\.microphone" android:required="false"/);
});

test('MB-24: ошибка doctor или подмена wrapper останавливает запуск CMake', async (t) => {
  const fx = await fixture(t);

  await fx.run('doctor');
  await assert.rejects(fx.run('build', { FAIL: 'jdk' }));
  await assert.rejects(fx.run('build', { GRIGDESK_ANDROID_ABI: 'armeabi-v7a' }));
  await assert.rejects(fx.run('release', { GRIGDESK_ANDROID_STORE_PASSWORD: '' }));
  await writeFile(fx.wrapper, 'different');
  await assert.rejects(fx.run('build'));
  assert.doesNotMatch(await contents(fx.logs), /cmake|npm|apksigner/);
});

test('MB-DH: debug использует dists, явный путь и отдельное имя x86_64', async (t) => {
  const fx = await fixture(t);
  const target = path.join(fx.data, 'dists/grigdesk-mobile-debug.apk');
  const custom = path.join(fx.home, 'APK path');
  const { stdout } = await fx.run('build', { GRIGDESK_ARTIFACTS_DIR: custom });

  assert.equal(stdout.trimEnd().split('\n').at(-1), target);
  assert.equal(await contents(target), 'Debug-arm64-v8a\n');
  await fx.run('build', { GRIGDESK_MOBILE_APK_DIR: custom, GRIGDESK_ANDROID_ABI: 'x86_64' });
  assert.equal(await contents(path.join(custom, 'grigdesk-mobile-debug-x86_64.apk')), 'Debug-x86_64\n');
  assert.equal(await contents(target), 'Debug-arm64-v8a\n');
  assert.doesNotMatch(await contents(fx.logs), /npm|keytool|apksigner sign/);
  await assert.rejects(readFile(path.join(fx.project, '.state')), { code: 'ENOENT' });
});

test('Проба Qt с сервером получает только собственный пакет и отдельное имя', async (t) => {
  const fx = await fixture(t);
  const dir = path.join(fx.data, 'dists');
  const target = path.join(dir, 'grigdesk-mobile-probe.apk');

  await fx.run('build', { GRIGDESK_ANDROID_PROBE_DIR: fx.home });
  await assert.rejects(fx.run('probe', { GRIGDESK_ANDROID_PROBE_DIR: fx.home, FAIL: 'normal' }));
  await assert.rejects(readFile(target), { code: 'ENOENT' });
  await fx.run('probe', { GRIGDESK_ANDROID_PROBE_DIR: fx.home });

  const logs = await contents(fx.logs);

  assert.match(logs, /Debug .* -DGRIGDESK_ANDROID_PROBE_DIR=\n/);
  assert.ok(logs.includes('-DGRIGDESK_ANDROID_PROBE_DIR=' + fx.home));
  assert.equal(await contents(target), 'Probe-arm64-v8a\n');
  assert.equal(await contents(path.join(dir, 'grigdesk-mobile-debug.apk')), 'Debug-arm64-v8a\n');
  assert.doesNotMatch(logs, /keytool|apksigner sign/);
});

test('Отдельный APK требует ARM64-сервер и проверенные файлы до подписи', async (t) => {
  const fx = await fixture(t);
  const dir = path.join(fx.data, 'dists');
  const key = path.join(fx.home, 'debug.keystore');
  const settings = { GRIGDESK_ANDROID_USER_HOME: fx.home };

  await assert.rejects(fx.run('probe-dsh', settings), /tools\/mobile probe/);
  await fx.run('probe', { GRIGDESK_ANDROID_PROBE_DIR: fx.home });
  await assert.rejects(fx.run('probe-codex', settings), /отладочным ключом/);
  await writeFile(key, 'test');
  await assert.rejects(fx.run('probe-dsh', {
    ...settings,
    GRIGDESK_ANDROID_ABI: 'x86_64',
  }), /arm64-v8a/);
  await assert.rejects(fx.run('probe-codex', {
    ...settings,
    GRIGDESK_ANDROID_CODEX_TGZ: path.join(fx.home, 'libcodex.so'),
  }), /SHA-512/);

  for (const file of [
    'libdeepseek.so', 'libnode.so', 'libc++_shared.so', 'libdeepseek.so.runtime-info.json',
    'NDK-NOTICE.txt', 'LICENSE', 'SHA256SUMS',
  ]) {
    await writeFile(path.join(fx.home, file), 'fixture');
  }

  await assert.rejects(fx.run('probe-dsh', {
    ...settings,
    GRIGDESK_ANDROID_DEEPSEEK_SUPPLY: fx.home,
  }), /контрольная сумма/);
  assert.deepEqual(await readdir(dir), ['grigdesk-mobile-probe.apk']);
  assert.doesNotMatch(await contents(fx.logs), /apksigner sign|npm pack/);
});

test('MB-24: ошибки сборки, ABI, сертификата и выравнивания сохраняют старые APK и опись', async (t) => {
  const fx = await fixture(t);

  for (const failure of ['build', 'abi', 'certificate', 'align']) {
    await assert.rejects(fx.run('release', { FAIL: failure }));
    assert.equal(await contents(path.join(fx.ledger, 'grigdesk-mobile-release.apk')), 'previous');
    assert.equal(await contents(path.join(fx.ledger, 'grigdesk-mobile-release.json')), '{}');
    assert.equal(await contents(fx.key), 'existing-key');
    assert.equal((await readdir(fx.ledger)).length, 2);

    if (failure === 'build') {
      assert.doesNotMatch(await contents(fx.logs), /apksigner|keytool/);
    }
  }
});

test('MB-24: подпись только готового выпуска, пароли отсутствуют в аргументах', async (t) => {
  const fx = await fixture(t);

  await fx.run('release');

  const logs = await contents(fx.logs);
  const apk = await readFile(path.join(fx.ledger, 'grigdesk-mobile-release.apk'));
  const record = JSON.parse(await contents(path.join(fx.ledger, 'grigdesk-mobile-release.json')));

  assert.doesNotMatch(logs, /fixture-pass|genkey|npm/);
  assert.match(logs, /qt-cmake .* -S .*\/client -B .*\ncmake --build .*\nkeytool -exportcert/);
  assert.equal(record.certificateSha256, sha('cert'));
  assert.equal(record.sha256, sha(apk));
  assert.equal(record.size, apk.length);
  assert.equal(record.mode, 'Release');
  assert.equal(record.abi, 'arm64-v8a');
});
