import assert from 'node:assert/strict';
import test from 'node:test';

import { jsonRequest, readChat, sampleChat, writeChat } from '../server/helpers/chat-list.js';
import { controlledExecutor, turnBody, waitFor } from '../server/helpers/chat-turns.js';
import { detailReads, serverWorld, windowApi } from './helpers/chat-lazy.js';
import { chatNotifications } from './helpers/chat-store.js';

const id = 'view-race';
const path = '/api/chat/store/chat/' + id;

/**
 * Открываем настоящую ленту и доводим её до последнего сообщения.
 * Транспорт позволяет задержать нужный ответ без подмены логики стора.
 */
async function openChat(t, fields = {}) {
  const control = controlledExecutor();
  const seed = sampleChat(id, { draft: '', ...fields });
  const world = await serverWorld(t, [seed], { executor: control.executor });
  const network = windowApi(world.app);
  const view = await world.open(network);
  const { chat } = view;

  chat.selectChat(id);
  await chat.ensureChatMessages(id);

  const surface = chat.registerSurface('review', { chatId: id, visible: true });

  t.after(() => surface.dispose());
  chat.setChatViewport(id, true);

  return {
    world,
    view,
    chat,
    control,
    network,
    seed,
    surface,
  };
}

test('событие своего PATCH во время предпросмотра сохраняет отправку и её turnId', async (t) => {
  const { chat, network, world, view, control, seed } = await openChat(t, { draft: 'мой вопрос' });
  const post = network.api.post;
  let turnId;

  network.api.post = async (url, body) => {
    if (url.endsWith('/workdir/preview')) {
      const event = await waitFor(() => world.events.find((item) => item.event === 'chat-store'));
      const reads = detailReads(view.calls, id).length;

      turnId = chat.session(id).messages.at(-1).turnId;
      view.sse(event.event, event.data);
      await waitFor(() => detailReads(view.calls, id)[reads]?.done);
      await waitFor(() => !chat.historyPaging[id]?.loading);
    }

    return post(url, body);
  };

  chat.setDraft(id, '');

  assert.equal(await chat.send(id, 'мой вопрос'), true);
  assert.ok(turnId);

  const requests = view.calls.filter((call) => call.method === 'POST' && call.url === '/api/chat');

  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.turnId, turnId);

  const [run] = await control.waitForRuns(1);

  run.release('готово');
  await waitFor(() => world.events.some((item) => item.event === 'chat-done'));

  const saved = await readChat(world, seed);

  assert.equal(saved.messages.filter((item) => item.role === 'user' && item.turnId === turnId).length, 1);
  assert.equal(control.runs.length, 1);
});

test('после ошибки при скрытии окна обычный таймер повторяет сохранение', async (t) => {
  const { world, chat, network, seed } = await openChat(t);
  const patch = network.api.patch;

  network.api.patch = async () => {
    network.api.patch = patch;

    throw new Error('Временный отказ сети');
  };
  chat.setDraft(id, 'повтор');
  await chat.flushDrafts();

  assert.equal(chat.session(id).draft, 'повтор');
  assert.equal((await readChat(world, seed)).draft, '');
  await waitFor(async () => (await readChat(world, seed)).draft === 'повтор');
});

test('новое окно получает последнюю правку, даже если на выходе ещё пишется предыдущая', async (t) => {
  const { world, chat, network } = await openChat(t);
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const patch = network.api.patch;

  network.api.patch = async (...args) => {
    started.resolve();
    await gate.promise;

    return patch(...args);
  };
  chat.setDraft(id, 'первая правка');

  const saving = chat._writeChat(id);

  await started.promise;
  chat.setDraft(id, 'последняя правка');

  const closing = chat.flushDrafts();

  gate.resolve();
  await Promise.all([saving, closing]);
  chat.$dispose();

  const next = await world.open(windowApi(world.app));

  await next.chat.ensureChatMessages(id);
  assert.equal(next.chat.session(id).draft, 'последняя правка');
});

test('шапка другого окна не подтверждает ещё не отправленное вложение', async (t) => {
  const { world, chat, seed } = await openChat(t);
  const other = await jsonRequest(world.app, 'PATCH', path, { patch: { title: 'другое окно' } });

  chat.addDraftAttachment(id, {
    file: '1-shot.png',
    name: 'shot.png',
    url: '/api/chat/attachment/1-shot.png',
    mime: 'image/png',
  });
  await chat._pullChat(id, false, other.head);
  await chat._writeChat(id);

  const saved = await readChat(world, seed);

  assert.equal(saved.draftAttachments?.[0]?.file, '1-shot.png');
  assert.equal(saved.title, 'другое окно');
});

test('страница старых сообщений не подтверждает набранный за время чтения текст', async (t) => {
  const messages = Array.from({ length: 70 }, (_, i) => ({ role: 'user', text: 'строка ' + i }));
  const { world, chat, seed, network } = await openChat(t, { messages });
  const get = network.api.get;

  network.api.get = async (url, ...args) => {
    const response = await get(url, ...args);

    if (url.includes('before=')) {
      chat.setDraft(id, 'новый текст');
    }

    return response;
  };

  await chat.loadOlderMessages(id);
  await chat._writeChat(id);
  assert.equal(chat.session(id).messages.length, 70);
  assert.equal((await readChat(world, seed)).draft, 'новый текст');
});

test('UNREAD-NEW: старое прочтение не скрывает новый ответ и не мешает переименованию', async (t) => {
  const { world, chat, seed } = await openChat(t, { unread: true });

  chat.markRead(id);
  chat.session(id).title = 'Моё имя';

  const current = await readChat(world, seed);

  await writeChat(world, {
    ...current,
    revision: current.revision + 1,
    unread: true,
    messages: [...current.messages, {
      role: 'assistant',
      text: 'новый ответ',
      turnId: 'turn-second',
      runId: 'run-second',
    }],
  });
  await chat._writeChat(id);

  const saved = await readChat(world, seed);

  assert.equal(saved.unread, true);
  assert.equal(saved.title, 'Моё имя');
  assert.equal(chat.session(id).unread, true);
});

test('очистка заменяет сброс памяти и разрешает следующий ход', async (t) => {
  const { chat, view, control, world } = await openChat(t, { sessionId: 'old-session' });
  const cleared = chat.clearChat(id);
  const reset = chat.resetContext(id, { note: false });

  assert.equal(await cleared, true);
  assert.equal(await reset, true);
  assert.equal(view.calls.some((call) => call.url === '/api/chat/session/reset'), false);
  assert.equal(chat.session(id).sessionId, null);
  assert.equal(await chat.send(id, 'после очистки'), true);

  const [run] = await control.waitForRuns(1);

  // В открытом чате компонент реагирует на смену unread раньше, чем доедет GET.
  run.release('ответ после очистки');
  await waitFor(() => world.events.some((item) => item.event === 'chat-done'));

  const { head } = await jsonRequest(world.app, 'GET', '/api/chat/store/head/' + id);
  const pull = chat._pullChat(id, false, head);

  chat.markRead(id);
  await pull;
  assert.equal(chat.session(id).messages.at(-1)?.text, 'ответ после очистки');
  await chat._writeChat(id);
  assert.equal((await jsonRequest(world.app, 'GET', path)).chat.unread, false);
});

test('закрытый блок с шагами не уведомляет до финала хода', async (t) => {
  const { world, chat, control, surface } = await openChat(t);

  surface.dispose();
  globalThis.__chatVisibility.ids.clear();

  const response = await world.app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(id, 'view-run-0001'),
  });

  assert.equal(response.statusCode, 202);

  const [run] = await control.waitForRuns(1);

  await run.options.onAssistantMessage({
    assistantMessageId: 'first-block',
    sourceRevision: 1,
    text: 'в процессе',
    complete: true,
  });
  await waitFor(async () => {
    const { chat: saved } = await jsonRequest(world.app, 'GET', path);

    return saved.messages.at(-1)?.steps?.length;
  });

  const headUrl = '/api/chat/store/head/' + id;
  const during = await jsonRequest(world.app, 'GET', headUrl);

  await chat._pullChat(id, false, during.head);
  assert.equal(during.head.lastReply?.text, 'Ответ');
  assert.equal(chatNotifications().length, 0);
  run.release('готово');
  await waitFor(() => world.events.some((item) => item.event === 'chat-done'));

  const after = await jsonRequest(world.app, 'GET', headUrl);

  await chat._pullChat(id, false, after.head);
  assert.deepEqual(chatNotifications().map((notice) => notice[1]), ['готово']);
});

test('UNREAD-LOCAL: ответ на свой вопрос в скрытом чате остаётся непрочитанным', async (t) => {
  const { world, chat, control, surface, seed } = await openChat(t);

  assert.equal(await chat.send(id, 'новый вопрос'), true);

  const [run] = await control.waitForRuns(1);

  surface.dispose();
  globalThis.__chatVisibility.ids.clear();
  await jsonRequest(world.app, 'PATCH', path, { patch: { title: 'другое окно' } });
  run.release('итог в скрытом чате');
  await waitFor(() => world.events.some((item) => item.event === 'chat-done'));

  const { head } = await jsonRequest(world.app, 'GET', '/api/chat/store/head/' + id);

  await chat._pullChat(id, false, head);
  await chat._pullChat(id, false, head);
  await chat._writeChat(id);

  const saved = await readChat(world, seed);

  assert.equal(saved.unread, true);
  assert.equal(saved.title, 'другое окно');
  assert.equal(saved.messages.filter((message) => message.text === 'итог в скрытом чате').length, 1);
  assert.deepEqual(chatNotifications().map((notice) => notice[1]), ['итог в скрытом чате']);
});
