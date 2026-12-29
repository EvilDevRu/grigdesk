// Конец запуска закрывает черновики реплик любого исполнителя.
//
// Адаптер может не дописать реплику: обрыв потока, ошибка, стоп. После конца запуска
// текст уже не придёт, и окно не должно держать «Пишет…» ни у одного исполнителя.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { ChatHistoryWriter } from '../../server/src/lib/chat/historyWriter.ts';

import {
  chatAppFixture,
  controlledExecutor,
  saveChat,
  TEST_MODEL_REF,
  turnBody,
  waitFor,
} from './helpers/chat-turns.js';

/**
 * Ход с одним незакрытым черновиком: исполнитель публикует начало реплики и
 * завершается так, как велит тест. Сверяем события блока с порядком в истории.
 */
async function runWithDraft(t, finish) {
  const { executor, waitForRuns } = controlledExecutor();
  const { app, events } = await chatAppFixture(t, { executor });

  await saveChat(app, 'chat-fixture');

  const started = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody('chat-fixture', 'turn-fixture-d001', 'Проверь файл'),
  });

  assert.equal(started.statusCode, 202, started.body);

  const [run] = await waitForRuns(1);

  await run.options.onAssistantMessage({
    assistantMessageId: 'assistant-fixture-d001',
    text: 'Начало отв',
    sourceRevision: 1,
    complete: false,
  });
  finish(run);
  await waitFor(() => events.some((entry) => entry.event === 'chat-done'), { what: 'конец хода' });

  const { chat } = (await app.inject('/api/chat/store/chat/chat-fixture?window=1')).json();
  const replies = chat.messages.filter((row) => row.role !== 'user');

  assert.equal(replies.length, 2);
  assert.deepEqual(replies.map((row) => row.modelRef), [TEST_MODEL_REF, TEST_MODEL_REF]);

  const blocks = events
    .filter((entry) => entry.event === 'assistant-block')
    .map((entry) => entry.data)
    .filter((block) => block.assistantMessageId === 'assistant-fixture-d001');

  return { blocks, replies, app };
}

test('ошибка исполнителя закрывает его черновик как оборванный', async (t) => {
  const { blocks } = await runWithDraft(t, (run) => run.fail('поток оборвался'));

  assert.equal(blocks.at(-1).abandoned, true);
  assert.equal(blocks.at(-1).complete, false);
  assert.equal(blocks.at(-1).text, 'Начало отв');
});

test('ошибка остаётся последней записью после обрыва черновика', async (t) => {
  const { app, replies } = await runWithDraft(t, (run) => run.fail('поток оборвался'));

  assert.equal(replies.at(-1).role, 'error');
  assert.equal(replies.at(-2).abandoned, true);

  const page = await app.inject('/api/chat/store/chat/chat-fixture?window=1&limit=1');

  assert.deepEqual(page.json().chat.messages.map((row) => row.role), ['error']);
});

test('успешный ход без завершения реплики тоже не оставляет «Пишет…»', async (t) => {
  const { blocks, replies } = await runWithDraft(t, (run) => run.release('Итог'));

  assert.equal(blocks.at(-1).abandoned, true);
  assert.equal(blocks.at(-1).text, 'Начало отв');
  assert.deepEqual(replies.map((row) => row.text), ['Начало отв', 'Итог']);
});

test('итог с собственным id остаётся последним после оборванного пояснения', async (t) => {
  const { replies } = await runWithDraft(t, (run) => run.release('Готово', {
    assistantMessageId: 'another-answer',
  }));

  assert.deepEqual(replies.map((row) => row.text), ['Начало отв', 'Готово']);
  assert.equal(replies[0].abandoned, true);
  assert.equal(replies[1].assistantMessageId, 'another-answer');
});

test('запоздавшая дельта с новым id при записи итога не становится репликой', async (t) => {
  const append = ChatHistoryWriter.prototype.appendFinal;
  let publish;

  t.mock.method(ChatHistoryWriter.prototype, 'appendFinal', async function (chatId, final) {
    const receipt = await append.call(this, chatId, final);

    await publish({
      assistantMessageId: 'assistant-during-final',
      text: 'Поздняя дельта',
      sourceRevision: 1,
      complete: false,
    });

    return receipt;
  });

  const { replies } = await runWithDraft(t, (run) => {
    publish = run.options.onAssistantMessage;
    run.release('Готово');
  });

  assert.deepEqual(replies.map((row) => row.text), ['Начало отв', 'Готово']);
});

test('полный итог закрывает свой черновик и переживает поздние события и перезапуск', async (t) => {
  const { executor, waitForRuns } = controlledExecutor();
  const { app, events, root } = await chatAppFixture(t, { executor });
  const chatKey = 'chat-final';
  const assistantMessageId = 'answer-final';
  const reply = 'Проверил восстановление. История открывается целиком.';
  const draft = {
    assistantMessageId,
    text: 'Проверил восстанов',
    sourceRevision: 1,
    complete: false,
  };

  const started = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(chatKey, 'turn-final-draft', 'Проверь историю'),
  });

  assert.equal(started.statusCode, 202, started.body);

  const [run] = await waitForRuns(1);
  const send = run.options.onAssistantMessage;
  const steps = Array.from({ length: 182 }, (_, index) => ({
    k: 'text',
    text: `Проверка ${index + 1}`,
  }));

  await send(draft);
  run.release(reply, { assistantMessageId, steps });
  await waitFor(() => events.some((entry) => entry.event === 'chat-done'));
  await send({ ...draft, abandoned: true });
  await send({ ...draft, complete: true });

  const blocks = events.filter((entry) => entry.event === 'assistant-block').map((entry) => entry.data);
  const { runId } = blocks[0];

  await app.close();

  const { app: reopened } = await chatAppFixture(t, { executor, root });
  const history = await reopened.inject(`/api/chat/store/chat/${chatKey}?window=1`);
  const { messages } = history.json().chat;

  assert.equal(messages.length, 2);
  assert.equal(messages[1].text, reply);
  assert.equal(messages[1].kind, undefined);
  assert.equal(messages[1].abandoned, undefined);
  assert.equal(messages[1].steps.length, steps.length);
  assert.deepEqual(blocks.map((block) => [block.text, block.complete]), [
    [draft.text, false],
    [reply, true],
  ]);

  const page = await reopened.inject(`/api/chat/in-turn?chatKey=${chatKey}&runId=${runId}`);
  const { entries } = page.json();

  assert.equal(entries.length, 1);
  assert.equal(entries[0].text, reply);
  assert.equal(entries[0].complete, true);
  assert.equal(entries[0].sequence, messages[1].sequence);
});

test('поздний колбэк исполнителя после конца хода не заводит блок', async (t) => {
  const { executor, waitForRuns } = controlledExecutor();
  const { app, events, root } = await chatAppFixture(t, { executor });

  await saveChat(app, 'chat-fixture');

  const started = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody('chat-fixture', 'turn-fixture-d002', 'Проверь файл'),
  });

  assert.equal(started.statusCode, 202, started.body);

  const [run] = await waitForRuns(1);

  await run.options.onAssistantMessage({
    assistantMessageId: 'assistant-fixture-d002',
    text: 'Начало ответа',
    sourceRevision: 1,
    complete: false,
  });
  run.release('Итог');
  await waitFor(() => events.some((entry) => entry.event === 'chat-done'), { what: 'конец хода' });

  const done = events.find((entry) => entry.event === 'chat-done');
  const doneAt = events.indexOf(done);

  // Колбэк пришёл уже после конца хода. Ждём сам publish: он и делает запись на диск.
  await run.options.onAssistantMessage({
    assistantMessageId: 'assistant-fixture-late1',
    text: 'Поздняя дельта',
    sourceRevision: 1,
    complete: false,
  });

  const late = events.slice(doneAt)
    .filter((entry) => entry.event === 'assistant-block')
    .map((entry) => entry.data);

  assert.deepEqual(late.filter((block) => block.complete === false && !block.abandoned), [],
    'после конца хода окно не получает открытых блоков');

  // Дurable-часть — лента чата: закрытый концом хода черновик лежит брошенным,
  // поздняя дельта не завела ни события, ни записи.
  const response = await app.inject({ method: 'GET', url: '/api/chat/store/chat/chat-fixture' });
  const messages = response.json().chat.messages;
  const draft = messages.find((m) => m.assistantMessageId === 'assistant-fixture-d002');

  assert.equal(draft.abandoned, true, 'черновик хода брошен концом хода');
  assert.equal(messages.some((m) => m.assistantMessageId === 'assistant-fixture-late1'), false,
    'поздняя дельта не заводит блок в ленте');
});

test('после падения сервера открытый блок прошлого процесса брошен на старте', async (t) => {
  const first = controlledExecutor();
  const crashed = await chatAppFixture(t, { executor: first.executor });

  await saveChat(crashed.app, 'chat-fixture');

  const started = await crashed.app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody('chat-fixture', 'turn-fixture-d004', 'Проверь файл'),
  });

  assert.equal(started.statusCode, 202, started.body);

  const [run] = await first.waitForRuns(1);

  await run.options.onAssistantMessage({
    assistantMessageId: 'assistant-fixture-d004',
    text: 'Начало отв',
    sourceRevision: 1,
    complete: false,
  });

  // Падение: незакрытый блок жил только в памяти публикаций — на диске его нет.
  // Новый процесс поднимается на том же root и сверяет журнал ходов: незавершённый
  // получает в ленту ошибку с меткой перезапуска, фантомного блока не появляется.
  await crashed.app.close();

  const revived = await chatAppFixture(t, {
    executor: controlledExecutor().executor, root: crashed.root,
  });

  const response = await revived.app.inject({
    method: 'GET', url: '/api/chat/store/chat/chat-fixture',
  });
  const messages = response.json().chat.messages;

  assert.equal(messages.some((m) => m.assistantMessageId === 'assistant-fixture-d004'
    && m.complete === true), false, 'брошенный блок не объявился полным');

  const failure = messages.find((m) => m.turnId === 'turn-fixture-d004' && m.role === 'error');

  assert.ok(failure, 'ход прерван перезапуском и это записано');
  assert.equal(failure.interruptedBy, 'server_shutdown');
  assert.deepEqual(failure.modelRef, TEST_MODEL_REF, 'автор восстановлен и без закрытого блока');
});

test('после перезапуска у пояснения и прерванного итога остаётся исполнитель запуска', async (t) => {
  const first = controlledExecutor();
  const { app, root } = await chatAppFixture(t, {
    executor: first.executor,
    modelsRegistry: async () => ({
      'test-provider': [{ id: 'test-model' }],
      other: [{ id: 'test-model' }],
    }),
  });
  const id = 'chat-author';
  const url = '/api/chat/store/chat/' + id;

  await saveChat(app, id);

  const started = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(id, 'turn-author-001'),
  });

  assert.equal(started.statusCode, 202, started.body);

  const [run] = await first.waitForRuns(1);

  await run.options.onAssistantMessage({
    assistantMessageId: 'assistant-author-001',
    text: 'Промежуточный ответ',
    sourceRevision: 1,
    complete: true,
  });

  const before = (await app.inject(url + '?window=1')).json().chat;

  assert.deepEqual(before.messages.at(-1).modelRef, TEST_MODEL_REF);

  await app.close();

  const second = controlledExecutor();
  const revived = await chatAppFixture(t, {
    executor: second.executor,
    root,
    modelsRegistry: async () => ({ other: [{ id: 'test-model' }] }),
  });
  const other = { provider: 'other', model: 'test-model' };
  const changed = await revived.app.inject({
    method: 'PATCH',
    url,
    payload: { patch: { modelRef: other } },
  });

  assert.equal(changed.statusCode, 200, changed.body);

  const { chat } = (await revived.app.inject(url + '?window=1')).json();
  const [question, block, interrupted] = chat.messages;

  assert.equal(chat.messages.length, 3);
  assert.deepEqual(chat.modelRef, other);
  assert.equal(question.modelRef, undefined);
  assert.equal(block.kind, 'assistant-block');
  assert.equal(block.runId, interrupted.runId);
  assert.equal(interrupted.interruptedBy, 'server_shutdown');
  assert.deepEqual(block.modelRef, TEST_MODEL_REF);
  assert.deepEqual(interrupted.modelRef, TEST_MODEL_REF);
  assert.equal(second.runs.length, 0);
});

test('сторож: «Стоп» посреди реплики закрывает её черновик как оборванный', async (t) => {
  const { executor, waitForRuns } = controlledExecutor();
  const { app, events } = await chatAppFixture(t, { executor });

  await saveChat(app, 'chat-fixture');

  const started = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody('chat-fixture', 'turn-fixture-d003', 'Проверь файл'),
  });

  assert.equal(started.statusCode, 202, started.body);

  const [run] = await waitForRuns(1);

  await run.options.onAssistantMessage({
    assistantMessageId: 'assistant-fixture-d003',
    text: 'Начало отв',
    sourceRevision: 1,
    complete: false,
  });

  const stopped = await app.inject({
    method: 'POST',
    url: '/api/chat/stop',
    payload: { chatKey: 'chat-fixture' },
  });

  assert.equal(stopped.json().ok, true, stopped.body);
  await waitFor(() => events.some((entry) => entry.event === 'chat-done'), { what: 'конец хода' });

  const blocks = events
    .filter((entry) => entry.event === 'assistant-block')
    .map((entry) => entry.data)
    .filter((block) => block.assistantMessageId === 'assistant-fixture-d003');

  assert.equal(blocks.at(-1).abandoned, true);
  assert.equal(blocks.at(-1).complete, false);
  assert.equal(blocks.at(-1).text, 'Начало отв');
});
