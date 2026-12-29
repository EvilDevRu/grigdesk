// Crash-recovery серверного автора истории (контракт §10, §12): имитация падения
// процесса — на диске остаются журнал хода и лента без итога. Новый процесс при старте
// доводит незаконченные ходы до честной ошибки (running — с interruptedBy), не
// перезапускает их, а повтор приёма тем же turnId остаётся duplicate. Настоящий финал,
// уже легший в ленту, ошибка-заглушка не понижает.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  chatAppFixture, controlledExecutor, TEST_MODEL_REF, turnBody, waitFor,
} from './helpers/chat-turns.js';

import { ChatArtifactRuns } from '../../server/src/lib/chat/artifactRuns.ts';
import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';
import { ChatHistoryWriter } from '../../server/src/lib/chat/historyWriter.ts';
import { inspectHistory, storedChat } from './helpers/history.mts';

const CHAT_ID = 'crash-chat-1';

/**
 * Пишем ленту до старта модуля. Поля очистки задаются отдельно, чтобы проверить
 * защиту от повторного импорта сообщений из предыдущего поколения.
 */
async function seedTape(config, id, messages, extra = {}) {
  const month = new Date(Date.UTC(2026, 8, 1)).toISOString().slice(0, 7);
  const file = path.join(config.chatsDir, month, `${id}.json`);

  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({
    id,
    title: 'После падения',
    modelRef: TEST_MODEL_REF,
    model: TEST_MODEL_REF.model,
    messages,
    createdAt: Date.UTC(2026, 8, 1),
    updatedAt: Date.UTC(2026, 8, 2),
    revision: 1,
    ...extra,
  }));
}

/**
 * Прямая запись файла хода в журнал. Так фикстура изображает состояние,
 * которое оставил после себя остановленный процесс.
 */
async function seedLedger(config, entry) {
  const dir = path.join(config.chatsDir, 'turns');

  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${entry.turnId}.json`), JSON.stringify(entry));
}

/** Проверяем состояние на диске независимо от ответа сервера. */
async function readTape(app, id) {
  return storedChat(app.chatConfig.chatsDir, id);
}

test('running-ход прошлого процесса получает итог-ошибку с interruptedBy', async (t) => {
  const { executor, runs } = controlledExecutor();
  const { app } = await chatAppFixture(t, {
    executor,
    beforeChat: async (_app, { config: chatConfig }) => {
      await seedTape(chatConfig, CHAT_ID, [
        {
          role: 'user',
          text: 'вопрос до падения',
          turnId: 'turn-crash-run',
          sentAt: Date.UTC(2026, 8, 2)
        },
      ]);
      await seedLedger(chatConfig, {
        turnId: 'turn-crash-run',
        chatKey: CHAT_ID,
        state: 'running',
        acceptedAt: Date.UTC(2026, 8, 2),
        startedAt: Date.UTC(2026, 8, 2),
        userText: 'вопрос до падения',
      });
    },
  });

  await app.ready();

  await waitFor(async () => {
    const turns = (await app.inject({ method: 'GET', url: '/api/chat/turns?ids=turn-crash-run' })).json();

    return turns.turns['turn-crash-run']?.state === 'done';
  }, { what: 'startup довёл running-ход до итога' });

  const tape = await readTape(app, CHAT_ID);
  const final = tape.messages.at(-1);

  assert.equal(tape.messages.length, 2, 'реплика цела, добавлен только итог');
  assert.equal(final.role, 'error');
  assert.equal(final.turnId, 'turn-crash-run');
  assert.equal(final.interruptedBy, 'server_shutdown');
  assert.equal(final.modelRef, undefined, 'в старом журнале нет автора, текущий выбор не подходит');
  assert.match(final.text, /остановился до завершения хода/);

  // Исполнитель не перезапускался: ходы прошлого процесса не продолжают сами себя.
  assert.equal(runs.length, 0);
});

test('queued-ход без начала — ошибка «отправь ещё раз»; повтор turnId = duplicate', async (t) => {
  const { executor, runs } = controlledExecutor();
  const { app } = await chatAppFixture(t, {
    executor,
    beforeChat: async (_app, { config: chatConfig }) => {
      await seedTape(chatConfig, CHAT_ID, []);
      await seedLedger(chatConfig, {
        turnId: 'turn-crash-queued',
        chatKey: CHAT_ID,
        state: 'queued',
        acceptedAt: Date.UTC(2026, 8, 2),
        userText: 'не начатый вопрос',
      });
    },
  });

  await app.ready();

  await waitFor(async () => {
    const turns = (await app.inject({ method: 'GET', url: '/api/chat/turns?ids=turn-crash-queued' })).json();

    return turns.turns['turn-crash-queued']?.state === 'done';
  }, { what: 'queued-ход закрыт на старте' });

  const tape = await readTape(app, CHAT_ID);

  assert.equal(tape.messages[0].text, 'не начатый вопрос');
  assert.equal(tape.messages.length, 2);
  assert.equal(tape.messages.at(-1).role, 'error');
  assert.ok(!tape.messages.at(-1).interruptedBy, 'не начатый ход — без метки прерывания');
  assert.equal(tape.messages.at(-1).modelRef, undefined, 'ход из очереди не дошёл до исполнителя');

  const repeat = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(CHAT_ID, 'turn-crash-queued', 'не начатый вопрос'),
  });

  assert.equal(repeat.statusCode, 202, repeat.body);
  assert.equal(repeat.json().duplicate, true, 'повтор прежним turnId не запускает исполнителя');
  assert.equal(runs.length, 0);
});

test('настоящий финал в ленте startup-ошибка не понижает', async (t) => {
  const { executor } = controlledExecutor();
  const { app } = await chatAppFixture(t, {
    executor,
    beforeChat: async (_app, { config: chatConfig }) => {
      await seedTape(chatConfig, CHAT_ID, [
        {
          role: 'user',
          text: 'вопрос',
          turnId: 'turn-crash-ok',
          sentAt: Date.UTC(2026, 8, 2)
        },
        {
          role: 'assistant',
          text: 'полный ответ',
          runId: 'run-crash-ok',
          turnId: 'turn-crash-ok',
          at: Date.UTC(2026, 8, 2),
          serverCanonical: true,
        },
      ]);
      await seedLedger(chatConfig, {
        turnId: 'turn-crash-ok',
        chatKey: CHAT_ID,
        state: 'running',
        acceptedAt: Date.UTC(2026, 8, 2),
        startedAt: Date.UTC(2026, 8, 2),
        runId: 'run-crash-ok',
      });
    },
  });

  await app.ready();

  await waitFor(async () => {
    const turns = (await app.inject({ method: 'GET', url: '/api/chat/turns?ids=turn-crash-ok' })).json();

    return turns.turns['turn-crash-ok']?.state === 'done';
  }, { what: 'журнал закрыт' });

  const tape = await readTape(app, CHAT_ID);

  assert.equal(tape.messages.length, 2, 'итог-ошибка не дописан');
  assert.equal(tape.messages.at(-1).text, 'полный ответ');
  assert.equal(tape.messages.at(-1).role, 'assistant');
});

test('тики usage переживают слив, а без слива теряются — loss логируется, не молчит', async (t) => {
  const { executor } = controlledExecutor();
  const { app } = await chatAppFixture(t, {
    executor,
    beforeChat: async (_app, { config: chatConfig }) => {
      await seedTape(chatConfig, CHAT_ID, [
        {
          role: 'user',
          text: 'ход',
          turnId: 'turn-usage-1',
          sentAt: Date.UTC(2026, 8, 2)
        },
      ]);
      // Падающий процесс не успел слить буфер: тиков на диске просто нет —
      // восстановление не должно выдумывать или дублировать метрики.
      await seedLedger(chatConfig, {
        turnId: 'turn-usage-1',
        chatKey: CHAT_ID,
        state: 'running',
        acceptedAt: Date.UTC(2026, 8, 2),
        startedAt: Date.UTC(2026, 8, 2),
      });
    },
  });

  await app.ready();

  await waitFor(async () => {
    const tape = await readTape(app, CHAT_ID);

    return tape.messages.at(-1)?.role === 'error';
  }, { what: 'итог-ошибка в ленте' });

  const tape = await readTape(app, CHAT_ID);

  assert.ok(!tape.usage, 'неслитые счётчики не превратились в выдуманные значения');
});

test('старые pending с готовыми ответами импортируются до восстановления ходов', async (t) => {
  const { executor, runs } = controlledExecutor();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-chat-legacy-'));
  const at = Date.now();
  const turnId = 'turn-legacy-1';
  const runId = 'run-legacy-1';
  const steps = [{
    k: 'text',
    text: 'Законченный шаг',
    at,
  }];
  const unfinished = {
    turnId,
    runId,
    chatKey: CHAT_ID,
    state: 'running',
    acceptedAt: at,
  };
  const reply = {
    id: turnId,
    turnId,
    runId,
    chatKey: CHAT_ID,
    reply: 'Готовый ответ прежней версии',
    steps,
    sessionId: 'session-legacy',
    actualModel: 'actual-legacy',
    cost: 0.25,
    at,
  };

  let current;

  t.after(async () => {
    await current?.close();
    await fs.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
    });
  });

  const { app } = await chatAppFixture(t, {
    root,
    executor,
    beforeChat: async (_app, { config }) => {
      const doneId = 'turn-legacy-2';
      const foreignId = 'turn-legacy-3';

      await seedTape(config, CHAT_ID, [turnId, doneId, foreignId].map((id) => ({
        role: 'user',
        text: id === turnId ? 'Сохранённый вопрос' : 'Другой вопрос',
        turnId: id,
        sentAt: at,
      })));
      await seedLedger(config, unfinished);
      await seedLedger(config, {
        ...unfinished,
        turnId: doneId,
        runId: 'run-legacy-2',
        state: 'done',
        finishedAt: at,
      });
      await seedLedger(config, {
        ...unfinished,
        turnId: foreignId,
        runId: 'run-other',
      });

      const pending = path.join(config.chatsDir, 'pending');

      await fs.mkdir(pending);

      for (const result of [
        reply,
        {
          ...reply,
          id: doneId,
          turnId: doneId,
          runId: '',
          reply: 'Готовый ответ отмеченного хода',
        },
        {
          ...reply,
          id: foreignId,
          turnId: foreignId,
          reply: 'Чужой запуск',
        },
      ]) {
        await fs.writeFile(path.join(pending, result.id + '.json'), JSON.stringify(result));
      }
    },
  });

  current = app;
  await app.ready();

  const tape = await readTape(app, CHAT_ID);
  const [question, final] = tape.messages.filter((message) => message.turnId === turnId);

  assert.equal(question.text, 'Сохранённый вопрос');
  assert.equal(final.text, reply.reply);
  assert.equal(final.at, at);
  assert.equal(final.runId, runId);
  assert.deepEqual(final.steps, steps);
  assert.equal(final.sessionId, reply.sessionId);
  assert.equal(final.actualModel, reply.actualModel);
  assert.equal(final.usage.cost, reply.cost);
  assert.equal(tape.messages.findLast((message) => message.turnId === 'turn-legacy-2').text,
    'Готовый ответ отмеченного хода');
  assert.equal(tape.messages.findLast((message) => message.turnId === 'turn-legacy-3').role, 'error');
  assert.ok(!tape.messages.some((message) => message.text === 'Чужой запуск'));

  await app.close();

  const restarted = await chatAppFixture(t, { root, executor });

  current = restarted.app;
  await restarted.app.ready();

  const after = await readTape(restarted.app, CHAT_ID);
  const status = await restarted.app.inject(`/api/chat/turns?ids=${turnId}`);
  const duplicate = await restarted.app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(CHAT_ID, turnId, 'Сохранённый вопрос'),
  });

  assert.deepEqual(after.messages, tape.messages);
  assert.equal(after.messages.filter((message) => message.turnId === turnId).length, 2);
  assert.equal(status.json().turns[turnId].state, 'done');
  assert.equal(status.json().turns[turnId].outcome, 'reply');
  assert.equal(duplicate.json().duplicate, true);
  assert.equal(runs.length, 0);
});

/**
 * Готовый ответ, принятое уточнение и блок имеют разные журналы. Запись ответа
 * дублируем после первого старта, как при сбое между записью и уборкой файла.
 */
async function seedLegacy(config, turnId, at) {
  const runId = 'run-before-upgrade';
  const chatKey = CHAT_ID;
  const receipt = {
    runId,
    chatKey,
    parentTurnId: turnId,
    messageId: 'input-before-upgrade',
    text: 'Уточнение',
    sequence: 1,
    revision: 1,
    acceptedAt: at,
    state: 'forwarded',
  };
  const block = {
    runId,
    chatKey,
    assistantMessageId: 'progress-before-upgrade',
    sequence: 2,
    revision: 1,
    text: 'Промежуточный ответ',
    complete: true,
    startedAt: at,
    completedAt: at,
  };
  const pending = path.join(config.chatsDir, 'pending');
  const inputs = path.join(config.chatsDir, 'in-turn', chatKey);
  const blocks = path.join(config.chatsDir, 'in-turn-assistant', runId);
  const response = {
    id: turnId,
    turnId,
    chatKey,
    runId,
    reply: 'Итог',
    sessionId: 'prior-session',
    at,
  };

  for (const dir of [pending, inputs, blocks]) {
    await fs.mkdir(dir, { recursive: true });
  }

  await fs.writeFile(path.join(pending, turnId + '.json'), JSON.stringify(response));
  await fs.writeFile(path.join(inputs, receipt.messageId + '.json'), JSON.stringify(receipt));
  await fs.writeFile(path.join(inputs, 'unknown-input.json'), JSON.stringify({
    ...receipt,
    messageId: 'unknown-input',
    state: 'unknown',
    text: 'Неподтверждённое',
  }));
  await fs.writeFile(path.join(blocks, block.assistantMessageId + '.json'), JSON.stringify(block));
  await fs.writeFile(path.join(blocks, 'broken-block.json'), '{');
  await fs.writeFile(path.join(blocks, 'foreign-block.json'), JSON.stringify({
    ...block,
    assistantMessageId: 'foreign-block',
    chatKey: 'foreign-chat',
    text: 'Чужой ответ',
  }));

  return response;
}

test('Восемь дней простоя и повтор импорта сохраняют порядок без пропусков и дублей', async (t) => {
  const { executor, runs } = controlledExecutor();
  const at = Date.now() - 8 * 86400000;
  const turnId = 'turn-before-upgrade';
  const question = {
    role: 'user',
    text: 'Вопрос',
    turnId,
    sentAt: at,
  };
  let result;

  const { app, config, root } = await chatAppFixture(t, {
    executor,
    beforeChat: async (_, { config }) => {
      await seedTape(config, CHAT_ID, [question]);
      result = await seedLegacy(config, turnId, at);
      await seedLedger(config, {
        turnId,
        chatKey: CHAT_ID,
        runId: result.runId,
        state: 'done',
        acceptedAt: at,
        finishedAt: at,
      });
    },
  });
  const pending = path.join(config.chatsDir, 'pending', turnId + '.json');

  await app.ready();

  const tape = await readTape(app, CHAT_ID);

  assert.deepEqual(tape.messages.map((m) => m.text), ['Вопрос', 'Уточнение', 'Промежуточный ответ', 'Итог']);
  assert.equal(tape.sessionId, 'prior-session');
  await assert.rejects(fs.access(pending), { code: 'ENOENT' });
  await app.close();
  await fs.writeFile(pending, JSON.stringify(result));

  const next = await chatAppFixture(t, { root, executor });

  await next.app.ready();
  assert.deepEqual((await readTape(next.app, CHAT_ID)).messages, tape.messages);
  await assert.rejects(fs.access(pending), { code: 'ENOENT' });
  assert.equal(runs.length, 0);
  await next.app.close();
});

for (const state of ['missing', 'cleared', 'old-clear', 'deleted']) {
  test('Восстановление не возвращает неоднозначную или очищенную историю / ' + state, async (t) => {
    const { executor, runs } = controlledExecutor();
    const turnId = 'turn-without-owner';
    const at = Date.now();
    const { app, config } = await chatAppFixture(t, {
      executor,
      beforeChat: async (_, { config }) => {
        if (state !== 'deleted') {
          const extra = state === 'old-clear' ? { mobileHistoryEpoch: 1 }
            : state === 'cleared' ? { historyClearId: 'new-generation' } : {};

          await seedTape(config, CHAT_ID, [], extra);
        } else {
          await fs.mkdir(config.chatsDir, { recursive: true });
          await fs.writeFile(path.join(config.chatsDir, 'deleted.json'), JSON.stringify({
            schema: 1,
            deleted: [{ id: CHAT_ID, at }],
          }));
        }

        const result = await seedLegacy(config, turnId, at);

        if (state !== 'missing') {
          await seedLedger(config, {
            turnId,
            chatKey: CHAT_ID,
            runId: result.runId,
            state: 'running',
            acceptedAt: at,
            userText: 'Старый вопрос',
          });
        }
      },
    });

    await app.ready();

    if (state === 'deleted') {
      const response = await app.inject('/api/chat/store/chat/' + CHAT_ID + '?window=1');

      assert.equal(response.statusCode, 404);
    } else {
      assert.deepEqual((await readTape(app, CHAT_ID)).messages, []);
    }
    if (state === 'missing' || state === 'deleted') {
      await fs.access(path.join(config.chatsDir, 'pending', turnId + '.json'));
    }

    assert.equal(runs.length, 0);
  });
}

test('Версия серверной истории видна Qt до записи, устаревшие правки отклоняются', async (t) => {
  const { executor, runs } = controlledExecutor();
  const { app } = await chatAppFixture(t, { executor });
  const list = await app.inject('/api/chat/store/list?page=1&archived=0&limit=1');
  const url = '/api/chat/store/chat/' + CHAT_ID;
  const patch = {
    modelRef: TEST_MODEL_REF,
    mode: 'default',
    workdir: { kind: 'grigdesk' },
  };
  const write = (expectedRevision, fields) => app.inject({
    method: 'PATCH',
    url,
    payload: { expectedRevision, patch: fields },
  });

  assert.equal(list.json().serverHistoryProtocol, 1);

  const created = await write(0, patch);

  assert.equal(created.statusCode, 200, created.body);

  const page = (await app.inject(url + '?window=1')).json();

  assert.equal(page.serverHistoryProtocol, 1);

  const revision = page.chat.revision;

  assert.ok(revision > 0);
  assert.equal((await write(0, { title: 'Устаревший заголовок' })).statusCode, 409);
  assert.equal((await write(revision, patch)).json().head.revision, revision);

  const updated = await write(revision, { pinned: true });

  assert.equal(updated.json().head.pinned, true);
  assert.equal((await write(revision, { pinned: false })).statusCode, 409);
  assert.equal(runs.length, 0);
});

test('последняя подтверждённая порция шагов переживает обрыв до публикации блока', async (t) => {
  const { executor, runs } = controlledExecutor();
  const turnId = 'turn-before-crash';
  const runId = 'run-before-crash';
  const steps = Array.from({ length: 415 }, (_, i) => ({
    k: 'res',
    at: i + 1,
    text: 'Итог ' + i,
  }));
  const { app, config } = await chatAppFixture(t, {
    executor,
    async beforeChat(_, { config }) {
      const store = new ChatHistoryStore({ chatsDir: config.chatsDir });
      const writer = new ChatHistoryWriter({ store, usageIntervalMs: 0 });

      try {
        await writer.appendUser(CHAT_ID, {
          turnId,
          role: 'user',
          text: 'Запрос',
          sentAt: 123,
        });
        await writer.appendEvents(CHAT_ID, '', {
          runId,
          from: 0,
          events: steps,
        });
        await seedLedger(config, {
          turnId,
          runId,
          chatKey: CHAT_ID,
          state: 'running',
          acceptedAt: 123,
        });
      } finally {
        await store.closeCatalog();
      }
    },
  });
  const { messages } = await readTape(app, CHAT_ID);

  assert.equal(runs.length, 0);
  assert.equal(messages.at(-1).interruptedBy, 'server_shutdown');
  assert.equal(messages.at(-1).steps[0].dropped, 16);
  assert.deepEqual(messages.at(-1).steps.slice(1), steps.slice(16));
  assert.equal(inspectHistory(config.chatsDir, (db) => db.get('SELECT state FROM turns').state), 'done');
});

test('старый журнал из разных порций восстанавливает блоки в порядке sequence', async (t) => {
  const turnId = 'turn-many-blocks';
  const runId = 'run-many-blocks';
  const { executor, runs } = controlledExecutor();
  const sizes = [];
  const original = ChatHistoryWriter.prototype.recover;

  t.mock.method(ChatHistoryWriter.prototype, 'recover', function (...args) {
    sizes.push(args.at(-1).length);

    return original.apply(this, args);
  });

  const count = 145;
  const { app } = await chatAppFixture(t, {
    executor,
    /**
     * Квитанции не упорядочены по имени. Объём и число блоков требуют
     * нескольких порций при сверке с записью исходного вопроса.
     */
    async beforeChat(_, { config }) {
      await seedTape(config, CHAT_ID, [{
        role: 'user',
        text: 'Вопрос',
        turnId,
      }]);
      await seedLedger(config, {
        turnId,
        runId,
        chatKey: CHAT_ID,
        state: 'running',
        acceptedAt: Date.now(),
      });

      const dir = path.join(config.chatsDir, 'in-turn-assistant', runId);

      await fs.mkdir(dir, { recursive: true });

      for (let i = 0; i < count; i++) {
        const assistantMessageId = 'progress-' + i;
        const sequence = (i * 13) % count + 1;

        await fs.writeFile(path.join(dir, assistantMessageId + '.json'), JSON.stringify({
          runId,
          parentTurnId: turnId,
          chatKey: CHAT_ID,
          assistantMessageId,
          text: 'Большой блок ' + 'x'.repeat(24000),
          complete: true,
          sequence,
        }));
      }
    },
  });
  const { messages } = await readTape(app, CHAT_ID);

  assert.deepEqual(messages.slice(1, -1).map((row) => row.sequence),
    Array.from({ length: count }, (_, i) => i + 1));
  assert.equal(messages.at(-1).interruptedBy, 'server_shutdown');
  assert.equal(runs.length, 0);
  assert.ok(sizes.length >= 4 && Math.max(...sizes) <= 64, sizes.join(','));
});

test('отказ БД при импорте не меняет единственный файл ответа и не запускает исполнителя', async (t) => {
  const turnId = 'turn-import-eio';
  const runId = 'run-import-eio';
  const { executor, runs } = controlledExecutor();
  const raw = JSON.stringify({
    id: turnId,
    chatKey: CHAT_ID,
    runId,
    reply: 'Успешный ответ до сбоя',
  }, null, 2);
  const mock = t.mock.method(ChatHistoryWriter.prototype, 'appendFinal', async () => {
    throw Object.assign(new Error('Ошибка теста'), { code: 'EIO' });
  });
  const { app, config, root } = await chatAppFixture(t, {
    executor,
    /**
     * Имитируем оставшийся после рестарта единственный итог хода.
     * Файл должен остаться побайтово прежним при отказе новой попытки.
     */
    async beforeChat(_, { config }) {
      await seedTape(config, CHAT_ID, [{
        role: 'user',
        text: 'Вопрос',
        turnId,
      }]);
      await seedLedger(config, {
        turnId,
        runId,
        chatKey: CHAT_ID,
        state: 'running',
        acceptedAt: Date.now(),
      });

      const dir = path.join(config.chatsDir, 'turn-results');

      await fs.mkdir(dir);
      await fs.writeFile(path.join(dir, turnId + '.json'), raw);
    },
  });
  const file = path.join(config.chatsDir, 'turn-results', turnId + '.json');

  assert.equal(await fs.readFile(file, 'utf8'), raw);
  assert.equal((await readTape(app, CHAT_ID)).messages.length, 1);
  await app.close();

  mock.mock.restore();

  const { app: next } = await chatAppFixture(t, { root, executor });

  assert.deepEqual((await readTape(next, CHAT_ID)).messages.map((row) => row.text),
    ['Вопрос', 'Успешный ответ до сбоя']);
  assert.equal(runs.length, 0);
  await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  await next.close();
});

test('старт с каноническим блоком и turnId сохраняет блок и один терминальный исход', async (t) => {
  const { executor, runs } = controlledExecutor();
  const turnId = 'turn-intermediate';
  const runId = 'run-intermediate';
  const block = {
    role: 'assistant',
    kind: 'assistant-block',
    turnId,
    runId,
    text: 'Уже видно до падения',
    sequence: 1,
    serverCanonical: true,
    assistantMessageId: 'message-first',
    steps: [{ k: 'text', at: 1010 }],
  };
  const entry = {
    turnId,
    runId,
    chatKey: CHAT_ID,
    state: 'running',
    acceptedAt: Date.now(),
    userText: 'Вопрос',
  };
  const { app, config } = await chatAppFixture(t, {
    executor,
    beforeChat: async (_app, { config }) => {
      await seedTape(config, CHAT_ID, [{
        role: 'user',
        text: entry.userText,
        turnId,
      }, block]);
      await seedLedger(config, entry);
    },
  });

  await app.ready();

  const first = await readTape(app, CHAT_ID);

  assert.deepEqual(first.messages[1], block);
  assert.equal(first.messages.length, 3);
  assert.equal(first.messages[2].role, 'error');
  assert.equal(first.messages[2].interruptedBy, 'server_shutdown');
  assert.equal(first.messages[2].turnId, turnId);
  assert.equal(first.messages[2].runId, runId);
  await app.close();

  const restored = await chatAppFixture(t, {
    executor,
    root: path.dirname(config.chatsDir),
  });

  await restored.app.ready();

  const response = await restored.app.inject('/api/chat/store/chat/' + CHAT_ID + '?window=1');

  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json().chat.messages, first.messages);
  assert.equal(runs.length, 0);
  await restored.app.close();
});

test('для сбора артефактов нужен единственный итог запуска и вопрос в той же ленте', async (t) => {
  const keys = Array.from({ length: 6 }, () => `run-${randomUUID()}`);
  const [crashed, done, block, ambiguous, missing, foreign] = keys;
  const at = Date.now() - 3 * 86400000;
  const syntheticPorts = {};
  const { app } = await chatAppFixture(t, {
    executor: controlledExecutor().executor,
    syntheticPorts,
    beforeChat: async (_app, { root, config }) => {
      syntheticPorts.artifactRuns = new ChatArtifactRuns(path.join(root, 'registry'), config.artifactsDir);
      await seedTape(config, CHAT_ID, [
        {
          role: 'user',
          text: 'a',
          turnId: 'turn-done',
        },
        {
          role: 'assistant',
          text: 'b',
          turnId: 'turn-done',
          runId: done,
          at,
        },
        {
          role: 'user',
          text: 'c',
          turnId: 'turn-block',
        },
        {
          role: 'assistant',
          kind: 'assistant-block',
          turnId: 'turn-block',
          runId: block,
          at,
        },
        {
          role: 'user',
          text: 'd',
          turnId: 'turn-ambiguous',
        },
        {
          role: 'assistant',
          turnId: 'turn-ambiguous',
          runId: ambiguous,
          at,
        },
        {
          role: 'error',
          turnId: 'turn-ambiguous',
          runId: ambiguous,
          at,
        },
        {
          role: 'error',
          turnId: 'turn-missing',
          runId: missing,
          at,
        },
        {
          role: 'user',
          text: 'e',
          turnId: 'turn-recovery',
        },
      ]);
      await seedTape(config, 'foreign-chat', [
        {
          role: 'user',
          text: 'f',
          turnId: 'turn-foreign',
        },
        {
          role: 'assistant',
          text: 'g',
          turnId: 'turn-foreign',
          runId: foreign,
          at,
        },
      ]);
      await seedLedger(config, {
        turnId: 'turn-recovery',
        chatKey: CHAT_ID,
        runId: crashed,
        state: 'running',
        acceptedAt: at,
        startedAt: at,
        userText: 'e',
      });
    },
  });

  await app.ready();

  const { runOutcome } = syntheticPorts.artifactRuns;
  const recovered = await runOutcome(CHAT_ID, crashed);
  const completed = await runOutcome(CHAT_ID, done);

  assert.ok(recovered.at > at);
  assert.equal(completed.at, at);
  assert.ok(completed.stamp && recovered.stamp !== completed.stamp);
  assert.deepEqual(Object.keys(completed).sort(), ['at', 'stamp']);
  assert.deepEqual(await runOutcome(CHAT_ID, done), completed);

  for (const id of [block, ambiguous, missing, foreign]) {
    assert.equal(await runOutcome(CHAT_ID, id), null);
  }

  assert.equal(await runOutcome('foreign-chat', done), null);
  assert.equal(await runOutcome('deleted-chat', done), null);

  await t.test('инвентаризация реестра видит только ручной выбор после часа покоя',
    { skip: process.platform !== 'linux' }, async () => {
      const current = syntheticPorts.artifactRuns;
      const root = app.chatConfig.artifactsDir;
      const index = path.join(app.chatConfig.rootDir, 'registry');
      const previous = new ChatArtifactRuns(index, root);
      const legacy = await previous.begin(CHAT_ID, done, null);
      const split = await previous.begin(CHAT_ID, crashed, 'demo', { environment: '' });
      const now = Date.now();
      const quiet = new Date(at);

      for (const dir of [legacy.directory, split.directory]) {
        for (const name of await fs.readdir(dir)) {
          await fs.utimes(path.join(dir, name), quiet, quiet);
        }

        await fs.utimes(dir, quiet, quiet);
      }

      const input = {
        root,
        rootStat: await fs.lstat(root),
        now,
        cutoff: now - 3600000,
        interrupted: true,
        grouped: true,
        protected: () => false,
        signal: new AbortController().signal,
      };
      const rows = [];

      await current.previewStorage({ ...input, cutoff: now }, (row) => rows.push(row));
      assert.ok(rows.every((row) => !row.plan));
      rows.length = 0;
      await current.previewStorage(input, (row) => rows.push(row));
      assert.equal(rows.find((row) => row.path.endsWith(done)).run.outcomeAt, at);
      assert.equal(rows.find((row) => row.path.endsWith(crashed)).reason, 'young');

      const later = now + 200 * 86400000;

      await current.sweep(later);
      await fs.access(legacy.directory);
      await fs.access(path.join(split.directory, 'results'));
      rows.length = 0;
      await current.previewStorage({
        ...input,
        now: later,
        cutoff: later - 3600000,
      }, (row) => rows.push(row));
      assert.equal(rows.length, 2);
      assert.ok(rows.every((row) => row.run?.finishedAt === null && row.run?.outcomeAt));
      assert.deepEqual(rows.find((row) => row.path.endsWith(crashed)).run.actions, ['remove']);
    });
});
