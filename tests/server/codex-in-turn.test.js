// Codex: уточнение уходит в ТОТ ЖЕ активный ход через turn/steer.
//
// Фикстура держит ход открытым: комментарий уже показан, инструмент ещё идёт. Проверяем,
// что steer адресован текущему provider-ходу, второго turn/start нет, отмены нет, а ответ
// на уточнение приходит до финала исходной работы.
import assert from 'node:assert/strict';
import { chmod, copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import codex, { parseCodexSkillCommands } from '../../server/src/lib/executors/codex.ts';
import { assertInTurnConformance } from './helpers/in-turn-conformance.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURE = path.join(ROOT, 'tests/fixtures/codex-app-server/rich-turn-0.149.0.mjs');
// Те же идентификаторы, что объявляет фикстура: ими проверяется адресация steer.
const CODEX_THREAD_ID = '00000000-0000-7000-8000-000000000049';
const CODEX_TURN_ID = '00000000-0000-7000-8000-00000000004a';

/**
 * У каждого процесса свои каталог и журнал. Сценарий потока импортирует
 * общую обвязку по исходному пути, чтобы сохранить её относительные импорты.
 */
async function fixture(t, scenario = 'steer', env = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-codex-in-turn-'));
  const bin = path.join(dir, 'codex-fixture');
  const trace = path.join(dir, 'trace.jsonl');

  if (scenario === 'stream') {
    const source = new URL('../fixtures/codex-app-server/reply-0.178.0.mts', import.meta.url);

    await writeFile(bin, `#!${process.execPath}\nimport(${JSON.stringify(source.href)});\n`);
  } else {
    await copyFile(FIXTURE, bin);
  }

  await chmod(bin, 0o755);
  t.after(() => rm(dir, { recursive: true, force: true }));

  return {
    dir,
    bin,
    trace,
    env: {
      ...process.env,
      GRIGDESK_CODEX_FIXTURE_TRACE: trace,
      GRIGDESK_CODEX_FIXTURE_SCENARIO: scenario,
      GRIGDESK_CODEX_FIXTURE_EXPECT_HOOK: '0',
      ...env,
    },
  };
}

function runOptions(f, overrides = {}) {
  return {
    config: { codexBin: f.bin },
    env: f.env,
    message: 'Проверь два файла.',
    cwd: f.dir,
    extraDirs: [],
    model: 'gpt-contract-0.149',
    effort: 'medium',
    sessionId: null,
    compactWindow: 0,
    providerSettings: { blockDirectSsh: false, blockDirectDb: false },
    tokenInfoReader: async () => null,
    ...overrides,
  };
}

async function readTrace(file) {
  let raw = '';

  try {
    raw = await readFile(file, 'utf8');
  } catch {
    return [];
  }

  return raw.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

async function waitFor(check, what, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const value = await check();

    if (value) {
      return value;
    }

    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  throw new Error(`не дождались: ${what}`);
}

test('Codex читает доступные навыки именно рабочей папки хода у своего app-server', async (t) => {
  const f = await fixture(t, 'rich');
  const snapshots = [];

  await codex.run(runOptions(f, {
    onCommandCatalog: (sessionId, catalog) => snapshots.push({ sessionId, catalog }),
  }));

  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].sessionId, CODEX_THREAD_ID);

  const { skills } = snapshots[0].catalog;

  assert.deepEqual(skills.map((skill) => skill.cmd), ['$personal', '$project']);
  assert.ok(skills.every((skill) => !('path' in skill)));

  const trace = await readTrace(f.trace);
  const calls = trace.filter((entry) => entry.message?.method === 'skills/list');

  assert.deepEqual(calls.map((entry) => entry.message.params.cwds), [[f.dir]]);
});

test('Codex принимает каталог после завершения короткого хода', async (t) => {
  const f = await fixture(t, 'late-skills');
  const received = Promise.withResolvers();
  const session = codex.session.open(runOptions(f));
  let arrived = false;

  try {
    await session.send({
      message: 'Проверь каталог.',
      onCommandCatalog(sessionId, catalog) {
        arrived = true;
        received.resolve({ sessionId, catalog });
      },
    });
    assert.equal(arrived, false);
    const snapshot = await waitFor(
      () => arrived && received.promise, 'каталог завершённого хода', 1300,
    );

    assert.equal(snapshot.sessionId, CODEX_THREAD_ID);
    assert.deepEqual(snapshot.catalog.skills.map((skill) => skill.cmd), ['$personal', '$project']);
  } finally {
    await session.close();
  }
});

test('Codex игнорирует запоздавший каталог предыдущего хода', { timeout: 5000 }, async (t) => {
  const f = await fixture(t, 'late-skills');
  const session = codex.session.open(runOptions(f));
  const snapshots = [];

  try {
    for (const turn of [1, 2]) {
      await session.send({
        message: 'Проверь каталог.',
        onCommandCatalog: () => snapshots.push(turn),
      });
    }

    await waitFor(() => snapshots.includes(2), 'каталог второго хода');
    assert.deepEqual(snapshots, [2]);
  } finally {
    await session.close();
  }
});

test('разовый Codex дочитывает каталог короткого хода перед закрытием процесса', async (t) => {
  const f = await fixture(t, 'late-skills');
  const snapshots = [];

  await codex.run(runOptions(f, {
    onCommandCatalog: (sessionId, catalog) => snapshots.push({ sessionId, catalog }),
  }));

  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].sessionId, CODEX_THREAD_ID);
});

test('Codex сопоставляет нормализованную рабочую папку без подмены соседним путём', () => {
  const skills = parseCodexSkillCommands({
    data: [
      { cwd: '/tmp/project-sibling', skills: [{ name: 'other', scope: 'repo', enabled: true }] },
      { cwd: '/tmp/project', skills: [{ name: 'local', scope: 'repo', enabled: true }] },
    ],
  }, '/tmp/project/./');

  assert.deepEqual(skills?.map((skill) => skill.cmd), ['$local']);
});

test('Codex: уточнение доходит в активный ход и не создаёт второй turn/start', async (t) => {
  const f = await fixture(t, 'steer', { GRIGDESK_CODEX_FIXTURE_REQUIRE_RESUME: '1' });
  const statuses = [];
  const assistant = [];
  let port = null;
  let settled = false;
  let answerBeforeFinal = false;
  let releasePort;

  const portReady = new Promise((resolve) => {
    releasePort = resolve;
  });
  const run = codex.run(runOptions(f, {
    onInTurnReady(given) {
      port = given;
      releasePort();
    },
    onInTurnAvailability(status) {
      statuses.push(status);
    },
    onAssistantMessage(event) {
      assistant.push(event);

      // Порядок фиксируется при доставке, а не после следующего опроса таймера:
      // ответ и финал могут прийти в одном чтении stdout.
      if (event.complete && event.assistantMessageId === 'steer-answer-1') {
        answerBeforeFinal = !settled;
      }
    },
  })).finally(() => { settled = true; });

  await portReady;
  assert.ok(port, 'порт получен, когда провайдер назвал id хода');
  assert.deepEqual(statuses[0], { available: true });

  const forwarded = await port.deliver({
    messageId: 'message-fixture-0001',
    text: 'Почему начал с первого файла?',
    sequence: 1,
  });

  assert.deepEqual(forwarded, { ok: true, state: 'forwarded' });

  const answer = await waitFor(
    () => assistant.find((event) => event.complete && event.text.includes('Отвечаю на уточнение')),
    'ответ на уточнение до финала',
  );

  assert.equal(answer.assistantMessageId, 'steer-answer-1');
  assert.match(answer.text, /Почему начал с первого файла\?/);

  const result = await run;

  assert.match(String(result.reply), /Второй файл проверен/);
  assert.ok(
    assistant.findIndex((event) => event.complete
      && event.assistantMessageId === 'answer-after-steer') > assistant.indexOf(answer),
    'завершённый ответ на уточнение доставлен раньше завершённого итогового блока',
  );

  const trace = await readTrace(f.trace);
  const clientMethods = trace
    .filter((entry) => entry.direction === 'client' && entry.message?.method)
    .map((entry) => entry.message.method);

  assert.equal(clientMethods.filter((method) => method === 'turn/start').length, 1);
  assert.equal(clientMethods.filter((method) => method === 'turn/steer').length, 1);
  assert.equal(clientMethods.filter((method) => method === 'turn/interrupt').length, 0);

  const steer = trace.find((entry) => entry.message?.method === 'turn/steer').message;

  assert.equal(steer.params.expectedTurnId, CODEX_TURN_ID);
  assert.equal(steer.params.threadId, CODEX_THREAD_ID);
  assert.equal(steer.params.clientUserMessageId, 'message-fixture-0001');
  assert.equal(steer.params.input[0].text, 'Почему начал с первого файла?');
  assert.match(steer.params.input[1].text, /вернись к ранее поставленной задаче/);

  // После финала порт закрыт: позднее сообщение не уходит в следующий ход.
  const late = await port.deliver({
    messageId: 'message-fixture-0002',
    text: 'Поздний вопрос',
    sequence: 2,
  });

  assert.equal(late.ok, false);
  assert.equal(late.code, 'turn_changed');
  assertInTurnConformance({
    name: 'Codex', capability: codex.inTurnInput,
    turns: clientMethods.filter((method) => method === 'turn/start').length,
    steers: clientMethods.filter((method) => method === 'turn/steer').length,
    cancels: clientMethods.filter((method) => method === 'turn/interrupt').length,
    forwarded: forwarded.ok,
    answerBeforeFinal,
    answerCopies: assistant.filter((event) => event.complete
      && event.assistantMessageId === answer.assistantMessageId).length,
    finalReply: String(result.reply),
    lateRejected: late.ok === false,
  });
});

test('Codex: два уточнения подряд идут в один ход по порядку', async (t) => {
  const f = await fixture(t, 'steer', { GRIGDESK_CODEX_FIXTURE_STEERS: '2' });
  const assistant = [];
  let port = null;
  let releasePort;

  const portReady = new Promise((resolve) => {
    releasePort = resolve;
  });
  const run = codex.run(runOptions(f, {
    onInTurnReady(given) {
      port = given;
      releasePort();
    },
    onAssistantMessage(event) {
      assistant.push(event);
    },
  }));

  await portReady;

  assert.deepEqual(
    await port.deliver({ messageId: 'message-fixture-0001', text: 'Первый вопрос', sequence: 1 }),
    { ok: true, state: 'forwarded' },
  );
  await waitFor(() => assistant.some((event) => event.assistantMessageId === 'steer-answer-1'), 'первый ответ');
  assert.deepEqual(
    await port.deliver({ messageId: 'message-fixture-0002', text: 'Второй вопрос', sequence: 2 }),
    { ok: true, state: 'forwarded' },
  );
  await waitFor(() => assistant.some((event) => event.assistantMessageId === 'steer-answer-2'), 'второй ответ');

  await run;

  const trace = await readTrace(f.trace);
  const steers = trace
    .filter((entry) => entry.message?.method === 'turn/steer')
    .map((entry) => entry.message.params.clientUserMessageId);

  assert.deepEqual(steers, ['message-fixture-0001', 'message-fixture-0002']);
  assert.equal(
    trace.filter((entry) => entry.message?.method === 'turn/start').length,
    1,
    'второго запуска хода нет',
  );
});

test('Codex: видимый комментарий связывает шаг и блок общим id', async (t) => {
  const f = await fixture(t);
  const steps = [];
  let port = null;
  let releasePort;

  const portReady = new Promise((resolve) => {
    releasePort = resolve;
  });
  const run = codex.run(runOptions(f, {
    onStep(step) {
      steps.push(step);
    },
    onInTurnReady(given) {
      port = given;
      releasePort();
    },
  }));

  await portReady;
  const textStep = await waitFor(
    () => steps.find((step) => step.k === 'text' && step.text.includes('Сначала проверяю')),
    'текстовый шаг комментария',
  );

  assert.equal(textStep.id, 'commentary-before-steer');

  await port.deliver({ messageId: 'message-fixture-0001', text: 'Вопрос', sequence: 1 });
  await run;
});

test('Codex: итоговый ответ завершает свой блок и связывается с финалом хода', async (t) => {
  const f = await fixture(t, 'rich');
  const assistant = [];
  const result = await codex.run(runOptions(f, {
    onAssistantMessage(event) {
      assistant.push(event);
    },
  }));
  const final = assistant.filter((event) => event.assistantMessageId === 'answer-1');

  assert.equal(final.at(-1).complete, true, 'итоговый ответ не остаётся черновиком «Пишет…»');
  assert.equal(final.at(-1).text, result.reply);
  assert.equal(final.filter((event) => event.complete).length, 1);
  assert.equal(result.assistantMessageId, 'answer-1');
});

/**
 * Проверяем обе выдачи адаптера. Окно получает закрытие блока сразу,
 * а на диск и в синхронный ответ идёт результат всего хода.
 */
async function checkStreamReply(t, events, expected) {
  const f = await fixture(t, 'stream', { GRIGDESK_CODEX_REPLY: JSON.stringify(events) });
  const blocks = [];

  const result = await codex.run(runOptions(f, {
    onAssistantMessage: (event) => blocks.push(event),
  }));
  const completed = blocks.filter((block) => block.complete);

  assert.equal(result.reply, expected);
  assert.equal(result.assistantMessageId, 'answer-stream');
  assert.equal(completed.at(-1)?.text, expected);
  assert.equal(completed.at(-1)?.assistantMessageId, result.assistantMessageId);
  assert.equal(blocks.some((block) => block.abandoned), false);
  assert.equal(completed.filter((block) => block.text === expected).length, 1);
}

test('Codex сохраняет весь поток, когда закрытие повторяет лишь начало ответа', async (t) => {
  const chunks = ['Проверил восстанов', 'ление.\n\n', 'Чат открывается целиком.'];
  const prefix = { text: chunks[0] };

  await checkStreamReply(t, {
    chunks,
    completed: prefix,
    summary: prefix,
  }, chunks.join(''));
  await checkStreamReply(t, {
    chunks,
    completed: [{ text: chunks.join('') }, prefix],
  }, chunks.join(''));
});

test('Codex дополняет реплику из снимка своего хода, в том числе без item/completed', async (t) => {
  const chunks = ['Начало отв'];
  const summary = { text: 'Начало ответа и продолжение.' };

  await checkStreamReply(t, { chunks, summary }, summary.text);
  await checkStreamReply(t, {
    chunks,
    completed: { text: chunks[0] },
    summary,
  }, summary.text);
});

test('Codex не дополняет правку другим блоком, вопросом или скрытым текстом', async (t) => {
  const chunks = ['В первую очередь', ' проверю файлы.'];
  const completed = { text: 'Готово.' };
  const text = 'Готово. Другой текст.';

  await checkStreamReply(t, { chunks, completed }, completed.text);
  await checkStreamReply(t, {
    chunks,
    completed,
    summary: { id: 'other', text },
  }, completed.text);
  await checkStreamReply(t, {
    chunks,
    completed,
    summary: { delivery: 'async', text },
  }, completed.text);
  await checkStreamReply(t, {
    chunks,
    completed: { text: chunks[0], moderation: { moderated: true } },
    summary: { text: chunks.join('') },
  }, chunks[0]);
});

test('Codex сверяет продолжение из дельт с модерацией и правкой в итоговом снимке', async (t) => {
  const chunks = ['Первая строка.', ' Черновик второй.'];
  const completed = { text: chunks[0] };

  for (const summary of [
    { ...completed, moderation: { moderated: true } },
    {
      ...completed,
      phase: null,
      moderation: { moderated: true },
    },
    { text: 'Первая строка. Уточнение.' },
    { text: 'Исправлен весь ответ.' },
  ]) {
    const stream = {
      chunks,
      completed,
      summary,
    };
    const f = await fixture(t, 'stream', { GRIGDESK_CODEX_REPLY: JSON.stringify(stream) });
    const closed = [];
    const result = await codex.run(runOptions(f, {
      onAssistantMessage(event) {
        if (event.complete || event.abandoned) {
          closed.push(event.text);
        }
      },
    }));

    assert.equal(result.reply, summary.text);
    assert.deepEqual(closed, [summary.text]);
  }

  // При отсутствии закрытия снимок может быть единственным источником
  // решения о модерации. Повтор префикса без снимка сохраняет весь поток.
  await checkStreamReply(t, {
    chunks,
    summary: { ...completed, moderation: { moderated: true } },
  }, completed.text);
  await checkStreamReply(t, {
    chunks,
    completed: [completed, completed],
  }, chunks.join(''));

  // Чужое решение не отменяет продолжение своего блока.
  await checkStreamReply(t, {
    chunks,
    completed,
    summary: {
      id: 'other',
      text: 'Другой ответ',
      moderation: { moderated: true },
    },
  }, chunks.join(''));
});

test('Codex закрывает оборванный черновик до финала с другим id', async (t) => {
  const summary = { id: 'another-answer', text: 'Расчёт готов.' };

  for (const completed of [undefined, summary]) {
    const stream = {
      chunks: ['Начало'],
      completed,
      summary,
    };
    const f = await fixture(t, 'stream', { GRIGDESK_CODEX_REPLY: JSON.stringify(stream) });
    const blocks = [];
    const result = await codex.run(runOptions(f, {
      onAssistantMessage: (event) => blocks.push(event),
    }));

    assert.equal(result.reply, summary.text);
    assert.equal(result.assistantMessageId, summary.id);
    assert.deepEqual(blocks.map((block) => [block.assistantMessageId, !!block.abandoned, block.complete]), [
      ['answer-stream', false, false],
      ['answer-stream', true, false],
      [summary.id, false, true],
    ]);
  }
});

test('Codex: commentary завершён до начала инструмента, растущие дельты остаются открыты', async (t) => {
  const f = await fixture(t, 'rich');
  const assistant = [];
  let beforeTool;

  await codex.run(runOptions(f, {
    onAssistantMessage: (event) => assistant.push(event),
    onStep: (step) => {
      if (step.k === 'tool' && beforeTool === undefined) {
        beforeTool = assistant.filter((event) => event.assistantMessageId === 'commentary-1');
      }
    },
  }));

  assert.deepEqual(beforeTool.map((event) => event.complete), [false, false, true]);
  assert.equal(beforeTool.at(-1).text, 'Проверяю файлы перед правкой.');
  assert.equal(assistant.filter((event) => event.assistantMessageId === 'commentary-1'
    && event.complete).length, 1);
  assert.equal(assistant.some((event) => event.abandoned), false);
  assert.notEqual(assistant.at(-1).assistantMessageId, 'commentary-1');
});

test('Codex: обрыв потока с повтором бросает начатую реплику', async (t) => {
  const f = await fixture(t, 'stream-retry');
  const assistant = [];
  const result = await codex.run(runOptions(f, {
    onAssistantMessage(event) {
      assistant.push(event);
    },
  }));
  const cut = assistant.filter((event) => event.assistantMessageId === 'answer-cut');
  const retry = assistant.filter((event) => event.assistantMessageId === 'answer-retry');

  assert.equal(cut.at(-1).abandoned, true, 'повтор начинает ответ заново, старый текст не допишется');
  assert.equal(cut.at(-1).text, 'Ответ до обр');
  assert.equal(cut.some((event) => event.complete), false);
  assert.equal(retry.at(-1).complete, true);
  assert.equal(result.reply, 'Ответ после повтора.');
  assert.equal(result.assistantMessageId, 'answer-retry');
});

test('Codex: картинка уточнения уходит в тот же ход как localImage', async (t) => {
  const f = await fixture(t, 'steer');
  let port = null;
  let releasePort;

  const portReady = new Promise((resolve) => {
    releasePort = resolve;
  });
  const run = codex.run(runOptions(f, {
    onInTurnReady(given) {
      port = given;
      releasePort();
    },
  }));

  await portReady;

  const forwarded = await port.deliver({
    messageId: 'message-fixture-0001',
    text: 'Сравни с референсом',
    sequence: 1,
    images: [{ path: '/tmp/reference.png' }],
  });

  assert.deepEqual(forwarded, { ok: true, state: 'forwarded' });
  await run;

  const trace = await readTrace(f.trace);
  const steer = trace.find((entry) => entry.message?.method === 'turn/steer').message;

  assert.equal(steer.params.input[0].text, 'Сравни с референсом');
  assert.deepEqual(
    steer.params.input.filter((part) => part.type === 'localImage'),
    [{ type: 'localImage', path: '/tmp/reference.png' }],
  );
  assert.match(steer.params.input.at(-1).text, /вернись к ранее поставленной задаче/);
  assert.equal(codex.inTurnInput.images, true, 'адаптер объявляет картинки в ходе');
});
