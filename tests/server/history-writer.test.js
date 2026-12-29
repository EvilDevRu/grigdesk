// Проверки единственного автора ленты (контракт серверной истории, §3 и §12):
// durable-аппенд, идемпотентность ключей, per-chat очередь и порядок, «crash» между
// append и фоновым сбросом, drain на остановке, событие changed и no-op-запись.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { inspectHistory, seedChat, storedChat } from './helpers/history.mts';
import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';
import { ChatHistoryWriter } from '../../server/src/lib/chat/historyWriter.ts';

/**
 * Каждому писателю даём отдельный временный каталог.
 * Проверяем состояние отдельным соединением и закрываем worker до удаления папки.
 */
async function makeFixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-history-writer-'));


  const store = new ChatHistoryStore({ chatsDir: path.join(root, 'chats'), ...options });

  t.after(async () => {
    await store.closeCatalog();
    await fs.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
    });
  });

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
    persisted: (id) => storedChat(store.dir, id),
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
  const { writer, persisted } = await makeFixture(t);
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

  const chat = persisted(id);

  assert.deepEqual(chat.messages.map(({ runId, turnId, text }) => [runId, turnId, text]), [
    ['run-1', 'turn-1', 'Ответ 1'],
    ['run-2', 'turn-2', 'Ответ 2'],
  ]);
  assert.deepEqual(chat.messages.map((row) => row.modelRef), [
    { provider: 'provider-1', model: 'common' },
    { provider: 'provider-2', model: 'common' },
  ]);
});

test('durable-аппенд: реплики, блоки, финалы и метаданные сохранены на диске после resolve', async (t) => {
  const { store, writer, persisted } = await makeFixture(t);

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
  const chat = persisted('chat-a');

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

  await store.closeCatalog();

  const reopened = new ChatHistoryStore({ chatsDir: store.dir });
  const fresh = new ChatHistoryWriter({ store: reopened, usageIntervalMs: 0 });

  try {
    assert.equal((await fresh.read('chat-a')).messages.length, 3, 'после перезапуска видна лента');
  } finally {
    await reopened.closeCatalog();
  }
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
  const { writer, persisted } = await makeFixture(t);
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
    const { messages } = persisted(id);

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

test('crash между append и фоновым сбросом: сообщения на диске, тики usage потеряны', async (t) => {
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
  assert.equal(events[1].version.length, 64, 'version — непрозрачный отпечаток');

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
  assert.equal(head.autoTitle, 'Проверь импорт данных');
});

test('20 закрытых блоков возвращают 2100 позиций из 200 сохранённых действий', async (t) => {
  const { writer, store } = await makeFixture(t);
  const steps = [];

  await writer.create({ id: 'blocks' });

  for (let i = 0; i < 20; i++) {
    for (let j = 0; j < 10; j++) {
      steps.push({
        at: i * 10 + j,
        k: 'tool',
        text: 'Одинаковая команда',
      });
    }

    await writer.appendBlock('blocks', {
      role: 'assistant',
      text: 'Продолжаю',
      runId: 'running',
      assistantMessageId: 'item-' + i,
      sequence: i + 1,
      startedAt: i + 1,
    });
    await writer.appendSteps('blocks', 'running', [...steps]);
  }

  const { messages } = await writer.read('blocks');

  for (const [i, row] of messages.entries()) {
    assert.deepEqual(row.steps, steps.slice(0, (i + 1) * 10));
  }

  assert.equal(messages.reduce((n, m) => n + m.steps.length, 0), 2100);
  assert.equal(inspectHistory(store.dir, (db) => db.get('SELECT count(*) AS n FROM steps').n), 200);
});

test('утрата подтверждения A, сброс B и новые тики A сохраняют точные суммы после drain', async (t) => {
  const { writer, store } = await makeFixture(t);
  const commit = store.commit.bind(store);
  let lost = false;

  await writer.create({ id: 'alpha' });
  await writer.create({ id: 'beta' });
  store.commit = async (id, mutation, now) => {
    const result = await commit(id, mutation, now);

    if (mutation.type === 'usage' && id === 'alpha' && !lost) {
      lost = true;

      throw Object.assign(new Error('ACK'), { code: 'history_uncertain' });
    }

    return result;
  };

  writer.usage.add('alpha', { inputTokens: 7, at: 1 });
  await writer.flush('alpha');
  writer.usage.add('beta', { inputTokens: 100, at: 2 });
  await writer.flush('beta');
  writer.usage.add('alpha', { inputTokens: 2, at: 3 });
  await writer.drain();

  const first = await writer.read('alpha');
  const second = await writer.read('beta');

  assert.ok(lost);
  assert.equal(first.usage.inputTokens, 9);
  assert.equal(first.revision, 3);
  assert.equal(second.usage.inputTokens, 100);
  assert.equal(second.revision, 2);
});

test('сбой до commit порции и смена ленты не переносят старые тики в новый чат', async (t) => {
  const { writer, store } = await makeFixture(t);
  const commit = store.commit.bind(store);
  const id = 'renewed';
  let failed = false;

  await writer.create({ id });
  store.commit = (key, mutation, now) => {
    if (!failed && mutation.type === 'usage') {
      failed = true;

      throw new Error('ENOSPC');
    }

    return commit(key, mutation, now);
  };
  writer.usage.add(id, { cost: 5, at: 1 });
  await writer.flush(id);

  const other = new ChatHistoryWriter({ store, usageIntervalMs: 0 });

  await other.mutateChat(id, () => ({ historyClearId: 'new' }), { clear: true });
  writer.usage.add(id, { cost: 2, at: 2 });
  await writer.drain();
  assert.ok(failed);
  assert.equal((await writer.read(id)).usage.cost, 2);
});

test('поздняя запись уточнения сохраняет sequence перед блоком, принятым во время fsync', async (t) => {
  const { writer, persisted } = await makeFixture(t);
  const id = 'accepted-before-block';
  const turnId = 'turn-original';
  const runId = 'run-ordered';

  await writer.appendUser(id, {
    role: 'user',
    text: 'Вопрос',
    turnId,
    sentAt: 1,
  });
  await writer.appendBlock(id, {
    role: 'assistant',
    runId,
    assistantMessageId: 'block-after',
    text: 'Блок',
    startedAt: 3,
    sequence: 2,
    revision: 1,
  });

  const previous = await writer.readWindow(id, { limit: 1 });

  await writer.appendUser(id, {
    role: 'user',
    text: 'Уточнение',
    turnId,
    sentAt: 2,
    inTurn: {
      messageId: 'message-first',
      runId,
      sequence: 1,
    },
  });

  const { messages } = persisted(id);

  assert.deepEqual(messages.map((row) => row.text), ['Вопрос', 'Уточнение', 'Блок']);
  assert.deepEqual(messages.map((row) => row.sequence), [undefined, 1, 2]);
  await assert.rejects(writer.readWindow(id, { before: previous.window.before, limit: 1 }), {
    code: 'chat_window_changed',
  });
});

for (const committed of [false, true]) {
  test('повтор блока не отдаёт свою позицию следующему при обрыве ' + (committed ? 'после' : 'до')
    + ' commit', async (t) => {
    const { writer, store, persisted } = await makeFixture(t);
    const id = 'writer-ack';
    const original = store.commit;
    const calls = [];

    await writer.create({ id });
    t.mock.method(store, 'commit', async function (key, change, now) {
      calls.push(change.block.assistantMessageId);

      if (calls.length === 1) {
        if (committed) {
          await original.call(this, key, change, now);
        }

        throw Object.assign(new Error('Обрыв'), { code: 'history_uncertain', statusCode: 503 });
      }

      return original.call(this, key, change, now);
    });

    await Promise.all(['first', 'second'].map((text) => writer.appendBlock(id, {
      role: 'assistant',
      runId: 'run-ack',
      assistantMessageId: text,
      startedAt: 1,
      text,
    })));

    assert.deepEqual(calls, ['first', 'first', 'second']);
    assert.equal(persisted(id).revision, 3);
    assert.deepEqual(persisted(id).messages.map((row) => row.text), ['first', 'second']);
  });
}

test('блок без шагов и финал прежнего поколения не возвращаются после очистки', async (t) => {
  const { writer, persisted } = await makeFixture(t);
  const id = 'cleared-generation';
  const event = {
    role: 'assistant',
    text: 'Позднее событие',
    runId: 'run-before-clear',
    assistantMessageId: 'late-block',
    generation: '',
  };

  await writer.create({ id });
  await writer.mutateChat(id, () => ({ historyClearId: 'new-generation' }), { clear: true });

  const previous = persisted(id);

  await assert.rejects(writer.appendBlock(id, { ...event, startedAt: 123 }), { code: 'chat_changed' });
  await assert.rejects(writer.appendFinal(id, {
    ...event,
    turnId: 'late-turn',
    at: 123,
  }), {
    code: 'chat_changed',
  });
  assert.deepEqual(persisted(id), previous);
});

test('промежуточный блок старого формата с turnId остаётся перед отдельным итогом', async (t) => {
  const { store, writer, persisted } = await makeFixture(t);
  const id = 'legacy-turn-block';
  const turnId = 'turn-one';
  const runId = 'run-one';
  const block = {
    role: 'assistant',
    kind: 'assistant-block',
    runId,
    turnId,
    text: 'Часть ответа',
    assistantMessageId: 'legacy-part',
    sequence: 1,
    serverCanonical: true,
    steps: [{ k: 'tool', at: 1001 }],
  };

  await seedChat(store.dir, {
    id,
    messages: [{
      role: 'user',
      text: 'Вопрос',
      turnId,
    }, block],
  });

  const final = {
    runId,
    turnId,
    role: 'assistant',
    text: 'Ответ после перезапуска',
    at: 2000,
    replay: true,
  };
  const saved = await writer.appendFinal(id, final);
  const repeated = await writer.appendFinal(id, final);
  const { messages } = persisted(id);

  assert.deepEqual(repeated.version, saved.version);
  assert.deepEqual(messages.map((row) => row.text), ['Вопрос', block.text, final.text]);
  assert.deepEqual(messages[1], block);
  assert.equal(messages[2].assistantMessageId, undefined);
  assert.equal((await store.request('verify', undefined)).messages, 3);
});

test('ошибка после видимого блока не исчезает и не стирает промежуточный текст', async (t) => {
  const { store, writer, persisted } = await makeFixture(t);
  const id = 'partial';
  const runId = 'run-partial';
  const turnId = 'turn-partial';
  const partial = {
    role: 'assistant',
    runId,
    assistantMessageId: 'shown',
    text: 'Успел проверить один файл',
    startedAt: 1200,
  };

  await writer.create({ id });
  await writer.appendBlock(id, partial);

  const error = {
    ...partial,
    turnId,
    at: 2000,
    role: 'error',
    deliveryFailure: true,
    text: 'Ответ оборвался',
  };
  const saved = await writer.appendFinal(id, error);
  const retry = await writer.appendFinal(id, error);
  const { messages } = persisted(id);

  assert.equal(retry.version, saved.version);
  assert.deepEqual(messages.map(({ role, text }) => [role, text]), [
    ['assistant', partial.text], ['error', error.text],
  ]);
  assert.equal(messages[0].assistantMessageId, partial.assistantMessageId);
  assert.equal(messages[1].assistantMessageId, undefined);
  assert.equal(messages[1].turnId, turnId);
  assert.equal(messages[1].deliveryFailure, true);
  assert.equal((await store.request('verify', undefined)).messages, 2);
});

test('конфликт пары turnId и runId не меняет ни итог, ни владельца его шагов', async (t) => {
  const { store, writer, persisted } = await makeFixture(t);
  const id = 'two-identities';
  const first = {
    role: 'assistant',
    runId: 'run-1',
    turnId: 'turn-1',
    assistantMessageId: 'one-block',
    text: 'Успешный ответ',
    steps: [{ k: 'tool', at: 1001 }],
    at: 2000,
  };

  await writer.create({ id });

  const saved = await writer.appendFinal(id, first);

  for (const mismatch of [{ runId: 'run-2' }, { turnId: 'turn-2' }]) {
    const next = {
      ...first,
      ...mismatch,
      steps: undefined,
      text: 'Другая запись',
    };

    await assert.rejects(writer.appendFinal(id, next), { code: 'turn_conflict' });
  }

  assert.equal((await store.readEntry(id)).version, saved.version);
  assert.equal(persisted(id).messages[0].text, first.text);
  assert.equal((await store.request('verify', undefined)).messages, 1);
});

test('поздняя остановка не заменяет подтверждённый итог заглушкой', async (t) => {
  const { writer, persisted } = await makeFixture(t);
  const id = 'late-interruption';
  const first = {
    role: 'assistant',
    runId: 'run-1',
    turnId: 'turn-1',
    text: 'Успешный ответ',
    at: 1001,
  };

  await writer.create({ id });

  const saved = await writer.appendFinal(id, first);
  const late = await writer.appendFinal(id, {
    ...first,
    text: 'Ход прерван',
    stopped: true,
    interruptedBy: 'server_shutdown',
    at: 2001,
  });

  assert.equal(late.version, saved.version);
  assert.equal(persisted(id).messages[0].text, first.text);
});

test('дополнение прежнего итога сохраняет известную часть пары и не меняет связь шагов', async (t) => {
  const { store, writer, persisted } = await makeFixture(t);
  const id = 'missing-identities';
  const first = {
    role: 'assistant',
    runId: 'live-run',
    turnId: 'one-turn',
    text: 'Часть ответа',
    steps: [{ k: 'text', at: 1001 }],
    at: 2000,
  };

  await writer.create({ id });
  await writer.appendFinal(id, first);

  for (const patch of [{ runId: '' }, { turnId: '' }]) {
    const next = {
      ...first,
      ...patch,
      steps: undefined,
      text: 'Подтверждённый итог',
    };

    await writer.appendFinal(id, next);

    const { messages } = persisted(id);

    assert.equal(messages.length, 1);
    assert.deepEqual(messages[0], {
      ...first,
      text: next.text,
      serverCanonical: true,
    });
    assert.equal((await store.request('verify', undefined)).messages, 1);
  }

  const other = 'legacy-no-run';

  await seedChat(store.dir, {
    id: other,
    messages: [{ ...first, runId: undefined }],
  });
  await writer.appendFinal(other, {
    ...first,
    steps: undefined,
    text: 'Уточнённый ответ',
  });

  const message = persisted(other).messages[0];

  assert.deepEqual(message.steps, first.steps);
  assert.equal(message.runId, first.runId);
  assert.equal((await store.request('verify', undefined)).messages, 2);
});
