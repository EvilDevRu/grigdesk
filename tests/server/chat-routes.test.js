import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';
// HTTP-контракт серверного автора истории (контракт §7, §12): приём и дубликаты по
// turnId, чтение list/head/window, PATCH view-состояния, DELETE с tombstone и —
// главное — ОТСУТСТВИЕ клиентской записи истории: ни одного PUT /api/chat/store*.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  chatAppFixture, controlledExecutor, saveChat, TEST_MODEL_REF, turnBody, waitFor,
} from './helpers/chat-turns.js';

const CHAT_ID = 'routes-chat-1';

/**
 * Создаём карточку через тот же маршрут, что использует окно.
 * Содержимое ленты тест получает отдельно через приём хода.
 */
async function seedChat(app, extra = {}) {
  const patch = {
    title: extra.title || 'Чат маршрутов',
    modelRef: TEST_MODEL_REF,
    model: TEST_MODEL_REF.model,
    unread: false,
    ...extra.patch,
  };
  const saved = await app.inject({
    method: 'PATCH',
    url: `/api/chat/store/chat/${CHAT_ID}`,
    payload: { patch },
  });

  assert.equal(saved.statusCode, 200, saved.body);

  return saved.json();
}

test('постановка: PUT истории отсутствует на всех прежних адресах', async (t) => {
  const { executor } = controlledExecutor();
  const { app } = await chatAppFixture(t, { executor });

  for (const url of ['/api/chat/store', '/api/chat/store/chat', '/api/chat/store/chat/window',
    '/api/chat/store/chat/step-reuse']) {
    const put = await app.inject({
      method: 'PUT',
      url,
      payload: { chat: { id: CHAT_ID } }
    });

    assert.equal(put.statusCode, 404, `PUT ${url} должен отсутствовать`);
  }
});

test('POST /api/chat: 202 с turnId, сервер сам кладёт реплику; повтор — duplicate', async (t) => {
  const { executor, runs, waitForRuns } = controlledExecutor();
  const { app, config } = await chatAppFixture(t, { executor });

  await seedChat(app);

  const first = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(CHAT_ID, 'turn-aaaa-1', 'первый вопрос')
  });

  assert.equal(first.statusCode, 202, first.body);
  assert.equal(first.json().accepted, true);
  assert.equal(first.json().duplicate, undefined);

  // Реплика уже в ленте — до ответа исполнителя и без всякого клиентского PUT.
  const reading = await app.inject({ method: 'GET', url: `/api/chat/store/chat/${CHAT_ID}?window=1` });

  assert.equal(reading.statusCode, 200);
  assert.deepEqual(reading.json().chat.messages.map((m) => [m.role, m.text]), [['user', 'первый вопрос']]);

  const again = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(CHAT_ID, 'turn-aaaa-1', 'первый вопрос')
  });

  assert.equal(again.statusCode, 202);
  assert.equal(again.json().duplicate, true, 'повтор тем же turnId не запускает ход второй раз');

  const tape = await app.inject({ method: 'GET', url: `/api/chat/store/chat/${CHAT_ID}?window=1` });

  assert.equal(tape.json().chat.messages.length, 1, 'дубль реплики не создан');

  const [run] = await waitForRuns(1);

  run.release('ответ');
  await waitFor(async () => (await app.inject({ method: 'GET', url: '/api/chat/turns?ids=turn-aaaa-1' }))
    .json().turns['turn-aaaa-1']?.state === 'done', { what: 'итог хода в журнале' });
  assert.equal(runs.length, 1);
});

test('первый POST создаёт чат сервером (modelRef из тела), без клиентского сохранения', async (t) => {
  const { executor, waitForRuns } = controlledExecutor();
  const { app } = await chatAppFixture(t, { executor });

  const fresh = 'created-by-post';
  const response = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: {
      ...turnBody(fresh, 'turn-create-1', 'самозапуск'),
      workdir: { kind: 'grigdesk' },
    },
  });

  assert.equal(response.statusCode, 202, response.body);

  const head = await app.inject({ method: 'GET', url: `/api/chat/store/head/${fresh}` });

  assert.equal(head.statusCode, 200);

  const reading = await app.inject({ method: 'GET', url: `/api/chat/store/chat/${fresh}?window=1` });

  assert.equal(reading.json().chat.modelRef.model, TEST_MODEL_REF.model);
  assert.equal(reading.json().chat.messages[0].text, 'самозапуск');

  const [run] = await waitForRuns(1);

  run.release('done');
});

test('POST и PATCH с недопустимым id отклоняются без записи и события', async (t) => {
  const { executor, runs } = controlledExecutor();
  const { app, events, config } = await chatAppFixture(t, { executor });

  await app.inject('/api/chat/store/list');

  const files = () => fs.readdir(config.chatsDir, { recursive: true });
  const before = await files();

  for (const id of ['bad.id', 'a'.repeat(65)]) {
    const post = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: turnBody(id, 'turn-bad-id')
    });
    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/chat/store/chat/${encodeURIComponent(id)}`,
      payload: { patch: { modelRef: TEST_MODEL_REF, draft: 'Черновик' } },
    });

    for (const response of [post, patch]) {
      assert.equal(response.statusCode, 400, response.body);
      assert.equal(response.json().error, 'bad_chat_id');
    }
  }

  assert.equal(runs.length, 0);
  assert.equal(events.some(({ event }) => event === 'chat-store'), false);
  assert.deepEqual((await files()).sort(), before.sort());
});

test('черновик из Кода сохраняет задачу до первого хода и при повторном открытии', async (t) => {
  const { executor, runs, waitForRuns } = controlledExecutor();
  const { app, root, events } = await chatAppFixture(t, { executor });
  const id = 'code-draft';
  const url = `/api/chat/store/chat/${id}`;
  const workdir = { kind: 'path', path: path.join(root, 'repo') };

  await fs.mkdir(workdir.path);

  const created = await app.inject({
    method: 'PATCH',
    url,
    payload: { patch: {
      modelRef: TEST_MODEL_REF,
      workdir,
      taskId: '12',
      draft: 'Заметки ревью'
    } },
  });

  assert.equal(created.statusCode, 200, created.body);
  assert.equal(created.json().head.taskId, '12');

  const reopened = (await app.inject(`${url}?window=1`)).json().chat;

  assert.equal(reopened.taskId, '12');
  assert.equal(reopened.draft, 'Заметки ревью');
  assert.deepEqual(reopened.messages, []);

  const rebind = await app.inject({
    method: 'PATCH',
    url,
    payload: { patch: { taskId: '23' } }
  });

  assert.equal(rebind.statusCode, 409, rebind.body);
  assert.equal(rebind.json().error, 'workdir_change_required');

  const input = {
    method: 'POST',
    url: '/api/tasks/12/chat',
    payload: turnBody(id, 'turn-code-draft', reopened.draft, { workdir: reopened.workdir }),
  };
  const accepted = await app.inject(input);

  assert.equal(accepted.statusCode, 202, accepted.body);
  assert.equal((await app.inject(input)).json().duplicate, true);

  const [run] = await waitForRuns(1);

  assert.equal(run.options.cwd, workdir.path);
  run.release('Принято');
  await waitFor(() => events.some(({ event, data }) => event === 'chat-done' && data.chatKey === id));
  assert.equal(runs.length, 1);
});

test('финальный замер контекста читается из окна и допускает явный сброс кэша', async (t) => {
  const { executor, waitForRuns } = controlledExecutor();
  const { app, events } = await chatAppFixture(t, { executor });
  const contextCache = {
    scope: 'request',
    status: 'reported',
    readTokens: 100
  };

  for (const [index, cache] of [contextCache, undefined, null].entries()) {
    const turnId = `turn-context-${index}`;
    const accepted = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: turnBody(CHAT_ID, turnId),
    });

    assert.equal(accepted.statusCode, 202, accepted.body);

    const runs = await waitForRuns(index + 1);

    runs.at(-1).release('Ответ', { contextTokens: 200, contextCache: cache });
    await waitFor(() => events.some(({ event, data }) => event === 'chat-done' && data.turnId === turnId));

    const { chat } = (await app.inject(`/api/chat/store/chat/${CHAT_ID}?window=1`)).json();

    assert.equal(chat.contextTokens, 200);
    assert.deepEqual(chat.contextCache, cache === null ? null : contextCache);
  }
});

test('GET window: limit и курсор before; head — короткая шапка без сообщений', async (t) => {
  const { executor, runs } = controlledExecutor();
  const { app } = await chatAppFixture(t, { executor });

  await seedChat(app);

  for (let index = 0; index < 3; index += 1) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: turnBody(CHAT_ID, `turn-page-${index}`, `вопрос ${index}`),
    });

    assert.equal(response.statusCode, 202, response.body);

    const run = runs.at(-1);

    run?.release(`ответ ${index}`);
  }

  await waitFor(async () => {
    const data = (await app.inject(`/api/chat/store/chat/${CHAT_ID}?window=1&limit=2`)).json();

    return data.window?.hasOlder === true;
  }, { what: 'окно с hasOlder' });

  const page = (await app.inject(`/api/chat/store/chat/${CHAT_ID}?window=1&limit=2`)).json();

  assert.equal(page.chat.messages.length, 2);

  const older = (await app.inject({
    method: 'GET',
    url: `/api/chat/store/chat/${CHAT_ID}?window=1&limit=2&before=${encodeURIComponent(page.window.before)}`,
  })).json();

  assert.equal(older.window.hasOlder, false);
  assert.equal(older.chat.messages[0].text, 'вопрос 0');

  const head = (await app.inject({ method: 'GET', url: `/api/chat/store/head/${CHAT_ID}` })).json();

  assert.equal(head.head.id, CHAT_ID);
  assert.ok(!head.head.messages, 'шапка не несёт ленту');

  const list = (await app.inject({ method: 'GET', url: '/api/chat/store/list' })).json();

  assert.ok(list.sessions.some((entry) => entry.id === CHAT_ID));
});

test('PATCH view-состояния: черновик, прочтение, выбор модели — без сообщений', async (t) => {
  const { executor } = controlledExecutor();
  const { app } = await chatAppFixture(t, { executor });

  await seedChat(app);

  const patched = await app.inject({
    method: 'PATCH',
    url: `/api/chat/store/chat/${CHAT_ID}`,
    payload: { patch: { draft: 'черновик', unread: true } },
  });

  assert.equal(patched.statusCode, 200, patched.body);
  assert.equal(patched.json().head.hasDraft, true);

  const rejected = await app.inject({
    method: 'PATCH',
    url: `/api/chat/store/chat/${CHAT_ID}`,
    payload: { patch: { messages: [{ role: 'user', text: 'контрабанда' }] } },
  });

  assert.equal(rejected.statusCode, 400, 'PATCH не принимает сообщения');

  const reading = (await app.inject({ method: 'GET', url: `/api/chat/store/chat/${CHAT_ID}` })).json();

  assert.equal(reading.chat.draft, 'черновик');
  assert.equal(reading.chat.unread, true);
});

test('DELETE: tombstone защищает от повторного появления ленты', async (t) => {
  const { executor, waitForRuns } = controlledExecutor();

  executor.workdir = { switch: 'reseed', roots: 'multi' };

  const cleanup = Promise.withResolvers();
  let finishing = false;
  const { app, events } = await chatAppFixture(t, {
    executor,
    syntheticPorts: {
      artifactRuns: {
        async sweep() {
          return 0;
        },
        async begin() {
          return {
            async finish() {
              finishing = true;
              await cleanup.promise;
            },
          };
        },
      },
    },
  });

  await seedChat(app);

  const post = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(CHAT_ID, 'turn-del-1', 'до удаления')
  });

  assert.equal(post.statusCode, 202, post.body);

  const [run] = await waitForRuns(1);

  const busy = await app.inject({ method: 'DELETE', url: `/api/chat/store/chat/${CHAT_ID}` });

  assert.equal(busy.statusCode, 409, busy.body);
  assert.equal(busy.json().error, 'chat_busy');

  run.release('ответ');

  try {
    await waitFor(() => finishing, { what: 'ход записан и заканчивает очистку артефактов' });

    const turn = (await app.inject('/api/chat/turns?ids=turn-del-1')).json().turns['turn-del-1'];
    const cleaning = await app.inject({ method: 'DELETE', url: `/api/chat/store/chat/${CHAT_ID}` });

    assert.equal(turn.state, 'done');
    assert.equal(cleaning.statusCode, 409, cleaning.body);
    assert.equal(cleaning.json().error, 'chat_busy');
  } finally {
    cleanup.resolve();
  }

  await waitFor(() => events.some(({ event, data }) => event === 'chat-done' && data.turnId === 'turn-del-1'),
    { what: 'резерв хода освобождён' });

  const removed = await app.inject({ method: 'DELETE', url: `/api/chat/store/chat/${CHAT_ID}` });

  assert.equal(removed.statusCode, 200, removed.body);
  assert.equal(removed.json().removed, true);

  const missing = await app.inject({ method: 'GET', url: `/api/chat/store/chat/${CHAT_ID}` });

  assert.equal(missing.statusCode, 404);

  const revived = await app.inject({
    method: 'PATCH',
    url: `/api/chat/store/chat/${CHAT_ID}`,
    payload: { patch: { draft: 'воскресить', modelRef: TEST_MODEL_REF } },
  });

  assert.equal(revived.statusCode, 409, revived.body);
  assert.equal(revived.json().error, 'chat_deleted');
});

test('SSE: события изменённой ленты и финала — без chat-orphan и pending-роутов', async (t) => {
  const events = [];
  const { executor, waitForRuns } = controlledExecutor();
  const { app } = await chatAppFixture(t, {
    executor,
    onEvent: (event, data) => events.push({ event, data }),
  });

  await seedChat(app);

  const response = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(CHAT_ID, 'turn-sse-1', 'живой ход')
  });

  assert.equal(response.statusCode, 202, response.body);

  const [run] = await waitForRuns(1);

  run.options.onAssistantMessage?.({
    assistantMessageId: 'b1',
    text: 'часть',
    complete: true
  });
  run.release('итог SSE');
  await waitFor(() => events.some((entry) => entry.event === 'chat-done'), { what: 'chat-done' });

  const names = new Set(events.map((entry) => entry.event));

  assert.ok(names.has('chat-store'), 'записи ленты объявляют chat-store');
  assert.ok(names.has('assistant-block'), 'блок идёт событием assistant-block');
  assert.ok(names.has('chat-done'), 'финал — chat-done');
  assert.ok(!names.has('chat-orphan'), 'chat-orphan больше нет');

  const pending = await app.inject({ method: 'GET', url: '/api/chat/pending' });

  assert.equal(pending.statusCode, 404, 'pending-каталога больше нет');

  const orphan = events.find((entry) => entry.event === 'assistant-block');

  assert.equal(orphan.data.assistantMessageId, 'b1');
  assert.equal(orphan.data.complete, true);
});

test('очистка резервирует чат до чтения ленты и сбрасывает сессию до нового хода', async (t) => {
  const { executor, runs, waitForRuns } = controlledExecutor();
  const { app } = await chatAppFixture(t, { executor });
  const url = `/api/chat/store/chat/${CHAT_ID}`;

  await saveChat(app, CHAT_ID, {
    messages: [{ role: 'user', text: 'Старый вопрос' }],
    sessionId: 'old-session',
    workdir: { kind: 'grigdesk' },
  });

  const before = await app.inject(url);

  assert.equal(before.json().chat.sessionId, 'old-session');

  const reached = Promise.withResolvers();
  const unblock = Promise.withResolvers();
  const read = ChatHistoryStore.prototype.readMetadata;
  let paused = false;

  t.mock.method(ChatHistoryStore.prototype, 'readMetadata', async function (target) {
    if (target === CHAT_ID && !paused) {
      paused = true;
      reached.resolve();
      await unblock.promise;
    }

    return read.call(this, target);
  });

  const clearing = app.inject({ method: 'POST', url: url + '/clear' }).then((result) => result);
  const turnId = 'turn-after-clear';
  const input = turnBody(CHAT_ID, turnId, 'Новый вопрос');

  await reached.promise;

  try {
    const refused = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: input,
    });

    assert.equal(refused.statusCode, 409, refused.body);
    assert.equal(refused.json().error, 'chat_busy');
    assert.equal(runs.length, 0);
  } finally {
    unblock.resolve();
  }

  const cleared = await clearing;
  const empty = (await app.inject(url)).json().chat;

  assert.equal(cleared.statusCode, 200, cleared.body);
  assert.deepEqual(empty.messages, []);
  assert.equal(empty.sessionId, null);

  const accepted = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: input,
  });

  assert.equal(accepted.statusCode, 202, accepted.body);

  const [run] = await waitForRuns(1);

  assert.ok(!run.options.sessionId, 'исполнитель стартует без прежней сессии');

  const refusedClear = await app.inject({ method: 'POST', url: url + '/clear' });

  assert.equal(refusedClear.statusCode, 409, refusedClear.body);
  assert.equal(refusedClear.json().error, 'chat_busy');
  run.release('Новый ответ', { sessionId: 'new-session' });

  const final = await waitFor(async () => {
    const chat = (await app.inject(url)).json().chat;

    return chat.messages.length === 2 && chat.sessionId === 'new-session' ? chat : null;
  }, { what: 'новая пара реплик и новая сессия' });

  assert.deepEqual(final.messages.map((message) => [message.role, message.text, message.turnId]), [
    ['user', 'Новый вопрос', turnId],
    ['assistant', 'Новый ответ', turnId],
  ]);
  assert.equal(runs.length, 1);
});
