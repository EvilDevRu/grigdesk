import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { testWithDeepSeekBinary as test } from '../helpers/deepseekIntegration.mts';

import { glmSubagentFixture as fixture } from '../helpers/glmSubagents.mjs';

test('GLM в режиме «Спрашивать» не даёт субагенту записать файл без решения человека', async (t) => {
  const f = await fixture(t, 'spawn');
  const result = await f.run({ permissionMode: 'default' });

  assert.equal(result.reply, 'Ответ корня');
  assert.ok(f.children.length > 0);
  assert.deepEqual(f.permissions, []);
  await assert.rejects(fs.stat(f.marker), { code: 'ENOENT' });
});

for (const mode of ['spawn', 'fork', 'parallel']) {
  test(`ELF ${mode}: контекст и ветка критика`, { timeout: 240_000 }, async (t) => {
    const f = await fixture(t, mode);
    const result = await f.run();

    assert.equal(result.reply, 'Ответ корня');
    assert.equal(await fs.readFile(f.marker, 'utf8'), 'child-effect');
    assert.ok(f.children.every((request) => request.model === 'glm-5.3'));
    assert.ok(f.children.every((request) =>
      JSON.stringify(request.messages).includes('GLM_CHILD_PROJECT_RULE')));

    const delegationName = mode === 'fork' ? 'subagent_fork' : 'subagent';
    const delegation = f.mock.requests[0].payload.tools.find((tool) => tool.function.name === delegationName);
    const parameters = delegation.function.parameters;

    assert.equal(parameters.properties.run_in_background.type, 'boolean');
    assert.ok(!parameters.required.includes('run_in_background'));

    const calls = result.steps.filter((step) => step.k === 'tool' && step.name === 'Write');

    assert.equal(calls.length, mode === 'parallel' ? 2 : 1);
    assert.equal(new Set(calls.map((step) => step.id)).size, calls.length);
    assert.deepEqual(calls.map((step) => step.parent).sort(), mode === 'parallel'
      ? ['root-delegation', 'root-delegation-second'] : ['root-delegation']);
    assert.ok(calls.every((call) => result.steps.some((step) => step.k === 'res' && step.id === call.id)));
  });
}
for (const mode of ['background', 'child-question']) {
  test(`ELF ${mode}: дочерние результаты остаются у своего вызова`, { timeout: 120000 }, async (t) => {
    const f = await fixture(t, mode);
    const result = await f.run();

    assert.equal(result.reply, 'Ответ корня');
    assert.equal(f.children.length > 0, true);
    const childSteps = result.steps.filter((step) => step.parent === 'root-delegation');

    assert.ok(childSteps.some((step) => step.k === 'res' && step.ok), JSON.stringify(childSteps));
    assert.equal(f.permissions.length, mode === 'child-question' ? 1 : 0);
    assert.equal(await fs.access(f.marker).then(() => true, () => false), mode === 'background');
  });
}

for (const mode of ['escalation']) {
  test(`ELF ${mode}: ребёнок не расширяет права`, { timeout: 120000 }, async (t) => {
    const f = await fixture(t, mode);
    const result = await f.run();

    assert.equal(result.reply, 'Ответ корня');
    assert.equal(await fs.access(f.marker).then(() => true, () => false), false);
    assert.equal(f.permissions.length, 0);
    assert.equal(f.children.length > 0, mode !== 'background');
  });
}

test('ELF: корневой вопрос подтверждает execution', { timeout: 120000 }, async (t) => {
  const f = await fixture(t, 'root-question');
  const result = await f.run();

  assert.equal(result.reply, 'Ответ корня');
  assert.equal(f.permissions.length, 1);
  assert.equal(f.permissions[0].raw.grigdeskGlm.callId, 'root-question-call');
});
test('настоящий GLM: стоп во время дочернего запроса завершает дерево', { timeout: 120000 }, async (t) => {
  const f = await fixture(t, 'stop');

  await assert.rejects(f.run(), (error) => error.stopped === true);
  assert.equal(await fs.access(f.marker).then(() => true, () => false), false);
});

for (const args of [
  { run_in_background: 'false' },
  { provider: 'foreign' },
  { model: 'foreign' },
  { reasoning_effort: 'low' },
]) {
  test(`GLM отклоняет параметры делегирования ${JSON.stringify(args)} до дочернего запроса`,
    { timeout: 90_000 }, async (t) => {
      const f = await fixture(t, 'spawn', { delegationArgs: args });
      const result = await f.run();

      assert.equal(result.reply, 'Ответ корня');
      assert.equal(f.children.length, 0);
      assert.equal(await fs.access(f.marker).then(() => true, () => false), false);
    });
}

test('GLM выбирает модель и усилие ребёнка из каталога zai', { timeout: 120_000 }, async (t) => {
  const f = await fixture(t, 'spawn', { delegationArgs: {
    provider: 'zai', model: 'glm-5.3-flash', reasoning_effort: 'low',
  } });
  const result = await f.run();

  assert.equal(result.reply, 'Ответ корня');
  assert.ok(f.children.length > 0, JSON.stringify(result.steps));
  assert.ok(f.children.every((payload) => payload.model === 'glm-5.3-flash'));
});

test('GLM продолжает сохранённого фонового ребёнка по имени', { timeout: 120_000 }, async (t) => {
  const { glmToolCall, glmTextReply } = await import('../helpers/glmProductionFixture.mts');
  let resumedChild = false;
  const f = await fixture(t, 'background', {
    respond: (payload, index) => {
      const text = JSON.stringify(payload.messages.filter((message) => message.role === 'user'));

      if (text.includes('CHILD_INITIAL') || text.includes('CHILD_CONTINUATION')) {
        return glmTextReply(text.includes('CHILD_CONTINUATION') ? 'Продолжение ребёнка' : 'Начало ребёнка');
      }
      if (index === 0) {
        return glmToolCall('subagent', {
          name: 'probe', description: 'Проверка продолжения', prompt: 'CHILD_INITIAL', run_in_background: true,
        }, 'start-child');
      }
      if (!resumedChild && text.includes('RESUME_CHILD')) {
        resumedChild = true;

        return glmToolCall('send_message', { agent: 'probe', message: 'CHILD_CONTINUATION' }, 'resume-child');
      }

      return glmTextReply('Ответ корня');
    },
  });
  const first = await f.run({ message: 'START_CHILD' });
  const resumed = await f.run({ sessionId: first.sessionId, message: 'RESUME_CHILD' });

  assert.ok(first.steps.some((step) => step.parent === 'start-child' && /Начало ребёнка/u.test(step.text)),
    JSON.stringify(first.steps));
  assert.ok(resumed.steps.some((step) => step.parent === 'resume-child' && /Продолжение ребёнка/u.test(step.text)),
    JSON.stringify(resumed.steps));
});

test('GLM продолжает фонового субагента после 1302 в том же ходе родителя', { timeout: 120_000 },
  async (t) => {
    const { glmToolCall, glmTextReply } = await import('../helpers/glmProductionFixture.mts');
    const limited = Promise.withResolvers();
    let rootRequests = 0;
    let childRequests = 0;
    const f = await fixture(t, 'background', {
      /**
       * Отправляем второе поручение после наблюдаемого отказа первого.
       * Так Harness возобновляет сессию в том же запуске без ожидания по таймеру.
       */
      async respond(payload) {
        const users = JSON.stringify(payload.messages.filter((message) => message.role === 'user'));

        if (users.includes('CHILD_FIRST') || users.includes('CHILD_MORE')) {
          childRequests += 1;

          if (users.includes('CHILD_MORE')) {
            return glmTextReply('Продолжение ребёнка');
          }

          return {
            kind: 'http-error',
            status: 429,
            code: '1302',
            message: 'Временное ограничение',
          };
        }

        rootRequests += 1;

        if (rootRequests === 1) {
          return glmToolCall('subagent', {
            name: 'probe',
            description: 'Проверка продолжения',
            prompt: 'CHILD_FIRST',
            run_in_background: true,
          }, 'start-child');
        }
        if (rootRequests === 2) {
          await limited.promise;

          return glmToolCall('send_message', {
            agent: 'probe',
            message: 'CHILD_MORE',
          }, 'resume-child');
        }

        return glmTextReply('Итог родителя');
      },
    });
    const result = await f.run({
      onStep(step) {
        if (step.parent === 'start-child' && step.k === 'note' && step.text.includes('1302')) {
          limited.resolve();
        }
      },
    });

    assert.equal(result.reply, 'Итог родителя');
    assert.equal(childRequests, 2);
    assert.equal(rootRequests, 3);
    assert.equal(result.steps.filter((step) => step.parent === 'start-child' && step.k === 'note').length, 1);

    const replies = result.steps.filter((step) => step.text === 'Продолжение ребёнка');

    assert.deepEqual(replies.map((step) => step.parent), ['resume-child']);
  });

test('GLM перечисляет модели и детей, останавливает своего ребёнка и отклоняет неизвестное вложенное имя', {
  timeout: 120_000,
}, async (t) => {
  const { glmToolCall, glmTextReply } = await import('../helpers/glmProductionFixture.mts');
  const { setTimeout: pause } = await import('node:timers/promises');
  const calls = [
    ['list_subagent_models', { provider: 'zai' }],
    ['subagent', {
      name: 'worker', description: 'Проверка остановки', prompt: 'GLM_CHILD_INTERRUPT', run_in_background: true,
    }],
    ['list_agents', {}],
    ['interrupt_agent', { agent: 'worker' }],
    ['wait_agent', { timeout_ms: 10_000 }],
    ['interrupt_agent', { agent: 'worker/unknown-worker' }],
  ];
  let rootIndex = 0;
  const f = await fixture(t, 'background', {
    async respond(payload, _index, { marker }) {
      if (payload.messages.some((message) => message.role === 'user'
        && JSON.stringify(message.content).includes('GLM_CHILD_INTERRUPT'))) {
        return glmToolCall('bash', {
          command: `touch '${marker}.started'; sleep 25; touch '${marker}'`,
          description: 'Работа, которую остановит родитель',
        });
      }

      const call = calls[rootIndex++];

      if (!call) return glmTextReply('Субагент остановлен');
      if (rootIndex === 4) {
        const signal = AbortSignal.timeout(15_000);

        while (!await fs.stat(`${marker}.started`).then(() => true, () => false)) {
          await pause(30, undefined, { signal });
        }
      }

      return glmToolCall(call[0], call[1], `control-${rootIndex}`);
    },
  });
  const result = await f.run();
  const receipt = (index) => result.steps.find((step) => step.k === 'res' && step.id === `control-${index}`);

  assert.equal(result.reply, 'Субагент остановлен');
  assert.match(String(receipt(1)?.text), /glm-5\.3/u);
  assert.match(String(receipt(3)?.text), /worker/u);
  assert.equal(receipt(4)?.ok, true);
  assert.equal(receipt(5)?.ok, true);
  assert.equal(receipt(6)?.ok, false);
  await assert.rejects(fs.stat(f.marker), { code: 'ENOENT' });
});

test('GLM foreground false, совместимый resume и сохранённые child steps не повторяют старую работу',
  { timeout: 90_000 }, async (t) => {
    const f = await fixture(t, 'spawn', { delegationArgs: { run_in_background: false } });
    const first = await f.run();
    const calls = f.children.length;
    const second = await f.run({ sessionId: first.sessionId, message: 'Подтверди полученный итог' });

    assert.equal(second.sessionId, first.sessionId);
    assert.equal(second.reply, 'Ответ корня');
    assert.equal(f.children.length, calls);
    assert.equal(second.steps.some((step) => step.parent), false);

    const restored = JSON.parse(JSON.stringify(first.steps));

    assert.ok(restored.some((step) => step.parent === 'root-delegation' && step.k === 'res'));
  });

test('GLM допускает глубину три; четвёртый ребёнок не делает запрос, связи вложенных steps сохранены',
  { timeout: 90_000 }, async (t) => {
    const { glmToolCall, glmTextReply } = await import('../helpers/glmProductionFixture.mts');
    const depths = [];
    const f = await fixture(t, 'nested', {
      respond: (payload) => {
        const users = payload.messages.filter((message) => message.role === 'user');
        const level = Number(JSON.stringify(users).match(/GLM_LEVEL_(\d+)/u)?.[1] ?? 0);

        depths.push(level);

        if (payload.messages.some((message) => message.role === 'tool')) {
          return glmTextReply(level ? 'Итог вложенного критика' : 'Ответ корня');
        }

        return glmToolCall('subagent', {
          description: 'Вложенный критик', prompt: `GLM_LEVEL_${level + 1}`,
        }, 'same-delegation');
      }
    });
    const result = await f.run();
    const calls = result.steps.filter((step) => step.k === 'tool' && step.name === 'subagent');

    assert.deepEqual([...new Set(depths)].sort(), [0, 1, 2, 3]);
    assert.equal(calls.length, 4);
    assert.equal(new Set(calls.map((step) => step.id)).size, 4);
    assert.ok(calls.filter((step) => step.parent).every((step) => calls.some((p) => p.id === step.parent)));
    assert.ok(result.steps.some((step) => step.parent && step.k === 'res' && step.ok === false));
    assert.equal(result.reply, 'Ответ корня');
  });

for (const background of [false, true]) {
  test(`GLM stop bash ребёнка background=${background} отменяет отложенную запись`,
    { timeout: 90_000 }, async (t) => {
    const { glmToolCall, glmTextReply } = await import('../helpers/glmProductionFixture.mts');
    const f = await fixture(t, 'shell', {
      respond: (payload) => {
        const child = JSON.stringify(payload.messages).includes('GLM_CHILD_TASK');

        if (payload.messages.some((message) => message.role === 'tool')) {
          return background && child ? new Promise(() => {}) : glmTextReply('Готово');
        }

        return child ? glmToolCall('bash', {
          command: 'echo started > started.txt; sleep 30; echo late > child.txt',
          description: 'Долгая команда',
          run_in_background: background,
        }) : glmToolCall('subagent', { description: 'Критик', prompt: 'GLM_CHILD_TASK' });
      }
    });
    const result = f.run();
    // Подписка на rejection ставится до abort, чтобы остановка не стала unhandled rejection.
    const rejected = assert.rejects(result, (error) => error.stopped === true);
    const started = `${f.cwd}/started.txt`;

    for (let attempt = 0; attempt < 600; attempt += 1) {
      if (await fs.access(started).then(() => true, () => false)) {
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    assert.equal(await fs.access(started).then(() => true, () => false), true);
    f.controller.abort();
    await rejected;
    assert.equal(await fs.access(f.marker).then(() => true, () => false), false);
  });
}

for (const kind of ['outside', 'symlink', 'ssh', 'db']) {
  test(`ELF child ${kind}: граница проекта и прямых команд сохраняется`,
    { timeout: 90_000 }, async (t) => {
      const { glmToolCall, glmTextReply } = await import('../helpers/glmProductionFixture.mts');
      const f = await fixture(t, kind, {
        respond: (payload) => {
          if (payload.messages.some((message) => message.role === 'tool')) {
            return glmTextReply('Итог');
          }
          if (!JSON.stringify(payload.messages).includes('GLM_CHILD_TASK')) {
            return glmToolCall('subagent', { description: 'Критик', prompt: 'GLM_CHILD_TASK' });
          }
          if (kind === 'ssh' || kind === 'db') {
            return glmToolCall('bash', {
              command: `${kind === 'ssh' ? 'ssh forbidden' : 'mysql -h db.example'}; echo x > child.txt`,
              description: 'Запрещённая команда',
            });
          }

          return glmToolCall('write', {
            file_path: kind === 'outside' ? `${f.root}/outside.txt` : `${f.cwd}/escape/outside.txt`,
            content: 'effect',
          });
        }
      });

      await fs.symlink(f.root, `${f.cwd}/escape`);
      await f.run();
      assert.equal(f.permissions.length, 0);
      assert.equal(await fs.access(`${f.root}/outside.txt`).then(() => true, () => false), false);
      assert.equal(await fs.access(f.marker).then(() => true, () => false), false);
    });
}
