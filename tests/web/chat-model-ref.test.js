import assert from 'node:assert/strict';
import test from 'node:test';

import { projectWebChatHead } from '../../shared/chat/chatListProjection.ts';
import { apiHarness, chatStoreFixture, setChatProviders } from './helpers/chat-store.js';

const RETIRED_MODEL_REF = Object.freeze({ provider: 'retired-provider', model: 'retired-model' });

/**
 * Создаёт сохранённый чат снятого исполнителя с независимой копией пары и истории.
 * Реестр подменяется после создания стора, чтобы его обычная инициализация не скрыла отказ.
 */
async function retiredChatFixture(id, memory = {}) {
  const chat = await chatStoreFixture({
    sessions: [{
      id,
      modelRef: { ...RETIRED_MODEL_REF },
      revision: 3,
      messages: [{ role: 'user', text: 'Прежняя история' }],
      createdAt: 1,
      updatedAt: 1,
      ...memory,
    }],
  });

  setChatProviders({ modelOf: () => ({ provider: null, model: null }) });

  return chat;
}

function declareSessionBindingProvider(providerId) {
  setChatProviders({
    modelOf(value) {
      const modelId = typeof value === 'object' && value ? value.model : value;
      return {
        id: modelId,
        model: { id: modelId },
        provider: { id: providerId, sessionBinding: true },
      };
    },
  });
}

test('выбор модели сохраняет provider/model, legacy model и durable revision до запуска', async () => {
  const chat = await chatStoreFixture({
    sessions: [{
      id: 'model-chat',
      model: '',
      modelRef: null,
      revision: 0,
      contextCache: { scope: 'request', status: 'reported', readTokens: 12, uncachedTokens: 3 },
      messages: [],
      createdAt: 1,
      updatedAt: 1,
    }],
  });
  const session = chat.sessions[0];
  chat.setModel('model-chat', 'chosen-model');
  assert.equal(session.model, 'chosen-model');
  assert.deepEqual(session.modelRef, { provider: 'test-provider', model: 'chosen-model' });
  assert.deepEqual(chat.defModelRef, { provider: 'test-provider', model: 'chosen-model' });

  // Выбор модели уходит серверу PATCH-ем view-полей; лента и серверные поля не едут.
  let payload;

  apiHarness.patch = async (url, body) => {
    payload = body;

    return {};
  };
  await chat._saveChatNow(session);
  assert.deepEqual(payload.patch.modelRef, { provider: 'test-provider', model: 'chosen-model' });
  assert.equal('messages' in payload.patch, false, 'сообщения не в view-патче');
  assert.equal('contextCache' in payload.patch, false, 'серверные метрики не возвращаются клиентом');
  assert.deepEqual(session.modelRef, { provider: 'test-provider', model: 'chosen-model' });
});

test('reset Kimi подтверждается сервером, очищает binding-метрики и задерживает send', async () => {
  const chat = await chatStoreFixture({
    sessions: [{
      id: 'kimi-reset-chat',
      model: 'kimi-test',
      modelRef: { provider: 'kimi', model: 'kimi-test' },
      revision: 3,
      messages: [],
      sessionId: 'old-kimi-session',
      contextTokens: 123,
      contextWindow: 456,
      contextMetric: 'exact',
      contextIsEstimate: true,
      totalInputTokens: 789,
      cachedInputTokens: 12,
      contextCache: { scope: 'request', status: 'reported', readTokens: 100, uncachedTokens: 23 },
      liveContextCache: { scope: 'request', status: 'reported', readTokens: 90, uncachedTokens: 10 },
      pendingSeed: 'не переносить после явного reset',
      compactedAt: 44,
      createdAt: 1,
      updatedAt: 1,
    }],
  });
  declareSessionBindingProvider('kimi');
  let finishReset;
  const resetGate = new Promise((resolve) => { finishReset = resolve; });
  const order = [];
  apiHarness.post = async (url, body) => {
    order.push(url);
    if (url === '/api/chat/session/reset') {
      assert.deepEqual(body, {
        chatKey: 'kimi-reset-chat',
        modelRef: { provider: 'kimi', model: 'kimi-test' },
      });
      await resetGate;
      return { ok: true, reset: true };
    }
    assert.equal(url, '/api/chat');

    return {
      accepted: true,
      turnId: body.turnId,
      state: 'started'
    };
  };

  const reset = chat.resetContext('kimi-reset-chat', { note: false });
  const send = chat.send('kimi-reset-chat', 'Первый вопрос чистой сессии');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, ['/api/chat/session/reset'], 'model POST ждёт подтверждения reset');
  finishReset();
  assert.equal(await reset, true);
  assert.equal(await send, true);

  const session = chat.sessions[0];

  assert.deepEqual(order, ['/api/chat/session/reset', '/api/chat'],
    'после подтверждения reset ход принимается без промежуточных записей окна');
  assert.equal(session.sessionId, null, 'сервер сменит id в ленте; окно своё память сняло');
  assert.equal(session.contextTokens, 0);
  assert.equal(session.contextWindow, 0);
  assert.equal(session.contextMetric, '');
  assert.equal(session.contextIsEstimate, false);
  assert.equal(session.totalInputTokens, 0);
  assert.equal(session.cachedInputTokens, 0);
  assert.deepEqual(session.contextCache, { scope: 'request', status: 'unavailable' });
  assert.equal(session.liveContextCache, null);
  assert.equal(session.pendingSeed, '');
  assert.equal(session.compactedAt, 0);
  assert.equal(session.sessionResetting, false);
  assert.equal(session.sessionResetFailed, false);
});

test('ошибка server-owned reset не обнуляет локальную session и блокирует следующий ход', async () => {
  const chat = await chatStoreFixture({
    sessions: [{
      id: 'kimi-reset-failed',
      model: 'kimi-test',
      modelRef: { provider: 'kimi', model: 'kimi-test' },
      revision: 2,
      messages: [],
      sessionId: 'still-live-session',
      contextTokens: 99,
      createdAt: 1,
      updatedAt: 1,
    }],
  });
  declareSessionBindingProvider('kimi');
  let posts = 0;
  apiHarness.post = async (url) => {
    posts += 1;
    assert.equal(url, '/api/chat/session/reset');
    throw new Error('сервер недоступен');
  };

  assert.equal(await chat.resetContext('kimi-reset-failed'), false);
  assert.equal(await chat.send('kimi-reset-failed', 'не отправлять в старую session'), false);

  const session = chat.sessions[0];
  assert.equal(posts, 1);
  assert.equal(session.sessionId, 'still-live-session');
  assert.equal(session.contextTokens, 99);
  assert.equal(session.sessionResetFailed, true);
  assert.equal(session.messages.at(-1).role, 'error');
  assert.match(session.messages.at(-1).text, /Повтори сброс/);
});

test('отказ server-owned reset при приёме хода очищает устаревший Kimi resume id', async () => {
  const chat = await chatStoreFixture({
    sessions: [{
      id: 'kimi-refused',
      model: 'kimi-test',
      modelRef: { provider: 'kimi', model: 'kimi-test' },
      revision: 1,
      messages: [],
      sessionId: 'cancelled-session',
      contextTokens: 77,
      contextWindow: 100,
      createdAt: 1,
      updatedAt: 1,
    }],
  });

  apiHarness.patch = async () => ({});
  apiHarness.post = async () => {
    const error = new Error('Kimi завершил ход без ответа');

    Object.assign(error, {
      status: 500,
      data: { error: 'kimi_empty_response', sessionReset: true },
    });
    throw error;
  };

  assert.equal(await chat.send('kimi-refused', 'тестовая реплика'), true);
  await new Promise((resolve) => setTimeout(resolve, 60));
  const session = chat.sessions[0];

  assert.equal(session.sessionId, null);
  assert.equal(session.contextTokens, 0);
  assert.equal(session.contextWindow, 0);
  assert.equal(session.sessionResetFailed, false);
  chat.$dispose();
});
test('sessionResetFailed от сервера сохраняет id и блокирует resume до явного reset', async () => {
  const chat = await chatStoreFixture({
    sessions: [{
      id: 'kimi-reset-contract-failed',
      model: 'kimi-test',
      modelRef: { provider: 'kimi', model: 'kimi-test' },
      revision: 1,
      messages: [],
      sessionId: 'do-not-resume-automatically',
      contextTokens: 77,
      createdAt: 1,
      updatedAt: 1,
    }],
  });
  apiHarness.put = async () => ({
    revision: 2,
    schema: 2,
    surface: 'chats',
    modelRef: { provider: 'kimi', model: 'kimi-test' },
  });
  let modelPosts = 0;
  apiHarness.post = async () => {
    modelPosts += 1;
    const error = new Error('сессию сбросить не удалось');
    error.data = { error: 'kimi_session_reset_failed', sessionResetFailed: true };
    throw error;
  };

  assert.equal(await chat.send('kimi-reset-contract-failed', 'первый ход'), true);
  assert.equal(await chat.send('kimi-reset-contract-failed', 'не возобновлять'), false);
  const session = chat.sessions[0];
  assert.equal(modelPosts, 1);
  assert.equal(session.sessionId, 'do-not-resume-automatically');
  assert.equal(session.contextTokens, 77);
  assert.equal(session.sessionResetFailed, true);
});

test('сброс памяти чата без binding подтверждает сервер: живая сессия гасится там', async () => {
  // Claude и Codex живут между ходами процессом на сервере. Обнулить sessionId только
  // в окне — значит оставить агенту всю память: следующий ход поднял бы тот же процесс.
  const chat = await chatStoreFixture({
    sessions: [{
      id: 'claude-live-chat',
      model: 'claude-test',
      modelRef: { provider: 'claude', model: 'claude-test' },
      revision: 3,
      messages: [],
      sessionId: 'claude-session-id',
      contextTokens: 120,
      createdAt: 1,
      updatedAt: 1,
    }],
  });
  const posts = [];
  apiHarness.post = async (url, body) => {
    posts.push({ url, body });
    return { ok: true, reset: true };
  };

  assert.equal(await chat.resetContext('claude-live-chat', { note: false }), true);

  const session = chat.sessions[0];
  assert.deepEqual(posts, [{
    url: '/api/chat/session/reset',
    body: { chatKey: 'claude-live-chat', modelRef: { provider: 'claude', model: 'claude-test' } },
  }]);
  assert.equal(session.sessionId, null);
  assert.equal(session.contextTokens, 0);
  assert.equal(session.sessionResetFailed, false);
});

test('несохранённый чат без binding сбрасывается только локально', async () => {
  // Пока чата нет на сервере (revision 0), там нет и живой сессии — гасить нечего,
  // а запрос ответил бы 404 и превратил безобидный сброс в ошибку.
  const chat = await chatStoreFixture({
    sessions: [{
      id: 'fresh-claude-chat',
      model: 'claude-test',
      modelRef: { provider: 'claude', model: 'claude-test' },
      revision: 0,
      messages: [],
      sessionId: null,
      createdAt: 1,
      updatedAt: 1,
    }],
  });
  let posts = 0;
  apiHarness.post = async () => {
    posts += 1;
    return { ok: true };
  };

  assert.equal(await chat.resetContext('fresh-claude-chat', { note: false }), true);
  assert.equal(posts, 0);
});

for (const succeeds of [true, false]) {
  test(`снятый исполнитель: сброс ${succeeds ? 'очищает память после ACK' : 'блокирует ход при отказе'}`,
    async (t) => {
      const chat = await retiredChatFixture('retired-reset-chat', {
        sessionId: 'retired-fixture-session',
        pendingSeed: 'Сохранённая память',
        contextTokens: 123,
        contextWindow: 456,
        totalInputTokens: 789,
        cachedInputTokens: 12,
      });

      let finishReset;
      const gate = new Promise((resolve) => {
        finishReset = resolve;
      });
      const requests = [];

      t.after(() => finishReset());

      apiHarness.post = async (url, body) => {
        requests.push({ url, body });
        await gate;

        if (!succeeds) {
          throw new Error('Синтетический отказ сброса');
        }

        return { ok: true, reset: true };
      };

      const reset = chat.resetContext('retired-reset-chat', { note: false });

      await new Promise((resolve) => setImmediate(resolve));

      const session = chat.sessions[0];

      assert.deepEqual(requests, [{
        url: '/api/chat/session/reset',
        body: { chatKey: session.id, modelRef: RETIRED_MODEL_REF },
      }]);
      assert.equal(session.sessionId, 'retired-fixture-session');
      assert.equal(session.pendingSeed, 'Сохранённая память');
      assert.equal(session.contextTokens, 123);

      finishReset();

      assert.equal(await reset, succeeds);
      assert.deepEqual(session.modelRef, RETIRED_MODEL_REF);
      assert.equal(session.messages[0].text, 'Прежняя история');
      assert.equal(session.sessionResetFailed, !succeeds);

      if (succeeds) {
        assert.equal(session.sessionId, null);
        assert.equal(session.pendingSeed, '');
        assert.equal(session.contextTokens, 0);
        assert.equal(session.contextWindow, 0);
        assert.equal(session.totalInputTokens, 0);
        assert.equal(session.cachedInputTokens, 0);
      } else {
        assert.equal(session.sessionId, 'retired-fixture-session');
        assert.equal(session.pendingSeed, 'Сохранённая память');
        assert.equal(await chat.send(session.id, 'Не продолжать с прежней памятью'), false);
        assert.equal(requests.length, 1);
      }
    });
}

test('снятая модель не запускает отправку и сохраняет историю без fallback', async () => {
  const chat = await retiredChatFixture('retired-send-chat');
  let posts = 0;

  apiHarness.post = async () => {
    posts += 1;

    return {};
  };

  await chat.send('retired-send-chat', 'Продолжение');
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(posts, 0, 'ход к исполнителю не идёт без модели реестра');
  assert.deepEqual(chat.sessions[0].modelRef, RETIRED_MODEL_REF);
  assert.equal(chat.sessions[0].messages[0].text, 'Прежняя история');
  assert.ok(!chat.sessions[0].sending);
  assert.match(chat.sessions[0].error, /недоступна в реестре|недоступна/i);
});

test("modelRef { provider: 'glm', model: '[\"zai\",\"glm-5.3\"]' } переживает перезагрузку; "
  + 'отсутствие runtime не стирает выбор', async () => {
  const glmRef = { provider: 'glm', model: '["zai","glm-5.3"]' };
  const chat = await chatStoreFixture({
    sessions: [{
      id: 'glm-chat',
      modelRef: { ...glmRef },
      revision: 2,
      messages: [{ role: 'user', text: 'Вопрос к GLM' }],
      createdAt: 1,
      updatedAt: 1,
    }],
  });
  let payload;

  // Runtime GLM недоступен: реестр не знает модель, но готовый выбор чата
  // не стирается, не уезжает на сервер правкой и переживает перезагрузку.
  setChatProviders({ modelOf: () => ({ provider: null, model: null }) });
  apiHarness.patch = async (_url, body) => {
    payload = body;

    return {};
  };
  await chat._saveChatNow(chat.sessions[0]);

  assert.equal(payload, undefined, 'без местной правки PATCH нет');
  assert.deepEqual(chat.sessions[0].modelRef, glmRef);

  const reloaded = await chatStoreFixture({ sessions: [{ ...chat.sessions[0], revision: 3 }] });

  assert.deepEqual(reloaded.sessions[0].modelRef, glmRef);
  assert.equal(reloaded.sessions[0].messages[0].text, 'Вопрос к GLM');
});
