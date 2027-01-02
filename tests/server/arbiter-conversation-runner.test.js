import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ArbiterConversationStore } from '../../server/src/lib/arbiterConversationStore.ts';
import { resolveArbiterTarget } from '../../server/src/lib/factoryArbiter.ts';
import { resolveModelRef } from '../../server/src/lib/chat/modelRef.ts';
import { createGlmFakeRuntime } from '../helpers/glmFakeRuntime.mts';
import {
  buildConversationPrompt,
  projectArbiterFrames,
  runArbiterConversation
} from '../../server/src/lib/arbiterConversationRunner.ts';

const result = {
  summary: 'Проверка не завершилась; причина ещё неизвестна.',
  questions: [
    {
      id: 'q',
      text: 'Уточните время остановки.',
      options: [],
      allowCustom: true
    },
  ],
  proposals: [],
  technicalDetails: 'Техническое доказательство'
};
const framedResult = `<arbiter-result>${JSON.stringify(result)}</arbiter-result>`;

test('projector удерживает разрезанные маркеры и скрывает неразмеченный текст и JSON', () => {
  assert.deepEqual(projectArbiterFrames('PRIVATE <arbiter-message>Вижу остановку.</arbiter-mes').messages,
    [{ text: 'Вижу остановку.', complete: false }]);

  const text = '<arbiter-message>Проверяю <arbiter-message>журнал</arbiter-message>скрытый хвост'
    + framedResult;

  assert.deepEqual(projectArbiterFrames(text).messages, [{ text: 'Проверяю журнал', complete: true }]);
  assert.deepEqual(projectArbiterFrames('<arbiter-message>Текст<arbiter-mes').messages,
    [{ text: 'Текст', complete: false }]);
  assert.equal(projectArbiterFrames(framedResult.slice(0, -2)).resultComplete, false);
  assert.deepEqual(projectArbiterFrames(framedResult).messages, []);
});

test('ошибочный result внутри публичного кадра не раскрывает JSON ни на одном разрезе', () => {
  const text = '<arbiter-message>Проверяю. <arbiter-result>{"private":"SECRET"}</arbiter-result>'
    + 'скрытый хвост</arbiter-message>' + framedResult;

  for (let end = 1; end <= text.length; end += 1) {
    const frames = projectArbiterFrames(text.slice(0, end));

    const exposed = frames.messages.some((message) => /SECRET|arbiter-result|private/.test(message.text));

    assert.equal(exposed, false);
  }

  assert.equal(projectArbiterFrames(text).messages[0].text, 'Проверяю.');
  assert.equal(projectArbiterFrames(text).resultText, JSON.stringify(result));
});

test('публичные кадры убирают пустые края и опечатку закрывающего тега GLM', () => {
  const text = '<arbiter-message>\n\nПричина найдена.\n</arbriter-message>SECRET'
    + framedResult;

  for (let end = 1; end <= text.length; end += 1) {
    const frames = projectArbiterFrames(text.slice(0, end));

    assert.equal(frames.messages.some((row) => /<|arbriter-message|summary|SECRET/u.test(row.text)), false);
  }

  assert.deepEqual(projectArbiterFrames(text).messages, [{ text: 'Причина найдена.', complete: true }]);
  assert.equal(projectArbiterFrames(text).resultText, JSON.stringify(result));
});

test('уже отменённый ход не вызывает executor и сохраняет interrupted', async (t) => {
  const fx = await fixture(t);
  const controller = new AbortController();
  let calls = 0;

  controller.abort(new Error('Сервер завершает работу.'));
  await runArbiterConversation({
    ...fx,
    operationId: 'turn',
    input: {},
    controller,
    executor: {
      run: async () => {
        calls += 1;
      }
    },
    readCurrent: async () => fx.context,
  });
  assert.equal(calls, 0);
  assert.equal((await fx.store.read('7', fx.doc.id)).state, 'interrupted');
});

test('отмена после ответа модели перед записью итога не публикует предложения', async (t) => {
  const fx = await fixture(t);
  const controller = new AbortController();

  await runArbiterConversation({
    ...fx,
    operationId: 'turn',
    input: {},
    controller,
    executor: { run: async () => ({ reply: framedResult }) },
    readCurrent: async () => {
      controller.abort(new Error('Разбор остановлен человеком.'));

      return fx.context;
    },
  });

  const saved = await fx.store.read('7', fx.doc.id);

  assert.equal(saved.state, 'interrupted');
  assert.equal(saved.result, null);
  assert.equal(saved.operations[0].outcome, 'failed');
  assert.match(saved.operations[0].message, /остановлен человеком/);
});

/**
 * Fake executor не завершается, пока проверка не отпустит его явно.
 * Это доказывает видимость durable сообщения до конечного ответа модели.
 */
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arbiter-runner-'));

  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const store = new ArbiterConversationStore(dir);
  const identity = {
    task: '7',
    profile: 'demo',
    attempt: `a_${'a'.repeat(32)}`,
    node: 'verify',
    stop: 'human',
    stageSequence: 2,
    stageHeadHash: 'b'.repeat(64)
  };
  const doc = await store.create(identity, {
    status: 'supported',
    message: '',
    targets: []
  });

  await store.update('7', doc.id, (current) => {
    current.state = 'analyzing';
    current.operations.push({
      id: 'turn',
      requestId: 'request',
      fingerprint: 'a'.repeat(64),
      kind: 'start',
      outcome: 'running',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
  });

  return {
    store,
    doc,
    context: {
      identity,
      targets: [],
      limitedTargets: [],
      sourceText: 'Проверка превысила лимит.',
      evidence: {},
      sourceLabel: 'Сообщение проверки',
      policies: [],
      reportPath: null
    }
  };
}

test('арбитр учитывает изоляцию вкладок только для остановившегося или вернувшего этапа', async (t) => {
  const { doc, context } = await fixture(t);
  const policy = { browser: 'allow' };
  const guidance = /open создаёт новую вкладку с отдельным хранилищем/u;
  const cleanup = /подтвердить очистку повторным чтением/u;

  context.policies = [{ node: 'acceptance', policy }];
  assert.doesNotMatch(buildConversationPrompt(doc, context, 'start'), guidance);
  assert.doesNotMatch(buildConversationPrompt(doc, context, 'start'), cleanup);

  context.recovery = { trigger: { node: 'acceptance' } };

  const repair = buildConversationPrompt(doc, context, 'start', { title: 'Проверить стенд' });

  assert.match(repair, guidance);
  assert.match(repair, /нет адресной строки/u);
  assert.match(repair, /элементы страницы/u);
  assert.match(repair, cleanup);
  assert.match(repair, /Не предлагай создавать данные/u);
  assert.match(repair, /проверь следы предыдущей попытки/u);

  context.policies = [{ node: 'acceptance', policy: { browser: 'forbid' } }];
  assert.doesNotMatch(buildConversationPrompt(doc, context, 'discuss'), guidance);
  assert.doesNotMatch(buildConversationPrompt(doc, context, 'discuss'), cleanup);

  context.policies = [{ node: context.identity.node, policy }];
  assert.match(buildConversationPrompt(doc, context, 'discuss'), guidance);
  assert.match(buildConversationPrompt(doc, context, 'discuss'), cleanup);
});

test('при отказе среды арбитр отличает доступ проверяющего от готовности стенда', async (t) => {
  const { doc, context } = await fixture(t);
  const task = { title: 'Проверить стенд' };
  const environment = {
    workspaceMode: 'isolated',
    workspaceCount: 1,
    usesServerEnginePath: true,
    lastStageRunner: 'codex',
  };
  const prompt = () => buildConversationPrompt(doc, context, 'start', task, environment);
  const policy = { filesystem: 'state-only' };
  const guidance = /сеть для команд этапа отключена/u;

  context.evidence = { verdict: { owner: 'environment' } };
  context.policies = [{ node: context.identity.node, policy }];

  assert.match(prompt(), /готовность стенда не доказывает доступ/u);
  assert.match(prompt(), /передал решение человеку по исходу этапа/u);
  assert.match(prompt(), /не утверждает исключение/u);
  assert.match(prompt(), /policy\.profileTests/u);
  context.identity.stop = 'no-progress';
  assert.doesNotMatch(prompt(), /передал решение человеку по исходу этапа/u);
  context.identity.stop = 'human';
  assert.match(prompt(), /независимый повтор/u);
  assert.equal(guidance.test(prompt()), process.platform === 'linux');

  environment.lastStageRunner = 'kimi';
  assert.doesNotMatch(prompt(), guidance);
  environment.lastStageRunner = 'codex';
  context.policies = [{ node: 'previous', policy }];
  assert.doesNotMatch(prompt(), guidance);
  context.policies = [{ node: context.identity.node, policy: { filesystem: 'workspace-write' } }];
  assert.doesNotMatch(prompt(), guidance);
  context.policies = [{ node: context.identity.node, policy }];
  context.evidence = { verdict: { owner: 'build' } };
  assert.doesNotMatch(prompt(), guidance);
});

test('после возврата на команду пример разбора показывает исправление у доступного агента', async (t) => {
  const { doc, context } = await fixture(t);
  const task = { title: 'Проверить стенд' };
  const build = {
    node: 'build',
    acceptsInstruction: true,
    resetNodes: ['build', 'verify', 'acceptance'],
  };
  const verify = {
    node: 'verify',
    canRetryUnchanged: true,
    resetNodes: ['verify', 'acceptance'],
  };

  context.targets = [build, verify, {
    ...build,
    node: 'acceptance',
    resetNodes: ['acceptance'],
  }];
  context.recovery = { trigger: { node: 'acceptance' } };

  const initial = buildConversationPrompt(doc, context, 'start', task);

  assert.match(initial, /"kind":"return_to_node","targetNode":"build"/);
  assert.doesNotMatch(initial, /"kind":"retry_command"/);
  context.limitedTargets = ['verify'];

  const automatic = buildConversationPrompt(doc, context, 'start', task);
  const manual = buildConversationPrompt(doc, context, 'discuss');
  const targets = (text) => JSON.parse(text.slice(text.lastIndexOf('\n') + 1)).targets;

  assert.deepEqual(targets(automatic), [build]);
  assert.match(automatic, /только из targets/u);
  assert.deepEqual(targets(manual), context.targets);
});

test('промпт текстом требует explanation и булевый recommended у каждого предложения', async (t) => {
  const fx = await fixture(t);
  const prompt = buildConversationPrompt(fx.doc, fx.context, 'start');

  assert.match(prompt, /У каждого предложения обязательны explanation и recommended: true\|false\./u);
});

test('start просит полный разбор, discuss и diagnose учитывают закрытый вопрос коротким ходом', async (t) => {
  const fx = await fixture(t);

  fx.doc.operations.push({
    id: 'answer',
    kind: 'discuss',
    answeredQuestion: {
      questionId: 'q',
      question: result.questions[0].text,
      answer: 'После следующего плана.',
    },
  });

  const start = buildConversationPrompt(fx.doc, fx.context, 'start');

  assert.match(start, /Разбери остановку конвейера: что случилось/u);
  assert.match(start, /Первый абзац публичной реплики — 2–4 простых предложения без жаргона/u);
  assert.match(start, /не перечисляй в summary/u);

  for (const intent of ['discuss', 'diagnose']) {
    const prompt = buildConversationPrompt(fx.doc, fx.context, intent);
    const contents = JSON.parse(prompt.split('\n\n').at(-1));

    assert.doesNotMatch(prompt, /Разбери остановку конвейера/u);
    assert.match(prompt, /Не повторяй прежний полный разбор/u);
    assert.match(prompt, /Не задавай отвеченные вопросы снова/u);
    assert.match(prompt, /Новый вопрос нужен только если без ответа человека дальше нельзя/u);
    assert.doesNotMatch(prompt, /Нужен хотя бы вопрос или предложение/u);
    assert.deepEqual(contents.answeredQuestions, [{
      question: result.questions[0].text,
      answer: 'После следующего плана.',
    }]);
  }
});

test('старый диалог восстанавливает пары вопрос/ответ и сохраняет многострочный ответ целиком', async (t) => {
  const fx = await fixture(t);
  const answer = 'После плана.\n\nСначала проверим изменения.';

  fx.doc.operations = [{
    id: 'first',
    kind: 'start',
    result,
  }, { id: 'answer', kind: 'discuss' }];
  fx.doc.messages.push({
    author: 'human',
    turnId: 'answer',
    text: `${result.questions[0].text}\n\n${answer}`,
  });
  fx.doc.messages.push({ author: 'human', text: 'Произвольный\n\nтекст' });
  fx.doc.result = result;

  const prompt = buildConversationPrompt(fx.doc, fx.context, 'discuss');
  const contents = JSON.parse(prompt.split('\n\n').at(-1));

  assert.deepEqual(contents.answeredQuestions, [{ question: result.questions[0].text, answer }]);
  assert.deepEqual(contents.humanDecisions, ['Произвольный\n\nтекст']);
  assert.deepEqual(contents.lastResult.questions, []);
});

test('повтор отвеченного вопроса снимается с новым id; другой вопрос с прежним id остаётся', async (t) => {
  const fx = await fixture(t);

  fx.doc.operations.push({
    kind: 'discuss',
    answeredQuestion: {
      questionId: 'q',
      question: result.questions[0].text,
      answer: 'Утром.',
    },
  });

  for (const withNewQuestion of [true, false]) {
    const stored = await fx.store.read('7', fx.doc.id);

    if (withNewQuestion === false) {
      await fx.store.update('7', fx.doc.id, (doc) => {
        doc.operations[0].outcome = 'running';
      });
    }

    const reply = {
      ...result,
      questions: [
        {
          ...result.questions[0],
          id: 'repeated',
          text: '  УТОЧНИТЕ время остановки. ',
        },
        ...(withNewQuestion ? [{ ...result.questions[0], text: 'Журнал сохранился?' }] : []),
      ],
    };

    await runArbiterConversation({
      ...fx,
      operationId: 'turn',
      intent: 'discuss',
      input: {},
      executor: { run: async () => ({ reply: `<arbiter-result>${JSON.stringify(reply)}</arbiter-result>` }) },
      readCurrent: async () => fx.context,
    });

    const saved = await fx.store.read('7', stored.id);

    assert.equal(saved.state, 'awaiting_user');
    assert.deepEqual(saved.result.questions.map((row) => row.text),
      withNewQuestion ? ['Журнал сохранился?'] : []);
    assert.equal(saved.result.nextStep, withNewQuestion ? 'answer_questions' : 'continue_discussion');
  }
});

test('проверенный auto доходит до исполнителя и разбор сохраняет результат', async (t) => {
  const fx = await fixture(t);
  const modes = [];
  const target = await resolveArbiterTarget({
    modelRef: { provider: 'test', model: 'arbiter' },
    modelsRegistry: async () => ({ test: [{ id: 'arbiter' }] }),
    resolveRef: resolveModelRef,
    executorResolver: async () => ({
      modes: () => [{ id: 'auto' }],
      run: async (input) => {
        assert.equal(input.chatKey, `arbiter:${fx.doc.id}:turn`);
        assert.equal(input.sessionId, null);
        await input.onSessionCreated('service-session');
        modes.push(input.permissionMode);

        return { reply: framedResult };
      },
    }),
  });

  assert.equal(target.ok, true);

  await runArbiterConversation({
    ...fx,
    operationId: 'turn',
    input: { permissionMode: target.permissionMode },
    executor: target.executor,
    readCurrent: async () => fx.context,
  });

  assert.deepEqual(modes, ['auto']);
  assert.equal((await fx.store.read('7', fx.doc.id)).state, 'awaiting_user');
});

test('GLM выполняет разбор в auto через настоящий адаптер и процесс фикстуры', async (t) => {
  const fx = await fixture(t);
  const runtime = await createGlmFakeRuntime(t, {
    updates: [{ sessionUpdate: 'agent_message_chunk', content: { text: framedResult } }],
  });
  const model = '["zai","glm-5.3"]';
  const target = await resolveArbiterTarget({
    config: runtime.config,
    modelRef: { provider: 'glm', model },
    modelsRegistry: async () => ({ glm: [{ id: model }] }),
    resolveRef: resolveModelRef,
    executorResolver: async () => runtime.adapter,
  });

  assert.equal(target.ok, true);

  await runArbiterConversation({
    ...fx,
    operationId: 'turn',
    input: {
      config: runtime.config,
      cwd: runtime.project,
      extraDirs: [],
      model: target.ref.model,
      permissionMode: target.permissionMode,
      providerSettings: {},
    },
    executor: target.executor,
    readCurrent: async () => fx.context,
  });

  const saved = await fx.store.read('7', fx.doc.id);

  assert.equal(saved.state, 'awaiting_user', JSON.stringify(saved.messages));
  assert.equal(saved.result.summary, result.summary);
  assert.ok(runtime.children.length > 0, 'Адаптер должен запустить процесс GLM');
});

test('отклонения оформления GLM сохраняют вопросы и предложения без повтора модели', async (t) => {
  const fx = await fixture(t);
  let calls = 0;
  const reply = {
    ...result,
    questions: [{
      ...result.questions[0],
      options: [{
        id: 'known',
        label: 'Причина известна',
        description: 'Есть журнал.',
      }],
    }],
    proposals: [{
      id: 'diagnose',
      kind: 'diagnose',
      label: 'Проверить журнал',
      expectedResult: 'Подтверждение причины.',
      diagnosticInstruction: 'Прочитай журнал.',
    }],
  };

  await runArbiterConversation({
    ...fx,
    operationId: 'turn',
    input: {},
    executor: { run: async () => {
      calls += 1;

      return { reply: `<arbiter-result>${JSON.stringify(reply)}</arbiter-result>` };
    } },
    readCurrent: async () => fx.context,
  });

  const saved = await fx.store.read('7', fx.doc.id);

  assert.equal(calls, 1);
  assert.equal(saved.state, 'awaiting_user');
  assert.equal(saved.operations[0].outcome, 'completed');
  assert.deepEqual(saved.result.questions[0].options, [{ id: 'known', label: 'Причина известна' }]);
  assert.equal(saved.result.proposals[0].explanation, 'Подтверждение причины.');
  assert.equal(saved.result.proposals[0].recommended, false);
});

test('публичный текст сохранён до завершения executor; fallback не повторяет кадр', async (t) => {
  const fx = await fixture(t);
  let finish;
  let callbacks;
  const held = new Promise((resolve) => {
    finish = resolve;
  });
  const running = runArbiterConversation({
    ...fx,
    operationId: 'turn',
    input: {},
    executor: {
      run: async (input) => {
        callbacks = input;

        return held;
      }
    },
    readCurrent: async () => fx.context,
    flushMs: 1
  });

  const deadline = Date.now() + 1000;

  while (!callbacks && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }

  assert.equal(Boolean(callbacks), true, 'runner должен начать executor');

  const text = '<arbiter-message>Читаю журнал.</arbiter-message>';

  callbacks.onAssistantMessage({
    assistantMessageId: 'source',
    text,
    sourceRevision: 2,
    complete: false
  });
  callbacks.onAssistantMessage({
    assistantMessageId: 'source',
    text: 'PRIVATE',
    sourceRevision: 1,
    complete: false
  });
  // Сброс публичного текста ждём по условию, а не фиксированной паузой:
  // под параллельной нагрузкой таймер сброса может опоздать.
  const flushed = Date.now() + 2000;
  let page = await fx.store.read('7', fx.doc.id);

  while (!page.messages.length && Date.now() < flushed) {
    await new Promise((resolve) => setTimeout(resolve, 1));
    page = await fx.store.read('7', fx.doc.id);
  }

  assert.equal(page.messages[0].text, 'Читаю журнал.');
  finish({ reply: text + framedResult });
  await running;

  const final = await fx.store.read('7', fx.doc.id);

  assert.equal(final.state, 'awaiting_user');
  assert.equal(final.result.summary, result.summary);
  assert.equal(final.messages.filter((row) => row.text === 'Читаю журнал.').length, 1);
  callbacks.onAssistantMessage({
    assistantMessageId: 'source',
    text: 'Поздний',
    sourceRevision: 3
  });
  assert.equal((await fx.store.read('7', fx.doc.id)).revision, final.revision);
});

test('невалидный result и timeout сохраняют публичный текст без активных действий', async (t) => {
  for (const timeout of [false, true]) {
    const fx = await fixture(t);

    await runArbiterConversation({
      ...fx,
      operationId: 'turn',
      input: {},
      flushMs: 1,
      timeoutMs: 15,
      executor: {
        run: async (input) => {
          input.onAssistantMessage({
            assistantMessageId: 'source',
            sourceRevision: 1,
            text: '<arbiter-message>Успел прочитать часть журнала.</arbiter-message>',
            complete: true
          });
          input.onAssistantMessage({
            assistantMessageId: 'partial',
            sourceRevision: 1,
            text: '<arbiter-message>Начал следующую проверку',
            complete: false,
          });

          return timeout ? new Promise(() => { }) : { reply: '<arbiter-result>{"shell":"rm"}' };
        }
      },
      readCurrent: async () => fx.context
    });

    const final = await fx.store.read('7', fx.doc.id);

    assert.equal(final.state, 'interrupted');
    assert.equal(final.result, null);
    assert.equal(final.messages.find((row) => row.sourceId === 'source').status, 'complete');
    assert.equal(final.messages.find((row) => row.sourceId === 'partial').status, 'interrupted');
    assert.equal(typeof final.operations[0].message, 'string');
    assert.match(final.messages.map((row) => row.text).join('\n'), /Успел прочитать часть/);
    assert.equal(final.messages.some((row) => row.text.includes('"shell"')), false);
  }
});

test('смена exact остановки оставляет итог только для чтения', async (t) => {
  const fx = await fixture(t);

  await runArbiterConversation({
    ...fx,
    operationId: 'turn',
    input: {},
    executor: { run: async () => ({ reply: framedResult }) },
    readCurrent: async () => null
  });

  assert.equal((await fx.store.read('7', fx.doc.id)).state, 'stale');
});
