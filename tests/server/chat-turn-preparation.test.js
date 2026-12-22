import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import test from 'node:test';

import {
  chatAppFixture,
  controlledExecutor,
  saveChat,
  turnBody,
  waitFor,
} from './helpers/chat-turns.js';
import { captureOperationalEvents } from './helpers/operational-logs.js';

/**
 * Итог и конец хода должны появиться до старта следующего сообщения из очереди.
 * Запись pending читается отдельно: событие не заменяет устойчивый ответ.
 */
/**
 * Итог принятого хода — запись ленты сервера: ждём chat-done и читаем финал по turnId.
 */
async function finishedTurn(app, events, turnId, chatKey = 'queue-chat') {
  await waitFor(() => events.some((entry) => entry.event === 'chat-done' && entry.data.turnId === turnId));

  const chat = (await app.inject({ method: 'GET', url: `/api/chat/store/chat/${chatKey}` })).json().chat;
  const record = (chat?.messages || []).find((entry) => entry.turnId === turnId && entry.role !== 'user');

  return record ? { ...record, reply: record.text } : undefined;
}

test('служебный журнал различает запрос остановки, остановку исполнителем и итог хода', async (t) => {
  const control = controlledExecutor();
  const { app, events, drain } = await chatAppFixture(t, { executor: control.executor });
  const logged = captureOperationalEvents(t, 'chat.turn.');
  const chatKey = 'private-chat-identifier';

  await saveChat(app, chatKey);

  /**
   * Возвращает управление после реального входа в адаптер. Остановку можно вызвать
   * сразу после этого, не гоняясь за SSE или таймером.
   */
  const start = async (suffix) => {
    const turnId = `diagnostic-turn-${suffix}`;
    const next = control.runs.length + 1;

    const response = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: turnBody(chatKey, turnId, 'private-user-message'),
    });

    assert.equal(response.statusCode, 202, response.body);

    const runs = await control.waitForRuns(next);

    return { turnId, run: runs.at(-1) };
  };

  const cancelled = await start('cancelled');
  const stopped = await app.inject({
    method: 'POST',
    url: '/api/chat/stop',
    payload: { chatKey },
  });

  assert.equal(stopped.json().ok, true);
  await finishedTurn(app, events, cancelled.turnId);

  const native = await start('adapter');

  native.run.release('private-agent-reply', { stopped: true });
  await finishedTurn(app, events, native.turnId);

  const completed = await start('completed');

  completed.run.release('private-agent-reply');
  await finishedTurn(app, events, completed.turnId);

  const failed = await start('failed');

  failed.run.fail('private-error-message');
  await finishedTurn(app, events, failed.turnId);

  const interrupted = await start('shutdown');

  await drain();
  await finishedTurn(app, events, interrupted.turnId);

  const requests = logged.filter((entry) => entry.event === 'chat.turn.stop_requested');
  const starts = logged.filter((entry) => entry.event === 'chat.turn.start');
  const terminal = logged.filter((entry) => entry.event === 'chat.turn.end');

  assert.deepEqual(requests.map((entry) => entry.source), ['user_stop', 'server_shutdown']);
  assert.deepEqual(starts.map((entry) => entry.startedAt), terminal.map((entry) => entry.startedAt));
  assert.deepEqual(terminal.map((entry) => [entry.outcome, entry.stopRequestedBy]), [
    ['stopped', 'user_stop'],
    ['stopped', undefined],
    ['completed', undefined],
    ['failed', undefined],
    ['stopped', 'server_shutdown'],
  ]);
  assert.equal(terminal[3].phase, 'execution');
  assert.equal(terminal[3].failureKind, 'unknown');
  assert.ok(terminal.every((entry) => entry.provider === 'test-provider'));
  assert.doesNotMatch(JSON.stringify(logged), /private-|diagnostic-turn-|runId|sessionId/);
});

test('отказ неизвестной модели пишет причину и размер каталога без присланного имени', async (t) => {
  const control = controlledExecutor();
  const { app } = await chatAppFixture(t, { executor: control.executor });
  const logged = captureOperationalEvents(t, 'chat.model.refused');

  const rejected = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: {
      modelRef: { provider: 'test-provider', model: 'private-model-name' },
      message: 'private-prompt',
    },
  });

  assert.equal(rejected.json().error, 'unknown_model');
  assert.equal(logged.length, 1);
  assert.equal(logged[0].reason, 'unknown_model');
  assert.equal(logged[0].provider, 'test-provider');
  assert.equal(logged[0].modelCount, 1);
  assert.doesNotMatch(JSON.stringify(logged), /private-/);
});

test('сбой подготовки закрывается до следующего запуска и сохраняет порядок очереди', async (t) => {
  const control = controlledExecutor();

  control.executor.workToolsTransport = 'mcp';

  const { app, events } = await chatAppFixture(t, { executor: control.executor });

  await saveChat(app, 'queue-chat');

  const mkdtemp = fs.mkdtemp;
  let failPreparation;
  let preparing = false;

  t.mock.method(fs, 'mkdtemp', (prefix, ...args) => {
    if (String(prefix).includes('grigdesk-work-') && !preparing) {
      preparing = true;

      return new Promise((_resolve, reject) => {
        failPreparation = () => reject(Object.assign(new Error('дисковая квота'), { code: 'EDQUOT' }));
      });
    }

    return mkdtemp(prefix, ...args);
  });

  const firstId = 'turn-preparation-0001';
  const secondId = 'turn-preparation-0002';
  const first = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody('queue-chat', firstId),
  });

  assert.equal(first.statusCode, 202, first.body);
  await waitFor(() => failPreparation);

  const second = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody('queue-chat', secondId),
  });

  assert.equal(second.json().state, 'queued');
  failPreparation();

  const failed = await finishedTurn(app, events, firstId);

  assert.equal(failed.role, 'error');
  assert.match(failed.reply, /EDQUOT/);
  assert.match(failed.reply, /квот/);
  await control.waitForRuns(1);

  const doneAt = events.findIndex((entry) => entry.event === 'chat-done' && entry.data.turnId === firstId);
  const startAt = events.findIndex((entry) => entry.event === 'chat-turn-start'
    && entry.data.turnId === secondId);

  assert.ok(doneAt < startAt, 'конец отказавшего хода не гасит следующий запуск');
  assert.equal(events[doneAt].data.queued, 1);
  assert.equal(events.some((entry) => entry.event === 'chat-turn-start'
    && entry.data.turnId === firstId), false, 'подготовка не выдаётся за запуск агента');

  const turn = (await app.inject(`/api/chat/turns?ids=${firstId}`)).json().turns[firstId];

  assert.equal(turn.state, 'done');
  assert.equal(turn.outcome, 'error');
  control.runs[0].release('Следующий ход выполнен');
  await finishedTurn(app, events, secondId);
  assert.equal(events.filter((entry) => entry.event === 'chat-done').length, 2);
});

test('явный отказ подготовки тоже сообщает о завершении принятого хода', async (t) => {
  const control = controlledExecutor();

  control.executor.prepareRuntime = async () => {
    throw new Error('runtime недоступен');
  };

  const { app, events } = await chatAppFixture(t, { executor: control.executor });
  const turnId = 'turn-preparation-refused';
  const logged = captureOperationalEvents(t, 'chat.turn.');

  await saveChat(app, 'refused-chat');
  await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody('refused-chat', turnId),
  });

  const failed = await finishedTurn(app, events, turnId, 'refused-chat');

  assert.equal(failed.role, 'error');
  assert.equal(failed.reply, 'Не удалось подготовить runtime исполнителя');
  assert.equal(control.runs.length, 0);
  assert.equal(events.filter((entry) => entry.event === 'chat-done').length, 1);
  assert.deepEqual(logged.map(({ event, outcome, phase }) => [event, outcome, phase]), [
    ['chat.turn.end', 'failed', 'runtime'],
  ]);
});

test('синхронный ход получает понятную ошибку доступа при подготовке', async (t) => {
  const control = controlledExecutor();

  control.executor.workToolPolicy = () => {
    throw Object.assign(new Error('EACCES: permission denied, /private/path'), { code: 'EACCES' });
  };

  const { app } = await chatAppFixture(t, { executor: control.executor });

  await saveChat(app, 'legacy-chat');

  const payload = turnBody('legacy-chat', 'unused-turn');

  delete payload.turnId;

  const response = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload,
  });

  assert.equal(response.statusCode, 500);
  assert.match(response.json().message, /прав доступа/);
  assert.match(response.json().message, /EACCES/);
  assert.equal(response.json().message.includes('/private/path'), false);
  assert.equal(control.runs.length, 0);
});

test('неизвестная ошибка подготовки сохраняет причину и завершает ход', async (t) => {
  const control = controlledExecutor();

  control.executor.workToolPolicy = () => {
    throw new Error('Не удалось подготовить инструменты');
  };

  const { app, events } = await chatAppFixture(t, { executor: control.executor });
  const turnId = 'turn-preparation-unknown';

  await saveChat(app, 'unknown-chat');
  await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody('unknown-chat', turnId),
  });

  const failed = await finishedTurn(app, events, turnId, 'unknown-chat');

  assert.match(String(failed.reply), /подготовить инструменты/u);
  assert.equal(control.runs.length, 0);
});

test('системная ошибка уже запущенного исполнителя сохраняет шаги и завершается один раз', async (t) => {
  const control = controlledExecutor();

  control.executor.run = async (input) => {
    input.onStep({
      k: 'text',
      text: 'Проверяю файлы',
      at: Date.now(),
    });

    throw Object.assign(new Error('EROFS: read-only file system'), { code: 'EROFS' });
  };

  const { app, events } = await chatAppFixture(t, { executor: control.executor });
  const turnId = 'turn-executor-system-error';

  await saveChat(app, 'executor-chat');
  await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody('executor-chat', turnId),
  });

  const failed = await finishedTurn(app, events, turnId, 'executor-chat');

  assert.equal(failed.role, 'error');
  assert.match(failed.reply, /только для чтения/);
  assert.match(failed.reply, /EROFS/);
  assert.equal(failed.steps[0].text, 'Проверяю файлы');
  assert.equal(events.filter((entry) => entry.event === 'chat-done').length, 1);
  assert.deepEqual((await app.inject('/api/chat/active')).json().active, []);
});
