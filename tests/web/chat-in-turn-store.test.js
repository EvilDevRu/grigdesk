import assert from 'node:assert/strict';
import test from 'node:test';

import { apiHarness, chatStoreFixture, sseOf } from './helpers/chat-store.js';
import { materializeInTurnMessages } from '../../web/src/stores/chatInTurn.ts';

const CHAT = 'in-turn-chat';
const RUN = 'run-12345678';
const TURN = 'turn-12345678';
const base = () => ({
  id: CHAT,
  title: 'Тест',
  taskId: null,
  model: 'test-model',
  messages: [{
    role: 'user',
    text: 'Сделай два шага',
    turnId: TURN,
  }],
  steps: [],
  sending: false,
  draft: '',
});
const availability = {
  runId: RUN,
  available: true,
  revision: 2,
};
const receipt = (sequence, messageId, state = 'forwarded', revision = 2) => ({
  chatKey: CHAT,
  runId: RUN,
  parentTurnId: TURN,
  messageId,
  sequence,
  revision,
  state,
  text: `уточнение ${sequence}`,
  acceptedAt: 100 + sequence,
  updatedAt: 100 + sequence,
});
const block = (sequence, id, complete = true, revision = 1) => ({
  chatKey: CHAT,
  runId: RUN,
  assistantMessageId: id,
  sequence,
  revision,
  text: `ответ ${sequence}`,
  complete,
  startedAt: 100 + sequence,
});
const page = (entries, next = null, through = 4) => ({
  entries,
  nextAfterSequence: next,
  throughSequence: through,
  runRevision: 4,
  truncated: next !== null,
  availability,
});

test('FLOW-11/16: active snapshot and paged GET restore ordered messages once', async () => {
  const chat = await chatStoreFixture({ sessions: [base()] });
  const full = [receipt(1, 'msg-12345678'), block(2, 'answer-12345678'),
    receipt(3, 'msg-87654321'), block(4, 'answer-87654321')];
  const calls = [];

  apiHarness.get = async (url) => {
    calls.push(url);

    if (url === '/api/chat/active') {
      return {
        protocol: 1,
        active: [{
          chatKey: CHAT,
          runId: RUN,
          turnId: TURN,
          inTurn: { ...availability, ...page(full.slice(0, 2), 2) },
        }],
      };
    }
    if (url.includes('afterSequence=0')) {
      return page(full.slice(0, 2), 2);
    }
    if (url.includes('afterSequence=2')) {
      return page(full.slice(2));
    }

    throw new Error(url);
  };
  await chat._loadActive();

  const messages = chat.sessions[0].messages;

  assert.deepEqual(messages.map((m) => m.text), [
    'Сделай два шага', 'уточнение 1', 'ответ 2', 'уточнение 3', 'ответ 4',
  ]);
  assert.equal(chat.inTurnFor(CHAT).completeThrough, 4);
  assert.equal(calls.filter((url) => url.includes('afterSequence=')).length, 2);
  assert.equal(messages.filter((m) => m.assistantMessageId === 'answer-12345678').length, 1);
});

test('неполная сверка сохраняет уточнение из загруженной истории при отказе второй страницы', async (t) => {
  const initial = base();
  const saved = receipt(3, 'msg-later-page');
  const first = [block(1, 'answer-first'), block(2, 'answer-second')];

  initial.messages = materializeInTurnMessages(initial.messages, {
    runId: RUN, parentTurnId: TURN, entries: [saved],
  });

  const chat = await chatStoreFixture({ sessions: [initial] });

  t.after(() => chat.$dispose());
  chat._persist = () => {};

  const session = chat.sessions[0];
  const savedMessage = session.messages.at(-1);
  const pageOne = page(first, 2, 3);
  const observedDuringRead = [];
  let failSecondPage = true;

  apiHarness.get = async (url) => {
    if (url === '/api/chat/active') {
      return {
        protocol: 1,
        active: [{ chatKey: CHAT, runId: RUN, turnId: TURN, inTurn: { ...availability, ...pageOne } }],
      };
    }
    if (url.includes('afterSequence=0')) {
      return pageOne;
    }

    assert.ok(url.includes('afterSequence=2'));
    observedDuringRead.push(session.messages.find((message) => message.messageId === saved.messageId));

    if (failSecondPage) {
      throw Object.assign(new Error('Отказ второй страницы'), { status: 503 });
    }

    return page([saved], null, 3);
  };

  await chat._loadActive();
  assert.equal(observedDuringRead[0] === savedMessage, true);
  assert.equal(session.messages.at(-1) === savedMessage, true);
  assert.equal(chat.inTurnFor(CHAT).completeThrough, 0);

  failSecondPage = false;
  assert.equal(await chat._reconcileInTurn(CHAT, RUN), true);
  assert.equal(observedDuringRead[1] === savedMessage, true);
  assert.equal(chat.inTurnFor(CHAT).completeThrough, 3);
  assert.deepEqual(session.messages.map((message) => message.text), [
    'Сделай два шага', ...first.map((entry) => entry.text), saved.text,
  ]);
});

test('FLOW-11: late draft/receipt revisions do not roll back completed answer', async () => {
  const chat = await chatStoreFixture({ sessions: [base()] });

  chat.inTurnProtocol = 1;
  chat._mergeInTurnSnapshot(CHAT, RUN, { ...availability,
    ...page([receipt(1, 'msg-12345678', 'consumed', 5),
      block(2, 'answer-12345678', true, 4)], null, 2) }, TURN);

  const run = chat.inTurnFor(CHAT);
  const { mergeInTurnEntry } = await import('../../web/src/stores/chatInTurn.ts');

  assert.equal(mergeInTurnEntry(run, receipt(1, 'msg-12345678', 'accepted', 2)), false);
  assert.equal(mergeInTurnEntry(run, block(2, 'answer-12345678', false, 5)), false);
  assert.equal(run.entries[0].state, 'consumed');
  assert.equal(run.entries[1].complete, true);
});

test('accepted POST and SSE receipt keep one identity; rejection keeps draft for caller', async () => {
  const chat = await chatStoreFixture({ sessions: [base()] });
  const sse = sseOf(chat);

  chat.inTurnProtocol = 1;
  chat._mergeInTurnSnapshot(CHAT, RUN, { ...availability, ...page([], null, 0) }, TURN);

  let sent;

  apiHarness.post = async (_url, body) => {
    sent = body;

    return { accepted: true, ...receipt(1, body.messageId, 'accepted', 1) };
  };
  assert.equal(await chat.sendInTurn(CHAT, 'уточнение 1'), true);
  assert.equal(sent.targetRunId, RUN);
  apiHarness.get = async () => page([receipt(1, sent.messageId, 'forwarded', 2)], null, 1);
  sse('chat-in-turn', {
    chatKey: CHAT,
    runId: RUN,
    kind: 'receipt',
    messageId: sent.messageId,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(chat.inTurnFor(CHAT).entries[0].state, 'forwarded');
  assert.equal(chat.sessions[0].messages.filter((m) => m.messageId === sent.messageId).length, 1);
  apiHarness.post = async () => {
    throw Object.assign(new Error('Ход завершён'), { status: 409 });
  };
  apiHarness.get = async () => ({ messages: {} });
  assert.equal(await chat.sendInTurn(CHAT, 'другой вопрос'), false);
  assert.match(chat.inTurnError, /Ход завершён/);
});

test('потерянный ответ POST восстанавливает ту же попытку по receipt', async () => {
  const chat = await chatStoreFixture({ sessions: [base()] });

  chat.inTurnProtocol = 1;
  chat._mergeInTurnSnapshot(CHAT, RUN, { ...availability, ...page([], null, 0) }, TURN);

  let sent;

  apiHarness.post = async (_url, body) => {
    sent = body;

    throw new Error('Ответ потерялся');
  };
  apiHarness.get = async () => ({ messages: { [sent.messageId]: receipt(1, sent.messageId) } });
  const confirmed = await chat.sendInTurnReceipt(CHAT, 'уточнение 1');

  assert.equal(confirmed?.messageId, sent.messageId);
  assert.equal(confirmed?.runId, RUN);
  assert.equal(chat.inTurnAttempts[CHAT], undefined);
  assert.equal(chat.sessions[0].messages.filter((message) => message.messageId === sent.messageId).length, 1);
});

test('повтор страницы сохраняет массив и сообщения, не читая тела исторических шагов', () => {
  const steps = [{ get text() { throw new Error('Прочитано тяжёлое тело'); } }];
  const run = {
    runId: RUN,
    parentTurnId: TURN,
    entries: [receipt(1, 'msg-12345678'),
    block(2, 'answer-12345678')]
  };
  const history = materializeInTurnMessages([
    {
      role: 'assistant',
      text: 'Прежний ответ',
      steps
    }, ...base().messages,
  ], run);
  const repeated = materializeInTurnMessages(history, {
    ...run,
    entries: run.entries.map((entry) => ({ ...entry })),
  });

  assert.equal(repeated === history, true);
  assert.equal(repeated[0].steps === steps, true);
});

test('повтор SSE и draft после блока не материализуют историю и не ставят запись', async () => {
  const chat = await chatStoreFixture({ sessions: [base()] });
  const sse = sseOf(chat);
  let writes = 0;

  chat._persist = () => {
     writes += 1;
  };
  chat._ensureInTurn(CHAT, RUN, TURN);

  const completed = block(1, 'answer-12345678');

  sse('assistant-block', {
    chatKey: CHAT,
    runId: RUN,
    assistantMessageId: completed.assistantMessageId,
    text: completed.text,
    complete: true,
  });

  const messages = chat.sessions[0].messages;
  const updatedAt = chat.sessions[0].updatedAt;

  // Повтор готового блока идемпотентен: новых сообщений и обращений к серверу нет.
  sse('assistant-block', {
    chatKey: CHAT,
    runId: RUN,
    assistantMessageId: completed.assistantMessageId,
    text: completed.text,
    complete: true,
  });
  assert.equal(chat.sessions[0].messages === messages, true);
  assert.equal(chat.sessions[0].updatedAt, updatedAt);

  // Черновик следующего блока живёт в run-состоянии, пока не закрыт.
  sse('assistant-block', {
    chatKey: CHAT,
    runId: RUN,
    assistantMessageId: 'answer-draft',
    text: 'ответ 2',
    complete: false,
  });
  assert.equal(chat.inTurnFor(CHAT).entries.at(-1).text, 'ответ 2');

  // Закрытие черновика материализует его в ленту окна; клиентскую запись не вызывает:
  // ленту пишет серверный автор (контракт §9).
  sse('assistant-block', {
    chatKey: CHAT,
    runId: RUN,
    assistantMessageId: 'answer-draft',
    text: 'ответ 2',
    complete: true,
  });
  assert.equal(chat.sessions[0].messages.length, 3);
});

test('картинка уходит в текущий ход вместе с текстом и остаётся в пузыре уточнения', async () => {
  const chat = await chatStoreFixture({ sessions: [base()] });
  const image = {
    file: '1700000000000-shot.png',
    name: 'shot.png',
    url: '/api/chat/attachment/1700000000000-shot.png',
    mime: 'image/png',
  };

  chat.inTurnProtocol = 1;
  chat._mergeInTurnSnapshot(CHAT, RUN, { ...availability, ...page([], null, 0) }, TURN);

  const sent = [];

  apiHarness.post = async (_url, body) => {
    sent.push(body);

    return {
      accepted: true,
      ...receipt(1, body.messageId, 'accepted', 1),
      text: body.text,
      attachments: [image],
    };
  };
  assert.equal(await chat.sendInTurn(CHAT, '', [image]), true, 'одна картинка без текста');
  assert.deepEqual(sent[0].attachments, [{ file: image.file, name: image.name }]);
  assert.equal(sent[0].text, '');

  const shown = chat.sessions[0].messages.find((m) => m.messageId === sent[0].messageId);

  assert.deepEqual(shown.attachments, [image]);
  assert.equal(await chat.sendInTurn(CHAT, 'Сравни', [image]), true);
  assert.notEqual(sent[1].messageId, sent[0].messageId, 'новая попытка — новый id');
});

/** Открытые черновики текущего запуска: после конца хода их быть не должно. */
function openDrafts(chat) {
  return chat.inTurnFor(CHAT).entries
    .filter((entry) => entry.complete === false && !entry.abandoned);
}

test('конец хода закрывает черновики, даже если страница не ответила', async () => {
  const chat = await chatStoreFixture({ sessions: [base()] });
  const sse = sseOf(chat);

  apiHarness.get = async () => {
    throw new Error('сеть легла');
  };
  sse('chat-turn-start', {
    chatKey: CHAT,
    runId: RUN,
    turnId: TURN,
  });
  sse('assistant-block', {
    chatKey: CHAT,
    runId: RUN,
    assistantMessageId: 'answer-draft',
    text: 'draft text',
    complete: false,
  });
  assert.equal(openDrafts(chat).length, 1, 'черновик идущего хода открыт');

  sse('chat-done', {
    chatKey: CHAT,
    runId: RUN,
    turnId: TURN,
  });

  assert.deepEqual(openDrafts(chat), [], 'после конца хода открытых черновиков нет');
});

test('chat-done своего runId закрывает черновики, даже если окно не знает запуск', async () => {
  const chat = await chatStoreFixture({ sessions: [base()] });
  const sse = sseOf(chat);

  apiHarness.get = async () => {
    throw new Error('сеть легла');
  };
  chat._ensureInTurn(CHAT, RUN, TURN);
  sse('assistant-block', {
    chatKey: CHAT,
    runId: RUN,
    assistantMessageId: 'answer-draft',
    text: 'draft text',
    complete: false,
  });
  sse('chat-done', {
    chatKey: CHAT,
    runId: RUN,
    turnId: TURN,
  });

  assert.deepEqual(openDrafts(chat), []);
});

test('сторож: chat-done без runId не бросает черновик идущего хода', async () => {
  const chat = await chatStoreFixture({ sessions: [base()] });
  const sse = sseOf(chat);

  apiHarness.get = async () => {
    throw new Error('сеть легла');
  };
  sse('chat-turn-start', {
    chatKey: CHAT,
    runId: RUN,
    turnId: TURN,
  });
  sse('assistant-block', {
    chatKey: CHAT,
    runId: RUN,
    assistantMessageId: 'answer-draft',
    text: 'draft text',
    complete: false,
  });
  sse('chat-done', {
    chatKey: CHAT,
  });

  assert.equal(openDrafts(chat).length, 1, 'ход идёт — черновик не брошен');
});

test('пропавший запуск без ответа страницы не оставляет открытых черновиков', async () => {
  const chat = await chatStoreFixture({ sessions: [base()] });

  chat._ensureInTurn(CHAT, RUN, TURN);
  chat.inTurnFor(CHAT).entries.push(block(1, 'answer-draft', false));
  apiHarness.get = async (url) => {
    if (url === '/api/chat/active') {
      return {
        protocol: 1,
        active: [],
        queued: [],
      };
    }

    throw new Error(url);
  };
  await chat._loadActive();

  assert.deepEqual(openDrafts(chat), []);
  assert.equal(chat.inTurnFor(CHAT).active, false);
});

test('пропавший запуск сверяется страницей: законченный блок не помечается оборванным',
  async () => {
    const chat = await chatStoreFixture({ sessions: [base()] });
    const pages = [];

    chat._ensureInTurn(CHAT, RUN, TURN);
    chat.inTurnFor(CHAT).entries.push(block(1, 'answer-done', false));
    apiHarness.get = async (url) => {
      if (url === '/api/chat/active') {
        return {
          protocol: 1,
          active: [],
          queued: [],
        };
      }
      if (url.startsWith('/api/chat/in-turn?')) {
        pages.push(url);

        return {
          entries: [block(1, 'answer-done', true, 2)],
          nextAfterSequence: null,
          throughSequence: 1,
          runRevision: 1,
          truncated: false,
          availability: null,
        };
      }

      throw new Error(url);
    };
    await chat._loadActive();

    const [entry] = chat.inTurnFor(CHAT).entries;

    assert.equal(pages.length, 1, 'пропавший запуск обязан свериться со страницей');
    assert.equal(entry.complete, true);
    assert.equal(entry.abandoned, undefined);
  });

test('поздняя страница уточнений не добавляет копию финала, уже полученного в окне', () => {
  const final = {
    role: 'assistant',
    text: 'Точный текст финала',
    runId: RUN,
    assistantMessageId: 'answer-ready',
    turnId: TURN,
    serverCanonical: true,
    steps: [{ k: 'note', text: 'шаг' }],
  };
  const page = {
    runId: RUN,
    parentTurnId: TURN,
    entries: [receipt(1, 'user-missed'), block(2, 'answer-ready')],
  };
  const merged = materializeInTurnMessages([...base().messages, final], page);

  assert.deepEqual(merged.map((row) => row.text), [
    'Сделай два шага', 'уточнение 1', final.text,
  ]);
  assert.equal(merged.at(-1), final);
  assert.equal(materializeInTurnMessages(merged, page), merged);
});

test('поздняя активная страница не откатывает более новую доставку из окна истории', () => {
  const entry = receipt(2, 'msg-newer-window', 'accepted', 1);
  const old = {
    ...materializeInTurnMessages([], { runId: RUN, entries: [entry] })[0],
    receipt: {
      acceptedAt: 102,
      state: 'forwarded',
      revision: 3,
    },
  };
  const run = { runId: RUN, entries: [entry] };
  const [stored] = materializeInTurnMessages([old], run);

  assert.equal(stored.receipt.state, 'forwarded');
  assert.equal(stored.receipt.revision, 3);

  run.entries = [receipt(2, entry.messageId, 'consumed', 4)];
  assert.equal(materializeInTurnMessages([old], run)[0].receipt.state, 'consumed');
});
