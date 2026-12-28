import assert from 'node:assert/strict';
import test from 'node:test';

import {
  decodeQwenCloudQuotaToken, encodeQwenCloudQuotaToken,
} from '../../server/src/lib/qwen/cloudQuotaToken.ts';
import { qwenUsage } from '../../server/src/lib/qwen/usage.ts';
import {
  ALIBABA_QUOTA_TOKEN, QWENCLOUD_PLAN_EDITION, QWENCLOUD_QUOTA_TOKEN,
} from '../../server/src/lib/qwen/services.ts';
import { qwenFixture, QWEN_KEY } from '../helpers/qwenFixture.mjs';

function env(t, key, value) {
  const original = process.env[key];

  process.env[key] = value;
  t.after(() => {
    if (original === undefined) {
      delete process.env[key];
    }
    else {
      process.env[key] = original;
    }
  });
}

function consoleReply(data, code = 'SUCCESS') {
  return Response.json({
    code: '200',
    successResponse: true,
    data: { success: true, DataV2: { ret: ['SUCCESS::ok'], data: {
      code,
      success: true,
      data
    } } },
  });
}

test('QwenCloud получает скидку публично, а квоту через производный токен для того же сервиса', async (t) => {
  const { config } = await qwenFixture(t, { settings: {} });

  env(t, 'GRIGDESK_QWEN_SERVICE', 'qwencloud-token');

  const opaqueToken = 'synthetic-console-oauth|part!value';
  const storedToken = encodeQwenCloudQuotaToken(opaqueToken);

  assert.ok(storedToken);
  env(t, QWENCLOUD_QUOTA_TOKEN, storedToken);

  const calls = [];
  const result = await qwenUsage(config, {
    now: () => Date.UTC(2026, 10, 27, 16),
    fetchImpl: async (url, init) => {
      const target = new URL(url);

      calls.push([target.host, target.pathname, init.headers.Authorization, init.redirect]);

      if (target.pathname === '/data/api.json') {
        return consoleReply({
          list: [{
            modelId: 'qwen3.8-max',
            badgeLabel: '40% Off Nights',
            badgeDescription: '40% off Credits during 22:00-08:00 daily.',
          }],
        }, '200');
      }
      if (target.host === 'cli.qwencloud.com') {
        assert.equal(JSON.parse(init.body).action, 'GenerateCLIAccessToken');

        return Response.json({
          code: '200',
          successResponse: true,
          data: { cliAccessToken: 'derived-test' }
        });
      }

      assert.match(target.searchParams.get('api'), /\/usage$/u);

      return consoleReply({ per1MonthPercentage: 0.42, per1MonthResetTime: 1796060000000 });
    },
  });

  assert.deepEqual(calls, [
    ['ap-southeast-1-cs-data.qwencloud.com', '/data/api.json', undefined, 'error'],
    ['cli.qwencloud.com', '/data/v2/api.json', `Bearer ${opaqueToken}`, 'error'],
    ['ap-southeast-1-cs-data.qwencloud.com', '/cli/api.json', 'Bearer derived-test', 'error'],
  ]);
  assert.equal(result.state, 'ok');
  assert.equal(result.bars[0].pct, 42);
  assert.equal(result.bars[0].resetsAt, new Date(1796060000000).toISOString());
  assert.match(result.resources[0].summary, /Сейчас действует.*UTC\+8/u);
  assert.equal(result.resources[0].note, 'qwen3.8-max');
  assert.doesNotMatch(JSON.stringify(result), /40%|synthetic-console-oauth|derived-test/u);
});

test('QwenCloud при HTTP 200 отличает требование входа от сбоя сервиса', async (t) => {
  const { config } = await qwenFixture(t, { settings: {} });

  env(t, 'GRIGDESK_QWEN_SERVICE', 'qwencloud-token');
  env(t, QWENCLOUD_PLAN_EDITION, 'individual');
  env(t, QWENCLOUD_QUOTA_TOKEN, 'synthetic-console-token');

  for (const [phase, code, state] of [
    ['exchange', 'ConsoleNeedLogin', 'auth_required'],
    ['usage', 'ConsoleNeedLogin', 'auth_required'],
    ['exchange', 'ServiceUnavailable', 'unavailable'],
  ]) {
    let usageRequests = 0;
    const result = await qwenUsage(config, {
      fetchImpl: async (url) => {
        const path = new URL(url).pathname;

        if (path === '/data/api.json') {
          return consoleReply({ list: [] }, '200');
        }
        if (path === '/cli/api.json') {
          usageRequests++;
        } else if (phase === 'usage') {
          return Response.json({
            code: '200',
            successResponse: true,
            data: { cliAccessToken: 'synthetic-derived' },
          });
        }

        return Response.json({
          code,
          successResponse: false,
          message: 'ConsoleNeedLogin synthetic-private',
        });
      },
    });

    assert.equal(result.state, state, phase);
    assert.equal(usageRequests, phase === 'usage' ? 1 : 0);
    assert.equal(result.bars?.length ?? 0, 0);
    assert.equal(result.message.includes('войдите в QwenCloud'), state === 'auth_required');
    assert.doesNotMatch(JSON.stringify(result), /synthetic-|ConsoleNeedLogin/u);
  }
});

test('Токен квоты сохраняет прежний формат и отклоняет повреждённое значение', () => {
  assert.equal(decodeQwenCloudQuotaToken('legacy-console-oauth'), 'legacy-console-oauth');
  assert.equal(encodeQwenCloudQuotaToken('fake\r\nHeader: input'), null);
  assert.equal(decodeQwenCloudQuotaToken('qwencloud-opaque:v1:broken?'), null);
});

test('Alibaba читает окна выбранного Coding Plan с отдельным токеном консоли', async (t) => {
  const { config } = await qwenFixture(t, { settings: {} });

  env(t, 'GRIGDESK_QWEN_SERVICE', 'coding-intl');
  env(t, ALIBABA_QUOTA_TOKEN, 'synthetic-console-alibaba');

  const result = await qwenUsage(config, {
    fetchImpl: async (url, init) => {
      assert.equal(new URL(url).host, 'bailian-cs.console.alibabacloud.com');
      assert.equal(init.headers.Authorization, 'Bearer synthetic-console-alibaba');

      const { Data } = JSON.parse(new URLSearchParams(init.body).get('params'));

      assert.equal(Data.queryCodingPlanInstanceInfoRequest.commodityCode, 'sfm_codingplan_public_intl');

      return consoleReply({
        codingPlanInstanceInfos: [{
          status: 'VALID',
          codingPlanQuotaInfo: {
            per5HourUsedQuota: 23,
            per5HourTotalQuota: 50,
            perWeekUsedQuota: 0
          },
        }],
      });
    },
  });

  assert.equal(result.state, 'ok');
  assert.deepEqual(result.bars.map(({ pct, windowMinutes }) => [pct, windowMinutes]), [[46, 300]]);
});

test('OpenRouter читает только лимит модельного ключа и сохраняет нулевой остаток', async (t) => {
  const { config } = await qwenFixture(t, { settings: {} });

  env(t, 'GRIGDESK_QWEN_SERVICE', 'openrouter');

  const result = await qwenUsage(config, {
    fetchImpl: async (url, init) => {
      assert.equal(String(url), 'https://openrouter.ai/api/v1/key');
      assert.equal(init.headers.Authorization, `Bearer ${QWEN_KEY}`);

      return Response.json({ data: { limit: 8, limit_remaining: 0 } });
    },
  });

  assert.equal(result.bars[0].pct, 100);
});
