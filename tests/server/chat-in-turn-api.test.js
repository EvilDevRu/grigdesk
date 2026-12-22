// HTTP-канал уточнений: приём, отказы, восстановление и публикация в active.
//
// Проверяем настоящий модуль чата и настоящий Fastify: окно получает короткий ответ сразу
// после устойчивой записи, а доставку выполняет координатор, не создавая второй обычный ход.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';

import { storeChatAttachment } from '../../server/src/lib/chat/attachments.ts';
import { decodeInTurnPage } from '../../web/src/shared/chatContracts.ts';
import {
  chatAppFixture,
  saveChat,
  turnBody,
  waitFor,
} from './helpers/chat-turns.js';

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });

  return { promise, resolve };
}

/**
 * Исполнитель под управлением теста: сам объявляет канал, отдаёт порт и записывает,
 * что именно ему передали. Настоящих моделей и процессов здесь нет.
 */
function inTurnExecutor({ registerPort = true, images = false } = {}) {
  const runs = [];
  const delivered = [];

  const executor = {
    id: 'test-provider',
    inTurnInput: {
      protocol: 1,
      text: true,
      confirmation: 'forwarded',
      ...(images ? { images: true } : {}),
    },
    async run(options) {
      const hold = deferred();
      const run = {
        options,
        hold,
        closed: false,
        result: { ok: true, state: 'forwarded' },
      };

      runs.push(run);

      if (registerPort) {
        options.onInTurnReady?.({
          async deliver(input) {
            delivered.push(input);

            return run.result;
          },
          close(reason) {
            run.closed = true;
            run.closeReason = reason;
          },
        });
      }

      await hold.promise;

      return { reply: 'готово', sessionId: 'session-fixture', steps: [] };
    },
  };

  return { executor, runs, delivered };
}

/** Запуск обычного хода по протоколу приёма: окно получает 202 и turnId. */
async function startTurn(app, chatKey, turnId, message = 'исследуй два файла') {
  const answer = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(chatKey, turnId, message),
  });

  assert.equal(answer.statusCode, 202, answer.body);

  return answer.json();
}

/** Текущий запуск чата, как его видит окно: runId и состояние канала уточнений. */
async function activeRun(app, chatKey) {
  const active = await app.inject({ method: 'GET', url: '/api/chat/active' });

  return active.json().active.find((entry) => entry.chatKey === chatKey) || null;
}

test('уточнение принимается по 202, доходит до порта и восстанавливается через GET', async (t) => {
  const { executor, runs, delivered } = inTurnExecutor();
  const { app, events } = await chatAppFixture(t, { executor });

  await saveChat(app, 'chat-fixture');
  await startTurn(app, 'chat-fixture', 'turn-fixture-0001');

  const started = await waitFor(async () => {
    const run = await activeRun(app, 'chat-fixture');

    return run?.inTurn?.available ? run : null;
  }, { what: 'готовый канал запуска' });

  assert.match(started.runId, /^run-[A-Za-z0-9-]{8,80}$/);
  assert.equal(started.inTurn.available, true);
  assert.equal(runs.length, 1);

  const accepted = await app.inject({
    method: 'POST',
    url: '/api/chat/in-turn',
    payload: {
      chatKey: 'chat-fixture',
      targetRunId: started.runId,
      messageId: 'message-fixture-0001',
      text: 'Почему выбран первый файл?',
    },
  });

  assert.equal(accepted.statusCode, 202, accepted.body);
  assert.equal(accepted.json().accepted, true);
  assert.equal(accepted.json().state, 'accepted');
  assert.equal(accepted.json().runId, started.runId);

  await waitFor(() => delivered.some((item) => item.messageId === 'message-fixture-0001'), {
    what: 'передачу уточнения в порт',
  });

  const receipt = await app.inject({
    method: 'GET',
    url: '/api/chat/in-turn?chatKey=chat-fixture&ids=message-fixture-0001,message-unknown-01',
  });
  const body = receipt.json();

  assert.equal(body.messages['message-fixture-0001'].state, 'forwarded');
  assert.equal(body.messages['message-fixture-0001'].sequence, 1);
  assert.equal(body.messages['message-unknown-01'], null);

  const runId = started.runId;
  const page = await app.inject({
    method: 'GET',
    url: `/api/chat/in-turn?chatKey=chat-fixture&runId=${runId}`,
  });
  const pageBody = page.json();

  assert.equal(pageBody.entries.length, 1);
  assert.equal(pageBody.entries[0].messageId, 'message-fixture-0001');
  assert.equal(pageBody.throughSequence, 1);
  assert.equal(pageBody.nextAfterSequence, null);

  assert.ok(events.some((event) => event.event === 'chat-in-turn'), 'событие канала ушло окнам');
  const start = events.find((event) => event.event === 'chat-turn-start');

  assert.equal(start.data.runId, runId, 'окно узнаёт runId из chat-turn-start');
});

test('дубликат, конфликт и негодные поля отвечают детерминированно', async (t) => {
  const { executor } = inTurnExecutor();
  const { app } = await chatAppFixture(t, { executor });

  await saveChat(app, 'chat-fixture');
  await startTurn(app, 'chat-fixture', 'turn-fixture-0001');

  const started = await waitFor(async () => {
    const run = await activeRun(app, 'chat-fixture');

    return run?.inTurn?.available ? run : null;
  }, { what: 'готовый канал запуска' });

  const payload = {
    chatKey: 'chat-fixture',
    targetRunId: started.runId,
    messageId: 'message-fixture-0001',
    text: 'Почему выбран первый файл?',
  };

  assert.equal((await app.inject({ method: 'POST', url: '/api/chat/in-turn', payload })).statusCode, 202);

  const duplicate = await app.inject({ method: 'POST', url: '/api/chat/in-turn', payload });

  assert.equal(duplicate.statusCode, 202);
  assert.equal(duplicate.json().duplicate, true);

  const conflict = await app.inject({
    method: 'POST',
    url: '/api/chat/in-turn',
    payload: { ...payload, text: 'Совсем другой вопрос' },
  });

  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.json().error, 'message_conflict');

  const unknownField = await app.inject({
    method: 'POST',
    url: '/api/chat/in-turn',
    payload: { ...payload, model: 'evil-model' },
  });

  assert.equal(unknownField.statusCode, 400);
  assert.equal(unknownField.json().error, 'invalid_in_turn_message');

  const badId = await app.inject({
    method: 'POST',
    url: '/api/chat/in-turn',
    payload: { ...payload, messageId: 'short' },
  });

  assert.equal(badId.statusCode, 400);

  const tooLarge = await app.inject({
    method: 'POST',
    url: '/api/chat/in-turn',
    payload: { ...payload, messageId: 'message-fixture-0002', text: 'я'.repeat(20_000) },
  });

  assert.equal(tooLarge.statusCode, 413);
  assert.equal(tooLarge.json().error, 'message_too_large');
});

test('без активного запуска и без готового порта уточнение не принимается', async (t) => {
  const { executor } = inTurnExecutor({ registerPort: false });
  const { app } = await chatAppFixture(t, { executor });

  await saveChat(app, 'chat-fixture');
  await startTurn(app, 'chat-fixture', 'turn-fixture-0001');

  const started = await waitFor(() => activeRun(app, 'chat-fixture'), {
    what: 'запись запуска в active',
  });

  const unavailable = await app.inject({
    method: 'POST',
    url: '/api/chat/in-turn',
    payload: {
      chatKey: 'chat-fixture',
      targetRunId: started.runId,
      messageId: 'message-fixture-0001',
      text: 'Вопрос без готового транспорта',
    },
  });

  assert.equal(unavailable.statusCode, 409);
  assert.equal(unavailable.json().error, 'in_turn_unavailable');
  assert.equal(unavailable.json().reason, 'not_ready');

  const noRun = await app.inject({
    method: 'POST',
    url: '/api/chat/in-turn',
    payload: {
      chatKey: 'chat-fixture',
      targetRunId: 'run-does-not-exist',
      messageId: 'message-fixture-0002',
      text: 'Вопрос в пустоту',
    },
  });

  assert.equal(noRun.statusCode, 409);
  assert.equal(noRun.json().error, 'turn_changed');
});

test('GET не отдаёт чужие записи и объявляет протокол в истории', async (t) => {
  const { executor } = inTurnExecutor();
  const { app } = await chatAppFixture(t, { executor });

  await saveChat(app, 'chat-fixture');
  await saveChat(app, 'chat-other');

  const store = await app.inject({ method: 'GET', url: '/api/chat/store/list?page=1&archived=0' });

  assert.equal(store.json().inTurnProtocol, 1);

  const foreign = await app.inject({
    method: 'GET',
    url: '/api/chat/in-turn?chatKey=chat-other&runId=run-fixture-absent',
  });

  assert.equal(foreign.statusCode, 404);

  const missingKey = await app.inject({ method: 'GET', url: '/api/chat/in-turn' });

  assert.equal(missingKey.statusCode, 400);

  const tooMany = await app.inject({
    method: 'GET',
    url: `/api/chat/in-turn?chatKey=chat-fixture&ids=${Array.from({ length: 51 }, (_, index) => `message-${index}`).join(',')}`,
  });

  assert.equal(tooMany.statusCode, 400);
});

test('вопрос исполнителя закрывает общий канал уточнений до ответа человека', async (t) => {
  const { executor, runs, delivered } = inTurnExecutor();
  const { app, events } = await chatAppFixture(t, { executor });
  await saveChat(app, 'chat-fixture');
  await startTurn(app, 'chat-fixture', 'turn-fixture-0001');
  const started = await waitFor(async () => {
    const run = await activeRun(app, 'chat-fixture');
    return run?.inTurn?.available ? run : null;
  }, { what: 'готовый канал запуска' });
  const question = runs[0].options.onPermission({
    tool: 'Вопрос агента', isQuestion: true,
    questions: [{ key: 'q1', question: 'Как продолжить?', options: [] }],
  });
  await waitFor(async () => (await activeRun(app, 'chat-fixture'))?.inTurn?.reason === 'awaiting_answer', {
    what: 'барьер вопроса',
  });
  const refused = await app.inject({
    method: 'POST', url: '/api/chat/in-turn',
    payload: {
      chatKey: 'chat-fixture', targetRunId: started.runId,
      messageId: 'message-fixture-0001', text: 'Почему выбран первый файл?',
    },
  });
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.json().reason, 'awaiting_answer');
  assert.equal(delivered.length, 0);
  const pid = events.find((event) => event.event === 'chat-question')?.data?.pid;
  assert.ok(pid);
  const answered = await app.inject({
    method: 'POST', url: `/api/chat/permission/${pid}`,
    payload: { answers: [{ text: 'Проверяй дальше.' }] },
  });
  assert.equal(answered.statusCode, 200);
  assert.equal((await question).text, 'Проверяй дальше.');
  await waitFor(async () => (await activeRun(app, 'chat-fixture'))?.inTurn?.available, {
    what: 'возобновление канала',
  });
  const accepted = await app.inject({
    method: 'POST', url: '/api/chat/in-turn',
    payload: {
      chatKey: 'chat-fixture', targetRunId: started.runId,
      messageId: 'message-fixture-0001', text: 'Почему выбран первый файл?',
    },
  });
  assert.equal(accepted.statusCode, 202);
  await waitFor(() => delivered.length === 1, { what: 'доставку после ответа' });
});

test('Claude MCP-вопрос использует тот же барьер активного хода', async (t) => {
  const { executor, delivered } = inTurnExecutor();
  const { app, events } = await chatAppFixture(t, { executor });
  await saveChat(app, 'chat-fixture');
  await startTurn(app, 'chat-fixture', 'turn-fixture-0001');
  const started = await waitFor(async () => {
    const run = await activeRun(app, 'chat-fixture');
    return run?.inTurn?.available ? run : null;
  }, { what: 'готовый канал запуска' });
  const pending = app.inject({
    method: 'POST', url: '/api/chat/permission-request',
    payload: {
      chatKey: 'chat-fixture', tool_name: 'AskUserQuestion',
      input: { questions: [{ question: 'Как продолжить?' }] },
    },
  });
  const pid = await waitFor(() => events.find((event) => event.event === 'chat-question')?.data?.pid, {
    what: 'MCP-вопрос Claude',
  });
  assert.equal((await activeRun(app, 'chat-fixture')).inTurn.reason, 'awaiting_answer');
  const refused = await app.inject({
    method: 'POST', url: '/api/chat/in-turn',
    payload: {
      chatKey: 'chat-fixture', targetRunId: started.runId,
      messageId: 'message-fixture-0001', text: 'Почему выбран первый файл?',
    },
  });
  assert.equal(refused.json().reason, 'awaiting_answer');
  assert.equal(delivered.length, 0);
  await app.inject({
    method: 'POST', url: `/api/chat/permission/${pid}`,
    payload: { answers: [{ text: 'Проверяй дальше.' }] },
  });
  assert.match((await pending).json().message, /Проверяй дальше/u);
  await waitFor(async () => (await activeRun(app, 'chat-fixture'))?.inTurn?.available, {
    what: 'возобновление после MCP-вопроса',
  });
});

/** Готовый канал запуска: тест ждёт, пока транспорт объявит порт. */
async function readyRun(app, chatKey) {
  return waitFor(async () => {
    const run = await activeRun(app, chatKey);

    return run?.inTurn?.available ? run : null;
  }, { what: 'готовый канал запуска' });
}

test('курсор уточнения находит те же блоки до финала, после финала и после перезапуска', async (t) => {
  const { executor, runs } = inTurnExecutor();
  const { app, root, events } = await chatAppFixture(t, { executor });
  const chatKey = 'cursor-chat';
  const turnId = 'turn-cursor-page';

  await startTurn(app, chatKey, turnId);

  const { runId } = await readyRun(app, chatKey);
  const receipt = await app.inject({
    method: 'POST',
    url: '/api/chat/in-turn',
    payload: {
      chatKey,
      targetRunId: runId,
      messageId: 'cursor-message',
      text: 'Следующий вопрос'
    },
  });

  assert.equal(receipt.statusCode, 202, receipt.body);

  for (const assistantMessageId of ['cursor-first', 'cursor-second']) {
    await runs[0].options.onAssistantMessage({
      assistantMessageId,
      sourceRevision: 1,
      text: 'Блок',
      complete: true
    });
  }

  const url = `/api/chat/in-turn?chatKey=${chatKey}&runId=${runId}&limit=1`;
  const afterReceipt = `${url}&afterSequence=${receipt.json().sequence}`;
  const before = decodeInTurnPage((await app.inject(afterReceipt)).json());

  assert.equal(before.entries[0].assistantMessageId, 'cursor-first');
  assert.equal(before.entries[0].sequence, receipt.json().sequence + 1);
  assert.equal(before.nextAfterSequence, before.entries[0].sequence);

  runs[0].hold.resolve();
  await waitFor(() => events.some(({ event, data }) => event === 'chat-done' && data.turnId === turnId));

  const after = decodeInTurnPage((await app.inject(afterReceipt)).json());

  assert.deepEqual(after.entries, before.entries);
  assert.equal(after.nextAfterSequence, before.nextAfterSequence);
  await app.close();

  const { app: restarted } = await chatAppFixture(t, { executor, root });
  const first = decodeInTurnPage((await restarted.inject(afterReceipt)).json());
  const next = await restarted.inject(`${url}&afterSequence=${first.nextAfterSequence}`
    + `&throughSequence=${first.throughSequence}`);
  const second = decodeInTurnPage(next.json());

  assert.deepEqual(first.entries, before.entries);
  assert.equal(second.entries[0].assistantMessageId, 'cursor-second');
  assert.equal(second.entries[0].sequence, first.nextAfterSequence + 1);
  assert.equal(second.nextAfterSequence, null);
});

test('картинка уточнения доходит до порта и возвращается при чтении окна', async (t) => {
  const { executor, delivered } = inTurnExecutor({ images: true });
  const { app, config } = await chatAppFixture(t, { executor });
  const attachDir = path.join(config.chatsDir, 'attachments');
  const shot = await storeChatAttachment(attachDir, 'shot.png', Readable.from(['png-bytes']));

  await fs.writeFile(path.join(attachDir, '1700000000001-notes.txt'), 'text');
  await saveChat(app, 'chat-fixture');
  await startTurn(app, 'chat-fixture', 'turn-fixture-0001');

  const started = await readyRun(app, 'chat-fixture');
  const payload = {
    chatKey: 'chat-fixture',
    targetRunId: started.runId,
    messageId: 'message-fixture-0001',
    text: 'Сравни с референсом',
    attachments: [{ file: shot.file, name: 'shot.png' }],
  };
  const accepted = await app.inject({ method: 'POST', url: '/api/chat/in-turn', payload });

  assert.equal(accepted.statusCode, 202, accepted.body);
  assert.deepEqual(accepted.json().attachments, [{
    file: shot.file,
    name: 'shot.png',
    url: `/api/chat/attachment/${shot.file}`,
    mime: 'image/png',
  }]);

  const reading = await app.inject('/api/chat/store/chat/chat-fixture?window=1');
  const stored = reading.json().chat.messages.find(({ messageId }) => messageId === payload.messageId);

  assert.deepEqual(stored.attachments, accepted.json().attachments);
  assert.equal((await app.inject(stored.attachments[0].url)).body, 'png-bytes');

  const sent = await waitFor(() => delivered.find((item) => item.messageId === 'message-fixture-0001'), {
    what: 'передачу картинки в порт',
  });
  const realPath = await fs.realpath(shot.path);

  assert.deepEqual(sent.images, [{ path: realPath }]);
  assert.match(sent.text, /\[Вложения\]/);
  assert.ok(sent.text.includes(realPath), 'агент видит путь файла и может открыть его сам');
  assert.match(sent.text, /Сравни с референсом/);

  const missing = await app.inject({
    method: 'POST',
    url: '/api/chat/in-turn',
    payload: {
      ...payload,
      messageId: 'message-fixture-0002',
      attachments: [{ file: '1700000000009-gone.png', name: 'gone.png' }],
    },
  });

  assert.equal(missing.statusCode, 400);
  assert.equal(missing.json().error, 'invalid_in_turn_message');

  const notImage = await app.inject({
    method: 'POST',
    url: '/api/chat/in-turn',
    payload: {
      ...payload,
      messageId: 'message-fixture-0003',
      attachments: [{ file: '1700000000001-notes.txt', name: 'notes.txt' }],
    },
  });

  assert.equal(notImage.statusCode, 400, 'в текущий ход передаются только картинки');
});

test('исполнитель без картинок в ходе отказывает уточнению с вложением', async (t) => {
  const { executor, delivered } = inTurnExecutor();
  const { app, config } = await chatAppFixture(t, { executor });
  const attachDir = path.join(config.chatsDir, 'attachments');

  await fs.mkdir(attachDir, { recursive: true });
  await fs.writeFile(path.join(attachDir, '1700000000000-shot.png'), 'png-bytes');
  await saveChat(app, 'chat-fixture');
  await startTurn(app, 'chat-fixture', 'turn-fixture-0001');

  const started = await readyRun(app, 'chat-fixture');
  const refused = await app.inject({
    method: 'POST',
    url: '/api/chat/in-turn',
    payload: {
      chatKey: 'chat-fixture',
      targetRunId: started.runId,
      messageId: 'message-fixture-0001',
      text: 'Сравни с референсом',
      attachments: [{ file: '1700000000000-shot.png', name: 'shot.png' }],
    },
  });

  assert.equal(refused.statusCode, 409);
  assert.equal(refused.json().error, 'in_turn_unavailable');
  assert.equal(refused.json().reason, 'unsupported');
  assert.equal(delivered.length, 0);
});
