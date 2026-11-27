import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { readEnvFile } from '../../server/src/lib/envFile.ts';
import { qwenCloudConnection } from '../../server/src/lib/qwen/cloudConnection.ts';
import { decodeQwenCloudQuotaToken } from '../../server/src/lib/qwen/cloudQuotaToken.ts';
import { registerProviderCredentials } from '../../server/src/modules/providers/credentials.ts';

const requireServer = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = requireServer('fastify');

const originalKey = 'sk-sp-synthetic.key+1111';
const newKey = 'sk-sp-synthetic.key+2222';
const oauthToken = 'synthetic-private-oauth|part!value';

test('QwenCloud подключает OAuth и ключ из кабинета одним серверным commit', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gd-qwen-cloud-'));
  const envPath = path.join(root, '.env');
  const stateDir = path.join(root, 'state');
  const config = {
    envPath,
    qwenHome: root,
    rootDir: root,
    stateDir,
  };
  const env = { GRIGDESK_QWEN_SERVICE: 'qwencloud-token', DASHSCOPE_API_KEY: originalKey };
  const fastify = Fastify();
  let timestamp = 10_000;
  let challenge = '';
  let account = 'account-one';
  let pollCount = 0;
  let invalidations = 0;

  t.after(async () => {
    await fastify.close();
    await rm(root, { recursive: true, force: true });
  });

  const browserCredentials = qwenCloudConnection(async (input, init) => {
    const url = new URL(input);

    assert.equal(url.origin, 'https://t.qwencloud.com');
    assert.equal(init.redirect, 'error');

    if (url.pathname.endsWith('/code')) {
      challenge = url.searchParams.get('code_challenge');
      assert.equal(url.searchParams.get('code_challenge_method'), 'S256');

      return Response.json({ Success: true, Data: {
        Token: 'synthetic-device-token',
        VerificationUrl: 'https://account.qwencloud.com/cli/confirm',
        Interval: 2,
        ExpiresIn: 300,
      } });
    }

    const verifier = url.searchParams.get('code_verifier');

    pollCount += 1;

    assert.equal(createHash('sha256').update(verifier).digest('base64url'), challenge);

    return Response.json({ Success: true, Data: { Status: 'complete', Credentials: {
      AccessToken: oauthToken,
      ExpireTime: '2026-12-01T00:00:00Z',
      User: { AliyunId: account },
    } } });
  }, () => timestamp);

  registerProviderCredentials(fastify, {
    config,
    env,
    adaptersOf: async () => new Map([['qwen', { id: 'qwen', browserCredentials }]]),
    resetRegistry: () => {},
    resetUsage: () => {
      invalidations += 1;
    },
    refreshModels: async () => null,
  });

  const call = async (action, payload = {}) => {
    const response = await fastify.inject({
      method: 'POST',
      url: '/api/providers/qwen/browser-credentials',
      payload: { action, ...payload },
    });

    assert.doesNotMatch(response.body, /synthetic-device-token|synthetic-private-oauth|sk-sp-synthetic/u);

    return response.json();
  };

  /**
   * Подтверждение имитируется после разрешённого поставщиком интервала.
   * Первый poll не должен обращаться к внешнему сервису.
   */
  const authorize = async () => {
    const started = await call('start');

    assert.equal(started.state, 'open');
    await call('poll', { attemptId: started.attemptId });
    timestamp += 2000;

    return { attemptId: started.attemptId, ...await call('poll', { attemptId: started.attemptId }) };
  };

  const first = await authorize();

  assert.equal(pollCount, 1, 'до истечения интервала запрос к QwenCloud не выполняется');
  assert.deepEqual(first.keys, [{
    id: 'current',
    preview: 'sk-sp-…1111',
    current: true,
  }]);
  assert.equal((await call('save', { attemptId: first.attemptId, keyId: 'current' })).state, 'saved');
  assert.equal(invalidations, 1);

  const savedEnv = await readEnvFile(envPath);

  assert.equal(savedEnv.QWENCLOUD_QUOTA_ACCESS_TOKEN, env.QWENCLOUD_QUOTA_ACCESS_TOKEN);
  assert.notEqual(savedEnv.QWENCLOUD_QUOTA_ACCESS_TOKEN, oauthToken);
  assert.equal(decodeQwenCloudQuotaToken(savedEnv.QWENCLOUD_QUOTA_ACCESS_TOKEN), oauthToken);
  assert.equal(savedEnv.DASHSCOPE_API_KEY, originalKey);
  assert.equal((await stat(path.join(stateDir, 'qwencloud/keys.json'))).mode & 0o777, 0o600);

  const second = await authorize();

  assert.equal((await call('save', { attemptId: second.attemptId, key: newKey })).state, 'saved');

  const third = await authorize();

  assert.deepEqual(third.keys.map((key) => key.preview), ['sk-sp-…1111', 'sk-sp-…2222']);
  assert.equal((await call('save', { attemptId: third.attemptId, keyId: third.keys[0].id })).state, 'saved');
  assert.equal(env.DASHSCOPE_API_KEY, originalKey);

  account = 'account-two';

  const other = await authorize();
  const otherAttempt = other.attemptId;
  const foreignKey = { attemptId: otherAttempt, keyId: third.keys[0].id };

  assert.deepEqual(other.keys, []);
  assert.equal((await call('save', foreignKey)).error, 'invalid_key');
  assert.equal((await call('save', { attemptId: otherAttempt, key: newKey })).error, 'key_account_conflict');
  assert.equal((await call('cancel', { attemptId: otherAttempt })).state, 'cancelled');
  assert.equal((await call('save', { attemptId: otherAttempt, key: newKey })).error, 'expired_token');

  account = 'account-one';

  const conflict = await authorize();
  const replacement = 'sk-sp-manually-saved-key';

  await writeFile(envPath, `DASHSCOPE_API_KEY=${replacement}\n`);

  assert.equal((await call('save', { attemptId: conflict.attemptId, key: newKey })).error, 'conflict');
  assert.equal((await readEnvFile(envPath)).DASHSCOPE_API_KEY, replacement);
  assert.equal(invalidations, 3);
});
