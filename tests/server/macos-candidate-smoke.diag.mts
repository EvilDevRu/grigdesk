import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';

import { awaitAcceptance, execute, freeAcceptancePort, platformFixture } from '../helpers/platformReleaseAcceptance.mts';

test('Apple Silicon · signed server start, runtime identity and stop', async (t) => {
  const previous = process.env.TMPDIR;
  const parent = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'gd-acceptance-'));
  process.env.TMPDIR = parent;
  const box = await platformFixture(t, 'server');
  if (previous === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = previous;

  await box.install(process.env.GRIGDESK_DIAG_CANDIDATE_DIR!);
  console.log('Signed candidate installed');

  try {
    const result = await box.ctl(['server', 'start', '--wait', '--json']);
    const live = JSON.parse(result.stdout);
    const api = await box.api('/api/system/runtime-identity');

    assert.equal(live.running, true);
    assert.equal(api.status, 200);
    assert.equal(live.instanceId, api.body.instanceId);
    console.log('Running', { kind: live.kind, process: live.process, launcher: live.launcher });
    await box.ctl(['server', 'stop']);
    assert.equal(JSON.parse((await box.ctl(['server', 'status', '--json'])).stdout).running, false);
    console.log('Signed candidate stopped');
    t.after(() => fs.rmdir(parent));
  } catch (error) {
    const log = await fs.readFile(path.join(box.root, 'update/server.log'), 'utf8').catch(() => '');

    console.error('Startup diagnostic', log.split('\n').slice(-16).join('\n'));
    throw error;
  }
});

import {
  configureDecisionApi, holdRuntimePinTaskLock, macosRuntimePinFixture, prepareRuntime, seedRuntimePinGate, seedRuntimePinProfileChannel,
} from '../helpers/macosRuntimePinFixture.mts';
import {
  verifyPackagedEngineExternalLease, verifyPackagedEngineStatusChannel, verifyPackagedEngineUsage, verifyPackagedHttpEngineStop,
} from '../helpers/macosFactoryEngineAcceptance.mts';
import { verifyFactoryLaunchRecovery } from '../helpers/macosFactoryDrainAcceptance.mts';

test('Apple Silicon · installed server reads the seeded factory gate identity', async (t) => {
  await configureDarwinBuildProcessHelper();
  const box = await platformFixture(t, 'server');
  await box.install(process.env.GRIGDESK_DIAG_CANDIDATE_DIR!);
  const pointer = await box.state('current.json');
  const binary = path.join(box.root, pointer.server, 'bin/grigdesk-server');
  const { runtimeRoot, packageId } = await prepareRuntime(box, binary);
  const primedRoot = await fs.mkdtemp(path.join(box.homeRoot, 'gate-previous-instance-'));
  const primed = await macosRuntimePinFixture(primedRoot, runtimeRoot, packageId);
  await configureDecisionApi(box, primed);
  await box.ctl(['server', 'start', '--wait']);
  const firstInstance = (await box.api('/api/system/runtime-identity')).body.instanceId;
  const primedAnswer = await fs.readFile(primed.answer, 'utf8');
  const primedWrite = await box.api('/api/tasks/' + primed.identity.task + '/bootstrap-answer', {
    phase: 'bootstrap', node: 'scout', attempt: primed.identity.attempt, profile: primed.identity.profile,
    visitId: primed.visitId, stopHash: primed.stopHash, answer: primedAnswer,
  });
  assert.equal(primedWrite.status, 200, JSON.stringify(primedWrite.body));
  await box.ctl(['server', 'stop']);
  const directory = await fs.mkdtemp(path.join(box.homeRoot, 'gate-identity-'));
  const fixture = await macosRuntimePinFixture(directory, runtimeRoot, packageId, 'gate');
  const { expectedMobile } = await seedRuntimePinGate(fixture);
  await configureDecisionApi(box, fixture);
  await box.ctl(['server', 'start', '--wait']);

  const { task, attempt, profile, controlRoot } = fixture.identity;
  assert.notEqual((await box.api('/api/system/runtime-identity')).body.instanceId, firstInstance);
  const state = await box.api('/api/tasks/' + task + '/mobile-state');
  assert.equal(state.status, 200, JSON.stringify(state.body));
  console.log('Fixture identity', JSON.stringify({ expectedMobile, observed: state.body.identity }));
  assert.deepEqual(state.body.identity, expectedMobile);
  const lock = path.join(controlRoot, 'protocol-v2/orchestrators', 't' + task + '.lock');
  const release = await holdRuntimePinTaskLock(t, fixture, lock);

  try {
    const result = await box.api('/api/tasks/' + task + '/gate/GATE_PLAN/approve', {
      attempt, profile, expectedMobile,
    });
    assert.equal(result.status, 409, JSON.stringify(result.body));
    assert.equal(result.body.error, 'release_drain_busy', JSON.stringify(result.body));
  } finally {
    await release();
  }
});

for (const probe of ['status', 'external-lease', 'bootstrap'] as const) {
  test('Apple Silicon · packaged factory ' + probe, async (t) => {
    const box = await platformFixture(t, 'server');
    await box.install(process.env.GRIGDESK_DIAG_CANDIDATE_DIR!);
    const pointer = await box.state('current.json');
    const binary = path.join(box.root, pointer.server, 'bin/grigdesk-server');
    const { runtimeRoot, packageId } = await prepareRuntime(box, binary);
    const directory = await fs.mkdtemp(path.join(box.homeRoot, 'engine-' + probe + '-'));
    const fixture = await macosRuntimePinFixture(directory, runtimeRoot, packageId, 'gate');

    if (probe === 'status') {
      await seedRuntimePinGate(fixture);
      await verifyPackagedEngineStatusChannel(fixture);
    } else if (probe === 'external-lease') {
      await verifyPackagedEngineExternalLease(fixture);
    } else {
      await seedRuntimePinGate(fixture);
      await configureDecisionApi(box, fixture);
      await box.ctl(['server', 'start', '--wait']);
      await verifyFactoryLaunchRecovery(box, fixture, binary);
    }
  });
}

import { acceptanceInputs, evaluateWindow, verifyAcceptanceModes } from '../helpers/platformReleaseAcceptance.mts';
import { candidateKey } from '../../tools/platformCandidate.mts';
import { configureDarwinBuildProcessHelper } from '../../shared/node/processIdentity.ts';

test('Apple Silicon · installed desktop opens its own window', { timeout: 300_000 }, async (t) => {
  const box = await platformFixture(t, 'local');

  await box.install(process.env.GRIGDESK_DIAG_CANDIDATE_DIR!);
  await box.ctl(['server', 'start', '--wait']);

  const probe = await execute(process.execPath, ['--input-type=module', '--eval', `
    import { readDarwinProcessIdentity } from ${JSON.stringify(new URL('../../shared/node/processIdentity.ts', import.meta.url).href)};
    const owner = await readDarwinProcessIdentity(process.pid, process.argv[1]);
    console.log(owner.state);
  `, path.join(box.root, 'update/maintenance')]);

  assert.equal(probe.stdout.trim(), 'alive', 'Installed maintenance verifies an unconfigured client');

  try {
    const endpoint = await box.openWindow();
    const state = await evaluateWindow(endpoint, "fetch('/__shell/state').then(r => r.json()).then(x => ({ mode: x.profile?.kind, updates: Boolean(x.applicationUpdate) }))");

    assert.deepEqual(state, { mode: 'local', updates: true });
    const ownership = await evaluateWindow(endpoint, `fetch('/api/tasks?updateOwnership=1')
      .then(async (response) => {
        const snapshot = await response.json();
        return { status: response.status, complete: snapshot.complete, version: snapshot.daemonOwnershipVersion };
      })`);
    assert.deepEqual(ownership, { status: 200, complete: true, version: 1 });
    console.log('Desktop renderer is ready and ownership is verified', state);

    const windowKey = (await fs.readFile(path.join(box.dataHome, 'state/window-auth',
      'window-key-' + new URL(box.origin).port), 'utf8')).trim();
    const login = await fetch(box.origin + '/api/auth/window-session', {
      method: 'POST', headers: { 'x-grigdesk-window-key': windowKey },
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie')!.split(';', 1)[0]!;
    const forwarded = await fetch(box.origin + '/api/tasks?updateOwnership=1', {
      headers: { cookie, forwarded: 'for=192.0.2.42' },
    });
    assert.equal(forwarded.status, 403);
  } catch (error) {
    const file = path.join(box.homeRoot, 'window.log');
    const log = await fs.readFile(file, 'utf8').catch(() => '');

    console.error('Desktop diagnostic', log.split('\n').slice(-25).join('\n'));
    console.error(error);
    throw error;
  }
});

test('Apple Silicon · installed candidate verification modes', { timeout: 300_000 }, async (t) => {
  const directory = process.env.GRIGDESK_DIAG_CANDIDATE_DIR!;
  const publicKey = process.env.CANDIDATE_PUBLIC_KEY_B64!;
  const { fingerprint } = candidateKey(publicKey);
  const receipt = JSON.parse(await fs.readFile(path.join(directory, 'release-acceptance.json'), 'utf8'));

  Object.assign(process.env, {
    MACOS_CANDIDATE_DIR: directory,
    MACOS_PREVIOUS_DIR: directory,
    MACOS_COMMIT: process.env.GITHUB_SHA,
    MACOS_CANDIDATE_PUBLIC_KEY_B64: publicKey,
    MACOS_CANDIDATE_PUBLIC_KEY_FINGERPRINT: fingerprint,
    MACOS_EXPECTED_MANIFEST_DIGEST: receipt.manifestDigest,
    MACOS_PREVIOUS_MANIFEST_DIGEST: receipt.manifestDigest,
  });

  await configureDarwinBuildProcessHelper();

  try {
    const results = await verifyAcceptanceModes(t, acceptanceInputs('darwin'));

    assert.deepEqual(results.map(({ mode }) => mode), ['local', 'remote', 'server']);
  } catch (error) {
    console.error('Modes diagnostic', error);
    throw error;
  }
});

test('Apple Silicon · CLI pairing uses the local window key', { timeout: 300_000 }, async (t) => {
  const box = await platformFixture(t, 'server');
  const serverPort = await freeAcceptancePort();
  const address = '127.0.0.1:' + serverPort;

  await fs.appendFile(path.join(box.dataHome, '.env'),
    `GRIGDESK_CLIENT_LISTEN=${address}\nGRIGDESK_CLIENT_ADDRESS=${address}\n`);
  await box.install(process.env.GRIGDESK_DIAG_CANDIDATE_DIR!);
  await box.ctl(['server', 'start', '--wait']);
  await awaitAcceptance(async () => (await box.api('/api/auth/state')).body.configured || null,
    'window key was not published');
  const paired = JSON.parse((await box.ctl(['device', 'add', 'Anonymous fixture', '--json'])).stdout);
  assert.equal(typeof paired.text, 'string');
  assert.ok(paired.qr.rows.length > 0);
});

test('Apple Silicon · invalid install paths are rejected before any publication', async (t) => {
  const box = await platformFixture(t, 'remote');
  const directory = process.env.GRIGDESK_DIAG_CANDIDATE_DIR!;
  const program = path.join(box.homeRoot, 'Program');
  const alias = path.join(box.homeRoot, 'program');

  for (const [dataHome, root] of [
    [path.join(box.homeRoot, 'data space'), program],
    [box.home, program],
    [alias, program],
    [path.join(alias, 'data'), program],
    [alias, path.join(program, 'nested')],
  ] as const) {
    await assert.rejects(box.install(directory, { dataHome, root }),
      (error: unknown) => /installation_input_invalid|absolut|абсолютн|Invalid argument/iu
        .test(String((error as { stderr?: string })?.stderr ?? error)));
    await assert.rejects(fs.lstat(root + '.installing.json'), { code: 'ENOENT' });
    await assert.rejects(fs.lstat(path.join(root, 'current.json')), { code: 'ENOENT' });
  }
});


test('Apple Silicon · installed desktop pairs to a remote server over TLS', { timeout: 300_000 }, async (t) => {
  const remote = await platformFixture(t, 'remote');
  const server = await platformFixture(t, 'server');
  const address = '127.0.0.1:' + await freeAcceptancePort();
  const { selfSignedCertificate } = await import('../../shared/node/selfSignedCert.ts');

  await fs.appendFile(path.join(server.dataHome, '.env'),
    `GRIGDESK_CLIENT_LISTEN=${address}\nGRIGDESK_CLIENT_ADDRESS=${address}\n`);
  await server.install(process.env.GRIGDESK_DIAG_CANDIDATE_DIR!);
  await server.ctl(['server', 'start', '--wait']);
  const invitation = JSON.parse((await server.ctl(['device', 'add', 'Smoke fixture', '--json'])).stdout).text;
  const { connect } = await import('node:tls');
  const identity = selfSignedCertificate('Synthetic Node TLS control');
  await new Promise<void>((resolve, reject) => {
    const tls = connect({ host: '127.0.0.1', port: Number(address.split(':')[1]), rejectUnauthorized: false, ...identity,
      minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' });
    tls.once('secureConnect', () => { tls.destroy(); resolve(); });
    tls.once('error', reject);
    tls.setTimeout(2500, () => tls.destroy(new Error('test server TLS not ready')));
  });

  await remote.install(process.env.GRIGDESK_DIAG_CANDIDATE_DIR!);
  const endpoint = await remote.openWindow();
  const result = await evaluateWindow(endpoint, `fetch('/__shell/profiles', {
    method: 'POST', headers: {'Content-Type':'application/json'},
    body: JSON.stringify({pairing: ${JSON.stringify(invitation)}}),
  }).then(async (response) => {
    const body = await response.json();
    return { status: response.status, message: String(body.message ?? '').slice(0, 200) };
  })`);

  if ((result as { status?: number } | undefined)?.status !== 200) {
    const log = await fs.readFile(path.join(remote.homeRoot, 'window.log'), 'utf8');
    console.error(log.split('\n').filter((line) => line.includes('[night tls]')).join('\n'));
  }
  assert.deepEqual(result, { status: 200, message: '' });
  const paired = await remote.windowEndpoint();
  const state = await awaitAcceptance(async () => {
    const response = await evaluateWindow(paired,
      "fetch('/__shell/state').then(r => r.json()).then(({status, serverApi}) => ({status, serverApi}))");
    return (response as { status?: string })?.status === 'online' ? response : null;
  }, 'mac_remote_online_after_navigation_missing', 20000);
  console.log('Remote window retained after pairing', JSON.stringify(state));

});

test('Apple Silicon · installed pipeline HTTP lifecycle in Go', { timeout: 360_000 }, async (t) => {
  await configureDarwinBuildProcessHelper();
  const box = await platformFixture(t, 'server');
  await box.install(process.env.GRIGDESK_DIAG_CANDIDATE_DIR!);
  const pointer = await box.state('current.json');
  const binary = path.join(box.root, pointer.server, 'bin/grigdesk-server');
  const { runtimeRoot, packageId } = await prepareRuntime(box, binary);
  const directory = await fs.mkdtemp(path.join(box.homeRoot, 'engine-http-'));
  const fixture = await macosRuntimePinFixture(directory, runtimeRoot, packageId, 'gate');
  await seedRuntimePinGate(fixture);
  await configureDecisionApi(box, fixture);
  try {
    await verifyPackagedEngineUsage(fixture);
    await verifyPackagedHttpEngineStop(box, fixture);
  } catch (error) {
    const file = path.join(box.root, 'update/server.log');
    console.error('Server log fixture', (await fs.readFile(file, 'utf8').catch(() => '')).slice(-14000));
    const engineLog = path.join(fixture.identity.stateRoot, 't77.launch.log');
    console.error('Engine log fixture', (await fs.readFile(engineLog, 'utf8').catch(() => '')).slice(-14000));
    throw error;
  }
});

test('Apple Silicon · installed Go factory blocks response while earlier profile channel is pending', async (t) => {
  await configureDarwinBuildProcessHelper();
  const box = await platformFixture(t, 'server');
  await box.install(process.env.GRIGDESK_DIAG_CANDIDATE_DIR!);
  const pointer = await box.state('current.json');
  const binary = path.join(box.root, pointer.server, 'bin/grigdesk-server');
  const { runtimeRoot, packageId } = await prepareRuntime(box, binary);
  const directory = await fs.mkdtemp(path.join(box.homeRoot, 'profile-channel-'));
  const fixture = await macosRuntimePinFixture(directory, runtimeRoot, packageId);
  const channel = await seedRuntimePinProfileChannel(fixture);
  const { task, attempt, profile } = fixture.identity;
  await configureDecisionApi(box, fixture);
  await box.ctl(['server', 'start', '--wait']);
  const before = await fs.readFile(channel.pointer);
  const journal = (await fs.readdir(fixture.journal)).sort();
  const answer = await fs.readFile(fixture.answer, 'utf8');
  const body = { phase: 'bootstrap', node: 'scout', task, attempt, profile, answer,
    visitId: fixture.visitId, stopHash: fixture.stopHash };
  const address = `/api/tasks/${task}/bootstrap-answer`;
  const denied = await box.api(address, body, 30_000);
  assert.equal(denied.status, 409, JSON.stringify(denied.body));
  assert.equal(denied.body.error, 'release_task_cleanup_required');
  assert.deepEqual(await fs.readFile(channel.pointer), before);
  assert.deepEqual((await fs.readdir(fixture.journal)).sort(), journal);
  await channel.close();
  const accepted = await box.api(address, body, 30_000);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal(accepted.body.decision.answer, answer);
  assert.equal((await fs.readdir(fixture.journal)).length, journal.length + 1);
});
