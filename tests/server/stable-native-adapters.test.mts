import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { canonicalJson } from '../../shared/lib/canonicalJson.ts';
import { withWorkDirectory } from '../../shared/node/files.ts';
import { sha256 } from '../../shared/node/hash.ts';
import { androidAbis, androidManifest } from '../../tools/ci/androidNative.mts';
import { unixStableInputs } from '../../tools/ci/linuxNative.mts';
import { resolveStablePlatformRelease, stablePlatforms } from '../../tools/stablePlatformRelease.mts';

const execute = promisify(execFile);
const root = path.resolve(import.meta.dirname, '../..');
const plan = {
  format: 1 as const,
  runId: '51',
  runNumber: '14',
  ...resolveStablePlatformRelease({
    platforms: [...stablePlatforms],
    publish: false,
    testMode: 'full',
    reason: '',
    validationRun: '',
    attempt: '1',
    runNumber: '14',
    version: '0.3.0',
    commit: 'a'.repeat(40),
  }),
};
const bytes = canonicalJson(plan) + '\n';
const digest = sha256(bytes);

test('STABLE-ADAPTER: сборщик Linux не принимает Android и неизвестные цели', async () => {
  await assert.rejects(unixStableInputs('windows-x64', 'plan.json'),
    /stable_native_adapter_missing/u);
  await assert.rejects(unixStableInputs('android', 'plan.json'),
    /stable_native_adapter_missing/u);
  await assert.rejects(unixStableInputs('darwin-arm64', 'plan.json'),
    /stable_native_adapter_missing/u);
});

test('STABLE-ADAPTER: цель проверяется на нативном раннере своей архитектуры', async () => {
  await assert.rejects(unixStableInputs('linux-arm64', 'plan.json'),
    /unix_native_runner_mismatch/u);
});

test('STABLE-APK: обе описи содержат версию Qt и точные данные общего плана', async () => {
  const cmake = await fs.readFile(path.join(root, 'client/CMakeLists.txt'), 'utf8');
  const build = cmake.match(/^set\(GRIGDESK_QT_BUILD (\d+)\)$/mu)?.[1];

  assert.ok(build);
  assert.deepEqual(androidAbis, {
    'android-arm64': 'arm64-v8a',
    'android-x86_64': 'x86_64',
  });

  for (const platform of ['android-arm64', 'android-x86_64'] as const) {
    const manifest = await androidManifest(plan, digest, platform);

    assert.equal(manifest.qtVersion, '0.3.' + build);
    assert.equal(manifest.manifestDigest, sha256(manifest.bytes));
    assert.deepEqual(JSON.parse(manifest.bytes), {
      format: 1,
      ...plan.current,
      platform,
      runId: plan.runId,
      planDigest: digest,
      qtVersion: manifest.qtVersion,
    });
  }
});

test('STABLE-APK: неверный план, неполная пара и подпись из dev отклоняются до вызова SDK', async () => {
  await withWorkDirectory(os.tmpdir(), async (work) => {
    const file = path.join(work, 'plan.json');
    const source = path.join(work, 'source');
    const output = path.join(work, 'output');
    const env = {
      GITHUB_SHA: plan.current.commit,
      GITHUB_RUN_ID: plan.runId,
      STABLE_PLAN_SHA256: digest,
      GITHUB_REF: 'refs/heads/dev',
      QT_CERT_SHA256: 'bc'.repeat(32),
      RUNNER_TEMP: work,
    };
    const invoke = (args: string[], overrides = {}) => execute(process.execPath, [...args, output], {
      cwd: root,
      env: { ...env, ...overrides },
    });
    const build = ['tools/ci/buildStableNative.mts', 'android', file];
    const verify = ['tools/ci/verifyStableNative.mts', 'android', file, source];
    const sign = ['tools/ci/androidNative.mts', 'sign', file, source];

    await fs.writeFile(file, bytes);
    await fs.mkdir(path.join(source, 'android-arm64'), { recursive: true });
    await fs.writeFile(path.join(source, 'android-arm64/grigdesk.apk'), 'arm64');
    await assert.rejects(invoke(build, { GITHUB_RUN_ID: '52' }), /stable_release_plan_invalid/u);
    await assert.rejects(invoke(verify, { QT_CERT_SHA256: '' }), /отпечаток/u);
    await assert.rejects(invoke(verify), /android_native_inventory_invalid/u);

    await fs.mkdir(path.join(source, 'android-x86_64'));
    await fs.writeFile(path.join(source, 'android-x86_64/grigdesk.apk'), 'x86_64');
    await assert.rejects(invoke(sign), /android_native_signing_requires_main/u);
    await assert.rejects(invoke(['tools/ci/androidNative.mts', 'rehearse', file, source],
      { GITHUB_REF: 'refs/heads/main' }), /rehearsal_runner_required/u);
    await fs.writeFile(path.join(source, 'android-arm64/unexpected.apk'), 'лишний');
    await assert.rejects(invoke(verify), /android_native_inventory_invalid/u);
    await assert.rejects(fs.stat(output), { code: 'ENOENT' });
  });
});
