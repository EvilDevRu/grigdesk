import assert from 'node:assert/strict';
import test from 'node:test';

import { apiHarness, chatStoreFixture, sseOf } from './helpers/chat-store.js';
import { protocolList } from './helpers/chat-protocol.js';

const FIRST = { kind: 'path', path: '/workspace/first' };
const SECOND = { kind: 'path', path: '/workspace/second' };

test('имя чата с прежней подписью #номер следует за доской в шапке и списке', async () => {
  const { reactive } = await import('../../web/node_modules/vue/index.mjs');
  const board = reactive({ data: null });
  const { chat, session } = await fixture();

  globalThis.__chatBoard = board;
  session.taskId = '1234';
  session.title = '#1234';
  assert.equal(chat.tabLabel(session), '#1234');
  assert.equal(chat.list('')[0]?.title, '#1234');

  board.data = { tasks: [{ id: 1234, title: 'Обновление графиков' }] };
  assert.equal(chat.tabLabel(session), '#1234 Обновление графиков');
  assert.equal(chat.list('')[0]?.title, '#1234 Обновление графиков');

  board.data.tasks[0].title = 'Графики позиций';
  assert.equal(chat.tabLabel(session), '#1234 Графики позиций');
  assert.equal(chat.list('')[0]?.title, '#1234 Графики позиций');
  assert.equal(session.title, '#1234');

  chat.setTitle(session.id, 'Ручное название');
  assert.equal(chat.tabLabel(session), 'Ручное название');
  assert.equal(chat.list('')[0]?.title, 'Ручное название');
  chat.renameChat(session.id, '');
  assert.equal(chat.tabLabel(session), '#1234 Графики позиций');
  assert.equal(chat.list('')[0]?.title, '#1234 Графики позиций');
});

/**
 * Сверка использует настоящий POST дельты и лёгкие шапки каталога.
 * Сценарий управляет только ответом, сохраняя синхронную установку своих барьеров.
 */
function mockReconcile(read) {
  apiHarness.post = async (url) => {
    assert.equal(url, '/api/chat/store/changes');

    return { ...protocolList(await read()), gone: [] };
  };
}

test('PD: reconnect очищает default/recent пропущенного удаления и сохраняет папку истории', async () => {
  const { chat, session } = await fixture();
  const choice = {
    kind: 'project',
    projectId: 'demo',
    repoKey: null,
  };

  session.workdir = choice;
  chat.defWorkdir = choice;
  chat.recentWorkdirs = [choice];
  chat._markSent();
  mockReconcile(async () => ({
    sessions: [{ ...session }],
    archived: [],
    defWorkdir: { kind: 'grigdesk' },
    recentWorkdirs: [],
  }));
  await chat._resyncStore();
  assert.deepEqual(chat.defWorkdir, { kind: 'grigdesk' });
  assert.deepEqual(chat.recentWorkdirs, []);
  assert.deepEqual(session.workdir, choice);
});

for (const during of [false, true]) {
  test(`PD: reconnect сохраняет локальный выбор (правка во время сверки=${during})`, async () => {
    const { chat } = await fixture();
    let release;

    mockReconcile(() => new Promise((resolve) => {
      release = resolve;
    }));

    if (!during) {
      chat.defWorkdir = SECOND;
      chat.recentWorkdirs = [SECOND];
    }

    const syncing = chat._resyncStore();

    chat.defWorkdir = SECOND;
    chat.recentWorkdirs = [SECOND];
    release({
      sessions: [],
      archived: [],
      defWorkdir: FIRST,
      recentWorkdirs: [FIRST],
    });
    await syncing;
    assert.deepEqual(chat.defWorkdir, SECOND);
    assert.deepEqual(chat.recentWorkdirs, [SECOND]);
  });
}

test('PD: поздний ответ сверки до удаления не возвращает default/recent', async () => {
  const { chat } = await fixture();
  const choice = {
    kind: 'project',
    projectId: 'demo',
    repoKey: null,
  };
  const emit = sseOf(chat);
  let release;

  chat.defWorkdir = choice;
  chat.recentWorkdirs = [choice];
  chat._markSent();
  mockReconcile(() => new Promise((resolve) => {
    release = resolve;
  }));

  const syncing = chat._resyncStore();

  emit('projects-changed', {
    kind: 'deleted',
    id: 'demo',
    revision: 3,
  });
  release({
    sessions: [],
    archived: [],
    defWorkdir: choice,
    recentWorkdirs: [choice],
  });
  await syncing;
  assert.deepEqual(chat.defWorkdir, { kind: 'grigdesk' });
  assert.deepEqual(chat.recentWorkdirs, []);
});

test('PD: одновременные reconnect делят запрос, следующий принимает свежий ответ', async () => {
  const { chat } = await fixture();
  const responses = [];

  mockReconcile(() => new Promise((resolve) => {
    responses.push(resolve);
  }));

  const old = chat._resyncStore();
  const fresh = chat._resyncStore();

  assert.equal(responses.length, 1);
  responses[0]({
    sessions: [],
    archived: [],
    defWorkdir: FIRST,
    recentWorkdirs: [FIRST],
  });
  await Promise.all([old, fresh]);

  const next = chat._resyncStore();

  assert.equal(responses.length, 2);
  responses[1]({
    sessions: [],
    archived: [],
    defWorkdir: SECOND,
    recentWorkdirs: [SECOND],
  });
  await next;
  assert.deepEqual(chat.defWorkdir, SECOND);
  assert.deepEqual(chat.recentWorkdirs, [SECOND]);
});

test('PD: полученный по SSE выбор не считается локальной правкой при следующем reconnect', async () => {
  const { chat } = await fixture();
  const emit = sseOf(chat);

  emit('chat-store-meta', {
    origin: 'other-window',
    meta: { defWorkdir: FIRST, recentWorkdirs: [FIRST] },
  });
  mockReconcile(async () => ({
    sessions: [],
    archived: [],
    defWorkdir: SECOND,
    recentWorkdirs: [SECOND],
  }));
  await chat._resyncStore();
  assert.deepEqual(chat.defWorkdir, SECOND);
  assert.deepEqual(chat.recentWorkdirs, [SECOND]);
});

/**
 * Стор использует управляемый HTTP-транспорт: проверяем подтверждение и видимый выбор.
 * Ни файловая система, ни настоящая модель для межоконной синхронизации не нужны.
 */
async function fixture() {
  const chat = await chatStoreFixture({
    sessions: [{
      id: 'chat',
      revision: 1,
      modelRef: { provider: 'test-provider', model: 'test-model' },
      taskId: null,
      workdir: FIRST,
      messages: [],
      draft: '',
      createdAt: 1,
    }]
  });

  chat.workdirProtocol = 1;

  return { chat, session: chat.sessions[0] };
}

test('кандидат reseed живёт в диалоге, фактическая папка не меняется до commit', async () => {
  const { chat, session } = await fixture();

  session.workdirPreview = { target: { cwd: FIRST.path } };
  apiHarness.post = async () => ({
    transfer: 'reseed',
    target: { cwd: SECOND.path },
    revision: 1,
    workspaceKey: 'next',
    summaryAvailable: true,
  });
  assert.equal(await chat.proposeWorkdir('chat', { taskId: null, workdir: SECOND }, true), false);
  assert.deepEqual(session.workdir, FIRST);
  assert.equal(session.workdirPreview.target.cwd, FIRST.path);
  assert.equal(session.workdirProposal.preview.target.cwd, SECOND.path);
  assert.deepEqual(chat.defWorkdir, { kind: 'grigdesk' });
});

test('отказ прежней сессии оставляет причину и явный сброс с новой ревизией', async () => {
  const { chat, session } = await fixture();
  const requests = [];
  const candidate = { taskId: null, workdir: SECOND };
  const reason = 'Профиль или сессия исполнителя изменились.';

  session.sessionId = 'old-session';
  chat.previewWorkdir = async () => ({
    transfer: 'reseed',
    workspaceKey: 'next',
    revision: requests.length + 1,
    summaryAvailable: true,
  });
  apiHarness.post = async (_url, body) => {
    requests.push(body);

    if (body.transfer === 'summary') {
      throw Object.assign(new Error(reason), {
        status: 409,
        data: { error: 'workdir_origin_changed' },
      });
    }

    return {
      chat: {
        id: 'chat',
        revision: 3,
        workdir: SECOND,
        sessionId: null,
        messages: [],
        workdirState: { transition: { id: body.operationId, phase: 'done' } },
      },
    };
  };

  await chat.proposeWorkdir('chat', candidate);
  assert.equal(await chat.commitWorkdir('chat', 'summary'), false);
  assert.deepEqual(session.workdir, FIRST);
  assert.equal(session.sessionId, 'old-session');
  assert.equal(session.error, reason);
  assert.equal(session.workdirProposal?.preview.summaryAvailable, false);
  assert.equal(session.workdirProposal?.transfer, null);
  assert.equal(requests.length, 1);

  assert.equal(await chat.commitWorkdir('chat', 'reset'), true);
  assert.equal(requests[1].transfer, 'reset');
  assert.equal(requests[1].expectedRevision, 2);
  assert.notEqual(requests[1].operationId, requests[0].operationId);
  assert.deepEqual(session.workdir, SECOND);
});

test('повтор после потери ACK использует то же тело; draft и defaults переживают commit', async () => {
  const { chat, session } = await fixture();

  session.workdirProposal = {
    candidate: { taskId: null, workdir: SECOND },
    remember: true,
    preview: { revision: 1, workspaceKey: 'next' },
    operationId: 'stable-operation',
  };

  const requests = [];

  apiHarness.post = async (_url, body) => {
    requests.push(body);

    if (requests.length === 1) {
      throw new Error('Сеть оборвана');
    }

    session.draft = 'Набран во время операции';

    return {
      chat: {
        ...session,
        draft: '',
        workdir: SECOND,
        revision: 2,
        workdirState: { transition: { id: 'stable-operation', phase: 'done' } },
      }
    };
  };
  assert.equal(await chat.commitWorkdir('chat', 'summary'), false);
  assert.equal(await chat.commitWorkdir('chat', 'reset'), true);
  assert.deepEqual(requests[1], requests[0]);
  assert.equal(session.draft, 'Набран во время операции');
  assert.deepEqual(chat.defWorkdir, SECOND);
  assert.deepEqual(chat.recentWorkdirs, [SECOND]);
});

test('задача временно заменяет тему, ручное имя сохраняется при смене задачи', async () => {
  const { chat, session } = await fixture();

  chat.workdirProtocol = 0;
  session.autoTitle = 'Поиск задач';
  session.title = session.autoTitle;
  chat.setTask(session.id, '4567');
  assert.equal(chat.tabLabel(session), '#4567');
  chat.setTask(session.id, null);
  assert.equal(chat.tabLabel(session), 'Поиск задач');

  chat.setTitle(session.id, 'Мой отчёт');
  chat.setTask(session.id, '4567');
  chat.setTask(session.id, '6789');
  assert.equal(chat.tabLabel(session), 'Мой отчёт');
  chat.setTitle(session.id, '');
  assert.equal(chat.tabLabel(session), '#6789');
  chat.setTask(session.id, null);
  assert.equal(chat.tabLabel(session), 'Поиск задач');
});

test('dirty SSE обновляет папку, но не даёт старой модели свежую revision', async () => {
  const { chat, session } = await fixture();

  session.taskId = '1234';
  session.title = '#1234';
  chat._markSent();
  session.draft = 'Локальный текст';
  apiHarness.get = async () => ({
    chat: {
      ...session,
      draft: 'Серверный текст',
      revision: 2,
      taskId: '4567',
      title: '',
      modelRef: { provider: 'other', model: 'other-model' },
      workdir: SECOND,
    }
  });
  await chat._pullChat('chat', false);
  assert.equal(session.draft, 'Локальный текст');
  assert.equal(session.revision, 1);
  assert.deepEqual(session.workdir, SECOND);
  assert.equal(chat.tabLabel(session), '#4567');
});

test('implicit default: отсутствие даёт grigdesk, ошибка сети или Git сохраняет выбор', async () => {
  const { chat, session } = await fixture();

  session.workdirInitializing = true;
  session.workdirImplicit = true;
  apiHarness.post = async () => {
    throw Object.assign(new Error('missing'), {
      status: 409, data: { error: 'workdir_missing' },
    });
  };
  await chat._initializeWorkdir(session);
  assert.deepEqual(session.workdir, { kind: 'grigdesk' });
  session.workdir = FIRST;
  session.workdirInitializing = true;
  apiHarness.post = async () => {
    throw new Error('network');
  };
  await assert.rejects(chat._initializeWorkdir(session), /network/u);
  assert.deepEqual(session.workdir, FIRST);

  const worktree = {
    kind: 'project',
    projectId: 'demo',
    repoKey: 'api',
    worktreePath: '/workspace/worktree',
  };

  session.workdir = worktree;
  apiHarness.post = async () => {
    throw Object.assign(new Error('Git недоступен'), {
      status: 503, data: { error: 'workdir_worktrees_unavailable' },
    });
  };
  await assert.rejects(chat._initializeWorkdir(session), /Git недоступен/u);
  assert.deepEqual(session.workdir, worktree);
  assert.equal(session.workdirInitializing, true);
});

test('явный проект с цифрой в projectId сохраняется без подмены на grigdesk', async () => {
  const { chat } = await fixture();

  apiHarness.post = async (_url, body) => {
    assert.equal(body.candidate.workdir.projectId, '2gis');

    return {};
  };

  const id = chat.newSession({
    workdir: {
      kind: 'project',
      projectId: '2gis',
      repoKey: null
    }
  });

  await chat._saveChatNow(chat.sessions.find((entry) => entry.id === id));
  assert.equal(chat.sessions.find((entry) => entry.id === id).workdir.projectId, '2gis');
});

test('compact проверяет перенос и посылает ключ проверенного workspace', async () => {
  const { chat, session } = await fixture();
  const requests = [];
  let transfer = 'reseed';

  session.sessionId = 'old-session';
  apiHarness.post = async (url, body) => {
    requests.push({ url, body });

    return url.endsWith('/preview')
      ? { transfer, workspaceKey: 'checked-workspace' }
      : { compact: { kind: 'native', contextTokens: 10 } };
  };
  await chat.compact(session.id);
  assert.equal(requests.length, 1, 'без подтверждения не отправляется compact');
  assert.match(session.error, /подтвердите перенос/u);
  assert.equal(session.sessionId, 'old-session');
  transfer = 'resume';
  await chat.compact(session.id);
  assert.equal(requests.at(-1).url, '/api/chat/compact');
  assert.equal(requests.at(-1).body.workspaceKey, 'checked-workspace');
  assert.deepEqual(requests.at(-1).body.workdir, FIRST);
});

/**
 * Ответ предпросмотра сервера: способ переноса, ревизия для CAS и фактическая папка.
 * Ревизия совпадает с записью фикстуры, поэтому переход проходит проверку CAS.
 */
function preview(transfer, workspaceKey, cwd) {
  return {
    transfer,
    revision: 1,
    workspaceKey,
    target: { cwd },
  };
}

/**
 * Сервер подтверждает переход: запись чата с новой задачей/папкой и завершённым журналом.
 * Копия снимается через JSON, чтобы ответ не делил реактивные объекты с состоянием окна.
 */
function committed(session, body, extra = {}) {
  return {
    chat: {
      ...JSON.parse(JSON.stringify(session)),
      taskId: body.taskId,
      workdir: body.workdir,
      revision: 2,
      workdirState: { transition: { id: body.operationId, phase: 'done' } },
      ...extra,
    },
  };
}

test('resume-переход идёт без окна выбора, а задача даёт чату своё название', async () => {
  const { chat, session } = await fixture();
  const dialogDuringChange = [];

  globalThis.__chatBoard.data = { tasks: [{ id: 1234, title: 'Заголовок задачи' }] };
  apiHarness.post = async (url, body) => {
    if (url.endsWith('/preview')) {
      return preview('resume', 'task', '/workspace/task');
    }

    dialogDuringChange.push(Boolean(session.workdirProposal));

    return committed(session, body);
  };

  assert.equal(await chat.setTask('chat', '1234'), true);
  assert.deepEqual(dialogDuringChange, [false], 'resume и чат без памяти не открывают окно выбора');
  assert.equal(session.taskId, '1234');
  assert.equal(chat.tabLabel(session), '#1234 Заголовок задачи');
  assert.equal(session.title || '', '');
});

test('задача через окно выбора получает название только после подтверждения', async () => {
  const { chat, session } = await fixture();

  globalThis.__chatBoard.data = { tasks: [{ id: 1234, title: 'Заголовок задачи' }] };
  apiHarness.post = async (url, body) => (url.endsWith('/preview')
    ? preview('reseed', 'task', '/workspace/task')
    : committed(session, body));

  assert.equal(await chat.setTask('chat', '1234'), false);
  assert.ok(session.workdirProposal, 'reseed ждёт решения человека');
  assert.notEqual(chat.tabLabel(session), '#1234 Заголовок задачи');
  assert.equal(await chat.commitWorkdir('chat', 'summary'), true);
  assert.equal(session.taskId, '1234');
  assert.equal(chat.tabLabel(session), '#1234 Заголовок задачи');
  assert.equal(session.title || '', '');
});

test('обрыв связи на resume-переходе открывает повтор того же запроса', async () => {
  const { chat, session } = await fixture();
  const changes = [];

  apiHarness.post = async (url, body) => {
    if (url.endsWith('/preview')) {
      return preview('resume', 'next', SECOND.path);
    }

    changes.push(body);

    if (changes.length === 1) {
      throw new Error('Failed to fetch');
    }

    return committed(session, body);
  };

  assert.equal(await chat.proposeWorkdir('chat', { taskId: null, workdir: SECOND }, true), false);
  assert.equal(session.workdirProposal?.transfer, 'resume', 'исход неизвестен — окно предлагает повтор');
  assert.deepEqual(session.workdir, FIRST);
  assert.equal(await chat.commitWorkdir('chat', 'reset'), true);
  assert.deepEqual(changes[1], changes[0], 'повтор несёт то же тело и тот же operationId');
  assert.deepEqual(session.workdir, SECOND);
  assert.equal(session.workdirProposal, null);
});

test('определённый отказ перехода по задаче виден в разговоре и не оставляет окна', async () => {
  const { chat, session } = await fixture();

  apiHarness.post = async (url) => {
    if (url.endsWith('/preview')) {
      throw Object.assign(new Error('Каталог не найден: /workspace/task'), {
        status: 409,
        data: { error: 'workdir_missing' },
      });
    }

    throw new Error('change не должен вызываться');
  };

  assert.equal(await chat.setTask('chat', '1234'), false);
  assert.equal(session.taskId, null);
  assert.equal(session.workdirProposal ?? null, null);
  assert.match(session.messages.at(-1)?.text || '', /Каталог не найден/u);
  assert.equal(session.messages.at(-1)?.role, 'error');
});

test('предпросмотр не отправляет на сервер чистый чат целиком', async () => {
  const { chat, session } = await fixture();
  const patches = [];
  const priorPatch = apiHarness.patch;

  apiHarness.patch = async (url, body) => {
    patches.push({ url, body });

    return priorPatch(url, body);
  };
  apiHarness.post = async () => preview('none', 'first', FIRST.path);

  await chat.previewWorkdir('chat');
  assert.equal(patches.length, 0, 'чистый чат уже совпадает с сервером');
  session.draft = 'Несохранённый черновик';
  await chat.previewWorkdir('chat');
  assert.equal(patches.length, 1, 'несохранённая view-правка уходит до чтения записи сервером');
});

test('выбор текущей папки без переноса памяти не создаёт перехода', async () => {
  const { chat, session } = await fixture();
  const urls = [];

  apiHarness.post = async (url) => {
    urls.push(url);

    return preview('none', 'first', FIRST.path);
  };

  assert.equal(await chat.proposeWorkdir('chat', { taskId: null, workdir: { ...FIRST } }, true), true);
  assert.deepEqual(urls, ['/api/chat/workdir/preview']);
  assert.deepEqual(chat.defWorkdir, FIRST, 'явный выбор всё равно становится умолчанием');
  assert.equal(session.workdirProposal ?? null, null);
});

test('подтверждение сервера с полем вне снимка не делает чат вечно несохранённым', async () => {
  const { chat, session } = await fixture();
  let puts = 0;

  // ACK PATCH не несёт «полей вне снимка»: view-база обновляется сама,
  // повторной отправки неизменённого чата нет.
  const priorPatch = apiHarness.patch;

  apiHarness.patch = async (url, body) => {
    puts += 1;

    return priorPatch(url, body);
  };
  session.draft = 'Черновик';
  await chat._writeChat('chat');
  assert.equal(puts, 1);
  await chat._writeChat('chat');
  assert.equal(puts, 1, 'неизменённый чат повторно не отправляется');
});

test('PD-chat-catalog: deleted очищает default/recent, поздняя мета не возвращает выбор', async () => {
  const { chat, session } = await fixture();
  const choice = {
    kind: 'project',
    projectId: 'demo',
    repoKey: null
  };

  session.workdir = choice;
  chat.defWorkdir = choice;
  chat.recentWorkdirs = [choice, FIRST];
  chat.initPerms();
  globalThis.__chatSse('projects-changed', {
    id: 'demo',
    revision: 4,
    kind: 'deleted'
  });
  assert.deepEqual(chat.defWorkdir, { kind: 'grigdesk' });
  assert.deepEqual(chat.recentWorkdirs, [FIRST]);
  assert.deepEqual(session.workdir, choice, 'папка старого разговора сохраняется');
  globalThis.__chatSse('chat-store-meta', {
    origin: 'other-window', meta: { defWorkdir: choice, recentWorkdirs: [choice, FIRST] },
  });
  assert.deepEqual(chat.defWorkdir, { kind: 'grigdesk' });
  assert.deepEqual(chat.recentWorkdirs, [FIRST]);
});
