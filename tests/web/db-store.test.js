import assert from 'node:assert/strict';
import test from 'node:test';
import { projectCatalog } from './fixtures/projects/data.mjs';

import { compileModule, webFile } from './helpers/compile-vue.js';
import { installUiBrowser } from './helpers/ui-components.js';

function session(overrides = {}) {
  return {
    id: 'session-a',
    profileId: 'fixture',
    projectId: 'grigdesk',
    label: 'Боевая',
    role: 'read',
    engine: 'mysql',
    prod: true,
    via: 'ssh',
    agentAllowed: false,
    generation: 1,
    readOnlyActive: true,
    openedAt: '2026-09-08T08:00:00.000Z',
    ...overrides,
  };
}

const ACTIONS_PATH = webFile('src/actions/db/index.ts');
const STORE_PATH = webFile('src/stores/db.ts');

/**
 * Операции DB используют реальный стор и управляемый общий транспорт.
 * События доставляются сохранённым подписчикам без отдельного EventSource.
 */
async function dbSection(t, api) {
  await installUiBrowser(t, 'https://grigdesk.test/#/db');
  globalThis.__dbStoreApi = api;

  const listeners = [];

  globalThis.__dbProjectListeners = listeners;
  const module = await compileModule(ACTIONS_PATH, {
    stubs: {
      './apiClient.ts': 'export const api = globalThis.__dbStoreApi;',
      '../../composables/useSse.ts': 'export const sseSubscribe = (fn) => {'
        + ' globalThis.__dbProjectListeners.push(fn); return () => {}; };',
    },
  });
  const { createPinia, setActivePinia } = await import(
    '../../web/node_modules/pinia/dist/pinia.mjs'
  );

  setActivePinia(createPinia());
  const store = module.useDbStore();

  t.after(() => {
    store.$dispose();
    delete globalThis.__dbStoreApi;
  });

  return {
    module,
    store,
    emit: (name, data) => listeners.forEach((fn) => fn(name, data))
  };
}

test('пароль DB-сессии отправляется raw bytes и не попадает в JSON', async (t) => {
  const calls = [];
  const { module } = await dbSection(t, {
    async postBytes(path, body, options) {
      calls.push({ path, body: new TextDecoder().decode(body), options });

      return { session: session() };
    },
  });

  await module.openDbSession('fixture', 'DB_PASSWORD_SENTINEL_91012', 'ssh-session-a');

  assert.deepEqual(calls, [{
    path: '/api/db/profiles/fixture/sessions',
    body: 'DB_PASSWORD_SENTINEL_91012',
    options: { headers: { 'x-grigdesk-ssh-session-id': 'ssh-session-a' } },
  }]);
});

test('DB store получает движки профили сессии запросы и журнал общим API', async (t) => {
  const paths = [];
  const { module } = await dbSection(t, {
    async get(path) {
      paths.push(path);
      if (path.endsWith('/engines')) return { engines: [] };
      if (path.endsWith('/profiles')) return { profiles: [] };
      if (path.endsWith('/sessions')) return { sessions: [] };
      if (path.endsWith('/queries')) return { queries: [] };

      return { items: [] };
    },
  });

  await module.loadDb();

  assert.deepEqual(paths, [
    '/api/db/engines',
    '/api/db/profiles',
    '/api/db/sessions',
    '/api/db/queries',
    '/api/db/audit',
  ]);
});

test('DB store получает проекты отдельно от общего обновления панели', async (t) => {
  const { module, store } = await dbSection(t, {
    async get(path) {
      assert.equal(path, '/api/projects?scope=all');

      return projectCatalog(['grigdesk', 'shop'], ['shop']);
    },
  });

  await module.loadDbProjects();

  // Признак архива входит в контракт списка: по нему форма решает, кому можно
  // заводить новый профиль базы.
  assert.deepEqual(store.projects.map(({ id, title, archivedAt }) => ({ id, title, archivedAt })), [
    { id: 'grigdesk', title: 'grigdesk', archivedAt: null },
    { id: 'shop', title: 'shop', archivedAt: '2026-11-17T00:00:00Z' },
  ]);
  assert.equal(store.projectsLoading, false);
  assert.equal(store.projectsError, '');
});

test('консоль человека отправляет серверный контракт text и params', async (t) => {
  const calls = [];
  const { module } = await dbSection(t, {
    async post(path, body) {
      calls.push({ path, body });

      return { queryId: 'query-a' };
    },
    async get(path) {
      assert.equal(path, '/api/db/queries');

      return { queries: [] };
    },
  });

  await module.runDbQuery('session-a', 'SELECT id FROM orders WHERE id = ?', [42]);

  assert.deepEqual(calls, [{
    path: '/api/db/sessions/session-a/query',
    body: { text: 'SELECT id FROM orders WHERE id = ?', params: [42] },
  }]);
});

test('raw API сохраняет заголовок выбранной SSH-сессии', async (t) => {
  await installUiBrowser(t, 'https://grigdesk.test/#/db');
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return new Response(JSON.stringify({ session: { id: 'db-session-a' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  const { api } = await import(`../../web/src/shared/apiClient.ts?db-raw=${Date.now()}`);
  await api.postBytes(
    '/api/db/profiles/fixture/sessions',
    new TextEncoder().encode('secret'),
    { headers: { 'x-grigdesk-ssh-session-id': 'ssh-session-a' } },
  );

  assert.deepEqual(requests[0].options.headers, {
    'x-grigdesk-ssh-session-id': 'ssh-session-a',
    'Content-Type': 'application/octet-stream',
  });
});

test('панель объясняет исход прерывания вместо молчания', async (t) => {
  const outcomes = [
    { ok: false, error: 'cancel_not_supported' },
    { ok: true, method: 'connection' },
    { ok: true, method: 'query' },
  ];
  const { module, store } = await dbSection(t, {
    async post() {
      return outcomes.shift();
    },
    async get() {
      return { queries: [] };
    },
  });
  const notices = [];

  await module.cancelDbQuery('query-a');
  notices.push(store.cancelNotice);
  await module.cancelDbQuery('query-b');
  notices.push(store.cancelNotice);
  await module.cancelDbQuery('query-c');
  notices.push(store.cancelNotice);

  assert.deepEqual(notices, [
    'Команда уже выполняется на сервере и прервать её нечем — дождитесь ответа.',
    'Запрос снят вместе с соединением — сессия закрыта, откройте её заново.',
    '',
  ]);
});

test('стор баз не знает ни путей API, ни транспорта', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(STORE_PATH, 'utf8');
  const imports = [...source.matchAll(/^import[^;]*from '([^']+)';/gm)].map(([, from]) => from);

  assert.deepEqual(imports.sort(), [
    '../../../shared/plugins/db/dbContracts.ts',
    '../../../shared/plugins/ssh/sshContracts.ts',
    '../composables/useConnectionProjects.ts',
    'pinia',
  ]);
  assert.equal(/\/api\//u.test(source), false, 'адреса API живут в слое операций');
});

test('повреждённая сводка не становится списком профилей на экране', async (t) => {
  const { module, store } = await dbSection(t, {
    async get(path) {
      if (path.endsWith('/profiles')) {
        return { profiles: [{ id: 'p1', role: 'админ' }] };
      }
      if (path.endsWith('/engines')) return { engines: [] };
      if (path.endsWith('/sessions')) return { sessions: [] };
      if (path.endsWith('/queries')) return { queries: [] };

      return { items: [] };
    },
  });

  await module.loadDb();

  assert.deepEqual(store.profiles, []);
  assert.match(store.error, /Некорректный ответ баз данных/u);
});

test('потерянная сессия не подменяет собой строку списка при смене доступа', async (t) => {
  const { module, store } = await dbSection(t, {
    async put() {
      return { ok: false, error: 'session_lost' };
    },
  });

  store.sessions = [session({ agentAllowed: true })];
  await module.setDbAgentAccess('session-a', false);

  assert.deepEqual(store.sessions, [session({ agentAllowed: true })]);
});

test('отказ аудита не скрывает живые сессии, а восстановление снимает предупреждение', async (t) => {
  let broken = true;
  const { module, store } = await dbSection(t, {
    /**
     * Только журнал меняет исход; остальные ответы остаются согласованным снимком.
     * Так проверяется доступность консоли при независимом отказе аудита.
     */
    async get(path) {
      if (path.endsWith('/engines')) {
        return { engines: [] };
      }

      if (path.endsWith('/profiles')) {
        return { profiles: [] };
      }

      if (path.endsWith('/sessions')) {
        return { sessions: [session()] };
      }

      if (path.endsWith('/queries')) {
        return { queries: [] };
      }

      if (broken) {
        throw new Error('Журнал временно недоступен');
      }

      return { items: [{ at: '2026-10-30T10:00:00Z' }], skippedRecords: 2 };
    },
  });

  await module.loadDb();

  assert.equal(store.sessions.length, 1);
  assert.equal(store.error, '');
  assert.equal(store.auditError, 'Журнал временно недоступен');
  broken = false;
  await module.refreshDbAudit();
  assert.equal(store.auditError, '');
  assert.equal(store.auditSkippedRecords, 2);
  assert.equal(store.audit.length, 1);
  broken = true;
  await module.refreshDbAudit();
  assert.equal(store.audit.length, 1, 'последние целые записи остаются видимыми');
  assert.equal(store.sessions.length, 1);
});


for (const event of ['projects-changed', 'hello']) {
  test(`PD-db-catalog: ${event} обновляет выбор, поздний ответ не возвращает удалённое`, async (t) => {
    const slow = Promise.withResolvers();
    let call = 0;
    const { module, store, emit } = await dbSection(t, {
      get: async (url) => {
        assert.equal(url, '/api/projects?scope=all');
        call += 1;

        if (call === 2) {
          await slow.promise;

          return projectCatalog(['demo', 'other']);
        }

        return projectCatalog(call === 1 ? ['demo', 'other'] : ['other']);
      },
    });

    await module.loadDbProjects();
    store.sessions = [session()];

    const before = JSON.stringify(store.sessions);

    module.watchDb();

    const old = module.loadDbProjects();

    emit(event, {
      id: 'demo',
      revision: 4,
      kind: 'deleted'
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    slow.resolve();
    await old;
    assert.deepEqual(store.projects.map((item) => item.id), ['other']);
    assert.equal(JSON.stringify(store.sessions), before);
  });
}


test('DSTORE-SNAPSHOT: engines и diagnostics публикуются атомарно и переживают offline', async (t) => {
  let offline = false;

  const engines = [{
    id: 'fixture-db',
    label: 'Внешний',
    capabilities: {}
  }];

  const errors = [{
    id: 'broken',
    code: 'manifest_invalid',
    message: 'Ошибка внешнего драйвера'
  }];

  const { module, store } = await dbSection(t, {
    /**
     * Один исправный снимок загружается до моделирования потери сети.
     * Offline обязан сохранить его вместе с диагностикой драйвера.
     */
    async get(path) {
      if (offline) {
        throw new TypeError('offline fixture');
      }

      if (path.endsWith('/engines')) {
        return {
          engines,
          errors,
          installs: { 'fixture-db': null }
        };
      }

      if (path.endsWith('/profiles')) {
        return { profiles: [] };
      }

      if (path.endsWith('/sessions')) {
        return { sessions: [] };
      }

      if (path.endsWith('/queries')) {
        return { queries: [] };
      }

      return { items: [] };
    },
  });

  await module.loadDb();

  assert.deepEqual(store.engines, engines);

  assert.deepEqual(store.engineErrors, errors);

  assert.deepEqual(store.engineInstalls, { 'fixture-db': null });

  assert.equal(store.error, '');

  offline = true;

  await module.loadDb();

  assert.deepEqual(store.engines, engines);

  assert.deepEqual(store.engineErrors, errors);

  assert.match(store.error, /offline/u);
});

test('DSTORE-SNAPSHOT: malformed metadata сохраняют прежний согласованный snapshot', async (t) => {
  let broken = false;

  const engines = [{
    id: 'fixture-db',
    label: 'Внешний',
    capabilities: {}
  }];

  const { module, store } = await dbSection(t, {
    /**
     * Второй ответ повреждает metadata при формально исправном engines.
     * Проверяется отказ всего нового снимка, а не частичная публикация.
     */
    async get(path) {
      if (path.endsWith('/engines')) {
        return {
          engines: broken ? [] : engines, installs: broken ? { 'fixture-db': { version: 42 } } : {},
        };
      }

      if (path.endsWith('/profiles')) {
        return { profiles: [] };
      }

      if (path.endsWith('/sessions')) {
        return { sessions: [] };
      }

      if (path.endsWith('/queries')) {
        return { queries: [] };
      }

      return { items: [] };
    },
  });

  await module.loadDb();

  broken = true;

  await module.loadDb();

  assert.deepEqual(store.engines, engines);

  assert.ok(store.error);
});
