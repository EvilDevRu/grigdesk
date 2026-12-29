import assert from 'node:assert/strict';
import test from 'node:test';

import { parseGeneratedTitle, titlePrompt } from '../../server/src/lib/chat/titlePrompt.ts';
import { createChatTitles } from '../../server/src/lib/chat/titleGeneration.ts';
import {
  chatAppFixture,
  controlledExecutor,
  saveChat,
  TEST_MODEL_REF,
  turnBody,
  waitFor,
} from './helpers/chat-turns.js';

const query = 'Полностью пересобери, обнови и проверь мою локальную установку GrigDesk из ветки dev';
const title = 'Пересобери и проверь GrigDesk';
const reply = JSON.stringify({ title });

test('JSON названия сохраняет действие, четыре слова и номер задачи', () => {
  assert.equal(parseGeneratedTitle(reply), title);
  assert.equal(parseGeneratedTitle('{"title":"  «Проверь   экспорт #123». "}'), 'Проверь экспорт #123');
  assert.equal(parseGeneratedTitle('{"title":"Fix APP-25: C++ parser!"}'), 'Fix APP-25: C++ parser');
  assert.equal(parseGeneratedTitle(JSON.stringify({ title: '𝔛'.repeat(50) })), '𝔛'.repeat(36));

  for (const text of ['Ответ', '{"title":42}', '{"title":""}', '{"title":"<b>HTML</b>"}',
    '{"title":"Сделай", "other":1}', '{"title":"\\u202eСкрытый текст"}']) {
    assert.equal(parseGeneratedTitle(text), '');
  }

  assert.equal(JSON.parse(titlePrompt(query).split('\n').at(-1)), query);
});

test('в лимит запроса входят инструкция, экранирование и целые символы Unicode', () => {
  for (const point of ['a', 'я', '🚀', '"', '\\', '\n', '\u0001']) {
    const prompt = titlePrompt('Начало' + point.repeat(3000) + 'хвост');
    const request = JSON.parse(prompt.split('\n').at(-1));
    const bytes = Buffer.byteLength(prompt);

    assert.ok(bytes <= 960 && bytes > 960 - (Buffer.byteLength(JSON.stringify(point)) - 2));
    assert.ok(request.startsWith('Начало'));
    assert.ok(Array.from(request.slice(6)).every((character) => character === point));
  }
});

/**
 * Два транспорта завершаются независимо. Оба используют один фиктивный каталог,
 * внешняя модель и настоящие настройки машины в проверке не участвуют.
 */
async function setup(t, settings, extra = {}, efforts = ['low', 'high']) {
  const calls = [];
  const answer = Promise.withResolvers();
  const control = controlledExecutor();
  const prefs = { chatTitle: settings };
  const chatKey = 'chat-title-test';
  const url = '/api/chat/store/chat/' + chatKey;

  Object.assign(control.executor, {
    untrustedInput: { text: true },
    runUntrusted(input) {
      calls.push(input);

      return answer.promise;
    },
  });

  const { app, events } = await chatAppFixture(t, {
    executor: control.executor,
    prefs,
    modelsRegistry: async () => ({
      [TEST_MODEL_REF.provider]: [{ id: TEST_MODEL_REF.model, efforts }],
    }),
  });
  const create = await app.inject({
    method: 'PATCH',
    url,
    payload: {
      patch: {
        title: 'Новый чат',
        modelRef: TEST_MODEL_REF,
        ...extra,
      },
      expectedRevision: 0,
    },
  });

  assert.equal(create.statusCode, 200, create.body);

  const read = async () => (await app.inject(url)).json().chat;
  const post = (turn, text) => app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: turnBody(chatKey, turn, text, { context: { page: 'Контекст страницы', path: '/chats' } }),
  });

  return {
    app,
    events,
    answer,
    calls,
    control,
    post,
    read,
    prefs,
    url,
  };
}

test('Qt без флага сразу получает отрывок и отдельное название до первого ответа', async (t) => {
  const { events, answer, calls, control, post, read } = await setup(t);

  assert.equal((await post('turn-qt-title-1', query)).statusCode, 202);

  const [first] = await control.waitForRuns(1);
  const started = await read();
  const input = await waitFor(() => calls[0]);

  assert.equal(started.title, Array.from(query).slice(0, 59).join('').trimEnd() + '…');
  assert.doesNotMatch(first.message, /GRIGDESK_CHAT_TITLE/);
  assert.equal(input.model, TEST_MODEL_REF.model);
  assert.equal(input.effort, 'low');
  assert.equal(input.message, titlePrompt(query));
  assert.equal(input.outputSchema.properties.title.maxLength, 36);

  for (const field of ['cwd', 'sessionId', 'images', 'tools', 'attachments', 'workspaceAccess']) {
    assert.equal(Object.hasOwn(input, field), false);
  }

  answer.resolve({ reply });
  await waitFor(() => events.some(({ event, data }) => event === 'chat-store' && data.head?.title === title));

  const named = await read();

  assert.equal(named.title, title);
  assert.equal(named.updatedAt, started.updatedAt);
  assert.equal(named.unread, started.unread);
  assert.equal(named.messages.filter((row) => row.role === 'user').length, 1);

  assert.equal((await post('turn-qt-title-1', query)).statusCode, 202);
  assert.equal((await post('turn-qt-title-2', 'Другая тема')).statusCode, 202);
  first.release('Готово.');

  const [, second] = await control.waitForRuns(2);

  second.release('Готово.');
  await waitFor(() => events.filter(({ event }) => event === 'chat-done').length === 2);
  assert.equal(calls.length, 1);
  assert.equal((await read()).title, title);
});

test('основной ответ не ждёт заголовка и не заменяет его своими метаданными', async (t) => {
  const { events, answer, control, post, read } = await setup(t);

  await post('turn-title-late', 'Проверь документы');

  const [run] = await control.waitForRuns(1);

  run.release('Готово', { title: 'Постороннее название' });
  await waitFor(() => events.some(({ event }) => event === 'chat-done'));
  assert.equal((await read()).title, 'Проверь документы');

  answer.resolve({ reply: '{"title":"Проверь документацию"}' });
  await waitFor(async () => (await read()).title === 'Проверь документацию');

  const saved = await read();

  assert.equal(saved.messages.at(-1).text, 'Готово');
  assert.equal(saved.unread, true);
});

test('ручное имя отменяет генерацию и защищено от опоздавшего ответа', async (t) => {
  const { app, url, answer, calls, control, post, read, events } = await setup(t);

  await post('turn-title-rename', query);

  const [run] = await control.waitForRuns(1);
  const input = await waitFor(() => calls[0]);
  const saved = await app.inject({
    method: 'PATCH',
    url,
    payload: { patch: { title: 'Моё название' } },
  });

  assert.equal(saved.statusCode, 200);
  assert.equal(input.signal.aborted, true);
  answer.resolve({ reply });
  run.release('Готово.');
  await waitFor(() => events.some(({ event }) => event === 'chat-done'));
  assert.equal((await read()).title, 'Моё название');
});

for (const action of ['clear', 'delete']) {
  test('запоздавшее название не восстанавливает прежнюю историю после ' + action, async (t) => {
    const { app, url, answer, calls, control, post, read, events } = await setup(t);

    await post('turn-title-' + action, query);

    const [run] = await control.waitForRuns(1);
    const input = await waitFor(() => calls[0]);

    run.release('Готово.');
    await waitFor(() => events.some(({ event }) => event === 'chat-done'));

    const response = await waitFor(async () => {
      const request = action === 'clear'
        ? { method: 'POST', url: url + '/clear' } : { method: 'DELETE', url };
      const result = await app.inject(request);

      return result.statusCode === 409 ? null : result;
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.equal(input.signal.aborted, true);
    answer.resolve({ reply });
    await new Promise(setImmediate);
    assert.ok(!events.some(({ event, data }) => event === 'chat-store' && data.head?.title === title));

    if (action === 'clear') {
      const chat = await read();

      assert.equal(chat.messages.length, 0);
      assert.notEqual(chat.title, title);
    } else {
      assert.equal((await app.inject(url)).statusCode, 404);
    }
  });
}

test('если low недоступен, модель использует штатный уровень, а отключение защищает имя', async (t) => {
  const { prefs, answer, calls, control, post, read, events } = await setup(t, undefined, {}, ['medium']);

  await post('turn-title-disable-in-flight', 'Проверь документы');

  const [run] = await control.waitForRuns(1);
  const input = await waitFor(() => calls[0]);

  assert.equal(input.effort, undefined);
  assert.deepEqual(input.providerSettings, {});
  prefs.chatTitle = { enabled: false };
  answer.resolve({ reply });
  run.release('Готово.');
  await waitFor(() => events.some(({ event }) => event === 'chat-done'));
  assert.equal((await read()).title, 'Проверь документы');
});

test('ошибка вспомогательной модели сохраняет отрывок и успешный ответ', async (t) => {
  const { answer, calls, control, post, read, events } = await setup(t);

  await post('turn-title-transport-failure', 'Проверь документы');

  const [run] = await control.waitForRuns(1);

  await waitFor(() => calls[0]);
  answer.reject(new Error('Ошибка исполнителя'));
  run.release('Готово.');
  await waitFor(() => events.some(({ event }) => event === 'chat-done'));

  const chat = await read();

  assert.equal(chat.title, 'Проверь документы');
  assert.equal(chat.messages.at(-1).text, 'Готово.');
});

for (const [label, settings, extra] of [
  ['выключен', { enabled: false }, {}],
  ['ручное имя', undefined, { title: 'Ручное имя' }],
  ['нет выбранной модели', { modelRef: { provider: 'lost', model: 'missing' } }, {}],
]) {
  test('дополнительный запуск пропускается, если ' + label, async (t) => {
    const { control, calls, post, events, read } = await setup(t, settings, extra);

    await post('turn-title-disabled', 'Проверь документы');

    const [run] = await control.waitForRuns(1);

    assert.doesNotMatch(run.message, /GRIGDESK_CHAT_TITLE/);
    run.release('Готово.');
    await waitFor(() => events.some(({ event }) => event === 'chat-done'));
    assert.equal(calls.length, 0);
    assert.equal((await read()).title, extra.title || 'Проверь документы');
  });
}

test('независимая модель получает выбранные параметры, а недоступная скорость не подменяется', async () => {
  const calls = [];
  const ref = { provider: 'other', model: 'team/a:b' };
  const settings = {
    modelRef: ref,
    effort: 'medium',
    speed: 'fast',
  };
  const model = {
    id: ref.model,
    efforts: ['medium'],
    chatSpeedModes: ['standard', 'fast'],
  };
  const saved = [];
  const skipped = [];
  const executor = {
    untrustedInput: { text: true },
    chatSpeed: {
      modes: ['standard', 'fast'],
      apply: (options, speed) => ({ ...options, chatSpeedMode: speed }),
    },
    async runUntrusted(options) {
      calls.push(options);

      return { reply };
    },
  };
  const service = createChatTitles({
    writer: {
      /**
       * Проигрываем один и тот же ответ на разных снимках истории.
       * Писать допустимо только в неизменившийся безымянный чат.
       */
      async mutateChat(id, update) {
        const original = { autoTitle: query, title: query };

        saved.push(update(original, true));
        skipped.push(
          update({ ...original, manualTitle: true }, true),
          update({ ...original, taskId: '42' }, true),
          update({ ...original, historyClearId: 'new' }, true),
          update({ ...original, title: 'Переименован' }, true),
          update(original, false),
        );
      },
    },
    config: {},
    settings: () => settings,
    modelsRegistry: async () => ({ [ref.provider]: [model] }),
    executorResolver: async (id) => id === ref.provider ? executor : null,
    warn() {},
  });
  const job = {
    chatKey: 'chat',
    message: query,
    provisional: query,
    generation: '',
    modelRef: TEST_MODEL_REF,
  };

  service.start(job);
  await waitFor(() => saved.length === 1);
  assert.deepEqual(saved[0], { title, autoTitle: title });
  assert.deepEqual(skipped, [null, null, null, null, null]);
  assert.equal(calls[0].model, ref.model);
  assert.equal(calls[0].effort, 'medium');
  assert.deepEqual(calls[0].providerSettings, { chatSpeedMode: 'fast' });

  model.chatSpeedModes = ['standard'];
  service.start(job);
  await new Promise(setImmediate);
  settings.speed = 'standard';
  settings.effort = 'high';
  service.start(job);
  await new Promise(setImmediate);
  settings.effort = 'medium';
  executor.untrustedInput.text = false;
  service.start(job);
  await new Promise(setImmediate);
  service.start({ ...job, message: '' });
  service.close();
  assert.equal(calls.length, 1);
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

  assert.equal(head.json().head.title, 'Исправь экспорт отчёта');
  assert.equal(window.json().chat.title, 'Исправь экспорт отчёта');

  for (const title of ['Новый чат', '']) {
    const saved = await app.inject({
      method: 'PATCH',
      url,
      payload: { patch: { title } },
    });

    assert.equal(saved.statusCode, 200, saved.body);
    assert.equal((await app.inject(url)).json().chat.title, title || 'Исправь экспорт отчёта');
  }
});
