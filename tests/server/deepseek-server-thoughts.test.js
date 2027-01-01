import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { STEP_THINK_LIMIT } from '../../server/src/lib/chat/streamSteps.ts';
import { classifyTurnFailure } from '../../server/src/lib/chat/turnFailures.ts';
import { DSH_TURN_FAILURE_RULES } from '../../server/src/lib/deepseek/turnFailureRules.ts';
import { DeepSeekWebClient } from '../../server/src/lib/deepseek/serverClient.ts';
import { readSessionCommands } from '../../server/src/lib/deepseek/sessionCommands.ts';
import { runDeepSeekServerTurn, storageMessageId } from '../../server/src/lib/deepseek/serverTurn.ts';
import { createGlmGoalTurn } from '../../server/src/lib/glm/goalTurn.ts';
import { createGlmTreeObserver } from '../../server/src/lib/glm/treeObserver.ts';
import { GLM_GATE_REVISION, glmGateHash } from '../../shared/node/glmGateProtocol.ts';

const requireServer = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = requireServer('fastify');
const websocket = requireServer('@fastify/websocket');

test('DSH передаёт все доступные навыки большой сессии без дублей и путей', async () => {
  const skills = Array.from({ length: 300 }, (_, index) => ({
    name: 'review-' + index,
    description: 'Проверка ' + index,
    path: '/private',
  }));
  const client = {
    async rpc(method) {
      return method === 'skills/list' ? { skills: [...skills, skills[0]] } : [];
    },
  };
  const catalog = await readSessionCommands(client, 'session');

  assert.deepEqual(catalog.skills.map((skill) => skill.cmd), skills.map((skill) => '/' + skill.name));
  assert.ok(catalog.skills.every((skill) => skill.kind === 'skill' && !('path' in skill)));
});

function streamChunk(chunk, attemptId = 'attempt-1') {
  return {
    type: 'assistant-stream',
    frame: {
      type: 'chunk',
      attemptId,
      chunk,
    },
  };
}

function thought(text, index = 0, attemptId = 'attempt-1') {
  return streamChunk({
    type: 'reasoning-delta',
    index,
    text,
  }, attemptId);
}

function thoughtEnd(text, index = 0, attemptId = 'attempt-1') {
  return streamChunk({
    type: 'block-end',
    index,
    block: { type: 'reasoning', text },
  }, attemptId);
}

function wireEvent(type, data = {}) {
  return { type: 'event', event: { type, data } };
}

/**
 * Настоящий web-адаптер читает синтетические кадры через HTTP и WebSocket DSH.
 * Проверяем и итоговую ленту, и каждый транслированный шаг без запуска модели.
 */
async function runWire(
  t,
  frames,
  reason = { kind: 'completed' },
  {
    snapshot = { type: 'snapshot', records: [] },
    observeProgress,
    goal = false,
    createObserver,
    turn = 1,
    commandOptions = {},
    commandRpc,
  } = {},
) {
  const app = Fastify();
  const subscriptions = new Map();
  const broadcast = [];
  const messages = [];
  const progress = [];
  const metadata = [];

  await app.register(websocket);
  t.after(() => app.close());

  const send = (subscription, value) => {
    subscription.socket.send(JSON.stringify({
      type: 'item',
      streamId: subscription.streamId,
      value,
    }));
  };

  app.get('/', (_request, reply) => reply
    .header('set-cookie', 'fixture=valid; HttpOnly').code(303).send());
  app.post('/api/*', async (request) => {
    const body = request.body;
    let value = (await commandRpc?.(body.method, body.payload?.args)) ?? {};

    if (body.method === 'session/create') {
      value = { sessionId: 'fixture-session' };
    }

    if (body.method === 'session/prompt') {
      value = { accepted: true };
      queueMicrotask(() => {
        const follow = subscriptions.get('session/follow');
        let seq = snapshot.cursor ?? -1;
        const timeline = [
          wireEvent('turn/start', { turn }),
          ...frames,
          wireEvent('turn/end', { turn, reason }),
        ];

        for (const frame of timeline) {
          if (frame.type === 'event') {
            send(follow, { ...frame, event: { ...frame.event, seq: ++seq } });
            continue;
          }

          send(follow, frame);
        }
      });
    }

    return {
      type: 'server-response',
      rpcId: body.rpcId,
      result: { ok: true, value },
    };
  });
  app.get('/api/remote.mux', { websocket: true }, (socket) => {
    socket.on('message', (raw) => {
      const frame = JSON.parse(String(raw));

      if (frame.type !== 'open') {
        return;
      }

      const subscription = { socket, streamId: frame.streamId };

      subscriptions.set(frame.endpoint, subscription);
      send(subscription, frame.endpoint === 'session/follow'
        ? snapshot
        : { type: 'ready', clientId: 'fixture-client' });
    });
  });
  await app.listen({ host: '127.0.0.1', port: 0 });

  const client = await DeepSeekWebClient.authenticate(`${app.listeningOrigin}/?token=fixture`);
  const result = await runDeepSeekServerTurn({
    bin: '/bin/true',
    overlayPath: '/unused',
    cwd: '/tmp',
    env: {},
    message: 'Проверь ленту.',
    ...commandOptions,
    onStep: (step) => broadcast.push(step),
    onAssistantMessage: (event) => messages.push(event),
    onProgress: (tokens, info = {}) => {
      progress.push({ tokens, ...info });
      observeProgress?.({
        tokens,
        messages,
        broadcast,
      });
    },
    onRunMetadata: (value) => metadata.push(value),
    createObserver,
    ...(goal ? { variant: {
      labels: { stopped: 'stopped', blocked: 'blocked', modelError: 'error', action: 'tool', source: 'GLM' },
      autoApprove: () => false,
      classifyModelError: () => null,
      goal: createGlmGoalTurn(),
    } } : {}),
    startServer: async () => ({ client, stop: async () => {} }),
  }).catch((error) => error);

  return {
    result,
    broadcast,
    messages,
    progress,
    metadata,
  };
}

const compactCommand = {
  name: 'compact',
  definitionId: '@deepseek-ai/dsh-command-compact',
  description: 'Сжать контекст',
};

test('DSH читает каталоги сессии и сжимает нативно без отправки текста', async (t) => {
  const calls = new Map();
  const snapshots = [];
  const id = 'fixture-session';
  const { result } = await runWire(t, [], undefined, {
    commandOptions: {
      sessionId: id,
      preferNativeCompact: true,
      onCommandCatalog: (sessionId, catalog) => snapshots.push({ sessionId, catalog }),
    },
    // Заглушка различает методы на настоящей границе HTTP. Путь навыка
    // доступен только процессу DSH, в снимок редактора он не попадёт.
    commandRpc(method, args) {
      calls.set(method, args);

      if (method === 'commands/list') {
        return [compactCommand, { name: 'export' }, { name: 'bad/path' }];
      }

      if (method === 'skills/list') {
        return { skills: [{
          name: 'local',
          description: 'Мой\nнавык',
          path: '/private',
        }] };
      }

      if (method === 'commands/execute') {
        return { result: { kind: 'success', sourceEventSeq: 22 } };
      }
    },
  });

  assert.equal(result.nativeCompact, true, result.message);
  assert.equal(result.sessionId, id);
  assert.equal(result.emptyRun, undefined);
  assert.equal(calls.has('session/prompt'), false);
  assert.deepEqual(calls.get('commands/list'), { agentId: id });
  assert.deepEqual(calls.get('skills/list'), { request: { sessionId: id } });
  assert.deepEqual(calls.get('commands/execute'), {
    agentId: id,
    line: '/compact',
    submittedAttachments: [],
  });
  assert.deepEqual(snapshots, [{
    sessionId: id,
    catalog: {
      commands: [{
        cmd: '/compact',
        desc: 'Сжать контекст',
        run: 'prompt',
      }, {
        cmd: '/export',
        desc: '',
        run: 'none',
      }],
      skills: [{
        cmd: '/local',
        desc: 'Мой навык',
        run: 'prompt',
        kind: 'skill',
      }],
    },
  }]);
});

test('DSH включает план через подтверждённый RPC перед исходным вопросом', async (t) => {
  const calls = [];
  const { result } = await runWire(t, [], undefined, {
    commandOptions: {
      userMessage: '/plan проверка',
      userCommand: '/plan',
      onCommandCatalog: () => {},
    },
    // Команда и текст идут двумя запросами. Только успешный ответ на первый
    // разрешает последующую отправку вопроса в выбранном режиме.
    commandRpc(method, args) {
      if (method === 'commands/list') {
        return [{ name: 'plan', definitionId: '@deepseek-ai/dsh-plan-mode' }];
      }

      if (method === 'session/prompt' || method === 'commands/execute') {
        calls.push(args.line || method);
      }

      return { result: { kind: 'success' } };
    },
  });

  assert.equal(result.stopReason, 'completed', result.message);
  assert.deepEqual(calls, ['/plan', 'session/prompt']);
});

test('DSH отправляет обычный вопрос до ответа замедлившегося каталога', async (t) => {
  const calls = [];
  const { result } = await runWire(t, [], undefined, {
    commandOptions: {
      userMessage: 'Проверь файл',
      onCommandCatalog: (sessionId) => calls.push(sessionId),
    },
    async commandRpc(method) {
      if (method === 'commands/list') {
        await delay(1000);
        calls.push('каталог');
        return [compactCommand];
      }

      if (method === 'session/prompt') {
        calls.push(method);
      }
    },
  });

  assert.equal(result.stopReason, 'completed', result.message);
  assert.deepEqual(calls, ['session/prompt', 'каталог', 'fixture-session']);
});

for (const directive of ['/plan', '/plan off']) {
  test(`DSH выполняет ${directive} без запроса модели`, async (t) => {
    const calls = [];
    const { result } = await runWire(t, [], undefined, {
      commandOptions: {
        userMessage: directive,
        userCommand: '/plan',
      },
      async commandRpc(method, args) {
        if (method === 'commands/list') {
          await delay(20);
          calls.push(method);
          return [{ name: 'plan', definitionId: '@deepseek-ai/dsh-plan-mode' }];
        }

        if (method === 'commands/execute' || method === 'session/prompt') {
          calls.push(args.line || method);
        }

        return { result: { kind: 'success', text: 'Режим изменён.' } };
      },
    });

    assert.equal(result.stopReason, 'completed', result.message);
    assert.deepEqual(calls, ['commands/list', directive]);
    assert.equal(result.emptyRun, undefined);
  });
}

test('DSH не отправляет выбранный /plan без подтверждения режима', async (t) => {
  for (const reason of ['list', 'missing', 'execute', 'ordinary']) {
    const calls = [];
    const ordinary = reason === 'ordinary';
    const { result } = await runWire(t, [], undefined, {
      commandOptions: {
        userMessage: ordinary ? 'Проверь файл' : '/plan измени файл',
        userCommand: ordinary ? undefined : '/plan',
        onCommandCatalog: () => {},
      },
      /**
       * Отдельно имитируем недоступность списка, совпадение только по имени
       * и отказ переключения. Фиксируем все попытки отправить запрос модели.
       */
      commandRpc(method) {
        if (method === 'commands/list') {
          if (reason === 'list' || ordinary) {
            throw new Error('Каталог временно недоступен');
          }

          const definitionId = reason === 'missing' ? 'other' : '@deepseek-ai/dsh-plan-mode';

          return [{ name: 'plan', definitionId }];
        }

        if (method === 'session/prompt' || method === 'commands/execute') {
          calls.push(method);
        }

        return { result: { kind: 'error', text: 'Ошибка переключения' } };
      },
    });

    const expected = ordinary ? ['session/prompt'] : reason === 'execute' ? ['commands/execute'] : [];

    assert.equal(result instanceof Error, !ordinary, reason);

    if (reason === 'list' || reason === 'missing') {
      assert.equal(result.code, 'deepseek_plan_unavailable');
    }

    assert.deepEqual(calls, expected, reason);
  }
});

test('DSH не повторяет сжатие промптом после отказа команды или пустой истории', async (t) => {
  for (const response of [{ kind: 'error', text: 'Ошибка' }, { kind: 'success' }]) {
    const calls = [];
    const { result } = await runWire(t, [], undefined, {
      commandOptions: { sessionId: 'fixture-session', preferNativeCompact: true },
      commandRpc(method) {
        calls.push(method);

        return method === 'commands/list' ? [compactCommand] : { result: response };
      },
    });

    assert.ok(result instanceof Error);
    assert.equal(calls.filter((name) => name === 'commands/execute').length, 1);
    assert.equal(calls.includes('session/prompt'), false);
  }
});

test('DSH без штатной команды запрашивает выжимку и сохраняет пустой список навыков', async (t) => {
  const calls = [];
  const catalogs = [];
  const { result } = await runWire(t, [], undefined, {
    commandOptions: {
      sessionId: 'fixture-session',
      preferNativeCompact: true,
      onCommandCatalog: (_, catalog) => catalogs.push(catalog),
    },
    commandRpc(method) {
      calls.push(method);

      return method === 'commands/list' ? [{ name: 'compact', definitionId: 'other' }] : { skills: [] };
    },
  });

  assert.equal(result.nativeCompact, undefined);
  assert.equal(calls.includes('commands/execute'), false);
  assert.equal(calls.includes('session/prompt'), true);
  assert.deepEqual(catalogs, [{
    commands: [{
      cmd: '/compact',
      desc: '',
      run: 'none',
    }],
    skills: [],
  }]);
});

test('Цель GLM сохраняет запущенный транспорт до конца следующего раунда', async (t) => {
  const goal = { phase: 'active', maxGoalRounds: 2 };
  const frames = [
    wireEvent('goal/change', { operation: 'create', goal, roundsStarted: 0 }),
    wireEvent('turn/end', { reason: { kind: 'completed' } }),
    wireEvent('turn/start'),
    wireEvent('user/message', { source: { kind: 'goal', round: 1 } }),
    wireEvent('goal/change', { operation: 'complete', goal: { ...goal, phase: 'complete' }, roundsStarted: 1 }),
  ];

  const { broadcast, result } = await runWire(t, frames, undefined, { goal: true });

  assert.equal(result.stopReason, 'completed');
  assert.deepEqual(broadcast.filter((step) => step.label).map((step) => [step.label, step.phase, step.round]), [
    ['goalState', 'active', 0],
    ['goalRound', undefined, 1],
    ['goalState', 'complete', 1],
  ]);
});

test('Исчерпание цели между ходами завершает ожидание нативного раунда', async (t) => {
  const goal = { phase: 'active', maxGoalRounds: 1 };
  const frames = [
    wireEvent('goal/change', { operation: 'create', goal }),
    wireEvent('turn/end', { reason: { kind: 'completed' } }),
    wireEvent('goal/change', {
      operation: 'block',
      goal: { ...goal, phase: 'blocked', blockedReason: { code: 'round-limit', message: 'Лимит цели' } },
      roundsStarted: 1,
    }),
  ];

  const { broadcast, result } = await runWire(t, frames, undefined, { goal: true });

  assert.equal(result.stopReason, 'completed');
  assert.equal(broadcast.at(-1).text, 'Лимит цели');
});

test('web: сотни фрагментов дают одно размышление в ленте и трансляции', async (t) => {
  const fragments = Array.from({ length: 50 }, () => [
    'Нужно ', 'по', 'нять', ', ', 'что ', 'уже ', 'реали', 'зова', 'но', '. ',
  ]).flat();
  const text = fragments.join('');
  const frames = fragments.map((fragment) => thought(fragment));

  frames.splice(250, 0, streamChunk({ type: 'usage', usage: { outputTokens: 100 } }));
  frames.push(thoughtEnd(text), thoughtEnd(text), thought('запоздавшая дельта'));
  frames.push(streamChunk({
    type: 'block-end',
    index: 1,
    block: { type: 'text', text: 'Готово.' },
  }));

  const { result, broadcast, messages } = await runWire(t, frames);
  const expected = [text.trim()];

  assert.equal(result.reply, 'Готово.');
  assert.deepEqual(result.steps.filter((step) => step.k === 'think').map((step) => step.text), expected);
  assert.deepEqual(broadcast.filter((step) => step.k === 'think').map((step) => step.text), expected);
  assert.equal(broadcast.length, 2);
  assert.equal(result.steps.some((step) => step.truncated), false);
  assert.deepEqual(messages.map((message) => message.text), ['Готово.']);
});

test('web: границы ответа, инструмента и попытки сохраняют цельные размышления', async (t) => {
  const frames = [
    thought('Первый '),
    thought('блок'),
    thoughtEnd('Первый блок.'),
    streamChunk({
      type: 'text-delta',
      index: 1,
      text: 'Ответ.',
    }),
    thought('Перед ', 2),
    thought('инструментом.', 2),
    wireEvent('tool/call', {
      callId: 'read-1',
      name: 'read',
      arguments: '{}',
    }),
    thought('До смены попытки.', 3),
    { type: 'assistant-stream', frame: { type: 'start', attemptId: 'attempt-2' } },
    thought('Новая попытка.', 0, 'attempt-2'),
    thought('Другой блок.', 1, 'attempt-2'),
  ];
  const { result, broadcast } = await runWire(t, frames);

  assert.deepEqual(broadcast.map((step) => [step.k, step.k === 'tool' ? step.name : step.text]), [
    ['think', 'Первый блок.'],
    ['text', 'Ответ.'],
    ['think', 'Перед инструментом.'],
    ['tool', 'Read'],
    ['think', 'До смены попытки.'],
    ['think', 'Новая попытка.'],
    ['think', 'Другой блок.'],
  ]);
  assert.deepEqual(result.steps, broadcast);
});

test('web: размышление без block-end закрывается перед текстовой дельтой', async (t) => {
  const { broadcast } = await runWire(t, [
    thought('Проверил '),
    thought('файл.'),
    streamChunk({
      type: 'text-delta',
      index: 1,
      text: 'Ответ.',
    }),
  ]);

  assert.deepEqual(broadcast.map((step) => step.k), ['think', 'text']);
  assert.equal(broadcast[0].text, 'Проверил файл.');
});

test('web: пустые размышления пропускаются, длинный блок явно ограничен', async (t) => {
  const { result, broadcast } = await runWire(t, [
    thought('  \n'),
    thoughtEnd('  \n'),
    thought('я'.repeat(20_000), 1),
  ]);

  assert.equal(broadcast.length, 1);
  assert.equal(broadcast[0].text, `${'я'.repeat(STEP_THINK_LIMIT)}…`);
  assert.deepEqual(result.steps, broadcast);
});

test('web: ошибка и остановка сохраняют незакрытое размышление в трансляции', async (t) => {
  for (const reason of [
    { kind: 'error', error: { message: 'Ошибка сети' } },
    { kind: 'interrupted' },
  ]) {
    const { result, broadcast } = await runWire(t, [thought('Незавершённый '), thought('блок.')], reason);

    assert.deepEqual(broadcast.map((step) => step.text), ['Незавершённый блок.']);

    if (reason.kind === 'interrupted') {
      assert.equal(result.stopped, true);
    } else {
      assert.equal(result.deliveryFailure, true);
      assert.deepEqual(result.steps, broadcast);
    }
  }
});

function attemptFrame(type, attemptId, extra = {}) {
  return {
    type: 'assistant-stream',
    frame: {
      type,
      attemptId,
      ...extra,
    },
  };
}

function textDelta(text, attemptId = 'attempt-1') {
  return streamChunk({
    type: 'text-delta',
    index: 0,
    text,
  }, attemptId);
}

function textEnd(text, attemptId) {
  return streamChunk({
    type: 'block-end',
    index: 0,
    block: {
      type: 'text',
      text,
    },
  }, attemptId);
}

for (const kind of ['completed', 'interrupted']) {
  test(`DeepSeek/GLM: начало аргументов закрывает текст, поздний ${kind} его не повторяет`, async (t) => {
    const checkpoints = new Map();
    const frames = [
      attemptFrame('start', 'attempt-1'),
      textDelta('Сохраняю '),
      textDelta('документ.'),
      streamChunk({ type: 'usage', usage: { outputTokens: 101 } }),
      streamChunk({
        type: 'block-start',
        index: 1,
        blockType: 'tool-call',
      }, 'foreign-attempt'),
      streamChunk({ type: 'usage', usage: { outputTokens: 102 } }),
      streamChunk({
        type: 'block-start',
        index: 1,
        blockType: 'tool-call',
      }),
      streamChunk({
        type: 'tool-call-delta',
        index: 1,
        arguments: '{"content":',
      }),
      streamChunk({ type: 'usage', usage: { outputTokens: 103 } }),
      textEnd('Сохраняю документ.', 'attempt-1'),
      toolCall('write-1', 'write', { path: '/tmp/document.txt', content: 'Текст' }),
      attemptFrame('end', 'attempt-1', { outcome: { kind: 'committed' } }),
      attemptFrame('start', 'attempt-2'),
      textDelta('Документ сохранён.', 'attempt-2'),
      textEnd('Документ сохранён.', 'attempt-2'),
    ];
    const { messages } = await runWire(t, frames, { kind }, {
      observeProgress: ({ tokens, messages, broadcast }) => {
        checkpoints.set(tokens, structuredClone({ messages, broadcast }));
      },
    });

    for (const tokens of [101, 102]) {
      assert.deepEqual(checkpoints.get(tokens).messages.map((event) => event.complete), [false, false],
        'растущий текст и граница чужой попытки сохраняют открытый блок');
    }

    const early = checkpoints.get(103);
    const firstId = storageMessageId('attempt-1-0');
    const first = messages.filter((event) => event.assistantMessageId === firstId);

    assert.deepEqual(early.messages.map((event) => event.complete), [false, false, true]);
    assert.equal(early.messages.at(-1).text, 'Сохраняю документ.');
    assert.equal(early.messages.at(-1).assistantMessageId, firstId);
    assert.equal(early.broadcast.some((step) => step.k === 'tool'), false, 'целый вызов ещё не пришёл');
    assert.equal(first.filter((event) => event.complete).length, 1);
    assert.equal(messages.some((event) => event.abandoned), false);
    assert.equal(messages.at(-1).assistantMessageId, storageMessageId('attempt-2-0'));
    assert.equal(messages.at(-1).text, 'Документ сохранён.');
  });
}

test('web: конец брошенной попытки закрывает её черновик ответа', async (t) => {
  const { result, messages } = await runWire(t, [
    attemptFrame('start', 'attempt-1'),
    textDelta('Ответ до обр'),
    attemptFrame('end', 'attempt-1', {
      outcome: {
        kind: 'abandoned',
      },
    }),
    attemptFrame('start', 'attempt-2'),
    textDelta('Полный ответ.', 'attempt-2'),
    textEnd('Полный ответ.', 'attempt-2'),
  ]);
  const cut = messages.filter((event) => event.assistantMessageId === storageMessageId('attempt-1-0'));

  assert.equal(result.reply, 'Полный ответ.');
  assert.equal(cut.at(-1).abandoned, true);
  assert.equal(cut.at(-1).text, 'Ответ до обр');
  assert.equal(cut.some((event) => event.complete), false);
});

test('web: при возобновлении сессии черновик и резервный ответ получают новые id', async (t) => {
  const resume = () => runWire(t, [
    attemptFrame('start', 'fixture-session:1'),
    textDelta('Начало', 'fixture-session:1'),
    textDelta(' ответа', 'fixture-session:1'),
    attemptFrame('end', 'fixture-session:1', { outcome: { kind: 'abandoned' } }),
    wireEvent('assistant/message', {
      turn: 1,
      step: 2,
      stream: [{
        type: 'text-chunks',
        texts: ['Итог'],
      }],
    }),
  ], undefined, { commandOptions: { sessionId: 'fixture-session' } });
  const first = await resume();
  const second = await resume();
  const ids = new Set();

  for (const { result, messages } of [first, second]) {
    const [draft, answer] = result.steps.filter((step) => step.k === 'text');

    assert.deepEqual(messages.map((event) => event.assistantMessageId), [
      draft.id, draft.id, draft.id, answer.id,
    ]);
    assert.equal(messages[2].abandoned, true);
    assert.equal(result.reply, 'Итог');
    assert.equal(result.assistantMessageId, answer.id);
    ids.add(draft.id);
    ids.add(answer.id);
  }

  assert.equal(ids.size, 4);
});

test('web: новая попытка без кадра конца тоже бросает прежний черновик', async (t) => {
  const { messages } = await runWire(t, [
    attemptFrame('start', 'attempt-1'),
    textDelta('Первая попытка'),
    attemptFrame('start', 'attempt-2'),
    textEnd('Готово.', 'attempt-2'),
  ]);
  const cut = messages.filter((event) => event.assistantMessageId === storageMessageId('attempt-1-0'));

  assert.equal(cut.at(-1).abandoned, true);
  assert.equal(messages.filter((event) => event.abandoned).length, 1, 'завершённый ответ не бросается');
});

/**
 * `tool/call` в форме настоящего DSH: имя инструмента и аргументы модели строкой JSON.
 * Пару вызову даёт `callId`, по нему же итог находит свою строку ленты.
 */
function toolCall(callId, name, args) {
  return wireEvent('tool/call', {
    turn: 1,
    step: 1,
    callId,
    name,
    arguments: JSON.stringify(args),
  });
}

/**
 * `tool/result` в форме настоящего DSH: id вызова лежит в source сообщения и в блоке
 * tool-result, исход — в `isError` блока. Верхних `toolCallId` и `isError` у сообщения нет.
 */
function toolResult(callId, content, isError = false) {
  return wireEvent('tool/result', {
    turn: 1,
    step: 1,
    message: {
      id: `result-${callId}`,
      role: 'user',
      source: {
        kind: 'tool',
        callId,
      },
      content: [{
        type: 'tool-result',
        toolCallId: callId,
        content,
        ...(isError ? { isError: true } : {}),
      }],
    },
  });
}

test('web: вызов и итог инструмента DSH дают одну пару с именем, заголовком и исходом', async (t) => {
  const { result, broadcast } = await runWire(t, [
    toolCall('call-1', 'bash', {
      command: 'ls -la\necho готово',
      description: 'Список файлов',
    }),
    toolCall('call-2', 'read', { file_path: 'docs/task.md' }),
    toolResult('call-1', [{ type: 'text', text: 'нет доступа' }], true),
    toolResult('call-2', [{ type: 'text', text: 'первая\nвторая' }]),
  ]);
  const tools = broadcast.filter((step) => step.k === 'tool');
  const results = broadcast.filter((step) => step.k === 'res');

  assert.deepEqual(tools.map((step) => [step.id, step.name, step.title]), [
    ['call-1', 'Bash', 'ls -la'],
    ['call-2', 'Read', 'task.md'],
  ]);
  assert.deepEqual(results.map((step) => [step.id, step.ok, step.text, step.lines]), [
    ['call-1', false, 'нет доступа', 1],
    ['call-2', true, 'первая\nвторая', 2],
  ]);
  assert.deepEqual(result.steps, broadcast);
});

test('GLM: сжатие старого результата проверяется по журналу после возобновления', async (t) => {
  const sessionId = 'fixture-session';
  const identity = { launchId: 'fixture-launch', policyHash: 'a'.repeat(64) };
  const owner = {
    ...identity,
    sessionId,
    agentId: sessionId,
  };
  const input = { file_path: 'task.md' };
  const oldResult = toolResult('old-call', [{ type: 'text', text: 'длинный результат' }]);
  const shortResult = toolResult('old-call', [{ type: 'text', text: 'сжатый результат' }]);
  const currentCall = toolCall('current-call', 'read', input);
  const currentResult = toolResult('current-call', [{ type: 'text', text: 'новый результат' }]);
  const ready = wireEvent('grigdesk/glm-ready', { ...owner, revision: GLM_GATE_REVISION });
  const proof = wireEvent('grigdesk/glm-policy', {
    ...owner,
    format: 1,
    consumer: 'chat',
    turn: 2,
    callId: 'current-call',
    name: 'read',
    sha256: glmGateHash(input),
    decision: 'allow',
    kind: 'read',
    reason: '',
  });
  const snapshot = {
    type: 'snapshot',
    header: { id: sessionId },
    cursor: 2,
    records: [
      { event: { ...toolCall('old-call', 'read', input).event, seq: 0 } },
      { event: {
        ...oldResult.event,
        seq: 1,
        surfaceOp: 'append',
      } },
      { event: { ...ready.event, seq: 2 } },
    ],
  };

  for (const scenario of [
    {
      name: 'замена ссылается на исходный результат',
      source: 1,
    },
    {
      name: 'замена ссылается на вызов вместо результата',
      source: 0,
      error: 'Замена результата GLM не совпала с исходной записью.',
    },
    {
      name: 'замена меняет принадлежность результата',
      source: 1,
      replaceResult: currentResult.event,
      error: 'Замена результата GLM не совпала с исходной записью.',
    },
    {
      name: 'новый результат без подтверждения',
      source: 1,
      skipProof: true,
      error: 'Результат GLM не подтверждён native gate.',
    },
  ]) {
    await t.test(scenario.name, async (sub) => {
      const replacement = {
        ...(scenario.replaceResult ?? shortResult.event),
        surfaceOp: {
          op: 'replace',
          startSeq: scenario.source,
          endSeq: scenario.source,
        },
        sourceEventSeqs: [scenario.source],
      };
      const frames = [
        wireEvent('compaction/prune', { shadowedSeqs: [scenario.source] }),
        { type: 'event', event: replacement },
        wireEvent('tool/call', { ...currentCall.event.data, turn: 2 }),
        ...(scenario.skipProof ? [] : [proof]),
        wireEvent('tool/result', { ...currentResult.event.data, turn: 2 }),
        textEnd('Продолжил работу.'),
      ];
      const { result, broadcast } = await runWire(sub, frames, undefined, {
        snapshot,
        turn: 2,
        createObserver: (context) => createGlmTreeObserver({
          ...context,
          ...identity,
          workTools: [],
        }),
      });

      if (scenario.error) {
        assert.equal(result.code, 'glm_policy_gate_failed');
        assert.equal(result.message, scenario.error);
        assert.equal(broadcast.some((step) => step.k === 'res'), false);

        return;
      }

      assert.equal(result.reply, 'Продолжил работу.');
      assert.deepEqual(broadcast.filter((step) => step.k === 'res').map((step) => step.id), ['current-call']);
    });
  }
});

test('web: шаг текста носит id блока ответа, под которым реплика сохранена', async (t) => {
  const attemptId = 'fixture-session:1';
  const { result, broadcast, messages } = await runWire(t, [
    attemptFrame('start', attemptId),
    textDelta('Пр', attemptId),
    textDelta('очитал задание.', attemptId),
    textEnd('Прочитал задание.', attemptId),
  ]);
  const texts = broadcast.filter((step) => step.k === 'text');
  const saved = result.steps.filter((step) => step.k === 'text');

  assert.equal(texts.length, 1, 'один шаг на блок ответа');
  assert.equal(texts[0].id, storageMessageId(`${attemptId}-0`));
  assert.ok(messages.every((event) => event.assistantMessageId === texts[0].id));
  assert.equal(result.assistantMessageId, texts[0].id);
  assert.deepEqual(saved.map((step) => [step.id, step.text]), [[texts[0].id, 'Прочитал задание.']]);
});

test('web: DSH называет модель сессии и ответа — запуск получает подтверждённую модель', async (t) => {
  const model = JSON.stringify(['zai', 'glm-5.3']);
  const { result, metadata } = await runWire(t, [
    textEnd('Готово.', 'attempt-1'),
    wireEvent('assistant/message', {
      turn: 1,
      step: 1,
      message: {
        id: 'message-1',
        role: 'assistant',
        content: [{ type: 'text', text: 'Готово.' }],
        source: {
          kind: 'model',
          provider: 'zai',
          model: 'glm-5.3',
        },
      },
      stream: [],
    }),
  ], { kind: 'completed' }, {
    snapshot: {
      type: 'snapshot',
      records: [],
      projections: {
        values: {
          modelSelection: {
            lastUsed: null,
            next: {
              provider: 'zai',
              model: 'glm-5.3',
              reasoningEffort: 'high',
            },
          },
        },
      },
    },
  });

  assert.deepEqual(metadata, [
    { actualModelId: model, modelSource: 'session' },
    { actualModelId: model, modelSource: 'response' },
  ]);
  assert.equal(result.actualModel, model);
});

test('web: без названной модели подтверждения нет, а ход идёт как прежде', async (t) => {
  const { result, metadata } = await runWire(t, [textEnd('Готово.', 'attempt-1')]);

  assert.deepEqual(metadata, []);
  assert.equal(result.reply, 'Готово.');
  assert.equal('actualModel' in result, false);
});

test('web: до первого текста передаётся только оценка вывода без содержимого блока', async (t) => {
  const { progress } = await runWire(t, [
    thought(''),
    thought('x'.repeat(60)),
    thought('y'.repeat(30)),
    streamChunk({ type: 'usage', usage: { outputTokens: 17 } }),
  ]);

  assert.deepEqual(progress[0], {
    tokens: 20,
    tokensIsEstimate: true,
    previewOnly: true,
  });
  assert.equal(progress.length, 2);
  assert.equal(progress[1].tokens, 17);
  assert.equal(progress[1].tokensIsEstimate, false);
  assert.equal(progress[1].previewOnly, undefined);
});

test('web: счётчик токенов складывает расход всех запросов хода', async (t) => {
  const { progress } = await runWire(t, [
    attemptFrame('start', 'attempt-1'),
    textDelta('abc', 'attempt-1'),
    streamChunk({
      type: 'usage',
      usage: {
        inputTokens: 1000,
        outputTokens: 100,
      },
    }, 'attempt-1'),
    attemptFrame('end', 'attempt-1', { outcome: { kind: 'committed' } }),
    attemptFrame('start', 'attempt-2'),
    thought('д'.repeat(30), 0, 'attempt-2'),
    streamChunk({
      type: 'text-delta',
      index: 1,
      text: 'x'.repeat(30),
    }, 'attempt-2'),
    streamChunk({
      type: 'usage',
      usage: {
        inputTokens: 1300,
        cacheReadTokens: 5000,
        cacheWriteTokens: 200,
        outputTokens: 250,
      },
    }, 'attempt-2'),
  ]);

  // Размер контекста — весь вход запроса: DSH делит его на некешированную часть и кеш.
  assert.deepEqual(progress.map((entry) => [entry.tokens, entry.tokensIsEstimate, entry.contextTokens]), [
    [1, true, undefined],
    [100, false, 1000],
    [110, true, undefined],
    [120, true, undefined],
    [350, false, 6500],
  ]);
});

// ── Сигнал сбоя DSH и признак реальной работы (этап 6 плана) ──
// Ход узнаёт об автопродолжении из явных полей результата, а не из текста ошибки.
// Код причины и признак работы приходят из настоящего результата serverTurn.

test('web: код причины из turn/end.reason.error доходит до реестра', async (t) => {
  const { result } = await runWire(
    t,
    [thought('Думаю…')],
    { kind: 'error', error: { code: 'TRANSPORT', message: 'Connection error.' } },
  );

  assert.equal(result.deliveryFailure, true);
  assert.deepEqual(result.turnFailure, {
    code: 'TRANSPORT',
    message: 'Connection error.',
  });
  assert.equal(result.turnRecovery.canContinue, true, 'окончательный исход принятого turn');
  assert.equal(result.turnRecovery.madeProgress, true, 'размышление — работа модели');
  assert.equal(result.sessionId, 'fixture-session');
  assert.equal(classifyTurnFailure(result.turnFailure, DSH_TURN_FAILURE_RULES).kind, 'network');
});

test('web: статус и код лимита, перегрузки и контекста доходят до реестра', async (t) => {
  const cases = [
    {
      code: 'RATE_LIMIT',
      status: 429,
      kind: 'rate_limited',
    },
    {
      code: 'SERVER',
      status: 503,
      kind: 'server_error',
    },
    { code: 'CONTEXT_WINDOW_EXCEEDED', kind: 'context_overflow' },
    { code: 'QUOTA', kind: 'usage_limit' },
    { code: 'AUTH', kind: 'auth' },
  ];

  for (const item of cases) {
    const { result } = await runWire(
      t,
      [],
      {
        kind: 'error',
        error: {
          code: item.code,
          ...(item.status ? { status: item.status } : {}),
          message: `${item.code} случился`,
        },
      },
    );
    const verdict = classifyTurnFailure(result.turnFailure, DSH_TURN_FAILURE_RULES);

    assert.equal(verdict.kind, item.kind, item.code);
    assert.equal(result.turnRecovery.canContinue, true, `${item.code}: исход окончателен`);
  }
});

test('web: инструмент и текст подтверждают работу, пустой ход — нет', async (t) => {
  const transport = { kind: 'error', error: { code: 'TRANSPORT', message: 'обрыв' } };
  const worked = await runWire(t, [
    wireEvent('tool/call', {
      name: 'read_file',
      arguments: '{}',
      callId: 'call-1',
    }),
  ], transport);

  assert.equal(worked.result.turnRecovery.madeProgress, true, 'инструмент — работа');

  const spoke = await runWire(t, [textDelta('Сейчас посмотрю.')], transport);

  assert.equal(spoke.result.turnRecovery.madeProgress, true, 'текст модели — работа');

  // Пустой вывод без единого события работы: сбой не подтверждает сам себя.
  const idle = await runWire(t, [], transport);

  assert.equal(idle.result.turnRecovery.madeProgress, false, 'служебные события работой не являются');
  assert.equal(idle.result.turnRecovery.canContinue, true, 'но исход окончателен');
});

test('web: остановка и прерванный ход не получают разрешения продолжать', async (t) => {
  for (const reason of [{ kind: 'interrupted' }, { kind: 'aborted' }]) {
    const { result } = await runWire(t, [], reason);

    assert.equal(result.stopped, true, reason.kind);
    assert.equal(result.turnRecovery, undefined, `${reason.kind}: Р2 не подтверждён`);
  }
});


for (const compacted of [false, true]) {
  test(`web: итог хранит последний измеренный контекст, сжатие=${compacted}`, async (t) => {
    const frames = [streamChunk({
      type: 'usage',
      usage: {
        inputTokens: 1000,
        cacheReadTokens: 2000,
        cacheWriteTokens: 300,
        outputTokens: 40
      },
    })];

    if (compacted) {
      frames.push(streamChunk({ type: 'usage', usage: { inputTokens: 700, outputTokens: 10 } }, 'a-2'));
    }

    const { result, progress } = await runWire(t, frames);
    const expected = compacted ? [3300, 700] : [3300];

    assert.deepEqual(progress.map((item) => item.contextTokens), expected);
    assert.equal(result.contextTokens, expected.at(-1));
    assert.equal(result.contextMetric, 'deepseek-web-usage');
    assert.equal(result.contextWindow, 0);
  });
}


test('web: null и некорректный вход не создают измеренный нулевой контекст', async (t) => {
  for (const inputTokens of [null, undefined, '', true, -1, NaN, Infinity]) {
    const { result, progress } = await runWire(t, [streamChunk({
      type: 'usage', usage: { inputTokens, outputTokens: 4 },
    })]);

    assert.equal(Object.hasOwn(progress.at(-1), 'contextTokens'), false, String(inputTokens));
    assert.equal(Object.hasOwn(result, 'contextTokens'), false, String(inputTokens));
  }

  const { result } = await runWire(t, [streamChunk({
    type: 'usage', usage: {
      inputTokens: 0,
      cacheReadTokens: null,
      cacheWriteTokens: -1
    },
  })]);

  assert.equal(result.contextTokens, 0);
});

test('web DeepSeek: окно snapshot доезжает до usage и итога', async (t) => {
  const snapshot = {
    type: 'snapshot',
    records: [],
    projections: {
      values: {
        contextPressure: { contextWindow: 131072 },
      },
    },
  };
  const frames = [streamChunk({
    type: 'usage',
    usage: { inputTokens: 700, outputTokens: 50 },
  })];
  const { result, progress } = await runWire(t, frames, { kind: 'completed' }, { snapshot });

  assert.equal(result.contextWindow, 131072);
  assert.equal(result.contextTokens, 700);
  assert.equal(progress.at(-1).contextWindow, 131072);
  assert.equal(progress.at(-1).contextMetric, 'deepseek-web-usage');
});
