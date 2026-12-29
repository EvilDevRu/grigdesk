import assert from 'node:assert/strict';
import { seedChatFile } from './helpers/chat-turns.js';
import test from 'node:test';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import chatModule from '../../server/src/modules/chat/index.ts';
import { controlDriver, taskSourceFixture } from './helpers/trackerMulti.js';
import { factoryLaunchFixture } from './helpers/factoryLaunch.js';

const requireFromServer = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = requireFromServer('fastify');

// Чат с выбранной задачей обязан получать её тикет в конверте сообщения: выбор
// задачи влиял только на cwd, и агент не видел, о чём задача, пока человек не
// вставлял текст руками. Тикет читается из server-owned хранилища (ticketsDir).
async function apiFixture(t, { executor, ticket = null, tracker = null } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-chat-ticket-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const ticketsDir = path.join(root, 'tickets');
  await fs.mkdir(ticketsDir, { recursive: true });
  if (ticket) {
    await fs.writeFile(
      path.join(ticketsDir, `t${ticket.taskId}.ticket.json`),
      JSON.stringify(ticket),
      'utf8',
    );
  }
  const app = Fastify({ logger: false });
  app.decorate('sse', { broadcast() {} });
  const config = {
    chatsDir: path.join(root, 'chats'),
    chatStoreLegacyPath: path.join(root, 'legacy.json'),
    chatBindingsDir: path.join(root, 'bindings'),
    rootDir: root,
    factoryHome: root,
    ticketsDir,
    port: 18140,
  };

  app.chatConfig = config;

  await app.register(chatModule, {
    config,
    tracker,
    factoryState: { async readEnv() { return { WORKSPACE_MODE: 'isolated' }; } },
    prefs: {
      read() {
        return { providerSettings: {}, chatAutoCompactWindow: 0 };
      }
    },
    claudeAuth: null,
    internalToken: 'test',
    modelsRegistry: async () => ({ claude: [{ id: 'claude-test', efforts: [] }] }),
    executorResolver: async () => executor,
  });
  t.after(() => app.close());
  return { app };
}

async function saveClaudeChat(app, id, taskId = null) {
  const response = await seedChatFile(app, {
        id,
        taskId,
        modelRef: { provider: 'claude', model: 'claude-test' },
        messages: [],
        createdAt: Date.UTC(2026, 7, 1),
        updatedAt: Date.UTC(2026, 7, 1),
        revision: 0,
      });
  assert.equal(response.statusCode, 200);
}

function capturingExecutor(captured) {
  return {
    id: 'claude',
    async run(options) {
      captured.message = options.message;
      return { reply: 'принято', steps: [], sessionId: 's1', cost: 0 };
    },
  };
}

const TICKET = {
  schema: 1,
  taskId: '44',
  title: 'Проверить сохранение настройки',
  description: 'Настройка сбрасывается после обновления страницы.',
  acceptanceCriteria: ['Настройка сохраняется', 'Остальные поля не меняются'],
  sourceUrl: 'http://127.0.0.1:8140/api/tasks/44',
};

test('чат по задаче получает тикет в конверте сообщения', async (t) => {
  const captured = {};
  const { app } = await apiFixture(t, { executor: capturingExecutor(captured), ticket: TICKET });

  await saveClaudeChat(app, 'task-chat', '44');

  const run = await app.inject({
    method: 'POST',
    url: '/api/tasks/44/chat',
    payload: {
      chatKey: 'task-chat',
      modelRef: { provider: 'claude', model: 'claude-test' },
      model: 'claude-test',
      message: 'починишь?',
    },
  });

  assert.equal(run.statusCode, 200);
  assert.match(captured.message, /\[Задача чата\]/);
  assert.match(captured.message, /задача #44: «Проверить сохранение настройки»/);
  assert.match(captured.message, /Настройка сбрасывается после обновления страницы\./);
  assert.match(captured.message, /1\. Настройка сохраняется/);
  assert.match(captured.message, /2\. Остальные поля не меняются/);
  assert.match(captured.message, /\[\/Задача чата\]/);
  assert.ok(
    captured.message.indexOf('[/Задача чата]') < captured.message.indexOf('починишь?'),
    'конверт задачи идёт перед текстом пользователя',
  );
});

test('задача без тикета не роняет ход и не добавляет конверт', async (t) => {
  const captured = {};
  const { app } = await apiFixture(t, { executor: capturingExecutor(captured) });

  await saveClaudeChat(app, 'no-ticket-chat', '44');

  const run = await app.inject({
    method: 'POST',
    url: '/api/tasks/44/chat',
    payload: {
      chatKey: 'no-ticket-chat',
      modelRef: { provider: 'claude', model: 'claude-test' },
      model: 'claude-test',
      message: 'свободный вопрос',
    },
  });

  assert.equal(run.statusCode, 200);
  assert.doesNotMatch(captured.message, /\[Задача чата\]/);
});

test('свободный чат без задачи конверт тикета не получает', async (t) => {
  const captured = {};
  const { app } = await apiFixture(t, { executor: capturingExecutor(captured), ticket: TICKET });
  await saveClaudeChat(app, 'free-chat');

  const run = await app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: {
      chatKey: 'free-chat',
      modelRef: { provider: 'claude', model: 'claude-test' },
      model: 'claude-test',
      message: 'просто вопрос',
    },
  });

  assert.equal(run.statusCode, 200);
  assert.doesNotMatch(captured.message, /\[Задача чата\]/);
});

test('длинное описание обрезается с указанием файла тикета', async (t) => {
  const captured = {};
  const longTicket = { ...TICKET, description: `начало ${'x'.repeat(7000)} конец` };
  const { app } = await apiFixture(t, { executor: capturingExecutor(captured), ticket: longTicket });

  await saveClaudeChat(app, 'long-ticket-chat', '44');

  const run = await app.inject({
    method: 'POST',
    url: '/api/tasks/44/chat',
    payload: {
      chatKey: 'long-ticket-chat',
      modelRef: { provider: 'claude', model: 'claude-test' },
      model: 'claude-test',
      message: 'вопрос',
    },
  });

  assert.equal(run.statusCode, 200);
  assert.match(captured.message, /\[описание обрезано; полный текст: .*t44\.ticket\.json\]/);
  assert.doesNotMatch(captured.message, /конец/);
});

const modelRef = { provider: 'claude', model: 'claude-test' };
const cardUrl = '/api/chat/store/chat/discussion';

/**
 * Создание и первый ход проходят через разные запросы обычного клиента.
 * Ни внешний текст, ни тикет одноимённой попытки не подставляем в PATCH.
 */
function openDiscussion(app, boardTask, extra = {}) {
  const patch = {
    title: 'Проверка карточки',
    boardTask,
    workdir: { kind: 'grigdesk' },
    modelRef,
    ...extra,
  };

  return app.inject({
    method: 'PATCH',
    url: cardUrl,
    payload: { patch, expectedRevision: 0 },
  });
}

function sendDiscussion(app, message) {
  return app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: {
      chatKey: 'discussion',
      modelRef,
      model: modelRef.model,
      message,
    },
  });
}

/**
 * Задача A не является основной. Комментарии, вложение и даже заголовок
 * отличают её от B и от старого локального тикета с тем же номером.
 */
async function discussionFixture(t, captured) {
  const fx = await taskSourceFixture(t);
  const card = {
    id: '42',
    source: fx.a.source,
    generation: fx.a.generation,
  };
  const detail = { title: 'Фильтры каталога', description: 'Сохранять при возврате.' };

  await controlDriver(fx, 'fixture-a', {
    detail,
    comments: [
      {
        text: 'Только на телефоне',
        author: 'Анна',
        isSystem: false,
      },
      { text: 'Служебное событие', isSystem: true },
    ],
    attachments: [{ name: 'пример.png', url: 'https://private.fixture/file' }],
  });

  const { app } = await apiFixture(t, {
    tracker: fx.tracker,
    ticket: { ...TICKET, taskId: card.id },
    executor: capturingExecutor(captured),
  });

  return {
    app,
    fx,
    card,
    detail,
  };
}

test('обсуждение с доски открывается без хода и читает её актуальную карточку', async (t) => {
  const captured = {};
  const { app, fx, card } = await discussionFixture(t, captured);
  const created = await openDiscussion(app, card);

  assert.equal(created.statusCode, 200, created.body);
  assert.deepEqual(created.json().head.boardTask, card);
  assert.equal(created.json().head.taskId ?? null, null);
  assert.deepEqual(captured, {});

  const saved = await app.inject(cardUrl);

  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual(saved.json().chat.boardTask, card);
  assert.deepEqual(saved.json().chat.messages, []);

  const result = await sendDiscussion(app, 'Пока обсуждаем');

  assert.equal(result.statusCode, 200, result.body);
  assert.match(captured.message, /Фильтры каталога/);
  assert.match(captured.message, /Сохранять при возврате/);
  assert.match(captured.message, /Только на телефоне/);
  assert.match(captured.message, /пример\.png/);
  assert.match(captured.message, /pipeline launch-options/);
  assert.match(captured.message, /Пока обсуждаем/);
  assert.doesNotMatch(captured.message, /Служебное событие|private\.fixture|fixture-b|сброс|Настройка/);

  await controlDriver(fx, 'fixture-a', {
    detail: { title: 'Новая постановка', description: 'Текст изменился' },
    pageError: 'Не удалось прочитать страницу',
  });

  const next = await sendDiscussion(app, 'Обнови данные');

  assert.equal(next.statusCode, 200, next.body);
  assert.match(captured.message, /Новая постановка/);
  assert.match(captured.message, /Комментарии и вложения не удалось прочитать/);
});

test('привязка отклоняет неоднозначный источник, смену владельца и одновременный taskId', async (t) => {
  const captured = {};
  const { app, card, fx } = await discussionFixture(t, captured);

  for (const [changes, status] of [
    [{ source: 'fixture-a' }, 400],
    [{ source: 'fixture--a@' + 'a'.repeat(64) }, 400],
    [{ source: 'own@' + 'a'.repeat(64) }, 400],
    [{ id: '042' }, 400],
    [{ id: '0' }, 400],
    [{ source: 'fixture-a@' + 'a'.repeat(64) }, 409],
    [{ generation: card.generation + 1 }, 409],
  ]) {
    const response = await openDiscussion(app, { ...card, ...changes });

    assert.equal(response.statusCode, status, response.body);
  }

  const conflict = await openDiscussion(app, card, { taskId: card.id });

  assert.equal(conflict.statusCode, 400, conflict.body);
  assert.equal((await openDiscussion(app, card)).statusCode, 200);

  const changed = await app.inject({
    method: 'PATCH',
    url: cardUrl,
    payload: { patch: { boardTask: { ...card, source: fx.b.source }, modelRef } },
  });

  assert.equal(changed.statusCode, 409, changed.body);
  await controlDriver(fx, 'fixture-a', { detailError: 'Нет доступа' });

  const failure = await sendDiscussion(app, 'Что в задаче?');

  assert.equal(failure.statusCode, 409, failure.body);
  assert.deepEqual(captured, {});
});

test('передача из чата сохраняет оригинал и согласованные критерии без истории диалога', async (t) => {
  const captured = {};
  const { app, card, detail, fx } = await discussionFixture(t, captured);
  const created = await openDiscussion(app, card);

  assert.equal(created.statusCode, 200, created.body);

  const turn = await sendDiscussion(app, 'Личные заметки. Отправляй на конвейер.');

  assert.equal(turn.statusCode, 200, turn.body);

  const address = JSON.parse(captured.message.split('Адрес задачи GrigDesk (JSON)\n')[1].split('\n')[0]);

  assert.equal(address.id, card.id);
  assert.equal(address.source, card.source);
  assert.match(address.expectedTask, /^[a-f0-9]{64}$/);

  const launch = await factoryLaunchFixture(t, { sourceFixture: fx });
  const query = new URLSearchParams({
    source: card.source,
    profile: 'demo',
    stamp: '1',
  });
  const options = await launch.app.inject('/api/tasks/42/launch-options?' + query);

  assert.equal(options.statusCode, 200, options.body);

  const { profile, defaultRoute, expectedLaunch, catalogHash } = options.json();
  const payload = {
    profile,
    route: defaultRoute,
    expectedLaunch,
    expectedCatalogHash: catalogHash,
    source: card.source,
    expectedTask: address.expectedTask,
    acceptanceCriteria: ['На телефоне выбранные фильтры сохраняются'],
  };
  const send = (patch) => launch.app.inject({
    method: 'POST',
    url: '/api/tasks/42/launch',
    payload: { ...payload, ...patch },
  });

  for (const change of [{ title: 'Подмена' }, { description: '' }, { acceptanceCriteria: [' '] }]) {
    const invalid = await send(change);

    assert.equal(invalid.statusCode, 400, invalid.body);
    assert.equal(invalid.json().error, 'bad_task_handoff');
  }

  await controlDriver(fx, 'fixture-a', { detail: { ...detail, description: 'Другая задача' } });

  const stale = await send({});

  assert.equal(stale.statusCode, 409, stale.body);
  assert.equal(stale.json().error, 'tracker_task_changed');
  await assert.rejects(fs.access(launch.systemdCalls), { code: 'ENOENT' });

  await controlDriver(fx, 'fixture-a', { detail });

  const result = await send({});

  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().outcome, 'launched');

  const file = path.join(launch.config.ticketsDir, 't42.ticket.json');
  const ticket = JSON.parse(await fs.readFile(file, 'utf8'));

  assert.equal(ticket.title, detail.title);
  assert.ok(ticket.description.startsWith(detail.description));
  assert.match(ticket.description, /Только на телефоне/);
  assert.doesNotMatch(ticket.description, /Личные заметки|Отправляй|Служебное событие/);
  assert.deepEqual(ticket.acceptanceCriteria, payload.acceptanceCriteria);
  assert.equal(ticket.sourceUrl, await fx.tracker.forDriver('fixture-a').sourceUrl('42'));
});
