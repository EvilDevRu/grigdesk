import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { testWithDeepSeekBinary as test } from '../helpers/deepseekIntegration.mts';

import { createGlmAdapter } from '../../server/src/lib/executors/glm.ts';
import { artifactsPath } from '../../shared/runtime/dataHome.ts';
import { ensureGlmTestRuntime } from '../helpers/glmTestRuntime.mts';
import { startGlmLoopback } from '../helpers/glmLoopback.mts';
import {
  GLM_SERVICE_KEY,
  glmTextReply,
  glmToolCall,
  writeGlmEgressGuard,
} from '../helpers/glmProductionFixture.mts';

const ARTIFACTS = path.join(artifactsPath({ env: process.env, home: os.homedir() }), 'glm/G5/fixtures');
const MODELS = {
  'glm-4.7': ['off', 'minimal', 'low', 'medium', 'high'],
  'glm-5-turbo': ['off', 'minimal', 'low', 'medium', 'high'],
  'glm-5.2': ['off', 'high', 'max'],
  'glm-5.2-highspeed': ['off', 'high', 'max'],
  'glm-5.3': ['low', 'high', 'max'],
  'glm-5.3-flash': ['low', 'high', 'max'],
  'glm-5.3-highspeed': ['low', 'high', 'max'],
};
const model = (name) => JSON.stringify(['zai', name]);

/**
 * Стенд хода через DI-адаптер: настоящая generation, production-профиль и фейк Z.ai.
 * Подменены только адрес модели и сторож внешнего fetch (Р16); допуск — identity этой сборки.
 */
async function fixture(t, loopbackOptions = {}) {
  const { config: runtimeConfig, identity, runtimeVersion } = await ensureGlmTestRuntime();

  await fs.mkdir(ARTIFACTS, { recursive: true });

  const root = await fs.mkdtemp(path.join(ARTIFACTS, 'turn-'));
  const cwd = path.join(root, 'project');
  const mock = await startGlmLoopback({
    expectedKey: GLM_SERVICE_KEY,
    ...loopbackOptions,
  });
  const config = {
    rootDir: root,
    ...runtimeConfig,
    glmRuntimeHome: path.join(root, 'glm-home'),
  };
  const adapter = createGlmAdapter({
    env: {
      PATH: process.env.PATH,
      HOME: root,
      GRIGDESK_GLM_API_MODE: 'api',
      ZAI_API_KEY: GLM_SERVICE_KEY,
    },
    admission: [{ mode: 'api', compatibility: identity }],
    catalog: Object.entries(MODELS).map(([name, efforts]) => ({ id: model(name), efforts })),
    modelEndpoint: mock.endpoint,
    egressGuard: await writeGlmEgressGuard(path.join(root, 'guard')),
  });

  await fs.mkdir(path.join(cwd, '.git'), { recursive: true });
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await mock.stop();
  });

  return {
    home: root,
    cwd,
    mock,
    runtimeVersion,
    run: (options = {}) => adapter.run({
      config,
      cwd,
      chatKey: 'fixture-chat',
      message: 'fixture-prompt',
      model: model('glm-5.3'),
      onSessionCreated: async () => {},
      signal: AbortSignal.timeout(60_000),
      ...options,
    }),
  };
}

function httpError(status, message, code = '1000') {
  return {
    kind: 'http-error',
    status,
    code,
    message,
  };
}

function reasoningReply(reasoning) {
  return {
    kind: 'stream',
    deltas: [{ role: 'assistant', reasoning_content: reasoning }, { content: 'first' }],
  };
}

function assistantMessages(payload) {
  return payload.messages.filter((message) => message.role === 'assistant');
}

test('GLM сохраняет ход при паузе клиента дольше трёх штатных интервалов Ping', async (t) => {
  const f = await fixture(t, {
    respond: () => {
      // Останавливаем только цикл событий тестового клиента, пока отдельный процесс
      // Harness ждёт ответ модели. При интервале 2 с успевают пройти три такта.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 6_500);

      return glmTextReply('done');
    },
  });
  const result = await f.run({ permissionMode: 'auto' });

  assert.equal(result.reply, 'done');
  assert.equal(f.mock.requests.length, 1);
});

test('GLM показывает пользовательский /diff-review и передаёт модели инструкции навыка', async (t) => {
  const f = await fixture(t, { respond: () => glmTextReply('done') });
  const skill = path.join(f.home, '.agents', 'skills', 'diff-review');
  const catalogs = [];
  const message = '/diff-review проверь изменения';

  await fs.mkdir(skill, { recursive: true });
  await fs.writeFile(path.join(skill, 'SKILL.md'),
    '---\nname: diff-review\ndescription: Ревью изменений\n---\nПроверь маркер fixture-review-body.');

  await f.run({
    permissionMode: 'auto',
    message,
    userMessage: message,
    onCommandCatalog: (_, catalog) => catalogs.push(catalog),
  });

  assert.ok(catalogs[0].skills.some((item) => item.cmd === '/diff-review' && item.kind === 'skill'));

  const messages = JSON.stringify(f.mock.requests[0].payload.messages);

  assert.match(messages, /fixture-review-body/u);
  assert.match(messages, /проверь изменения/u);
});

test('Каталог и нативное сжатие DSH работают в сессии GLM с локальной моделью', async (t) => {
  const f = await fixture(t, { respond: (_, index) => glmTextReply(['first', 'summary', 'answer'][index]) });
  const catalogs = [];
  const projectSkills = path.join(f.cwd, '.agents', 'skills');

  await fs.mkdir(projectSkills, { recursive: true });
  await fs.writeFile(path.join(projectSkills, 'local.md'),
    '---\nname: local\ndescription: Локальная проверка\n---\nСодержимое навыка.');
  await fs.writeFile(path.join(projectSkills, 'hidden.md'),
    '---\nname: hidden\ndescription: Скрытый навык\nuser-invocable: false\n---\nИнструкции.');

  const first = await f.run({
    permissionMode: 'auto',
    onCommandCatalog: (sessionId, catalog) => catalogs.push({ sessionId, catalog }),
  });

  assert.equal(catalogs[0].sessionId, first.sessionId);

  const { commands, skills } = catalogs[0].catalog;

  assert.ok(commands.some((c) => c.cmd === '/compact' && c.run === 'prompt'), JSON.stringify(commands));
  assert.ok(commands.some((c) => c.cmd === '/plan' && c.userMessage), JSON.stringify(commands));
  assert.ok(Array.isArray(skills));
  assert.ok(skills.some((skill) => skill.cmd === '/local' && skill.kind === 'skill'));
  assert.ok(!skills.some((skill) => skill.cmd === '/hidden'));
  assert.ok(!commands.some((c) => c.cmd === '/clear' && c.run === 'prompt'));

  const compact = await f.run({
    permissionMode: 'auto',
    sessionId: first.sessionId,
    preferNativeCompact: true,
    message: 'fallback-summary',
  });

  assert.equal(compact.nativeCompact, true);
  assert.equal(compact.sessionId, first.sessionId);
  assert.equal(f.mock.requests.length, 2);
  assert.match(JSON.stringify(f.mock.requests[1].payload.messages), /compaction engine/u);
  assert.doesNotMatch(JSON.stringify(f.mock.requests[1].payload.messages), /fallback-summary/u);

  const next = await f.run({
    permissionMode: 'auto',
    sessionId: first.sessionId,
    message: 'next',
  });

  assert.equal(next.reply, 'answer');
  assert.match(JSON.stringify(f.mock.requests[2].payload.messages), /summary/u);
});

test('настоящий ход: 401 даёт один запрос и glm_auth_failed', async (t) => {
  const f = await fixture(t, {
    scenarios: [httpError(401, 'Authentication parameter not received in Header')],
  });

  await assert.rejects(f.run(), { code: 'glm_auth_failed' });
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(f.mock.requests.length, 1);
});

test('настоящий ход: нехватка баланса даёт один запрос и glm_quota_exhausted', async (t) => {
  const f = await fixture(t, {
    scenarios: [httpError(429, 'Insufficient balance or no resource package. Please recharge.', '1113')],
  });

  await assert.rejects(f.run(), (error) => {
    assert.equal(error.code, 'glm_quota_exhausted');
    assert.match(error.message, /код 1113/u);
    assert.match(error.message, /HTTP 429/u);
    assert.match(error.message, /не подтверждает исчерпание подписки/u);

    return true;
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(f.mock.requests.length, 1);
});

test('настоящий ход: отказ 1311 завершает ход после первого запроса', async (t) => {
  const denial = httpError(
    429, 'Your current subscription plan does not yet include access to this model', '1311',
  );
  const f = await fixture(t, {
    respond: (_, index) => index === 0 ? denial : glmTextReply('неожиданный повтор'),
  });

  await assert.rejects(f.run(), {
    code: 'glm_model_access_denied',
    message: /HTTP 429, код 1311/u,
  });
  assert.equal(f.mock.requests.length, 1);
});

test('настоящий ход: настоящий лимит частоты 1302 передаётся чату после первого запроса', async (t) => {
  const limit = httpError(429, 'Rate limit reached for requests', '1302');
  const f = await fixture(t, {
    respond: (_, index) => index === 0 ? limit : glmTextReply('неожиданный повтор'),
  });

  const result = await f.run();

  assert.equal(result.deliveryFailure, true);
  assert.equal(result.turnFailure.code, 'RATE_LIMIT');
  assert.equal(result.turnRecovery.canContinue, true);
  assert.equal(f.mock.requests.length, 1);
});

test('настоящий ход: обрыв соединения и обрыв потока повторяются тем же ходом', async (t) => {
  const observed = {};

  for (const [label, failures] of [
    ['reset', [{ kind: 'reset' }, { kind: 'reset' }]],
    ['disconnect', [{ kind: 'disconnect', deltas: [{ content: 'partial' }] }]],
  ]) {
    await t.test(label, async (sub) => {
      const f = await fixture(sub, { scenarios: [...failures, glmTextReply('after-retry')] });
      const result = await f.run();

      observed[label] = {
        reply: result.reply,
        deliveryFailure: Boolean(result.deliveryFailure),
        requests: f.mock.requests.length,
      };
    });
  }

  const recovered = (requests) => ({
    reply: 'after-retry',
    deliveryFailure: false,
    requests,
  });

  t.diagnostic(JSON.stringify(observed));
  assert.deepEqual(observed, {
    reset: recovered(3),
    disconnect: recovered(2),
  });
});

test('настоящий ход: переполнение контекста сжимается и повторяется только после ошибки переполнения',
  async (t) => {
    const overflow = httpError(400, 'maximum context length exceeded', 'context_length_exceeded');

    // Факт G5: со старой историей DSH сжимает её запросом-выжимкой и повторяет запрос хода.
    await t.test('история есть', async (sub) => {
      const f = await fixture(sub, { respond: (_payload, index) => index === 1 ? overflow
        : glmTextReply(['first', null, 'fixture-summary of second-prompt', 'after-compaction'][index]) });
      const first = await f.run();
      const second = await f.run({ sessionId: first.sessionId, message: 'second-prompt' });
      const retried = JSON.stringify(f.mock.requests[3].payload.messages);

      assert.equal(second.reply, 'after-compaction');
      assert.equal(f.mock.requests.length, 4);

      const compaction = JSON.stringify(f.mock.requests[2].payload.messages);

      assert.match(compaction, /compaction engine/u);
      assert.match(compaction, /second-prompt/u);
      assert.match(retried, /fixture-summary of second-prompt/u);
    });

    // Alpha.2 может сжать первый запрос. Прежняя линия после попытки выжимки завершает ход.
    await t.test('истории нет', async (sub) => {
      const f = await fixture(sub, { respond: (_payload, index) => index === 0 ? overflow
        : glmTextReply(index === 1 ? 'fixture-summary' : 'after-compaction') });
      const result = await f.run();

      await new Promise((resolve) => setTimeout(resolve, 500));

      const legacy = f.runtimeVersion.startsWith('0.1.');

      assert.equal(Boolean(result.deliveryFailure), legacy);
      assert.equal(f.mock.requests.length, legacy ? 2 : 3);
      assert.match(JSON.stringify(f.mock.requests[1].payload.messages), /compaction engine/u);

      if (!legacy) {
        assert.equal(result.reply, 'after-compaction');
        assert.match(JSON.stringify(f.mock.requests[2].payload.messages), /fixture-summary/u);
      }
    });
  });

test('настоящий ход: размышление, дробные аргументы инструмента, результат и следующий запрос с '
  + 'reasoning_content той же модели', async (t) => {
  const f = await fixture(t, { respond: (_payload, index) => index === 0
    ? {
      ...glmToolCall('read', { file_path: 'note.txt' }),
      deltas: [
        { role: 'assistant', reasoning_content: 'fixture-reasoning' },
        ...glmToolCall('read', { file_path: 'note.txt' }).deltas,
      ],
    }
    : glmTextReply('after-tool') });
  const result = await f.run();
  const followUp = f.mock.requests[1].payload;
  const assistant = assistantMessages(followUp)[0];
  const toolResult = followUp.messages.find((message) => message.role === 'tool');

  assert.equal(result.reply, 'after-tool');
  assert.ok(result.steps.some((step) => step.k === 'think' && step.text === 'fixture-reasoning'));
  assert.equal(assistant.reasoning_content, 'fixture-reasoning');
  assert.deepEqual(JSON.parse(assistant.tool_calls[0].function.arguments), { file_path: 'note.txt' });
  assert.equal(toolResult.tool_call_id, 'call-1');
});

test('настоящий ход после resume возвращает модели прежнее reasoning_content той же модели', async (t) => {
  const f = await fixture(t, { respond: (_payload, index) => index === 0
    ? reasoningReply('first-reasoning')
    : glmTextReply('second') });
  const first = await f.run();
  const second = await f.run({ sessionId: first.sessionId, message: 'second-prompt' });
  const assistant = assistantMessages(f.mock.requests[1].payload)[0];

  assert.equal(second.sessionId, first.sessionId);
  assert.equal(assistant.reasoning_content, 'first-reasoning');
});

test('настоящая смена модели между ходами не отправляет чужое reasoning_content как reasoning', async (t) => {
  const f = await fixture(t, { respond: (_payload, index) => index === 0
    ? reasoningReply('foreign-reasoning')
    : glmTextReply('second') });
  const first = await f.run();

  await f.run({
    sessionId: first.sessionId,
    model: model('glm-4.7'),
    message: 'second-prompt',
  });

  const assistants = assistantMessages(f.mock.requests[1].payload);

  t.diagnostic(JSON.stringify(assistants));
  assert.equal(f.mock.requests[1].model, 'glm-4.7');
  assert.ok(assistants.every((message) => message.reasoning_content !== 'foreign-reasoning'));
});

test('настоящий ход без выбранного effort отправляет thinking enabled для каждой модели', async (t) => {
  const f = await fixture(t, { respond: () => glmTextReply() });

  for (const name of Object.keys(MODELS)) {
    await f.run({ model: model(name), chatKey: `chat-${name}` });
  }

  assert.deepEqual(f.mock.requests.map((request) => [request.model, request.thinking]),
    Object.keys(MODELS).map((name) => [name, { type: 'enabled', clear_thinking: false }]));
});

test('настоящий ход не публикует сообщения прошлых ходов как новый ответ', async (t) => {
  const f = await fixture(t, {
    respond: (_payload, index) => glmTextReply(index === 0 ? 'first-answer' : 'second'),
  });
  const first = await f.run();
  const published = [];
  const second = await f.run({
    sessionId: first.sessionId,
    message: 'second-prompt',
    onAssistantMessage: (event) => published.push(event.text),
  });

  assert.equal(second.reply, 'second');
  assert.ok(published.every((text) => !text.includes('first-answer')), JSON.stringify(published));
  assert.ok(second.steps.every((step) => !String(step.text ?? '').includes('first-answer')));
});
