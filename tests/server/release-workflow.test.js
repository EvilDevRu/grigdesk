import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';

const pipelineEntry = 'tools/releasePipeline.mts tools/releaseRecipe.json';
const repository = path.resolve(import.meta.dirname, '../..');

test('RW-1: workflow релиза запускается вручную, собирает комплект и публикует на сайт', async () => {
  const text = await fs.readFile(
    path.join(repository, '.github/workflows/grigdesk-release.yml'), 'utf8',
  );

  assert.match(text, /^  workflow_dispatch:/m);
  assert.doesNotMatch(text, /^  push:/m);
  assert.match(await fs.readFile(path.join(repository, 'tools/releaseRecipe.json'), 'utf8'),
    /help-guide\.test\.mts/u);
  assert.ok(text.includes("format('grigdesk-rehearsal-{0}', github.sha) || 'grigdesk-release'"));
  assert.match(text, /server\/build\/node-runtime\.json/u);
  assert.ok(text.includes(pipelineEntry + ' --groups prepare-server,prepare-build,server'));
  assert.ok(text.includes(pipelineEntry + ' --groups prepare-qt,prepare-build,qt'));
  assert.doesNotMatch(text, /npm --prefix mobile ci/u);
  assert.match(text, /go-version: '1\.27\.4'/u);
  assert.doesNotMatch(text, /npm --prefix deepseek ci/u);
  assert.match(text, /prepare-release-qt\.sh/);
  assert.match(text, /tools\/bundle\.mts/);
  assert.match(text, /tools\/buildDeb\.mts/);
  assert.match(text, /tools\/release-publish\.mts "\$PWD"/);
  assert.match(text, /secrets\.RELEASE_SIGNING_KEY/);
  assert.match(text, /secrets\.RELEASE_SITE_KEY/);
  assert.doesNotMatch(text, /GLM|glm-smoke|API_KEY/i);
});

test('RW-DSH-RELEASE: проверки и сборки GrigDesk запускаются без внешнего ELF', async () => {
  const yaml = await import('../../server/node_modules/yaml/dist/index.js');

  for (const name of ['release', 'stable-native', 'linux-arm64-probe']) {
    const filename = path.join(repository, `.github/workflows/grigdesk-${name}.yml`);
    const source = await fs.readFile(filename, 'utf8');

    assert.ok(yaml.parse(source).jobs);
    assert.doesNotMatch(source, /grigdesk-dsh|deepseek_tag/u);
    assert.doesNotMatch(source, /GRIGDESK_TEST_DEEPSEEK_BINARY/u);
  }
});

test('RW-QWEN: серверные проверки самодостаточны', async () => {
  const recipe = JSON.parse(await fs.readFile(path.join(repository, 'tools/releaseRecipe.json'), 'utf8'));
  const native = recipe.stages.find((stage) => stage.id === 'server-tests');
  const launcher = await fs.readFile(path.join(repository, 'tools/ci/run-release-server-tests.sh'), 'utf8');

  assert.equal(recipe.stages.some((stage) => stage.id === 'qwen-test-cli'), false);
  assert.ok(!native.needs.includes('deepseek-check'));
  assert.ok(!recipe.stages.some((stage) => stage.id === 'cache-root-check'));
  assert.deepEqual(native.argv, ['bash', 'tools/ci/run-release-server-tests.sh']);
  assert.doesNotMatch(launcher, /QWEN_BIN|QWEN_PREVIEW_TEST/u);
  assert.match(launcher, /npm --prefix server test/u);
});

test('RW-2: отдельный relay-workflow удалён', async () => {
  await assert.rejects(
    fs.stat(path.join(repository, '.github/workflows/relay-release.yml')),
    (error) => {
      return error.code === 'ENOENT';
    },
  );
});

test('RW-CHANNELS: этапы выпуска связаны строгими воротами и неизменяемыми артефактами', async () => {
  const source = await fs.readFile(path.join(repository, '.github/workflows/grigdesk-release.yml'), 'utf8');
  const yaml = await import('../../server/node_modules/yaml/dist/index.js');
  const workflow = yaml.parse(source);
  const inputs = workflow.on.workflow_dispatch.inputs;
  const { plan, server, qt, build, verify, publish } = workflow.jobs;

  assert.deepEqual(inputs.channel.options, ['release', 'dev', 'rehearsal']);
  assert.deepEqual(inputs.test_mode.options, ['full', 'skip']);
  assert.equal(inputs.test_mode.default, 'full');
  assert.equal(inputs.publish.default, false);
  assert.equal(inputs.skip_reason.type, 'string');
  assert.equal(workflow.permissions.actions, 'read');
  assert.equal(workflow.on.push, undefined);
  assert.deepEqual(build.needs, ['plan', 'server', 'qt']);

  const zipStep = build.steps.findIndex((step) => step.name === 'Офлайн-ZIP стабильного Linux x64');
  const debStep = build.steps.findIndex((step) => step.name === 'Deb-пакет');
  const uploadStep = build.steps.findIndex((step) => step.id === 'artifacts');

  assert.ok(debStep >= 0 && debStep < zipStep && zipStep < uploadStep);
  assert.equal(build.steps[zipStep].if, "$" + "{{ inputs.channel != 'dev' }}");
  assert.equal(build.steps[zipStep].run, 'node tools/linuxOfflinePackage.mts release-artifacts');

  const proofUpload = verify.steps.find((step) => step.id === 'proof_upload');

  assert.equal(verify.outputs?.proof_artifact_id, '${{ steps.proof_upload.outputs.artifact-id }}');
  assert.deepEqual(proofUpload.with.path.trim().split('\n'), [
    'release-artifacts/verified-proof.json',
    'release-artifacts/qt-transition.json',
  ]);

  assert.deepEqual(verify.needs, ['plan', 'build']);
  assert.deepEqual(publish.needs, ['plan', 'build', 'verify']);
  assert.match(build.if, /!cancelled\(\).*needs.plan.result == 'success'/u);
  assert.match(verify.if, /!cancelled\(\).*needs.build.result == 'success'/u);
  assert.match(publish.if, /!cancelled\(\).*inputs.publish.*needs.verify.result == 'success'/u);
  assert.equal(plan.steps.find((step) => step.name === 'Исходники').with['fetch-depth'], 0);
  assert.match(plan.steps.find((step) => step.name === 'Происхождение выпуска из main').run,
    /git merge-base --is-ancestor "\$GITHUB_SHA" refs\/remotes\/origin\/main/u);
  assert.equal(plan.outputs.run_tests, '${{ steps.checks.outputs.run_tests }}');

  for (const job of [server, qt]) {
    assert.deepEqual(job.needs, ['plan']);
    assert.equal(job.if, "${{ needs.plan.outputs.run_tests == 'true' }}");
    assert.doesNotMatch(yaml.stringify(job), /secrets\.|tools\/bundle|release-publish/u);
  }

  for (const job of [plan, verify]) {
    assert.doesNotMatch(yaml.stringify(job), /secrets\./u);
  }

  const gate = build.steps.findIndex((step) => step.name === 'Подтверждение всех проверок');
  const dependencies = build.steps.findIndex((step) => step.run === 'npm --prefix server ci');
  const key = build.steps.findIndex((step) => step.name === 'Ключ подписи');
  const bundle = build.steps.findIndex((step) => step.name === 'Сборка комплекта');
  const artifact = build.steps.find((step) => step.id === 'artifacts');

  assert.ok(gate >= 0 && gate < dependencies && dependencies < key && key < bundle);
  assert.equal(build.steps[gate].env.SERVER_RESULT, '${{ needs.server.result }}');
  assert.equal(build.steps[gate].env.QT_RESULT, '${{ needs.qt.result }}');
  assert.match(build.steps[gate].run, /releaseChecks\.mts gate/u);
  assert.equal(build.steps[bundle].env.GRIGDESK_RELEASE_NOTES_JSON, undefined);
  assert.ok(build.steps.some((step) => /releaseChecks\.mts notes/u.test(step.run ?? '')));
  assert.ok(build.steps.some((step) => /releaseChecks\.mts attach/u.test(step.run ?? '')));
  assert.equal(build.outputs.artifact_id, '${{ steps.artifacts.outputs.artifact-id }}');
  assert.equal(artifact.with['if-no-files-found'], 'error');
  assert.doesNotMatch(yaml.stringify(build), /secrets\.RELEASE_SITE_KEY|release-publish/u);
  assert.doesNotMatch(yaml.stringify(publish), /RELEASE_SIGNING_KEY|tools\/bundle/u);

  for (const job of [verify, publish]) {
    const download = job.steps.find((step) => step.name === 'Получение артефакта');

    assert.equal(download.with['artifact-ids'], '${{ needs.build.outputs.artifact_id }}');
    assert.equal(download.with.path, 'release-artifacts');
  }

  assert.match(verify.steps.find((step) => step.name === 'Проверка готовых пакетов').run,
    /tests\/run-node-tests-safe\.sh tools\/verifyRelease\.mts/u);
  assert.equal(verify.steps.some((step) => step['continue-on-error']), false);
  assert.equal(publish.steps.find((step) => step.name === 'Публикация на сайт').env.RELEASE_SITE_PORT,
    "${{ secrets.RELEASE_SITE_PORT || '22' }}");

  const recipe = JSON.parse(await fs.readFile(path.join(repository, 'tools/releaseRecipe.json'), 'utf8'));

  assert.deepEqual(recipe.stages.find((stage) => stage.id === 'go-utilities-behavior')?.argv,
    ['bash', 'tests/run-go-utilities.sh']);

  const serverRun = server.steps.find((step) => step.name === 'Общий прогон серверных проверок');

  assert.match(serverRun.run, /--groups prepare-server,prepare-build,server/u);
  assert.equal(server.steps.some((step) => step['continue-on-error']), false);
  assert.equal(qt.steps.find((step) =>
    step.name === 'Общий прогон проверок Qt')['continue-on-error'], undefined);

  const qtPreparation = 'tools/ci/prepare-release-qt.sh';
  const qtStep = build.steps.findIndex((step) => (step.run ?? '').includes(qtPreparation));
  const bundleStep = build.steps.findIndex((step) => step.name === 'Сборка комплекта');
  const localBundle = await fs.readFile(path.join(repository, 'tools/buildQtRelease.mts'), 'utf8');

  assert.ok(qtStep >= 0 && qtStep < bundleStep);

  const runtimeStep = verify.steps.findIndex((step) => (step.run ?? '').includes('--runtime-only'));
  const checkStep = verify.steps.findIndex((step) => (step.run ?? '').includes('tools/verifyRelease.mts'));

  assert.ok(runtimeStep >= 0 && runtimeStep < checkStep);
  assert.ok(verify.steps[runtimeStep].run.includes(qtPreparation));

  const transition = verify.steps.findIndex((step) => step.run?.includes('runQtTransition.mts'));
  const keyInstall = verify.steps.findIndex((step) => step.run?.includes('rehearsalKey.mts install'));

  assert.ok(runtimeStep < transition && transition < keyInstall && keyInstall < checkStep);
  assert.equal(verify.steps[transition].if, "needs.plan.outputs.platforms == 'stable-all'");
  assert.equal(verify.steps[transition].env.LINUX_BUILD_ARTIFACT_ID,
    '${{ needs.build.outputs.artifact_id }}');
  assert.equal(verify.steps[transition].env.NODE_TEST_MAX_RSS_MB, '4096');
  assert.equal(verify.steps[transition].run.trim(),
    'bash tests/run-node-tests-safe.sh tools/ci/runQtTransition.mts');

  const preview = verify.steps.find((step) => step.run?.includes('tools/release-publish.mts'));

  assert.equal(preview.if, "inputs.channel == 'rehearsal'");
  assert.match(preview.run, /--dry-run/u);
  assert.deepEqual(preview.env, { RELEASE_SITE_PUBLIC_ORIGIN: 'https://rehearsal.invalid' });

  const provisioningQt = await fs.readFile(path.join(repository, qtPreparation), 'utf8');

  assert.match(provisioningQt, /prepare-appimage-runtime\.sh/u);
  assert.match(provisioningQt, /linux_gcc_arm64/u);
  assert.match(provisioningQt, /qtRuntimePackages/u);
  assert.match(provisioningQt, /\bfonts-noto-core\b/u);
  assert.match(provisioningQt, /\blibpipewire-0\.3-0t64\b/u);
  assert.match(provisioningQt, /--modules qtmultimedia/u);
  assert.match(localBundle, /prepare-appimage-runtime\.sh/u);
  assert.match(localBundle, /grigdesk-qt/u);

  const provisioning = await fs.readFile(path.join(repository, 'tools/ci/provision-ubuntu.sh'), 'utf8');

  for (const job of [server, qt]) {
    const setup = job.steps.findIndex((step) => step.name === 'Общая подготовка одноразового runner');
    const testIndex = job.steps.findIndex((step) => /releasePipeline\.mts/u.test(step.run ?? ''));

    assert.ok(setup >= 0 && setup < testIndex);
    assert.match(job.steps[setup].run, /--disposable-environment/u);
    assert.match(provisioning, /chromiumSandbox: true/u);
    assert.doesNotMatch(provisioning, /--no-sandbox/u);
  }

  for (const job of [server, build]) {
    const cleanup = job.steps.find((step) => step.name === 'Место для native-сборок');

    assert.match(cleanup.run, /RUNNER_ENVIRONMENT:-.*github-hosted/u);
    assert.match(cleanup.run, /sudo rm -rf -- \/usr\/share\/dotnet \/usr\/local\/\.ghcup/u);
    assert.doesNotMatch(cleanup.run, /android|\/node\b|\/python\b|chromium/u);
  }
});

test('RW-DESKTOP собирает только выбранные установщики на том же коммите', async (t) => {
  const yaml = await import('../../server/node_modules/yaml/dist/index.js');
  const source = await fs.readFile(path.join(repository, '.github/workflows/grigdesk-desktop.yml'), 'utf8');
  const doc = yaml.parse(source);
  const job = doc.jobs.desktop;
  const checkout = job.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
  const provision = job.steps.findIndex((step) => step.run?.includes('tools/desktop/provision.py'));
  const offline = job.steps.findIndex((step) => step.run?.includes('go test ./client/core/platform/desktop'));
  const signing = job.steps.findIndex((step) => step.name === 'Сертификат Windows');

  assert.ok(provision > 0 && provision < offline && offline < signing);
  assert.match(job.steps[offline].run, /"\$GOPROXY" == off && -n "\$GOMODCACHE"/u);
  assert.match(job.steps[offline].run, /git diff --exit-code -- go[.]mod go[.]sum/u);
  assert.deepEqual(doc.permissions, { contents: 'read' });
  assert.equal(doc.on.workflow_dispatch.inputs.signed.default, false);
  assert.equal(doc.on.workflow_call.inputs.signed.default, false);
  assert.equal(doc.on.workflow_call.inputs.rehearsal.default, false);
  assert.match(doc.jobs.authenticode.steps.at(-1).run, /osslsigncode verify -CAfile rehearsal.pem/u);
  assert.equal(checkout.with.ref, '$' + '{{ github.sha }}');
  assert.equal(checkout.with['persist-credentials'], false);

  const targets = [
    { target: 'windows-x64', runner: 'windows-2025' },
    { target: 'darwin-arm64', runner: 'macos-15' },
    { target: 'darwin-x64', runner: 'macos-15-intel' },
  ];
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'installer-matrix-'));
  const step = doc.jobs.select.steps[0];

  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  assert.equal(job.needs, 'select');
  assert.equal(job.strategy.matrix, '${{ fromJSON(needs.select.outputs.matrix) }}');
  assert.equal(doc.jobs.authenticode.if, 'inputs.rehearsal && inputs.windows');

  for (const [i, key] of ['windows', 'macos-arm64', 'macos-x64'].entries()) {
    assert.equal(doc.on.workflow_dispatch.inputs[key].default, true);
    assert.equal(doc.on.workflow_call.inputs[key].required, true);
    assert.equal(Object.values(step.env)[i], '${{ inputs.' + key + ' }}');
  }

  for (let mask = 0; mask < 8; mask += 1) {
    const output = path.join(directory, String(mask));
    const enabled = (index) => Boolean(mask & (1 << index));
    const result = spawnSync('/bin/bash', ['-e', '-c', step.run], {
      env: {
        GITHUB_OUTPUT: output,
        WINDOWS: String(enabled(0)),
        ARM: String(enabled(1)),
        INTEL: String(enabled(2)),
      },
      encoding: 'utf8',
    });

    assert.equal(result.status, mask ? 0 : 1, result.stderr);

    if (mask) {
      const line = await fs.readFile(output, 'utf8');

      assert.deepEqual(JSON.parse(line.slice('matrix='.length)).include,
        targets.filter((_, i) => enabled(i)));
    }
  }

  assert.match(job.steps.at(-2).run, /tools\/desktop\/package[.]py/u);
  assert.match(job.steps.at(-1).uses, /^actions\/upload-artifact@[0-9a-f]{40}$/u);
  assert.equal(job.steps.at(-1).with['if-no-files-found'], 'error');
});

test('RW-PLATFORMS: переключатели задают сборку и ворота выдачи', async (t) => {
  const yaml = await import('../../server/node_modules/yaml/dist/index.js');
  const workflow = await fs.readFile(path.join(repository, '.github/workflows/grigdesk-release.yml'), 'utf8');
  const doc = yaml.parse(workflow);
  const inputs = doc.on.workflow_dispatch.inputs;
  const selection = doc.jobs.plan.steps.find((step) => step.id === 'accepted');
  const platforms = Object.keys(inputs).filter((key) => inputs[key].type === 'boolean' && key !== 'publish');

  assert.deepEqual(platforms, ['linux', 'linux-arm64', 'android', 'windows', 'macos-arm64', 'macos-x64']);

  for (const key of platforms.slice(3)) {
    assert.equal(inputs[key].default, false);
    assert.equal(doc.jobs.desktop.with[key], '${{ inputs.' + key + ' }}');
  }

  assert.equal(doc.jobs.desktop.if, 'inputs.windows || inputs.macos-arm64 || inputs.macos-x64');
  assert.equal(selection.env.DESKTOP, '${{ ' + doc.jobs.desktop.if + ' }}');
  assert.equal(doc.jobs.desktop.needs, 'plan');
  assert.equal(doc.jobs.desktop.uses, './.github/workflows/grigdesk-desktop.yml');
  assert.equal(inputs.linux.default, true);
  assert.equal(inputs['linux-arm64'].default, false);
  assert.equal(inputs.android.default, false);
  assert.equal(inputs.channel.default, 'dev');
  assert.equal(doc.jobs.plan.steps[0], selection);

  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'release-inputs-'));
  const selectedFile = path.join(temporary, 'selected.txt');

  t.after(() => fs.rm(temporary, { recursive: true, force: true }));

  for (const [linux, expected] of [['true', 0], ['false', 1]]) {
    const result = spawnSync('/bin/bash', ['-e', '-c', selection.run], {
      env: { BUILD_LINUX: linux, GITHUB_OUTPUT: selectedFile },
      encoding: 'utf8',
    });

    assert.equal(result.status, expected);
  }

  assert.equal(await fs.readFile(selectedFile, 'utf8'), 'platforms=linux\n');
  assert.deepEqual(doc.jobs.build.needs, ['plan', 'server', 'qt']);
  assert.deepEqual(doc.jobs.verify.needs, ['plan', 'build']);
  assert.match(doc.jobs.publish.if, /inputs.channel == 'dev'/u);
});

test('RW-QT-PID: сторож остаётся снаружи, отказ изоляции останавливает переход', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qt observer '));
  const argv = path.join(root, 'args');
  const legacy = path.join(root, 'legacy-linux');
  const output = path.join(repository, 'release-artifacts');

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'bwrap'), '#!/bin/sh\nprintf "%s\\n" "$@" > "$ARGS"\nexit 47\n',
    { mode: 0o700 });

  const result = spawnSync(process.execPath, ['tools/ci/runQtTransition.mts'], {
    cwd: repository,
    env: {
      PATH: root,
      ARGS: argv,
      TMPDIR: root,
      RUNNER_TEMP: root,
    },
    encoding: 'utf8',
    timeout: 15_000,
  });

  assert.equal(result.status, 47, result.stderr);

  const args = (await fs.readFile(argv, 'utf8')).trimEnd().split('\n');
  const work = args[args.indexOf('TMPDIR') + 1];

  assert.equal(path.dirname(work), root);
  assert.deepEqual(args, [
    '--unshare-pid', '--unshare-net', '--die-with-parent',
    '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc',
    '--bind', work, work, '--setenv', 'TMPDIR', work,
    '--bind', legacy, legacy, '--bind', output, output,
    '--', process.execPath, path.join(repository, 'tools/ci/verifyQtTransition.mts'), output, legacy,
  ]);
  await assert.rejects(fs.lstat(work), { code: 'ENOENT' });
});

test('RW-REHEARSAL: полный прогон в отдельной ветке без ключей выпуска и публикации', async (t) => {
  const yaml = await import('../../server/node_modules/yaml/dist/index.js');
  const read = async (name) => {
    const file = path.join(repository, '.github/workflows/grigdesk-' + name + '.yml');

    return yaml.parse(await fs.readFile(file, 'utf8')).jobs;
  };
  const jobs = await read('release');
  const native = await read('stable-native');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rehearsal-'));
  const output = path.join(directory, 'plan');
  const env = {
    CHANNEL: 'rehearsal',
    GITHUB_REF: 'refs/heads/ci/rehearse-all',
    GITHUB_OUTPUT: output,
    BUILD_LINUX: 'true',
    BUILD_LINUX_ARM64: 'true',
    BUILD_ANDROID: 'true',
    DESKTOP: 'true',
    PUBLISH: 'false',
    TEST_MODE: 'full',
  };
  const select = (patch) => spawnSync('/bin/bash', ['-e', '-c', jobs.plan.steps[0].run], {
    env: { ...env, ...patch },
  });

  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  assert.equal(select({}).status, 0);

  for (const patch of [
    { GITHUB_REF: 'refs/heads/main' },
    { GITHUB_REF: 'refs/heads/dev' },
    { PUBLISH: 'true' },
    { TEST_MODE: 'skip' },
    { REUSE: '4' },
    { SKIP_REASON: 'test' },
    {
      BUILD_LINUX: 'false',
      BUILD_LINUX_ARM64: 'false',
      BUILD_ANDROID: 'false',
      DESKTOP: 'false',
    },
  ]) {
    assert.notEqual(select(patch).status, 0);
  }

  assert.equal(await fs.readFile(output, 'utf8'), 'platforms=stable-all\n');

  const desktop = {
    BUILD_LINUX: 'false',
    BUILD_LINUX_ARM64: 'false',
    BUILD_ANDROID: 'false',
  };

  assert.equal(select(desktop).status, 0);
  assert.notEqual(select({ ...desktop, PUBLISH: 'true' }).status, 0);
  assert.match(await fs.readFile(output, 'utf8'), /platforms=desktop\n$/u);

  const dev = {
    ...desktop,
    CHANNEL: 'dev',
    GITHUB_REF: 'refs/heads/dev',
  };
  const android = {
    ...dev,
    BUILD_ANDROID: 'true',
    DESKTOP: 'false',
  };

  for (const config of [dev, android, { ...android, DESKTOP: 'true' }]) {
    assert.equal(select(config).status, 0);
    assert.notEqual(select({ ...config, PUBLISH: 'true' }).status, 0);
    assert.notEqual(select({ ...config, GITHUB_REF: 'refs/heads/main' }).status, 0);
    assert.notEqual(select({ ...config, TEST_MODE: 'skip' }).status, 0);
  }

  assert.match(await fs.readFile(output, 'utf8'),
    /platforms=desktop\nplatforms=native\nplatforms=native\n$/u);
  assert.notEqual(select({ ...dev, DESKTOP: 'false' }).status, 0);
  assert.notEqual(select({ ...dev, BUILD_LINUX_ARM64: 'true' }).status, 0);
  assert.equal(jobs.plan.steps.find((s) => s.id === 'checks').if, 'inputs.linux');
  assert.equal(jobs.plan.steps.find((s) => s.id === 'stable_plan').if,
    'inputs.linux-arm64 || inputs.android');
  assert.equal(jobs.plan.steps.find((s) => s.id === 'plan_artifact').if,
    "steps.accepted.outputs.platforms != 'desktop'");
  assert.match(jobs.desktop.with.rehearsal, /inputs\.channel == 'rehearsal'/u);
  assert.match(jobs.publish.if, /inputs\.channel == 'dev'/u);
  assert.equal(jobs.build.steps.find((s) => s.env?.SIGNING_KEY).if, "inputs.channel != 'rehearsal'");
  assert.equal(jobs.build.steps.find((s) => s.id === 'test_key').if, "inputs.channel == 'rehearsal'");
  assert.match(native.sign_android.if, /!inputs\.rehearsal/u);
  assert.match(native.sign_test.if, /&& inputs\.rehearsal/u);
  assert.doesNotMatch(JSON.stringify(native.sign_test), /secrets\.|environment|contents: write/u);
  assert.match(native.verify.if, /needs\.sign_test\.result == 'success' && inputs\.rehearsal/u);
  assert.match(jobs.stable_assets.steps.find((s) => s.id === 'proof').with.name, /'rehearsal'/u);
});

test('RW-APK-BOOT: чистый эмулятор получает проверенный APK только в репетиции', async () => {
  const yaml = await import('../../server/node_modules/yaml/dist/index.js');
  const source = path.join(repository, '.github/workflows/grigdesk-stable-native.yml');
  const steps = yaml.parse(await fs.readFile(source, 'utf8')).jobs.verify.steps;
  const native = steps.findIndex((step) => step.run?.includes('verifyStableNative.mts'));
  const launch = steps.findIndex((step) => step.run?.includes('rehearse-android.sh'));
  const screen = steps.findIndex((step) => step.with?.name?.includes('rehearsal-android-screen'));
  const proof = steps.findIndex((step) => step.id === 'proof');

  assert.ok(native >= 0 && native < launch && launch < screen && screen < proof);
  assert.equal(steps[launch].if, "inputs.rehearsal && inputs.target == 'android'");
  assert.equal(steps[screen].if, steps[launch].if);
  assert.equal(steps[screen].with.path, 'android-launch.png');
  assert.equal(steps[screen].with['retention-days'], 3);

  const script = await fs.readFile(path.join(repository, 'tools/ci/rehearse-android.sh'), 'utf8');

  assert.match(script, /launchable-activity: name=/u);
  assert.match(script, /android\.intent\.category\.LAUNCHER -n "\$package\/\$activity"/u);
  assert.doesNotMatch(script, /android\.intent\.category\.LAUNCHER -p/u);

  for (const [runner, ref] of [
    ['github-hosted', 'refs/heads/main'],
    ['github-hosted', 'refs/heads/dev'],
    ['self-hosted', 'refs/heads/ci/rehearse-all'],
  ]) {
    const result = spawnSync('bash', ['tools/ci/rehearse-android.sh'], {
      cwd: repository,
      env: {
        PATH: process.env.PATH,
        RUNNER_ENVIRONMENT: runner,
        GITHUB_REF: ref,
      },
      encoding: 'utf8',
      timeout: 10_000,
    });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /android_rehearsal_requires_test_runner/u);
  }
});

test('RELEASE-WORKFLOW-PIPELINE: тестовые и сборочные job-ы идут общим рецептом', async () => {
  const yaml = await import('../../server/node_modules/yaml/dist/index.js');
  const workflow = await fs.readFile(
    path.join(repository, '.github/workflows/grigdesk-release.yml'), 'utf8');
  const doc = yaml.parse(workflow);
  const runnings = workflow.match(/tools\/releasePipeline\.mts tools\/releaseRecipe\.json[^\n]*/gu) ?? [];

  assert.ok(runnings.length >= 3, 'job-ы не вызывают общий runner');
  assert.ok(runnings.some((line) => line.includes('--groups prepare-server,prepare-build,server')));
  assert.ok(runnings.some((line) => line.includes('--groups prepare-qt,prepare-build,qt')));
  assert.ok(runnings.some((line) => line.includes('--groups build')));

  for (const jobName of ['server', 'qt']) {
    const steps = doc.jobs[jobName].steps.map((step) => step.run ?? '');

    assert.ok(!steps.some((run) => run.includes('npm --prefix server test')
      || run.includes('bash tools/ci/run-qt.sh test')),
    `${jobName} содержит собственный список тестов`);
  }

  assert.ok(doc.jobs.build.needs.includes('server'));
  assert.ok(doc.jobs.build.needs.includes('qt'));
  assert.ok(doc.jobs.verify.needs.includes('build'));

  // Сборка комплекта и свидетельство проверок остаются шагами build-job.
  const buildRuns = doc.jobs.build.steps.map((step) => step.run ?? '').join('\n');

  assert.ok(buildRuns.includes('tools/bundle.mts'));
  assert.ok(buildRuns.includes('release-plan/*.json'));
});

test('PROMOTE-WORKFLOW: продвижение не собирает и не подписывает заново', async () => {
  const yaml = await import('../../server/node_modules/yaml/dist/index.js');
  const workflow = await fs.readFile(
    path.join(repository, '.github/workflows/grigdesk-promote.yml'), 'utf8');
  const doc = yaml.parse(workflow);
  const steps = doc.jobs.promote.steps.map((step) => step.name ?? step.uses ?? '');

  assert.ok(!workflow.includes('RELEASE_SIGNING_KEY'));
  assert.ok(!workflow.includes('tools/bundle.mts'));
  assert.ok(steps.indexOf('Скачивание точного артефакта')
    < steps.indexOf('Проверка кандидата без пересборки'));
  assert.ok(steps.indexOf('Проверка кандидата без пересборки')
    < steps.indexOf('Публикация'));

  const gateIndex = steps.indexOf('Допуск общего стабильного выпуска');
  const gate = doc.jobs.promote.steps[gateIndex];

  assert.equal(doc.on.workflow_dispatch.inputs.stable_proof_id.required, false);
  assert.ok(gateIndex > steps.indexOf('Скачивание точного артефакта'));
  assert.ok(gateIndex < steps.indexOf('Ключ сайта'));
  assert.match(gate.if, /inputs.channel == 'release' && inputs.publish/u);
  assert.match(gate.run, /git cat-file -e .*tools\/stablePlatformRelease.mts/u);
  assert.doesNotMatch(JSON.stringify(gate), /secrets\./u);
  assert.equal(doc.jobs.promote.steps[0].with.ref, '${{ inputs.commit }}');

  const publish = doc.jobs.promote.steps.find((step) => step.name === 'Публикация');
  const native = doc.jobs.promote.steps.find((step) => step.run?.includes('verifyGoReleaseEvidence.mts'));

  assert.ok(steps.indexOf(native.name) < steps.indexOf('Ключ сайта'));
  assert.equal(native.env.GRIGDESK_STABLE_PROOF_DIR, publish.env.GRIGDESK_STABLE_PROOF_DIR);
  assert.match(native.env.GRIGDESK_STABLE_PROOF_DIR, /stable-promotion-proof/u);
  assert.equal(publish.if, '${{ inputs.publish }}');
  assert.ok(workflow.includes('repos/${GITHUB_REPOSITORY}/actions/runs/'));
  assert.ok(workflow.includes('--artifact-id'));
});

test('PROMOTE-OLD-WORKFLOW-NEW-SHA: прежний argv останавливается до API', async (t) => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'promote-old-'));

  t.after(() => fs.rm(temporary, { recursive: true, force: true }));

  const run = path.join(temporary, 'run.json');
  const networkGuard = path.join(temporary, 'guard.mjs');
  const commit = 'c'.repeat(40);
  const id = 100;

  await fs.writeFile(run, JSON.stringify({
    id,
    repository: { full_name: 'example/grigdesk' },
    path: '.github/workflows/grigdesk-release.yml',
    head_sha: commit,
    conclusion: 'success',
  }));
  await fs.writeFile(networkGuard,
    "globalThis.fetch = async () => { throw new Error('unexpected_fetch'); };");
  await fs.writeFile(path.join(temporary, 'git'), '#!/bin/sh\n[ "$1" = cat-file ]\n', { mode: 0o700 });

  const result = spawnSync(process.execPath, [
    '--import', networkGuard, 'tools/promoteArtifact.mts', '--run', run,
    '--artifact-id', '1002', '--output', path.join(temporary, 'release-artifacts'),
  ], {
    cwd: repository,
    encoding: 'utf8',
    env: {
      PATH: temporary + ':/usr/bin:/bin',
      GITHUB_REPOSITORY: 'example/grigdesk',
      GRIGDESK_RELEASE_COMMIT: commit,
    },
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /stable_promotion_mode_required/u);
  assert.doesNotMatch(result.stderr, /unexpected_fetch/u);
});

test('PROMOTE-PROOF-ROUTE: inspect доступен, publish принимает только proof своего run', async (t) => {
  const { sha256 } = await import('../../shared/node/hash.ts');
  const { stableAssetNames, stablePlatforms } = await import('../../tools/stablePlatformRelease.mts');
  const yaml = await import('../../server/node_modules/yaml/dist/index.js');
  const workflow = yaml.parse(await fs.readFile(
    path.join(repository, '.github/workflows/grigdesk-promote.yml'), 'utf8'));
  const gate = workflow.jobs.promote.steps.find((step) => step.name === 'Допуск общего стабильного выпуска');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'promote-proof-'));

  t.after(() => fs.rm(temporary, { recursive: true, force: true }));

  const run = path.join(temporary, 'run.json');
  const guard = path.join(temporary, 'guard.mjs');
  const stage = path.join(temporary, 'stage');
  const commit = 'c'.repeat(40);
  const version = '0.3.1';
  const digest = 'd'.repeat(64);
  const names = stableAssetNames('linux-x64', version);

  await fs.mkdir(stage);
  await fs.writeFile(run, JSON.stringify({
    id: 100,
    run_attempt: 1,
    repository: { full_name: 'example/grigdesk' },
    path: '.github/workflows/grigdesk-release.yml',
    head_sha: commit,
    conclusion: 'success',
  }));
  await fs.writeFile(guard, `
    globalThis.fetch = async (address) => {
      const url = new URL(address);

      if (url.host !== 'api.github.com' || !url.pathname.includes('/runs/100/')) {
        throw new Error('unexpected_fixture_api');
      }

      if (url.pathname.endsWith('/artifacts')) {
        return Response.json({ artifacts: [
          { id: 1002, name: 'grigdesk-release-100' },
          { id: 1003, name: 'grigdesk-stable-proof-100-1', expired: false },
          { id: 1004, name: 'grigdesk-stable-proof-101-1', expired: false },
        ] });
      }

      if (url.pathname.endsWith('/attempts/1/jobs')) {
        return Response.json({ jobs: [{
          name: 'Подготовка всех стабильных загрузок',
          head_sha: ${JSON.stringify(commit)},
          status: 'completed',
          conclusion: 'success',
        }] });
      }

      throw new Error('unexpected_fixture_api');
    };
  `);
  await fs.writeFile(path.join(temporary, 'git'),
    '#!/bin/sh\n[ "$1" = cat-file ] && [ "${FIXTURE_MARKER:-yes}" = yes ]\n', { mode: 0o700 });
  await fs.writeFile(path.join(temporary, 'gh'), [
    '#!/bin/sh',
    'case "$2" in',
    '  */1002/zip) cat "$FIXTURE_DIR/build.zip" ;;',
    '  */1003/zip) cat "$FIXTURE_DIR/proof.zip" ;;',
    '  *) exit 1 ;;',
    'esac',
  ].join('\n'), { mode: 0o700 });

  const proofName = 'stable-assets-proof.json';
  const proof = {
    version,
    commit,
    runId: '100',
    channel: 'release',
    signatureValid: true,
    planDigest: 'e'.repeat(64),
    linuxManifestDigest: digest,
    linuxBuildArtifactId: '1002',
    assets: stablePlatforms.flatMap((target) => stableAssetNames(target, version)).map((name) => ({
      name,
      size: Buffer.byteLength(name),
      sha256: sha256(name),
    })),
  };

  for (const name of names) {
    await fs.writeFile(path.join(stage, name), name);
  }

  await fs.writeFile(path.join(stage, proofName), JSON.stringify(proof));

  for (const [file, files] of [['build.zip', names], ['proof.zip', [proofName]]]) {
    const archive = spawnSync('7z', ['a', '-tzip', path.join(temporary, file), ...files], { cwd: stage });

    assert.equal(archive.status, 0, String(archive.stderr));
  }

  const env = {
    PATH: temporary + ':' + process.env.PATH,
    GITHUB_REPOSITORY: 'example/grigdesk',
    GRIGDESK_RELEASE_COMMIT: commit,
    GRIGDESK_RELEASE_VERSION: version,
    GRIGDESK_RELEASE_EXPECTED_DIGEST: digest,
    GRIGDESK_RELEASE_CHANNEL: 'release',
    FIXTURE_DIR: temporary,
  };
  const proofOutput = path.join(temporary, 'stable-promotion-proof');

  // Каждая попытка имеет отдельный выход. Обе сетевые операции перехвачены.
  const promote = (label, extra, extraEnv = {}) => spawnSync(process.execPath, [
    '--import', guard, 'tools/promoteArtifact.mts', '--run', run, '--artifact-id', '1002',
    '--output', path.join(temporary, label), ...extra,
  ], {
    cwd: repository,
    encoding: 'utf8',
    env: { ...env, ...extraEnv },
  });
  const inspect = promote('inspect', ['--mode', 'inspect']);
  const historicalInspect = promote('historical', [], { FIXTURE_MARKER: 'no' });
  const dev = promote('dev', ['--mode', 'publish'], { GRIGDESK_RELEASE_CHANNEL: 'dev' });

  assert.equal(inspect.status, 0, inspect.stderr);
  assert.equal(historicalInspect.status, 0, historicalInspect.stderr);
  assert.equal(dev.status, 0, dev.stderr);

  const missing = promote('missing', ['--mode', 'publish']);
  const foreign = promote('foreign',
    ['--mode', 'publish', '--stable-proof-id', '1004', '--proof-output', proofOutput]);

  for (const failure of [missing, foreign]) {
    assert.notEqual(failure.status, 0);
    assert.match(failure.stderr, /stable_promotion_proof_invalid/u);
  }

  await assert.rejects(fs.stat(proofOutput), { code: 'ENOENT' });

  const publish = promote('publish',
    ['--mode', 'publish', '--stable-proof-id', '1003', '--proof-output', proofOutput]);

  assert.equal(publish.status, 0, publish.stderr);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(proofOutput, proofName))), proof);

  const gateEnv = {
    ...env,
    GITHUB_REF: 'refs/heads/main',
    RUNNER_TEMP: temporary,
    RELEASE_COMMIT: commit,
  };
  const current = spawnSync('/bin/bash', ['-e', '-c', gate.run], { env: gateEnv, encoding: 'utf8' });
  const historical = spawnSync('/bin/bash', ['-e', '-c', gate.run], {
    env: { ...gateEnv, FIXTURE_MARKER: 'no' },
    encoding: 'utf8',
  });

  assert.equal(current.status, 0, current.stderr);
  assert.notEqual(historical.status, 0);
  assert.match(historical.stderr, /stable_promotion_mode_required/u);
});

test('RW-STABLE-ALL: стабильный комплект зависит от проверок четырёх целей', async (t) => {
  const yaml = await import('../../server/node_modules/yaml/dist/index.js');
  const workflow = yaml.parse(await fs.readFile(
    path.join(repository, '.github/workflows/grigdesk-release.yml'), 'utf8'));
  const { jobs } = workflow;
  const stable = jobs.stable_assets;
  const nativeTargets = {
    linux_arm64_verify: ['linux-arm64', 'ubuntu-24.04-arm'],
    android_verify: ['android', 'ubuntu-24.04'],
    linux_arm64_rehearsal: ['linux-arm64', 'ubuntu-24.04-arm'],
    android_rehearsal: ['android', 'ubuntu-24.04'],
  };

  assert.ok(stable);
  assert.equal(stable.name, 'Подготовка всех стабильных загрузок');
  assert.deepEqual(stable.needs, ['plan', 'build', 'verify', ...Object.keys(nativeTargets)]);

  for (const name of stable.needs) {
    assert.ok(stable.if.includes(`needs.${name}.result == 'success'`));
  }

  assert.match(stable.if, /!cancelled\(\)/u);
  assert.doesNotMatch(JSON.stringify(stable), /secrets\.|release-publish/u);

  const downloads = stable.steps.filter((step) => step.with?.['artifact-ids']);
  const ids = downloads.map((step) => step.with['artifact-ids']);

  for (const expected of ['needs.plan.outputs.artifact_id', 'needs.build.outputs.artifact_id',
    'needs.verify.outputs.proof_artifact_id']) {
    assert.ok(ids.some((id) => id.includes(expected)));
  }

  for (const [name, [target, runner]] of Object.entries(nativeTargets)) {
    assert.equal(jobs[name].with.target, target);
    assert.equal(jobs[name].with.runner, runner);
    assert.ok(stable.env.STABLE_NATIVE_ARTIFACTS.includes(`needs.${name}.outputs.artifact_id`));
    assert.ok(stable.env.STABLE_NATIVE_ARTIFACTS.includes(`needs.${name}.outputs.proof_sha256`));
  }

  assert.ok(ids.some((id) => id.includes("fromJSON(env.STABLE_NATIVE_ARTIFACTS)['linux-arm64'].id")));
  assert.ok(ids.some((id) => id.includes('fromJSON(env.STABLE_NATIVE_ARTIFACTS).android.id')));
  assert.match(jobs.build.if, /stable-all/u);
  assert.match(jobs.verify.if, /stable-all/u);

  const native = yaml.parse(await fs.readFile(
    path.join(repository, '.github/workflows/grigdesk-stable-native.yml'), 'utf8'));

  assert.deepEqual(native.jobs.verify.needs, ['build', 'sign_android', 'sign_test']);
  assert.doesNotMatch(JSON.stringify(native.jobs.verify), /secrets\./u);
  assert.match(JSON.stringify(native.jobs.build), /buildStableNative\.mts/u);
  assert.match(JSON.stringify(native.jobs.verify), /verifyStableNative\.mts/u);

  const buildDownload = native.jobs.verify.steps.find((step) => step.name === 'Готовый пакет по ID');
  const bundle = stable.steps.find((step) => step.id === 'assets');
  const proof = stable.steps.find((step) => step.id === 'proof');

  assert.equal(buildDownload.with['artifact-ids'], '${{ env.BUILD_ARTIFACT_ID }}');
  assert.match(native.jobs.verify.env.BUILD_ARTIFACT_ID, /linux-arm64.*needs.build.outputs.artifact_id/u);
  assert.match(native.jobs.verify.env.BUILD_ARTIFACT_ID, /needs.sign_android.outputs.artifact_id/u);
  assert.match(bundle.with.name, /'rehearsal' \|\| 'stable' \}\}-downloads-/u);
  assert.equal(proof.with.path, 'stable-downloads/stable-assets-proof.json');

  const selection = jobs.plan.steps.find((step) => step.id === 'accepted');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'stable-workflow-inputs-'));

  t.after(() => fs.rm(temporary, { recursive: true, force: true }));

  const runtime = native.jobs.verify.steps.find((step) => (step.run ?? '').includes('--runtime-only'));

  assert.match(runtime.run, /prepare-release-qt\.sh/u);
  assert.match(runtime.if, /linux-arm64/u);

  const adapterGate = native.jobs.build.steps.find((step) => step.name === 'Входы нативной платформы');
  const absent = spawnSync('/bin/bash', ['-e', '-c', adapterGate.run], {
    cwd: temporary,
    env: {
      STABLE_PLAN_ARTIFACT_ID: '42',
      STABLE_NATIVE_TARGET: 'linux-arm64',
    },
    encoding: 'utf8',
  });

  assert.equal(absent.status, 1);
  assert.match(absent.stdout, /stable_native_adapter_missing/u);

  const output = path.join(temporary, 'output');
  const env = {
    BUILD_LINUX: 'true',
    BUILD_LINUX_ARM64: 'true',
    BUILD_ANDROID: 'true',
    CHANNEL: 'release',
    GITHUB_OUTPUT: output,
  };
  const good = spawnSync('/bin/bash', ['-e', '-c', selection.run], { env, encoding: 'utf8' });

  assert.equal(good.status, 0, good.stderr);
  assert.equal(await fs.readFile(output, 'utf8'), 'platforms=stable-all\n');

  for (const change of [{ BUILD_ANDROID: 'false' }, { CHANNEL: 'dev' }]) {
    const bad = spawnSync('/bin/bash', ['-e', '-c', selection.run], {
      env: { ...env, ...change },
      encoding: 'utf8',
    });

    assert.equal(bad.status, 1);
  }
});

test('RW-NATIVE-KEYS: main передаёт только ключи своей цели, у репетиции нет секретов', async () => {
  const yaml = await import('../../server/node_modules/yaml/dist/index.js');
  const read = async (name) => yaml.parse(await fs.readFile(
    path.join(repository, `.github/workflows/grigdesk-${name}.yml`), 'utf8'));
  const { jobs } = await read('release');
  const native = await read('stable-native');
  const keys = {
    linux_arm64: ['RELEASE_SIGNING_KEY'],
    android: ['QT_KEYSTORE_BASE64', 'QT_STORE_PASSWORD', 'QT_KEY_PASSWORD'],
  };

  assert.deepEqual(Object.keys(native.on.workflow_call.secrets), Object.values(keys).flat());
  assert.equal(native.on.workflow_call.inputs.rehearsal.default, false);

  for (const [platform, expected] of Object.entries(keys)) {
    const release = jobs[platform + '_verify'];
    const testJob = jobs[platform + '_rehearsal'];

    assert.deepEqual(release.needs, ['plan', 'server', 'qt']);
    assert.ok(release.if.includes(
      "success() && inputs.channel == 'release' && github.ref == 'refs/heads/main'"));
    assert.equal(release.with.rehearsal, undefined);
    assert.deepEqual(Object.keys(release.secrets), expected);

    for (const key of expected) {
      assert.equal(release.secrets[key], '${{ secrets.' + key + ' }}');
      assert.equal(native.on.workflow_call.secrets[key].required, false);
    }

    assert.equal(testJob.needs, 'plan');
    assert.equal(testJob.if, platform === 'android'
      ? "inputs.android && (inputs.channel == 'rehearsal' || inputs.channel == 'dev')"
      : "inputs.channel == 'rehearsal' && inputs.linux-arm64");
    assert.equal(testJob.uses, release.uses);
    assert.deepEqual(testJob.with, { ...release.with, rehearsal: true });
    assert.doesNotMatch(JSON.stringify(testJob), /secrets|inherit/u);
  }
});

test('RW-APK: компиляция, подпись и приёмка Android разделены по раннерам и правам', async () => {
  const yaml = await import('../../server/node_modules/yaml/dist/index.js');
  const readWorkflow = async (name) => {
    const file = path.join(repository, `.github/workflows/grigdesk-${name}.yml`);

    return yaml.parse(await fs.readFile(file, 'utf8'));
  };
  const full = await readWorkflow('release');
  const native = await readWorkflow('stable-native');
  const { build, sign_android: sign, verify } = native.jobs;
  const pin = '${{ vars.QT_CERT_SHA256 }}';
  const linuxBuild = build.steps.find((step) => step.env?.RELEASE_SIGNING_KEY);
  const guard = verify.steps.find((step) => step.name === 'Допуск ID артефактов');

  assert.equal(native.env.QT_CERT_SHA256, pin);
  assert.equal(full.jobs.plan.steps.find((step) => step.id === 'stable_plan').env.QT_CERT_SHA256, pin);
  assert.ok(full.jobs.stable_assets.steps.some((step) => step.env?.QT_CERT_SHA256 === pin));
  assert.ok(build.steps.some((step) => step.run?.includes('runner.sh build stable')));
  assert.equal(linuxBuild.if, "inputs.target == 'linux-arm64' && !inputs.rehearsal && "
    + "github.ref == 'refs/heads/main'");
  assert.doesNotMatch(JSON.stringify(build), /secrets\.QT_|sign-ci/u);
  assert.equal(sign.needs, 'build');
  assert.equal(sign.environment, 'qt-android-signing');
  assert.match(sign.if, /inputs.target == 'android' && github.ref == 'refs\/heads\/main'/u);
  assert.deepEqual(sign.steps.flatMap((step) => step.with?.['artifact-ids'] ?? []), [
    '${{ inputs.plan_id }}',
    '${{ needs.build.outputs.artifact_id }}',
  ]);
  assert.ok(sign.steps.some((step) => step.run?.includes('androidNative.mts sign')
    && step.env.QT_KEYSTORE_BASE64 === '${{ secrets.QT_KEYSTORE_BASE64 }}'));
  assert.doesNotMatch(JSON.stringify(sign), /RELEASE_SIGNING_KEY|buildStableNative|contents: write/u);
  assert.match(verify.if, /inputs.target == 'android' && needs.sign_android.result == 'success'/u);
  assert.match(verify.if, /inputs.target == 'linux-arm64' && needs.sign_android.result == 'skipped'/u);
  assert.doesNotMatch(JSON.stringify(verify), /secrets\.|sign-ci|QT_KEYSTORE_BASE64/u);

  for (const [id, expected] of [['', 1], ['42', 1], ['43', 1], ['44', 0]]) {
    const result = spawnSync('/bin/bash', ['-e', '-c', guard.run], {
      env: {
        STABLE_NATIVE_TARGET: 'android',
        STABLE_PLAN_ARTIFACT_ID: '42',
        ORIGINAL_ID: '43',
        BUILD_ARTIFACT_ID: id,
      },
    });

    assert.equal(result.status, expected);
  }
});
