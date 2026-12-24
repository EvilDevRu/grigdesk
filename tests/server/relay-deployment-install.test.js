import assert from 'node:assert/strict';
import { chmod, readFile, readdir, stat, symlink, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import {
  deploymentFixture, deploymentRequest, fileSnapshot, prepareDeployment, readDeployment,
  retrySetup, setupInput, startDeployment, waitDeployment,
} from './helpers/relayDeployment.js';
import { relayRelease } from './helpers/relayDeploymentRelease.js';
import { executedOsCommands, relayDeploymentSsh } from './helpers/relayDeploymentSsh.js';
import { channelFixture } from './helpers/relayDeploymentChannel.js';
import { freePort } from './helpers/pluginBootFixture.js';

/**
 * Fixture меняет только внешний канал проверки другого шага, не installer или stores.
 * Системные файлы и systemctl-эффекты появляются от выполненного production shell по SSH.
 */
async function preview(t, options = {}) {
  const ssh = await relayDeploymentSsh(t, options);
  const release = relayRelease();
  const f = await deploymentFixture(t, {
    transport: ssh.transport,
    deployment: {
      release: release.release,
      verifyCandidate: async () => ({ verified: true, address: '127.0.0.1' }),
    },
  });
  const old = options.restore ? await f.mobile.addRelay({
    name: 'Старый доступ',
    host: '127.0.0.1',
    port: 443,
  }) : null;
  const job = await prepareDeployment(f, setupInput(f, {
    ...(old ? {
      mode: 'restore',
      name: undefined,
      relayId: old.id
    } : {}),
    ssh: {
      host: '127.0.0.1',
      port: ssh.port,
      user: 'root',
    },
    public: { host: '127.0.0.1', port: options.publicPort ?? 443 }
  }), { password: ssh.password });

  assert.equal(job.state, 'awaiting_confirmation');

  return {
    f,
    ssh,
    release,
    job
  };
}

/**
 * Ожидается устойчивое окончание удалённого шага, а не раннее создание каталога.
 * Отдельный deadline ограничивает поломанный worker собственным тестом.
 */
async function installed(f, ssh, id) {
  const job = await waitDeployment(f, id,
    ['verifying', 'ready', 'failed', 'waiting_vpn', 'awaiting_dns', 'recovery_required']);
  const relayId = job.relayId;

  assert.equal(typeof relayId, 'string');

  const env = path.join(ssh.root, 'etc/grigdesk-relay', relayId, 'relay.env');
  const binary = path.join(ssh.root, 'opt/grigdesk-relay', relayId, 'grigdesk-relay');
  const unit = path.join(ssh.root, 'etc/systemd/system', `grigdesk-relay-${relayId}.service`);

  return {
    job,
    env,
    binary,
    unit
  };
}

test('RD-INSTALL-01: preview не пишет; start создаёт ELF/env0600/non-root unit и autostart', async (t) => {
  const { f, ssh, release, job } = await preview(t);

  assert.deepEqual(await readdir(path.join(ssh.root, 'opt')), []);
  assert.equal(ssh.writes.length, 0);
  await startDeployment(f, job);

  const files = await installed(f, ssh, job.id);
  const env = await readFile(files.env, 'utf8');
  const unit = await readFile(files.unit, 'utf8');
  const binaries = path.dirname(path.dirname(files.binary));

  assert.deepEqual(await readFile(files.binary), release.relay);
  assert.equal((await stat(files.env)).mode & 0o777, 0o600);
  assert.equal((await stat(path.dirname(files.env))).mode & 0o777, 0o700);
  assert.equal((await stat(files.binary)).mode & 0o777, 0o755);
  assert.equal((await stat(binaries)).mode & 0o777, 0o711, 'Службе нужен проход через родителя');
  assert.equal((await stat(path.dirname(files.binary))).mode & 0o777, 0o755);
  assert.equal((await stat(path.dirname(path.dirname(files.env)))).mode & 0o777, 0o700);
  assert.match(env, /^RELAY_PORT=443$/mu, 'SSH-порт не становится портом relay');
  assert.match(unit, /^User=grigdesk-relay-/mu);
  assert.doesNotMatch(unit, /^User=root$/mu);

  for (const directive of [
    'NoNewPrivileges=true', 'PrivateTmp=true', 'PrivateDevices=true',
    'ProtectSystem=strict', 'ProtectHome=true', 'RestrictSUIDSGID=true',
    'Restart=on-failure', 'WantedBy=multi-user.target',
    'CapabilityBoundingSet=CAP_NET_BIND_SERVICE', 'AmbientCapabilities=CAP_NET_BIND_SERVICE',
  ]) {
    assert.ok(unit.includes(directive), directive);
  }

  const state = JSON.parse(await readFile(path.join(ssh.root, 'var/lib/os-state.json'), 'utf8'));

  assert.equal(state.users.length, 1);
  assert.deepEqual(Object.values(state.units), [{ active: true, enabled: true }]);
  assert.equal((await executedOsCommands(ssh)).some(({ command }) =>
    ['apt', 'apt-get', 'npm', 'docker', 'ufw', 'iptables'].includes(command)), false);
});

test('Восстановление открывает службе проход только к собственной проверенной установке', {
  timeout: 35000,
}, async (t) => {
  const { f, ssh, job } = await preview(t);
  const parent = path.join(ssh.root, 'opt/grigdesk-relay');

  await ssh.setPlatform({ failCommand: 'start' });
  await startDeployment(f, job);

  const stopped = await waitDeployment(f, job.id, ['recovery_required'], 15000);
  const writes = ssh.writes.length;

  await chmod(parent, 0o700);
  await ssh.setPlatform({ failCommand: null });

  const resumed = await retrySetup(f, stopped, ssh.password);

  await startDeployment(f, resumed, 'start-after-permission-failure');

  const ready = await waitDeployment(f, job.id, ['ready'], 15000);

  assert.equal(ready.relayId, stopped.relayId);
  assert.equal((await stat(parent)).mode & 0o777, 0o711);
  assert.equal(ssh.writes.length, writes);
});

test('Новая установка не раскрывает чужой закрытый каталог в /opt', async (t) => {
  const { f, ssh, job } = await preview(t);
  const parent = path.join(ssh.root, 'opt/grigdesk-relay');

  await mkdir(parent, { mode: 0o700 });
  await writeFile(path.join(parent, 'other'), 'external');
  await startDeployment(f, job);
  await waitDeployment(f, job.id, ['failed'], 15000);
  assert.equal((await stat(parent)).mode & 0o777, 0o700);
  assert.deepEqual(await readdir(parent), ['other']);
  assert.equal(ssh.writes.length, 0);
});

test('RD-INSTALL-02: replay потерянного start ACK создаёт одну службу и identity', async (t) => {
  const { f, ssh, job } = await preview(t);

  await Promise.all([
    startDeployment(f, job, 'lost-start-ack'),
    startDeployment(f, job, 'lost-start-ack'),
  ]);

  await installed(f, ssh, job.id);

  const before = await fileSnapshot(path.join(ssh.root, 'opt'));

  await startDeployment(f, job, 'lost-start-ack');
  assert.deepEqual(await fileSnapshot(path.join(ssh.root, 'opt')), before);
  assert.equal((await f.mobile.relays.list()).length, 1);

  const state = JSON.parse(await readFile(path.join(ssh.root, 'var/lib/os-state.json'), 'utf8'));

  assert.equal(state.users.length, 1);
  assert.equal(Object.keys(state.units).length, 1);
});

for (const conflict of ['port', 'marker', 'symlink', 'user', 'unit']) {
  test(`RD-INSTALL-02: чужой ${conflict} после preview не присваивается`, async (t) => {
    const { f, ssh, job } = await preview(t, { restore: true });
    const id = (await f.mobile.relays.list())[0].id;
    const foreign = path.join(ssh.root, 'opt/grigdesk-relay', id);

    await mkdir(path.dirname(foreign), { recursive: true });

    if (conflict === 'port') {
      await ssh.setPlatform({ portBusy: true });
    } else if (conflict === 'user') {
      await writeFile(path.join(ssh.root, 'var/lib/os-state.json'), JSON.stringify({
        users: [`grigdesk-relay-${id}`], units: {},
      }));
    } else if (conflict === 'unit') {
      await writeFile(path.join(ssh.root, 'etc/systemd/system', `grigdesk-relay-${id}.service`),
        '[Service]\nUser=nobody\nExecStart=/usr/bin/true\n');
    } else if (conflict === 'symlink') {
      await mkdir(path.join(ssh.root, 'foreign'));
      await symlink('/fixture/foreign', foreign);
    } else {
      await mkdir(foreign);
      await writeFile(path.join(foreign, 'foreign-owner'), 'Чужие данные');
    }

    const before = await fileSnapshot(path.join(ssh.root, 'opt'));

    await startDeployment(f, job);

    const failed = await waitDeployment(f, job.id, ['failed', 'recovery_required']);

    assert.notEqual(failed.state, 'ready');
    assert.deepEqual(await fileSnapshot(path.join(ssh.root, 'opt')), before);
    assert.equal(ssh.writes.length, 0, 'Повторная предпроверка должна отказать до upload');
  });
}

for (const command of ['upload', 'mv', 'install', 'daemon-reload', 'start']) {
  test(`RD-INSTALL-03: сбой ${command} оставляет точный rollback либо recovery_required`, async (t) => {
    const { f, ssh, job } = await preview(t, { failUpload: command === 'upload' });
    const before = await f.mobile.relays.list();

    await ssh.setPlatform({ failCommand: command });
    await startDeployment(f, job);

    const failed = await waitDeployment(f, job.id, ['failed', 'recovery_required']);

    assert.equal(failed.state === 'failed' || failed.state === 'recovery_required', true);
    assert.ok(failed.steps.some((step) => step.state === 'failed'));
    assert.deepEqual((await f.mobile.relays.list()).filter((relay) => relay.enabled), before);
    assert.notEqual((await readDeployment(f, job.id)).state, 'ready');
  });
}

// Откат свежей установки убирает owner, пользователя и пустые каталоги того же relay:
// повтор с новым секретом обязан проходить без ручной чистки VPS.
test('RD-INSTALL-04: повтор после сбоя первой установки проходит без чистки VPS', {
  timeout: 45000,
}, async (t) => {
  const { f, ssh, job } = await preview(t);

  await ssh.setPlatform({ failCommand: 'start' });
  await startDeployment(f, job);

  const failed = await waitDeployment(f, job.id, ['failed', 'recovery_required']);
  const draftReply = await deploymentRequest(f, 'POST', `/${job.id}/retry`, {
    requestId: 'retry-after-rollback',
    revision: failed.revision,
  });

  assert.ok([200, 202].includes(draftReply.statusCode), draftReply.body);

  const probe = await deploymentRequest(f, 'POST', `/${job.id}/probe`, {
    revision: draftReply.json().revision,
  });

  assert.ok([200, 202].includes(probe.statusCode), probe.body);

  const awaiting = await waitDeployment(f, job.id, ['awaiting_credentials']);
  const supplied = await deploymentRequest(f, 'POST', `/${job.id}/credentials`,
    Buffer.from(JSON.stringify({
      revision: awaiting.revision,
      attemptId: 'retry-after-rollback',
      password: ssh.password,
    })), { 'content-type': 'application/octet-stream' });

  assert.ok([200, 202].includes(supplied.statusCode), supplied.body);

  const confirmed = await waitDeployment(f, job.id, ['awaiting_confirmation']);

  await ssh.setPlatform({ failCommand: null });
  await startDeployment(f, confirmed, 'start-after-rollback');

  const ready = await waitDeployment(f, job.id, ['ready'], 15000);
  const binary = path.join(ssh.root, 'opt/grigdesk-relay', ready.relayId, 'grigdesk-relay');

  assert.equal((await stat(binary)).mode & 0o777, 0o755);
  assert.equal(ready.relayId, failed.relayId, 'Повтор использует прежний relay id');
});

// Durable-recovery: прерванный reload не откатывает байты VPS, а оставляет опубликованное
// поколение и сохранённый pin для resume. Локальный маршрут защищён CAS до promotion.
test('RD-INSTALL-03: неудачная замена оставляет durable recovery и прежний маршрут', {
  timeout: 45000,
}, async (t) => {
  const f = await channelFixture(t);
  const first = await prepareDeployment(f, setupInput(f, {
    ssh: {
      host: '127.0.0.1',
      port: f.ssh.port,
      user: 'root'
    },
    public: { host: '127.0.0.1', port: f.port },
  }), { password: f.ssh.password });

  await startDeployment(f, first);

  const ready = await waitDeployment(f, first.id, ['ready'], 15000);
  const before = await f.mobile.relay(ready.relayId);
  const nextPort = await freePort();
  const second = await prepareDeployment(f, setupInput(f, {
    requestId: 'restore-existing-vps',
    mode: 'restore',
    name: undefined,
    relayId: ready.relayId,
    ssh: {
      host: '127.0.0.1',
      port: f.ssh.port,
      user: 'root'
    },
    public: { host: '127.0.0.1', port: nextPort },
  }), { password: f.ssh.password });

  await f.ssh.setPlatform({ failCommand: 'daemon-reload' });
  await startDeployment(f, second);

  const failed = await waitDeployment(f, second.id, ['recovery_required'], 15000);

  assert.equal(failed.error.code, 'relay_resume_required');
  assert.equal(failed.service.state, 'unknown');
  assert.ok(failed.steps.some((step) => step.name === 'install' && step.state === 'failed'));
  assert.deepEqual(await f.mobile.relay(ready.relayId), before);

  const env = await readFile(
    path.join(f.ssh.root, 'etc/grigdesk-relay', ready.relayId, 'relay.env'), 'utf8');

  assert.equal(Number(/^RELAY_PORT=(\d+)/mu.exec(env)?.[1]), nextPort);
});

test('RD-INSTALL-01: непривилегированный порт не получает CAP_NET_BIND_SERVICE', async (t) => {
  const { f, ssh, job } = await preview(t, { publicPort: 16443 });

  await startDeployment(f, job);

  const files = await installed(f, ssh, job.id);
  const unit = await readFile(files.unit, 'utf8');
  const env = await readFile(files.env, 'utf8');

  assert.match(env, /^RELAY_PORT=16443$/mu);
  assert.match(unit, /^User=grigdesk-relay-/mu);
  assert.match(unit, /^CapabilityBoundingSet=\s*$/mu);
  assert.doesNotMatch(unit, /CAP_NET_BIND_SERVICE/u);
});

for (const owned of [true, false]) {
  test(`RD-INSTALL-05: маркер не подменяет владельца порта; своя cgroup=${owned}`, async (t) => {
    const { f, ssh, job } = await preview(t);

    await startDeployment(f, job);

    const ready = await waitDeployment(f, job.id, ['ready'], 15000);
    const unit = `grigdesk-relay-${ready.relayId}.service`;

    await ssh.setPlatform({
      portBusy: true,
      listenerGroup: owned ? `/system.slice/${unit}` : '/system.slice/foreign.service',
    });

    const next = await prepareDeployment(f, setupInput(f, {
      requestId: 'owned-installation-port-check',
      mode: 'restore',
      name: undefined,
      relayId: ready.relayId,
      ssh: {
        host: '127.0.0.1',
        port: ssh.port,
        user: 'root',
      },
      public: { host: '127.0.0.1', port: owned ? 443 : 5443 },
    }), { password: ssh.password });

    assert.equal(next.state, owned ? 'awaiting_confirmation' : 'failed');

    if (!owned) {
      assert.equal(next.error.code, 'relay_port_busy');
    }
  });
}

test('RD-INSTALL-06: новый порт применяется работающему relay; одинаковый повтор не переписывает файлы', {
  timeout: 45000,
}, async (t) => {
  const f = await channelFixture(t);
  const ssh = {
    host: '127.0.0.1',
    port: f.ssh.port,
    user: 'root',
  };
  const first = await prepareDeployment(f, setupInput(f, {
    ssh,
    public: { host: '127.0.0.1', port: f.port },
  }), { password: f.ssh.password });

  await startDeployment(f, first);

  const ready = await waitDeployment(f, first.id, ['ready'], 15000);
  const port = await freePort();
  const input = setupInput(f, {
    requestId: 'change-existing-port',
    mode: 'restore',
    name: undefined,
    relayId: ready.relayId,
    ssh,
    public: { host: '127.0.0.1', port },
  });
  const second = await prepareDeployment(f, input, { password: f.ssh.password });

  await startDeployment(f, second);
  await waitDeployment(f, second.id, ['ready'], 15000);
  assert.equal((await f.mobile.relay(ready.relayId)).port, port);

  const envFile = path.join(f.ssh.root, 'etc/grigdesk-relay', ready.relayId, 'relay.env');
  const binaryFile = path.join(f.ssh.root, 'opt/grigdesk-relay', ready.relayId, 'grigdesk-relay');
  const envBefore = await readFile(envFile);
  const binaryBefore = await readFile(binaryFile);
  const repeated = await prepareDeployment(f, {
    ...input,
    requestId: 'repeat-identical-install',
  }, { password: f.ssh.password });

  await startDeployment(f, repeated);
  await waitDeployment(f, repeated.id, ['ready'], 15000);
  // Идемпотентность поколения: одинаковые файлы не переписываются повторной публикацией.
  assert.deepEqual(await readFile(envFile), envBefore);
  assert.deepEqual(await readFile(binaryFile), binaryBefore);
  assert.equal((await f.mobile.relay(ready.relayId)).port, port);
});

test('RD-INSTALL-07: сбой первого mv не оставляет каталоги без owner для следующего retry', {
  timeout: 45000,
}, async (t) => {
  const { f, ssh, job } = await preview(t);

  await ssh.setPlatform({ failCommand: 'mv' });
  await startDeployment(f, job);

  const failed = await waitDeployment(f, job.id, ['failed', 'recovery_required'], 15000);

  await ssh.setPlatform({ failCommand: null });

  const retry = await deploymentRequest(f, 'POST', `/${job.id}/retry`, {
    requestId: 'retry-first-mv-failure',
    revision: failed.revision,
  });

  assert.equal(retry.statusCode, 202, retry.body);

  const probe = await deploymentRequest(f, 'POST', `/${job.id}/probe`, {
    revision: retry.json().revision,
  });

  assert.equal(probe.statusCode, 200, probe.body);

  const awaiting = await waitDeployment(f, job.id, ['awaiting_credentials']);
  const credentials = await deploymentRequest(f, 'POST', `/${job.id}/credentials`,
    Buffer.from(JSON.stringify({
      revision: awaiting.revision,
      attemptId: 'credentials-after-mv-failure',
      password: ssh.password,
    })), { 'content-type': 'application/octet-stream' });

  assert.equal(credentials.statusCode, 202, credentials.body);

  const previewAfterFailure = await waitDeployment(f, job.id, ['awaiting_confirmation', 'failed'], 15000);

  assert.equal(previewAfterFailure.state, 'awaiting_confirmation');
  assert.equal(previewAfterFailure.relayId, failed.relayId);
  await startDeployment(f, previewAfterFailure, 'start-after-mv-failure');

  const ready = await waitDeployment(f, job.id, ['ready'], 15000);

  assert.equal(ready.relayId, failed.relayId);
  assert.equal((await f.mobile.relays.list()).length, 1);
});
