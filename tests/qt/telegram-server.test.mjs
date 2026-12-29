import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { InboxCoordinator } from '../../server/src/lib/inbox/coordinator.ts';
import { InboxRefCodec } from '../../server/src/lib/inbox/identity.ts';
import { InboxStateStore } from '../../server/src/lib/inbox/stateStore.ts';
import { InboxTaskService } from '../../server/src/lib/inbox/taskService.ts';
import {
  telegramActivationCodec,
  telegramActivationMarker,
} from '../../server/src/lib/telegram/activation.ts';
import { TelegramArchiveStore } from '../../server/src/lib/telegram/archiveStore.ts';
import { createTelegramInboxChannel } from '../../server/src/lib/telegram/inboxChannel.ts';
import { TelegramRulesStore } from '../../server/src/lib/telegram/rulesStore.ts';
import inboxModule from '../../server/src/modules/inbox/index.ts';
import telegramModule from '../../server/src/modules/telegram/index.ts';
import {
  TelegramModuleCredentials,
  telegramModuleConnection,
} from '../server/helpers/telegram-account-module.js';

const requireFromServer = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = requireFromServer('fastify');
const binary = process.env.GRIGDESK_QT_TEST_TELEGRAM;
const run = promisify(execFile);
const chatId = -1001456723987;
const threadId = 812;
const botId = 7123456789;
const accountRef = 'acc_telegram_module_fixture_0001';
const listProjects = async () => ['store'];

// Загрузка вложений не требуется. Выход за пределы подготовленного
// архива даже при ошибке клиента должен провалить тест.
function forbidden() {
  assert.fail('Внешнее действие в тесте Qt');
}

/**
 * У окна свой временный ключ. Запросы к серверу разрешены только с выданной
 * сессией, а папка реального пользователя в этом процессе не используется.
 */
function login(app, key) {
  const cookie = 'grigdesk_sid=' + randomBytes(24).toString('base64url');

  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-GrigDesk-Api', '0.1');

    if (request.url === '/api/auth/state' && !request.headers['x-grigdesk-window-key']) {
      return reply.send({
        method: 'window-key',
        configured: true,
        authenticated: request.headers.cookie === cookie,
      });
    }
    if (request.url === '/api/auth/window-session?short=1'
        && request.headers['x-grigdesk-window-key'] === key) {
      reply.header('Set-Cookie', cookie + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=120');

      return reply.send({});
    }
    if (request.headers.cookie !== cookie || request.headers['x-grigdesk-window-key']) {
      return reply.code(403).send({});
    }
    if (request.method !== 'GET' && request.headers.origin !== 'http://' + request.headers.host) {
      return reply.code(403).send({});
    }
  });
}

/**
 * Оболочке достаточно каталога двух плагинов и пустого списка разговоров.
 * Telegram и общая очередь зарегистрированы ниже настоящими модулями.
 */
function shell(app) {
  app.decorate('pluginEnabled', (id) => ['inbox', 'telegram'].includes(id));
  app.get('/api/plugins', async () => ({
    plugins: ['inbox', 'telegram'].map((id) => ({
      id,
      system: true,
      enabled: true,
      nav: {
        path: '/' + id,
        group: id === 'telegram' ? 'tools' : 'rail',
        order: 20,
        label: id,
      },
    })),
  }));
  app.get('/api/chat/store/list', async () => ({
    sessions: [],
    archived: [],
    listProtocol: 2,
    historyWindowProtocol: 1,
    page: { hasMore: false },
  }));
  app.get('/api/providers', async () => ({ providers: [] }));
  app.get('/api/projects', async () => ({ projects: [{ id: 'store', title: 'Витрина' }] }));
  app.get('/api/tasks', async () => ({ tasks: [] }));
  app.get('/api/tracker/groups', async () => ({ groups: [{ id: 2, name: 'Поставки' }] }));
  app.get('/api/tracker/users', async () => ({ users: [{ id: 7, name: 'Ирина' }] }));
}

/**
 * Окно приёма открывается до записи трёх сообщений. Личное нужно только
 * для выбора служебного чата, его текст в очередь попадать не должен.
 */
async function fixture(dir) {
  const rules = new TelegramRulesStore({
    dir,
    accountRef,
    botId,
    strictRead: true,
  });
  const archive = new TelegramArchiveStore({ dir, inboxSequence: true });
  const creds = new TelegramModuleCredentials();
  const bot = {
    id: botId,
    username: 'store_demo_bot',
    canReadAllGroupMessages: true,
  };
  const notifications = [];
  const botApi = {
    getMe: async () => bot,
    async callBotApi(_token, method, body) {
      notifications.push({ method, body });

      return {};
    },
    getFile: forbidden,
    downloadFile: forbidden,
  };
  const inboxState = new InboxStateStore({
    file: path.join(dir, 'inbox-state.json'),
    channel: 'telegram',
    accountRef,
    refCodec: new InboxRefCodec({ channel: 'telegram', accountRef }),
    activationCodec: telegramActivationCodec,
  });

  creds.write({ bot, token: botId + ':' + 't'.repeat(30) });

  const connection = telegramModuleConnection({
    creds,
    archive,
    rules,
    botApi,
  });
  const adapter = createTelegramInboxChannel({
    enabled: () => true,
    isProjectDeleted: () => false,
    state: () => connection.status(),
    acquireInboxLease: async () => {
      const lease = connection.acquireLease();

      lease.context.inboxState = inboxState;
      lease.context.createActivationMarker = async () => telegramActivationMarker({
        afterSeq: await archive.head(),
      });

      return lease;
    },
  });
  const coordinator = new InboxCoordinator({ channels: [adapter] });
  const now = Math.floor(Date.now() / 1000);

  await inboxState.activate({
    expectedActivationVersion: 0,
    nowMs: (now - 600) * 1000,
    createActivationMarker: async () => telegramActivationMarker({
      afterSeq: 0,
      occurredAt: now - 600,
    }),
  });
  await rules.write([{
    project: 'store',
    chatId,
    threadId,
    kind: 'bug',
    b24: {
      groupId: 2,
      responsibleId: 7,
      priority: 1,
    },
  }]);

  for (const [i, text] of ['Личное сообщение', 'Нет даты доставки', 'В корзине тоже'].entries()) {
    await archive.append({
      chatId: i ? chatId : 8741,
      chatTitle: i ? 'Магазин' : 'Дежурный',
      chatUsername: '',
      chatType: i ? 'supergroup' : 'private',
      isForum: !!i,
      threadId: i ? threadId : null,
      threadTitle: i ? 'Поставка' : '',
      threadTitleSource: i ? 'event' : '',
      messageId: i + 1,
      replyToMessageId: null,
      mediaGroupId: null,
      date: now - 3 + i,
      editedAt: null,
      from: { id: 7, name: 'Ирина' },
      text,
      media: [],
    });
  }

  return {
    coordinator,
    connection,
    rules,
    botApi,
    notifications,
  };
}

/**
 * На первую доску оператор переходит и отменяет выбор. Только адресный
 * вызов второй доски может создать задачу с назначениями из правила темы.
 */
function boards(app, tasks) {
  const activeIds = ['support', 'store'];
  const capabilities = {
    projects: true,
    users: true,
    create: true,
    attachments: false,
  };
  const generation = 3;
  const context = {
    trackerId: 'store',
    revision: generation,
  };
  const drivers = activeIds.map((id) => ({
    id,
    name: id === 'store' ? 'Витрина' : 'Поддержка',
    generation,
    configured: true,
    status: 'active',
    capabilities,
  }));

  app.get('/api/tracker/store/context', async () => ({
    generation,
    capabilities,
    source: 'store@' + 'a'.repeat(64),
  }));
  app.get('/api/tracker/store/groups', async () => ({ groups: [{ id: 2, name: 'Поставки' }] }));

  return {
    trackerCatalog: () => ({
      externalId: 'store',
      enabledIds: activeIds,
      activeIds,
      drivers,
    }),
    tracker: {
      isConfigured: () => true,
      captureContext: () => context,
      createTask: forbidden,
      forDriver: (id) => ({
        isConfigured: () => true,
        captureContext: () => context,
        capabilities: () => capabilities,
        async createTask(task) {
          assert.equal(id, 'store');
          tasks.push(task);

          return { id: 5150 };
        },
      }),
    },
  };
}

test('Qt → Go → Fastify сохраняет правило темы, создаёт задачу на выбранной доске по одному сообщению', {
  skip: !binary && 'Укажите GRIGDESK_QT_TEST_TELEGRAM с путём к qt_smoke',
  timeout: 60000,
}, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'telegram-qt-'));
  const app = Fastify({ logger: false, routerOptions: { maxParamLength: 8192 } });
  const key = randomBytes(32).toString('base64url');
  const keyFile = path.join(dir, 'window');

  t.after(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(keyFile, key, { mode: 0o600 });

  const { coordinator, connection, rules, botApi, notifications } = await fixture(dir);
  const tasks = [];
  const { tracker, trackerCatalog } = boards(app, tasks);
  const taskService = new InboxTaskService({
    coordinator,
    listProjects,
    tracker,
    isEnabled: () => true,
  });

  login(app, key);
  shell(app);
  app.register(telegramModule, {
    connection,
    botApi,
    listProjects,
  });
  app.register(inboxModule, {
    coordinator,
    taskService,
    trackerCatalog,
  });
  await app.listen({ host: '127.0.0.1', port: 0 });

  try {
    await run(binary, ['telegramServer'], {
      env: {
        ...process.env,
        HOME: dir,
        XDG_CONFIG_HOME: path.join(dir, 'config'),
        XDG_DATA_HOME: path.join(dir, 'data'),
        GRIGDESK_ENV_FILE: '',
        GRIGDESK_PORT: '',
        GRIGDESK_WINDOW_KEY_PATH: keyFile,
        GRIGDESK_QT_TEST_TELEGRAM_PORT: String(app.server.address().port),
        QT_QPA_PLATFORM: 'offscreen',
        QT_QUICK_BACKEND: 'software',
      },
      timeout: 45000,
    });
  } catch (error) {
    assert.fail(error.stdout + '\n' + error.stderr);
  }

  const saved = await rules.read();
  const [rule] = saved;
  const { items, channels } = await coordinator.list();

  assert.equal(saved.length, 1);
  assert.equal(rule.notifyTaskCreated, true);
  assert.equal(rule.agentSearch, true);
  assert.equal(rule.b24.responsibleId, 7);
  assert.equal(items.length, 1);
  assert.equal(items[0].messages[0].decision, null);
  assert.equal(items[0].messages[1].decision.taskId, '5150');
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].responsibleId, 7);
  assert.equal(tasks[0].groupId, 2);
  assert.match(tasks[0].description, /В корзине тоже/);
  assert.doesNotMatch(tasks[0].description, /Личное сообщение|Нет даты доставки/);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].method, 'sendMessage');
  assert.equal(notifications[0].body.chat_id, chatId);
  assert.equal(notifications[0].body.message_thread_id, threadId);
  assert.equal(notifications[0].body.reply_parameters.message_id, 3);
  assert.equal(channels[0].participation, 'deactivated');
  assert.equal((await connection.status()).connection, 'connected');
});
