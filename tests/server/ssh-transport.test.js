import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import test from 'node:test';

import { createSshSessionManager } from '../../server/src/lib/ssh/sessionManager.ts';
import { createSshTransport } from '../../server/src/lib/ssh/transport.ts';
import sshModule from '../../server/src/modules/ssh/index.ts';
import {
  createDeployment, deploymentFixture, deploymentRequest, readDeployment,
} from './helpers/relayDeployment.js';

const requireFromServer = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = requireFromServer('fastify');
const target = {
  host: 'ssh.example.invalid',
  user: 'test',
  readyTimeout: 250,
};

class TestClient extends EventEmitter {
  constructor(start = () => {}) {
    super();
    this.start = start;
    this.ends = 0;
    this.destroys = 0;
  }

  connect(config) {
    this.config = config;
    this.start(this);
  }

  end() {
    this.ends += 1;
    this.emit('close');
  }

  destroy() {
    this.destroys += 1;
    this.emit('error', new Error('Вторичная ошибка при закрытии'));
    this.emit('close');
  }
}

/**
 * Подменяет только события клиентской библиотеки. Вызовы транспорта и его
 * потребители остаются настоящими, а обращения к сети не нужны.
 */
function transportWith(start) {
  const client = new TestClient(start);
  const transport = createSshTransport({ createClient: () => client });

  return { client, transport };
}

test('probe сохраняет первичную причину и держит обработчик до конца жизни клиента', async (t) => {
  const writes = t.mock.method(process.stderr, 'write', () => true);
  const { client, transport } = transportWith();
  const result = transport.probe(target);
  const primary = Object.assign(new Error('Приватный адрес и текст сервера'), {
    level: 'client-socket',
    code: 'ECONNRESET',
  });

  assert.doesNotThrow(() => client.emit('error', primary));
  await assert.rejects(result, { code: 'probe_failed', message: 'Не удалось получить отпечаток SSH' });
  assert.doesNotThrow(() => client.emit('error', new Error('Позднее событие клиента')));
  assert.equal(client.destroys, 1);
  assert.equal(writes.mock.callCount(), 1);

  const { time, ...event } = JSON.parse(writes.mock.calls[0].arguments[0]);

  assert.equal(typeof time, 'number');
  assert.deepEqual(event, {
    level: 40,
    event: 'ssh.transport.failure',
    mode: 'probe',
    phase: 'opening',
    reason: 'client-socket',
    socketCode: 'ECONNRESET',
  });
});

for (const mode of ['probe', 'connect']) {
  const expectedCode = mode === 'probe' ? 'probe_failed' : 'ssh_connect_failed';

  test(`${mode} завершается при закрытии до готовности`, async () => {
    const { client, transport } = transportWith((client) => client.emit('close'));

    await assert.rejects(transport[mode](target), { code: expectedCode });
    assert.equal(client.destroys + client.ends, 0);
    assert.equal(client.listenerCount('ready'), 0);
  });

  test(`${mode} закрывает клиент при синхронном сбое подключения`, async () => {
    const { client, transport } = transportWith(() => {
      throw new Error('Приватная причина');
    });

    await assert.rejects(transport[mode](target), { code: expectedCode });
    assert.equal(client.destroys, 1);
  });

  test(`${mode} завершает ожидание по таймауту ssh2`, async () => {
    const { client, transport } = transportWith();
    const result = transport[mode](target);
    const timeout = Object.assign(new Error('Истёк срок ssh2'), { level: 'client-timeout' });

    assert.equal(client.config.readyTimeout, 250);
    client.emit('error', timeout);
    await assert.rejects(result, { code: mode === 'probe' ? expectedCode : 'ssh_timeout' });
    assert.equal(client.destroys, 1);
  });
}

test('probe возвращает отпечаток и останавливается до передачи учётных данных', async () => {
  const key = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519')]);
  const { client, transport } = transportWith((client) => {
    assert.equal(client.config.password, undefined);
    assert.equal(client.config.privateKey, undefined);
    assert.equal(client.config.hostVerifier(key), false);
    client.emit('error', Object.assign(new Error('Ожидаемый отказ'), { level: 'handshake' }));
  });

  const result = await transport.probe({
    ...target,
    password: 'Пароль',
    privateKey: Buffer.from('Ключ'),
  });

  assert.deepEqual(result, {
    host: target.host,
    port: 22,
    algorithm: 'ssh-ed25519',
    fingerprint: `SHA256:${createHash('sha256').update(key).digest('base64')}`,
  });
  assert.equal(client.destroys, 1);
});

test('connect не отдаёт сессию, оборвавшуюся сразу после ready', async () => {
  const { client, transport } = transportWith((client) => {
    client.emit('ready');
    client.emit('error', new Error('Соединение потеряно'));
  });

  await assert.rejects(transport.connect(target), { code: 'session_lost' });
  assert.equal(client.destroys, 1);
});

test('после закрытия открытая сессия отклоняет новые каналы и освобождает клиент один раз', async () => {
  const { client, transport } = transportWith((client) => client.emit('ready'));
  const session = await transport.connect(target);

  assert.equal(session.closed, false);
  session.close();
  session.end();
  session.destroy();

  assert.equal(session.closed, true);
  assert.equal(client.ends, 1);
  assert.equal(client.destroys, 0);
  await assert.rejects(session.shell(), { code: 'session_lost' });
});

test('менеджер не публикует сессию, закрывшуюся при открытии оболочки', async () => {
  const { client, transport } = transportWith((client) => client.emit('ready'));
  const manager = createSshSessionManager({ transport });
  const connection = {
    ...target,
    id: 'target',
    port: 22,
    projectId: 'project',
    label: 'Test',
    role: 'test',
  };

  client.shell = (_settings, callback) => {
    callback(null, new EventEmitter());
    client.emit('close');
  };

  await assert.rejects(manager.open({ connection, password: 'Пароль' }), { code: 'session_lost' });
  assert.deepEqual(manager.list(), []);
});

test('отказ проверки ключа оставляет HTTP-доступными SSH-панель и мастер relay', async (t) => {
  const transport = createSshTransport({
    createClient: () => new TestClient((client) => client.emit('error', new Error('Приватная причина'))),
  });
  const app = Fastify({ logger: false });

  t.after(() => app.close());
  app.decorate('pluginEnabled', () => true);
  app.decorateRequest('authKind', 'session');
  await app.register(sshModule, {
    service: {
      probeHostKey: () => transport.probe(target),
      listConnections: () => [],
    },
  });

  const relay = await deploymentFixture(t, { transport });
  const job = await createDeployment(relay);
  const failedProbe = await app.inject({ method: 'POST', url: '/api/ssh/connections/target/host-key/probe' });

  assert.equal(failedProbe.statusCode, 502);
  assert.equal(failedProbe.json().error, 'probe_failed');
  assert.equal((await app.inject('/api/ssh/connections')).statusCode, 200);

  const relayProbe = await deploymentRequest(relay, 'POST', `/${job.id}/probe`, { revision: job.revision });

  assert.equal(relayProbe.statusCode, 409);
  assert.equal(relayProbe.json().error, 'ssh_probe_failed');
  assert.equal((await readDeployment(relay, job.id)).error.code, 'ssh_probe_failed');
  assert.equal((await deploymentRequest(relay, 'GET')).statusCode, 200);
});

test('мастер сохраняет таймаут SSH и позволяет убрать попытку только по свежей ревизии', async (t) => {
  const { transport } = transportWith((client) => {
    const timeout = Object.assign(new Error('Приватная причина'), { level: 'client-timeout' });

    client.emit('error', timeout);
  });
  const f = await deploymentFixture(t, { transport });
  const job = await createDeployment(f);
  const probe = await deploymentRequest(f, 'POST', `/${job.id}/probe`, { revision: job.revision });

  assert.equal(probe.json().error, 'ssh_probe_failed');

  const failed = await readDeployment(f, job.id);

  assert.equal(failed.state, 'failed');
  assert.deepEqual(failed.error, { code: 'ssh_timeout' });

  const path = `/${job.id}/cancel`;
  const stale = await deploymentRequest(f, 'POST', path, {
    revision: job.revision,
    requestId: 'stale-remove',
  });

  assert.equal(stale.statusCode, 409);

  const input = {
    revision: failed.revision,
    requestId: 'remove-timeout',
  };
  const removed = await deploymentRequest(f, 'POST', path, input);
  const replay = await deploymentRequest(f, 'POST', path, input);

  assert.equal(removed.statusCode, 202);
  assert.equal(removed.json().error.code, 'deployment_cancelled');
  assert.deepEqual(replay.json(), removed.json());
});
