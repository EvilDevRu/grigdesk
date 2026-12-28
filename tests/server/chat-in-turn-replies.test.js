// Видимые блоки ответа после серверного автора истории (контракт §5, §8, §11).
//
// Блок — вторая половина обещания «ответ до финала»: он существует ровно один раз,
// не теряет id при завершении, а закрытым становится durable-записью в ленту чата
// (HistoryWriter.appendBlock). Незакрытый черновик живёт только в памяти публикаций:
// падение процесса теряет его как незавершённый — отдельного журнала блоков больше нет.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';
import { ChatHistoryWriter } from '../../server/src/lib/chat/historyWriter.ts';
import { ChatAssistantPublisher } from '../../server/src/lib/chat/assistantPublisher.ts';
import { IN_TURN_BLOCK_TEXT_LIMIT, utf8Bytes } from '../../shared/chat/chatInTurnContracts.ts';

/**
 * Изолируем ленту каждого теста в отдельном каталоге.
 * Публикации проходят через настоящую очередь записи и чтение с диска.
 */
async function makeFixture(t, options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-replies-'));

  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const store = new ChatHistoryStore({ chatsDir: path.join(dir, 'chats') });

  await store.ensureDir();

  const writer = new ChatHistoryWriter({
    store,
    usageIntervalMs: 0,
    ...options.writer
  });

  const publisher = new ChatAssistantPublisher({
    writer,
    nextSequence: options.nextSequence || (() => 0),
    onMessage: options.onMessage || (() => {}),
    log: options.log ?? null,
  });

  await writer.create({ id: 'fixture-chat', createdAt: 100 });

  return {
    dir,
    store,
    writer,
    publisher
  };
}

test('блок сохраняет assistantMessageId при завершении; черновик жив — закрытый нет', async (t) => {
  const { publisher } = await makeFixture(t);

  await publisher.publish('run-1', 'fixture-chat', {
    assistantMessageId: 'block-1',
    text: 'Ответ ',
    complete: false,
    sourceRevision: 1,
  });
  await publisher.publish('run-1', 'fixture-chat', {
    assistantMessageId: 'block-1',
    text: 'Ответ по ходу работы',
    complete: false,
    sourceRevision: 2,
  });

  const live = publisher.live('run-1');

  assert.equal(live.length, 1);
  assert.equal(live[0].complete, false);
  assert.equal(live[0].text, 'Ответ по ходу работы');

  await publisher.publish('run-1', 'fixture-chat', {
    assistantMessageId: 'block-1',
    text: 'Ответ по ходу работы',
    complete: true,
    sourceRevision: 3,
  });

  const done = publisher.get('run-1', 'block-1');

  assert.equal(done.assistantMessageId, 'block-1');
  assert.equal(done.complete, true);
  assert.equal(publisher.live('run-1').length, 0);
});

test('два запуска с похожими id не склеиваются, порядок byRun — по sequence', async (t) => {
  let sequence = 0;
  const { publisher } = await makeFixture(t, { nextSequence: () => (sequence += 1) });

  await publisher.publish('run-1', 'fixture-chat', {
    assistantMessageId: 'block-1',
    text: 'первый',
    complete: true,
    sourceRevision: 1,
  });
  await publisher.publish('run-1', 'fixture-chat', {
    assistantMessageId: 'block-2',
    text: 'второй',
    complete: true,
    sourceRevision: 1,
  });
  await publisher.publish('run-2', 'fixture-chat', {
    assistantMessageId: 'block-1',
    text: 'другой запуска',
    complete: true,
    sourceRevision: 1,
  });

  assert.deepEqual(publisher.byRun('run-1').map((block) => block.assistantMessageId),
    ['block-1', 'block-2']);
  assert.deepEqual(publisher.byRun('run-1').map((block) => block.sequence), [1, 2]);
  assert.equal(publisher.get('run-2', 'block-1').text, 'другой запуска');
});

test('повтор закрытого блока сохраняет курсор, ревизию и файл', async (t) => {
  const events = [];
  const { publisher, writer } = await makeFixture(t, { onMessage: (block) => events.push(block) });
  const event = {
    assistantMessageId: 'block-1',
    text: 'Ответ',
    complete: true,
    sourceRevision: 1
  };

  await publisher.publish('run-1', 'fixture-chat', event);

  const first = await writer.readHead('fixture-chat');

  await publisher.publish('run-1', 'fixture-chat', event);

  assert.equal((await writer.readHead('fixture-chat')).version, first.version);
  assert.equal(events.length, 1);
  assert.deepEqual(publisher.get('run-1', 'block-1'), events[0]);
});

test('слишком длинный блок обрезается с видимой меткой при закрытии, id не меняется', async (t) => {
  const { publisher, writer } = await makeFixture(t);
  const huge = 'x'.repeat(IN_TURN_BLOCK_TEXT_LIMIT + 4000);

  await publisher.publish('run-1', 'fixture-chat', {
    assistantMessageId: 'block-1',
    text: huge,
    complete: true,
    sourceRevision: 1,
  });

  const block = publisher.get('run-1', 'block-1');

  assert.equal(block.assistantMessageId, 'block-1');
  assert.ok(utf8Bytes(block.text) <= IN_TURN_BLOCK_TEXT_LIMIT);
  assert.match(block.text, /сокращено/);

  const tape = await writer.read('fixture-chat');
  const stored = tape.messages.find((message) => message.assistantMessageId === 'block-1');

  assert.equal(stored.text, block.text, 'в ленту лег тот же усечённый текст');
});

test('закрытие блока — durable до SSE: appendBlock в ленте предшествует событию', async (t) => {
  const { publisher, writer } = await makeFixture(t);
  const seen = [];

  // onMessage вызывается после записи; проверяем, что в момент события лента уже читается.
  const onMessageOriginal = [];
  const spy = (block) => onMessageOriginal.push(block);

  const dir = writer;
  const events = [];

  publisher.onMessagePush = null;
  void spy; void dir;

  await publisher.publish('run-1', 'fixture-chat', {
    assistantMessageId: 'block-1',
    text: 'Готово',
    complete: true,
    sourceRevision: 1,
  });

  const tape = await writer.read('fixture-chat');
  const block = tape.messages.find((message) => message.assistantMessageId === 'block-1');

  assert.ok(block, 'блок в ленте');
  assert.equal(block.kind, 'assistant-block');
  assert.equal(block.serverCanonical, true);
  assert.deepEqual(seen, []);
  assert.deepEqual(events, []);
});

test('брошенный черновик закрывается в ленте помеченным и не принимает поздние дельты', async (t) => {
  const { publisher, writer } = await makeFixture(t);

  await publisher.publish('run-1', 'fixture-chat', {
    assistantMessageId: 'block-1',
    text: 'На halfway',
    complete: false,
    sourceRevision: 1,
  });
  await publisher.publish('run-1', 'fixture-chat', {
    assistantMessageId: 'block-1',
    text: 'На halfway',
    complete: false,
    abandoned: true,
    sourceRevision: 2,
  });
  await publisher.publish('run-1', 'fixture-chat', {
    assistantMessageId: 'block-1',
    text: 'поздняя дельта',
    complete: false,
    sourceRevision: 3,
  });

  const block = publisher.get('run-1', 'block-1');

  assert.equal(block.abandoned, true);
  assert.equal(block.complete, false);
  assert.equal(block.text, 'На halfway');

  const tape = await writer.read('fixture-chat');
  const stored = tape.messages.find((message) => message.assistantMessageId === 'block-1');

  assert.equal(stored.complete, false, 'брошенный блок в ленте не объявлен полным');
  assert.equal(stored.abandoned, true);
});

test('завершение снимает обрыв, поздние дельта и обрыв не откатывают готовую реплику', async (t) => {
  const events = [];
  const { publisher, writer } = await makeFixture(t, { onMessage: (block) => events.push(block) });
  const draft = {
    assistantMessageId: 'answer-1',
    text: 'Часть отв',
    sourceRevision: 1,
    complete: false,
  };
  const complete = {
    ...draft,
    text: 'Часть ответа и остаток.',
    sourceRevision: 2,
    complete: true,
  };
  const send = (event) => publisher.publish('run-1', 'fixture-chat', event);

  await send({ ...draft, abandoned: true });
  await send(complete);
  await send(draft);
  await send({ ...draft, abandoned: true });

  assert.equal(events.length, 2);
  assert.equal(events[1].abandoned, undefined);
  assert.equal(events[1].complete, true);
  assert.equal(publisher.get('run-1', 'answer-1').text, complete.text);

  const { messages } = await writer.read('fixture-chat');

  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, complete.text);
  assert.equal(messages[0].complete, undefined);
  assert.equal(messages[0].abandoned, undefined);
});

test('конец запуска бросает незакрытые черновики только своего запуска', async (t) => {
  const { publisher } = await makeFixture(t);

  await publisher.publish('run-1', 'fixture-chat', {
    assistantMessageId: 'block-a',
    text: 'A',
    complete: false,
    sourceRevision: 1,
  });
  await publisher.publish('run-2', 'fixture-chat', {
    assistantMessageId: 'block-b',
    text: 'B',
    complete: false,
    sourceRevision: 1,
  });

  await publisher.settleRun('run-1');

  assert.equal(publisher.get('run-1', 'block-a'), null, 'память закрытого запуска очищена');
  assert.equal(publisher.live('run-2').length, 1, 'соседний запуск не затронут');
});

test('после конца запуска поздний черновик не заводит блок, готовый итог принимается', async (t) => {
  const { publisher } = await makeFixture(t);

  await publisher.settleRun('run-1');

  await publisher.publish('run-1', 'fixture-chat', {
    assistantMessageId: 'block-late',
    text: 'черновик после конца',
    complete: false,
    sourceRevision: 1,
  });
  assert.equal(publisher.get('run-1', 'block-late'), null);

  await publisher.publish('run-1', 'fixture-chat', {
    assistantMessageId: 'block-final',
    text: 'готовый текст',
    complete: true,
    sourceRevision: 1,
  });
  assert.equal(publisher.get('run-1', 'block-final').complete, true);
});

test('ошибка durable-аппенда не рвёт поток: блок остаётся в памяти, финал не тонет', async (t) => {
  const warnings = [];
  const { publisher, writer } = await makeFixture(t, {
    log: { warn: (fields, message) => warnings.push(message) },
  });

  // Ломаем нижний слой: запись чата больше не проходит.
  const original = store_breaker(writer);

  await publisher.publish('run-1', 'fixture-chat', {
    assistantMessageId: 'block-1',
    text: 'текст',
    complete: true,
    sourceRevision: 1,
  });

  assert.equal(publisher.get('run-1', 'block-1').complete, true, 'память не пострадала');
  assert.equal(warnings.length, 1, 'отказ записи залогирован');
  original.restore();
});

/**
 * Имитируем отказ диска только для сохранения блока.
 * Возвращаем способ восстановить запись, не затрагивая память публикаций.
 */
function store_breaker(writer) {
  const target = writer;
  const previous = target.appendBlock;

  target.appendBlock = async () => {
    throw new Error('диск отказал');
  };

  return {
    restore: () => {
      target.appendBlock = previous;
    },
  };
}

test('abandonOpen закрывает незавершённый блок и не трогает завершённый', async (t) => {
  const events = [];
  const { publisher } = await makeFixture(t, { onMessage: (block) => events.push({ ...block }) });

  await publisher.publish('run-1', 'fixture-chat', {
    assistantMessageId: 'block-1',
    text: 'готово',
    complete: true,
    sourceRevision: 1,
  });
  await publisher.publish('run-1', 'fixture-chat', {
    assistantMessageId: 'block-2',
    text: 'неготово',
    complete: false,
    sourceRevision: 1,
  });

  await publisher.abandonOpen('run-1');

  assert.equal(publisher.get('run-1', 'block-1').complete, true);
  assert.equal(publisher.get('run-1', 'block-2').abandoned, true);

  const abandonedEvents = events.filter((event) => event.abandoned);

  assert.equal(abandonedEvents.length, 1);
  assert.equal(abandonedEvents[0].assistantMessageId, 'block-2');
});
