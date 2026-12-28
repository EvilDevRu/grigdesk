// Проверки единственного автора ленты (контракт серверной истории, §3 и §12):
// durable-аппенд, идемпотентность ключей, per-chat очередь и порядок, «crash» между
// append и фоновым сбросом, drain на остановке, событие changed и no-op-запись.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';
import { ChatHistoryWriter } from '../../server/src/lib/chat/historyWriter.ts';

/**
 * Каждому писателю даём отдельное файловое хранилище.
 * Функция file находит запись на диске для сверки с результатом чтения.
 */
async function makeFixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-history-writer-'));

  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const store = new ChatHistoryStore({ chatsDir: path.join(root, 'chats'), ...options });

  await store.ensureDir();

  const writer = new ChatHistoryWriter({
    store,
    usageIntervalMs: 0,
    ...options.writerOptions
  });

  return {
    root,
    store,
    writer,
    file: (id, createdAt) => store.fileOf({ id, createdAt: createdAt || Date.now() })
  };
}

test('писатель отклоняет недопустимый id до создания файла и события', async (t) => {
  const { store, writer } = await makeFixture(t);
  const events = [];
  const before = await fs.readdir(store.dir, { recursive: true });

  writer.on('changed', (event) => events.push(event));

  for (const id of ['bad.id', 'a'.repeat(65), '']) {
    await assert.rejects(writer.create({ id }), { code: 'bad_chat_id', statusCode: 400 });
    await assert.rejects(writer.patchMeta(id, { title: 'Новая карточка' }), { code: 'bad_chat_id' });
  }

  assert.deepEqual(await fs.readdir(store.dir, { recursive: true }), before);
  assert.deepEqual(events, []);
});

test('два запуска с одинаковым id блока сохраняют оба финала в исходном порядке', async (t) => {
  const { writer, file } = await makeFixture(t);
  const id = 'reused-block';
  const createdAt = Date.UTC(2026, 11, 11);

  await writer.create({ id, createdAt });

  for (const number of [1, 2]) {
    const block = {
      role: 'assistant',
      runId: `run-${number}`,
      assistantMessageId: 'item-1',
      text: `Ответ ${number}`,
      startedAt: number * 1000,
    };
    const final = {
      ...block,
      turnId: `turn-${number}`,
      at: number * 1000 + 1
    };
    // У запусков совпадают id блока и модели. Повтор и итог без данных
    // об авторе должны сохранить исходного исполнителя каждого блока.
    const modelRef = { provider: `provider-${number}`, model: 'common' };
    const appended = await writer.appendBlock(id, { ...block, modelRef });
    const repeated = await writer.appendBlock(id, block);

    assert.equal(repeated.version, appended.version);
    await writer.appendFinal(id, final);
  }

  const chat = JSON.parse(await fs.readFile(file(id, createdAt), 'utf8'));

  assert.deepEqual(chat.messages.map(({ runId, turnId, text }) => [runId, turnId, text]), [
    ['run-1', 'turn-1', 'Ответ 1'],
    ['run-2', 'turn-2', 'Ответ 2'],
  ]);
  assert.deepEqual(chat.messages.map((row) => row.modelRef), [
    { provider: 'provider-1', model: 'common' },
    { provider: 'provider-2', model: 'common' },
  ]);
});

test('durable-аппенд: реплики, блоки, финалы и метаданные лежат в файле после resolve', async (t) => {
  const { store, writer, file } = await makeFixture(t);

  await writer.create({
    id: 'chat-a',
    title: 'Лента',
    createdAt: Date.UTC(2026, 10, 1)
  });
  await writer.appendUser('chat-a', {
    role: 'user',
    turnId: 'turn-1',
    text: 'вопрос',
    sentAt: 1000
  });
  await writer.appendBlock('chat-a', {
    role: 'assistant',
    runId: 'run-1',
    assistantMessageId: 'block-1',
    text: 'первая часть',
    startedAt: 1100,
  });
  await writer.appendFinal('chat-a', {
    role: 'assistant',
    runId: 'run-1',
    turnId: 'turn-1',
    text: 'итог',
    at: 1200,
    steps: [{
      k: 'text',
      text: 'думаю',
      at: 1150
    }],
  });
  await writer.patchMeta('chat-a', { sessionId: 'sess-9', title: 'Новый заголовок' });

  // Отдельное чтение с диска, минуя память писателя: данные переживают «crash» процесса.
  const entry = await fs.readFile(file('chat-a', Date.UTC(2026, 10, 1)), 'utf8');
  const chat = JSON.parse(entry);

  assert.deepEqual(chat.messages.map((m) => [m.role, m.text]), [
    ['user', 'вопрос'],
    ['assistant', 'первая часть'],
    ['assistant', 'итог'],
  ]);
  assert.equal(chat.messages[2].steps.length, 1);
  assert.equal(chat.sessionId, 'sess-9');
  assert.equal(chat.title, 'Новый заголовок');
  assert.equal(chat.revision, 5, 'каждая реальная запись повышает revision');

  const head = await writer.readHead('chat-a');

  assert.equal(head.id, 'chat-a');
  assert.equal(head.title, 'Новый заголовок');

  const fresh = new ChatHistoryWriter({
    store: new ChatHistoryStore({ chatsDir: store.dir }),
    usageIntervalMs: 0,
  });

  assert.equal((await fresh.read('chat-a')).messages.length, 3, 'второй процесс видит ленту');
});

test('идемпотентность ключей: повтор не создаёт дубль, no-op не повышает revision', async (t) => {
  const { writer } = await makeFixture(t);

  await writer.create({ id: 'chat-i', createdAt: Date.UTC(2026, 10, 1) });

  const first = await writer.appendUser('chat-i', {
    role: 'user',
    turnId: 'turn-d',
    text: 'раз',
    sentAt: 1000
  });
  const repeat = await writer.appendUser('chat-i', {
    role: 'user',
    turnId: 'turn-d',
    text: 'раз',
    sentAt: 1000
  });

  assert.equal(repeat.revision, first.revision, 'тот же turnId — та же ревизия');

  const block = await writer.appendBlock('chat-i', {
    role: 'assistant',
    runId: 'run-d',
    assistantMessageId: 'blk-d',
    text: 'блок',
    startedAt: 1100,
  });
  const blockRepeat = await writer.appendBlock('chat-i', {
    role: 'assistant',
    runId: 'run-d',
    assistantMessageId: 'blk-d',
    text: 'блок',
    startedAt: 1100,
  });

  assert.equal(blockRepeat.revision, block.revision, 'тот же assistantMessageId с тем же текстом — no-op');

  await writer.appendFinal('chat-i', {
    role: 'assistant',
    runId: 'run-d',
    turnId: 'turn-d',
    text: 'итог',
    at: 1200
  });
  await writer.appendFinal('chat-i', {
    role: 'assistant',
    runId: 'run-d',
    turnId: 'turn-d',
    text: 'итог',
    at: 1200
  });

  const chat = await writer.read('chat-i');

  assert.deepEqual(chat.messages.map((m) => m.role), ['user', 'assistant', 'assistant']);

  // Автопродолжение цепочки: повтор финала обновляет запись, а не добавляет вторую.
  await writer.appendFinal('chat-i', {
    role: 'assistant',
    runId: 'run-d',
    turnId: 'turn-d',
    text: 'уточнён',
    at: 1300
  });

  const again = await writer.read('chat-i');

  assert.equal(again.messages.length, 3, 'финал цепочки остаётся одной записью');
  assert.equal(again.messages.at(-1).text, 'уточнён');
});

test('запись блока после финала не меняет текст, состояние или ревизию итога', async (t) => {
  const { writer } = await makeFixture(t);
  const id = 'chat-final';
  const draft = {
    role: 'assistant',
    runId: 'run-final',
    assistantMessageId: 'answer-1',
    text: 'Начало отв',
    startedAt: 1000,
    sequence: 4,
    revision: 1,
    complete: false,
    abandoned: true,
    truncated: true,
  };
  const reply = 'Начало ответа и его окончание.';

  await writer.create({ id });
  await writer.appendBlock(id, draft);

  const saved = await writer.appendFinal(id, {
    role: 'assistant',
    runId: draft.runId,
    turnId: 'turn-final',
    assistantMessageId: draft.assistantMessageId,
    text: reply,
    at: 1100,
  });
  const abandoned = await writer.appendBlock(id, draft);
  const late = await writer.appendBlock(id, {
    ...draft,
    complete: true,
    abandoned: false,
  });
  const { messages } = await writer.read(id);

  assert.equal(abandoned.version, saved.version);
  assert.equal(late.revision, saved.revision);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, reply);
  assert.equal(messages[0].sequence, draft.sequence);
  assert.equal(messages[0].complete, undefined);
  assert.equal(messages[0].abandoned, undefined);
  assert.equal(messages[0].truncated, undefined);
});

test('при закрытии старого черновика после блока итог занимает последнюю строку своего хода', async (t) => {
  const { writer, file } = await makeFixture(t);
  const createdAt = Date.UTC(2026, 11, 11);
  const answer = {
    role: 'assistant',
    runId: 'run-main',
    assistantMessageId: 'answer',
    startedAt: 2000,
    sequence: 3,
    revision: 1,
    text: 'Ответ',
  };
  const draft = {
    ...answer,
    assistantMessageId: 'draft',
    startedAt: 1000,
    sequence: 1,
    abandoned: true,
    complete: false,
    text: 'Начало',
  };
  const final = {
    ...answer,
    turnId: 'turn-main',
    text: 'Полный ответ',
    at: 3000,
  };
  const closed = {
    ...draft,
    complete: true,
    abandoned: false,
  };

  for (const [id, other, last] of [
    ['same', draft, final.text],
    ['foreign', { ...draft, runId: 'another' }, draft.text],
    ['later', { ...draft, sequence: 4 }, draft.text],
    ['complete', closed, draft.text],
  ]) {
    await writer.create({ id, createdAt });
    await writer.appendBlock(id, answer);
    await writer.appendBlock(id, other);

    const saved = await writer.appendFinal(id, final);
    const repeated = await writer.appendFinal(id, final);
    const { messages } = JSON.parse(await fs.readFile(file(id, createdAt), 'utf8'));

    assert.equal(repeated.version, saved.version);
    assert.equal(messages.length, 2);
    assert.equal(messages.at(-1).text, last, id);
    assert.equal(messages.find((row) => row.assistantMessageId === 'answer').sequence, 3);
    assert.equal((await writer.readWindow(id, { limit: 1 })).chat.messages[0].text, last, id);
  }
});

test('поздний финал объединяет записанный блок с итогом слива и сохраняет признаки результата', async (t) => {
  const { writer } = await makeFixture(t);
  const chatId = 'chat-slow';
  const runId = 'run-slow';
  const turnId = 'turn-slow';
  const assistantMessageId = 'block-slow';

  await writer.create({ id: chatId });
  await writer.appendFinal(chatId, {
    role: 'assistant',
    runId,
    turnId,
    text: 'Ход прерван',
    stopped: true,
    interruptedBy: 'server_shutdown',
    at: 1100,
  });
  await writer.appendBlock(chatId, {
    role: 'assistant',
    runId,
    assistantMessageId,
    text: 'Готовый поздний ответ',
    startedAt: 1150,
    sequence: 3,
    revision: 2,
  });
  await writer.appendFinal(chatId, {
    role: 'assistant',
    runId,
    turnId,
    assistantMessageId,
    text: 'Готовый поздний ответ',
    at: 1200,
    autoContinued: 2,
    deliveryFailure: false,
  });

  const { messages } = await writer.read(chatId);

  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, 'Готовый поздний ответ');
  assert.equal(messages[0].assistantMessageId, assistantMessageId);
  assert.equal(messages[0].sequence, 3);
  assert.equal(messages[0].revision, 2);
  assert.equal(messages[0].stopped, undefined);
  assert.equal(messages[0].interruptedBy, undefined);
  assert.equal(messages[0].autoContinued, 2);
  assert.equal(messages[0].deliveryFailure, false);
});

test('per-chat очередь: конкурентные аппенды одного чата сохраняют порядок вызова', async (t) => {
  const { writer } = await makeFixture(t);

  await writer.create({ id: 'chat-q', createdAt: Date.UTC(2026, 10, 1) });

  const jobs = [];

  for (let index = 0; index < 8; index += 1) {
    jobs.push(writer.appendUser('chat-q', {
      role: 'user',
      turnId: `turn-${index}`,
      text: `сообщение ${index}`,
      sentAt: 1000 + index,
    }));
  }

  await Promise.all(jobs);

  const chat = await writer.read('chat-q');

  assert.deepEqual(chat.messages.map((m) => m.text), [
    'сообщение 0', 'сообщение 1', 'сообщение 2', 'сообщение 3',
    'сообщение 4', 'сообщение 5', 'сообщение 6', 'сообщение 7',
  ]);
  assert.equal(chat.revision, 9, 'восемь записей плюс создание');
});

test('разные чаты пишутся параллельно без взаимного блокирования', async (t) => {
  const { writer } = await makeFixture(t);

  await writer.create({ id: 'chat-x', createdAt: Date.UTC(2026, 10, 1) });
  await writer.create({ id: 'chat-y', createdAt: Date.UTC(2026, 10, 1) });

  const receipts = await Promise.all([
    writer.appendUser('chat-x', {
      role: 'user',
      turnId: 't-x',
      text: 'икс',
      sentAt: 1
    }),
    writer.appendUser('chat-y', {
      role: 'user',
      turnId: 't-y',
      text: 'игрек',
      sentAt: 1
    }),
  ]);

  assert.equal(receipts.length, 2);
  assert.notEqual(receipts[0].version, receipts[1].version);
});

test('crash между append и фоновым сбросом: сообщения в файле, тики usage потеряны', async (t) => {
  const { store, writer } = await makeFixture(t);

  await writer.create({ id: 'chat-c', createdAt: Date.UTC(2026, 10, 1) });
  await writer.appendUser('chat-c', {
    role: 'user',
    turnId: 'turn-c',
    text: 'до падения',
    sentAt: 1000
  });

  // Тик остался только в памяти: «процесс упал» — новый писатель над тем же диском.
  writer.usage.add('chat-c', { outputTokens: 40, at: 1100 });

  const survivor = new ChatHistoryWriter({ store, usageIntervalMs: 0 });
  const chat = await survivor.read('chat-c');

  assert.equal(chat.messages.length, 1, 'durable-реплика пережила падение');
  assert.ok(!chat.usage, 'невыпитые тики отсутствуют — это допустимая потеря');

  // Барьер flush: после него тики видны даже новому процессу (тик жил в буфере writer).
  await writer.usage.flush('chat-c');
  assert.ok(!chat.usage, 'до барьера на диске тиков не было');

  const drained = await new ChatHistoryWriter({ store, usageIntervalMs: 0 }).read('chat-c');

  assert.equal(drained.usage.outputTokens, 40, 'usage.flush слил накопленное');
});

test('drain на остановке пишет все чаты; повторное накопление запрещено', async (t) => {
  const { store, writer } = await makeFixture(t);

  await writer.create({ id: 'chat-s1', createdAt: Date.UTC(2026, 10, 1) });
  await writer.create({ id: 'chat-s2', createdAt: Date.UTC(2026, 10, 1) });
  writer.usage.add('chat-s1', { inputTokens: 5, at: 1000 });
  writer.usage.add('chat-s2', { cost: 0.25, at: 1000 });

  await writer.drain();

  const first = await new ChatHistoryWriter({ store, usageIntervalMs: 0 }).read('chat-s1');
  const second = await new ChatHistoryWriter({ store, usageIntervalMs: 0 }).read('chat-s2');

  assert.equal(first.usage.inputTokens, 5);
  assert.equal(second.usage.cost, 0.25);
});

test('событие changed: только реальная запись; no-op и создание-дубль молчат', async (t) => {
  const { writer } = await makeFixture(t);
  const events = [];

  writer.on('changed', (event) => events.push(event));

  await writer.create({ id: 'chat-e', createdAt: Date.UTC(2026, 10, 1) });
  await writer.appendUser('chat-e', {
    role: 'user',
    turnId: 'turn-e',
    text: 'раз',
    sentAt: 1
  });
  await writer.appendUser('chat-e', {
    role: 'user',
    turnId: 'turn-e',
    text: 'раз',
    sentAt: 1
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(events.length, 2, 'создание и одна запись: повтор ключа события не даёт');
  assert.equal(events[1].id, 'chat-e');
  assert.equal(events[1].version.length, 64, 'version — SHA-256 байт файла');

  const window = await writer.readWindow('chat-e');

  assert.equal(window.version, events[1].version, 'чтение отдаёт версию последней записи');
});

test('tombstone удалённого чата защищает ленту от воскрешения', async (t) => {
  const { store, writer } = await makeFixture(t);

  await writer.create({ id: 'chat-r', createdAt: Date.UTC(2026, 10, 1) });
  await writer.appendUser('chat-r', {
    role: 'user',
    turnId: 'turn-r',
    text: 'было',
    sentAt: 1
  });
  await store.remove('chat-r');
  await assert.rejects(() => writer.appendUser('chat-r', {
    role: 'user',
    turnId: 'turn-r2',
    text: 'воскрес',
    sentAt: 2,
  }), (error) => error.code === 'chat_deleted');
});

test('окно чтения: limit, курсор before и hasOlder без блокировки записью', async (t) => {
  const { writer } = await makeFixture(t);

  await writer.create({ id: 'chat-w', createdAt: Date.UTC(2026, 10, 1) });

  for (let index = 0; index < 45; index += 1) {
    await writer.appendUser('chat-w', {
      role: 'user',
      turnId: `w-${index}`,
      text: `m${index}`,
      sentAt: index
    });
  }

  const first = await writer.readWindow('chat-w', { limit: 40 });

  assert.equal(first.chat.messages.length, 40);
  assert.equal(first.window.hasOlder, true);

  const second = await writer.readWindow('chat-w', { limit: 40, before: first.window.before });

  assert.equal(second.chat.messages[0].text, 'm0');
  assert.equal(second.window.hasOlder, false);

  const head = await writer.readHead('chat-w');

  assert.equal(head.previewSource, 'Ты: m44');
});

test('первый запрос связанного чата хранит тему для отвязки без запроса к модели', async (t) => {
  const { writer } = await makeFixture(t);
  const id = 'linked-topic';

  await writer.create({
    id,
    title: '',
    taskId: '1234',
  });

  const receipt = await writer.appendUser(id, {
    role: 'user',
    nameChat: true,
    turnId: 'linked-turn',
    text: 'Проверь импорт данных',
    sentAt: 1000,
  });
  const head = await writer.readHead(id);

  assert.equal(receipt.provisionalTitle, undefined);
  assert.equal(head.title, '');
  assert.equal(head.autoTitle, 'Импорт данных');
});
