// Причина сбоя хода в серверном журнале. Смысл проверки: включённая диагностика
// добавляет к обычному chat.turn.end одну запись с исполнителем, моделью и исходным
// кодом ошибки; выключенная оставляет только обычный исход. Повторные попытки
// автопродолжения не должны превращать причину в несколько записей.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  chatAppFixture,
  controlledExecutor,
  saveChat,
  turnBody,
  waitFor,
} from './helpers/chat-turns.js';
import { captureOperationalEvents } from './helpers/operational-logs.js';

const OUTPUT_LIMIT = 'Модель достигла лимита токенов вывода.';

/**
 * Завершает принятый ход сбоем доставки так, как это делает Qwen: причина в ответе,
 * исходный код в turnFailure и сохранённая сессия, по которой окно предложит продолжить.
 */
async function finishWithOutputLimit(app, events, control, chatKey, turnId) {
  const expected = control.runs.length + 1;

  const accepted = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(chatKey, turnId, 'частная просьба человека'),
  });

  assert.equal(accepted.statusCode, 202, accepted.body);

  const run = (await control.waitForRuns(expected)).at(-1);

  run.release(OUTPUT_LIMIT, {
    deliveryFailure: true,
    turnFailure: { code: 'MAX_OUTPUT_TOKENS', message: OUTPUT_LIMIT },
    turnRecovery: { canContinue: false, madeProgress: true },
  });

  await waitFor(() => events.some((entry) => entry.event === 'chat-done'
    && entry.data.turnId === turnId), { what: 'конец хода со сбоем' });

  const { chat } = (await app.inject('/api/chat/store/chat/' + chatKey + '?window=1')).json();

  return chat.messages.find((entry) => entry.turnId === turnId && entry.role === 'error');
}

test('сбой хода пишет причину один раз и только при включённой диагностике', async (t) => {
  const control = controlledExecutor();
  let diagnostics = true;
  const { app, events } = await chatAppFixture(t, {
    executor: control.executor,
    prefs: { chatAutoContinue: false },
    diagnosticLogging: { enabled: () => diagnostics },
  });
  const logged = captureOperationalEvents(t, 'chat.turn.');

  await saveChat(app, 'failure-log-chat');

  const withDiagnostics = await finishWithOutputLimit(
    app, events, control, 'failure-log-chat', 'failure-log-on',
  );

  assert.equal(withDiagnostics.role, 'error');
  assert.match(withDiagnostics.text, /лимита токенов вывода/u);
  assert.equal(withDiagnostics.interruptedBy, 'delivery_failure');

  diagnostics = false;

  const withoutDiagnostics = await finishWithOutputLimit(
    app, events, control, 'failure-log-chat', 'failure-log-off',
  );

  assert.equal(withoutDiagnostics.role, 'error');
  assert.equal(withoutDiagnostics.interruptedBy, 'delivery_failure');

  const failures = logged.filter((entry) => entry.event === 'chat.turn.failure');
  const ends = logged.filter((entry) => entry.event === 'chat.turn.end');

  assert.equal(failures.length, 1, 'причина пишется один раз и только при диагностике');
  assert.equal(failures[0].provider, 'test-provider');
  assert.equal(failures[0].model, 'test-model');
  assert.equal(failures[0].code, 'MAX_OUTPUT_TOKENS');
  assert.equal(failures[0].startedAt, ends[0].startedAt);
  assert.doesNotMatch(JSON.stringify(failures), /частная просьба|failure-log-chat|лимита токенов/u);
  assert.deepEqual(ends.map((entry) => [entry.outcome, entry.provider]), [
    ['delivery_failed', 'test-provider'],
    ['delivery_failed', 'test-provider'],
  ]);
});

test('ошибка запуска исполнителя отдаёт свой код в журнал при диагностике', async (t) => {
  const control = controlledExecutor();

  control.executor.run = async () => {
    throw Object.assign(new Error('внутренний сбой исполнителя'), { code: 'PROVIDER_CRASH' });
  };

  const { app, events } = await chatAppFixture(t, {
    executor: control.executor,
    diagnosticLogging: { enabled: () => true },
  });
  const logged = captureOperationalEvents(t, 'chat.turn.');
  const turnId = 'failure-log-crash';

  await saveChat(app, 'crash-log-chat');

  const accepted = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody('crash-log-chat', turnId, 'проверь'),
  });

  assert.equal(accepted.statusCode, 202, accepted.body);

  await waitFor(() => events.some((entry) => entry.event === 'chat-done'
    && entry.data.turnId === turnId), { what: 'конец упавшего хода' });

  const { chat } = (await app.inject('/api/chat/store/chat/crash-log-chat?window=1')).json();
  const crashed = chat.messages.find((entry) => entry.turnId === turnId && entry.role === 'error');
  const failures = logged.filter((entry) => entry.event === 'chat.turn.failure');
  const ends = logged.filter((entry) => entry.event === 'chat.turn.end');

  assert.equal(crashed.role, 'error');
  assert.equal(failures.length, 1);
  assert.equal(failures[0].provider, 'test-provider');
  assert.equal(failures[0].model, 'test-model');
  assert.equal(failures[0].code, 'PROVIDER_CRASH');
  assert.equal(ends.length, 1);
  assert.equal(ends[0].outcome, 'failed');
});

test('причина сбоя остаётся одна после нескольких попыток автопродолжения', async (t) => {
  const control = controlledExecutor();

  control.executor.turnFailureRules = [{
    id: 'test.transport',
    kind: 'network',
    codes: ['TRANSPORT'],
  }];

  const { app, events } = await chatAppFixture(t, {
    executor: control.executor,
    autoContinueDelaysMs: { network: [1] },
    diagnosticLogging: { enabled: () => true },
  });
  const logged = captureOperationalEvents(t, 'chat.turn.');
  const turnId = 'failure-log-retry';

  await saveChat(app, 'retry-log-chat');

  const accepted = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody('retry-log-chat', turnId, 'повтори'),
  });

  assert.equal(accepted.statusCode, 202, accepted.body);

  const signal = {
    deliveryFailure: true,
    turnFailure: { code: 'TRANSPORT', message: 'оборвалась связь' },
    turnRecovery: { canContinue: true, madeProgress: false },
  };

  (await control.waitForRuns(1)).at(-1).release('оборвалась связь', signal);
  (await control.waitForRuns(2)).at(-1).release('оборвалась связь', signal);

  await waitFor(() => events.some((entry) => entry.event === 'chat-done'
    && entry.data.turnId === turnId), { what: 'конец хода после автопродолжения' });

  const failures = logged.filter((entry) => entry.event === 'chat.turn.failure');
  const ends = logged.filter((entry) => entry.event === 'chat.turn.end');

  assert.equal(control.runs.length, 2, 'автопродолжение действительно сделало вторую попытку');
  assert.equal(failures.length, 1, 'внутренние попытки не дают отдельной записи');
  assert.equal(failures[0].code, 'TRANSPORT');
  assert.equal(ends.length, 1);
  assert.equal(ends[0].outcome, 'delivery_failed');
});
