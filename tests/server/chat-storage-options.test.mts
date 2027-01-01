import assert from 'node:assert/strict';
import test from 'node:test';
import type { FastifyInstance } from 'fastify';

import { chatAppFixture, controlledExecutor, TEST_MODEL_REF, turnBody } from './helpers/chat-turns.js';
import { registerChatProviders } from './helpers/chat-providers.mts';

const route = '/api/chat/store/chat/options-test';
const valid = {
  modelRef: TEST_MODEL_REF,
  mode: 'read',
  effort: 'high',
  speed: 'fast',
};

function write(app: FastifyInstance, patch: Record<string, unknown>, expectedRevision = 0) {
  return app.inject({
    method: 'PATCH',
    url: route,
    payload: {
      verifyOptions: true,
      expectedRevision,
      patch,
    },
  });
}

// Один снимок на входе. Усилие low при наследуемой скорости доступно только
// у первой пары: совпадение имени модели не делает его доступным у other.
test('чат проверяет параметры при записи, используя общий реестр', async (t) => {
  const { app, root } = await chatAppFixture(t, { executor: controlledExecutor().executor });
  const state = await registerChatProviders(app, root);
  const list = await app.inject('/api/chat/store/list?page=1&archived=0&limit=1');

  assert.equal(list.json().chatOptionsProtocol, 1);
  assert.equal((await app.inject('/api/providers?wait=1')).statusCode, 200);
  assert.equal(state.probes, 2);

  for (const change of [
    { mode: '' },
    { mode: 'explicit' },
    { mode: 'reserved' },
    { mode: 'other' },
    { effort: 'unsupported' },
    { speed: 'ultrafast' },
    { modelRef: { ...TEST_MODEL_REF, model: 'image' } },
    { modelRef: { ...TEST_MODEL_REF, model: 'hidden' } },
    { modelRef: { ...TEST_MODEL_REF, provider: 'unknown' } },
    {
      modelRef: { ...TEST_MODEL_REF, provider: 'other' },
      effort: 'low',
      speed: null,
    },
  ]) {
    const response = await write(app, { ...valid, ...change });

    assert.equal(response.statusCode, 409, response.body);
    assert.equal(response.json().error, 'chat_options_unavailable');
  }

  const created = await write(app, valid);

  assert.equal(created.statusCode, 200, created.body);
  assert.equal(created.json().head.revision, 1);

  const partial = await write(app, { effort: 'low' }, 1);

  assert.equal(partial.statusCode, 409, partial.body);
  assert.equal(partial.json().error, 'chat_options_unavailable');

  const history = await app.inject(route + '?window=1&limit=1');

  assert.equal(history.json().chatOptionsProtocol, 1);
  assert.deepEqual(history.json().chat.modelRef, TEST_MODEL_REF);
  assert.equal(history.json().chat.effort, 'high');
  assert.equal(state.probes, 2);
  state.available = false;
  await app.inject('/api/providers?refresh=1');

  const rejected = await write(app, { ...valid, speed: null }, 1);

  assert.equal(rejected.statusCode, 409);

  const next = {
    ...valid,
    modelRef: { ...TEST_MODEL_REF, provider: 'other' },
    speed: 'standard',
  };
  const changed = await write(app, next, 1);

  assert.equal(changed.statusCode, 200, changed.body);
  assert.deepEqual(changed.json().head.modelRef, next.modelRef);
  assert.equal(state.probes, 4);
});

// Состояние чата проверяется до обращения к каталогу. Занятый или неизвестный
// чат должен получить свой отказ даже при недоступном назначении сброса.
test('сброс занятого или неизвестного чата обходится без проверки каталога', async (t) => {
  const { executor, waitForRuns } = controlledExecutor();
  let checks = 0;
  const { app } = await chatAppFixture(t, {
    executor,
    beforeChat: (server) => {
      server.decorate('supportsChatOptions', async () => {
        checks++;

        return false;
      });
    },
  });
  const chatKey = 'options-busy';
  const started = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(chatKey, 'turn-options-busy'),
  });

  assert.equal(started.statusCode, 202, started.body);

  const [run] = await waitForRuns(1);
  const reset = (key: string) => app.inject({
    method: 'POST',
    url: '/api/chat/session/reset',
    payload: {
      chatKey: key,
      modelRef: TEST_MODEL_REF,
      nextOptions: valid,
    },
  });

  try {
    const busy = await reset(chatKey);
    const missing = await reset('options-missing');

    assert.equal(busy.statusCode, 409, busy.body);
    assert.equal(busy.json().error, 'chat_busy');
    assert.equal(missing.statusCode, 404, missing.body);
    assert.equal(missing.json().error, 'unknown_chat');
    assert.equal(checks, 0);
  } finally {
    run.release();
  }
});

// Ошибка выбора или смена ревизии останавливает переход до очистки памяти.
// Обычный PATCH заголовка остаётся независимым от доступности исполнителя.
test('смена исполнителя подтверждает назначение до сброса сессии', async (t) => {
  const { app, root } = await chatAppFixture(t, { executor: controlledExecutor().executor });
  const state = await registerChatProviders(app, root);
  const created = await write(app, valid);

  assert.equal(created.statusCode, 200);
  state.available = false;
  await app.inject('/api/providers?refresh=1');

  const change = await app.inject({
    method: 'PATCH',
    url: route,
    payload: { patch: { title: 'Проверка' } },
  });
  const reset = (nextOptions: Record<string, unknown>, expectedRevision: number) => app.inject({
    method: 'POST',
    url: '/api/chat/session/reset',
    payload: {
      chatKey: 'options-test',
      modelRef: TEST_MODEL_REF,
      nextOptions,
      expectedRevision,
    },
  });

  assert.equal(change.statusCode, 200);
  assert.equal((await reset(valid, 2)).json().error, 'chat_options_unavailable');

  const target = {
    ...valid,
    modelRef: { ...TEST_MODEL_REF, provider: 'other' },
    speed: null,
  };
  const stale = await reset(target, 1);

  assert.equal(stale.json().error, 'chat_changed');
  assert.equal((await app.inject(route + '?window=1')).json().chat.revision, 2);

  const result = await reset(target, 2);

  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().reset, true);
});
