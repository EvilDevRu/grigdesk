import assert from 'node:assert/strict';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { StoredChat } from '../../server/src/lib/chat/historyStore.ts';
import type { ChatStep } from '../../server/src/lib/chat/streamSteps.ts';

import { ChatTurnLedger } from '../../server/src/lib/chat/turnLedger.ts';
import { ChatHistoryWriter } from '../../server/src/lib/chat/historyWriter.ts';
import { pushChatStep } from '../../server/src/lib/chat/streamSteps.ts';
import { chatAppFixture, controlledExecutor, saveChat, turnBody, waitFor } from './helpers/chat-turns.js';
import { inspectHistory, storedChat } from './helpers/history.mts';

/**
 * Сохраняем событие до возврата в адаптер и задерживаем первое подтверждение.
 * Два последующих блока должны ссылаться каждый на собственную границу.
 */
async function start(t: TestContext, fields: StoredChat = {}) {
  const { executor, waitForRuns } = controlledExecutor();
  const { app, config, events } = await chatAppFixture(t, { executor });

  await saveChat(app, 'active', fields);

  const result = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody('active', 'turn-storage-1000', 'Исполни тестовый сценарий'),
  });

  assert.equal(result.statusCode, 202, result.body);

  const [run] = await waitForRuns(1);
  const steps = events.filter((event) => event.event === 'chat-step').map(({ data }) => data.step);

  assert.equal(steps.length, 1);

  const completed = () => waitFor(() => events.find((event) => event.event === 'chat-done'));
  const detail = async () => (await app.inject('/api/chat/store/chat/active')).json().chat;
  const block = (n: number) => run.options.onAssistantMessage({
    assistantMessageId: 'assistant-block-' + n,
    text: 'Часть ' + n,
    sourceRevision: 1,
    complete: true,
  });

  return {
    app,
    run,
    steps,
    completed,
    block,
    detail,
    config,
    events,
  };
}

test('блоки не захватывают чужие шаги при задержке, повтор события сохраняет его диапазон', async (t) => {
  const { run, steps, block, detail, completed, config } = await start(t);
  const save = ChatHistoryWriter.prototype.appendEvents;
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  let failed = false;

  t.mock.method(ChatHistoryWriter.prototype, 'appendEvents', async function (
    this: ChatHistoryWriter, ...args: Parameters<typeof save>
  ) {
    await save.apply(this, args);

    if (!failed) {
      failed = true;
      await hold;

      throw Object.assign(new Error('ACK'), { code: 'history_uncertain' });
    }
  });

  const early = block(1);
  const tool = {
    k: 'tool',
    name: 'Проверка',
    at: 123,
  };

  steps.push(tool);
  run.options.onStep(tool);

  const late = block(2);

  steps.push(tool);
  run.options.onStep({ ...tool });
  release();

  await Promise.all([early, late]);
  await block(1);
  run.release('Готово', { steps });
  await completed();

  const messages = (await detail()).messages;

  assert.ok(failed);

  const counts = messages.map((message: { steps?: ChatStep[] }) => message.steps?.length);

  assert.deepEqual(counts, [undefined, 1, 2, 3]);
  assert.deepEqual(messages.at(-1).steps, steps);
  assert.equal(inspectHistory(config.chatsDir, (db) => db.get('SELECT count(*) AS n FROM steps')!.n), 3);
});

test('живой запуск из 2000 шагов фиксирует их по одному разу, итог сливается с блоком', async (t) => {
  const { run, steps, block, detail, completed, config } = await start(t);
  const expected = [];

  for (let n = 2; n <= 2000; n++) {
    const event = {
      k: 'res',
      text: 'Одинаковый ответ',
      at: n,
    };

    run.options.onStep(event);
    pushChatStep(steps, event, 400, () => 55);

    if (n % 100 === 0) {
      await block(n / 100);
      expected.push([...steps]);
    }
  }

  run.release('Часть 20', { steps });
  await completed();

  const messages = (await detail()).messages.slice(1);

  assert.equal(messages.length, 20);
  assert.equal(messages.at(-1).turnId, 'turn-storage-1000');
  assert.deepEqual(messages.at(-1).steps, steps);

  for (const [i, message] of messages.entries()) {
    const visible = message.steps.map((step: ChatStep) => step.truncated ? { ...step, at: 55 } : step);

    assert.deepEqual(visible, expected[i]);
  }

  const counts = inspectHistory(config.chatsDir, (db) => ({
    events: db.get('SELECT count(*) AS n FROM steps')!.n,
    segments: db.get('SELECT count(*) AS n FROM turns')!.n,
    phase: db.get('SELECT state FROM turns')!.state,
  }));

  assert.deepEqual(counts, {
    events: 2000,
    segments: 1,
    phase: 'done',
  });
});

test('пауза исполнителя не удерживает единственное событие до финала', async (t) => {
  const { config, run, completed, steps } = await start(t);

  await waitFor(() => inspectHistory(config.chatsDir, (db) => (
    db.get('SELECT count(*) AS n FROM steps')!.n === 1
  )), { what: 'сброс первого шага' });

  run.release('Один шаг', { steps });
  await completed();
  assert.equal(inspectHistory(config.chatsDir, (db) => db.get('SELECT count(*) AS n FROM steps')!.n), 1);
});

test('независимый итог не дописывает шаги непосредственно в живую последовательность', async (t) => {
  const { config, run, block, completed, steps, detail } = await start(t);

  await block(1);
  steps.push({
    k: 'res',
    text: 'Уже после потока',
    at: 2,
  });
  run.release('Нестандартное завершение', { steps });
  await completed();

  const segments = inspectHistory(config.chatsDir, (db) => (
    db.all('SELECT origin,state,high FROM turns ORDER BY id').map((row) => ({ ...row }))
  ));

  assert.deepEqual(segments, [
    {
      origin: 'live',
      state: 'done',
      high: 1,
    },
    {
      origin: 'snapshot',
      state: 'saved',
      high: 2,
    },
  ]);
  assert.deepEqual((await detail()).messages.at(-1).steps, steps);
});

test('замер контекста и сессия доступны в момент COMMIT самого финала', async (t) => {
  const { config, run, completed, steps } = await start(t, {
    workdirState: { seed: 'Сохранённая выжимка' },
  });
  const original = ChatHistoryWriter.prototype.appendFinal;
  let before: ReturnType<typeof storedChat> | undefined;
  let committed: ReturnType<typeof storedChat> | undefined;

  t.mock.method(ChatHistoryWriter.prototype, 'appendFinal', async function (
    this: ChatHistoryWriter, ...args: Parameters<typeof original>
  ) {
    before = storedChat(config.chatsDir, 'active');

    const result = await original.apply(this, args);

    committed = storedChat(config.chatsDir, 'active');

    return result;
  });
  run.release('Единый ответ', {
    steps,
    contextTokens: 31415,
    contextCache: { scope: 'request', status: 'unavailable' },
    contextWindow: 100000,
    sessionId: 'session-one',
  });
  await completed();
  assert.ok(before && committed);
  assert.notEqual(before.sessionId, 'session-one');
  assert.notEqual(before.contextTokens, 31415);
  assert.equal(before.workdirState?.seed, 'Сохранённая выжимка');
  assert.equal(before.workdirState?.seedClaim?.id, 'turn-storage-1000');
  assert.equal(committed.workdirState?.seed, '');
  assert.equal(committed.workdirState?.seedClaim, null);
  assert.ok(committed.workdirState?.sessionWorkspace?.workspaceKey);
  assert.equal(committed.revision, Number(before.revision) + 1);
  assert.equal(committed.messages.at(-1)?.text, 'Единый ответ');
  assert.equal(committed.sessionId, 'session-one');
  assert.equal(committed.contextTokens, 31415);
  assert.equal(committed.contextWindow, 100000);
  assert.equal((committed.contextCache as { status: string }).status, 'unavailable');
  assert.equal(storedChat(config.chatsDir, 'active')?.revision, committed.revision);
});

test('постоянная ошибка блока останавливает запуск с понятной причиной без ложного complete', async (t) => {
  const { config, block, completed, events } = await start(t);

  t.mock.method(ChatHistoryWriter.prototype, 'appendBlock', async () => {
    throw Object.assign(new Error('Ошибка теста'), { code: 'ENOSPC' });
  });
  await block(1);
  await completed();

  const { messages } = storedChat(config.chatsDir, 'active')!;

  assert.equal(messages.length, 2);
  assert.equal(messages[1]?.stopped, true);
  assert.match(String(messages[1]?.text), /записать.*истори/iu);
  assert.ok(!events.some(({ event, data }) => event === 'assistant-block' && data.complete));
});

test('автопродолжение объединяет два обрезанных окна попыток без новой копии шагов', async (t) => {
  const { config, run, block, completed, steps, detail } = await start(t);
  const retry = {
    k: 'note',
    text: 'Продолжение',
    at: 601,
  };
  const last: ChatStep[] = [];

  for (let n = 1; n <= 410; n++) {
    const event = {
      k: 'res',
      text: 'повторяемое действие',
      at: n,
    };

    run.options.onStep(event);
    pushChatStep(steps, event, 400, () => 600);
  }

  await block(1);
  run.options.onStep(retry);

  for (let n = 0; n < 421; n++) {
    const event = {
      k: 'tool',
      text: 'обработка данных',
      at: 602 + n,
    };

    run.options.onStep(event);
    pushChatStep(last, event, 400, () => 1022);
  }

  const expected = [...steps, retry, ...last];

  run.release('Всё сделано', { steps: expected });
  await completed();

  const messages = (await detail()).messages;

  assert.deepEqual(messages.at(-1).steps, expected);
  assert.equal(messages[1].steps.length, 400);
  assert.equal(messages[1].steps[0].dropped, 12);
  assert.equal(inspectHistory(config.chatsDir, (db) => db.get('SELECT count(*) AS n FROM steps')!.n), 833);
  assert.equal(inspectHistory(config.chatsDir, (db) => db.get('SELECT count(*) AS n FROM turns')!.n), 1);
});

test('противоречие посреди снимка продолжения оставляет его независимым от живой ленты', async (t) => {
  const { run, steps, config, completed, detail } = await start(t);
  const tail: ChatStep[] = [];

  for (let n = 0; n < 403; n++) {
    const event = { k: 'res', at: n };

    run.options.onStep(event);
    pushChatStep(tail, event, 400, () => 403);
  }

  const expected = [...steps, ...tail];

  expected[17] = { k: 'res', at: 777 };
  run.release('Итог из другого источника', { steps: expected });
  await completed();

  assert.deepEqual((await detail()).messages.at(-1).steps, expected);
  assert.equal(inspectHistory(config.chatsDir, (db) => db.get('SELECT count(*) AS n FROM turns')!.n), 2);
});

test('закрытие владельца ждёт начатую фиксацию ответа и записи журнала', async (t) => {
  const { app, config, run, steps } = await start(t);
  const original = ChatHistoryWriter.prototype.appendFinal;
  let entered = false;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });

  t.mock.method(ChatHistoryWriter.prototype, 'appendFinal', async function (
    this: ChatHistoryWriter, ...args: Parameters<typeof original>
  ) {
    entered = true;
    await blocked;

    return original.apply(this, args);
  });

  run.release('До передачи каталога', { steps });
  await waitFor(() => entered);

  let closed = false;
  const closing = app.close().then(() => {
    closed = true;
  });

  try {
    await waitFor(() => run.options.signal.aborted);
    assert.equal(closed, false);
  } finally {
    release();
    await closing;
  }

  const chat = storedChat(config.chatsDir, 'active')!;
  const journal = await new ChatTurnLedger({ dir: path.join(config.chatsDir, 'turns') })
    .read('turn-storage-1000');

  assert.equal(chat.messages.at(-1)?.text, 'До передачи каталога');
  assert.equal(journal?.state, 'done');
  assert.equal(journal?.outcome, 'reply');
});
