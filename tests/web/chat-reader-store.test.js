// Стор-ЧИТАТЕЛЬ (контракт §9, §12): клиент не пишет историю, не шлёт PUT, не хранит
// страховочный снимок и очередь восстановления. Он проецирует серверную ленту,
// оптимистично показывает свою реплику до ACK, повторяет приём тем же turnId,
// а view-состояние (черновик, прочтение, выбор модели) синхронизирует PATCH-ем.
import assert from 'node:assert/strict';
import test from 'node:test';

import { chatStoreFixture, sseOf } from './helpers/chat-store.js';
import { protocolHead } from './helpers/chat-protocol.js';
import { drain, memoryStorage } from './helpers/chat-load.js';
import { chatAppFixture, controlledExecutor, TEST_MODEL_REF, waitFor } from '../server/helpers/chat-turns.js';

const SNAP_KEY = 'grigdesk-chat-snapshot';

const CHAT_ID = 'reader-chat';

/** Окно ленты в форме серверного GET window=1: пустая база + подтверждённая граница. */
function windowEnvelope(chat, version) {
  const messages = chat.messages || [];

  return {
    chat: { ...structuredClone(chat), historyWindow: null },
    version,
    window: {
      offset: 0,
      end: messages.length,
      total: messages.length,
      baseEnd: messages.length,
      prefixHash: '0'.repeat(64),
      baseHash: '1'.repeat(64),
      historyEpoch: 0,
      before: null,
      hasOlder: false,
    },
  };
}

/**
 * Транспорт с журналом обращений: PUT фиксируется как нарушение контракта,
 * GET/POST/PATCH отдают корректные формы новых маршрутов.
 */
function readerApi(t, chat) {
  const calls = [];
  let state = structuredClone(chat);

  const api = {
    calls,
    setState(next) {
      state = structuredClone(next);
    },
    /**
     * GET читателя: окно чата, шапка и состояние active/turns — все формы
     * новых маршрутов; PUT запрещён выше.
     */
    async get(url, options) {
      calls.push(['GET', url]);

      if (url.startsWith(`/api/chat/store/chat/${CHAT_ID}`)) {
        return windowEnvelope(state, 'v-1');
      }
      if (url.startsWith('/api/chat/store/head/')) {
        return { head: protocolHead(state) };
      }
      if (url.startsWith('/api/chat/turns')) {
        return { turns: {} };
      }

      return {
        active: [],
        queued: [],
        waiting: [],
      };
    },
    /**
     * POST: приём хода — короткий accept; /clear — серверная очистка ленты.
     * Иные POST в контракте окна отсутствуют.
     */
    async post(url, body) {
      calls.push(['POST', url, body]);

      if (url === '/api/chat') {
        return {
          accepted: true,
          turnId: body.turnId,
          state: 'started',
        };
      }
      if (url.endsWith('/clear')) {
        api.setState({ ...state, messages: [] });

        return { ok: true };
      }

      return {};
    },
    async put(url, body) {
      calls.push(['PUT', url, body]);

      throw new Error(`history PUT is forbidden: ${url}`);
    },
    /**
     * PATCH view: сервер подтверждает шапку; состояние в фикстуре обновляется
     * как при реальной записи.
     */
    async patch(url, body) {
      calls.push(['PATCH', url, body]);
      api.setState({ ...state, ...(body.patch || {}) });

      return { head: protocolHead({ ...state, updatedAt: 2 }) };
    },
    async del(url) {
      calls.push(['DELETE', url]);

      return { ok: true, removed: true };
    },
  };

  return api;
}

const SERVER_CHAT = {
  id: CHAT_ID,
  title: 'Читатель',
  model: 'test-model',
  modelRef: { provider: 'test-provider', model: 'test-model' },
  messages: [{ role: 'assistant', text: 'Прошлый ответ' }],
  createdAt: 1,
  updatedAt: 2,
  unread: false,
};

test('черновик с задачей переживает новое окно, а первый POST запускает один ход', async (t) => {
  memoryStorage(t);

  const { executor, runs, waitForRuns } = controlledExecutor();
  const { app, events } = await chatAppFixture(t, { executor });
  const calls = [];

  /**
   * Транспорт окна проходит через настоящие маршруты сервера и запоминает запросы.
   * Два экземпляра стора пользуются одной серверной историей.
   */
  const request = (method) => async (url, payload) => {
    calls.push({
      method,
      url,
      payload
    });

    const response = await app.inject({
      method,
      url,
      ...(payload ? { payload } : {})
    });

    assert.ok(response.statusCode < 400, response.body);

    return response.json();
  };
  const api = {
    get: request('GET'),
    patch: request('PATCH'),
    post: request('POST'),
    put: request('PUT')
  };
  const first = await chatStoreFixture({}, { api, fromServer: true });

  t.after(() => first.$dispose());
  first.defModel = TEST_MODEL_REF.model;
  first.defModelRef = TEST_MODEL_REF;

  const previous = first.newSession();

  first._find(previous).speed = 'fast';

  const id = first.newSession({
    taskId: '12',
    title: 'Заметки ревью',
    draft: 'Сохранённые заметки',
    workdir: { kind: 'grigdesk' },
  });

  await first._saveChatNow(first._find(id));
  assert.equal(first._find(previous).speed, 'fast');
  assert.equal(first._find(id).speed, 'standard');

  const created = calls.find(({ method, url }) => method === 'PATCH' && url.endsWith('/' + id));

  assert.equal(created.payload.patch.taskId, '12');
  assert.equal(created.payload.patch.speed, 'standard');
  first.$dispose();

  const reopened = await chatStoreFixture({}, { api, fromServer: true });

  t.after(() => reopened.$dispose());
  await reopened.ensureChatMessages(id);
  assert.equal(reopened._find(id).taskId, '12');
  assert.equal(reopened._find(id).speed, 'standard');
  assert.equal(reopened._find(id).draft, 'Сохранённые заметки');
  assert.equal(await reopened.send(id, reopened._find(id).draft), true);

  const [run] = await waitForRuns(1);

  run.release('Ответ на заметки');
  await waitFor(() => events.some(({ event, data }) => event === 'chat-done' && data.chatKey === id));
  assert.equal(runs.length, 1);
  assert.equal(calls.filter(({ method, url }) =>
    method === 'POST' && url === '/api/tasks/12/chat').length, 1);
  assert.equal(calls.filter(({ method }) => method === 'PATCH').slice(1)
    .some(({ payload }) => 'taskId' in payload.patch || 'workdir' in payload.patch), false);
});

test('READER-SEND: POST с turnId, оптимистичная реплика без PUT истории', async (t) => {
  memoryStorage(t);

  const api = readerApi(t, SERVER_CHAT);
  const chat = await chatStoreFixture({ sessions: [structuredClone(SERVER_CHAT)] }, { api });

  const before = chat.sessions[0].messages.length;
  const sent = await chat.send(CHAT_ID, 'новый вопрос');

  assert.equal(sent, true);
  await drain();

  const post = api.calls.filter(([method, url]) => method === 'POST' && url === '/api/chat').at(-1);

  assert.ok(post, 'ход уходит POST /api/chat');
  assert.match(post[2].turnId, /^t/, 'turnId формирует окно');
  assert.equal(post[2].message, 'новый вопрос', 'seed в текст не вклеивается — им владеет сервер');
  assert.ok(!api.calls.some(([method]) => method === 'PUT'), 'PUT истории нет');

  const message = chat.sessions[0].messages[before];

  assert.equal(message.role, 'user');
  assert.equal(message.text, 'новый вопрос');
  assert.ok(!message.delivery, 'ACK приёма снимает отметку отправки');
  assert.equal(chat.sessions[0].messages.length, before + 1);

  chat.$dispose();
});

test('READER-DUP: повтор тем же turnId — duplicate тоже успех, исполнитель не будится дважды', async (t) => {
  memoryStorage(t);

  const api = readerApi(t, SERVER_CHAT);

  api.post = async (url, body) => {
    api.calls.push(['POST', url, body]);

    if (url === '/api/chat') {
      return {
      accepted: true,
      duplicate: true,
      turnId: body.turnId,
      state: 'running',
    };
    }

    return {};
  };

  const chat = await chatStoreFixture({ sessions: [structuredClone(SERVER_CHAT)] }, { api });

  await chat.send(CHAT_ID, 'повтор');
  await drain();

  const last = chat.sessions[0].messages.at(-1);

  assert.equal(last.delivery, undefined, 'duplicate снимает ожидание');
  assert.ok(!last.error);

  chat.$dispose();
});

test('READER-VIEW: черновик и прочтение уезжают PATCH-ем, лента не трогается', async (t) => {
  memoryStorage(t);

  const api = readerApi(t, SERVER_CHAT);
  const chat = await chatStoreFixture({ sessions: [structuredClone(SERVER_CHAT)] }, { api });

  chat.setDraft(CHAT_ID, 'черновик');
  chat.markRead(CHAT_ID);
  await new Promise((resolve) => setTimeout(resolve, 400));
  await drain();

  const patches = api.calls.filter(([method, url]) => method === 'PATCH' && url.includes(CHAT_ID));

  assert.ok(patches.length >= 1, 'view-изменения идут PATCH');

  const patchList = patches.map(([, , body]) => body.patch);
  const merged = Object.assign({}, ...patchList);

  assert.equal(merged.draft, 'черновик');
  assert.ok(!('messages' in merged), 'PATCH не несёт сообщений');
  assert.ok(!api.calls.some(([method]) => method === 'PUT'), 'PUT истории нет');

  chat.$dispose();
});

test('READER-RECONNECT: чужое изменение — перечитывание окна, не отправка локальной копии', async (t) => {
  memoryStorage(t);

  const api = readerApi(t, SERVER_CHAT);
  const chat = await chatStoreFixture({ sessions: [structuredClone(SERVER_CHAT)] }, { api });

  const sse = sseOf(chat);
  const updated = {
    ...SERVER_CHAT,
    messages: [...SERVER_CHAT.messages, { role: 'assistant', text: 'Чужой ответ' }],
  };

  api.setState(updated);
  sse('chat-store', {
    id: CHAT_ID,
    head: protocolHead({ ...updated, updatedAt: 9 }),
    version: 'v-9',
    at: 9,
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  await drain();

  assert.ok(api.calls.some(([method, url]) => method === 'GET' && url.includes(`store/chat/${CHAT_ID}`)),
    'реконнект перечитывает окно с сервера');
  assert.ok(!api.calls.some(([method]) => method === 'PUT'), 'локальная копия не уезжает назад');

  chat.$dispose();
});

test('READER-SNAPSHOT: страховочный снимок localStorage не пишется', async (t) => {
  const storage = memoryStorage(t);
  const api = readerApi(t, SERVER_CHAT);
  const chat = await chatStoreFixture({ sessions: [structuredClone(SERVER_CHAT)] }, { api });

  await chat.send(CHAT_ID, 'текст');
  chat.setDraft(CHAT_ID, 'черновик');
  await new Promise((resolve) => setTimeout(resolve, 400));
  await drain();

  assert.equal(storage.values.has(SNAP_KEY), false);
  assert.ok(![...storage.values.keys()].some((key) => key.startsWith('grigdesk-chat')),
    'стор не хранит историю в браузере');

  chat.$dispose();
});

test('READER-CLEAR: очистка — серверная команда, не PUT пустой ленты', async (t) => {
  memoryStorage(t);

  const api = readerApi(t, SERVER_CHAT);
  const chat = await chatStoreFixture({ sessions: [structuredClone(SERVER_CHAT)] }, { api });

  await chat.clearChat(CHAT_ID);
  await drain();

  assert.ok(api.calls.some(([method, url]) => method === 'POST' && url.endsWith('/clear')));
  assert.ok(!api.calls.some(([method]) => method === 'PUT'));
  assert.deepEqual(chat.sessions[0].messages, []);

  chat.$dispose();
});

test('READER-PENDING: GET /api/chat/pending и store/reconcile не вызываются', async (t) => {
  memoryStorage(t);

  const api = readerApi(t, SERVER_CHAT);
  const chat = await chatStoreFixture({ sessions: [structuredClone(SERVER_CHAT)] }, { api });

  chat._afterReconnect().catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 150));
  await drain();

  assert.ok(!api.calls.some(([, url]) => url.includes('/api/chat/pending')), 'pending-подбора нет');
  assert.ok(!api.calls.some(([, url]) => url.includes('store/reconcile')), 'reconcile-сверки нет');

  chat.$dispose();
});
