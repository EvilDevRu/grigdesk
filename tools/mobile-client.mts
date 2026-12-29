import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const packageName = 'local.grigdesk.qtpreview';

type ApkIdentity = {
  abi: string;
  version: string;
  versionCode: number;
  mode: string;
};

/**
 * Подписываем только готовый файл Qt. Пароли передаются по именам переменных.
 * Сертификат выбранной записи сверяется с тем, которым фактически подписан APK.
 */
async function signRelease(apk: string, signer: string, staging: string): Promise<string> {
  const store = process.env.GRIGDESK_ANDROID_STORE_FILE;
  const alias = process.env.GRIGDESK_ANDROID_KEY_ALIAS;

  if (!store || !alias || !process.env.GRIGDESK_ANDROID_STORE_PASSWORD
    || !process.env.GRIGDESK_ANDROID_KEY_PASSWORD) {
    throw new Error('Для выпуска нужен существующий ключ подписи Android.');
  }

  const certificate = path.join(staging, 'certificate.der');

  await execute('keytool', [
    '-exportcert', '-alias', alias, '-keystore', store,
    '-storepass:env', 'GRIGDESK_ANDROID_STORE_PASSWORD', '-file', certificate,
  ]);
  await execute(signer, [
    'sign', '--ks', store, '--ks-key-alias', alias,
    '--ks-pass', 'env:GRIGDESK_ANDROID_STORE_PASSWORD',
    '--key-pass', 'env:GRIGDESK_ANDROID_KEY_PASSWORD', apk,
  ]);

  return createHash('sha256').update(await readFile(certificate)).digest('hex');
}

/**
 * Проверки применяются и к debug, и к release. Не принимаем соседнюю ABI или
 * старый пакет, даже если его подпись верна и Gradle завершился успешно.
 */
export async function verifyAndroidApk(apk: string, tools: string, identity: ApkIdentity,
  expectedCertificate?: string): Promise<string> {
  const signature = await execute(path.join(tools, 'apksigner'), ['verify', '--print-certs', apk]);
  const digest = /^Signer #1 certificate SHA-256 digest: ([a-f0-9]{64})$/m.exec(signature.stdout)?.[1];
  const badging = await execute(path.join(tools, 'aapt2'), ['dump', 'badging', apk]);
  const info = /^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'/m
    .exec(badging.stdout);
  const abi = /^native-code: '([^']+)'\s*$/m.exec(badging.stdout)?.[1];
  const probe = identity.mode === 'Probe';
  const expectedPackage = probe ? 'local.grigdesk.mobile.probe' : packageName;
  const activity = probe
    ? 'local.grigdesk.client.ProbeLauncherActivity'
    : 'org.qtproject.qt.android.bindings.QtActivity';
  const debug = /^application-debuggable\s*$/m.test(badging.stdout);

  if (!digest || expectedCertificate && digest !== expectedCertificate
    || info?.[1] !== expectedPackage || info[2] !== String(identity.versionCode)
    || info[3] !== identity.version
    || abi !== identity.abi || debug !== (probe || identity.mode === 'Debug')
    || !badging.stdout.includes(`launchable-activity: name='${activity}'`)) {
    throw new Error('APK Qt не прошёл проверку подписи, пакета, режима, архитектуры или версии.');
  }

  await execute(path.join(tools, 'zipalign'), ['-c', '-P', '16', '4', apk]);

  return digest;
}

/**
 * Сохраняем предыдущий APK до завершения всех проверок. Путь основной сборки
 * ARM64 остаётся прежним, сборка для эмулятора не затирает его.
 */
async function publishAndroid(build: string, destination: string, tools: string, mode: string, abi: string) {
  const identity: ApkIdentity = JSON.parse(await readFile(path.join(build, 'apk-identity.json'), 'utf8'));

  if (!['Debug', 'Release', 'Probe'].includes(mode) || mode !== identity.mode
    || !['arm64-v8a', 'x86_64'].includes(abi) || abi !== identity.abi
    || !Number.isSafeInteger(identity.versionCode) || identity.versionCode <= 0
    || !/^\d+\.\d+\.\d+$/.test(identity.version)) {
    throw new Error('Параметры APK расходятся с конфигурацией CMake.');
  }

  await mkdir(destination, { recursive: true });

  const base = 'grigdesk-mobile-' + mode.toLowerCase() + (abi === 'x86_64' ? '-x86_64' : '');
  const target = path.join(destination, base + '.apk');
  const staging = await mkdtemp(path.join(destination, '.qt-apk-'));
  const apk = path.join(staging, base + '.apk');

  try {
    await copyFile(path.join(build, 'android-build/grigdesk-qt.apk'), apk);

    const expected = mode === 'Release'
      ? await signRelease(apk, path.join(tools, 'apksigner'), staging)
      : undefined;
    const certificateSha256 = await verifyAndroidApk(apk, tools, identity, expected);

    if (mode === 'Release') {
      const bytes = await readFile(apk);

      await writeFile(path.join(staging, 'metadata.json'), JSON.stringify({
        ...identity,
        packageName,
        size: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        certificateSha256,
      }) + '\n');
    }

    await rename(apk, target);

    if (mode === 'Release') {
      await rename(path.join(staging, 'metadata.json'), path.join(destination, base + '.json'));
    }

    console.log(path.resolve(target));
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const [build, destination, tools, mode, abi] = process.argv.slice(2);

  if (!build || !destination || !tools || !mode || !abi || process.argv.length !== 7) {
    throw new Error('Запустите tools/mobile build или tools/mobile release.');
  }

  await publishAndroid(build, destination, tools, mode, abi);
}
