import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';

import { canonicalJson } from '../../shared/lib/canonicalJson.ts';
import { withWorkDirectory } from '../../shared/node/files.ts';
import { sha256 } from '../../shared/node/hash.ts';
import { certificatePin, readPackage } from '../qtAndroid/artifact.mts';
import { qtAndroidVersion } from '../qtAndroid/plan.mts';
import { isRehearsalRef } from '../release-identity.mts';
import { readStableReleasePlan } from '../stableReleasePlan.mts';
import { publicReleaseFile } from '../verifyLinuxPackages.mts';

export const androidAbis = {
  'android-arm64': 'arm64-v8a',
  'android-x86_64': 'x86_64',
} as const;

type Platform = keyof typeof androidAbis;
type Plan = Awaited<ReturnType<typeof readStableReleasePlan>>;
type Step = { stage: 'build' } | { stage: 'sign' | 'verify' | 'rehearse'; source: string };

const root = path.resolve(import.meta.dirname, '../..');
const apk = 'grigdesk.apk';

/**
 * Счётчик Android общий для всех способов установки Qt. В подписанной описи
 * сохраняем также версию GrigDesk и идентичность конкретной сборки каждой ABI.
 */
export async function androidManifest(plan: Plan, planDigest: string, platform: Platform) {
  const cmake = await fs.readFile(path.join(root, 'client/CMakeLists.txt'), 'utf8');
  const { version: qtVersion } = qtAndroidVersion(cmake);
  const bytes = canonicalJson({
    format: 1,
    ...plan.current,
    platform,
    planDigest,
    runId: plan.runId,
    qtVersion,
  }) + '\n';

  return {
    bytes,
    qtVersion,
    manifestDigest: sha256(bytes),
  };
}

/**
 * В журнал идут сообщения инструментов, но ни в одной командной строке
 * нет ключа и паролей. Любая ошибка останавливает подготовку всей пары.
 */
async function run(command: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const child = spawn(command, args, {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const [code, signal] = await once(child, 'exit');

  if (code !== 0) {
    throw new Error(`android_native_command_failed: ${args[0]} (${signal ?? code})`);
  }
}

/**
 * Каждый раннер получает ровно два каталога с обычными файлами APK.
 * Путь выбирается по известной платформе, а не из загруженной метаинформации.
 */
async function checkFolder(directory: string, expected: string[]) {
  if (!(await fs.lstat(directory)).isDirectory()
    || JSON.stringify((await fs.readdir(directory)).sort()) !== JSON.stringify(expected)) {
    throw new Error('android_native_inventory_invalid');
  }
}

/**
 * Подпись выполняется отдельно от CMake и Gradle, в каталоге временных файлов раннера.
 * В следующий job переходит только APK, который совпал с описью инструмента подписи.
 */
async function signApk(file: string, abi: string, manifest: string, version: string, pin: string,
  testKey?: NodeJS.ProcessEnv) {
  const temp = process.env.RUNNER_TEMP;

  if (!temp || (!testKey && process.env.GITHUB_REF !== 'refs/heads/main')) {
    throw new Error('android_native_signing_requires_main');
  }

  await withWorkDirectory(temp, async (work) => {
    await fs.mkdir(path.join(work, 'packages'));
    await fs.copyFile(file, path.join(work, 'packages/github-unsigned.apk'));
    await run('bash', ['tools/qtAndroid/sign-ci.sh', 'github', abi, manifest], {
      ...testKey,
      RUNNER_TEMP: work,
      VERSION: version,
    });

    const signed = path.join(work, 'signed');
    const result = await readPackage(signed, 'github', version, pin);

    await fs.copyFile(path.join(signed, result.file), file);
  });
}

/**
 * На репетиции обе ABI подписываются одной одноразовой парой без секретов GitHub.
 * Файл PKCS12 живёт только в рабочем каталоге подписи, наружу уходит отпечаток.
 */
async function testCertificate(work: string) {
  const { GITHUB_REF, GITHUB_OUTPUT, RUNNER_ENVIRONMENT } = process.env;

  if (!isRehearsalRef(GITHUB_REF ?? '') || !GITHUB_OUTPUT || RUNNER_ENVIRONMENT !== 'github-hosted') {
    throw new Error('rehearsal_runner_required');
  }

  const file = path.join(work, 'test.p12');
  const certificate = path.join(work, 'test.der');
  const password = randomBytes(32).toString('hex');
  const env = { QT_STORE_PASSWORD: password };
  const options = ['-storepass:env', 'QT_STORE_PASSWORD', '-keystore', file, '-alias', 'rehearsal'];

  await run('keytool', [
    '-genkeypair', '-storetype', 'PKCS12', '-keyalg', 'RSA', '-keysize', '4096',
    '-validity', '7', '-dname', 'CN=GrigDesk CI rehearsal', ...options,
  ], env);
  await run('keytool', ['-exportcert', '-file', certificate, ...options], env);

  const pin = sha256(await fs.readFile(certificate));

  await fs.appendFile(GITHUB_OUTPUT, `certificate=${pin}\n`);

  return {
    ...env,
    QT_KEY_ALIAS: 'rehearsal',
    QT_KEY_PASSWORD: password,
    QT_KEYSTORE_BASE64: (await fs.readFile(file)).toString('base64'),
    QT_CERT_SHA256: pin,
  };
}

/**
 * Три разных задания используют один план. После подписи независимый verifier
 * проверяет фактические APK и только тогда выдаёт обе ABI с общей описью.
 */
export async function androidNative(file: string, output: string, step: Step) {
  const planDigest = process.env.STABLE_PLAN_SHA256 ?? '';
  const plan = await readStableReleasePlan(file, {
    commit: process.env.GITHUB_SHA ?? '',
    runId: process.env.GITHUB_RUN_ID ?? '',
    digest: planDigest,
  });
  const platforms = Object.keys(androidAbis) as Platform[];
  const expectedPin = step.stage === 'sign' || step.stage === 'verify'
    ? certificatePin(process.env.QT_CERT_SHA256 ?? '') : '';

  if (step.stage !== 'build') {
    await checkFolder(step.source, platforms);
  }

  await withWorkDirectory(path.dirname(output), async (work) => {
    const testKey = step.stage === 'rehearse' ? await testCertificate(work) : undefined;
    const pin = testKey?.QT_CERT_SHA256 ?? expectedPin;
    const ready = path.join(work, 'ready');
    const parts = [];

    for (const platform of platforms) {
      const abi = androidAbis[platform];
      const { bytes, qtVersion, manifestDigest } = await androidManifest(plan, planDigest, platform);
      const manifest = path.join(work, platform + '.json');
      const folder = path.join(ready, platform);
      const target = path.join(folder, apk);

      await fs.writeFile(manifest, bytes);
      await fs.mkdir(folder, { recursive: true });

      if (step.stage === 'build') {
        const packages = path.join(work, platform);

        await run('bash', ['tools/qtAndroid/build.sh', packages, 'github', abi], {
          GRIGDESK_ANDROID_RELEASE_MANIFEST: manifest,
          QT_ANDROID_BUILD_DIR: path.join(packages, 'build'),
        });
        await fs.rename(path.join(packages, 'github-unsigned.apk'), target);
      } else {
        const source = path.join(step.source, platform);

        await checkFolder(source, [apk]);
        await publicReleaseFile(source, apk);
        await fs.copyFile(path.join(source, apk), target);
      }

      if (step.stage === 'sign' || step.stage === 'rehearse') {
        await signApk(target, abi, manifest, qtVersion, pin, testKey);
        continue;
      }

      const action = step.stage === 'verify' ? 'verify' : 'check';

      await run('python3', [
        '-B', 'tools/qtAndroid/release.py', action, 'github', target,
        '--version', qtVersion, '--abi', abi, '--release-manifest', manifest,
      ]);

      if (step.stage === 'verify') {
        parts.push({
          ...plan.current,
          runId: plan.runId,
          platform,
          planDigest,
          manifestDigest,
          signerFingerprint: pin,
          files: [await publicReleaseFile(folder, apk)],
        });
      }
    }

    if (step.stage === 'verify') {
      const proof = {
        format: 1,
        parts,
      };

      await fs.writeFile(path.join(ready, 'stable-native-proof.json'), JSON.stringify(proof) + '\n');
    }

    await fs.rename(ready, output);
  });
}

if (import.meta.main) {
  const [action, file, source, output, ...extra] = process.argv.slice(2);

  if ((action !== 'sign' && action !== 'rehearse') || !file || !source || !output || extra.length) {
    throw new Error('android_native_sign_arguments_invalid');
  }

  await androidNative(file, path.resolve(output), {
    stage: action,
    source: path.resolve(source),
  });
}
