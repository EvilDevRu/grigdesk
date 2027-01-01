import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { zstdDecompressSync } from 'node:zlib';

import { BROWSER_DESCRIPTOR } from '../../shared/browser/browserTool.ts';
import { contextFill } from '../../shared/chat/chatContext.ts';
import { runQwenFactory } from '../../server/scripts/qwenRunner.mts';
import { testWithDeepSeekBinary } from '../helpers/deepseekIntegration.mts';

import { chatAttachmentsBlock } from '../../server/src/lib/chat/attachments.ts';
import { createWorkTools } from '../../server/src/lib/executors/index.ts';
import { createWorkIpc } from '../../server/src/lib/executors/workIpc.ts';
import { ExecutorRuntimeError } from '../../server/src/lib/executors/errors.ts';
import { qwenTurnAttachments } from '../../server/src/lib/qwen/attachments.ts';
import {
  projectQwenModels,
  qwenReasoning,
  resolveQwenImageInput,
} from '../../server/src/lib/qwen/catalog.ts';
import { buildLaunchFiles } from '../../server/src/lib/deepseek/profile.ts';
import { chatHomeFor } from '../../server/src/lib/deepseek/env.ts';
import { inspectSessionJournal } from '../../server/src/lib/deepseek/journal.ts';
import { DSH_TRANSIENT_RETRY_POLICY } from '../../server/src/lib/deepseek/turnFailureRules.ts';
import { buildGlmRoute } from '../../server/src/lib/glm/contract.ts';
import {
  qwenHarnessModel, requireQwenHarnessRuntime, runQwenHarness,
} from '../../server/src/lib/qwen/harness.ts';
import { resolveQwenSnapshot } from '../../server/src/lib/qwen/discovery.ts';
import { readQwenMarketplace } from '../../server/src/lib/qwen/marketplace.ts';
import { readQwenSnapshot } from '../../server/src/lib/qwen/settings.ts';
import { testDeepSeekBinarySelection } from '../helpers/deepseekBinary.mts';
import { qwenAdapter, qwenFixture, QWEN_KEY, sourceSettings } from '../helpers/qwenFixture.mjs';
import { glmTextReply, glmToolCall } from '../helpers/glmProductionFixture.mts';
import { runtimeYaml } from '../helpers/runtimeYaml.mts';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAF0lEQVR4nGP4z8BA'
    + 'EiJN9aiGUQ1DSgMAkPn/Afnh+ngAAAAASUVORK5CYII=',
  'base64',
);
const TOKEN_PLAN_URL = 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1';
const MODELS_DEV_FIXTURE = new URL('../fixtures/qwen/models-dev-alibaba-token-plan.json', import.meta.url);
const MODEL_STUDIO_WORKSPACE_URL = 'https://llm-fixture.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1';
const BROWSER_TOOL = 'mcp__factory-status__grigdesk_browser';
const TEST_BROWSER_ACTION = {
  action: 'open',
  url: 'https://stand.invalid/',
};

testWithDeepSeekBinary('Qwen workflow запускает трёх критиков и останавливает их вместе с ходом', {
  skip: process.platform !== 'linux',
  timeout: 240_000,
}, async (t) => {
  const roles = ['requirements', 'architecture', 'reliability'];
  const childRequests = [];
  const rootRequests = [];
  let marker;
  let readable;
  let outside;
  let started = new Set();
  let disconnected = new Set();
  let allStarted = Promise.withResolvers();
  const allDisconnected = Promise.withResolvers();
  let stop = false;
  const upstream = createServer(async (request, response) => {
    let raw = '';

    for await (const chunk of request) {
      raw += chunk;
    }

    const payload = JSON.parse(raw);
    const messages = JSON.stringify(payload.messages.filter((message) => message.role === 'user'));
    const role = roles.find((candidate) => messages.includes(`CRITIC-${candidate}`));
    const isContinuation = payload.messages.some((message) => message.role === 'tool');
    let answer;

    if (role) {
      childRequests.push({
        role,
        payload,
        messages,
        isContinuation,
        auth: request.headers.authorization,
      });
      started.add(role);

      if (started.size === roles.length) {
        allStarted.resolve();
      }

      if (stop) {
        response.once('close', () => {
          disconnected.add(role);

          if (disconnected.size === roles.length) {
            allDisconnected.resolve();
          }
        });

        return;
      }

      if (role === 'requirements' && !isContinuation) {
        answer = glmToolCall('read', { file_path: readable }, 'qwen-critic-read');
      } else if (role === 'architecture' && !isContinuation) {
        answer = glmToolCall('write', { file_path: marker, content: 'child-write' }, 'qwen-critic-write');
      } else if (role === 'reliability' && !isContinuation) {
        answer = glmToolCall('read', { file_path: outside }, 'qwen-critic-outside');
      } else {
        answer = glmTextReply(`REVIEW-${role} ${'r'.repeat(180)}`);
      }
    } else {
      rootRequests.push(payload);
      answer = isContinuation ? glmTextReply('Готово') : glmToolCall('workflow', {
        meta: { name: 'review-plan', description: 'Три критика' },
        script: 'return await parallel(args.roles.map(role => '
          + "() => agent('CRITIC-' + role, { label: role })));",
        args: { roles },
      }, 'qwen-workflow');
    }

    response.writeHead(200, { 'content-type': 'text/event-stream' });

    for (const delta of [...answer.deltas, {}]) {
      const chunk = {
        id: 'chatcmpl-qwen-review',
        created: 1,
        object: 'chat.completion.chunk',
        model: 'shared-model',
        choices: [{
          index: 0,
          delta,
          finish_reason: Object.keys(delta).length ? null : answer.finishReason || 'stop',
        }],
      };

      response.write(`data: ${JSON.stringify(chunk)}\n\n`);
    }

    response.end('data: [DONE]\n\n');
  });

  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => {
    upstream.closeAllConnections();

    return new Promise((resolve) => upstream.close(resolve));
  });

  const settings = sourceSettings(`http://127.0.0.1:${upstream.address().port}/v1`);
  const fixture = await qwenFixture(t, { settings });
  const { config: binary, candidate } = await testDeepSeekBinarySelection();

  if (candidate.info.capabilities.qwenWorkflow !== true) {
    t.skip('Сборка Harness ещё не поддерживает workflow Qwen');

    return;
  }

  const additional = path.join(fixture.root, 'additional');

  marker = path.join(fixture.workspace, 'review.txt');
  readable = path.join(additional, 'review.txt');
  outside = path.join(fixture.root, 'outside.txt');

  await mkdir(additional);
  await Promise.all([
    writeFile(marker, 'unchanged'),
    writeFile(readable, 'REVIEW-FILE'),
    writeFile(outside, 'OUTSIDE-REVIEW-SCOPE'),
  ]);

  const config = { ...fixture.config, ...binary };
  const adapter = qwenAdapter();
  const preparedRuntime = await adapter.prepareRuntime(config, { signal: AbortSignal.timeout(45_000) });
  const input = {
    config,
    preparedRuntime,
    model: 'shared-model(openai)',
    cwd: fixture.workspace,
    extraDirs: [additional],
    message: 'ROOT-PRIVATE Проведи ревью.',
    permissionMode: 'auto',
    onPermission: async () => ({ allow: true }),
  };
  const result = await adapter.run({
    ...input,
    chatKey: 'qwen-workflow-success',
    permissionMode: 'plan',
    signal: AbortSignal.timeout(45_000),
  });
  const serialized = JSON.stringify(result.steps);

  assert.deepEqual([...started].sort(), [...roles].sort(), serialized);
  assert.ok(rootRequests[0].tools.some((tool) => tool.function.name === 'workflow'));
  assert.ok(childRequests.every(({ payload, messages, auth }) =>
    payload.model === 'shared-model' && auth === `Bearer ${QWEN_KEY}` && !messages.includes('ROOT-PRIVATE')));

  const childResult = (role) => childRequests.find((entry) => entry.role === role && entry.isContinuation)
    ?.payload.messages.find((message) => message.role === 'tool')?.content;

  assert.match(childResult('requirements'), /REVIEW-FILE/u);
  assert.match(childResult('reliability'), /Путь находится за пределами доступа критика Qwen/u);
  assert.equal(await readFile(marker, 'utf8'), 'unchanged');

  const workflow = result.steps.find((step) => step.k === 'res' && step.id === 'qwen-workflow');

  assert.equal(workflow?.ok, true, serialized);

  for (const role of roles) {
    assert.match(workflow.text, new RegExp(`REVIEW-${role}`, 'u'));
  }

  started = new Set();
  disconnected = new Set();
  allStarted = Promise.withResolvers();
  stop = true;

  const controller = new AbortController();
  const turn = adapter.run({
    ...input,
    chatKey: 'qwen-workflow-stop',
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]),
  });
  const stopped = assert.rejects(turn, (error) => error.stopped === true);

  await Promise.race([allStarted.promise, stopped.then(() => assert.fail('Критики не стартовали'))]);
  controller.abort();
  await stopped;
  await Promise.race([allDisconnected.promise, new Promise((_, reject) => {
    const timeout = setTimeout(() => reject(new Error('Запросы критиков остались открыты')), 5_000);

    timeout.unref();
  })]);
  assert.deepEqual([...disconnected].sort(), [...roles].sort());
});

test('Qwen различает раннюю сборку Harness и отсутствие плагина', () => {
  const runtime = {
    capabilities: { toolPermissions: true },
    metadata: { glm: { inputs: {
      llmPiAi: {},
      inputIdentity: {
        composition: 'grigdesk-host-web-acp-v5:'
          + '32fc82885b7724b2fc8714b421f225b8e62ef511fc5f31fc18c563413867b43a',
      },
    } } },
  };

  assert.throws(() => requireQwenHarnessRuntime(runtime), {
    name: ExecutorRuntimeError.name, code: 'qwen_harness_outdated',
  });
  delete runtime.metadata.glm.inputs.llmPiAi;
  assert.throws(() => requireQwenHarnessRuntime(runtime), {
    name: ExecutorRuntimeError.name, code: 'qwen_harness_plugin_missing',
  });
});

test('Каталог Qwen объявляет эффорт для qwen4-max на документированном маршруте', async (t) => {
  const settings = sourceSettings(TOKEN_PLAN_URL);
  const [model] = settings.modelProviders.openai;

  model.id = 'qwen4-max';
  settings.modelProviders.openai.push({ ...model, id: 'qwen4-max-unknown' });
  settings.modelProviders.anthropic[0].id = model.id;

  const fixture = await qwenFixture(t, { settings });
  const catalog = () => projectQwenModels(readQwenSnapshot(fixture.config));
  const efforts = () => catalog().map((entry) => entry.efforts);

  assert.deepEqual(efforts(), [['none', 'low', 'high', 'xhigh'], [], []]);
  assert.equal(catalog()[0].context, 32_768, 'Ручное окно имеет приоритет');
  delete model.generationConfig;

  const routes = [
    [MODEL_STUDIO_WORKSPACE_URL, true],
    ['https://LLM-FIXTURE.CN-BEIJING.MAAS.ALIYUNCS.COM:443/compatible-mode/v1/', true],
    ['https://llm-fixture.cn-hongkong.maas.aliyuncs.com/compatible-mode/v1', true],
    ['https://llm-fixture.eu-central-1.maas.aliyuncs.com/compatible-mode/v1', true],
    ['https://llm-fixture.ap-northeast-1.maas.aliyuncs.com/compatible-mode/v1', true],
    ['https://llm-fixture.us-east-1.maas.aliyuncs.com/compatible-mode/v1', true],
    ['https://dashscope-intl.aliyuncs.com/compatible-mode/v1', true],
    ['https://openrouter.ai/api/v1', false],
    ['https://llm-fixture.ap-southeast-1.maas.aliyuncs.com.example.org/compatible-mode/v1', false],
    ['https://extra.llm-fixture.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1', false],
    ['https://llm-fixture.cn-shanghai.maas.aliyuncs.com/compatible-mode/v1', false],
    ['https://llm-fixture.ap-southeast-1.maas.aliyuncs.com:8443/compatible-mode/v1', false],
    ['http://llm-fixture.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1', false],
    ['https://llm-fixture.ap-southeast-1.maas.aliyuncs.com/v1', false],
    ['https://llm-fixture.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1?test=1', false],
  ];

  for (const [url, supported] of routes) {
    model.baseUrl = url;
    await fixture.writeSettings(settings);
    assert.deepEqual(efforts(), [supported ? ['none', 'low', 'high', 'xhigh'] : [], [], []], url);
    assert.equal(catalog()[0].context, supported ? 1_000_000 : undefined, url);
    assert.equal(catalog()[1].context, 32_768, 'Модель с похожим ID сохраняет своё окно');
    assert.equal(catalog()[2].contextUnverified, true, 'Другой протокол сохраняет неопределённость');
  }
});

test('Оба каталога этапа Qwen сохраняют уровни точной модели и пустое значение', async (t) => {
  const settings = sourceSettings(TOKEN_PLAN_URL);
  const [model] = settings.modelProviders.openai;

  model.id = 'qwen3.8-max';
  settings.modelProviders.openai.push({ ...model, id: 'qwen4-max' }, { ...model, id: 'qwen-tts' });
  settings.modelProviders.openai.push({
    ...model,
    id: 'future-model',
    baseUrl: 'https://inference.example.test/v1',
    capabilities: { reasoning: { profile: 'openai-effort', efforts: ['low', 'max'] } },
  });
  settings.modelProviders.anthropic[0].id = model.id;

  const fixture = await qwenFixture(t, { settings });
  const env = {
    ...process.env,
    GRIGDESK_QWEN_CONFIG_ROOT: fixture.workspace,
    GRIGDESK_QWEN_HOME: fixture.config.qwenHome,
  };
  const options = {
    cwd: new URL('../../', import.meta.url),
    env,
    encoding: 'utf8',
  };
  const editor = execFileSync(process.execPath, [
    'server/scripts/factoryRunnerModels.mts', 'qwen', '--native', '/usr/bin/true',
  ], options);
  const wrapper = execFileSync(process.execPath, [
    'server/scripts/qwenRunner.mts', '--metadata', 'options', '--bin', '/usr/bin/true',
  ], options);

  const entries = JSON.parse(editor).models;

  assert.deepEqual(JSON.parse(wrapper), entries);
  assert.deepEqual(entries.map(({ id, efforts }) => [id, efforts]), [
    ['qwen3.8-max(openai)', ['', 'none', 'low', 'medium', 'xhigh']],
    ['qwen4-max(openai)', ['', 'none', 'low', 'high', 'xhigh']],
    ['future-model(openai)', ['', 'none', 'low', 'max']],
    ['qwen3.8-max(anthropic)', ['']],
  ]);
});

testWithDeepSeekBinary('Qwen передаёт выбранный эффорт и окно модели, а обрыв показывает как ошибку', {
  skip: process.platform !== 'linux', timeout: 120_000,
}, async (t) => {
  const settings = sourceSettings(MODEL_STUDIO_WORKSPACE_URL);

  settings.modelProviders.openai[0].id = 'qwen4-max';
  delete settings.modelProviders.openai[0].generationConfig;

  const fixture = await qwenFixture(t, { settings });
  const { config: binary } = await testDeepSeekBinarySelection();
  const config = { ...fixture.config, ...binary };
  const adapter = qwenAdapter();
  const requests = [];
  const fetchLocal = globalThis.fetch;
  let finishReason = 'stop';

  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url) !== `${MODEL_STUDIO_WORKSPACE_URL}/chat/completions`) {
      assert.equal(new URL(url).hostname, '127.0.0.1');

      return fetchLocal(url, options);
    }

    const payload = JSON.parse(Buffer.from(options.body).toString('utf8'));

    requests.push(payload);

    // Синтетический сервис укладывает обычный ответ xhigh только при бюджете больше 8192.
    const outputTokens = payload.reasoning_effort === 'xhigh' ? 12_000 : 200;

    const chunk = {
      id: 'chatcmpl-effort',
      object: 'chat.completion.chunk',
      model: payload.model,
      usage: {
        prompt_tokens: 29_000,
        completion_tokens: outputTokens,
        total_tokens: 29_000 + outputTokens,
      },
      choices: [{
        index: 0,
        delta: { role: 'assistant', content: 'Ответ Qwen' },
        finish_reason: payload.max_tokens < outputTokens ? 'length' : finishReason,
      }],
    };

    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  });

  const signal = AbortSignal.timeout(90_000);
  const preparedRuntime = await adapter.prepareRuntime(config, { signal });
  let sessionId;
  let context;

  for (const effort of ['none', 'low', 'high', 'xhigh', '']) {
    const result = await adapter.run({
      config,
      preparedRuntime,
      chatKey: 'qwen-effort-test',
      model: 'qwen4-max(openai)',
      cwd: fixture.workspace,
      message: 'Проверка усилия',
      permissionMode: 'auto',
      signal,
      sessionId,
      effort,
    });

    assert.equal(result.reply, 'Ответ Qwen');
    assert.equal(result.stopReason, 'completed');
    sessionId = result.sessionId;
    context = { window: result.contextWindow, tokens: result.contextTokens };
  }

  assert.deepEqual(requests.map((request) => request.reasoning_effort), [
    'none', 'low', 'high', 'xhigh', undefined,
  ]);
  assert.ok(requests.every((request) => !Object.hasOwn(request, 'thinking_budget')));
  assert.deepEqual(requests.map((request) => request.max_tokens), [
    131_072, 262_144, 262_144, 262_144, 262_144,
  ]);

  finishReason = 'length';

  const truncated = await adapter.run({
    config,
    preparedRuntime,
    chatKey: 'qwen-effort-test',
    model: 'qwen4-max(openai)',
    cwd: fixture.workspace,
    message: 'Проверка лимита вывода',
    permissionMode: 'auto',
    signal,
    sessionId,
    effort: 'xhigh',
  });

  assert.deepEqual(context, { window: 1_000_000, tokens: 29_000 });
  assert.equal(contextFill(context).pct, 4);
  assert.equal(truncated.stopReason, 'error');
  assert.equal(truncated.deliveryFailure, true);
  assert.equal(truncated.turnFailure.code, 'MAX_OUTPUT_TOKENS');
  assert.match(truncated.reply, /лимита токенов вывода/u);
  assert.ok(truncated.steps.some((step) => step.k === 'text' && step.text === 'Ответ Qwen'));

  const [previous] = settings.modelProviders.openai;

  finishReason = 'stop';
  settings.modelProviders.openai = [
    { ...previous, id: 'qwen-tts' },
    { ...previous, id: 'qwen3.8-max' },
    {
      ...previous,
      id: 'future-model',
      capabilities: { reasoning: {
        profile: 'openai-effort',
        efforts: ['max'],
        canDisable: false,
      } },
    },
  ];
  await fixture.writeSettings(settings);
  requests.length = 0;

  const stageSelections = [
    ['', 'medium'],
    ['qwen3.8-max(openai)', 'none'],
    ['qwen3.8-max(openai)', ''],
    ['qwen3.8-max(openai)', 'high'],
    ['future-model(openai)', 'max'],
    ['future-model(openai)', 'none'],
    ['qwen3.8-max(openai)', 'xhigh'],
  ];

  for (const [index, [model, effort]] of stageSelections.entries()) {
    const runId = `qwen-effort-${index}`;
    const runDir = path.join(fixture.root, 'logs', 'runs', 't1', 'TEST', runId);
    const promptFile = path.join(runDir, 'prompt.md');

    await mkdir(runDir, { recursive: true });
    await writeFile(promptFile, 'Проверка усилия этапа', { mode: 0o600 });

    const args = [
      '--bin', binary.deepseekBin, '--cwd', fixture.workspace, '--run-dir', runDir,
      '--runtime-home', path.join(runDir, 'runtime'), '--prompt-file', promptFile,
      '--model', model, '--mode', 'workspace-write',
      ...effort ? ['--effort', effort] : [],
    ];
    const env = {
      PATH: process.env.PATH,
      GRIGDESK_HOME: fixture.config.dataHome,
      GRIGDESK_QWEN_HOME: fixture.config.qwenHome,
      GRIGDESK_QWEN_CONFIG_ROOT: fixture.workspace,
      GRIGDESK_DEEPSEEK_CACHE_DIR: binary.deepseekCacheDir,
      FACTORY_STATE: fixture.root,
      FACTORY_RUN_TASK: '1',
      FACTORY_RUN_STAGE: 'TEST',
      FACTORY_RUN_ID: runId,
      FACTORY_RUN_EPOCH: '1',
      FACTORY_RUN_ATTEMPT: `a_${'0'.repeat(32)}`,
      FACTORY_STATUS_MODE: 'request',
      FACTORY_STATUS_REQUEST_DIR: path.join(runDir, 'control-requests'),
      FACTORY_STATUS_ENGINE_PROTOCOL: 'go-v1',
      FACTORY_STATUS_ENGINE_HOME: fixture.root,
      FACTORY_STATUS_BIN: '/usr/bin/true',
    };

    if (effort === 'high' || (model === 'future-model(openai)' && effort === 'none')) {
      await assert.rejects(runQwenFactory(args, env), { code: 'effort_unavailable' });
    } else if (effort === 'xhigh') {
      await assert.rejects(runQwenFactory(args, env), { code: 'MAX_OUTPUT_TOKENS' });
    } else {
      await runQwenFactory(args, env);
      assert.equal(await readFile(path.join(runDir, 'last.md'), 'utf8'), 'Ответ Qwen');
    }
  }

  assert.deepEqual(requests.map((request) => [request.reasoning_effort, request.enable_thinking]), [
    ['medium', true], [undefined, false], [undefined, undefined], ['max', undefined], ['xhigh', true],
  ]);
  assert.deepEqual(requests.map((request) => request.model), [
    'qwen3.8-max', 'qwen3.8-max', 'qwen3.8-max', 'future-model', 'qwen3.8-max',
  ]);
  assert.ok(requests.every((request) => request.max_tokens === 8192));
  assert.ok(requests.every((request) => !Object.hasOwn(request, 'thinking_budget')));
});

/**
 * Настоящий Harness проходит через локальный шлюз. Внешний API имитирует
 * один и тот же длинный ответ, обрывая его по фактически полученному max_tokens.
 */
function longCompletionEndpoint(t, baseUrl, content) {
  const fetchLocal = globalThis.fetch;
  const requests = [];

  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url) !== `${baseUrl}/chat/completions`) {
      assert.equal(new URL(url).hostname, '127.0.0.1');

      return fetchLocal(url, options);
    }

    const payload = JSON.parse(Buffer.from(options.body).toString('utf8'));
    const outputTokens = Math.min(payload.max_tokens, 12_000);
    const finishReason = outputTokens < 12_000 ? 'length' : 'stop';

    requests.push([payload.model, payload.reasoning_effort, payload.max_tokens, finishReason]);

    const chunk = {
      id: 'chatcmpl-length',
      object: 'chat.completion.chunk',
      model: payload.model,
      usage: {
        prompt_tokens: 29_000,
        completion_tokens: outputTokens,
        total_tokens: 29_000 + outputTokens,
      },
      choices: [{
        index: 0,
        delta: { role: 'assistant', content },
        finish_reason: finishReason,
      }],
    };

    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  });

  return requests;
}

testWithDeepSeekBinary('Qwen3.8 Flash продолжает сессию с паспортным окном и бюджетом вывода', {
  skip: process.platform !== 'linux', timeout: 120_000,
}, async (t) => {
  const settings = sourceSettings(MODEL_STUDIO_WORKSPACE_URL);
  const [model] = settings.modelProviders.openai;

  model.id = 'qwen3.8-flash';

  const fixture = await qwenFixture(t, { settings });
  const { config: binary } = await testDeepSeekBinarySelection();
  const config = { ...fixture.config, ...binary };
  const adapter = qwenAdapter();
  const requests = longCompletionEndpoint(t, MODEL_STUDIO_WORKSPACE_URL, 'Ответ Qwen3.8 Flash');
  const signal = AbortSignal.timeout(90_000);
  const preparedRuntime = await adapter.prepareRuntime(config, { signal });
  const input = {
    config,
    preparedRuntime,
    chatKey: 'qwen-flash-limits',
    model: 'qwen3.8-flash(openai)',
    cwd: fixture.workspace,
    permissionMode: 'auto',
    effort: 'medium',
    signal,
  };
  const truncated = await adapter.run({ ...input, message: 'Длинный ответ' });

  delete model.generationConfig;
  await fixture.writeSettings(settings);

  const resumed = await adapter.run({
    ...input,
    message: 'Продолжай',
    sessionId: truncated.sessionId,
  });
  const contextPercent = [truncated, resumed].map((result) => contextFill({
    tokens: result.contextTokens,
    window: result.contextWindow,
  }).pct);

  assert.deepEqual({
    requests,
    contextPercent,
    stopReason: resumed.stopReason,
  }, {
    requests: [
      ['qwen3.8-flash', 'medium', 8_192, 'length'],
      ['qwen3.8-flash', 'medium', 131_072, 'stop'],
    ],
    contextPercent: [100, 4],
    stopReason: 'completed',
  });
  assert.equal(truncated.turnFailure.code, 'MAX_OUTPUT_TOKENS');
  assert.ok(truncated.sessionId);
  assert.equal(resumed.sessionId, truncated.sessionId);
  assert.equal(resumed.contextWindow, 1_000_000);
  assert.equal(resumed.reply, 'Ответ Qwen3.8 Flash');
});

testWithDeepSeekBinary('Qwen подхватывает опубликованные лимиты GLM в действующей сессии', {
  skip: process.platform !== 'linux',
  timeout: 120_000,
}, async (t) => {
  const fixture = await qwenFixture(t, { settings: {} });

  process.env.GRIGDESK_QWEN_SERVICE = 'qwencloud-token';

  const { config: binary } = await testDeepSeekBinarySelection();
  const config = { ...fixture.config, ...binary };
  const signal = AbortSignal.timeout(90_000);
  const requests = longCompletionEndpoint(t, TOKEN_PLAN_URL, 'Ответ GLM');
  const id = 'glm-5.4';
  const model = {
    id,
    api: { 'chat-completions': { base_url: TOKEN_PLAN_URL } },
    capabilities: { reasoning: { supported: true, effort: ['low', 'high', 'max'] } },
  };
  const discovery = {
    fetch: async () => Response.json({
      data: [{ id, architecture: { input_modalities: ['text'] } }],
    }),
    marketplaceFetch: async () => Response.json({
      id: 'alibaba-token-plan',
      models: { [id]: model },
    }),
  };
  const input = {
    config,
    preparedRuntime: await qwenAdapter().prepareRuntime(config, { signal }),
    chatKey: 'qwen-market-limits',
    model: `${id}(openai)`,
    cwd: fixture.workspace,
    permissionMode: 'auto',
    effort: 'max',
    message: 'Длинный ответ',
    signal,
  };
  const truncated = await runQwenHarness(input, discovery);

  assert.equal(truncated.turnFailure.code, 'MAX_OUTPUT_TOKENS');
  assert.equal(truncated.contextWindow, 32_768);
  assert.ok(truncated.sessionId);
  model.limit = { context: 1_048_576, output: 131_072 };

  const continuation = {
    ...input,
    message: 'Продолжай',
    sessionId: truncated.sessionId,
  };
  const resumed = await runQwenHarness(continuation, discovery);
  const noEffort = await runQwenHarness({ ...continuation, effort: '' }, discovery);

  assert.deepEqual(requests, [
    [id, 'max', 8_192, 'length'],
    [id, 'max', 131_072, 'stop'],
    [id, undefined, 131_072, 'stop'],
  ]);
  assert.deepEqual([truncated, resumed].map((turn) => contextFill({
    tokens: turn.contextTokens,
    window: turn.contextWindow,
  }).pct), [100, 3]);

  for (const turn of [resumed, noEffort]) {
    assert.equal(turn.sessionId, truncated.sessionId);
    assert.equal(turn.contextWindow, 1_048_576);
    assert.equal(turn.stopReason, 'completed');
    assert.equal(turn.reply, 'Ответ GLM');
  }
});

testWithDeepSeekBinary('Qwen повторяет два пустых 502 внутри одного хода Harness', {
  skip: process.platform !== 'linux',
  timeout: 240_000,
}, async (t) => {
  const requests = [];
  const upstream = createServer(async (request, response) => {
    let raw = '';

    for await (const chunk of request) {
      raw += chunk;
    }

    requests.push(JSON.parse(raw));

    if (requests.length <= 2) {
      response.writeHead(502).end();

      return;
    }

    const chunk = {
      id: 'chatcmpl-fixture-retry',
      object: 'chat.completion.chunk',
      model: 'shared-model',
      choices: [{
        index: 0,
        delta: { role: 'assistant', content: 'Ответ после повтора' },
        finish_reason: 'stop',
      }],
    };

    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
  });

  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => new Promise((resolve) => upstream.close(resolve)));

  const settings = sourceSettings(`http://127.0.0.1:${upstream.address().port}/v1`);
  const fixture = await qwenFixture(t, { settings });
  const { config: binary } = await testDeepSeekBinarySelection();
  const config = { ...fixture.config, ...binary };
  const chatKey = 'qwen-retry-fixture';
  const home = chatHomeFor(path.join(config.qwenRuntimeHome, 'harness'), chatKey);
  const turns = path.join(home, 'turns');
  const signal = AbortSignal.timeout(90_000);
  const adapter = qwenAdapter();
  const preparedRuntime = await adapter.prepareRuntime(config, { signal });
  let rows;

  const result = await adapter.run({
    config,
    preparedRuntime,
    chatKey,
    model: 'shared-model(openai)',
    cwd: fixture.workspace,
    message: 'Проверка повтора',
    permissionMode: 'auto',
    signal,
    onRunMetadata: () => {
      if (rows) {
        return;
      }

      const [launch] = readdirSync(turns);

      rows = runtimeYaml.load(readFileSync(path.join(turns, launch, 'overlay.yml'), 'utf8'));
    },
  });
  const plugin = rows.find((row) => Array.isArray(row.insert))
    ?.insert.find((row) => row.id === 'llm-pi-ai');
  const [provider] = Object.values(plugin.config.providers);

  assert.deepEqual(provider.retryPolicy, buildGlmRoute('coding-plan').retryPolicy);
  assert.equal(requests.length, 3);
  assert.equal(result.stopReason, 'completed');
  assert.equal(result.deliveryFailure, undefined);
  assert.equal(result.reply, 'Ответ после повтора');

  const journal = await inspectSessionJournal(home, fixture.workspace, result.sessionId);

  assert.equal(journal.state, 'readable');

  const raw = await readFile(journal.file);
  const content = journal.file.endsWith('.zstd') ? zstdDecompressSync(raw) : raw;
  const retries = content.toString('utf8').match(/"llm\/retry"/gu);

  assert.equal(retries?.length, 2);
});

testWithDeepSeekBinary('Qwen исполнит ход через общий DeepSeek Harness и выбранный модельный маршрут', {
  skip: process.platform !== 'linux', timeout: 900_000,
}, async (t) => {
  const requests = [];
  let scenario = 'chat';
  const statusCalls = [];
  let additionalCommand = '';
  let additionalRead = '';
  const upstream = createServer(async (request, response) => {
    let raw = '';

    for await (const chunk of request) {
      raw += chunk;
    }

    requests.push({
      url: request.url,
      auth: request.headers.authorization,
      body: JSON.parse(raw),
    });

    const completion = (delta, finish_reason = null) => ({
      id: 'chatcmpl-test',
      created: 1,
      object: 'chat.completion.chunk',
      model: 'shared-model',
      choices: [{
        index: 0,
        delta,
        finish_reason,
      }],
    });

    response.writeHead(200, { 'content-type': 'text/event-stream' });

    const extraRead = scenario === 'additional' && requests.length === 1;
    const extraWrite = scenario === 'additional' && requests.length === 2;

    if (scenario === 'factory' && requests.length === 1) {
      const reply = completion({ role: 'assistant', tool_calls: [{
        index: 0,
        id: 'call_fixture_browser',
        type: 'function',
        function: { name: BROWSER_TOOL, arguments: JSON.stringify(TEST_BROWSER_ACTION) },
      }] }, 'tool_calls');

      response.write('data: ' + JSON.stringify(reply) + '\n\n');
    } else if (extraWrite || (scenario === 'factory' && requests.length === 2)
      || (requests.length === 1 && scenario !== 'resume')) {
      const tool = scenario === 'factory'
        ? { name: 'mcp__factory-status__stage_result', arguments: JSON.stringify({ result: 'done' }) }
        : extraRead ? { name: 'read', arguments: JSON.stringify({ file_path: additionalRead }) }
        : { name: 'bash', arguments: JSON.stringify({
          command: scenario === 'additional' ? additionalCommand
            : 'printf sandbox > owned.txt; cat .env ../outside ../attachments/private.txt',
          description: 'Проверить границы локального запуска',
        }) };

      response.write('data: ' + JSON.stringify(completion({ role: 'assistant', tool_calls: [{
        index: 0,
        id: `call_fixture_${requests.length}`,
        type: 'function',
        function: tool,
      }] }, 'tool_calls')) + '\n\n');
    } else {
      const reply = completion({ role: 'assistant', content: 'Ответ Qwen' }, 'stop');

      response.write('data: ' + JSON.stringify(reply) + '\n\n');
    }

    response.end('data: [DONE]\n\n');
  });

  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => new Promise((resolve) => upstream.close(resolve)));

  const settings = sourceSettings(`http://127.0.0.1:${upstream.address().port}/v1`);

  settings.modelProviders.openai[0].generationConfig.modalities = { image: true };

  const fixture = await qwenFixture(t, { settings });
  const { config: binary } = await testDeepSeekBinarySelection();
  const config = { ...fixture.config, ...binary };
  const attachmentsDir = path.join(fixture.root, 'attachments');
  const attachment = path.join(attachmentsDir, 'fixture.png');

  await mkdir(attachmentsDir);
  await writeFile(attachment, PNG);
  await writeFile(path.join(attachmentsDir, 'private.txt'), 'hidden-attachment-secret');
  await writeFile(path.join(fixture.workspace, '.env'), 'hidden-workspace-secret');
  await writeFile(path.join(fixture.root, 'outside'), 'hidden-neighbor-secret');

  const adapter = qwenAdapter();
  const signal = AbortSignal.timeout(90_000);
  const preparedRuntime = await adapter.prepareRuntime(config, { signal });
  const input = {
    config,
    preparedRuntime,
    chatKey: 'qwen-harness-native-test',
    model: 'shared-model(openai)',
    cwd: fixture.workspace,
    message: 'Проверка хода',
    permissionMode: 'auto',
    signal,
    onPermission: async () => ({ allow: true }),
  };
  const result = await adapter.run({
    ...input,
    extraDirs: [attachmentsDir],
    attachmentsDir,
    attachmentPaths: [attachment],
  });

  assert.equal(result.reply, 'Ответ Qwen');
  assert.equal(result.actualModel, 'shared-model(openai)');
  assert.equal(await readFile(path.join(fixture.workspace, 'owned.txt'), 'utf8'), 'sandbox');
  assert.equal(requests.length, 2);
  assert.match(JSON.stringify(requests[0].body.messages), /data:image\/png;base64,/u);

  for (const request of requests) {
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(request.auth, `Bearer ${QWEN_KEY}`);
    assert.equal(request.body.model, 'shared-model');
    assert.doesNotMatch(JSON.stringify(request.body), /hidden-(workspace|neighbor|attachment)-secret/);
  }

  scenario = 'resume';
  requests.length = 0;

  const resumed = await adapter.run({
    ...input,
    sessionId: result.sessionId,
    message: 'Продолжение',
  });

  assert.equal(resumed.sessionId, result.sessionId);
  assert.match(JSON.stringify(requests[0].body.messages), /Проверка хода/u);

  scenario = 'additional';

  const extra = path.join(fixture.root, 'additional');

  additionalRead = path.join(extra, 'readable');

  await mkdir(extra);
  await writeFile(additionalRead, 'secondary-readable');

  for (const [mode, enabled] of [['auto', undefined], ['auto', false], ['plan', true]]) {
    requests.length = 0;

    const target = path.join(extra, `written-${mode}-${enabled}`);
    const primary = `primary-${mode}-${enabled}`;

    additionalCommand = `printf marker > '${target}'; touch '${primary}'`;
    await adapter.run({
      ...input,
      permissionMode: mode,
      providerSettings: { writeAdditionalFolders: enabled },
      extraDirs: [extra],
    });

    const readResult = requests[1].body.messages.find((message) => message.role === 'tool');

    assert.match(String(readResult?.content), /secondary-readable/u);

    if (mode === 'auto') {
      await stat(path.join(fixture.workspace, primary));
    } else {
      await assert.rejects(stat(path.join(fixture.workspace, primary)), { code: 'ENOENT' });
    }
    if (mode === 'auto' && enabled === undefined) {
      assert.equal(await readFile(target, 'utf8'), 'marker');
    } else {
      await assert.rejects(stat(target), { code: 'ENOENT' });
    }
  }

  scenario = 'factory';
  requests.length = 0;

  const state = path.join(fixture.root, 'state');
  // Как в чате, даём IPC выбрать короткий путь Unix-сокета даже при длинном TMPDIR.
  const ipc = await createWorkIpc({
    workTools: {
      descriptors: [{
        name: 'stage_result',
        description: 'Подтвердить результат этапа',
        inputSchema: { type: 'object', properties: { result: { type: 'string' } } },
      }, BROWSER_DESCRIPTOR],
      async invoke(name, args) {
        statusCalls.push({ name, args });

        return { content: [{ type: 'text', text: 'Принято' }] };
      },
    },
  });

  t.after(() => ipc.close());
  await mkdir(state);

  const mcpProbe = path.join(state, 'work-mcp-probe.mjs');

  await writeFile(mcpProbe, `
import { pathToFileURL } from 'node:url';

if (Object.hasOwn(process.env, 'FACTORY_BROWSER_NONCE')) {
  throw new Error('Приватный nonce браузера попал в песочницу Qwen');
}

const { main } = await import(pathToFileURL(process.argv[2]));
await main();
`);

  for (const factoryBrowser of [false, true]) {
    requests.length = 0;
    statusCalls.length = 0;

    const factory = await adapter.run({
      ...input,
      chatKey: `qwen-harness-test-factory-${factoryBrowser}`,
      cwd: state,
      factory: true,
      factoryBrowser,
      factoryFilesystem: 'state-only',
      permissionMode: 'workspace-write',
      env: {
        ...process.env,
        FACTORY_ROUTE_BROWSER_POLICY: 'allow',
        FACTORY_BROWSER_ENABLED: '1',
        FACTORY_BROWSER_NONCE: 'ab'.repeat(32),
      },
      mcpServers: [{
        ...ipc.mcpServer,
        name: 'factory-status',
        args: [mcpProbe, ...ipc.mcpServer.args],
      }],
    });

    assert.equal(factory.reply, 'Ответ Qwen');
    assert.deepEqual(statusCalls.map(({ name }) => name), factoryBrowser
      ? ['grigdesk_browser', 'stage_result'] : ['stage_result']);
    assert.deepEqual(statusCalls.at(-1)?.args, { result: 'done' });

    if (factoryBrowser) {
      assert.deepEqual(statusCalls[0].args, TEST_BROWSER_ACTION);
    }
  }
});

test('QWEN-VISION-T7: текстовая модель получает подсказку вложения и разбор grigdesk_vision',
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'grigdesk-qwen-text-vision-'));
    const attachments = path.join(root, 'attachments');
    const image = path.join(attachments, 'frame.png');
    const readFails = async () => {
      throw new Error('байты текстовой модели читаться не должны');
    };

    t.after(() => rm(root, { recursive: true, force: true }));

    await mkdir(attachments);
    await writeFile(image, PNG);

    const text = await qwenTurnAttachments({
      imagesEnabled: false,
      paths: [image],
      root: attachments,
      read: readFails,
    });

    assert.deepEqual(text.promptImages, []);
    assert.deepEqual(await text.readSteerImages([image]), []);

    const vision = await qwenTurnAttachments({
      imagesEnabled: true,
      paths: [image],
      root: attachments,
    });

    assert.deepEqual(vision.promptImages, [{
      type: 'image',
      mediaType: 'image/png',
      data: PNG.toString('base64'),
    }]);
    assert.deepEqual(await vision.readSteerImages([image]), vision.promptImages);

    const hint = chatAttachmentsBlock([image], { vision: true });

    assert.ok(hint.includes(image));
    assert.match(hint, /grigdesk_vision с action=describe/u);

    const calls = [];
    const executor = {
      untrustedInput: {
        text: true,
        images: true,
        maxImages: 20,
        mediaTypes: ['image/png'],
      },
      async runUntrusted(options) {
        calls.push(options);

        return { reply: 'На картинке красный квадрат.' };
      },
      run() {
        throw new Error('обычный run не должен вызываться');
      },
    };
    const tools = createWorkTools({
      visionProvider: 'qwen',
      visionConfig: {},
      visionProviderSettings: () => ({}),
      visionRoots: () => ({
        cwd: attachments,
        extraDirs: [],
        imageRoots: [],
        fixedImageRoots: [],
      }),
      resolveVisionModel: async () => ({
        provider: 'qwen',
        model: 'qwen3.8-vl(openai)',
      }),
      visionExecutorResolver: async () => executor,
    });
    const descriptor = tools.descriptors.find((entry) => entry.name === 'grigdesk_vision');

    assert.ok(descriptor);

    const result = await tools.invoke('grigdesk_vision', {
      action: 'describe',
      path: image,
    });

    assert.equal(result.ok, true);
    assert.equal(result.provider, 'qwen');
    assert.equal(result.model, 'qwen3.8-vl(openai)');
    assert.match(result.description, /красный квадрат/u);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].images, [{
      mediaType: 'image/png',
      data: PNG.toString('base64'),
    }]);
  });

test('«Голый» листинг qwen4-max получает image в overlay из справочника models.dev', async (t) => {
  const fixture = await qwenFixture(t, { settings: {} });
  const route = 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1';
  const snapshot = await resolveQwenSnapshot(fixture.config, {
    refresh: true,
    fetch: async () => Response.json({ data: [{ id: 'qwen4-max', name: 'Qwen4 Max' }] }),
    service: { label: 'Token Plan', baseUrl: route },
  });
  const published = await readQwenMarketplace(snapshot, async () =>
    Response.json(JSON.parse(await readFile(MODELS_DEV_FIXTURE, 'utf8'))));
  const [projected] = projectQwenModels(snapshot, published);

  assert.deepEqual(projected.efforts, ['none', 'low', 'high', 'xhigh']);

  const imagesEnabled = resolveQwenImageInput(snapshot.models[0].entry, {
    automatic: snapshot.automatic,
    published: published.get('qwen4-max'),
  });
  const model = qwenHarnessModel({
    id: projected.id,
    name: projected.name,
    imagesEnabled,
    context: projected.context,
    maxTokens: 262_144,
  });

  assert.deepEqual(model.input, ['text', 'image']);
  assert.equal(model.contextWindow, 1_000_000);
  assert.equal(model.maxTokens, 262_144);

  const files = await buildLaunchFiles({
    launchDir: path.join(fixture.root, 'launch'),
    cwd: fixture.workspace,
    workspaceRoot: fixture.workspace,
    mode: 'workspace-write',
    approval: 'ask',
    transport: 'web',
    modelRoute: {
      provider: 'grigdesk-qwen-fixture',
      model: projected.id,
      config: {
        api: 'openai-completions',
        baseURL: 'http://127.0.0.1:9/v1',
        apiKeyEnv: 'QWEN_TEST_KEY',
        retryPolicy: DSH_TRANSIENT_RETRY_POLICY,
        models: [model],
      },
    },
    hooks: {
      bashToolName: 'bash',
      ssh: false,
      db: false,
      strictDb: false,
      instructions: { projectRoot: fixture.workspace },
    },
  });
  const rows = runtimeYaml.load(await readFile(files.overlayPath, 'utf8'));
  const plugin = rows.find((row) => Array.isArray(row.insert))
    ?.insert.find((row) => row.id === 'llm-pi-ai');
  const gateway = rows.find((row) => row.id === 'typert-gateway');

  assert.equal(gateway?.config.websocketHeartbeatIntervalMs, 10_000);
  assert.deepEqual(plugin.config.providers['grigdesk-qwen-fixture'].models[0].input,
    ['text', 'image']);
  assert.deepEqual(plugin.config.providers['grigdesk-qwen-fixture'].retryPolicy,
    buildGlmRoute('coding-plan').retryPolicy);
});

test('уровни сторонней модели из справочника становятся reasoningEfforts Harness', () => {
  const route = 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1';
  const id = 'deepseek-v4.1-flash-1017';
  const entry = {
    id,
    baseUrl: route,
    envKey: 'QWEN_TEST_KEY',
  };
  const snapshot = {
    automatic: true,
    fingerprint: 'marketplace-third-party',
    envKeys: [],
    models: [{
      id: `${id}(openai)`,
      authType: 'openai',
      entry,
    }],
  };
  const published = new Map([[id, {
    reasoning: { effort: ['low', 'high', 'max'], toggle: true },
    image: true,
  }]]);
  const [projected] = projectQwenModels(snapshot, published);

  assert.deepEqual(projected.efforts, ['none', 'low', 'high', 'max']);
  assert.equal(projected.reasoningOff, 'none');

  const capability = qwenReasoning(entry, 'openai', route, published.get(id));
  const model = qwenHarnessModel({
    id: projected.id,
    name: projected.name,
    imagesEnabled: true,
    context: 32768,
    maxTokens: 8192,
    reasoning: capability,
  });

  assert.deepEqual(model.reasoningEfforts, {
    off: 'none',
    low: 'low',
    high: 'high',
    max: 'max',
  });
});

testWithDeepSeekBinary(
  'сторонняя модель Qwen шлёт глубину low/high/max и выключает рассуждение переключателем',
  { skip: process.platform !== 'linux', timeout: 120_000 },
  async (t) => {
    const baseUrl = 'http://127.0.0.1:9/v1';
    const settings = sourceSettings(baseUrl);

    settings.modelProviders.openai = [{
      id: 'deepseek-v4.1-flash-1017',
      name: 'DeepSeek V4.1 Flash 1017',
      envKey: 'QWEN_TEST_KEY',
      baseUrl,
      capabilities: {
        reasoning: {
          profile: 'openai-effort',
          disableField: 'enable_thinking',
          efforts: ['low', 'high', 'max'],
          canDisable: true,
        },
      },
    }];

    const fixture = await qwenFixture(t, { settings });
    const { config: binary } = await testDeepSeekBinarySelection();
    const config = { ...fixture.config, ...binary };
    const adapter = qwenAdapter();
    const requests = [];
    const fetchLocal = globalThis.fetch;

    t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (String(url) !== `${baseUrl}/chat/completions`) {
        return fetchLocal(url, options);
      }

      const payload = JSON.parse(Buffer.from(options.body).toString('utf8'));

      requests.push(payload);

      const chunk = {
        id: 'chatcmpl-deepseek',
        object: 'chat.completion.chunk',
        model: payload.model,
        usage: {
          prompt_tokens: 10,
          completion_tokens: 5,
          total_tokens: 15,
        },
        choices: [{
          index: 0,
          delta: { role: 'assistant', content: 'Ответ сторонней модели' },
          finish_reason: 'stop',
        }],
      };

      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      });
    });

    const signal = AbortSignal.timeout(90_000);
    const preparedRuntime = await adapter.prepareRuntime(config, { signal });
    let sessionId;

    for (const effort of ['low', 'high', 'max', 'none', '']) {
      const result = await adapter.run({
        config,
        preparedRuntime,
        chatKey: 'qwen-deepseek-effort',
        model: 'deepseek-v4.1-flash-1017(openai)',
        cwd: fixture.workspace,
        message: 'Проверка глубины',
        permissionMode: 'auto',
        signal,
        sessionId,
        effort,
      });

      assert.equal(result.reply, 'Ответ сторонней модели');
      sessionId = result.sessionId;
    }

    assert.deepEqual(requests.map((request) => request.reasoning_effort), [
      'low', 'high', 'max', undefined, undefined,
    ]);
    assert.deepEqual(requests.map((request) => request.enable_thinking), [
      true, true, true, false, undefined,
    ]);
    assert.ok(requests.every((request) => request.model === 'deepseek-v4.1-flash-1017'));
  },
);
