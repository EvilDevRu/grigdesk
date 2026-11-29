import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { executableIdentity } from '../../server/src/lib/providerInstall/executableIdentity.ts';
import { readDarwinGoRunnerBinding } from '../../server/src/lib/factoryDarwinRunnerState.ts';
import { inspectDarwinSession } from '../../server/src/lib/factoryDarwinSessions.ts';
import { readDarwinProcessIdentity, type DarwinProcessIdentity } from '../../shared/node/processIdentity.ts';
import { decodeStageRunnerOptions } from '../../shared/pipeline/stageRunnerSettings.ts';
import { awaitAcceptance, type platformFixture } from './platformReleaseAcceptance.mts';
import { writeFactoryLedger } from './factoryLedgerFixture.mjs';
import { installLaunchCheckBarrier, installLaunchFsyncFault } from './macosFactoryLaunchFault.mts';
import type { macosRuntimePinFixture } from './macosRuntimePinFixture.mts';

const execute = promisify(execFile);

type Fixture = Awaited<ReturnType<typeof macosRuntimePinFixture>>;
type Installed = Awaited<ReturnType<typeof platformFixture>>;

interface ReaderEntry {
  mode: string;
  child: { pid: number } | null;
  sessionId: number;
}

/**
 * Убирает ровно один физический executable только на одноразовом verify runner.
 * При восстановлении сверяет inode и не подменяет неожиданно появившийся файл.
 */
async function withMissingFlock<T>(run: () => Promise<T>): Promise<T> {
  assert.equal(process.env.GRIGDESK_ACCEPTANCE_DISPOSABLE_MAC, '1',
    'mac_engine_tool_fault_requires_hosted_verify');

  const target = await fs.realpath('/opt/homebrew/opt/flock/bin/flock');

  assert.match(target, /^\/opt\/homebrew\/Cellar\/flock\/[\w.+-]+\/bin\/flock$/u);

  const before = await fs.lstat(target, { bigint: true });

  assert.ok(before.isFile() && before.uid === BigInt(process.getuid!()) && before.nlink === 1n);

  const directory = await fs.mkdtemp(path.join(path.dirname(target), '.grigdesk-flock-'));
  const parked = path.join(directory, 'flock');

  try {
    await fs.rename(target, parked);

    try {
      return await run();
    } finally {
      const retained = await fs.lstat(parked, { bigint: true });

      assert.equal(retained.dev, before.dev);
      assert.equal(retained.ino, before.ino);
      await fs.link(parked, target);
      await fs.unlink(parked);
    }
  } finally {
    await fs.rmdir(directory);
  }
}

/**
 * Проверяет один и тот же typed error после короткого и detached preflight.
 * Ответ содержит только закрытое имя недоступного инструмента.
 */
function assertFlockRefusal(result: { status: number; body: Record<string, unknown> }, status = 409) {
  assert.equal(result.status, status, JSON.stringify(result.body));
  assert.equal(result.body.error, 'macos_engine_dependency_missing');
  assert.equal(result.body.tool, 'flock');
  assert.doesNotMatch(JSON.stringify(result.body), /\/opt\/homebrew\//u);
}

/**
 * Короткий engine check завершает свои проверки с доступным flock. Утилита
 * пропадает между его ответом и подготовкой первого detached запуска той же задачи.
 */
async function verifyDetachedToolRefusal(box: Installed, fixture: Fixture,
  launchUrl: string, input: Record<string, unknown>, catalogHash: string) {
  const directory = path.dirname(fixture.workspace);
  const reached = path.join(directory, 'launch-check-complete');
  const release = path.join(directory, 'launch-check-release');
  const args = [fixture.runtime.engineBin, 'check', '--profile', fixture.identity.profile,
    '--route', 'debug', '--expected-catalog-hash', catalogHash, '--routes-dir', fixture.routes];

  await installLaunchCheckBarrier(box, fixture.runtime.node, args, reached, release);

  const operation = box.api(launchUrl, input, 60_000)
    .then((result) => ({ result }), (error: unknown) => ({ error }));

  try {
    await awaitAcceptance(() => fs.lstat(reached), 'mac_engine_short_check_barrier_missing', 15_000);

    await withMissingFlock(async () => {
      await fs.writeFile(release, '', { flag: 'wx', mode: 0o600 });

      const observed = await operation;

      if ('error' in observed) {
        throw observed.error;
      }

      assertFlockRefusal(observed.result, 500);
    });
  } finally {
    await fs.writeFile(release, '', { mode: 0o600 });
    await operation;
  }
}

/**
 * Использует progress и result из установленного runtime. Они читают один и
 * тот же FD, проверяют полномочия запуска и отклоняют позднюю запись.
 */
export async function verifyPackagedEngineStatusChannel(fixture: Fixture) {
  const { task, attempt, stateRoot } = fixture.identity;
  const stage = 'INSTRUMENT';
  const run = 'release-native';
  const token = path.join(path.dirname(fixture.workspace), 'engine-status-token');
  const projection = path.join(stateRoot, `t${task}.pipeline`);
  const capability = writeFactoryLedger(fixture.env.HOME!, 'begin-run', {
    task,
    attempt,
    stage,
    run,
  });

  assert.equal(typeof capability, 'string');
  await fs.writeFile(token, capability + '\n', { flag: 'wx', mode: 0o600 });

  const fd = await fs.open(token, 'r');
  const identity = ['--task', task, '--stage', stage, '--run-id', run, '--epoch', '1'];
  const env = {
    ...fixture.env,
    FACTORY_RUN_TASK: task,
    FACTORY_RUN_STAGE: stage,
    FACTORY_RUN_ID: run,
    FACTORY_RUN_EPOCH: '1',
    FACTORY_RUN_ATTEMPT: attempt,
    FACTORY_STATUS_FD: '3',
  };
  const call = (verb: string, descriptor: number | 'ignore', ...args: string[]) =>
    spawnSync(fixture.runtime.engineBin, [verb, ...identity, ...args], {
      cwd: fixture.workspace,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe', descriptor],
      timeout: 30_000,
    });

  try {
    const missing = call('stage-progress', 'ignore', 'SIZE', 'M');
    const progress = call('stage-progress', fd.fd, 'SIZE', 'M');
    const result = call('stage-result', fd.fd, 'done', 'packaged status FD');
    const late = call('stage-progress', fd.fd, 'SIZE', 'L');

    assert.equal(missing.status, 74, missing.stderr);
    assert.equal(progress.status, 0, progress.stderr);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(late.status, 75, late.stderr);
    assert.equal(await fd.readFile('utf8'), capability + '\n');
  } finally {
    await fd.close();
  }

  assert.match(await fs.readFile(projection, 'utf8'), /^INSTRUMENT=done$/mu);
  assert.match(await fs.readFile(projection, 'utf8'), /^SIZE=M$/mu);
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/**
 * Bundled reader запускает абсолютный fixture CLI с теми же аргументами, что Go runner.
 * Смена executable отклоняется до запуска новой копии.
 */
export async function verifyPackagedEngineExternalLease(fixture: Fixture) {
  const directory = path.dirname(fixture.workspace);
  const executable = path.join(directory, 'fixture tool');
  const leaseDirectory = path.join(directory, 'leases');
  const providerId = 'codex';
  const records = path.join(leaseDirectory, sha256(providerId), 'records.json');
  const marker = path.join(directory, 'external-cli.pid');
  const release = path.join(directory, 'external-cli.release');
  const helper = path.join(fixture.runtime.runtimeRoot, 'server/runtime/helpers/external-cli-lease.mjs');

  await fs.writeFile(executable, [
    '#!/bin/bash',
    'set -eu',
    'printf "%s\\n" "$$" >"$1"',
    'while [[ ! -f "$2" ]] && (( SECONDS < 45 )); do /bin/sleep 0.1; done',
    '[[ -f "$2" ]]',
    'printf "%s\\n" "fixture-external-complete"',
    '',
  ].join('\n'), { flag: 'wx', mode: 0o700 });

  const identity = await executableIdentity(executable);
  const argv = [helper, '--identity', identity, '--lease-dir', leaseDirectory,
    '--provider', providerId, '--resource', sha256(executable), '--', executable, marker, release];
  const run = () => execute(fixture.runtime.node, argv, {
    cwd: fixture.workspace,
    env: fixture.env,
    timeout: 55_000,
  });
  const execution = run().then((result) => ({ result }), (error: unknown) => ({ error }));

  try {
    const pid = await awaitAcceptance(async () => Number((await fs.readFile(marker, 'utf8')).trim()) || null,
      'mac_engine_external_pid_missing', 15_000);
    const current = JSON.parse(await fs.readFile(records, 'utf8'));

    assert.equal(current.length, 1);
    assert.equal(current[0].mode, 'reader');
    assert.equal(current[0].phase, 'active');
    assert.equal(current[0].child.pid, pid);
    assert.equal(current[0].sessionId, pid);
  } finally {
    await fs.writeFile(release, '', { flag: 'wx', mode: 0o600 });

    const exited = await execution;

    if ('error' in exited) {
      throw exited.error;
    }

    assert.equal(exited.result.stdout.trim(), 'fixture-external-complete');
  }

  assert.deepEqual(JSON.parse(await fs.readFile(records, 'utf8')), []);
  await fs.unlink(marker);
  await fs.appendFile(executable, '# identity changed\n');
  await assert.rejects(run(), { code: 1, stderr: /^\s*code: 'installation_changed'$/mu });
  await assert.rejects(fs.lstat(marker), { code: 'ENOENT' });
  assert.deepEqual(JSON.parse(await fs.readFile(records, 'utf8')), []);
}

/** Проверяет собранный нормализатор Go-раннера с удержанным inode и каталогом. */
export async function verifyPackagedEngineUsage(fixture: Fixture) {
  const directory = path.join(path.dirname(fixture.workspace), 'usage-run');
  const eventPath = path.join(directory, 'events.jsonl');
  const script = path.join(fixture.runtime.runtimeRoot, 'server/runtime/helpers/factory-run-usage.mjs');
  const runId = 'fixture-run';
  const { task, attempt } = fixture.identity;
  const suffix = '0'.repeat(32);

  await fs.mkdir(directory, { mode: 0o700 });
  const raw = [
    '{"type":"thread.started","thread_id":"fixture-thread"}',
    '{"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":60,'
      + '"cache_write_input_tokens":0,"output_tokens":10,"reasoning_output_tokens":3}}',
    '',
  ].join('\n');

  await fs.writeFile(eventPath, raw, { flag: 'wx', mode: 0o600 });
  const events = await fs.open(eventPath, 'r+');
  const dir = await fs.open(directory, 'r');

  try {
    const context = {
      identity: {
        taskId: `t${task}`, attemptId: attempt, nodeVisitId: `nv_${suffix}`,
        nodeExecutionId: `ne_${suffix}`, dispatchId: `d_${suffix}`, runId, epoch: 1,
      },
      provider: 'codex', model: 'gpt-5.4-sol', directory,
      startedAt: '2026-08-19T10:00:00.000Z', finishedAt: '2026-08-19T10:05:00.000Z',
      processComplete: true, startedEventHash: 'a'.repeat(64),
    };
    const normalize = () => spawnSync(fixture.runtime.node, [script, JSON.stringify(context)], {
      cwd: directory, env: fixture.env, encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe', events.fd, dir.fd], timeout: 20_000,
    });
    const first = normalize();

    assert.equal(first.status, 0, first.stderr);
    const measured = JSON.parse(first.stdout);

    assert.equal(measured.runId, runId);
    assert.equal(measured.observedProviderScope, 'fixture-thread');
    assert.equal(measured.completeness, 'complete');
    assert.equal(measured.tokenSummary.uncachedInput, '40');
    assert.equal(measured.sourceFingerprint.sha256, sha256(raw));
    assert.equal(normalize().stdout, first.stdout);
    await fs.rename(eventPath, `${eventPath}.retained`);

    const missing = normalize();

    assert.equal(missing.status, 78);
    assert.match(missing.stderr, /FACTORY_USAGE_ERROR=eventsPathMissing/u);
    await fs.writeFile(eventPath, 'replacement stays unchanged\n', { flag: 'wx', mode: 0o600 });

    const replaced = normalize();

    assert.equal(replaced.status, 78);
    assert.match(replaced.stderr, /FACTORY_USAGE_ERROR=eventsIdentityMismatch/u);
    assert.equal(replaced.stdout, '');
    assert.equal(await fs.readFile(eventPath, 'utf8'), 'replacement stays unchanged\n');
    assert.equal(await fs.readFile(`${eventPath}.retained`, 'utf8'), raw);
  } finally {
    await Promise.all([dir.close(), events.close()]);
  }
}

/**
 * Создаёт подготовленный worktree для новой задачи. HTTP launch и Stop сами
 * ведут попытку, scope изменений, процесс и поколение runtime.
 */
export async function verifyPackagedHttpEngineStop(box: Installed, fixture: Fixture) {
  const task = '77';
  const baseline = 'baseline from fixture\n';
  const { repository, workspace } = fixture;
  const file = path.join(workspace, 'scope.txt');
  const status = path.join(fixture.identity.stateRoot, `t${task}.pipeline`);
  const fixtureRoot = path.dirname(workspace);
  const configRoot = path.join(fixtureRoot, 'config');
  const prefix = path.join(fixtureRoot, 'cli');
  const binDir = path.join(prefix, 'bin');
  const packages = path.join(prefix, 'lib/node_modules');
  const codex = path.join(packages, '@openai/codex/bin/codex');
  const claude = path.join(packages, '@anthropic-ai/claude-code/bin/claude');
  const modelProbe = path.join(fixtureRoot, 'codex-model-list.mjs');
  const model = 'gpt-5.4-sol';
  const finish = path.join(fixtureRoot, 'finish-stage');
  const stand = path.join(fixtureRoot, 'stand-ready');

  assert.match(fixtureRoot, /^\/[\w./-]+$/u);
  assert.match(file, /^\/[\w./-]+$/u);

  const git = (...args: string[]) => execute('/usr/bin/git', args, {
    cwd: repository,
    env: box.env,
    timeout: 30_000,
  });

  await git('init', '--quiet', '--initial-branch=base', '--template=');
  await fs.writeFile(path.join(repository, 'scope.txt'), baseline, { flag: 'wx', mode: 0o600 });
  await git('add', 'scope.txt');
  await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--quiet', '-m', 'baseline');
  await fs.rmdir(workspace);
  await git('worktree', 'add', '--quiet', '-b', 'fixture', workspace);

  const { stdout: indexPath } = await git('-C', workspace,
    'rev-parse', '--path-format=absolute', '--git-path', 'index');
  const baselineIndex = await fs.readFile(indexPath.trim());

  await fs.writeFile(path.join(fixture.identity.stateRoot, `t${task}.env`), [
    `TASK=${task}`, 'SB_K=0', 'FE_PORT=', 'API_PORT=', 'WORKSPACE_MODE=isolated', 'STAND_OWNERSHIP=task',
    'SOURCE_BRANCH=fixture', 'REPO_COUNT=1', 'REPO_0_NAME=fixture', `REPO_0_SOURCE=${repository}`,
    `REPO_0_WT=${workspace}`, 'REPO_0_BRANCH=fixture', '',
  ].join('\n'), { flag: 'wx', mode: 0o600 });
  await fs.writeFile(modelProbe, [
    "import { createInterface } from 'node:readline';",
    'for await (const line of createInterface({ input: process.stdin })) {',
    '  const { id, method } = JSON.parse(line);',
    "  if (method === 'initialized') continue;",
    "  if (method === 'initialize') console.log(JSON.stringify({ id, result: {} }));",
    "  else if (method === 'model/list') console.log(JSON.stringify({ id, result: { data: [{",
    `    id: '${model}', model: '${model}', displayName: 'Fixture Sol', isDefault: true,`,
    "    defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }],",
    '  }], nextCursor: null } }));',
    '  else process.exit(4);',
    '}',
    '',
  ].join('\n'), { flag: 'wx', mode: 0o600 });

  const profile = path.join(fixture.identity.profileRoot, fixture.identity.profile);

  await fs.appendFile(path.join(profile, 'runners.env'), 'PROJECT_RUNNER_FAILOVER=claude\n');
  await fs.appendFile(path.join(profile, 'profile.sh'), [
    'profile_stand_alive() {',
    `  if [[ "\${1:-}" == '${task}' ]]; then printf '%s\\n' "$1" > '${stand}'; fi`,
    '  return 0',
    '}',
    '',
  ].join('\n'));

  await fs.mkdir(binDir, { recursive: true, mode: 0o700 });

  for (const [binary, name, version, output] of [
    [codex, '@openai/codex', '0.166.0', 'codex-cli 0.166.0'],
    [claude, '@anthropic-ai/claude-code', '2.1.220', '2.1.220 (Claude Code)'],
  ] as const) {
    const invocation = binary === codex ? 'exec' : '-p';
    const command = path.basename(binary);
    const rows = binary === codex ? [
      { type: 'thread.started', thread_id: 'fixture-codex' },
      { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 60, cache_write_input_tokens: 0,
        output_tokens: 10, reasoning_output_tokens: 3 } },
    ] : [
      { type: 'system', subtype: 'init', session_id: 'fixture-claude', claude_code_version: '2.1.220' },
      { type: 'result', subtype: 'success', session_id: 'fixture-claude', modelUsage: {
        'claude-opus-4-6': { inputTokens: 40, outputTokens: 10, cacheReadInputTokens: 60,
          cacheCreationInputTokens: 0, costUSD: 0, provider: 'firstParty' },
      } },
    ];

    await fs.mkdir(path.dirname(binary), { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(packages, name, 'package.json'), JSON.stringify({
      name, version, bin: { [command]: `bin/${command}` },
    }), { flag: 'wx', mode: 0o600 });

    await fs.writeFile(binary, [
      '#!/bin/bash',
      'set -eu',
      `if [[ "\${1:-}" == --version ]]; then printf '%s\\n' '${output}'; exit 0; fi`,
      ...(binary === codex ? [
        `if [[ "\${1:-}" == app-server ]]; then exec '${fixture.runtime.node}' '${modelProbe}'; fi`,
        'if [[ "\${1:-}" == features && "\${2:-}" == list ]]; then exit 0; fi',
      ] : [
        '# {id:"claude-opus-4-6",family:"opus",display_name:"Fixture Opus",context:{window:200000},'
          + 'max_output_tokens:{default:64000,upper:128000},capabilities:["effort"]}',
        'if [[ "${1:-}" == --help ]]; then printf "%s\\n" "  --effort <level> Effort (low, medium)"; exit 0; fi',
      ]),
      `[[ "\${1:-}" == '${invocation}' ]] || exit 4`,
      ...(binary === codex ? ['/bin/cat >/dev/null'] : []),
      'args=(--task "$FACTORY_RUN_TASK" --stage "$FACTORY_RUN_STAGE"',
      '      --run-id "$FACTORY_RUN_ID" --epoch "$FACTORY_RUN_EPOCH")',
      'if [[ "$FACTORY_RUN_STAGE" == SCOUT ]]; then',
      '  exec "$FACTORY_STATUS_BIN" stage-result "${args[@]}" done "fixture scout"',
      'fi',
      '[[ "$FACTORY_RUN_STAGE" == INSTRUMENT ]] || exit 4',
      '"$FACTORY_STATUS_BIN" stage-progress "${args[@]}" SIZE M',
      `printf 'write from fixture tool\\n' > '${file}'`,
      `printf '%s\\n' "$$" > '${binary}.started'`,
      `while [[ ! -f '${finish}' ]] && (( SECONDS < 120 )); do /bin/sleep 0.1; done`,
      `[[ -f '${finish}' ]] || exit 4`,
      `printf '%s\\n' ${rows.map((row) => `'${JSON.stringify(row)}'`).join(' ')}`,
      '"$FACTORY_STATUS_BIN" stage-progress "${args[@]}" SIZE L',
      '"$FACTORY_STATUS_BIN" stage-result "${args[@]}" done "fixture result"',
      '',
    ].join('\n'), { flag: 'wx', mode: 0o700 });
    await fs.symlink(binary, path.join(binDir, command));
  }

  // macOS path_helper наполняет PATH при login. Обе формы Bash должны видеть
  // одну копию тестовых CLI и одну копию Node.
  const shellEnvironment = `export PATH="${binDir}:${path.dirname(fixture.runtime.node)}:/usr/bin:/bin"\n`;

  for (const rc of ['.bashrc', '.bash_profile']) {
    await fs.writeFile(path.join(box.env.HOME!, rc), shellEnvironment, { flag: 'wx', mode: 0o600 });
  }

  await fs.mkdir(configRoot, { mode: 0o700 });
  await fs.appendFile(path.join(box.dataHome, '.env'), [
    '',
    'SHELL=/bin/bash',
    `GRIGDESK_CODEX_BIN=${codex}`,
    `GRIGDESK_CLAUDE_BIN=${claude}`,
    `FACTORY_CONFIG_ROOT=${configRoot}`,
    '',
  ].join('\n'));
  await box.ctl(['server', 'start', '--wait']);

  const catalogUrl = `/api/routes/${fixture.identity.profile}`;
  const currentCatalog = await box.api(`${catalogUrl}/current`);

  assert.equal(currentCatalog.status, 200, JSON.stringify(currentCatalog.body));

  const catalogHash = currentCatalog.body.catalogHash;
  const publishedCatalog = await box.api(`${catalogUrl}/catalog/${catalogHash}`);

  assert.equal(publishedCatalog.status, 200, JSON.stringify(publishedCatalog.body));

  const { catalog, bootstrap, prompts } = publishedCatalog.body;
  const replay = await box.api(`${catalogUrl}/catalog`, {
    catalog,
    bootstrap,
    prompts,
    expectedCatalogHash: catalogHash,
  });

  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.catalogHash, catalogHash);
  assert.equal(replay.body.currentChanged, false);

  const owner = (await box.api('/api/system/runtime-identity')).body;
  let provider: DarwinProcessIdentity | undefined;
  let attempt = '';

  /**
   * Сверяет PID внешней CLI и её ведущий процесс с Go-привязкой текущей эпохи.
   */
  async function currentProvider(binary = codex) {
    const marker = await fs.readFile(`${binary}.started`, 'utf8').catch((error) => {
      if (error.code === 'ENOENT') {
        return '';
      }

      throw error;
    });
    const pid = Number(marker.trim());

    if (!pid) {
      return null;
    }

    const [observed, binding] = await Promise.all([
      readDarwinProcessIdentity(pid), readDarwinGoRunnerBinding(fixture.identity.controlRoot, task),
    ]);

    if (observed.state !== 'alive' || !binding || observed.identity.sid !== binding.sid
      || observed.identity.pgid !== binding.pgid || observed.identity.ppid !== binding.pid) {
      return null;
    }

    const leader = await readDarwinProcessIdentity(binding.pid);

    return leader.state === 'alive' && leader.identity.starttime === binding.starttime
      ? { tool: observed.identity, leader: leader.identity, runId: binding.runId, provider: binding.runner } : null;
  }

  try {
    const launchUrl = `/api/tasks/${task}/launch`;
    const input = {
      profile: fixture.identity.profile,
      route: 'debug',
      title: 'Проверочный запуск установленного движка',
      description: 'Внешняя CLI изменяет ровно один файл и ждёт Stop.',
      sourceUrl: 'https://fixture.invalid/task/77',
      instrumentationFiles: ['fixture:scope.txt'],
      diagnosisKind: 'performance',
      diagnosisSignal: 'Проверка штатной остановки.',
    };

    await withMissingFlock(async () => {
      assertFlockRefusal(await box.api(launchUrl, input, 30_000));
      await assert.rejects(fs.lstat(status), { code: 'ENOENT' });
      await assert.rejects(fs.lstat(`${codex}.started`), { code: 'ENOENT' });
    });

    await verifyDetachedToolRefusal(box, fixture, launchUrl, input, catalogHash);
    await assert.rejects(fs.lstat(status), { code: 'ENOENT' });
    await assert.rejects(fs.lstat(`${codex}.started`), { code: 'ENOENT' });

    const witness = path.join(fixtureRoot, 'launch-fsync.json');
    await installLaunchFsyncFault(box, fixture.identity.controlRoot, fixture.runtime.node, task, witness);

    const denied = await box.api(launchUrl, input, 60_000);

    assert.equal(denied.status, 500, JSON.stringify(denied.body));
    assert.equal(denied.body.outcome, 'invalid');
    assert.match(denied.body.message, /до выдачи разрешения/u);

    const failed = JSON.parse(await fs.readFile(witness, 'utf8'));

    assert.equal(failed.task, task);
    assert.equal(failed.phase, 'registered');
    assert.equal(failed.owner.pid, owner.pid);
    assert.match(failed.launchId, /^[a-f0-9-]{36}$/u);
    assert.equal((await inspectDarwinSession(failed.process, undefined, [], true)).state, 'dead');
    await assert.rejects(fs.lstat(stand), { code: 'ENOENT' });
    await assert.rejects(fs.lstat(`${codex}.started`), { code: 'ENOENT' });
    await assert.rejects(fs.lstat(status), { code: 'ENOENT' });
    await assert.rejects(fs.lstat(path.join(fixture.identity.controlRoot,
      'launch-processes', `t${task}.${failed.launchId}.json`)), { code: 'ENOENT' });
    assert.equal((await box.api('/api/system/runtime-identity')).body.instanceId, owner.instanceId);

    const launch = await box.api(launchUrl, input, 60_000);

    assert.equal(launch.status, 200, JSON.stringify(launch.body));
    assert.equal(launch.body.outcome, 'launched');
    assert.match(launch.body.attempt, /^a_[a-f0-9]{32}$/u);
    attempt = launch.body.attempt;

    const first = await awaitAcceptance(currentProvider, 'mac_engine_http_provider_not_started', 35_000);
    const fileName = path.join(box.dataHome, 'provider-cli-leases', sha256('codex'), 'records.json');

    provider = first.leader;
    await awaitAcceptance(async () => {
      const readers: ReaderEntry[] = JSON.parse(await fs.readFile(fileName, 'utf8'));

      return readers.some(({ mode, child, sessionId }) => mode === 'reader'
        && child?.pid === first.tool.pid && sessionId === first.leader.sid) || null;
    }, 'mac_engine_http_reader_lease_missing', 10_000);
    assert.equal(await fs.readFile(file, 'utf8'), 'write from fixture tool\n');
    await awaitAcceptance(async () => /^SIZE=M$/mu.test(await fs.readFile(status, 'utf8')) || null,
      'mac_engine_http_progress_missing', 10_000);

    const settings = `/api/tasks/${task}/runner/settings`;
    const query = new URLSearchParams({
      profile: fixture.identity.profile,
      attempt: launch.body.attempt,
      node: 'instrument',
      stage: 'INSTRUMENT',
    });
    const optionsUrl = `/api/tasks/${task}/runner/options?${query}`;
    const optionsResponse = await box.api(optionsUrl, undefined, 30_000);

    assert.equal(optionsResponse.status, 200, JSON.stringify(optionsResponse.body));

    const options = decodeStageRunnerOptions(optionsResponse.body);

    assert.ok(options.actual);
    assert.equal(options.actual.provider, 'codex');
    assert.ok(options.models.some((entry) => entry.id === model), JSON.stringify(options.models));

    const expectedRun = options.actual.run;
    const request = {
      identity: options.identity,
      expectedRevision: options.revision,
      expectedRun,
      catalogRevision: options.catalogRevision,
      requestId: randomUUID(),
      mode: 'restart',
      selection: options.selection,
    };
    const restart = await box.api(settings, request, 35_000);

    assert.equal(restart.status, 200, JSON.stringify(restart.body));

    const restarted = await awaitAcceptance(async () => {
      const child = await currentProvider();

      if (!child || child.leader.starttime === first.leader.starttime && child.leader.pid === first.leader.pid) {
        return null;
      }

      const response = await box.api(optionsUrl, undefined, 4000);

      if (response.status !== 200) {
        return null;
      }

      const active = decodeStageRunnerOptions(response.body);

      return active.actual && active.actual.run.epoch > expectedRun.epoch ? { active, child } : null;
    }, 'mac_engine_restart_run_not_confirmed', 35_000);

    provider = restarted.child.leader;
    assert.notEqual(restarted.active.actual?.run.id, expectedRun.id);
    assert.equal((await inspectDarwinSession(first.leader, undefined, [], true)).state, 'dead');

    const stale = await box.api(settings, {
      ...request,
      expectedRevision: restarted.active.revision,
      catalogRevision: restarted.active.catalogRevision,
      requestId: randomUUID(),
    }, 20_000);

    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.equal((await currentProvider())?.leader.starttime, provider.starttime);

    const switchUrl = `/api/tasks/${task}/runner/switch`;
    const selection = {
      stage: 'INSTRUMENT',
      target: 'claude',
    };

    await withMissingFlock(async () => {
      assertFlockRefusal(await box.api(switchUrl, selection, 30_000));
      assert.equal((await currentProvider())?.leader.starttime, restarted.child.leader.starttime);
      await assert.rejects(fs.lstat(`${claude}.started`), { code: 'ENOENT' });
    });

    const switched = await box.api(switchUrl, selection, 35_000);

    assert.equal(switched.status, 200, JSON.stringify(switched.body));

    const switchedProvider = await awaitAcceptance(() => currentProvider(claude),
      'mac_engine_switch_provider_not_started', 35_000);

    assert.equal((await inspectDarwinSession(restarted.child.leader, undefined, [], true)).state, 'dead');
    provider = switchedProvider.leader;

    const afterSwitch = await box.api(optionsUrl, undefined, 30_000);

    assert.equal(afterSwitch.status, 200, JSON.stringify(afterSwitch.body));

    const selected = decodeStageRunnerOptions(afterSwitch.body);

    assert.equal(selected.actual?.provider, 'claude');
    assert.ok(selected.actual && restarted.active.actual
      && selected.actual.run.epoch > restarted.active.actual.run.epoch);
  } catch (error) {
    console.error('Первая ошибка сценария launch/restart/switch до очистки:', error);
    throw error;
  } finally {
    const stop = await box.api(`/api/tasks/${task}/stop`, {}, 55_000);

    if (stop.status === 409) {
      assert.equal(stop.body.error, 'release_task_cleanup_required');
    } else {
      assert.equal(stop.status, 200);
      assert.equal(stop.body.ok, true);
    }
  }

  assert.ok(provider);

  const liveProvider = provider;

  await awaitAcceptance(async () => {
    const proof = await inspectDarwinSession(liveProvider, undefined, [], true);

    return proof.state === 'dead' || null;
  }, 'mac_engine_http_session_not_drained', 15_000);

  const repeat = await box.api(`/api/tasks/${task}/stop`, {}, 55_000);

  assert.equal(repeat.status, 200, JSON.stringify(repeat.body));
  assert.equal(repeat.body.ok, true);
  assert.equal(await fs.readFile(file, 'utf8'), baseline);
  assert.deepEqual(await fs.readFile(indexPath.trim()), baselineIndex);
  assert.equal((await box.api('/api/system/runtime-identity')).body.instanceId, owner.instanceId);

  await fs.unlink(stand);
  await Promise.all([fs.unlink(`${codex}.started`), fs.unlink(`${claude}.started`)]);

  try {
    const resumeUrl = `/api/tasks/${task}/resume`;
    const input = {
      profile: fixture.identity.profile,
      attempt,
    };

    await withMissingFlock(async () => {
      const projection = await fs.readFile(status);

      assertFlockRefusal(await box.api(resumeUrl, input, 30_000));
      assert.deepEqual(await fs.readFile(status), projection);
      await assert.rejects(fs.lstat(stand), { code: 'ENOENT' });
    });

    const resumed = await box.api(resumeUrl, input, 55_000);

    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.outcome, 'launched');
    assert.equal(resumed.body.attempt, attempt);

    const child = await awaitAcceptance(async () => await currentProvider() ?? await currentProvider(claude),
      'mac_engine_resume_provider_not_started', 35_000);

    assert.equal(await fs.readFile(stand, 'utf8'), `${task}\n`);
    await fs.writeFile(finish, '', { flag: 'wx', mode: 0o600 });
    await awaitAcceptance(async () => {
      const projection = await fs.readFile(status, 'utf8');
      const session = await inspectDarwinSession(child.leader, undefined, [], true);

      return /^INSTRUMENT=done$/mu.test(projection) && /^SIZE=L$/mu.test(projection)
        && session.state === 'dead' || null;
    }, 'mac_engine_result_not_committed', 45_000);

    const lifecycle = path.join(fixture.identity.controlRoot, 'protocol-v2/tasks', `t${task}`,
      'attempts', attempt, 'lifecycle');
    const bytes = await fs.readFile(path.join(lifecycle, 'usage', `${child.runId}.json`), 'utf8');
    const document = JSON.parse(bytes);
    const segments = path.join(lifecycle, 'segments');
    const journal = await Promise.all((await fs.readdir(segments)).map((entry) =>
      fs.readFile(path.join(segments, entry), 'utf8')));
    const events = journal.flatMap((segment) => segment.trimEnd().split('\n').filter(Boolean)
      .map((line) => JSON.parse(line)));
    const receipt = events.findLast(({ kind, runId }) => kind === 'runner_usage_recorded' && runId === child.runId);
    const meta = await fs.readFile(path.join(fixture.identity.stateRoot, 'logs/runs', `t${task}`,
      'INSTRUMENT', child.runId, 'meta.env'), 'utf8');

    assert.equal(document.runId, child.runId);
    assert.equal(document.provider, child.provider);
    assert.equal(document.completeness, 'complete');
    assert.equal(document.tokenSummary.uncachedInput, '40');
    assert.equal(receipt?.details.documentSha256, sha256(bytes));
    assert.match(meta, /^USAGE_COMPLETE=1$/mu);
  } finally {
    const stopped = await box.api(`/api/tasks/${task}/stop`, {}, 55_000);

    assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
    assert.equal(stopped.body.ok, true);
  }
}
