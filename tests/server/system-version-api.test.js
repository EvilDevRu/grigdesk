import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import systemModule from '../../server/src/modules/system/index.ts';

const requireFromServer = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = requireFromServer('fastify');

test('system version endpoints delegate local status and explicit remote check', async (t) => {
  let gets = 0;
  let checks = 0;
  let starts = 0;
  let stops = 0;
  let jobGets = 0;
  const releases = {
    async getStatus() { gets += 1; return { running: { version: '0.1.0' } }; },
    async checkRemote() { checks += 1; return { latest: { tag: 'v0.2.0' } }; },
    start() { starts += 1; },
    stop() { stops += 1; },
  };
  const app = Fastify({ logger: false });
  t.after(() => app.close());
  await app.register(systemModule, {
    system: { read: () => ({}) },
    config: { rootDir: '/tmp/noop', grigDeskUpdateStatePath: '/tmp/noop-state' },
    releases,
    updates: {
      async getJob() { jobGets += 1; return null; },
      async assertIdle() {},
      async startApply() { return { id: 'apply-job' }; },
      async startUpdate() { return { id: 'update-job' }; },
    },
  });

  assert.equal((await app.inject('/api/system/version')).statusCode, 200);
  assert.equal(gets, 1);
  assert.equal(checks, 0, 'GET never starts a remote check');
  assert.equal((await app.inject({ method: 'POST', url: '/api/system/version/check' })).statusCode, 200);
  assert.equal(checks, 1);
  assert.equal((await app.inject('/api/system/update-job')).statusCode, 200);
  assert.equal(jobGets, 1);
  const sha = 'a'.repeat(40);
  assert.equal((await app.inject({
    method: 'POST', url: '/api/system/apply', payload: { expectedCheckoutSha: sha },
  })).statusCode, 202);
  assert.equal((await app.inject({
    method: 'POST', url: '/api/system/update', payload: { targetTag: 'v0.2.0', expectedCheckoutSha: sha },
  })).statusCode, 202);
  assert.equal((await app.inject({
    method: 'POST', url: '/api/system/update', payload: { targetTag: '../../main', expectedCheckoutSha: sha },
  })).statusCode, 400);
  assert.equal((await app.inject({
    method: 'POST', url: '/api/system/update',
    payload: { targetTag: 'v0.2.0', expectedCheckoutSha: sha, remote: 'attacker' },
  })).statusCode, 400);

  for (const method of ['GET', 'POST']) {
    assert.equal((await app.inject({ method, url: '/api/system/web-rebuild' })).statusCode, 404);
  }

  assert.equal(starts, 1);
  await app.close();
  assert.equal(stops, 1);
});
