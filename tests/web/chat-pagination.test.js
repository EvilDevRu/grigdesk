import assert from 'node:assert/strict';
import test from 'node:test';

import { jsonRequest, readChat, sampleChat, writeChat } from '../server/helpers/chat-list.js';
import { serverWorld, windowApi } from './helpers/chat-lazy.js';
import { chatStoreFixture } from './helpers/chat-store.js';
import { drain, SNAPSHOT_KEY } from './helpers/chat-load.js';
import { controlledExecutor, waitFor } from '../server/helpers/chat-turns.js';

/**
 * Синтетический каталог: `count` разговоров, в каждом — по 101 реплике
 * «Ответ <чат>/<номер>», чтобы окна, курсоры и границы читались по тексту.
 */
function chats(count = 95) {
  return Array.from({ length: count }, (_, index) => sampleChat(`web-page-${index}`, {
    messages: Array.from({ length: 101 }, (_, message) => ({
      role: 'assistant',
      text: `Ответ ${index}/${message}`,
      steps: [],
    })),
    updatedAt: 2000 - index,
  }));
}

test('PAGE-ACK-CLEAN: подтверждение окна не оставляет чат dirty и не повторяет PUT', async (t) => {
  const world = await serverWorld(t, chats(1));
  const view = await world.open();
  const id = 'web-page-0';

  t.mock.timers.enable({ apis: ['setTimeout'] });
  view.chat.selectChat(id);
  await view.chat.ensureChatMessages(id);

  const session = view.chat.session(id);

  session.draft = 'Сохраняемый черновик';
  await view.chat._writeChat(id);
  assert.equal(view.chat._dirty(session), false);

  const before = view.calls.length;

  await view.chat._writeChat(id);
  assert.equal(view.calls.slice(before).some((call) => call.method === 'PUT'), false);
});

test('PAGE-SEND-RESTORED: после чужого обновления ленты отправка достигает приёма', async (t) => {
  const records = chats(1);
  const world = await serverWorld(t, records);
  const view = await world.open();
  const id = records[0].id;

  t.mock.timers.enable({ apis: ['setTimeout'] });
  view.chat.selectChat(id);
  await view.chat.ensureChatMessages(id);

  const remote = await jsonRequest(world.app, 'GET', `/api/chat/store/chat/${id}`);

  // Серверный автор дописал ленту (окно узнает об этом SSE + адресным GET).
  await writeChat(world, {
    ...remote.chat,
    messages: [...remote.chat.messages, {
      role: 'note',
      text: 'Серверное сжатие',
      pid: 'server-compact-note',
    }],
    updatedAt: Date.now(),
  });

  const session = view.chat.session(id);

  session.draft = 'Сообщение после сжатия';
  view.chat.setDraft(id, '');

  let admitted = false;

  t.mock.method(view.chat, '_sendTurn', async () => {
    admitted = true;

    return true;
  });

  // Сворачиваем чужое обновление через обычный путь окна.
  await view.chat.showLatestMessages(id);
  assert.equal(await view.chat.send(id, 'Сообщение после сжатия'), true);
  assert.equal(admitted, true);
  assert.ok(session.messages.some((message) => message.pid === 'server-compact-note')
    || view.chat.session(id).messages.some((message) => message.pid === 'server-compact-note'),
  'чужая запись ленты доходит до окна');
});

test('PAGE-OLDER-WITH-NEWER: новый хвост не блокирует чтение старых сообщений', async (t) => {
  const records = chats(1);
  const world = await serverWorld(t, records);
  const view = await world.open();
  const id = records[0].id;

  t.mock.timers.enable({ apis: ['setTimeout'] });
  view.chat.selectChat(id);
  await view.chat.ensureChatMessages(id);

  const surface = view.chat.registerSurface('older-with-newer', { chatId: id, visible: true });

  t.after(() => surface.dispose());
  view.chat.setChatViewport(id, false);

  const remote = await jsonRequest(world.app, 'GET', `/api/chat/store/chat/${id}`);

  await writeChat(world, {
    ...remote.chat,
    messages: [...remote.chat.messages, {
      role: 'assistant',
      text: 'Новый ответ',
      pid: 'newer-tail',
    }],
    updatedAt: Date.now(),
  });
  await view.chat._pullChat(id, false);
  assert.equal(view.chat.hasNewerMessages(id), true);
  await view.chat.loadOlderMessages(id);

  const session = view.chat.session(id);

  assert.equal(session.messages.length, 80);
  assert.equal(session.messages[0].text, 'Ответ 0/21');
  assert.equal(session.messages.at(-1).text, 'Ответ 0/100');
  assert.equal(view.chat.hasNewerMessages(id), true);
  await view.chat.loadOlderMessages(id);
  assert.equal(session.messages.length, 101);
});

test('PAGE-REMOTE-NEW: чат другого окна сразу появляется в открытом списке', async (t) => {
  const world = await serverWorld(t, chats());
  const view = await world.open();
  const remote = sampleChat('remote-created-chat', {
    title: 'Макеты настройки досок',
    updatedAt: Date.now(),
  });
  const cursor = view.chat.pageFor('', false).nextCursor;
  const before = view.calls.length;

  await writeChat(world, { ...remote, updatedAt: Date.now() });
  view.sse('chat-store', {
    id: remote.id,
    archived: false,
    origin: 'another-window',
  });
  await waitFor(() => view.chat.sessions.some((chat) => chat.id === remote.id));
  assert.equal(view.chat.list('').some((chat) => chat.id === remote.id), true,
    'Полученная по SSE карточка видна без поиска, reconnect и перезагрузки');
  assert.equal(view.chat.pageFor('', false).nextCursor, cursor);
  assert.equal(view.calls.slice(before).some((call) => call.url.includes('/store/chat/')), false,
    'Новая карточка не требует скачивать переписку');
});

test('PAGE-REMOTE-KNOWN: обновление найденного чата дополняет список и сохраняет поиск', async (t) => {
  const records = chats();
  const remote = records.at(-1);

  remote.title = 'Уникальный макет';

  const world = await serverWorld(t, records);
  const view = await world.open();

  await view.chat.searchChats('Уникальный макет', false);
  assert.equal(view.chat.list('').some((chat) => chat.id === remote.id), false);
  assert.deepEqual(view.chat.list('Уникальный макет').map((chat) => chat.id), [remote.id]);

  const cursor = view.chat.pageFor('', false).nextCursor;

  await writeChat(world, {
    ...remote,
    title: 'Уникальный макет обновлён',
    updatedAt: Date.now(),
  });
  view.sse('chat-store', {
    id: remote.id,
    archived: false,
    origin: 'another-window',
  });
  await waitFor(() => view.chat.session(remote.id)?.title === 'Уникальный макет обновлён');
  assert.equal(view.chat.list('').some((chat) => chat.id === remote.id), true);
  assert.deepEqual(view.chat.list('Уникальный макет').map((chat) => chat.id), [remote.id]);
  assert.equal(view.chat.pageFor('', false).nextCursor, cursor);
});

test('PAGE-OPEN: restored activeId и видимость не читают историю до выбора', async (t) => {
  const world = await serverWorld(t, chats());
  const id = 'web-page-0';

  await jsonRequest(world.app, 'PUT', '/api/chat/store/meta', { activeId: id });

  const network = windowApi(world.app);
  const chat = await chatStoreFixture({}, { api: network.api, unloaded: true });
  const surface = chat.registerSurface('restored-wide-page', { chatId: id, visible: true });

  t.after(() => {
    surface.dispose();
    chat.loaded = false;
    chat.$dispose();
  });
  await chat.ensure();
  await drain();
  assert.equal(chat.activeId, id);
  assert.equal(chat.list('').length, 40);
  assert.equal(chat.isChatMessagesLoaded(id), false);
  assert.equal(network.calls.some((call) => call.url === '/api/chat/store'), false);
  assert.equal(network.calls.some((call) => /store\/chat\/web-page/.test(call.url)), false);
});

test('PAGE-OLDER: две одновременные прокрутки добавляют одну старую порцию', async (t) => {
  const world = await serverWorld(t, chats(1));
  const view = await world.open();
  const id = 'web-page-0';

  view.chat.selectChat(id);
  await view.chat.ensureChatMessages(id);

  const before = view.calls.length;

  await Promise.all([view.chat.loadOlderMessages?.(id), view.chat.loadOlderMessages?.(id)]);

  const session = view.chat.session(id);

  assert.equal(session.messages.length, 80);
  assert.equal(session.messages[0].text, 'Ответ 0/21');
  assert.equal(session.messages.at(-1).text, 'Ответ 0/100');
  assert.equal(view.calls.slice(before).filter((call) => call.method === 'GET'
    && call.url.includes('before=')).length, 1);
});

test('PAGE-FIRST-WINDOW: явный выбор читает40, сосед не загружается', { timeout: 10000 }, async (t) => {
  const world = await serverWorld(t, chats(2));
  const view = await world.open();

  view.chat.selectChat('web-page-0');
  await view.chat.ensureChatMessages('web-page-0');
  assert.equal(view.chat.session('web-page-0').messages.length, 40);
  assert.equal(view.chat.isChatMessagesLoaded('web-page-1'), false);
  assert.equal(view.calls.some((call) => call.url === '/api/chat/store/chat/web-page-0'), false);
});

test('PAGE-ARCHIVE-FIRST: первый вход загружает ровно одну порцию', { timeout: 10000 }, async (t) => {
  const records = [...chats(1), ...chats(85).map((chat) => ({

    ...chat,
    id: 'archive-' + chat.id,
    archived: true,

  }))];
  const world = await serverWorld(t, records);
  const view = await world.open();

  assert.equal(view.chat.archived.length, 0);
  await Promise.all([view.chat.ensureChatPage('', true), view.chat.ensureChatPage('', true)]);
  assert.equal(view.chat.list('', true).length, 40);
  assert.equal(view.calls.filter((call) => call.method === 'GET'
    && call.url.includes('page=1') && call.url.includes('archived=1')).length, 1);
});

test('PAGE-MEMBERSHIP: archive/restore сохраняет карточку и cursors обеих групп', async (t) => {
  const world = await serverWorld(t, [...chats(), sampleChat('old-archive', { archived: true })]);
  const view = await world.open();

  await view.chat.ensureChatPage('', true);

  const cursor = view.chat.pageFor('', false).nextCursor;
  const id = 'web-page-0';

  view.chat.deleteChat(id);
  await view.chat._writeChat(id);
  assert.equal(view.chat.list('').some((row) => row.id === id), false);
  assert.equal(view.chat.list('', true).some((row) => row.id === id), true);
  view.chat.restoreArchived(id);
  await view.chat._writeChat(id);
  assert.equal(view.chat.list('').filter((row) => row.id === id).length, 1);
  assert.equal(view.chat.list('', true).some((row) => row.id === id), false);
  assert.equal(view.chat.pageFor('', false).nextCursor, cursor);
});

test('PAGE-QUERY-LATE: поздний A не заменяет результаты B', { timeout: 10000 }, async (t) => {
  const records = chats();

  records[93].messages[0].text = 'уникальное ААА';
  records[94].messages[0].text = 'уникальное БББ';

  const world = await serverWorld(t, records);
  const network = windowApi(world.app);
  const get = network.api.get;
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();

  t.after(() => gate.resolve());
  network.api.get = async (url) => {
    const data = await get(url);

    if (new URL(url, 'http://fixture').searchParams.get('q') === 'ААА') {
      entered.resolve();
      await gate.promise;
    }

    return data;
  };

  const view = await world.open(network);
  const first = view.chat.searchChats('ААА', false);

  await entered.promise;
  await view.chat.searchChats('БББ', false);
  gate.resolve();
  await first;
  assert.deepEqual(view.chat.list('БББ').map((row) => row.id), ['web-page-94']);
  assert.equal(view.chat.search.query, 'БББ');
});

test('PAGE-RETRY: отказ второй страницы сохраняет первую и тот же cursor', async (t) => {
  const world = await serverWorld(t, chats());
  const network = windowApi(world.app);
  const get = network.api.get;
  let broken = true;
  const attempts = [];

  network.api.get = async (url) => {
    if (url.includes('page=1') && url.includes('cursor=')) {
      attempts.push(url);

      if (broken) {
        throw new TypeError('Нет связи');
      }
    }

    return get(url);
  };

  const view = await world.open(network);
  const firstIds = view.chat.list('').map((row) => row.id);
  const cursor = view.chat.pageFor('', false).nextCursor;

  await view.chat.loadChatPage('', false);
  assert.deepEqual(view.chat.list('').map((row) => row.id), firstIds);
  assert.equal(view.chat.pageFor('', false).nextCursor, cursor);
  assert.ok(view.chat.pageFor('', false).error);
  broken = false;
  await view.chat.loadChatPage('', false);
  assert.equal(view.chat.list('').length, 80);
  assert.equal(attempts[0], attempts[1]);
});

test('PAGE-EXPIRED: refresh после410 читает первую страницу без старого cursor', async (t) => {
  const world = await serverWorld(t, chats());
  const network = windowApi(world.app);
  const get = network.api.get;
  let expire = false;
  const requested = [];

  network.api.get = async (url) => {
    requested.push(url);

    if (expire && url.includes('cursor=')) {
      throw Object.assign(new Error('Истёк список'), {
        status: 410, data: { error: 'chat_page_expired' },
      });
    }

    return get(url);
  };

  const view = await world.open(network);
  const ids = view.chat.list('').map((row) => row.id);

  expire = true;
  await view.chat.loadChatPage('', false);
  assert.deepEqual(view.chat.list('').map((row) => row.id), ids);
  assert.equal(view.chat.pageFor('', false).needsRefresh, true);

  // Автовосстановление уже пробует перечитать список само; при вечно истекающем
  // cursor оно оставляет кнопку, не отправляя протухший cursor повторно.
  const pageState = () => view.chat.pageFor('', false);

  for (let i = 0; i < 300 && pageState().loading; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  await new Promise((resolve) => setTimeout(resolve, 5));

  const before = requested.length;

  await view.chat.refreshChatPage('', false);
  assert.equal(requested[before].includes('cursor='), false);
  assert.equal(view.chat.pageFor('', false).needsRefresh, false);
  expire = false;
  await view.chat.loadChatPage('', false);
  assert.equal(view.chat.list('').length, 80);
});

test('PAGE-EXPIRED-AUTO: истёкший cursor перечитывается сам и возвращает глубину списка', async (t) => {
  const world = await serverWorld(t, chats());
  const network = windowApi(world.app);
  const get = network.api.get;
  let expireNextCursor = false;
  const requested = [];

  network.api.get = async (url) => {
    requested.push(url);

    if (expireNextCursor && url.includes('cursor=')) {
      expireNextCursor = false;

      throw Object.assign(new Error('Истёк список'), {
        status: 410, data: { error: 'chat_page_expired' },
      });
    }

    return get(url);
  };

  const view = await world.open(network);

  await view.chat.loadChatPage('', false);
  assert.equal(view.chat.list('').length, 80);

  // Продолжение упирается в истёкший cursor: восстановление запускается само.
  expireNextCursor = true;
  await view.chat.loadChatPage('', false);

  const pageState = () => view.chat.pageFor('', false);

  for (let i = 0; i < 300 && (pageState().needsRefresh || pageState().loading
    || pageState().ids.length < 80); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }

  assert.equal(pageState().needsRefresh, false,
    'кнопка «Обновить» не требуется: список восстановился сам');
  assert.equal(view.chat.list('').length, 80, 'прежняя глубина показанных карточек вернулась');
  assert.equal(pageState().error, '', 'ошибка истёкшего cursor не осталась');
});

test('PAGE-SEND: первый suffix достаточен для одного server-owned хода', { timeout: 10000 }, async (t) => {
  const control = controlledExecutor();
  const records = chats(1);
  const world = await serverWorld(t, records, { executor: control.executor });
  const view = await world.open();
  const id = records[0].id;

  t.after(() => control.runs.forEach((run) => run.release('cleanup')));
  view.chat.selectChat(id);
  await view.chat.ensureChatMessages(id);

  const original = await readChat(world, records[0]);
  const send = view.chat.send(id, 'Проверка порционной отправки');
  const [run] = await control.waitForRuns(1);

  run.release('Порционный ответ');
  await send;
  await waitFor(() => world.events.some((entry) => entry.event === 'chat-done'), { what: 'итог хода' });

  const saved = await readChat(world, records[0]);
  const sent = saved.messages.filter((message) => message.role === 'user'
    && message.text === 'Проверка порционной отправки');

  assert.equal(control.runs.length, 1, 'ход исполнен один раз');
  assert.equal(sent.length, 1, 'реплику записал сервер один раз');
  assert.ok(sent[0].turnId);
  assert.ok(saved.messages.some((message) => message.role === 'assistant'
    && message.text === 'Порционный ответ'), 'итог лежит в ленте без клиентской записи');
  assert.equal(view.calls.some((call) => call.method === 'PUT'), false);
});

test('PAGE-LATE: dispose отменяет older и игнорирует поздний ответ', { timeout: 10000 }, async (t) => {
  const world = await serverWorld(t, chats(1));
  const network = windowApi(world.app);
  const get = network.api.get;
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();
  let signal;

  t.after(() => gate.resolve());
  network.api.get = async (url, options) => {
    const result = await get(url);

    if (url.includes('before=')) {
      signal = options?.signal;
      entered.resolve();
      await gate.promise;
    }

    return result;
  };

  const view = await world.open(network);
  const id = 'web-page-0';

  view.chat.selectChat(id);
  await view.chat.ensureChatMessages(id);

  const session = view.chat.session(id);
  const original = [...session.messages];
  const job = view.chat.loadOlderMessages(id).catch(() => {});

  await entered.promise;
  view.chat.loaded = false;
  view.chat.$dispose();
  assert.ok(signal instanceof AbortSignal);
  assert.equal(signal.aborted, true);

  const count = network.calls.length;

  gate.resolve();
  await job;
  await drain();
  assert.deepEqual(session.messages, original);
  assert.equal(network.calls.length, count);
});

test('PAGE-REOPEN: hidden append читается одним свежим окном после выбора', async (t) => {
  const records = chats(1);
  const world = await serverWorld(t, records);
  const view = await world.open();
  const id = records[0].id;

  view.chat.selectChat(id);

  const surface = view.chat.registerSurface('reopen', { chatId: id, visible: true });

  t.after(() => surface.dispose());
  await view.chat.ensureChatMessages(id);
  surface.update({ chatId: id, visible: false });

  const current = await readChat(world, records[0]);

  current.messages.push({
    role: 'assistant',
    text: 'Ответ в скрытом чате',
    pid: 'hidden-reply'
  });
  await writeChat(world, current);

  const head = (await jsonRequest(world.app, 'GET', `/api/chat/store/head/${id}`)).head;
  const before = view.calls.length;

  await view.chat._pullChat(id, false, head);
  assert.equal(view.calls.slice(before).some((call) => call.url.includes('/store/chat/')), false);
  view.chat.selectChat(id);
  surface.update({ chatId: id, visible: true });
  await view.chat.ensureChatMessages(id, { jumpToLatest: true });
  assert.equal(view.chat.session(id).messages.at(-1).pid, 'hidden-reply');
  assert.equal(view.calls.slice(before).filter((call) => call.method === 'GET'
    && call.url.includes('/store/chat/')).length, 1);
});

test('PAGE-GAP: 80 новых записей не склеиваются с устаревшими40', async (t) => {
  const records = chats(1);
  const world = await serverWorld(t, records);
  const view = await world.open();
  const id = records[0].id;

  view.chat.selectChat(id);
  await view.chat.ensureChatMessages(id);

  const current = await readChat(world, records[0]);

  for (let index = 101; index < 181; index += 1) {
    current.messages.push({
      role: 'assistant',
      text: `Новая ${index}`,
      pid: `gap-${index}`
    });
  }

  await writeChat(world, current);

  const head = (await jsonRequest(world.app, 'GET', `/api/chat/store/head/${id}`)).head;

  await view.chat._pullChat(id, false, head);

  const before = view.calls.length;

  view.chat.selectChat(id);

  const surface = view.chat.registerSurface('gap-reopen', { chatId: id, visible: true });

  t.after(() => surface.dispose());
  await view.chat.ensureChatMessages(id, { jumpToLatest: true });

  const session = view.chat.session(id);

  assert.deepEqual(session.messages, current.messages.slice(141));
  assert.equal(session.messages.length, session.historyWindow.end - session.historyWindow.offset);
  assert.equal(view.calls.slice(before).filter((call) => call.url.includes('before=')).length, 0);
  await view.chat.loadOlderMessages(id);
  assert.deepEqual(session.messages, current.messages.slice(101));
  session.draft = 'Сохранить после разрыва';
  await view.chat._writeChat(id);

  const saved = await readChat(world, records[0]);

  assert.deepEqual(saved.messages, current.messages);
  assert.equal(saved.draft, 'Сохранить после разрыва');
});

test('PAGE-REMOTE-SCOPE: head переносит тот же загруженный скрытый объект', async (t) => {
  const records = chats(2);
  const world = await serverWorld(t, records);
  const view = await world.open();

  await view.chat.ensureChatPage('', true);

  const id = records[0].id;

  view.chat.selectChat(id);
  await view.chat.ensureChatMessages(id);

  const session = view.chat.session(id);
  const messages = session.messages;

  await jsonRequest(world.app, 'PATCH', `/api/chat/store/chat/${id}`, { patch: { archived: true } });

  const head = (await jsonRequest(world.app, 'GET', `/api/chat/store/head/${id}`)).head;
  const before = view.calls.length;

  await view.chat._pullChat(id, true, head);
  assert.equal(view.chat.session(id), session);
  assert.equal(session.messages, messages);
  assert.equal(view.chat.isArchived(id), true);
  assert.equal(view.chat.list('', true).filter((row) => row.id === id).length, 1);
  assert.equal(view.chat.list('').some((row) => row.id === id), false);
  assert.equal(view.calls.slice(before).some((call) => call.url.includes('/store/chat/')), false);
});

test('PAGE-ARCHIVE-LAST-LOADED: 40 из95 не создают новый пустой диалог', async (t) => {
  const records = chats();
  const world = await serverWorld(t, records);
  const view = await world.open();

  t.mock.timers.enable({ apis: ['setTimeout'] });

  const cursor = view.chat.pageFor('', false).nextCursor;

  for (const record of records.slice(0, 40)) {
    view.chat.deleteChat(record.id);
    await view.chat._writeChat(record.id);
  }

  await drain();

  assert.equal(view.chat.sessions.some((session) => (
    !records.some((record) => record.id === session.id)
  )), false);

  const summary = await jsonRequest(world.app, 'POST', '/api/chat/store/changes', {
    known: {},
    onlyKnown: true,
  });

  assert.equal(summary.summary.active, 55);
  assert.equal(view.chat.pageFor('', false).nextCursor, cursor);
  await view.chat.loadChatPage('', false);
  assert.equal(view.chat.list('').length, 40);
});

test('PAGE-SUMMARY-ACK: старый ответ не возвращает unread после подтверждения', {
  timeout: 10000,
}, async (t) => {
  const records = chats();

  records[0].unread = true;
  records[94].unread = true;

  const world = await serverWorld(t, records);
  const network = windowApi(world.app);
  const post = network.api.post;
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();
  let hold = false;

  t.after(() => gate.resolve());
  network.api.post = async (url, body, options) => {
    const data = await post(url, body, options);

    if (url === '/api/chat/store/changes' && hold) {
      hold = false;
      entered.resolve();
      await gate.promise;
    }

    return data;
  };

  const view = await world.open(network);

  hold = true;

  const stale = view.chat._resyncStore();

  await entered.promise;
  assert.equal(view.chat.unreadCount, 2);

  const id = records[0].id;

  view.chat.selectChat(id);
  await view.chat.ensureChatMessages(id);

  const surface = view.chat.registerSurface('read-summary', { chatId: id, visible: true });

  t.after(() => surface.dispose());
  view.chat.markRead(id);
  assert.equal(view.chat.unreadCount, 1);
  await view.chat._writeChat(id);
  assert.equal(view.chat.unreadCount, 1);
  await waitFor(() => view.chat.catalogSummary.unread === 1, { what: 'свежая база ДО старого ответа' });
  assert.equal(view.chat.unreadCount, 1);
  gate.resolve();
  await stale;
  await drain();
  assert.equal(view.chat.catalogSummary.unread, 1);
  assert.equal(view.chat.unreadCount, 1);

  const authoritative = await jsonRequest(world.app, 'POST', '/api/chat/store/changes', {
    known: {}, onlyKnown: true,
  });

  assert.equal(authoritative.summary.unread, 1);
  assert.equal(view.chat.catalogSummary.unread, 1);
  assert.equal(view.chat.list('').some((row) => row.id === records[94].id), false);
});

test('PAGE-SEARCH-CACHE: девятый scope вытесняет старый, возврат читает новую порцию', async (t) => {
  const world = await serverWorld(t, chats());
  const view = await world.open();

  for (let index = 0; index < 9; index += 1) {
    await view.chat.searchChats(`query-${index}`);
  }

  const queries = Object.keys(view.chat.catalogPages).filter((key) => JSON.parse(key)[1]);

  assert.equal(queries.length, 8);
  assert.equal(queries.some((key) => JSON.parse(key)[1] === 'query-0'), false);

  const before = view.calls.length;

  await view.chat.searchChats('query-0');
  assert.equal(view.calls.slice(before).filter((call) => call.url.includes('q=query-0')).length, 1);
});

test('PAGE-META: reconnect обновляет папки и сохраняет местный выбор', async (t) => {
  const world = await serverWorld(t, chats());
  const view = await world.open();
  const remote = { kind: 'path', path: '/synthetic/remote' };
  const local = { kind: 'path', path: '/synthetic/local' };

  await jsonRequest(world.app, 'PUT', '/api/chat/store/meta', {
    defWorkdir: remote,
    recentWorkdirs: [remote],
  });
  await view.chat._resyncStore();
  assert.deepEqual(view.chat.defWorkdir, remote);
  assert.deepEqual(view.chat.recentWorkdirs, [remote]);
  view.chat.defWorkdir = local;
  await view.chat._resyncStore();
  assert.deepEqual(view.chat.defWorkdir, local);
});

for (const source of ['sse', 'head', 'reconnect']) {
  test(`PAGE-FIRST-${source}: обновление скрытой ленты после очистки ждёт открытия окна`, async (t) => {
    const records = chats(1);
    const world = await serverWorld(t, records);
    const view = await world.open();
    const id = records[0].id;

    view.chat.selectChat(id);
    await view.chat.ensureChatMessages(id);
    assert.equal(await view.chat.clearChat(id), true);

    const session = view.chat.session(id);

    assert.equal(session.historyWindow, undefined);
    assert.equal(view.chat._visible(id), false);

    const current = await readChat(world, records[0]);

    await writeChat(world, {
      ...current,
      messages: records[0].messages,
      updatedAt: Date.now(),
    });
    session.draft = 'Набираю ответ';

    const before = view.calls.length;

    if (source === 'reconnect') {
      await view.chat._resyncStore();
    } else {
      const head = source === 'head'
        ? (await jsonRequest(world.app, 'GET', `/api/chat/store/head/${id}`)).head : undefined;

      await view.chat._pullChat(id, false, head);
    }

    const requests = () => view.calls.slice(before)
      .filter((call) => call.method === 'GET' && call.url.includes('/store/chat/'))
      .map((call) => call.url);

    assert.deepEqual(requests(), []);
    assert.deepEqual(session.messages, []);
    assert.equal(session.draft, 'Набираю ответ');

    const surface = view.chat.registerSurface('first-window', { chatId: id, visible: true });

    t.after(() => surface.dispose());
    await view.chat.ensureChatMessages(id, { jumpToLatest: true });
    assert.deepEqual(requests(), [`/api/chat/store/chat/${id}?window=1`]);
    assert.deepEqual(session.messages, records[0].messages.slice(-40));
    assert.equal(session.draft, 'Набираю ответ');
  });
}
