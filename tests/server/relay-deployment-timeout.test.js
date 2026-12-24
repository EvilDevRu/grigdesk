import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { command, upload } from '../../server/src/lib/mobile/relayDeployment/sshClient.ts';
import { relayDeploymentSsh } from './helpers/relayDeploymentSsh.js';

test('SFTP считает подтверждённые блоки и не перезаписывает готовый файл', async (t) => {
  const ssh = await relayDeploymentSsh(t);
  const session = await ssh.transport.connect(ssh.input);
  const bytes = randomBytes(620_017);
  const counts = [];
  const file = path.join(ssh.root, 'tmp/test-binary');

  t.after(() => session.close());
  await upload(session, '/tmp/test-binary', bytes, 5000, (sent) => counts.push(sent));
  assert.ok(counts.length > 1);
  assert.equal(counts.at(-1), bytes.length);
  assert.ok(counts.every((value, i) => value > (counts[i - 1] ?? 0)));
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  await assert.rejects(upload(session, '/tmp/test-binary', Buffer.alloc(3), 5000, () => {
    assert.fail('Отказ открытия не даёт подтверждений записи');
  }), { message: 'ssh_upload_failed' });
  assert.deepEqual(await readFile(file), bytes);
});

test('SFTP не учитывает неподтверждённый блок при отказе записи', async (t) => {
  const ssh = await relayDeploymentSsh(t, { failUpload: true });
  const session = await ssh.transport.connect(ssh.input);
  const counts = [];

  t.after(() => session.close());
  await assert.rejects(upload(session, '/tmp/test-binary', Buffer.alloc(100_000), 5000,
    (sent) => counts.push(sent)), { message: 'ssh_upload_failed' });
  assert.deepEqual(counts, []);
});

for (const kind of ['exec', 'sftp']) {
  for (const opening of ['missing', 'delayed']) {
    test(`RD-TIMEOUT: ${kind} ${opening} ограничивает открытие канала и закрывает свой SSH`, {
      timeout: 10000,
    }, async (t) => {
      const ssh = await relayDeploymentSsh(t, {
        [`${kind}Open`]: opening,
        [`${kind}DelayMs`]: opening === 'delayed' ? 300 : 0,
      });
      const session = await ssh.transport.connect(ssh.input);
      const closed = new Promise((resolve) => session.once('close', resolve));
      const operation = kind === 'exec'
        ? command(session, 'printf unexpected', 50)
        : upload(session, '/tmp/unexpected', Buffer.from('fixture'), 50);

      await assert.rejects(operation, {
        message: kind === 'exec' ? 'ssh_command_timeout' : 'ssh_upload_timeout',
      });
      await closed;
      assert.equal(ssh.commands.length, 0, 'Задержанный exec не должен начать системные изменения');
      assert.equal(ssh.writes.length, 0, 'Задержанный SFTP не должен записать файл');
    });
  }
}

for (const kind of ['exec', 'sftp']) {
  test(`RD-TIMEOUT: поздний ${kind} после окончания срока закрывается без использования`, async () => {
    const client = new EventEmitter();
    const channel = kind === 'exec' ? new PassThrough() : new EventEmitter();
    let opened;
    let closed = false;
    let destroyed = false;

    channel.on('close', () => {
      closed = true;
    });
    channel.end = () => channel.emit('close');

    const session = {
      client,
      exec: () => new Promise((resolve) => {
        opened = resolve;
      }),
      sftp: () => new Promise((resolve) => {
        opened = resolve;
      }),
      destroy: () => {
        destroyed = true;
        client.emit('close');
      },
    };
    const operation = kind === 'exec'
      ? command(session, 'fixture', 10)
      : upload(session, '/tmp/fixture', Buffer.from('fixture'), 10);

    await assert.rejects(operation, /ssh_.*_timeout/u);
    assert.equal(destroyed, true);
    opened(channel);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(closed, true);
  });
}
