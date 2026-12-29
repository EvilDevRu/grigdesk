import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type {
  HistoryCommands, HistoryOperation, WriteRequest,
} from '../../server/src/lib/chat/storage/contract.ts';
import type { FastifyInstance } from 'fastify';

import { HistoryClient, uncertainWrite } from '../../server/src/lib/chat/storage/client.ts';
import { ChatTurnLedger } from '../../server/src/lib/chat/turnLedger.ts';
import { chatAppFixture, controlledExecutor, saveChat, turnBody, waitFor } from './helpers/chat-turns.js';
import { storedChat } from './helpers/history.mts';

const key = 'admission';
const turnId = 'turn-lost-ack';
const input = turnBody(key, turnId, 'Уникальный вопрос');
const post = (app: FastifyInstance, payload = input) => app.inject({
  method: 'POST',
  url: '/api/chat',
  payload,
});

/**
 * Останавливаем именно worker живого приложения. В варианте после записи
 * исходный ответ теряется до доставки коду приёма хода.
 */
function interrupt(t: TestContext, committed: boolean, blockCheck = false) {
  const call = HistoryClient.prototype.call;
  let once = false;

  return t.mock.method(HistoryClient.prototype, 'call', async function <K extends HistoryOperation>(
    this: HistoryClient, op: K, data: HistoryCommands[K][0],
  ) {
    if (blockCheck && op === 'admission') {
      throw uncertainWrite();
    }
    if (!once && op === 'write' && (data as WriteRequest).change.type === 'user') {
      once = true;

      if (committed) {
        await call.call(this, op, data);
      }

      await this['channel'].worker.terminate();

      throw uncertainWrite();
    }

    return call.call(this, op, data) as Promise<HistoryCommands[K][1]>;
  });
}

for (const committed of [false, true]) {
  test(`обрыв worker при POST, запись вопроса подтверждена SQLite = ${committed}`, async (t) => {
    const { runs, waitForRuns, executor } = controlledExecutor();
    const { root, app, events, config } = await chatAppFixture(t, { executor });

    await saveChat(app, key);
    interrupt(t, committed);

    const ack = await post(app);

    if (committed) {
      assert.equal(ack.statusCode, 202, ack.body);
    } else {
      assert.equal(ack.statusCode, 503, ack.body);
      assert.equal(runs.length, 0);
      assert.deepEqual(storedChat(config.chatsDir, key)!.messages, []);
      assert.equal((await post(app)).statusCode, 202);
    }

    const [run] = await waitForRuns(1);

    run.release('Подтверждённый ответ');
    await waitFor(() => events.some((event) => event.event === 'chat-done'));
    assert.equal((await post(app)).json().duplicate, true);
    assert.equal(runs.length, 1);

    const file = path.join(config.chatsDir, 'turns', turnId + '.json');
    const status = JSON.parse(await fs.readFile(file, 'utf8'));

    assert.equal(status.state, 'done');
    assert.equal(status.reservation, undefined);
    assert.equal(status.userText, undefined);
    assert.equal(status.workspace, undefined);
    await app.close();

    const next = await chatAppFixture(t, { root, executor });

    assert.equal((await post(next.app)).json().duplicate, true);
    assert.equal((await post(next.app, turnBody('foreign', turnId))).statusCode, 409);
    assert.equal(runs.length, 1);
    assert.deepEqual(storedChat(config.chatsDir, key)!.messages.map((m) => m.text),
      [input.message, 'Подтверждённый ответ']);
    await next.app.close();
  });
}

for (const committed of [false, true]) {
  test(`резерв переживает ошибку сверки, при старте наличие вопроса = ${committed}`, async (t) => {
    const { executor, runs } = controlledExecutor();
    const { root, app, config } = await chatAppFixture(t, { executor });
    const file = path.join(config.chatsDir, 'turns', turnId + '.json');

    await saveChat(app, key);

    const fault = interrupt(t, committed, true);

    assert.equal((await post(app)).statusCode, 503);
    assert.equal((await post(app)).statusCode, 503);
    assert.equal((await post(app, turnBody('foreign', turnId))).statusCode, 409);
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).reservation, true);
    assert.equal(runs.length, 0);
    fault.mock.restore();
    await app.close();

    const next = await chatAppFixture(t, { root, executor });

    await next.app.ready();

    const rows = storedChat(config.chatsDir, key)!.messages;

    if (committed) {
      assert.deepEqual(rows.map((m) => m.role), ['user', 'error']);
      assert.equal((await post(next.app)).json().duplicate, true);
    } else {
      assert.deepEqual(rows, []);
      await assert.rejects(fs.stat(file), { code: 'ENOENT' });
    }

    assert.equal(runs.length, 0);
    await next.app.close();
  });
}

test('повтор после истечения записи готового хода не создаёт новый запуск', async (t) => {
  const { executor, runs, waitForRuns } = controlledExecutor();
  const { root, app, config, events } = await chatAppFixture(t, { executor });

  await saveChat(app, key);
  assert.equal((await post(app)).statusCode, 202);

  const [run] = await waitForRuns(1);

  run.release();
  await waitFor(() => events.some((event) => event.event === 'chat-done'));
  await app.close();

  const dir = path.join(config.chatsDir, 'turns');
  const ledger = new ChatTurnLedger({ dir, now: () => Date.now() + 8 * 86400e3 });

  await ledger.prune();
  assert.deepEqual(await fs.readdir(dir), []);

  const next = await chatAppFixture(t, { root, executor });

  assert.equal((await post(next.app)).json().duplicate, true);
  assert.equal((await post(next.app, turnBody('foreign', turnId))).statusCode, 409);
  assert.equal(runs.length, 1);
  await next.app.close();
});

test('второй экземпляр Fastify не запускает восстановление поверх работающего хода', async (t) => {
  const { executor, runs, waitForRuns } = controlledExecutor();
  const { root, app, config, events } = await chatAppFixture(t, { executor });

  await saveChat(app, key);
  assert.equal((await post(app)).statusCode, 202);

  const [run] = await waitForRuns(1);
  const file = path.join(config.chatsDir, 'turns', turnId + '.json');
  const before = await fs.readFile(file);

  await assert.rejects(chatAppFixture(t, { root, executor }), { code: 'history_busy' });
  assert.deepEqual(await fs.readFile(file), before);
  assert.deepEqual(storedChat(config.chatsDir, key)!.messages.map((m) => m.role), ['user']);

  run.release();
  await waitFor(() => events.some((event) => event.event === 'chat-done'));
  assert.equal(runs.length, 1);
});

test('повреждённую запись или резерв без текста нельзя незаметно освободить', async (t) => {
  const { config, app } = await chatAppFixture(t);
  const dir = path.join(config.chatsDir, 'turns');
  const entry = {
    turnId,
    chatKey: key,
    acceptedAt: Date.now(),
    state: 'queued' as const,
  };
  const pathToFile = path.join(dir, turnId + '.json');
  const ledger = new ChatTurnLedger({ dir, checks: async () => 'absent' });

  await app.close();
  await fs.mkdir(dir, { recursive: true });

  for (const raw of ['{', JSON.stringify({ ...entry, reservation: true })]) {
    await fs.writeFile(pathToFile, raw);

    const reader = new ChatTurnLedger({ dir, checks: async () => 'absent' });

    await reader.load();
    await assert.rejects(ledger.put(entry), { code: 'history_receipt_conflict' });
    assert.equal(await fs.readFile(pathToFile, 'utf8'), raw);
  }
});

for (const complete of [false, true]) {
  test(`старая реплика без подтверждения автора, итог = ${complete} не запускает исполнителя`, async (t) => {
    const { runs, executor } = controlledExecutor();
    const { config, app } = await chatAppFixture(t, { executor });
    const messages = [
      {
        role: 'user',
        text: 'Другой старый текст',
        turnId,
        sentAt: 123,
      },
      ...(complete ? [{
        role: 'assistant',
        text: 'Уже ответил',
        turnId,
        at: 124,
      }] : []),
    ];

    await saveChat(app, key, { messages });
    await saveChat(app, 'foreign');

    const response = await post(app);

    assert.equal(response.statusCode, complete ? 202 : 409, response.body);

    if (complete) {
      assert.equal(response.json().duplicate, true);
    } else {
      assert.equal(response.json().error, 'turn_conflict');
    }

    assert.equal((await post(app, turnBody('foreign', turnId))).statusCode, 409);
    assert.equal(runs.length, 0);
    assert.deepEqual(storedChat(config.chatsDir, key)!.messages, messages);
    await assert.rejects(fs.stat(path.join(config.chatsDir, 'turns', turnId + '.json')), { code: 'ENOENT' });
  });
}

test('несовпадающие владельцы вопроса и итога не доказывают приём ни одному чату', async (t) => {
  const { runs, executor } = controlledExecutor();
  const { app } = await chatAppFixture(t, { executor });

  await saveChat(app, key, {
    messages: [{
      role: 'user',
      turnId,
      text: input.message,
      sentAt: 321,
      serverCanonical: true,
    }],
  });
  await saveChat(app, 'foreign', {
    messages: [{
      role: 'assistant',
      turnId,
      text: 'Другой ответ',
      at: 1234,
    }],
  });

  assert.equal((await post(app)).statusCode, 409);
  assert.equal((await post(app, turnBody('foreign', turnId))).statusCode, 409);
  assert.equal(runs.length, 0);
});

test('идентификатор из допустимого алфавита не теряется в JSON статусов', async (t) => {
  const { app } = await chatAppFixture(t);
  const response = await app.inject('/api/chat/turns?ids=__proto__');

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { turns: { ['__proto__']: null } });
});

for (const committed of [false, true]) {
  test(`подтверждение старого sending сохраняет позицию и время при обрыве, COMMIT = ${committed}`,
    async (t) => {
      const { runs, waitForRuns, executor } = controlledExecutor();
      const { root, app, events, config } = await chatAppFixture(t, { executor });
      const question = {
        role: 'user',
        text: input.message,
        turnId,
        delivery: 'sending',
        sentAt: 1234,
        custom: 'сохранить',
        outbox: { text: input.message },
      };
      const messages = [question, { role: 'note', text: 'Поздняя заметка' }];

      await saveChat(app, key, { messages });
      assert.equal((await post(app, turnBody('foreign', turnId))).statusCode, 409);

      const mismatch = await post(app, turnBody(key, turnId, 'Другой текст'));

      assert.equal(mismatch.statusCode, 409);
      assert.equal(mismatch.json().error, 'turn_conflict');
      assert.deepEqual(storedChat(config.chatsDir, key)!.messages, messages);
      assert.equal(runs.length, 0);
      interrupt(t, committed);

      const first = await post(app);

      if (!committed) {
        assert.equal(first.statusCode, 503);
        assert.equal(runs.length, 0);
        assert.deepEqual(storedChat(config.chatsDir, key)!.messages, messages);
        assert.equal((await post(app)).statusCode, 202);
      } else {
        assert.equal(first.statusCode, 202);
      }

      const [run] = await waitForRuns(1);

      run.release('Выполнено один раз');
      await waitFor(() => events.some((item) => item.event === 'chat-done'));

      const rows = storedChat(config.chatsDir, key)!.messages;

      assert.equal(rows.length, 3);
      assert.deepEqual(rows[1], messages[1]);
      assert.deepEqual(rows[0], {
        role: 'user',
        text: input.message,
        turnId,
        sentAt: 1234,
        custom: 'сохранить',
        serverCanonical: true,
      });
      await app.close();
      await fs.unlink(path.join(config.chatsDir, 'turns', turnId + '.json'));

      const next = await chatAppFixture(t, { root, executor });

      assert.equal((await post(next.app)).json().duplicate, true);
      assert.equal(runs.length, 1);
    });
}

test('повтор старого sending без исходного вложения оставляет резерв человека в ленте', async (t) => {
  const { runs, executor } = controlledExecutor();
  const { app, config } = await chatAppFixture(t, { executor });
  const messages = [{
    role: 'user',
    text: input.message,
    turnId,
    sentAt: 22,
    delivery: 'sending',
    attachments: [{ file: 'existing.pdf', name: 'Файл' }],
  }];

  await saveChat(app, key, { messages });
  assert.equal((await post(app)).statusCode, 409);
  assert.deepEqual(storedChat(config.chatsDir, key)!.messages, messages);
  assert.equal(runs.length, 0);
});

test('закрытие владельца сбрасывает шаги и исключает поздний итог из прежнего процесса', async (t) => {
  const { executor, waitForRuns } = controlledExecutor();
  const { app, root, config } = await chatAppFixture(t, { executor });

  await saveChat(app, key);
  assert.equal((await post(app)).statusCode, 202);

  const [run] = await waitForRuns(1);

  run.options.onStep({
    k: 'text',
    text: 'Последняя порция',
    at: 2,
  });

  // Fastify закрыт без штатного слива. Ход остаётся running до регистрации
  // следующего владельца. Старый таймер срабатывал уже после его запуска.
  await app.close();
  run.options.onStep({
    k: 'text',
    text: 'Запоздалая порция',
    at: 3,
  });
  run.release('Поздний ответ');
  await new Promise((resolve) => setTimeout(resolve, 300));

  const fallback = path.join(config.chatsDir, 'turn-results', turnId + '.json');

  await assert.rejects(fs.stat(fallback), { code: 'ENOENT' });

  const next = await chatAppFixture(t, { root, executor });
  const messages = storedChat(config.chatsDir, key)!.messages;

  assert.equal(messages.length, 2);
  assert.equal(messages[1]?.interruptedBy, 'server_shutdown');

  const steps = messages[1]?.steps;

  assert.ok(Array.isArray(steps));
  assert.deepEqual(steps.map((row) => row.text), ['работаю', 'Последняя порция']);
  await next.app.close();
});

test('длинный sending подтверждается по последней части после потери ACK и сохраняет текст', async (t) => {
  const { runs, waitForRuns, executor } = controlledExecutor();
  const text = 'a'.repeat(300000) + '\n🙂 точный конец';
  const ask = turnBody(key, turnId, text);
  const question = {
    role: 'user',
    text,
    turnId,
    sentAt: 1234,
    custom: 'оставить',
  };
  const chat = {
    id: key,
    modelRef: ask.modelRef,
    schema: 2,
    surface: 'chats',
    createdAt: Date.UTC(2026, 8, 1),
    messages: [
      {
        ...question,
        delivery: 'sending',
        outbox: { text },
      },
      { role: 'note', text: 'Позже' },
    ],
  };
  const { app, events, config } = await chatAppFixture(t, {
    executor,
    async beforeChat(_app, { config }) {
      const month = path.join(config.chatsDir, '2026-09');

      await fs.mkdir(month, { recursive: true });
      await fs.writeFile(path.join(month, key + '.json'), JSON.stringify(chat));
    },
  });
  const url = '/api/chat/store/chat/' + key;

  assert.equal((await post(app, { ...ask, message: text.slice(0, -1) + '!' })).statusCode, 409);
  assert.equal(runs.length, 0);
  assert.equal((await app.inject({ url })).json().chat.messages[0].text === text, true);
  interrupt(t, true);

  const first = await post(app, ask);

  assert.equal(first.statusCode, 202, first.body);

  const [run] = await waitForRuns(1);

  run.release('Один ответ');
  await waitFor(() => events.some((item) => item.event === 'chat-done'));
  assert.equal((await post(app, ask)).json().duplicate, true);
  assert.equal(runs.length, 1);

  const rows = (await app.inject({ url })).json().chat.messages;

  assert.equal(rows.length, 3);
  assert.equal(rows[0].text === text, true);
  assert.deepEqual(rows[0], { ...question, serverCanonical: true });
  assert.deepEqual(rows[1], chat.messages[1]);
  await app.close();

  const client = await HistoryClient.open(config.chatsDir);

  try {
    assert.deepEqual(await client.call('verify', undefined), { chats: 1, messages: 3 });
  } finally {
    await client.close();
  }
});
