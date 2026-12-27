import assert from 'node:assert/strict';
import test from 'node:test';

import {
  finishChatTitleHook,
  normalizeChatTitle,
  visibleChatTitleStep,
  withChatTitleHook,
} from '../../server/src/lib/chat/titleHook.ts';

import {
  chatAppFixture,
  controlledExecutor,
  saveChat,
  TEST_MODEL_REF,
  turnBody,
  waitFor,
} from './helpers/chat-turns.js';

test('хук добавляется только к первому ходу, не создавая отдельного запроса', () => {
  assert.equal(withChatTitleHook('Проверь авторизацию', false), 'Проверь авторизацию');
  const prompt = withChatTitleHook('Проверь авторизацию', true);
  assert.match(prompt, /GRIGDESK_CHAT_TITLE/);
  assert.match(prompt, /два или три слова/i);
  assert.match(prompt, /^Проверь авторизацию/);
  assert.match(prompt, /\[\/Служебный хук GrigDesk\]$/);
});

test('семантическое название извлекается, а служебный маркер исчезает из ответа и шагов', () => {
  const result = finishChatTitleHook({
    reply: 'Авторизация исправлена.\n\n[[GRIGDESK_CHAT_TITLE|Исправление Ошибки Авторизации]]',
    steps: [
      { k: 'think', text: 'Проверяю код.' },
      { k: 'text', text: 'Готово.\n[[GRIGDESK_CHAT_TITLE|Исправление Ошибки Авторизации]]' },
    ],
  }, true);

  assert.equal(result.title, 'Исправление Ошибки Авторизации');
  assert.equal(result.reply, 'Авторизация исправлена.');
  assert.deepEqual(result.steps, [
    { k: 'think', text: 'Проверяю код.' },
    { k: 'text', text: 'Готово.' },
  ]);
  assert.doesNotMatch(JSON.stringify(result), /GRIGDESK_CHAT_TITLE/);
});

test('в протокол проходит только безопасное название из двух или трёх слов', () => {
  assert.equal(normalizeChatTitle('вход OAuth'), 'Вход OAuth');
  assert.equal(normalizeChatTitle('Вход'), '');
  assert.equal(normalizeChatTitle('Ремонт OAuth callback'), 'Ремонт OAuth callback');
  assert.equal(normalizeChatTitle('слишком много слов в названии'), '');
  assert.equal(normalizeChatTitle('<b>Опасная HTML вставка</b>'), '');

  const invalid = finishChatTitleHook({
    reply: 'Обычный ответ.\n[[GRIGDESK_CHAT_TITLE|Слишком Длинное Имя Чата]]',
    steps: [],
  }, true);
  assert.equal(invalid.reply, 'Обычный ответ.');
  assert.equal(invalid.title, undefined);
});

test('маркер без пользовательского текста не создаёт пустой шаг', () => {
  assert.equal(visibleChatTitleStep({
    k: 'text',
    text: '[[GRIGDESK_CHAT_TITLE|Краткое Имя Чата]]',
  }, true), null);
});

test('в обычных ходах похожий текст не считается служебным протоколом', () => {
  const result = finishChatTitleHook({
    reply: 'Пример: [[GRIGDESK_CHAT_TITLE|Краткое Имя Чата]]',
    steps: [],
  }, false);
  assert.match(result.reply, /GRIGDESK_CHAT_TITLE/);
  assert.equal(result.title, undefined);
});

test('маркер названия очищается из SSE и ленты блока до переноса финала', async (t) => {
  const { executor, waitForRuns } = controlledExecutor();
  const { app, events } = await chatAppFixture(t, { executor });
  const chatKey = 'chat-title-fixture';
  const assistantMessageId = 'assistant-title-final';
  const reply = 'Документы проверены.\n[[GRIGDESK_CHAT_TITLE|Проверка Трёх Документов]]';

  await saveChat(app, chatKey, { extra: { title: '' } });

  const started = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(chatKey, 'turn-title-fixture', 'Проверь документы.', { requestTitle: true }),
  });

  assert.equal(started.statusCode, 202, started.body);

  const [run] = await waitForRuns(1);

  await run.options.onAssistantMessage({
    assistantMessageId,
    text: reply,
    sourceRevision: 1,
    complete: true,
  });

  const published = events.find((event) => event.event === 'assistant-block');

  assert.equal(published.data.text, 'Документы проверены.');
  assert.equal(published.data.complete, true);

  const page = await app.inject({
    method: 'GET',
    url: `/api/chat/in-turn?chatKey=${chatKey}&runId=${published.data.runId}`,
  });

  assert.equal(page.statusCode, 200, page.body);
  assert.equal(page.json().entries[0].text, 'Документы проверены.');

  run.release(reply, { assistantMessageId });

  // Финал — запись ленты: сервер сам дописал итог и слил его с показанным блоком.
  const final = await waitFor(async () => {
    const response = await app.inject({ method: 'GET', url: `/api/chat/store/chat/${chatKey}` });
    const messages = response.json()?.chat?.messages || [];

    return messages.find((item) => item.turnId === 'turn-title-fixture'
      && item.role === 'assistant');
  }, { what: 'финал с очищенным названием в ленте' });

  assert.equal(final.text, 'Документы проверены.');
  assert.equal(final.assistantMessageId, assistantMessageId);

  const head = await app.inject({ method: 'GET', url: `/api/chat/store/head/${chatKey}` });

  assert.equal(head.json().head.title, 'Проверка Трёх Документов');
});

for (const rename of [false, true]) {
  test(`автоназвание заменяет только временное имя, переименование=${rename}`, async (t) => {
    const { executor, waitForRuns } = controlledExecutor();
    const { app, events } = await chatAppFixture(t, { executor });
    const chatKey = 'chat-title-rename';
    const url = '/api/chat/store/chat/' + chatKey;

    await saveChat(app, chatKey, { title: 'Документы' });

    const response = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: turnBody(chatKey, 'turn-title-rename', 'Документы', {
        requestTitle: true,
        provisionalTitle: 'Документы',
      }),
    });

    assert.equal(response.statusCode, 202);

    const [run] = await waitForRuns(1);

    if (rename) {
      const saved = await app.inject({
        method: 'PATCH',
        url,
        payload: { patch: { title: 'Моё название' } },
      });

      assert.equal(saved.statusCode, 200);
    }

    run.release('Готово.\n[[GRIGDESK_CHAT_TITLE|Проверка Трёх Документов]]');
    await waitFor(() => events.some(({ event }) => event === 'chat-done'));
    assert.equal((await app.inject(url)).json().chat.title,
      rename ? 'Моё название' : 'Проверка Трёх Документов');
  });
}

test('первый запрос Qt без флага даёт тему сразу, модель уточняет её один раз', async (t) => {
  const { executor, waitForRuns } = controlledExecutor();
  const { app, events } = await chatAppFixture(t, { executor });
  const chatKey = 'title-qt-first';
  const url = '/api/chat/store/chat/' + chatKey;
  const create = await app.inject({
    method: 'PATCH',
    url,
    payload: {
      patch: { title: 'Новый чат', modelRef: TEST_MODEL_REF },
      expectedRevision: 0,
    },
  });

  assert.equal(create.statusCode, 200, create.body);
  assert.equal(create.json().head.title, '');

  const post = (turn, text) => app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(chatKey, turn, text),
  });

  assert.equal((await post('turn-qt-title-1', 'Проверь поиск задач')).statusCode, 202);

  const [first] = await waitForRuns(1);

  assert.match(first.message, /GRIGDESK_CHAT_TITLE/);
  assert.equal((await app.inject(url)).json().chat.title, 'Поиск задач');
  assert.equal((await post('turn-qt-title-2', 'Другая тема')).statusCode, 202);
  first.release('Готово.\n[[GRIGDESK_CHAT_TITLE|Поиск карточек]]');

  const [, second] = await waitForRuns(2);

  assert.doesNotMatch(second.message, /GRIGDESK_CHAT_TITLE/);
  second.release('Готово.');
  await waitFor(() => events.filter(({ event }) => event === 'chat-done').length === 2);
  assert.equal((await app.inject(url)).json().chat.title, 'Поиск карточек');
});

test('прежняя заглушка Qt заменяется в каталоге и в окне без первой реплики', async (t) => {
  const { app } = await chatAppFixture(t, { executor: controlledExecutor().executor });
  const chatKey = 'old-qt-title';
  const url = '/api/chat/store/chat/' + chatKey;

  await saveChat(app, chatKey, {
    title: 'New chat',
    messages: [
      { role: 'user', text: 'Исправь экспорт отчёта' },
      { role: 'assistant', text: 'Готово' },
    ],
  });

  const head = await app.inject('/api/chat/store/head/' + chatKey);
  const window = await app.inject(url + '?window=1&limit=1');

  assert.equal(head.json().head.title, 'Экспорт отчёта');
  assert.equal(window.json().chat.title, 'Экспорт отчёта');

  for (const title of ['Новый чат', '']) {
    const saved = await app.inject({
      method: 'PATCH',
      url,
      payload: { patch: { title } },
    });

    assert.equal(saved.statusCode, 200, saved.body);
    assert.equal((await app.inject(url)).json().chat.title, title || 'Экспорт отчёта');
  }
});
