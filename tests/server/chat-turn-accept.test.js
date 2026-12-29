import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';
// Приём хода чата отдельно от его исполнения. Раньше POST /api/chat держал HTTP-запрос
// до конца работы агента (и всё время ожидания в очереди чата): несколько параллельных
// ходов съедали лимит соединений браузера, а оборванный запрос оставлял неясным, был ли
// запуск. Теперь окно шлёт устойчивый turnId, сервер коротко подтверждает приём,
// повтор с тем же turnId ничего не запускает второй раз, а итог приходит через pending.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { inspectHistory, seedChat } from './helpers/history.mts';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ChatHistoryWriter } from '../../server/src/lib/chat/historyWriter.ts';
import { ChatTurnLedger } from '../../server/src/lib/chat/turnLedger.ts';
import { ChatWorkdirTransitions } from '../../server/src/lib/chat/workdirTransition.ts';

import {
  chatAppFixture,
  controlledExecutor,
  saveChat,
  turnBody,
  waitFor,
} from './helpers/chat-turns.js';

/**
 * Ответ на приём должен прийти, не дожидаясь исполнителя. Старый синхронный POST здесь
 * повис бы до конца хода — поэтому проверка падает по таймауту, а не зависает.
 */
async function quick(promise, what, ms = 1500) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: ответа нет за ${ms} мс`)), ms);
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function post(app, body) {
  return app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: body,
  });
}

/**
 * Итоги ходов читаются из ленты сервера: pending-каталога больше нет (контракт §5).
 * Возвращает финальные записи (assistant/error/note) указанного чата, новые — первыми.
 */
async function pendingOf(app, chatKey = 'chat-fixture') {
  const response = await app.inject({
    method: 'GET', url: `/api/chat/store/chat/${chatKey}`,
  });
  const chat = response.json()?.chat;
  const messages = chat?.messages || [];
  const lastUserOf = (turnId) => (messages.find((m) => m.role === 'user' && m.turnId === turnId) || {}).text;

  return messages
    .filter((message) => message.role !== 'user' && message.turnId)
    .map((message) => ({
      id: message.turnId,
      chatKey,
      turnId: message.turnId,
      runId: message.runId || undefined,
      role: message.role,
      text: message.text,
      reply: message.text,
      userText: lastUserOf(message.turnId),
      steps: message.steps || [],
      stopped: message.stopped,
      interruptedBy: message.interruptedBy,
      sessionId: message.sessionId ?? chat.sessionId,
      ...(message.cost !== undefined ? { cost: message.cost } : {}),
    }))
    .filter((entry) => entry.role !== undefined);
}

async function turnsOf(app, ids) {
  const response = await app.inject({ method: 'GET', url: `/api/chat/turns?ids=${ids.join(',')}` });

  assert.equal(response.statusCode, 200);

  return response.json().turns;
}

test('архивирование и восстановление из Qt ждут окончания хода даже при устаревшем списке', async (t) => {
  const { executor, waitForRuns } = controlledExecutor();
  const { app, events } = await chatAppFixture(t, { executor });
  const chatKey = 'archive-busy';
  const url = '/api/chat/store/chat/' + chatKey;
  const archive = (archived) => app.inject({
    method: 'PATCH',
    url,
    payload: { patch: { archived, closedAt: archived ? Date.now() : null }, requireIdle: true },
  });

  await saveChat(app, chatKey);

  const response = await post(app, turnBody(chatKey, 'turn-archive-busy'));

  assert.equal(response.statusCode, 202);

  const [run] = await waitForRuns(1);

  try {
    const refused = await archive(true);

    assert.equal(refused.statusCode, 409);
    assert.equal(refused.json().error, 'chat_busy');
    assert.equal(!!(await app.inject(url)).json().chat.archived, false);

    // Веб сохраняет поля карточки независимо от работы агента. Проверяем
    // также обратный переход из уже существующего архивного разговора.
    const legacy = await app.inject({
      method: 'PATCH',
      url,
      payload: { patch: { archived: true } },
    });

    assert.equal(legacy.statusCode, 200);
    assert.equal((await archive(false)).statusCode, 409);
    assert.equal((await app.inject(url)).json().chat.archived, true);
  } finally {
    run.release();
  }

  await waitFor(() => events.some((event) => event.event === 'chat-done'));
  assert.equal((await archive(false)).statusCode, 200);
  assert.equal((await archive(true)).json().head.archived, true);
});

test('архивирование из Qt удерживает приём новых ходов до записи карточки', async (t) => {
  const { executor, waitForRuns } = controlledExecutor();
  const { app } = await chatAppFixture(t, { executor });
  const id = 'archive-atomic';
  const url = '/api/chat/store/chat/' + id;

  await saveChat(app, id);
  assert.equal((await app.inject(url)).statusCode, 200);
  const ready = Promise.withResolvers();
  const release = Promise.withResolvers();
  const commit = ChatHistoryStore.prototype.commit;

  t.mock.method(ChatHistoryStore.prototype, 'commit', async function (key, change, now) {
    if (key === id && change.type === 'edit' && change.patch.archived) {
      ready.resolve();
      await release.promise;
    }

    return commit.call(this, key, change, now);
  });

  const archive = app.inject({
    method: 'PATCH',
    url,
    payload: { patch: { archived: true }, requireIdle: true },
  }).then((response) => response);

  try {
    await quick(ready.promise, 'запись карточки');

    // Без маркера приём доходит до записи реплики и ждёт занятую
    // блокировку истории вместо немедленного отказа.
    const payload = turnBody(id, 'turn-archive-atomic');
    const accepted = post(app, payload).then((response) => response);

    try {
      const refused = await quick(accepted, 'отказ в приёме нового хода', 750);

      assert.equal(refused.statusCode, 409);
      assert.equal(refused.json().error, 'chat_busy');
    } finally {
      release.resolve();
      if ((await accepted).statusCode === 202) {
        const [run] = await waitForRuns(1);

        run.release();
      }
    }
  } finally {
    release.resolve();
  }

  const saved = await archive;

  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(saved.json().head.archived, true);
});

test('архивирование из Qt сохраняет карточку при принятии хода в очередь', async (t) => {
  const { executor, waitForRuns } = controlledExecutor();
  const { app, events } = await chatAppFixture(t, { executor });
  const id = 'archive-admission';
  const url = '/api/chat/store/chat/' + id;
  const admission = Promise.withResolvers();
  const release = Promise.withResolvers();
  const put = ChatTurnLedger.prototype.put;

  await saveChat(app, id);
  const before = (await app.inject(url)).json().chat;

  // Приём уже занял чат, но ещё не записал реплику и не начал исполнение.
  t.mock.method(ChatTurnLedger.prototype, 'put', async function (entry, appendUser) {
    admission.resolve();
    await release.promise;

    return put.call(this, entry, appendUser);
  });
  const turn = post(app, turnBody(id, 'turn-archive-admission')).then((response) => response);

  try {
    await quick(admission.promise, 'приём хода');
    const refused = await app.inject({
      method: 'PATCH',
      url,
      payload: { patch: { archived: true }, requireIdle: true },
    });

    assert.equal(refused.statusCode, 409);
    assert.equal(refused.json().error, 'chat_busy');
    assert.deepEqual((await app.inject(url)).json().chat, before);
  } finally {
    release.resolve();
    if ((await turn).statusCode === 202) {
      const [run] = await waitForRuns(1);

      run.release();
      await waitFor(() => events.some((event) => event.event === 'chat-done'));
    }
  }
});

test('архивирование из Qt сохраняет карточку во время смены папки', async (t) => {
  const { app } = await chatAppFixture(t);
  const id = 'archive-workdir';
  const url = '/api/chat/store/chat/' + id;

  await saveChat(app, id);
  const before = (await app.inject(url)).json().chat;

  t.mock.method(ChatWorkdirTransitions.prototype, 'isBusy', (chatId) => chatId === id);
  const refused = await app.inject({
    method: 'PATCH',
    url,
    payload: { patch: { archived: true }, requireIdle: true },
  });

  assert.equal(refused.statusCode, 409);
  assert.equal(refused.json().error, 'chat_busy');
  assert.deepEqual((await app.inject(url)).json().chat, before);
});

test('приём: короткое подтверждение до конца хода, итог в pending под тем же turnId', async (t) => {
  const { executor, runs, waitForRuns } = controlledExecutor();
  const { app, events } = await chatAppFixture(t, { executor });

  await saveChat(app, 'accept-chat');

  const accepted = await quick(post(app, turnBody('accept-chat', 'turn-accept-0001')), 'приём хода');

  assert.equal(accepted.statusCode, 202);
  assert.deepEqual(accepted.json(), {
    accepted: true,
    turnId: 'turn-accept-0001',
    state: 'started',
  });

  await waitForRuns(1);

  const active = (await app.inject({ method: 'GET', url: '/api/chat/active' })).json();

  assert.equal(active.active[0].chatKey, 'accept-chat');
  assert.equal(active.active[0].turnId, 'turn-accept-0001', 'после F5 окно узнаёт свой ход');
  assert.equal((await turnsOf(app, ['turn-accept-0001']))['turn-accept-0001'].state, 'running');

  runs[0].release('Готово');

  const [result] = await waitFor(async () => {
    const finals = await pendingOf(app, 'accept-chat');

    return finals.length ? finals : null;
  }, { what: 'итог хода в ленте' });

  assert.equal(result.turnId, 'turn-accept-0001',
    'итог привязан к turnId: окно сверит его со своей репликой');
  assert.equal(result.role, 'assistant');
  assert.equal(result.text, 'Готово');

  const done = await waitFor(() => events.find((entry) => entry.event === 'chat-done'), {
    what: 'сигнал о завершении после записи ленты',
  });

  assert.equal(done.data.turnId, 'turn-accept-0001');
  assert.equal(done.data.queued, 0);

  const stored = events.findIndex((entry) => entry.event === 'chat-store');

  assert.ok(stored < events.indexOf(done),
    'итог записан до сигнала о конце хода: окно, услышавшее chat-done, находит ответ',
  );
  assert.equal((await turnsOf(app, ['turn-accept-0001']))['turn-accept-0001'].state, 'done');
});

test('потерянный ACK: повтор той же отправки не запускает исполнителя второй раз', async (t) => {
  const { executor, runs, waitForRuns } = controlledExecutor();
  const { app } = await chatAppFixture(t, { executor });

  await saveChat(app, 'dup-chat');

  const body = turnBody('dup-chat', 'turn-dup-000001');

  const first = await quick(post(app, body), 'первый приём');
  const repeat = await quick(post(app, body), 'повтор приёма');

  assert.equal(first.statusCode, 202);
  assert.equal(repeat.statusCode, 202);
  assert.deepEqual(repeat.json(), {
    accepted: true,
    duplicate: true,
    turnId: 'turn-dup-000001',
    state: 'running',
  });

  await waitForRuns(1);
  await new Promise((resolve) => {
    setTimeout(resolve, 30);
  });
  assert.equal(runs.length, 1, 'повтор с тем же turnId исполнителя не будит');

  runs[0].release('Один раз');
  await waitFor(async () => (await turnsOf(app, [body.turnId]))[body.turnId]?.state === 'done',
    { what: 'журнал закрыт после записи ответа' });

  const late = await quick(post(app, body), 'поздний повтор после конца хода');

  assert.equal(late.json().duplicate, true);
  assert.equal(late.json().state, 'done');
  assert.equal(runs.length, 1, 'и после конца хода повтор ничего не запускает');
  assert.equal((await pendingOf(app, 'dup-chat')).length, 1, 'ответ один');
});

test('два одинаковых запроса, пришедших одновременно, дают один запуск', async (t) => {
  const { executor, runs, waitForRuns } = controlledExecutor();
  const { app } = await chatAppFixture(t, { executor });

  await saveChat(app, 'race-chat');

  const body = turnBody('race-chat', 'turn-race-00001');

  const [left, right] = await quick(Promise.all([post(app, body), post(app, body)]), 'гонка приёма');

  assert.deepEqual([left.statusCode, right.statusCode], [202, 202]);
  assert.equal([left.json(), right.json()].filter((item) => item.duplicate).length, 1);
  await waitForRuns(1);
  await new Promise((resolve) => {
    setTimeout(resolve, 30);
  });
  assert.equal(runs.length, 1);
  runs[0].release();
});

test('PUT клиента не может стереть ленту принятого хода', async (t) => {
  const { executor, runs, waitForRuns } = controlledExecutor();
  const { app } = await chatAppFixture(t, { executor });

  await saveChat(app, 'new-chat');

  const accepted = await post(app, turnBody('new-chat', 'turn-preserve-chat'));

  assert.equal(accepted.statusCode, 202, accepted.body);
  await waitForRuns(1);

  const legacy = await app.inject({
    method: 'PUT',
    url: '/api/chat/store',
    payload: { sessions: [], archived: [] },
  });

  assert.equal(legacy.statusCode, 404, 'PUT истории нет — стирать нечему');

  const still = (await app.inject('/api/chat/store/chat/new-chat')).json().chat;

  assert.equal(still.id, 'new-chat');
  assert.ok(still.messages.some((m) => m.role === 'user' && m.turnId === 'turn-preserve-chat'),
    'реплика принятого хода живёт в ленте сервера');
  runs[0].release('Разговор сохранён');

  const finals = await waitFor(async () => {
    const entries = await pendingOf(app, 'new-chat');

    return entries.length ? entries : null;
  }, { what: 'итог в ленте' });

  assert.equal(finals[0].reply, 'Разговор сохранён');
  assert.equal(finals[0].role, 'assistant');
});
test('turnId принадлежит одному чату: чужой чат с тем же id получает отказ', async (t) => {
  const { executor, runs } = controlledExecutor();
  const { app } = await chatAppFixture(t, { executor });

  await saveChat(app, 'owner-chat');
  await saveChat(app, 'other-chat');

  await quick(post(app, turnBody('owner-chat', 'turn-owner-0001')), 'приём');

  const conflict = await quick(post(app, turnBody('other-chat', 'turn-owner-0001')), 'чужой приём');

  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.json().error, 'turn_conflict');

  const bad = await quick(post(app, turnBody('owner-chat', 'плохой id')), 'кривой id');

  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error, 'bad_turn_id');
  await waitFor(() => runs.length === 1, { what: 'единственный запуск' });
  runs[0].release();
});

test('отказ до приёма ничего не записывает и не запускает', async (t) => {
  const { executor, runs } = controlledExecutor();
  const { app } = await chatAppFixture(t, { executor });

  // Неизвестный chatKey больше не отказ: чат создаёт первый ход. Отказ — только
  // проваленный preflight (модель вне каталога): ни журнала, ни ленты, ни запуска.
  const refused = await quick(post(app, turnBody('never-saved', 'turn-refused-01', 'x', {
    modelRef: { provider: 'missing', model: 'nope' },
  })), 'отказ');

  assert.equal(refused.statusCode, 400);
  assert.deepEqual(await turnsOf(app, ['turn-refused-01']), { 'turn-refused-01': null });
  assert.equal(runs.length, 0);

  const stored = await app.inject({ method: 'GET', url: '/api/chat/store/chat/never-saved' });

  assert.equal((stored.json()?.chat?.messages || []).length, 0, 'реплика отказавшего хода не записана');
});

test('несколько сообщений одного чата принимаются сразу и исполняются строго по очереди', async (t) => {
  const { executor, runs, waitForRuns } = controlledExecutor();
  const { app, events } = await chatAppFixture(t, { executor });

  await saveChat(app, 'queue-chat');

  const ids = ['turn-queue-0001', 'turn-queue-0002', 'turn-queue-0003'];
  const texts = ['первое', 'второе', 'третье'];
  const acks = [];

  for (const [index, turnId] of ids.entries()) {
    const accepted = await quick(post(app, turnBody('queue-chat', turnId, texts[index])), `приём ${index}`);

    acks.push(accepted.json());
  }

  assert.deepEqual(acks.map((ack) => ack.state), ['started', 'queued', 'queued']);
  await waitForRuns(1);

  const active = (await app.inject({ method: 'GET', url: '/api/chat/active' })).json();

  assert.deepEqual(active.queued.map((item) => item.turnId), ids.slice(1));
  assert.ok(active.queued.every((item) => item.chatKey === 'queue-chat'));

  for (let index = 0; index < ids.length; index += 1) {
    await waitForRuns(index + 1);
    assert.equal(runs.length, index + 1, 'следующий ход не стартует раньше конца предыдущего');
    assert.match(runs[index].message, new RegExp(texts[index]));
    runs[index].release(`Ответ ${index + 1}`);
  }

  const pending = await waitFor(async () => {
    const list = await pendingOf(app, 'queue-chat');

    return list.length === 3 ? list : null;
  }, { what: 'три итога' });

  assert.deepEqual(
    pending.sort((left, right) => left.at - right.at).map((item) => [item.id, item.reply]),
    [[ids[0], 'Ответ 1'], [ids[1], 'Ответ 2'], [ids[2], 'Ответ 3']],
  );

  // Pending записывается до chat-done: третий итог ещё не означает закрытие очереди.
  // Ждём число сигналов, а порядок и queued по-прежнему проверяем отдельными assertions.
  await waitFor(() => events.filter((entry) => entry.event === 'chat-done').length === ids.length, {
    what: 'сигналы завершения трёх ходов',
  });

  const starts = events
    .filter((entry) => entry.event === 'chat-turn-start')
    .map((entry) => entry.data.turnId);

  assert.deepEqual(starts, ids, 'окна знают, какое именно сообщение пошло в работу');

  const dones = events.filter((entry) => entry.event === 'chat-done').map((entry) => entry.data.queued);

  assert.deepEqual(dones, [2, 1, 0], 'пока в очереди есть ходы, окно не гасит «думает…»');
});

test('слив остановки: ход из очереди получает честный итог, а не тишину', async (t) => {
  const { executor, runs, waitForRuns } = controlledExecutor();
  const { app, drain } = await chatAppFixture(t, { executor });

  await saveChat(app, 'drain-queue');

  await quick(post(app, turnBody('drain-queue', 'turn-drain-0001', 'идёт')), 'первый');
  await quick(post(app, turnBody('drain-queue', 'turn-drain-0002', 'ждёт')), 'второй');
  await waitForRuns(1);

  await drain();

  const pending = await waitFor(async () => {
    const list = await pendingOf(app, 'drain-queue');

    return list.length === 2 ? list : null;
  }, { what: 'итоги обоих ходов' });
  const byId = Object.fromEntries(pending.map((item) => [item.id, item]));

  assert.equal(byId['turn-drain-0001'].stopped, true);
  assert.equal(byId['turn-drain-0001'].interruptedBy, 'server_shutdown');
  assert.equal(byId['turn-drain-0002'].role, 'error');
  assert.match(byId['turn-drain-0002'].reply, /перезапуск/);
  assert.equal(byId['turn-drain-0002'].userText, 'ждёт', 'вопрос человека сохранён рядом с итогом');
  assert.equal(runs.length, 1, 'ход из очереди на остановке не запускается');

  const turns = await turnsOf(app, ['turn-drain-0001', 'turn-drain-0002']);

  assert.equal(turns['turn-drain-0001'].state, 'done');
  assert.equal(turns['turn-drain-0002'].state, 'done');

  const refused = await quick(post(app, turnBody('drain-queue', 'turn-drain-0003')), 'после слива');

  assert.equal(refused.statusCode, 503);
  assert.equal(refused.json().error, 'server_restarting');
});

test('после падения сервера незавершённые ходы журнала получают итог-ошибку', async (t) => {
  const first = controlledExecutor();
  const crashed = await chatAppFixture(t, { executor: first.executor });

  await saveChat(crashed.app, 'crash-chat');

  await quick(post(crashed.app, turnBody('crash-chat', 'turn-crash-0001', 'шёл')), 'первый');
  await quick(post(crashed.app, turnBody('crash-chat', 'turn-crash-0002', 'ждал')), 'второй');
  await first.waitForRuns(1);

  const { active } = (await crashed.app.inject({ method: 'GET', url: '/api/chat/active' })).json();

  assert.ok(active[0].runId);

  // Падение: процесс исчез без слива — ни ответа, ни записи в pending.
  const second = controlledExecutor();

  await crashed.app.close();

  const restarted = await chatAppFixture(t, { executor: second.executor, root: crashed.root });
  const pending = await waitFor(async () => {
    const list = await pendingOf(restarted.app, 'crash-chat');

    return list.length === 2 ? list : null;
  }, { what: 'итоги прерванных ходов' });
  const byId = Object.fromEntries(pending.map((item) => [item.id, item]));

  assert.equal(byId['turn-crash-0001'].role, 'error');
  assert.equal(byId['turn-crash-0001'].interruptedBy, 'server_shutdown', 'окно предложит продолжить ход');
  assert.equal(byId['turn-crash-0001'].runId, active[0].runId, 'ошибка остаётся в ленте своего запуска');
  assert.match(byId['turn-crash-0001'].reply, /Итоговый ответ недоступен/u);
  assert.doesNotMatch(byId['turn-crash-0001'].reply, /лента.*не сохранил/u);
  assert.equal(byId['turn-crash-0002'].role, 'error');
  assert.equal(byId['turn-crash-0002'].runId, undefined);
  assert.equal(byId['turn-crash-0002'].userText, 'ждал');
  assert.equal(second.runs.length, 0, 'после рестарта старые ходы сами не перезапускаются');

  const retry = await quick(post(restarted.app, turnBody('crash-chat', 'turn-crash-0002', 'ждал')), 'повтор');

  assert.equal(retry.json().duplicate, true, 'повтор с прежним turnId не превращается в новый запуск');
  assert.equal(second.runs.length, 0);
});

test('перезапуск сохраняет готовый ответ: финал в ленте важнее незакрытого журнала', async (t) => {
  const first = controlledExecutor();
  const { app, root, config } = await chatAppFixture(t, { executor: first.executor });
  const turnId = 'turn-saved-0001';
  const chatKey = 'saved-chat';

  await saveChat(app, chatKey);
  await quick(post(app, turnBody(chatKey, turnId)), 'приём хода');
  await first.waitForRuns(1);

  // Падение между записью финала в ленту и отметкой журнала: итог уже durable.
  const chat = (await app.inject({ method: 'GET', url: `/api/chat/store/chat/${chatKey}` })).json().chat;

  chat.messages.push({
    role: 'assistant',
    text: 'Готовый ответ',
    turnId,
    runId: String(chat.messages.find((m) => m.turnId === turnId)?.runId || 'run-saved'),
    at: Date.now(),
    serverCanonical: true,
  });

  await seedChat(config.chatsDir, chat);
  await app.close();

  const second = controlledExecutor();
  const restarted = await chatAppFixture(t, { executor: second.executor, root });
  const turns = await turnsOf(restarted.app, [turnId]);

  assert.equal(turns[turnId].state, 'done');
  assert.equal(turns[turnId].outcome, 'reply', 'журнал закрыт готовым ответом, не ошибкой');

  const finals = await pendingOf(restarted.app, chatKey);
  const mine = finals.filter((item) => item.turnId === turnId);

  assert.equal(mine.length, 1, 'ошибка перезапуска не дописана поверх настоящего итога');
  assert.equal(mine[0].reply, 'Готовый ответ');
  assert.equal(second.runs.length, 0);
});

test('история объявляет протокол приёма, старый синхронный запуск без turnId сохранён', async (t) => {
  const { executor, runs, waitForRuns } = controlledExecutor();
  const { app } = await chatAppFixture(t, { executor });

  await saveChat(app, 'legacy-chat');

  const list = (await app.inject({ method: 'GET', url: '/api/chat/store/list?page=1&archived=0' })).json();

  assert.equal(list.turnProtocol, 1, 'каталог объявляет протокол приёма');

  const legacy = post(app, {
    chatKey: 'legacy-chat',
    modelRef: { provider: 'test-provider', model: 'test-model' },
    message: 'без turnId',
  });

  await waitForRuns(1);
  runs[0].release('Синхронно');

  const response = await legacy;

  assert.equal(response.statusCode, 200);
  assert.equal(response.json().reply, 'Синхронно', 'Telegram-пульт получает ответ как прежде');

  const finals = await pendingOf(app, 'legacy-chat');

  assert.equal(finals.length, 1, 'синхронный итог тоже пишется в ленту сервером');
  assert.equal(finals[0].reply, 'Синхронно');
});

/**
 * Тестовый процесс переживает управляемый ход и открывает фон через hooks.
 * Запусками по-прежнему управляет исходный исполнитель, без настоящего CLI.
 */
function withLiveSession(executor) {
  const handles = [];

  executor.session = {
    mode: 'persistent',
    unsolicited: true,
    open(spec) {
      const handle = {
        spec,
        pid: 7000 + handles.length,
        alive: true,
        interrupted: 0,
        send: (turn) => executor.run({ ...spec, ...turn }),
        async interrupt() {
          handle.interrupted += 1;
        },
        async close() {
          handle.alive = false;
          spec.hooks?.onExit?.({ reason: 'закрыт' });
        },
      };

      handles.push(handle);

      return handle;
    },
  };

  return handles;
}

/**
 * Завершает первый ход перед каждым сценарием очереди на фоне.
 * Дожидается done, чтобы тест проверял именно фоновую, а не прежнюю занятость.
 */
async function backgroundFixture(t, options = {}) {
  const controlled = controlledExecutor();
  const handles = withLiveSession(controlled.executor);
  const f = await chatAppFixture(t, { executor: controlled.executor, ...options });

  await saveChat(f.app, 'bg-chat');
  await post(f.app, turnBody('bg-chat', 'turn-bg-0001'));
  await controlled.waitForRuns(1);
  controlled.runs[0].release();
  await waitFor(() => f.events.some((e) => e.event === 'chat-done'));

  const hooks = handles[0].spec.hooks;

  hooks.onBackgroundStart();

  return {
    ...f,
    ...controlled,
    handles,
    hooks,
  };
}

test('архивирование из Qt сохраняет карточку во время фоновой работы', async (t) => {
  const f = await backgroundFixture(t);
  const url = '/api/chat/store/chat/bg-chat';
  const before = (await f.app.inject(url)).json().chat;

  try {
    const refused = await f.app.inject({
      method: 'PATCH',
      url,
      payload: { patch: { archived: true }, requireIdle: true },
    });

    assert.equal(refused.statusCode, 409);
    assert.equal(refused.json().error, 'chat_busy');
    assert.deepEqual((await f.app.inject(url)).json().chat, before);
  } finally {
    await f.hooks.onBackground({ reply: 'Фон готов', steps: [] });
  }
});

test('ходы, принятые во время фона, ждут его итога и идут по очереди', async (t) => {
  const f = await backgroundFixture(t);
  const ids = ['turn-bg-0002', 'turn-bg-0003'];
  const acks = [];

  for (const [index, id] of ids.entries()) {
    acks.push((await post(f.app, turnBody('bg-chat', id, index ? 'третий' : 'второй'))).json());
  }

  assert.deepEqual(acks.map((ack) => ack.state), ['queued', 'queued']);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(f.runs.length, 1);
  assert.ok(Object.values(await turnsOf(f.app, ids)).every((turn) => turn.state === 'queued'));
  assert.equal((await f.app.inject('/api/chat/active')).json().active[0].source, 'background');
  await f.hooks.onBackground({ reply: 'Фон готов', steps: [] });
  await f.waitForRuns(2);
  assert.match(f.runs[1].message, /второй/);
  f.runs[1].release();
  await f.waitForRuns(3);
  assert.match(f.runs[2].message, /третий/);
  f.runs[2].release();
  await waitFor(() => f.events.some((e) => e.event === 'chat-done' && e.data.turnId === ids[1]));

  // Событие orphan удалено вместе с pending: порядок дают chat-store (durable итог)
  // и chat-done источника background.
  const store = f.events.findIndex((e) => e.event === 'chat-store' && e.data.head?.id === 'bg-chat');
  const done = f.events.findIndex((e) => e.event === 'chat-done' && e.data.source === 'background');
  const start = f.events.findIndex((e) => e.event === 'chat-turn-start' && e.data.turnId === ids[0]);

  assert.ok(done >= 0 && store >= 0 && store < done && done < start,
    'фон: лента раньше конца, конец раньше следующего запуска');
  await post(f.app, turnBody('bg-chat', ids[0]));
  assert.equal(f.runs.length, 3);
});

test('старый синхронный запуск без turnId тоже ждёт фон', async (t) => {
  const f = await backgroundFixture(t);
  const body = turnBody('bg-chat', 'unused-turn');

  delete body.turnId;

  const legacy = post(f.app, body);
  // inject ленивый: начинаем HTTP-запрос до проверки очереди.
  const completed = legacy.then((response) => response);

  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(f.runs.length, 1);
  await f.hooks.onBackground({ reply: 'фон', steps: [] });
  await f.waitForRuns(2);
  f.runs[1].release();
  assert.equal((await completed).statusCode, 200);
});

test('фон, начавшийся сразу за ответом хода, объявляется после его chat-done тем же runId', async (t) => {
  const f = await backgroundFixture(t);

  await f.hooks.onBackground({ reply: 'старый фон', steps: [] });
  await post(f.app, turnBody('bg-chat', 'turn-bg-0002'));
  await f.waitForRuns(2);

  const offset = f.events.length;

  f.runs[1].release('Ответ 2');
  f.hooks.onBackgroundStart();
  f.hooks.onBackgroundStep({
    k: 'text',
    text: 'фон',
    at: 1,
  });
  assert.equal(f.events.slice(offset).filter((e) => e.data.source === 'background').length, 0);
  await waitFor(() => f.events.some((e) => e.event === 'chat-done' && e.data.turnId === 'turn-bg-0002'));

  const bg = f.events.slice(offset).filter((e) => e.data.source === 'background');

  assert.equal(bg.length, 1);
  assert.equal(bg[0].event, 'chat-turn-start');
  assert.equal(bg[0].data.restored, true);
  assert.equal(bg[0].data.steps.length, 1);
  assert.ok(bg[0].data.elapsedMs >= 0);

  const active = (await f.app.inject('/api/chat/active')).json().active;

  assert.equal(bg[0].data.runId, active[0].runId);
});

test('стоп фона прерывает его процесс и снимает спросы', async (t) => {
  const f = await backgroundFixture(t);
  const permission = f.app.inject({
    method: 'POST',
    url: '/api/chat/permission-request',
    payload: {
      tool_name: 'Bash',
      input: {},
      chatKey: 'bg-chat',
    },
  }).then((response) => response);

  await waitFor(() => f.events.some((e) => e.event === 'chat-permission'));

  const stopped = await f.app.inject({
    method: 'POST',
    url: '/api/chat/stop',
    payload: { chatKey: 'bg-chat' },
  });

  assert.equal(stopped.json().ok, true);
  assert.equal(stopped.json().source, 'background');
  assert.match(stopped.json().runId, /^run-/);
  assert.equal(f.handles[0].interrupted, 1);
  assert.equal(f.handles[0].alive, true);
  assert.equal((await permission).json().behavior, 'deny');
  assert.equal((await f.app.inject('/api/chat/active')).json().active.length, 1);
  await f.hooks.onBackground({
    reply: '⏹ Ход остановлен.',
    stopped: true,
    steps: [],
  });
  assert.deepEqual((await f.app.inject('/api/chat/active')).json().active, []);
});

test('фон, не ответивший на стоп, закрывается вместе с процессом', async (t) => {
  const f = await backgroundFixture(t, { backgroundStopGraceMs: 30 });
  const stopped = await f.app.inject({
    method: 'POST',
    url: '/api/chat/stop',
    payload: { chatKey: 'bg-chat' },
  });

  assert.equal(stopped.json().ok, true);
  await waitFor(() => f.handles[0].alive === false);
  assert.ok(f.events.some((e) => e.event === 'chat-done' && e.data.source === 'background'));
  assert.deepEqual((await f.app.inject('/api/chat/active')).json().active, []);
});

test('занятый фоном чат не сбрасывает память и не удаляется', async (t) => {
  const f = await backgroundFixture(t);
  const requests = [
    {
      method: 'POST',
      url: '/api/chat/session/reset',
      payload: { chatKey: 'bg-chat' },
    },
    { method: 'DELETE', url: '/api/chat/store/chat/bg-chat' },
    { method: 'DELETE', url: '/api/chat/sessions/bg-chat' },
  ];

  for (const request of requests) {
    const response = await f.app.inject(request);

    assert.equal(response.statusCode, 409, response.body);
    assert.equal(response.json().error, 'chat_busy');
  }

  const sessions = (await f.app.inject('/api/chat/sessions')).json().sessions;

  assert.equal(sessions[0].running, true);
  assert.equal(sessions[0].busy, true);
  assert.equal((await f.app.inject({ method: 'DELETE', url: '/api/chat/sessions' })).json().skipped, 1);

  const forced = await f.app.inject({ method: 'DELETE', url: '/api/chat/sessions/bg-chat?force=1' });

  assert.equal(forced.statusCode, 200);
  assert.equal(f.handles[0].alive, false);
  assert.ok(f.events.some((e) => e.event === 'chat-done' && e.data.source === 'background'));
});

test('слив остановки с фоном: ход из очереди получает итог и не стартует', async (t) => {
  const f = await backgroundFixture(t);
  const response = await post(f.app, turnBody('bg-chat', 'turn-bg-0002'));

  assert.equal(response.json().state, 'queued');
  await f.drain();

  const pending = (await pendingOf(f.app, "bg-chat")).find((entry) => entry.turnId === 'turn-bg-0002');

  assert.ok(pending);
  assert.equal(pending.role, 'error');
  assert.match(pending.reply, /перезапуск/);
  assert.equal((await turnsOf(f.app, ['turn-bg-0002']))['turn-bg-0002'].state, 'done');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(f.runs.length, 1);
});

for (const [faultCount, clear] of [[1, false], [2, false], [2, true]]) {
  test(`EIO на финале (${faultCount}), очистка перед рестартом=${clear}`, async (t) => {
    const { executor, runs, waitForRuns } = controlledExecutor();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-chat-final-'));
    const chatKey = 'fault-chat';
    const turnId = 'turn-final-eio';
    const reply = 'Готовый ответ после сбоя записи';
    const { app, config } = await chatAppFixture(t, { root, executor });

    let current = app;

    t.after(async () => {
      await current.close();
      await fs.rm(root, {
        recursive: true,
        force: true,
        maxRetries: 5,
      });
    });

    await saveChat(app, chatKey);

    const input = turnBody(chatKey, turnId, 'Вопрос при сбое записи');
    const accepted = await post(app, input);

    assert.equal(accepted.statusCode, 202, accepted.body);

    const [run] = await waitForRuns(1);
    const commit = ChatHistoryStore.prototype.commit;
    const retrying = Promise.withResolvers();
    const releaseRetry = Promise.withResolvers();
    let writes = 0;
    const mock = t.mock.method(ChatHistoryStore.prototype, 'commit', async function (key, change, now) {
      if (writes < 2 && key === chatKey && change.type === 'final' && change.final.text === reply) {
        writes += 1;

        if (writes === 2) {
          retrying.resolve();
          await releaseRetry.promise;
        }
        if (writes <= faultCount) {
          throw Object.assign(new Error('Отказ записи финала'), { code: 'EIO' });
        }
      }

      return commit.call(this, key, change, now);
    });

    run.release(reply);
    await quick(retrying.promise, 'повтор записи готового ответа');

    try {
      const [tape, turns, duplicate] = await Promise.all([
        app.inject(`/api/chat/store/chat/${chatKey}`),
        turnsOf(app, [turnId]),
        post(app, input),
      ]);

      assert.deepEqual(tape.json().chat.messages.map((message) => message.role), ['user']);
      assert.equal(turns[turnId].state, 'running');
      assert.equal(duplicate.json().state, 'running');
      assert.equal(duplicate.json().duplicate, true);
    } finally {
      releaseRetry.resolve();
    }

    if (faultCount === 2) {
      const recoveryFile = path.join(config.chatsDir, 'turn-results', turnId + '.json');

      const saved = await waitFor(async () => {
        const raw = await fs.readFile(recoveryFile, 'utf8').catch(() => null);
        const result = raw && JSON.parse(raw);

        return result?.reply === reply ? result : null;
      }, { what: 'резервный файл готового ответа' });

      assert.deepEqual(saved.modelRef, input.modelRef);
      assert.equal((await turnsOf(app, [turnId]))[turnId].state, 'running');
      assert.equal(writes, 2);
      mock.mock.restore();

      if (clear) {
        const url = `/api/chat/store/chat/${chatKey}/clear`;

        await waitFor(async () => {
          const response = await app.inject({ method: 'POST', url });

          return response.statusCode === 200;
        }, { what: 'очистка после освобождения хода' });
      }

      await app.close();

      const restarted = await chatAppFixture(t, { root, executor });

      current = restarted.app;
    }

    await waitFor(async () => (await turnsOf(current, [turnId]))[turnId].state === 'done',
      { what: 'журнал после записи финала' });

    const turns = await turnsOf(current, [turnId]);
    const tape = await current.inject(`/api/chat/store/chat/${chatKey}`);
    const duplicate = await post(current, input);
    const ledgerFile = path.join(config.chatsDir, 'turns', turnId + '.json');
    const ledger = await waitFor(async () => {
      const entry = JSON.parse(await fs.readFile(ledgerFile, 'utf8'));

      return entry.state === 'done' ? entry : null;
    }, { what: 'статус done на диске' });

    assert.deepEqual(tape.json().chat.messages.map((message) => message.text),
      clear ? [] : [input.message, reply]);

    if (clear) {
      assert.equal(tape.json().chat.sessionId, null);
      assert.equal(tape.json().chat.unread, false);
    } else {
      const chat = tape.json().chat;

      assert.deepEqual(chat.messages.at(-1).modelRef, input.modelRef);
      assert.equal(chat.sessionId, 'sess-' + chatKey);
      assert.ok(chat.workdirState.sessionWorkspace.workspaceKey);
      assert.equal(chat.executionRunId, chat.messages.at(-1).runId);
      assert.equal(inspectHistory(config.chatsDir, (db) => db.get('SELECT count(*) AS n FROM steps').n), 1);
    }

    assert.equal(turns[turnId].outcome, clear ? 'interrupted' : 'reply');
    assert.equal(ledger.state, 'done');
    assert.equal(ledger.outcome, turns[turnId].outcome);
    assert.equal(duplicate.json().state, 'done');
    assert.equal(duplicate.json().duplicate, true);
    assert.equal(writes, 2);
    assert.equal(runs.length, 1);
  });
}

for (const [owner, method] of [[ChatTurnLedger, 'put'], [ChatHistoryWriter, 'appendUser']]) {
  test(`отказ ${method} оставляет ленту и журнал пустыми до повтора`, async (t) => {
    const { executor, runs, waitForRuns } = controlledExecutor();
    const { app, config, events } = await chatAppFixture(t, { executor });
    const id = 'admission-retry';
    const turnId = 'turn-admission-retry';
    const input = turnBody(id, turnId);
    const url = '/api/chat/store/chat/' + id;

    await saveChat(app, id);

    const fault = t.mock.method(owner.prototype, method, async () => {
      throw new Error('fixture-admission-failure');
    });
    const failed = await post(app, input);

    fault.mock.restore();
    assert.equal(failed.statusCode, 500);
    assert.deepEqual((await app.inject(url)).json().chat.messages, []);
    assert.equal((await turnsOf(app, [turnId]))[turnId], null);
    await assert.rejects(fs.stat(path.join(config.chatsDir, 'turns', turnId + '.json')), { code: 'ENOENT' });
    assert.equal(runs.length, 0);
    assert.equal((await post(app, input)).statusCode, 202);

    const [run] = await waitForRuns(1);

    run.release('готово');
    await waitFor(() => events.some(({ event }) => event === 'chat-done'));
    assert.equal(runs.length, 1);
    assert.deepEqual((await app.inject(url)).json().chat.messages.map((item) => item.text),
      [input.message, 'готово']);
  });
}
