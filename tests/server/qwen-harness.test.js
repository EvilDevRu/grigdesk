import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { testWithDeepSeekBinary } from '../helpers/deepseekIntegration.mts';

import { createWorkIpc } from '../../server/src/lib/executors/workIpc.ts';
import { ExecutorRuntimeError } from '../../server/src/lib/executors/errors.ts';
import { requireQwenHarnessRuntime } from '../../server/src/lib/qwen/harness.ts';
import { testDeepSeekBinarySelection } from '../helpers/deepseekBinary.mts';
import { qwenAdapter, qwenFixture, QWEN_KEY, sourceSettings } from '../helpers/qwenFixture.mjs';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAF0lEQVR4nGP4z8BA'
    + 'EiJN9aiGUQ1DSgMAkPn/Afnh+ngAAAAASUVORK5CYII=',
  'base64',
);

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

testWithDeepSeekBinary('Qwen исполнит ход через общий DeepSeek Harness и выбранный модельный маршрут', {
  skip: process.platform !== 'linux', timeout: 900_000,
}, async (t) => {
  const requests = [];
  let scenario = 'chat';
  const statusCalls = [];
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

    if (requests.length === 1 && scenario !== 'resume') {
      const tool = scenario === 'factory'
        ? { name: 'mcp__factory-status__stage_result', arguments: JSON.stringify({ result: 'done' }) }
        : { name: 'bash', arguments: JSON.stringify({
          command: 'printf sandbox > owned.txt; cat .env ../outside ../attachments/private.txt',
          description: 'Проверить границы локального запуска',
        }) };

      response.write('data: ' + JSON.stringify(completion({ role: 'assistant', tool_calls: [{
        index: 0,
        id: 'call_fixture',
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

  scenario = 'factory';
  requests.length = 0;

  const state = path.join(fixture.root, 'state');
  const ipc = await createWorkIpc({
    root: fixture.root,
    workTools: {
      descriptors: [{
        name: 'stage_result',
        description: 'Подтвердить результат этапа',
        inputSchema: { type: 'object', properties: { result: { type: 'string' } } },
      }],
      async invoke(name, args) {
        statusCalls.push({ name, args });

        return { content: [{ type: 'text', text: 'Принято' }] };
      },
    },
  });

  t.after(() => ipc.close());
  await mkdir(state);

  const factory = await adapter.run({
    ...input,
    chatKey: 'qwen-harness-test-factory',
    cwd: state,
    factory: true,
    factoryFilesystem: 'state-only',
    permissionMode: 'workspace-write',
    mcpServers: [{ name: 'factory-status', ...ipc.mcpServer }],
  });

  assert.equal(factory.reply, 'Ответ Qwen');
  assert.deepEqual(statusCalls, [{ name: 'stage_result', args: { result: 'done' } }]);
});
