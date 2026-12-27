import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { resolveRelayAddress } from '../../server/src/lib/mobile/relayLink.ts';
import { relayVpnGate } from '../../server/src/lib/mobile/vpn.ts';
import { temporary } from '../relay/helpers.js';

test('Адрес ретранслятора проверяется без вызова ip с любыми настройками запуска', async (t) => {
  const directory = await temporary(t);
  const marker = path.join(directory, 'route-requested');
  const env = process.env;

  t.after(() => {
    process.env = env;
  });

  await fs.writeFile(path.join(directory, 'ip'), '#!/bin/sh\n: > "$MARKER"\nexit 1\n', { mode: 0o700 });
  process.env = {
    ...env,
    PATH: directory,
    MARKER: marker,
    GRIGDESK_VPN_IFACE: 'missing0',
  };

  for (const required of ['0', '1']) {
    process.env.GRIGDESK_REQUIRE_VPN = required;
    assert.equal(await resolveRelayAddress('203.0.113.1'), '203.0.113.1');
    assert.equal(await resolveRelayAddress('::ffff:c000:201'), '192.0.2.1');
    assert.equal(await resolveRelayAddress('2001:db8::1'), '2001:db8::1');
    assert.equal(await resolveRelayAddress('127.0.0.1'), '127.0.0.1');
    await assert.rejects(resolveRelayAddress('169.254.1.1'), /relay_bad_address/);
  }

  await assert.rejects(fs.stat(marker), { code: 'ENOENT' });
});

test('Отдельная диагностика старых причин ожидания VPN не раскрывает ответ ip', async (t) => {
  const directory = await temporary(t);
  const target = '192.0.2.1';
  const file = path.join(directory, 'ip');
  const env = process.env;

  t.after(() => {
    process.env = env;
  });

  process.env = {
    ...env,
    PATH: directory,
    GRIGDESK_VPN_IFACE: '',
  };

  const failed = async (code) => {
    const reasons = [];

    assert.equal(await relayVpnGate(target, (reason) => reasons.push(reason)), false);
    assert.deepEqual(reasons, [code]);
  };

  await failed('vpn_route_command');
  await fs.writeFile(file, '#!/bin/sh\necho "$ROUTE"\n', { mode: 0o700 });
  process.env.ROUTE = 'invalid output';

  await failed('vpn_route_format');
  process.env.ROUTE = '[{"dev":"../bad"}]';

  await failed('vpn_route_device');
  process.env.ROUTE = '[{"dev":"fixture0"}]';
  process.env.GRIGDESK_VPN_IFACE = 'fixture1';

  await failed('vpn_iface_mismatch');
  process.env.GRIGDESK_VPN_IFACE = '';

  const access = t.mock.method(fs, 'access', async () => {
    throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  });

  await failed('vpn_not_tun');
  assert.equal(access.mock.calls[0].arguments[0], '/sys/class/net/fixture0/tun_flags');
  access.mock.mockImplementation(async () => {});

  const state = t.mock.method(fs, 'readFile', async () => {
    throw new Error('inaccessible');
  });

  await failed('vpn_iface_read');
  state.mock.mockImplementation(async () => 'down\n');
  await failed('vpn_iface_down');
  state.mock.mockImplementation(async () => 'unknown\n');
  assert.equal(await relayVpnGate(target), true);
  state.mock.mockImplementation(async () => 'up\n');
  assert.equal(await relayVpnGate(target), true);
  state.mock.restore();
  access.mock.restore();

  await fs.writeFile(file, '#!/bin/sh\nexec /bin/sleep 3\n');
  await failed('vpn_route_timeout');
});
