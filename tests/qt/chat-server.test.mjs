import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { promisify } from 'node:util';

import { storedChat } from '../server/helpers/history.mts';
import { registerChatProviders } from '../server/helpers/chat-providers.mts';
import { ChatArtifactRuns } from '../../server/src/lib/chat/artifactRuns.ts';
import { createHelpService } from '../../server/src/lib/help/service.ts';
import { createSoundService } from '../../server/src/lib/sound/service.ts';
import soundModule from '../../server/src/modules/sound/index.ts';
import helpModule from '../../server/src/modules/help/index.ts';
import { DocumentReader } from '../../server/src/lib/documents/reader.ts';
import { storeChatAttachment } from '../../server/src/lib/chat/attachments.ts';
import documentsModule from '../../server/src/modules/documents/index.ts';
import {
  chatAppFixture, controlledExecutor, saveChat, turnBody, waitFor,
} from '../server/helpers/chat-turns.js';

const binary = process.env.GRIGDESK_QT_TEST_CHAT;
const execute = promisify(execFile);
const capability = {
  protocol: 1,
  text: true,
  confirmation: 'forwarded',
};

function deviceProfile(name) {
  return {
    name,
    key: randomBytes(32).toString('base64url'),
    cookie: 'grigdesk_sid=' + randomBytes(24).toString('base64url'),
  };
}

/**
 * Окна входят через собственные ключи. Ключ, cookie, профили и каталог чатов
 * принадлежат только этому тесту. На порту работают настоящие маршруты чата и SSE.
 * Возвращает доступ к текущему потоку событий проверяемого окна: сценарий
 * runningChats обрывает его, чтобы проверить сверку после восстановления связи.
 */
function registerWindow(app, devices, requests, scenario) {
  let started = false;
  let stream;

  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-GrigDesk-Api', '0.1');

    const key = request.headers['x-grigdesk-window-key'];
    const device = devices.find(item => request.headers.cookie === item.cookie);

    if (request.url === '/api/auth/state' && !key) {
      return reply.send({
        method: 'window-key',
        configured: true,
        authenticated: !!device,
      });
    }

    const login = devices.find(item => item.key === key);

    if (request.url === '/api/auth/window-session?short=1' && login) {
      reply.header('Set-Cookie', login.cookie + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=120');

      return reply.send({});
    }

    const wrongOrigin = request.method !== 'GET'
      && request.headers.origin !== 'http://' + request.headers.host;

    if (!device || key || wrongOrigin) {
      return reply.code(403).send({});
    }

    if (scenario === 'studio') {
      request.authKind = 'session';
    }

    const route = request.url.split('?')[0];

    requests.push({
      device: device.name,
      method: request.method,
      route,
      working: request.query.working === '1',
    });

    if (route === '/api/events' && (device.name === 'phone' || scenario === 'running')) {
      stream = reply.raw;
    }
    if (request.method !== 'POST' || route !== '/api/chat') {
      return;
    }
    if (scenario === 'reconnect' && device.name === 'computer') {
      stream.destroy();
    }
    if (scenario === 'parallel') {
      // Два клиента уже прочитали одну ревизию и отправили свои запросы.
      // Сначала даём серверу принять вопрос компьютера, затем вопрос телефона.
      await waitFor(() => requests.filter(r => r.route === '/api/chat').length === 2);

      if (device.name === 'phone') {
        await waitFor(() => started);
      }
    }
  });
  app.addHook('onSend', async (request, reply, payload) => {
    if (request.method === 'POST' && request.url === '/api/chat') {
      started = true;
    }
    if (scenario === 'reconnect' && request.method === 'POST' && request.url === '/api/chat/in-turn') {
      // Запись уже принята. Разрываем соединение до отправки квитанции.
      reply.hijack();
      reply.raw.destroy();
    }

    return payload;
  });

  if (!['createChat', 'draftOptions', 'draftBackground', 'draftConflict'].includes(scenario)) {
    app.get('/api/providers', async () => ({
      providers: [{
        id: 'test-provider',
        available: true,
        inTurn: scenario === 'queue' ? null : capability,
        models: [{ id: 'test-model', name: 'Тест' }],
        modes: [{ id: 'default' }],
      }],
    }));
  }

  app.get('/api/plugins', async () => ({
    plugins: scenario === 'studio' ? [{
      id: 'sound',
      enabled: true,
      system: true,
      nav: {
        path: '/sound',
        group: 'tools',
        order: 45,
      },
    }] : [],
  }));
  app.get('/api/projects', async () => ({ projects: [] }));
  app.get('/api/tasks', async () => ({ tasks: [] }));
  app.get('/api/trackers/timers', async () => ({ timers: [], unavailable: [] }));

  return {
    get stream() {
      return stream;
    },
  };
}

/**
 * Приложение выполняет один сценарий с настоящими кнопками. Отдельная папка
 * для каждого процесса исключает обмен локальными данными между устройствами.
 */
async function openWindow(dir, port, device, scenario, check = 'sharedConversation') {
  const home = path.join(dir, device.name);
  const keyFile = path.join(home, 'runtime', 'key');

  await mkdir(path.dirname(keyFile), { recursive: true, mode: 0o700 });
  await writeFile(keyFile, device.key, { mode: 0o600 });

  const result = await execute(binary, [check], {
    env: {
      ...process.env,
      HOME: home,
      XDG_DATA_HOME: path.join(home, 'data'),
      XDG_CONFIG_HOME: path.join(home, 'config'),
      XDG_RUNTIME_DIR: path.dirname(keyFile),
      XDG_CACHE_HOME: path.join(home, 'cache'),
      GRIGDESK_QT_TEST_ROOT: home,
      GRIGDESK_HOME: home,
      GRIGDESK_ENV_FILE: '',
      GRIGDESK_PORT: '',
      GRIGDESK_WINDOW_KEY_PATH: keyFile,
      GRIGDESK_QT_TEST_CHAT_PORT: String(port),
      GRIGDESK_QT_TEST_DEVICE: device.name,
      GRIGDESK_QT_TEST_SCENARIO: scenario,
      QT_QPA_PLATFORM: 'offscreen',
      QT_QUICK_BACKEND: 'software',
    },
    timeout: 35000,
  });

  assert.match(result.stdout, new RegExp('PASS\\s+: HistoryTest::' + check));
}

/**
 * Разрешаем закончить первый ход только после приёма второго сообщения.
 * Проверяем обе проекции Qt и итоговую историю на сервере независимо от них.
 */
async function sharedConversation(t, scenario) {
  const queued = scenario === 'parallel' || scenario === 'queue';
  const devices = ['phone', 'computer'].map(deviceProfile);
  const control = controlledExecutor();
  const notes = [];
  const requests = [];
  const executor = {
    id: 'test-provider',
    inTurnInput: scenario === 'queue' ? null : capability,
    /**
     * У первого хода есть канал уточнений и ожидание команды теста.
     * Второй сразу отдаёт ответ, продолжая уже открытую сессию.
     */
    async run(options) {
      const result = control.executor.run(options);

      await options.onSessionCreated('qt-test-session');
      options.onInTurnReady?.({
        async deliver(input) {
          // Исполнитель получает также служебную подсказку. В общей истории
          // ниже проверяем весь текст сообщения без каких-либо дополнений.
          notes.push(input.text.split('\n')[0]);

          return {
            ok: true,
            state: 'forwarded',
          };
        },
        close() {},
      });

      if (control.runs.length === 2) {
        control.runs[1].release('Второй итог', { sessionId: 'qt-test-session' });
      }

      return result;
    },
  };
  const { app, root, events } = await chatAppFixture(t, {
    executor,
    withSsePlugin: true,
    beforeChat: server => registerWindow(server, devices, requests, scenario),
  });

  await saveChat(app, 'qt-shared', { workdir: { kind: 'grigdesk' }, mode: 'default' });
  await app.listen({ host: '127.0.0.1', port: 0 });

  const port = app.server.address().port;
  const results = [];
  const start = device => openWindow(root, port, device, scenario).catch(error => {
    results.push(error.stdout ? error.stdout + '\n' + error.stderr : error.message);
  });
  const phone = start(devices[0]);

  const streams = () => requests.filter(r => r.device === 'phone' && r.route === '/api/events').length;
  // При одновременной отправке сервер ждёт оба POST с одной ревизией.
  // Запускаем окна вместе, чтобы первый запрос не ждал холодного старта второго окна.
  let computer = scenario === 'parallel' ? start(devices[1]) : null;

  try {
    await waitFor(() => results.length || (streams() && requests.some(r =>
      r.device === 'phone' && r.route === '/api/chat/store/chat/qt-shared')), {
      timeoutMs: 12000,
      what: 'телефон открыл чат и подключился к событиям',
    });
    computer ??= start(devices[1]);

    // chat-queued может опередить вход первого хода в тестовый исполнитель.
    // Дожидаемся обеих границ, иначе release в finally потеряется до создания runs[0].
    await waitFor(() => results.length || (control.runs.length > 0 && events.some(e => queued
      ? e.event === 'chat-queued'
      : e.event === 'chat-in-turn' && e.data.state === 'forwarded')), {
      timeoutMs: 15000,
      what: queued ? 'постановка в очередь' : 'доставка уточнения',
    });

    if (scenario === 'reconnect') {
      await waitFor(() => results.length || streams() >= 2, { what: 'повторная подписка' });
    }
  } finally {
    control.runs[0]?.release('Общий итог', { sessionId: 'qt-test-session' });
    await Promise.all([computer, phone]);
  }

  assert.equal(results.length, 0, results.join('\n'));
  assert.equal(control.runs.length, 2);
  assert.equal(control.runs[1].options.sessionId, 'qt-test-session');
  assert.deepEqual(notes, queued ? [] : ['Уточнение с телефона']);
  assert.ok(requests.every(r => r.method !== 'PUT'));
  assert.deepEqual(requests.filter(r => r.route === '/api/chat').map(r => r.device).sort(),
    ['computer', 'phone']);
  assert.deepEqual(requests.filter(r => r.method === 'POST' && r.route === '/api/chat/in-turn')
    .map(r => r.device), queued ? [] : ['phone']);

  if (scenario === 'reconnect') {
    assert.ok(requests.some(r => r.method === 'GET' && r.route === '/api/chat/in-turn'));
  }

  const response = await app.inject({
    url: '/api/chat/store/chat/qt-shared?window=1',
    headers: { cookie: devices[0].cookie },
  });

  assert.deepEqual(response.json().chat.messages.map(m => m.text), queued ? [
    'Вопрос с компьютера', 'Второй вопрос с телефона', 'Общий итог', 'Второй итог',
  ] : [
    'Вопрос с компьютера', 'Уточнение с телефона', 'Общий итог', 'Второй вопрос с телефона', 'Второй итог',
  ]);
}

/**
 * Файл запуска и вложение содержат одинаковую тестовую запись под разными именами.
 * После просмотра сохранение должно обойтись без третьего запроса к серверу.
 */
async function checkChatMedia(t, scenario, bytes) {
  const video = scenario === 'video';
  const chatId = 'qt-' + scenario;
  const title = video ? 'Смотреть' : 'Прослушать';
  const attachment = video ? 'Оригинал видео.mp4' : 'Оригинал звук.wav';
  const studio = scenario === 'studio';
  const device = deviceProfile('phone');
  let library;
  const requests = [];
  const { root, app } = await chatAppFixture(t, {
    executor: controlledExecutor().executor,
    withSsePlugin: true,
    connectAudio: studio ? open => library.connectChat(open) : undefined,
    beforeChat: async (server, { root, config }) => {
      config.dataStateDir = path.join(root, 'state');
      registerWindow(server, [device], requests, scenario);

      if (studio) {
        library = createSoundService({
          directory: path.join(root, 'sound'),
          engines: [],
          preferred: () => 'qwen-token',
        });
        server.decorate('pluginEnabled', id => id === 'sound');
        await server.register(soundModule, { service: library });
      }
    },
  });
  const { dataStateDir, chatsDir, artifactsDir } = app.chatConfig;
  const runs = new ChatArtifactRuns(path.join(dataStateDir, 'chat-artifact-runs'), artifactsDir);
  const run = await runs.begin(chatId, 'run-' + randomUUID(), 'sample');
  const file = path.join(run.directory, video ? 'Ролик (2).mp4' : 'Запись (2).wav');

  await writeFile(file, bytes);
  await run.finish();
  await mkdir(path.join(root, device.name, 'Downloads'), { recursive: true });

  const stored = await storeChatAttachment(
    path.join(chatsDir, 'attachments'), video ? 'clip.mp4' : 'original.wav', Readable.from([bytes]),
  );

  await saveChat(app, chatId, {
    workdir: { kind: 'grigdesk' },
    messages: [{
      role: 'assistant',
      text: '[' + title + '](<' + file + '>) · [Скачать](<' + file + '>)',
      attachments: [{ file: stored.file, name: attachment }],
    }],
  });
  await app.listen({ host: '127.0.0.1', port: 0 });

  if (studio) {
    await openWindow(root, app.server.address().port, device, scenario, 'soundImport');

    const takes = await library.list();

    assert.equal(takes.length, 1);
    assert.equal(takes[0].engine, 'chat');
    assert.equal(takes[0].durationMs, 8000);
    assert.equal(requests.filter(item => item.route.endsWith('/import')).length, 1);
    assert.ok(!JSON.stringify(takes).includes(root));

    return;
  }

  await openWindow(root, app.server.address().port, device, scenario, 'mediaServer');

  const saved = await readFile(path.join(root, device.name, 'Downloads', attachment));
  const downloads = requests.filter(r => r.route.endsWith('/media') || r.route.includes('/attachment/'));

  assert.ok(saved.equals(bytes));
  assert.deepEqual(downloads.map(r => [r.method, r.route]), [
    ['POST', '/api/chat/' + chatId + '/media'],
    ['GET', '/api/chat/attachment/' + stored.file],
  ]);
}

const mediaOptions = {
  timeout: 50000,
  skip: !binary && 'Укажите GRIGDESK_QT_TEST_CHAT с путём к qt_chat_test',
};

for (const [scenario, name] of [
  ['audio', 'Qt получает запись запуска и аудиовложение своего чата'],
  ['studio', 'Qt переносит запись чата в студию, перематывает и сохраняет WAV'],
]) {
  test(name, mediaOptions, async t => {
    const pcm = Buffer.alloc(128000);
    const header = Buffer.from(
      '5249464624f4010057415645666d74201000000001000100401f0000803e0000020010006461746100f40100', 'hex',
    );

    await checkChatMedia(t, scenario, Buffer.concat([header, pcm]));
  });
}

test('Qt показывает видео запуска и сохраняет видеовложение со старого маршрута', mediaOptions, async t => {
  try {
    const { stdout } = await execute('ffmpeg', [
      '-loglevel', 'error', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=12',
      '-t', '4', '-an', '-c:v', 'mpeg4', '-threads', '1', '-q:v', '6',
      '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov', 'pipe:1',
    ], { encoding: 'buffer', timeout: 10000 });

    await checkChatMedia(t, 'video', stdout);
  } catch (error) {
    if (error.code === 'ENOENT' && error.path === 'ffmpeg') {
      t.skip('Для создания тестового видео нужен ffmpeg');

      return;
    }

    throw error;
  }
});

test('Одно окно Qt отправляет вопросы в два чата и останавливает только первый ход', {
  timeout: 50000,
  skip: !binary && 'Укажите GRIGDESK_QT_TEST_CHAT с путём к qt_chat_test',
}, async t => {
  const device = deviceProfile('computer');
  const requests = [];
  const control = controlledExecutor();
  const { app, root } = await chatAppFixture(t, {
    executor: control.executor,
    withSsePlugin: true,
    beforeChat: server => registerWindow(server, [device], requests, 'independent'),
  });

  await saveChat(app, 'qt-first', { workdir: { kind: 'grigdesk' } });
  await app.listen({ host: '127.0.0.1', port: 0 });

  const client = openWindow(root, app.server.address().port, device, 'independent', 'independentChats');

  try {
    await Promise.race([client, control.waitForRuns(2, 15000)]);

    const [first, second] = control.runs;

    assert.equal(first.chatKey, 'qt-first');
    assert.notEqual(second.chatKey, first.chatKey);
    await waitFor(() => first.options.signal.aborted, { what: 'остановка первого хода' });
    assert.equal(second.options.signal.aborted, false);
    // Держим второй ход активным до перехода к его карточке в списке.
    const selected = path.join(root, device.name, 'selected-second');

    await waitFor(() => existsSync(selected), { timeoutMs: 20000, what: 'выбор второго чата окном' });
    second.release('Второй итог');
    await client;
    assert.equal(requests.filter(r => r.method === 'POST' && r.route === '/api/chat').length, 2);
  } finally {
    for (const run of control.runs) {
      run.release();
    }

    await client.catch(() => {});
  }
});

/**
 * Три хода запускаются другими клиентами до открытия Qt, ещё два из самого окна.
 * Проверяем кольца у соответствующих карточек, завершение внешнего хода
 * и сверку списка после обрыва SSE.
 */
test('Qt показывает пять работающих чатов подключения, включая запущенные другими клиентами', {
  timeout: 60000,
  skip: !binary && 'Укажите GRIGDESK_QT_TEST_CHAT с путём к qt_chat_test',
}, async t => {
  const device = deviceProfile('computer');
  const requests = [];
  const control = controlledExecutor();
  let hooks;
  const { app, root } = await chatAppFixture(t, {
    executor: control.executor,
    withSsePlugin: true,
    beforeChat: server => {
      hooks = registerWindow(server, [device], requests, 'running');
    },
  });
  const titles = {
    'qt-first': 'Первый чат',
    'qt-ext-1': 'Внешний чат 1',
    'qt-ext-2': 'Внешний чат 2',
    'qt-ext-3': 'Внешний чат 3',
    'qt-ext-4': 'Внешний чат 4',
  };

  for (const [id, title] of Object.entries(titles)) {
    await saveChat(app, id, { workdir: { kind: 'grigdesk' }, title });
  }

  await app.listen({ host: '127.0.0.1', port: 0 });

  const port = app.server.address().port;
  const other = {
    cookie: device.cookie,
    host: '127.0.0.1:' + port,
    origin: 'http://127.0.0.1:' + port,
  };
  const startExternal = (chat, turn, text) => app.inject({
    method: 'POST',
    url: '/api/chat',
    headers: other,
    payload: turnBody(chat, turn, text),
  });
  const working = async () => {
    const response = await app.inject({
      url: '/api/chat/store/list?page=1&working=1&archived=0&limit=40',
      headers: { cookie: device.cookie },
    });

    return response.json().sessions.map(session => session.id).sort();
  };
  const opened = chat => requests.some(r => r.route === '/api/chat/store/chat/' + chat);

  for (const n of [1, 2, 3]) {
    const response = await startExternal('qt-ext-' + n, 'ext-turn-' + n, 'Внешний вопрос ' + n);

    assert.ok(response.statusCode < 300, response.body);
  }

  await control.waitForRuns(3, 10000);
  assert.deepEqual(await working(), ['qt-ext-1', 'qt-ext-2', 'qt-ext-3']);

  let clientError = null;
  const client = openWindow(root, port, device, 'running', 'runningChats').catch(error => {
    clientError = error;

    throw error;
  });

  try {
    await Promise.race([client, control.waitForRuns(5, 25000)]);
    assert.deepEqual(await working(), ['qt-ext-1', 'qt-ext-2', 'qt-ext-3', 'qt-first',
      control.runs[4].chatKey].sort());

    // Окно открыло чужой чат: завершаем один внешний ход и ждём, пока окно
    // увидит исчезновение кольца и откроет другой чужой чат.
    await waitFor(() => clientError || opened('qt-ext-2'), {
      timeoutMs: 20000,
      what: 'окно открыло чужой чат',
    });

    if (clientError) {
      throw clientError;
    }

    control.runs.find(run => run.chatKey === 'qt-ext-1').release('Внешний итог 1');
    await waitFor(() => clientError || opened('qt-ext-3'), {
      timeoutMs: 20000,
      what: 'окно увидело завершение хода',
    });

    if (clientError) {
      throw clientError;
    }

    assert.deepEqual(await working(), ['qt-ext-2', 'qt-ext-3', 'qt-first', control.runs[4].chatKey].sort());

    // Обрыв SSE и новый чужой ход без событий: после переподписки окно сверяет список.
    await waitFor(() => requests.filter(r => r.route === '/api/events').length >= 1,
        { what: 'подписка окна' });
    hooks.stream?.destroy();

    const response = await startExternal('qt-ext-4', 'ext-turn-4', 'Внешний вопрос 4');

    assert.ok(response.statusCode < 300, response.body);
    await control.waitForRuns(6, 10000);
    await client;
    assert.deepEqual(await working(), ['qt-ext-2', 'qt-ext-3', 'qt-ext-4', 'qt-first',
      control.runs[4].chatKey].sort());
  } finally {
    for (const run of control.runs) {
      run.release();
    }

    await client.catch(() => {});
  }
});

/**
 * Ход с известными шагами. Окно показывает текущее действие и таймер, раскрывает
 * хронологию посреди хода и оставляет свёрнутую строку над итогом. Следующую
 * команду публикуем лишь после того, как окно покажет уточнение.
 */
test('Qt называет текущее действие хода, держит таймер и сворачивает хронологию после итога', {
  timeout: 50000,
  skip: !binary && 'Укажите GRIGDESK_QT_TEST_CHAT с путём к qt_chat_test',
}, async t => {
  const device = deviceProfile('computer');
  const requests = [];
  const steps = [
    {
      k: 'text',
      id: 'intro',
      text: 'Изучу структуру проекта и проверю реализацию.',
    },
    {
      k: 'tool',
      id: 'read',
      name: 'Read',
      title: 'Conversation.qml',
      sub: '/repo/client/Conversation.qml',
    },
    {
      k: 'res',
      id: 'read',
      ok: true,
    },
    {
      k: 'tool',
      id: 'bash',
      name: 'Bash',
      title: 'npm test',
      command: 'npm test',
    },
    {
      k: 'res',
      id: 'bash',
      ok: true,
      exitCode: 0,
    },
  ];
  let clarified;
  const received = new Promise(resolve => {
    clarified = resolve;
  });
  let proceed;
  const held = new Promise(resolve => {
    proceed = resolve;
  });
  const waitForDisplay = name => waitFor(() => existsSync(path.join(root, device.name, name)), {
    timeoutMs: 12000,
    what: name,
  });
  const executor = {
    id: 'test-provider',
    inTurnInput: capability,
    /**
     * Публикует известные шаги и удерживает последний до подтверждения окна.
     * Итог сохраняет те же шаги с отметками времени.
     */
    async run(options) {
      await options.onSessionCreated('qt-test-session');
      await waitForDisplay('turn-accepted');
      options.onInTurnReady?.({
        async deliver() {
          return { ok: true, state: 'forwarded' };
        },
        close() {},
      });

      await waitForDisplay('turn-ready');
      options.onProgress(32, { tokensIsEstimate: true, previewOnly: true });
      await waitForDisplay('turn-estimate');
      options.onProgress(19, { tokensIsEstimate: false });
      await waitForDisplay('turn-measured');

      // Время шага ставит исполнитель при публикации: сохранённые шаги несут его,
      // как у настоящих CLI, поэтому итог хода знает свою продолжительность.
      const published = [];
      const emit = step => {
        const next = { ...step, at: Date.now() };

        published.push(next);
        options.onStep?.(next);
      };

      for (const step of steps.slice(0, 4)) {
        emit(step);
      }

      await options.onAssistantMessage({
        assistantMessageId: 'intro',
        text: steps[0].text,
        complete: true,
        sourceRevision: 1,
      });

      await received;
      emit(steps[4]);
      emit({
        k: 'tool',
        id: 'check',
        name: 'Bash',
        title: 'git diff --check',
        command: 'git diff --check',
      });
      await held;
      emit({
        k: 'res',
        id: 'check',
        ok: true,
        exitCode: 0,
      });

      return {
        reply: 'Структура изучена, реализация проверена.',
        sessionId: 'qt-test-session',
        steps: published,
        cost: 0,
      };
    },
  };
  const { app, root, events } = await chatAppFixture(t, {
    executor,
    withSsePlugin: true,
    beforeChat: server => registerWindow(server, [device], requests, 'progress'),
  });

  await saveChat(app, 'qt-progress', { workdir: { kind: 'grigdesk' }, mode: 'default' });
  await app.listen({ host: '127.0.0.1', port: 0 });

  const marker = path.join(root, device.name, 'turn-active');
  const client = openWindow(root, app.server.address().port, device, 'progress', 'turnProgress')
    .catch(error => {
    throw error;
  });

  try {
    await Promise.race([client, waitFor(() => existsSync(path.join(root, device.name, 'turn-clarified')), {
      timeoutMs: 20000,
      what: 'окно показало уточнение между командами',
    })]);
    clarified();
    await Promise.race([client, waitFor(() => existsSync(marker), {
      timeoutMs: 20000,
      what: 'окно показало активный ход',
    })]);
    proceed();
    await client;
  } finally {
    clarified();
    proceed();
    await client.catch(() => {});
  }

  assert.ok(events.some(e => e.event === 'chat-step' && e.data?.step?.id === 'bash'));

  const saved = storedChat(app.chatConfig.chatsDir, 'qt-progress');

  assert.equal(saved.usage.outputTokens, 19, 'оценка для окна не увеличивает расход чата');
  assert.equal(requests.filter(r => r.route === '/api/chat/active').length > 0, true);
});

test('Qt открывает раздел справки по ссылке из чата и по F1 с текущего сервера', {
  timeout: 50000,
  skip: !binary && 'Укажите GRIGDESK_QT_TEST_CHAT с путём к qt_chat_test',
}, async t => {
  const device = deviceProfile('computer');
  const requests = [];
  const root = await mkdtemp(path.join(os.tmpdir(), 'qt-guide-'));

  t.after(() => rm(root, { recursive: true, force: true }));

  const help = createHelpService({ root: path.resolve(import.meta.dirname, '../..'), kind: 'source' });
  const { app } = await chatAppFixture(t, {
    root,
    executor: controlledExecutor().executor,
    withSsePlugin: true,
    beforeChat: async server => {
      registerWindow(server, [device], requests, 'guide');
      await server.register(helpModule, { help });
    },
  });

  await saveChat(app, 'qt-guide', {
    workdir: { kind: 'grigdesk' },
    mode: 'default',
    messages: [{
      role: 'assistant',
      text: '[Открыть руководство](#/help/installation#android)',
    }],
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  await openWindow(root, app.server.address().port, device, 'guide', 'guideFromChat');

  const reads = requests.filter(item => item.route === '/api/help');

  assert.deepEqual(reads.map(item => [item.device, item.method]), [
    ['computer', 'GET'],
    ['computer', 'GET'],
  ]);
});

test('Qt открывает и скачивает подготовленный файл через защищённые маршруты чата', {
  timeout: 50000,
  skip: !binary && 'Укажите GRIGDESK_QT_TEST_CHAT с путём к qt_chat_test',
}, async t => {
  const device = deviceProfile('computer');
  const requests = [];
  const control = controlledExecutor();
  const root = await mkdtemp(path.join(os.tmpdir(), 'qt-results-'));
  const state = path.join(root, 'state');
  const artifacts = path.join(root, 'artifacts');
  const runs = new ChatArtifactRuns(path.join(state, 'chat-artifact-runs'), artifacts);

  t.after(() => rm(root, { recursive: true, force: true }));

  const reader = new DocumentReader();
  const { app } = await chatAppFixture(t, {
    root,
    executor: control.executor,
    withSsePlugin: true,
    configOverrides: { dataStateDir: state, artifactsDir: artifacts },
    syntheticPorts: { artifactRuns: runs, documentReader: reader },
    beforeChat: async server => {
      await server.register(documentsModule, { reader });
      registerWindow(server, [device], requests, 'results');
    },
  });
  const run = await runs.begin('qt-results', 'run-' + randomUUID(), null);
  const document = path.join(run.directory, 'Промпт (1).md');
  const pdf = path.join(run.directory, 'отчёт.pdf');
  const gone = path.join(run.directory, 'gone.md');
  const content = '# Тест\n\nПривет из документа.\n';
  const bytes = '%PDF-1.7\nbody\n';

  await writeFile(document, content);
  await writeFile(pdf, bytes);
  await run.finish();
  await saveChat(app, 'qt-results', {
    workdir: { kind: 'grigdesk' },
    mode: 'default',
    messages: [{
      role: 'assistant',
      text: `Готово.\n\n[prompt-qt-chat.md](<${document}>)\n\n` +
        `[PDF](<${pdf}>)\n\n[Удалённый](<${gone}>)`,
    }],
  });
  await app.listen({ host: '127.0.0.1', port: 0 });

  await openWindow(root, app.server.address().port, device, 'results', 'chatResults');

  const routes = requests.filter(item => item.device === 'computer')
    .map(item => item.method + ' ' + item.route);

  assert.ok(routes.includes('POST /api/documents/resolve'));
  assert.ok(routes.includes('GET /api/documents/file'));
  assert.ok(routes.includes('POST /api/chat/qt-results/results/meta'));
  assert.ok(routes.includes('POST /api/chat/qt-results/results/file'));
});

for (const [scenario, title] of [
  ['ordinary', 'Два окна Qt, один сервер и одна сессия при смене отправителя'],
  ['reconnect', 'Qt наверстывает пропущенное событие и проверяет утраченную квитанцию'],
  ['parallel', 'Qt отправляет два вопроса с одной ревизии и получает итоги по очереди'],
  ['queue', 'Qt ставит вопрос с другого устройства в очередь у агента без уточнений'],
]) {
  test(title, {
    timeout: 50000,
    skip: !binary && 'Укажите GRIGDESK_QT_TEST_CHAT с путём к qt_chat_test',
  }, t => sharedConversation(t, scenario));
}

/**
 * Qt должен увидеть разные ревизии чатов. Доводим их до нужных номеров
 * реальными изменениями, значение в присланной записи сервер игнорирует.
 */
async function saveRevisedChat(app, id, { revision, ...extra }) {
  for (let index = 1; index < revision; index++) {
    await saveChat(app, id, { title: `Правка №${index}` });
  }

  const result = await saveChat(app, id, extra);

  assert.equal(result.revision, revision);
}

/**
 * Открытый непрочитанный чат Qt отмечает одним PATCH с ревизией показанной истории,
 * затем отправляет сообщение без отказа устаревшей ревизии. Ответ, пришедший пока
 * окно в другом разделе, остаётся непрочитанным до возвращения: вторая запись идёт
 * уже с новой ревизией. Событие прочтения получают и остальные подключения.
 */
test('Qt читает открытый чат по ревизии ленты и держит ответ в другом разделе непрочитанным', {
  timeout: 60000,
  skip: !binary && 'Укажите GRIGDESK_QT_TEST_CHAT с путём к qt_chat_test',
}, async t => {
  const device = deviceProfile('computer');
  const requests = [];
  const patches = [];
  const control = controlledExecutor();
  const { app, root, events } = await chatAppFixture(t, {
    executor: control.executor,
    withSsePlugin: true,
    beforeChat: server => {
      registerWindow(server, [device], requests, 'readMark');
      server.addHook('preHandler', async request => {
        if (request.method === 'PATCH' && request.url.startsWith('/api/chat/store/chat/')) {
          patches.push(request.body);
        }
      });
    },
  });

  await saveRevisedChat(app, 'qt-read', {
    revision: 3,
    extra: {
      unread: true,
      draft: '!!!',
    },
    messages: [
      { role: 'user', text: 'Вопрос' },
      {
        role: 'assistant',
        text: 'Ответ',
        runId: 'run-1',
      },
    ],
  });
  await app.listen({ host: '127.0.0.1', port: 0 });

  const port = app.server.address().port;
  const marker = path.join(root, device.name, 'left-chats');
  const client = openWindow(root, port, device, 'readMark', 'readMark');

  try {
    await Promise.race([client, control.waitForRuns(1, 20000)]);
    await waitFor(() => existsSync(marker), { timeoutMs: 15000, what: 'окно ушло из раздела чатов' });
    control.runs[0].release('Итог после прочтения');
    await client;
  } finally {
    for (const run of control.runs) {
      run.release();
    }

    await client.catch(() => {});
  }

  const response = await app.inject({
    url: '/api/chat/store/chat/qt-read?window=1',
    headers: { cookie: device.cookie },
  });
  const chat = response.json().chat;

  assert.deepEqual(chat.messages.map(m => m.text), [
    'Вопрос', 'Ответ', 'Сразу после прочтения', 'Итог после прочтения',
  ]);
  assert.equal(chat.draft, '!!!');
  assert.equal(chat.unread, false);
  assert.equal(control.runs.length, 1);
  // Сервер дописывает подсказку к prompt исполнителя; в истории остаётся исходный текст.
  assert.ok(control.runs[0].message.startsWith(
    'Сразу после прочтения\n\n[Подсказка GrigDesk: картинки в ответе]'));
  assert.deepEqual(patches.map(patch => patch.patch), [{ unread: false }, { unread: false }]);
  assert.equal(patches[0].expectedRevision, 3);
  assert.ok(patches[1].expectedRevision > 3, 'вторая запись относится к ревизии после ответа');

  const order = requests.map(r => r.method + ' ' + r.route);
  const first = order.indexOf('PATCH /api/chat/store/chat/qt-read');
  const send = order.indexOf('POST /api/chat');
  const second = order.lastIndexOf('PATCH /api/chat/store/chat/qt-read');

  assert.ok(first !== -1 && first < send, 'сначала прочтение, затем отправка');
  assert.ok(send < second, 'после ответа в другом разделе второе прочтение');
  assert.ok(events.some(e => e.event === 'chat-store' && e.data.id === 'qt-read'));
});

test('Qt продолжает прерванный сервером ход с прежней сессией и сохраняет черновик', {
  timeout: 50000,
  skip: !binary && 'Укажите GRIGDESK_QT_TEST_CHAT с путём к qt_chat_test',
}, async t => {
  const device = deviceProfile('computer');
  const requests = [];
  const sessions = [];
  const executor = {
    id: 'test-provider',
    async run(options) {
      sessions.push(options.sessionId);

      return {
        reply: 'Работа завершена',
        sessionId: 'qt-test-session',
        steps: [],
        cost: 0,
      };
    },
  };
  const { app, root } = await chatAppFixture(t, {
    executor,
    withSsePlugin: true,
    beforeChat: server => registerWindow(server, [device], requests, 'resume'),
  });

  await saveChat(app, 'qt-resume', {
    workdir: { kind: 'grigdesk' },
    mode: 'default',
    sessionId: 'qt-test-session',
    workdirState: {
      sessionWorkspace: {
        provider: 'test-provider',
        cwd: await realpath(os.homedir()),
        extraDirs: [],
      },
    },
    messages: [
      { role: 'user', text: 'Проверь поиск по артикулу' },
      {
        role: 'assistant',
        text: 'Прервано',
        stopped: true,
        interruptedBy: 'server_shutdown',
      },
    ],
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  await openWindow(root, app.server.address().port, device, 'resume', 'resumeServer');

  const response = await app.inject({
    url: '/api/chat/store/chat/qt-resume?window=1',
    headers: { cookie: device.cookie },
  });
  const messages = response.json().chat.messages;

  assert.deepEqual(sessions, ['qt-test-session']);
  assert.equal(messages.length, 4);
  assert.match(messages[2].text, /продолжи работу с места остановки/);
  assert.equal(messages[3].text, 'Работа завершена');
});

test('Qt добавляет новый чат без повторного чтения списка после записи', {
  timeout: 30000,
  skip: !binary && 'Укажите GRIGDESK_QT_TEST_CHAT с путём к qt_chat_test',
}, async t => {
  const device = deviceProfile('computer');
  const requests = [];
  const { app, root } = await chatAppFixture(t, {
    executor: controlledExecutor().executor,
    withSsePlugin: true,
    beforeChat: server => {
      registerWindow(server, [device], requests, 'createChat');
      server.addHook('onSend', async (request, reply, payload) => {
        if (request.method === 'PATCH') {
          await new Promise(resolve => setTimeout(resolve, 750));
        }

        return payload;
      });
    },
  });

  await registerChatProviders(app, root);
  await saveChat(app, 'qt-keep', { workdir: { kind: 'grigdesk' }, extra: { unread: false } });
  await app.listen({ host: '127.0.0.1', port: 0 });
  await openWindow(root, app.server.address().port, device, 'createChat', 'createChatServer');

  const writes = requests.filter(r => r.method === 'PATCH');

  assert.equal(writes.length, 1);
  assert.equal(requests.filter(r => r.route === '/api/providers').length, 1);
  assert.ok(requests.some(r => r.route === '/api/events'));
  // При входе RunningChats отдельно читает работающие чаты того же подключения.
  const lists = requests.filter(r => r.route === '/api/chat/store/list' && !r.working);

  assert.equal(lists.length, 1);
  assert.ok(requests.indexOf(lists[0]) < requests.indexOf(writes[0]));
  assert.equal(requests.filter(r => r.method === 'GET' && r.route === writes[0].route).length, 1);
});

/**
 * Держим первую квитанцию до выбора адресата. Во втором сценарии пользователь
 * уходит до квитанции, а в третьем отдельная сессия опережает запись выбора.
 */
async function newChatOptions(t, scenario) {
  const device = deviceProfile('computer');
  const second = deviceProfile('other-window');
  const requests = [];
  const patches = [];
  const patchStatuses = [];
  const foreground = scenario === 'draftOptions';
  const conflict = scenario === 'draftConflict';
  const control = controlledExecutor({ id: 'other' });
  const { app, root } = await chatAppFixture(t, {
    executor: {
      ...control.executor,
      async run(options) {
        const answer = control.executor.run(options);

        control.runs.at(-1).release('Выбор подтверждён');

        return answer;
      },
    },
    modelsRegistry: async () => ({ other: [{ id: 'test-model', efforts: ['high'] }] }),
    withSsePlugin: true,
    beforeChat: (server, fixture) => {
      registerWindow(server, [device, second], requests, scenario);
      server.addHook('preHandler', async request => {
        if (!conflict || request.method !== 'PATCH' || request.body?.expectedRevision !== 1
            || request.body.patch?.modelRef?.provider !== 'other') {
          return;
        }

        const result = await server.inject({
          method: 'PATCH',
          url: request.url,
          headers: {
            cookie: second.cookie,
            host: request.headers.host,
            origin: `http://${request.headers.host}`,
          },
          payload: { expectedRevision: 1, patch: { mode: 'default' } },
        });

        assert.equal(result.statusCode, 200);
      });
      server.addHook('onSend', async (request, reply, payload) => {
        // Отметка о прочтении ответа приходит отдельной записью.
        if (request.method === 'PATCH' && request.body.patch.modelRef) {
          patches.push(request.body);
          patchStatuses.push(reply.statusCode);

          if (patches.length === 1) {
            const marker = path.join(fixture.root, device.name, 'draft-ready');

            await waitFor(() => existsSync(marker), { timeoutMs: 15000, what: 'выбор модели в черновике' });
          }
        }

        return payload;
      });
    },
  });
  const state = await registerChatProviders(app, root);

  await saveChat(app, 'qt-keep', { workdir: { kind: 'grigdesk' }, extra: { unread: false } });
  await app.listen({ host: '127.0.0.1', port: 0 });
  await openWindow(root, app.server.address().port, device, scenario, 'newChatOptionsServer');

  assert.equal(requests.filter(r => r.route === '/api/providers').length, 1);
  assert.equal(state.probes, 2);
  assert.deepEqual(patches.map(p => p.expectedRevision), [0, 1]);
  assert.deepEqual(patchStatuses, [200, conflict ? 409 : 200]);
  assert.ok(patches.every(p => p.verifyOptions));
  assert.deepEqual(patches.map(p => p.patch.modelRef.provider), ['test-provider', 'other']);
  assert.equal(patches[1].patch.mode, 'read');
  assert.equal(patches[1].patch.effort, 'high');

  const turns = requests.filter(r => r.method === 'POST' && r.route === '/api/chat');

  assert.equal(turns.length, Number(foreground));
  assert.ok(!requests.some(r => r.route === '/api/chat/session/reset'));
  assert.equal(control.runs.length, Number(foreground));

  if (foreground) {
    assert.ok(control.runs[0].message.startsWith('Проверь выбор исполнителя'));
  } else {
    const writes = requests.filter(r => r.device === device.name && r.method === 'PATCH');

    assert.equal(writes.length, 2);
    assert.equal(writes[1].route, writes[0].route);

    const betweenWrites = requests.slice(requests.indexOf(writes[0]) + 1, requests.indexOf(writes[1]));

    assert.ok(betweenWrites.some(r => r.method === 'GET' && r.route === writes[0].route));
  }
}

for (const [scenario, title] of [
  ['draftOptions', 'Qt выбирает исполнителя из памяти до ответа на создание чата'],
  ['draftBackground', 'Qt сохраняет параметры при возвращении в созданный чат без отправки'],
  ['draftConflict', 'Qt сохраняет черновик при конфликте ревизии восстановленных параметров'],
]) {
  test(title, {
    timeout: 35000,
    skip: !binary && 'Укажите GRIGDESK_QT_TEST_CHAT с путём к qt_chat_test',
  }, t => newChatOptions(t, scenario));
}

test('Qt отмечает и удаляет только выделенные чаты через общее хранилище', {
  timeout: 60000,
  skip: !binary && 'Укажите GRIGDESK_QT_TEST_CHAT с путём к qt_chat_test',
}, async t => {
  const device = deviceProfile('computer');
  const requests = [];
  const patches = [];
  const { app, root } = await chatAppFixture(t, {
    executor: controlledExecutor().executor,
    withSsePlugin: true,
    beforeChat: server => {
      registerWindow(server, [device], requests, 'listActions');
      server.addHook('preHandler', async request => {
        if (request.method === 'PATCH') {
          patches.push(request.body);
        }
      });
    },
  });
  const ids = ['qt-keep', 'qt-one', 'qt-two'];

  for (const [i, id] of ids.entries()) {
    await saveRevisedChat(app, id, {
      revision: 3 + i,
      updatedAt: Date.UTC(2026, 8, 3 - i),
      extra: { unread: i > 0 },
    });
  }

  await app.listen({ host: '127.0.0.1', port: 0 });
  await openWindow(root, app.server.address().port, device, 'listActions', 'chatListServer');

  const writes = requests.filter(r => ['PATCH', 'DELETE'].includes(r.method));

  assert.deepEqual(writes.map(r => r.method + ' ' + r.route), [
    'PATCH /api/chat/store/chat/qt-one',
    'PATCH /api/chat/store/chat/qt-two',
    'DELETE /api/chat/store/chat/qt-one',
    'DELETE /api/chat/store/chat/qt-two',
  ]);
  assert.deepEqual(patches.map(p => p.expectedRevision), [4, 5]);
  assert.deepEqual(patches.map(p => p.patch), [{ unread: false }, { unread: false }]);
  assert.deepEqual(ids.map(id => !!storedChat(app.chatConfig.chatsDir, id)), [true, false, false]);
  assert.ok(!requests.some(r => r.method === 'GET' && /\/chat\/(qt-one|qt-two)$/.test(r.route)));
});
