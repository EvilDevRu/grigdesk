// HTTP-канал уточнений: приём, отказы, восстановление и публикация в active.
//
// Проверяем настоящий модуль чата и настоящий Fastify: окно получает короткий ответ сразу
// после устойчивой записи, а доставку выполняет координатор, не создавая второй обычный ход.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';

import { ChatInTurnLedger } from '../../server/src/lib/chat/inTurnLedger.ts';
import { storeChatAttachment } from '../../server/src/lib/chat/attachments.ts';
import {
  chatAppFixture,
  saveChat,
  turnBody,
  waitFor,
} from './helpers/chat-turns.js';

/**
 * Проверяем обязательные поля выдачи на уровне HTTP. Сохранённые квитанции
 * и части ответа должны одинаково прочитаться после перезапуска сервера.
 */
function decodeInTurnPage(page) {
  assert.ok(Array.isArray(page.entries));

  for (const entry of page.entries) {
    for (const key of ['runId', 'chatKey', 'text']) {
      assert.equal(typeof entry[key], 'string');
    }

    assert.equal(typeof entry.revision, 'number');
    assert.equal(typeof entry.sequence, 'number');

    if (typeof entry.messageId === 'string') {
      const states = ['accepted', 'delivering', 'forwarded', 'consumed', 'failed', 'unknown'];

      assert.ok(states.includes(entry.state));
    } else {
      assert.equal(typeof entry.assistantMessageId, 'string');
      assert.equal(typeof entry.complete, 'boolean');
    }
  }

  return page;
}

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

  assert.equal((await app.inject({
    method: 'POST',
    url: '/api/chat/in-turn',
    payload,
  })).statusCode, 202);

  const duplicate = await app.inject({
    method: 'POST',
    url: '/api/chat/in-turn',
    payload,
  });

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
  const accepted = await app.inject({
    method: 'POST',
    url: '/api/chat/in-turn',
    payload,
  });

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

/**
 * Граница публикации 202 и передача в порт происходят отдельно.
 * Тесты завершения ждут журнал и финал того же запуска, без пауз по таймеру.
 */
async function finishRun(fixture, run, turnId) {
  run.hold.resolve();
  await waitFor(() => fixture.events.some(({ event, data }) => (
    event === 'chat-done' && data.turnId === turnId
  )));
}

test('повтор уточнения во время другого запуска, после очистки и удаления не пишет в ленту', async (t) => {
  const { executor, runs, delivered } = inTurnExecutor();
  const fixture = await chatAppFixture(t, { executor });
  const { app } = fixture;
  const chatKey = 'original-owner';
  const turnId = 'turn-original-receipt';
  const url = `/api/chat/store/chat/${chatKey}`;

  await startTurn(app, chatKey, turnId);

  const { runId } = await readyRun(app, chatKey);
  const payload = {
    chatKey,
    targetRunId: runId,
    messageId: 'message-original',
    text: 'Не передавать другому исполнителю',
  };
  /**
   * Повторяем ровно тот же запрос с прежним идентификатором.
   * Ответ должен подтверждать приём и при повторной доставке.
   */
  const submit = async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/chat/in-turn',
      payload,
    });

    assert.equal(response.statusCode, 202, response.body);
    assert.equal(response.json().parentTurnId, turnId);

    return response.json();
  };
  const concurrent = await Promise.all([submit(), submit(), submit()]);

  assert.equal(concurrent.filter((entry) => entry.duplicate).length, 2);
  assert.deepEqual(concurrent.map((entry) => entry.sequence), [1, 1, 1]);
  await waitFor(() => delivered.length);
  await finishRun(fixture, runs[0], turnId);

  const next = 'turn-after-receipt';

  await startTurn(app, chatKey, next);
  await readyRun(app, chatKey);
  assert.equal((await submit()).duplicate, true);
  await finishRun(fixture, runs[1], next);

  const before = (await app.inject(url)).json().chat;

  assert.equal(before.messages.filter((row) => row.messageId === payload.messageId).length, 1);

  const cleared = await app.inject({ method: 'POST', url: url + '/clear' });

  assert.equal(cleared.statusCode, 200, cleared.body);
  assert.equal((await submit()).duplicate, true);

  const after = (await app.inject(url)).json().chat;

  assert.deepEqual(after.messages, []);
  assert.equal(after.revision, cleared.json().revision);
  assert.equal((await app.inject({ method: 'DELETE', url })).json().removed, true);
  assert.equal((await submit()).duplicate, true);
  assert.equal((await app.inject(url)).statusCode, 404);
  assert.equal(delivered.length, 1);
});

test('после обрыва до отметки о переносе startup сверяет запись и сохраняет старый срок TTL', async (t) => {
  const { executor, runs, delivered } = inTurnExecutor();
  const first = await chatAppFixture(t, { executor });
  const { app, config, root } = first;
  const chatKey = 'pending-ack';
  const turnId = 'turn-pending-ack';
  const messageId = 'message-pending-ack';
  const url = `/api/chat/store/chat/${chatKey}`;
  const file = path.join(config.chatsDir, 'in-turn', chatKey, messageId + '.json');
  const marker = t.mock.method(ChatInTurnLedger.prototype, 'markSavedToHistory', async () => {
    throw new Error('fsync');
  });

  await startTurn(app, chatKey, turnId);

  const { runId } = await readyRun(app, chatKey);
  const response = await app.inject({
    method: 'POST',
    url: '/api/chat/in-turn',
    payload: {
      chatKey,
      messageId,
      targetRunId: runId,
      text: 'Сверить сохранение',
      sentAt: 12,
    },
  });

  assert.equal(response.statusCode, 202, response.body);
  await waitFor(() => delivered.length);
  await finishRun(first, runs[0], turnId);

  const before = (await app.inject(url)).json().chat;
  const beforeWindow = (await app.inject(url + '?window=1')).json();
  const saved = before.messages.find((message) => message.messageId === messageId);

  assert.equal(saved.sentAt, 12);
  assert.notEqual(response.json().acceptedAt, saved.sentAt);
  assert.deepEqual(saved.receipt, { acceptedAt: response.json().acceptedAt });
  assert.deepEqual(beforeWindow.chat.messages, before.messages);
  assert.equal(beforeWindow.window.receipts.length, 1);

  const [hint] = beforeWindow.window.receipts;

  assert.deepEqual(hint, {
    index: before.messages.indexOf(saved),
    runId,
    messageId,
    sequence: response.json().sequence,
    acceptedAt: response.json().acceptedAt,
    revision: 3,
    state: 'forwarded',
  });

  const target = beforeWindow.chat.messages[hint.index];

  assert.equal(target.messageId, hint.messageId);
  assert.equal(target.runId, hint.runId);
  assert.equal(target.sequence, hint.sequence);
  assert.equal(target.receipt.acceptedAt, hint.acceptedAt);
  await app.close();
  marker.mock.restore();

  const read = async () => JSON.parse(await fs.readFile(file, 'utf8'));
  const entry = await read();

  assert.equal(entry.savedToHistoryAt, undefined);
  assert.equal(entry.state, 'forwarded');
  entry.updatedAt -= 8 * 86400000;
  await fs.writeFile(file, JSON.stringify(entry));

  const second = await chatAppFixture(t, { root, executor });
  const marked = await read();

  assert.ok(marked.savedToHistoryAt);
  assert.equal(marked.updatedAt, entry.updatedAt);
  assert.equal(marked.revision, entry.revision);
  assert.deepEqual((await second.app.inject(url)).json().chat.messages, before.messages);

  // Первый перезапуск нормализует модель и привязку синтетического
  // исполнителя. Сравниваем версии по обе стороны самой очистки квитанции.
  const restored = (await second.app.inject(url + '?window=1')).json();

  assert.deepEqual(restored.window.receipts, [hint]);
  await second.app.close();

  const third = await chatAppFixture(t, { root, executor });

  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  assert.deepEqual((await third.app.inject(url)).json().chat.messages, before.messages);

  const expired = (await third.app.inject(url + '?window=1')).json();

  assert.equal(expired.window.receipts, undefined);
  assert.equal(expired.version, restored.version);
  assert.equal(expired.window.baseHash, beforeWindow.window.baseHash);
  assert.deepEqual(expired.chat.messages, before.messages);
  assert.equal(delivered.length, 1);
});

test('страницы завершённого запуска читают адресно больше уточнений, чем в кэше', async (t) => {
  const { executor } = inTurnExecutor();
  const chatKey = 'paged-receipts';
  const runId = 'run-many-receipts';
  const { app, config, root } = await chatAppFixture(t, {
    executor,
    /**
     * Старые квитанции лежат рядом с помесячным чатом. Их число превышает
     * предел кэша, чтобы первая страница потребовала чтения с диска.
     */
    async beforeChat(_, { config }) {
      const dir = path.join(config.chatsDir, 'in-turn', chatKey);

      await fs.mkdir(dir, { recursive: true });

      const month = path.join(config.chatsDir, '2026-02');

      await fs.mkdir(month);
      await fs.writeFile(path.join(month, chatKey + '.json'), JSON.stringify({ id: chatKey, messages: [] }));

      for (let sequence = 1; sequence <= 161; sequence++) {
        const messageId = 'receipt-id-' + sequence;

        await fs.writeFile(path.join(dir, messageId + '.json'), JSON.stringify({
          chatKey,
          runId,
          messageId,
          sequence,
          revision: 3,
          text: 'Вопрос',
          state: 'failed',
          fingerprint: messageId,
          acceptedAt: 1,
          updatedAt: 2,
        }));
      }
    },
  });
  const url = `/api/chat/in-turn?chatKey=${chatKey}&runId=${runId}`;
  const seen = [];
  let after = 0;

  do {
    const result = await app.inject(url + '&afterSequence=' + after);
    const page = result.json();

    assert.equal(page.throughSequence, 161);
    assert.ok(page.entries.length <= 50);
    seen.push(...page.entries.map((entry) => entry.sequence));
    assert.ok(!page.nextAfterSequence || page.nextAfterSequence > after);
    after = page.nextAfterSequence;
  } while (after);

  assert.deepEqual(seen, Array.from({ length: 161 }, (_, i) => i + 1));
  assert.equal((await app.inject(url.replace(chatKey, 'foreign-chat'))).statusCode, 404);
  await app.close();

  const dir = path.join(config.chatsDir, 'in-turn', chatKey);

  for (let sequence = 1; sequence <= 80; sequence++) {
    await fs.rm(path.join(dir, 'receipt-id-' + sequence + '.json'));
  }

  const next = await chatAppFixture(t, { root, executor });
  const first = (await next.app.inject(url)).json();

  assert.equal(first.entries[0]?.sequence, 81, 'пропавшие квитанции не вытесняют первую страницу');
  assert.equal(first.entries.length, 50);
});

test('окно после импорта сверяет уточнение с исходной квитанцией по данным и владельцу', async (t) => {
  const { executor } = inTurnExecutor();
  const chatKey = 'window-migrated';
  const runId = 'window-old-run';
  const parentTurnId = 'old-turn-001';
  const now = Date.now();
  const rows = [
    {},
    { text: 'Другое сообщение' },
    { runId: 'old-run-mismatch' },
    { parentTurnId: 'old-turn-mismatch' },
    { historyClearId: 'old-history-mismatch' },
    { sequence: 10 },
    { attachments: [{ name: 'other' }] },
  ];
  const { app } = await chatAppFixture(t, {
    executor,
    /**
     * Исходные сообщения без receipt имели только время отправки на устройстве.
     * Рядом один подтверждённый и несколько несовпадающих журналов.
     */
    async beforeChat(_, { config }) {
      const month = path.join(config.chatsDir, '2026-03');
      const dir = path.join(config.chatsDir, 'in-turn', chatKey);
      const messages = [];

      await fs.mkdir(month, { recursive: true });
      await fs.mkdir(dir, { recursive: true });

      for (const [index, fields] of rows.entries()) {
        const message = {
          role: 'user',
          kind: 'in-turn',
          messageId: 'old-message-' + index,
          parentTurnId,
          runId,
          sequence: index + 1,
          sentAt: 5,
          text: 'Уточнение',
        };

        messages.push(message);
        await fs.writeFile(path.join(dir, message.messageId + '.json'), JSON.stringify({
          ...message,
          chatKey,
          revision: 4,
          savedToHistoryAt: now,
          updatedAt: now,
          acceptedAt: now,
          state: 'consumed',
          fingerprint: 'fixture',
          ...fields,
        }));
      }

      await fs.writeFile(path.join(month, chatKey + '.json'), JSON.stringify({ id: chatKey, messages }));
    },
  });
  const url = '/api/chat/store/chat/' + chatKey + '?window=1';
  const last = (await app.inject(url + '&limit=1')).json();

  assert.equal(last.window.receipts, undefined);

  const result = (await app.inject(url + '&before=' + encodeURIComponent(last.window.before))).json();

  assert.deepEqual(result.window.receipts, [{
    index: 0,
    runId,
    messageId: 'old-message-0',
    sequence: 1,
    revision: 4,
    acceptedAt: now,
    state: 'consumed',
  }]);

  const [hint] = result.window.receipts;
  const target = result.chat.messages[hint.index];

  assert.equal(target.runId, hint.runId);
  assert.equal(target.messageId, hint.messageId);
  assert.equal(target.sequence, hint.sequence);
  assert.equal(target.receipt, undefined);
});
