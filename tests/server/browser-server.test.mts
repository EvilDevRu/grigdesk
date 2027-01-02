import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import { createBrowserBroker } from '../../server/src/lib/browser/browserBroker.ts';
import type { publicRequestLog } from '../../server/src/lib/browser/browserRequests.ts';
import { parseServerTabCommand } from '../../shared/browser/serverBrowserContracts.ts';
import { createServerWorkspace } from '../../server/src/lib/browser/serverWorkspace.ts';
import {
  real, serverBrowserFixture as fixture, serverBrowserSite as site,
} from './helpers/browserServer.mts';

test('Список вкладок доступен без предварительных настроек', async (t) => {
  const { request, invoke } = await fixture(t);

  assert.deepEqual((await request('server')).json(), { tabs: [] });
  assert.deepEqual(await invoke({ action: 'list' }), { ok: true, tabs: [] });
  assert.equal((await request('server', undefined, { cookie: '' })).statusCode, 401);
  assert.equal((await request('server', undefined,
    { cookie: '', 'x-grigdesk-internal': 'internal' })).statusCode, 403);
  assert.equal((await request('server/tab', { action: 'evaluate', tabId: 'id' })).statusCode, 400);
  assert.equal((await request('server/prepare', { chatId: 'own', url: 'file:///a' })).statusCode, 400);
});

test('Каждая проверка списка сверяет владельца и право запуска ровно один раз', async (t) => {
  const { service } = await fixture(t);
  const owner = JSON.stringify(['task', 'sample', '77', 'attempt']);
  let owners = 0;
  let proofs = 0;
  const remove = service.owners.register('task', {
    owner: async () => {
      owners += 1;

      return owner;
    },
  });

  t.after(remove);

  const result = await service.access.invoke(owner, { action: 'list' }, {
    authorize: async () => {
      proofs += 1;

      return true;
    },
  });

  assert.deepEqual(result, { ok: true, tabs: [] });
  assert.equal(owners, proofs);
  assert.ok(owners >= 3 && owners <= 4);
});

test('Стандартные веб-порты запрещают открытие и человеку, и агенту', async (t) => {
  for (const port of [80, 443]) {
    await t.test(`Порт ${port}`, async (t) => {
      const { request, invoke, root } = await fixture(t, undefined, port);
      const url = 'https://example.test/';
      const response = await request('server/prepare', { chatId: 'own', url });

      assert.equal(response.statusCode, 503);
      assert.deepEqual(response.json(), { error: 'browser_port_unsupported' });
      await assert.rejects(invoke({ action: 'open', url }), /browser_port_unsupported/u);
      assert.deepEqual((await request('server')).json(), { tabs: [] });
      await assert.rejects(stat(path.join(root, 'prefs.json')), { code: 'ENOENT' });
    });
  }
});

test('Команды человека ограничены одним кадром и не содержат полей полномочий', () => {
  const base = {
    action: 'click',
    tabId: 'tab',
    frameId: 'image',
    x: 0.1,
    y: 0.9,
  };

  assert.deepEqual(parseServerTabCommand(base), base);

  for (const patch of [{ owner: 'fake' }, { x: 1 }, { y: -1 }, { frameId: '' }, { x: NaN }]) {
    assert.throws(() => parseServerTabCommand({ ...base, ...patch }), /browser_request_invalid/u);
  }

  assert.throws(() => parseServerTabCommand({
    action: 'key',
    tabId: 'tab',
    frameId: 'image',
    key: 'Control+L',
  }), /browser_request_invalid/u);
});

test('Серверная очередь проверяет proof перед эффектом и не повторяет отменённый ввод', async () => {
  let start!: () => void;
  let finish!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const calls: string[] = [];

  const permit = { grantEpoch: 1, authorize: async () => true };
  const broker = createBrowserBroker(async (_owner, input, _epoch, check) => {
    calls.push(input.action);
    start();
    await held;
    await check();
    calls.push('effect');

    return { ok: true };
  });

  const abort = new AbortController();
  const first = broker.invoke('owner', { action: 'snapshot', tabId: 'tab' }, {
    ...permit,
    signal: abort.signal,
  });

  await started;

  const next = broker.invoke('owner', { action: 'console', tabId: 'tab' }, permit);

  abort.abort();
  await assert.rejects(first, /outcome_unknown/u);
  assert.deepEqual(calls, ['snapshot']);
  finish();
  await next;
  assert.deepEqual(calls, ['snapshot', 'console', 'effect']);
  broker.close();
});

/**
 * Chromium отдаёт базовый JPEG. Из заголовка кадра читаем фактические
 * размеры картинки, чтобы не принять подтверждение resize за результат.
 */
function jpegSize(data: string) {
  const bytes = Buffer.from(data, 'base64');
  const header = bytes.indexOf(Buffer.from([0xff, 0xc0]));

  assert.ok(header > 1);

  return [bytes.readUInt16BE(header + 7), bytes.readUInt16BE(header + 5)];
}

test('Chromium отмечает вторую иконку на копии кадра и доставляет ровно один клик',
  { skip: !real, timeout: 45000 }, async (t) => {
    const { invoke } = await fixture(t);
    const url = await site(t);
    const { tabId } = await invoke({ action: 'open', url: url + 'icons' });
    const read = () => invoke({ action: 'snapshot', tabId });
    const { elements, pageEpoch } = await read();

    assert.equal(elements.length, 2);
    assert.equal(elements[1].candidate, true);

    const target = {
      tabId,
      pageEpoch,
      ref: elements[1].ref,
    };
    const original = await invoke({ action: 'screenshot', tabId });
    const marked = await invoke({ action: 'screenshot', ...target });
    const data = marked.content[0].data;

    assert.deepEqual(jpegSize(data), jpegSize(original.content[0].data));
    assert.equal(data === original.content[0].data, false);
    assert.equal((await invoke({ action: 'click', ...target })).ok, true);
    assert.equal((await read()).text.trim(), 'click-1');
  });

test('Chromium открывает меню на доверенный pointerdown и один раз выбирает пункт с переходом',
  { skip: !real, timeout: 45000 }, async (t) => {
    const { invoke } = await fixture(t);
    const url = await site(t);
    const { tabId } = await invoke({ action: 'open', url: url + 'pointer' });
    const read = () => invoke({ action: 'snapshot', tabId });

    /**
     * Ссылки меняются между открытием списка и выбором пункта.
     * Переход может прийти как перед подтверждением ввода, так и сразу после него.
     */
    async function choose(role: string) {
      const { elements, pageEpoch } = await read();
      const item = elements.find((entry: { role: string }) => entry.role === role);

      assert.ok(item);

      const result = await invoke({
        action: 'click',
        tabId,
        ref: item.ref,
        pageEpoch,
      });

      assert.equal(result.ok, true);
    }

    await choose('combobox');
    await choose('option');
    assert.match((await read()).text, /Открытий 1, выборов 1/u);
  });

test('Запросы и ошибка до перехода на вход видны после смены документа',
  { skip: !real, timeout: 45000 }, async (t) => {
    const { invoke } = await fixture(t);
    const url = await site(t);
    const { tabId } = await invoke({ action: 'open', url: url + 'record' });
    const { pageEpoch } = await invoke({ action: 'snapshot', tabId });

    await invoke({
      action: 'requests',
      tabId,
      pageEpoch,
      start: true,
    });
    await invoke({
      action: 'click',
      tabId,
      ref: 'e1',
      pageEpoch,
    });

    for (let attempt = 0; attempt < 50; attempt++) {
      const log: ReturnType<typeof publicRequestLog> = await invoke({ action: 'requests', tabId });

      assert.ok(log.ok);

      const completed = log.requests.filter((row) => row.outcome === 'finished');

      if (completed.some((row) => row.path === '/login')) {
        assert.equal(log.truncated, false);
        assert.doesNotMatch(JSON.stringify(log), /private|marker/u);
        assert.ok(completed.some((row) =>
          row.path === '/api/logout' && row.method === 'POST' && row.status === 200));
        assert.ok(log.errors.some((row) => row.reason === 'null-read'));

        return;
      }

      await delay(50);
    }

    assert.fail('В журнале нет завершённой навигации на страницу входа');
  });

test('Сайт видит смену доступности и видимости. Остальные вкладки работают как обычно',
  { skip: !real, timeout: 45000 }, async (t) => {
    const { invoke, request } = await fixture(t);
    const url = await site(t) + 'conditions';
    const { tabId } = await invoke({ action: 'open', url });
    const other = await invoke({ action: 'open', url: url + '?second' });
    const run = (action: string, extra = {}) => invoke({
      action,
      tabId,
      ...extra,
    });

    /**
     * Сверяем состояние в тексте страницы, включая результат настоящего fetch.
     * Новый снимок меняет эпоху даже при том же самом адресе.
     */
    async function observed(expected: string) {
      for (let attempt = 0; attempt < 50; attempt++) {
        const snapshot = await run('snapshot');

        if (snapshot.text.includes(expected)) {
          return snapshot.pageEpoch;
        }

        await delay(50);
      }

      assert.fail('Нет реакции сайта — ' + expected);
    }

    const first = await observed('true/false/visible');

    await run('visibility', { hidden: true, pageEpoch: first });
    await run('network', { offline: true, pageEpoch: await observed('true/true/hidden') });
    await run('click', { ref: 'e1', pageEpoch: await observed('false/true/hidden') });
    await observed('unreachable');
    assert.match((await invoke({ action: 'snapshot', tabId: other.tabId })).text, /true\/false\/visible/u);

    const panel = (await request('server/tab', { action: 'frame', tabId })).json().tab;
    const pause = await request('server/tab', {
      action: 'pause',
      tabId,
      pageEpoch: panel.pageEpoch,
      grantEpoch: panel.grantEpoch,
    });
    const paused = pause.json().tab;
    const resume = await request('server/tab', {
      action: 'resume',
      tabId,
      pageEpoch: paused.pageEpoch,
      grantEpoch: paused.grantEpoch,
    });

    assert.equal(resume.statusCode, 200);
    await run('click', { ref: 'e1', pageEpoch: await observed('true/false/visible') });
    await observed('connected');
  });

test('Chromium без окна: агент, просмотр, пауза, ввод и возврат управления',
  { skip: !real, timeout: 45000 }, async (t) => {
    const { request, invoke, service, other } = await fixture(t);
    const url = await site(t);
    const opened = await invoke({ action: 'open', url });
    const { tabId } = opened;
    const run = (action: string, extra = {}) => invoke({
      action,
      tabId,
      ...extra,
    });
    const input = (action: string, extra = {}) => request('server/tab', {
      action,
      tabId,
      ...extra,
    });

    assert.equal(opened.url, url);
    assert.equal((await invoke({ action: 'list' })).tabs.length, 1);
    assert.deepEqual(await service.access.invoke(other, { action: 'list' }), { ok: true, tabs: [] });
    await assert.rejects(service.access.invoke(other, { action: 'snapshot', tabId }), /access_denied/u);

    const first = await run('snapshot');
    const { pageEpoch } = first;

    assert.equal(first.untrusted, true);
    assert.equal(first.elements[0].name, 'Поле');
    assert.deepEqual(await run('fill', {
      ref: 'e2',
      text: 'Нельзя',
      pageEpoch,
    }), { ok: false, error: 'invalid_fill' });
    assert.deepEqual(await run('click', { ref: 'e123', pageEpoch }),
      { ok: false, error: 'stale_element' });
    await run('fill', {
      ref: 'e1',
      pageEpoch,
      text: 'Работает',
    });
    await run('fill', {
      ref: 'e3',
      pageEpoch,
      text: 'Второй',
    });
    await run('click', { ref: 'e2', pageEpoch });
    assert.match((await run('snapshot')).text, /РаботаетВторой/u);
    await assert.rejects(run('click', { ref: 'e2', pageEpoch }), /stale_page/u);
    assert.ok((await run('console')).console.some((row: { text: string }) => row.text === 'Готово'));

    await run('resize', { width: 2560, height: 1600 });
    assert.deepEqual(jpegSize((await run('screenshot')).content[0].data), [1280, 800]);
    await run('resize', { width: 390, height: 844 });
    assert.equal((await run('screenshot')).content[0].mimeType, 'image/jpeg');

    const snapshot = (await input('frame')).json();

    assert.deepEqual(jpegSize(snapshot.data), [390, 844]);

    const pause = await input('pause', {
      pageEpoch: snapshot.tab.pageEpoch,
      grantEpoch: snapshot.tab.grantEpoch,
    });

    assert.equal(pause.statusCode, 200, pause.body);
    assert.deepEqual(jpegSize((await input('frame')).json().data), [1280, 800]);
    await assert.rejects(run('snapshot'), /access_denied/u);
    assert.equal((await input('type', { frameId: snapshot.frameId, text: 'stale' })).statusCode, 409);

    /**
     * Повтор команды со старым идентификатором изображения отклоняется,
     * даже если адрес страницы и документ остались прежними.
     */
    const act = async (action: string, extra: object) => {
      const current = (await input('frame')).json();
      const payload = { frameId: current.frameId, ...extra };

      assert.equal((await input(action, payload)).statusCode, 200);
      assert.equal((await input(action, payload)).statusCode, 409);
    };

    await act('click', { x: 0.05, y: 0.03 });
    await act('key', { key: 'Control+a' });
    await act('type', { text: 'Вручную' });

    const current = (await input('frame')).json();

    assert.equal((await input('resume', {
      grantEpoch: current.tab.grantEpoch, pageEpoch: current.tab.pageEpoch,
    })).statusCode, 200);

    const fresh = await run('snapshot');

    await run('click', { pageEpoch: fresh.pageEpoch, ref: 'e2' });
    assert.match((await run('snapshot')).text, /ВручнуюВторой/u);
    await run('scroll', { pageEpoch: (await run('snapshot')).pageEpoch, deltaY: 400 });
    await run('close');
    assert.deepEqual((await request('server')).json().tabs, []);
  });

/**
 * Qt обменивает отдельный ключ на сессию того же тестового Fastify.
 * Списки приложения синтетические, вкладка и команды ввода настоящие.
 */
async function qtFixture(f: Awaited<ReturnType<typeof fixture>>) {
  const { app, root, cookie } = f;
  const key = randomBytes(32).toString('base64url');
  const keyPath = path.join(root, 'test-window');
  const chat = {
    id: 'own',
    title: 'Проверка формы',
    revision: 1,
    model: 'Тест',
    modelRef: { provider: 'fixture', model: 'Тест' },
  };
  let turnId = '';
  const messages = [
    { role: 'user', text: 'Проверь форму на стенде.' },
    { role: 'assistant', text: 'Открыл страницу. Можно проверить ввод вместе.' },
  ];

  await writeFile(keyPath, key, { mode: 0o600 });
  app.addHook('onRequest', async (_request, reply) => {
    reply.header('X-GrigDesk-Api', '0.1');
  });
  app.get('/api/auth/state', async (request) => ({
    method: 'window-key',
    configured: true,
    authenticated: request.headers.cookie === cookie,
  }));
  app.post('/api/auth/window-session', async (request, reply) => {
    if (request.headers['x-grigdesk-window-key'] !== key) {
      return reply.code(403).send({});
    }

    reply.header('Set-Cookie', cookie + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=600');

    return {};
  });
  app.get('/api/plugins', async () => ({ plugins: [] }));
  app.get('/api/providers', async () => ({ providers: [] }));
  app.get('/api/projects', async () => ({ projects: [] }));
  app.get('/api/tasks', async () => ({ tasks: [] }));
  app.get('/api/chat/store/list', async () => ({
    listProtocol: 2,
    historyWindowProtocol: 1,
    turnProtocol: 1,
    serverHistoryProtocol: 1,
    workdirProtocol: 1,
    sessions: [chat],
    archived: [],
    page: { hasMore: false },
  }));
  app.get('/api/chat/store/chat/own', async () => ({
    serverHistoryProtocol: 1,
    chat: { ...chat, messages },
    window: {
      offset: 0,
      end: messages.length,
      total: messages.length,
      baseHash: 'fixture',
      prefixHash: 'prefix',
    },
  }));
  app.post('/api/chat/workdir/preview', async () => ({
    revision: chat.revision,
    workspaceKey: 'fixture',
    transfer: 'none',
  }));

  type ChatPost = {
    turnId: string;
    chatKey: string;
    message: string;
  };

  app.post<{ Body: ChatPost }>('/api/chat', async (request, reply) => {
    assert.equal(request.body.chatKey, chat.id);
    assert.equal(request.body.message, 'Покажи открытую страницу.');
    messages.push({ role: 'user', text: request.body.message });
    turnId = request.body.turnId;

    return reply.code(202).send({ accepted: true, turnId });
  });
  app.get('/api/chat/turns', async () => ({
    turns: { [turnId]: { chatKey: chat.id, state: 'running' } },
  }));
  app.get('/api/chat/active', async () => ({ active: [] }));

  const origin = await app.listen({ host: '127.0.0.1', port: 0 });

  return {
    ...process.env,
    GRIGDESK_QT_TEST_BROWSER_PORT: new URL(origin).port,
    GRIGDESK_QT_TEST_BROWSER_KEY: keyPath,
    GRIGDESK_WINDOW_KEY_PATH: keyPath,
    QT_QPA_PLATFORM: 'offscreen',
    QT_QUICK_BACKEND: 'software',
  };
}

const smoke = process.env.GRIGDESK_QT_TEST_BINARY;

/**
 * Qt получает только синтетическое окно. Заданный URL проверяет запуск
 * через панель с нуля, пустой — перехват готовой вкладки и возврат агенту.
 */
async function runQt(t: Parameters<typeof fixture>[0],
  env: Awaited<ReturnType<typeof qtFixture>>, url = '',
) {
  const { stdout } = await promisify(execFile)(smoke!, ['serverBrowser'], {
    env: { ...env, GRIGDESK_QT_TEST_BROWSER_URL: url },
    timeout: 40000,
  }).catch((error) => {
    t.diagnostic(error.stdout);

    throw error;
  });

  assert.match(stdout, /PASS\s+: ChatTest::serverBrowser/u);
}

test('Ручное открытие и закрытие вкладки из панели Qt без настроек',
  { skip: !real || !smoke, timeout: 60000 }, async (t) => {
    const f = await fixture(t);
    const env = await qtFixture(f);
    const visits: string[] = [];
    const url = await site(t, '', visits);

    await runQt(t, env, url + 'qt');
    assert.equal(visits.filter((path) => path === '/qt').length, 1);
    assert.deepEqual((await f.request('server')).json(), { tabs: [] });
    assert.deepEqual(await f.invoke({ action: 'list' }), { ok: true, tabs: [] });
  });

test('Qt, Go и Chromium: ввод по кадру в той же вкладке и работа агента после закрытия окна',
  { skip: !real || !smoke, timeout: 60000 }, async (t) => {
    const f = await fixture(t);
    const env = await qtFixture(f);
    const url = await site(t) + 'qt';
    const { tabId } = await f.invoke({ action: 'open', url });

    await runQt(t, env);

    const after = await f.invoke({ action: 'snapshot', tabId });

    assert.match(after.text, /Тест Qt/u);
  });

test('Сервер отделяет профиль вкладки, смена сайта ждёт ручной выдачи',
  { skip: !real, timeout: 30000 }, async (t) => {
    const { request, invoke, remove } = await fixture(t);
    const target = await site(t);
    const source = await site(t, target);
    const prepare = await request('server/prepare', { chatId: 'own', url: source + 'session' });

    assert.equal(prepare.statusCode, 200, prepare.body);

    const paused = prepare.json().tab;
    const { tabId } = paused;

    assert.equal(paused.paused, true);
    assert.deepEqual((await invoke({ action: 'list' })).tabs, []);
    await assert.rejects(invoke({ action: 'snapshot', tabId }), /browser_access_denied/u);

    const resume = await request('server/tab', {
      action: 'resume',
      tabId,
      grantEpoch: paused.grantEpoch,
      pageEpoch: paused.pageEpoch,
    });

    assert.equal(resume.statusCode, 200);
    assert.equal((await invoke({ action: 'snapshot', tabId })).text, 'clean');

    const next = await invoke({ action: 'open', url: source + 'fresh' });

    assert.equal((await invoke({ action: 'snapshot', tabId: next.tabId })).text, 'clean');

    const before = (await invoke({ action: 'list' })).tabs;

    assert.equal(before.length, 2);
    assert.deepEqual(await invoke({ action: 'open', url: source + 'redirect' }), {
      ok: false,
      error: 'access_revoked',
    });
    assert.deepEqual((await invoke({ action: 'list' })).tabs, before);

    const human = (await request('server')).json().tabs;
    const switched = human.find((row: { origin: string }) => row.origin === new URL(target).origin);

    assert.ok(switched?.paused);
    assert.equal(human.length, 3);

    remove();
    assert.deepEqual((await request('server')).json().tabs, []);
    assert.equal((await request('server/tab', { action: 'frame', tabId })).statusCode, 409);
  });

test('Остановка сервера прерывает очередь и не отдаёт поздний ответ',
  async () => {
    let notify!: () => void;
    let done!: () => void;
    const started = new Promise<void>((resolve) => {
      notify = resolve;
    });
    const closing = new Promise<void>((resolve) => {
      done = resolve;
    });

    const permit = { grantEpoch: 1, authorize: async () => true };
    const broker = createBrowserBroker(async () => {
      notify();
      await closing;

      return { secret: true };
    });

    const current = broker.invoke('first', { action: 'console', tabId: 'tab' }, permit);

    await started;

    const queued = broker.invoke('first', { action: 'snapshot', tabId: 'tab' }, permit);

    await new Promise<void>((resolve) => setImmediate(resolve));
    broker.close();
    await assert.rejects(current, /outcome_unknown/u);
    await assert.rejects(queued, /browser_unavailable/u);
    done();
    await assert.rejects(broker.invoke('next', { action: 'list' }, permit), /browser_unavailable/u);
  });

test('Зависшее создание страницы освобождает очередь и не оставляет вкладку', async (t) => {
  const { service } = await fixture(t);
  const owner = JSON.stringify(['chat', null, 'own', null]);
  const workspace = createServerWorkspace({
    access: service.access,
    port: 0,
    exists: service.owners.exists,
    pool: {
      acquire: () => new Promise<never>(() => {}),
      close: async () => {},
    },
  });

  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => t.mock.timers.reset());

  const pending = workspace.prepare(owner, 'http://127.0.0.1/');

  t.mock.timers.tick(12000);
  await assert.rejects(pending, /outcome_unknown/u);
  assert.deepEqual(await workspace.list(), []);
  await workspace.close();
});

test('Порт приложения закрыт для вкладок и переходов с локального сайта',
  { skip: !real, timeout: 30000 }, async (t) => {
    const visits: string[] = [];
    const target = await site(t, '', visits);
    const origin = await site(t, target);
    const port = Number(new URL(target).port);
    const { request, invoke } = await fixture(t, undefined, port);

    await assert.rejects(invoke({ action: 'open', url: target }), /browser_origin_forbidden/u);
    assert.deepEqual(visits, []);
    await assert.rejects(invoke({ action: 'open', url: origin + 'redirect' }), /browser_load_failed/u);
    assert.deepEqual(visits, []);
    assert.deepEqual((await request('server')).json().tabs, []);

    const { tabId } = await invoke({ action: 'open', url: origin + 'ws' });
    let text = '';

    for (let count = 0; count < 10 && !text; count += 1) {
      text = (await invoke({ action: 'snapshot', tabId })).text;
    }

    assert.equal(text, 'closed');
    assert.deepEqual(visits, []);
  });
