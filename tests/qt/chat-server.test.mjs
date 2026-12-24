import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { promisify } from 'node:util';

import { ChatArtifactRuns } from '../../server/src/lib/chat/artifactRuns.ts';
import { storeChatAttachment } from '../../server/src/lib/chat/attachments.ts';
import { chatAppFixture, controlledExecutor, saveChat, waitFor } from '../server/helpers/chat-turns.js';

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

    const route = request.url.split('?')[0];

    requests.push({
      device: device.name,
      method: request.method,
      route,
    });

    if (device.name === 'phone' && route === '/api/events') {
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
  app.get('/api/providers', async () => ({
    providers: [{
      id: 'test-provider',
      available: true,
      inTurn: scenario === 'queue' ? null : capability,
      models: [{ id: 'test-model', name: 'Тест' }],
      modes: [{ id: 'default' }],
    }],
  }));
  app.get('/api/plugins', async () => ({ plugins: [] }));
  app.get('/api/projects', async () => ({ projects: [] }));
  app.get('/api/tasks', async () => ({ tasks: [] }));
  app.get('/api/trackers/timers', async () => ({ timers: [], unavailable: [] }));
}

/**
 * Приложение выполняет один сценарий с настоящими кнопками. Отдельная папка
 * для каждого процесса исключает обмен локальными данными между устройствами.
 */
async function openWindow(dir, port, device, scenario) {
  const home = path.join(dir, device.name);
  const keyFile = path.join(home, 'runtime', 'key');

  await mkdir(path.dirname(keyFile), { recursive: true, mode: 0o700 });
  await writeFile(keyFile, device.key, { mode: 0o600 });

  const check = ['audio', 'video'].includes(scenario) ? 'mediaServer' : 'sharedConversation';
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
  let computer;

  try {
    await waitFor(() => results.length || (streams() && requests.some(r =>
      r.route === '/api/chat/store/chat/qt-shared')), {
      timeoutMs: 12000,
      what: 'телефон открыл чат и подключился к событиям',
    });
    computer = start(devices[1]);
    await waitFor(() => results.length || events.some(e => queued
      ? e.event === 'chat-queued'
      : e.event === 'chat-in-turn' && e.data.state === 'forwarded'), {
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
  const device = deviceProfile('phone');
  const requests = [];
  const { root, app } = await chatAppFixture(t, {
    executor: controlledExecutor().executor,
    withSsePlugin: true,
    beforeChat: (server, { root, config }) => {
      config.dataStateDir = path.join(root, 'state');
      registerWindow(server, [device], requests, scenario);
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
  await openWindow(root, app.server.address().port, device, scenario);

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

test('Qt получает запись запуска и аудиовложение своего чата', mediaOptions, async t => {
  const pcm = Buffer.alloc(128000);
  const header = Buffer.from(
    '5249464624f4010057415645666d74201000000001000100401f0000803e0000020010006461746100f40100', 'hex',
  );

  await checkChatMedia(t, 'audio', Buffer.concat([header, pcm]));
});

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
