import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import { factorySnapshotHash } from '../../server/src/lib/mobile/factoryIdentity.ts';
import httpCompressionPlugin from '../../server/src/plugins/httpCompression.ts';
import { seedFactory, seedFactoryServer } from '../helpers/mobileSeed.mjs';
import { factoryLaunchFixture } from './helpers/factoryLaunch.js';

const Fastify = createRequire(new URL('../../server/package.json', import.meta.url))('fastify');
const largeText = 'План <проверки> & «отчёт»\r\n'.repeat(500);

/**
 * Включаем штатное сжатие до регистрации маршрутов, как при запуске сервера.
 * Заголовок клиента один и тот же при чтении документа и при отправке решения.
 */
async function compressedApp() {
  const app = Fastify({ logger: false });

  await app.register(httpCompressionPlugin, { enabled: true });

  return app;
}

for (const [encoding, decode] of [
  ['gzip', zlib.gunzipSync],
  ['br', zlib.brotliDecompressSync],
  ['deflate', zlib.inflateSync],
  ['zstd', zlib.zstdDecompressSync],
]) {
  test(`утверждение большого плана с ${encoding} сверяет именно прочитанный текст`, async (t) => {
    const fx = await seedFactory(t, {
      unitActive: false,
      cursor: {
        node: 'gate_plan',
        state: 'paused',
      },
    });
    const app = await seedFactoryServer(t, fx, await compressedApp());
    const headers = { 'accept-encoding': encoding };
    const plan = path.join(fx.stateDir, 't7.plan.md');

    await writeFile(plan, largeText);

    const state = await app.inject('/api/tasks/7/mobile-state');
    const doc = await app.inject({
      url: '/api/tasks/7/doc/plan',
      headers,
    });

    assert.equal(doc.headers['content-encoding'], encoding);

    const { text } = JSON.parse(decode(doc.rawPayload).toString('utf8'));

    assert.equal(text, largeText);

    const approve = () => app.inject({
      method: 'POST',
      url: '/api/tasks/7/gate/GATE_PLAN/approve',
      headers,
      payload: {
        expectedMobile: state.json().identity,
        expectedBasis: {
          name: 'plan',
          hash: factorySnapshotHash(text),
        },
      },
    });

    await writeFile(plan, text + ' ');

    const stale = await approve();

    assert.equal(stale.statusCode, 409, stale.body);
    assert.equal(stale.json().error, 'state_changed');
    await assert.rejects(readFile(fx.callsLog), { code: 'ENOENT' });

    await writeFile(plan, text);

    const accepted = await approve();

    assert.equal(accepted.statusCode, 200, accepted.body);
    assert.equal(accepted.json().ok, true);
    assert.equal(accepted.json().value, 'approved');
    assert.equal(accepted.json().resumed, false);

    const calls = await readFile(fx.callsLog, 'utf8');

    assert.equal(calls.match(/7 gate /g)?.length, 1);
    assert.match(calls, /--node gate_plan --decision approved --commit-only/);
    assert.match(calls, /--expected-stage 8:/);
  });
}

test('сжатый каталог запуска учитывает переименование маршрута', async (t) => {
  const fx = await factoryLaunchFixture(t, {
    app: await compressedApp(),
    withAuth: true,
  });
  const headers = {
    'accept-encoding': 'gzip',
    'x-grigdesk-token': fx.auth.cliToken,
  };
  const catalog = await fx.factoryState.catalog('demo');

  catalog.routeOptions.feature.title = largeText;
  fx.factoryState.catalog = async () => catalog;

  const response = await fx.app.inject({
    url: '/api/tasks/42/launch-options?profile=demo&stamp=1',
    headers,
  });

  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.headers['content-encoding'], 'gzip');

  const { expectedLaunch, ...options } = JSON.parse(zlib.gunzipSync(response.rawPayload).toString('utf8'));

  assert.equal(expectedLaunch, factorySnapshotHash(options));

  const launch = () => fx.app.inject({
    method: 'POST',
    url: '/api/tasks/42/launch',
    headers,
    payload: {
      profile: options.profile,
      route: options.defaultRoute,
      title: 'Проверка сжатия',
      description: 'Проверить условия запуска.',
      sourceUrl: 'https://example.test/tasks/42',
      acceptanceCriteria: [],
      expectedCatalogHash: options.catalogHash,
      expectedLaunch,
    },
  });

  catalog.routeOptions.feature.title += '!';

  const stale = await launch();

  assert.equal(stale.statusCode, 409, stale.body);
  assert.equal(stale.json().error, 'state_changed');
  await assert.rejects(readFile(fx.systemdCalls), { code: 'ENOENT' });

  catalog.routeOptions.feature.title = largeText;

  const current = await launch();

  assert.equal(current.statusCode, 200, current.body);
  assert.equal(current.json().outcome, 'launched');
  assert.equal((await readFile(fx.systemdCalls, 'utf8')).trim().split('\n').length, 1);
});
