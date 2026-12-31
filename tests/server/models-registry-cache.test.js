import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';
import { getExecutors } from '../../server/src/lib/executors/index.ts';
import {
  getModelsRegistry, invalidateModelsRegistry, watchLiveModels,
} from '../../server/src/lib/modelsRegistry.ts';

const PROVIDER = 'test-live';
const SETTLE_MS = 200;
const WAIT_MS = 2000;

/**
 * Обещание с ручным исходом: тест держит сборку реестра на паузе, пока проверяет,
 * кто её ждёт, а затем отпускает. Повторный resolve безопасен.
 */
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

/**
 * Состояние обещания через короткое настоящее ожидание: 'resolved', 'rejected' или
 * 'pending'. Date в тестах подменён, setTimeout — настоящий.
 */
async function settle(promise, ms = SETTLE_MS) {
  let timer;
  const pending = new Promise((done) => {
    timer = setTimeout(() => done('pending'), ms);
  });
  const outcome = promise.then(() => 'resolved', () => 'rejected');

  try {
    return await Promise.race([outcome, pending]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Опрашивает условие до первого истинного результата: фоновая сборка завершается
 * асинхронно, и у теста нет другого способа дождаться её следа.
 */
async function waitFor(check, ms = WAIT_MS) {
  const deadline = performance.now() + ms;

  while (performance.now() < deadline) {
    const value = await check();

    if (value) {
      return value;
    }

    await new Promise((done) => setTimeout(done, 10));
  }

  assert.fail('условие не выполнилось за отведённое время');
}

function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

function ids(registry) {
  return registry[PROVIDER].map((model) => model.id);
}

/**
 * Подменяет общий Map исполнителей одним синтетическим и подменяет Date.
 * Каждая сборка реестра один раз вызывает discoverModels — это счётчик сборок;
 * seedModels вызывается, только когда в файле нет исполнителя, и умеет падать.
 */
async function registryFixture(t) {
  const executors = await getExecutors();
  const original = new Map(executors);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-registry-cache-'));
  const gates = new Map();
  const state = {
    builds: 0,
    seeds: 0,
    failSeed: false,
  };

  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 9, 8) });

  t.after(async () => {
    for (const gate of gates.values()) {
      gate.release.resolve();
    }

    executors.clear();

    for (const [id, executor] of original) {
      executors.set(id, executor);
    }

    await fs.rm(root, { recursive: true, force: true });
  });

  executors.clear();
  executors.set(PROVIDER, {
    id: PROVIDER,
    bin: () => '',
    probe: () => ({ ok: false }),
    auth: () => ({ available: false }),
    async run() {
      assert.fail('Сборка реестра не должна запускать ИИ.');
    },
    seedModels() {
      state.seeds += 1;

      if (state.failSeed) {
        throw new Error('сбой сборки реестра');
      }

      return [{ id: 'seeded', efforts: [] }];
    },
    /**
     * Счётчик сборок: общий код зовёт обнаружение ровно раз за сборку.
     * Если на этот номер поставлена пауза, сборка ждёт, пока тест её отпустит.
     */
    async discoverModels() {
      state.builds += 1;

      const gate = gates.get(state.builds);

      if (gate) {
        gate.started.resolve();
        await gate.release.promise;
      }

      return null;
    },
  });

  /**
   * Пишет файл реестра с одной моделью; null — пустой файл без исполнителя,
   * чтобы следующая сборка пошла через seedModels.
   */
  async function writeCatalog(file, modelId) {
    const body = modelId === null ? {} : { [PROVIDER]: [{ id: modelId, efforts: [] }] };

    await fs.writeFile(file, JSON.stringify(body));
  }

  /**
   * Ставит на паузу сборку с номером builds + 1: started — сборка дошла до паузы,
   * release — отпустить её.
   */
  function blockNextBuild() {
    const gate = { started: deferred(), release: deferred() };

    gates.set(state.builds + 1, gate);

    return {
      started: gate.started.promise,
      release: () => gate.release.resolve(),
    };
  }

  const modelsPath = path.join(root, 'models.json');

  await writeCatalog(modelsPath, 'a');

  return {
    root,
    state,
    config: { modelsPath },
    writeCatalog: (modelId, file = modelsPath) => writeCatalog(file, modelId),
    blockNextBuild,
  };
}

// Холодный запуск с долгой распаковкой не задерживает другие чаты. Смена
// профиля во время пробы исключает публикацию ответа предыдущего аккаунта.
test('ранний каталог содержит только стартовую модель, запрос нового профиля заменяет старый', async (t) => {
  const { config } = await registryFixture(t);
  const executors = await getExecutors();
  const first = deferred();
  const second = deferred();
  const force = deferred();
  const gates = [first, second, force];
  let calls = 0;
  let notifications = 0;
  let scope = 'first';
  let otherCalls = 0;

  const stop = watchLiveModels(config.modelsPath, () => notifications++);

  t.after(() => {
    stop();

    for (const gate of gates) {
      gate.resolve();
    }
  });

  executors.set(PROVIDER, {
    id: PROVIDER,
    probe: async () => ({ ok: true, version: '1' }),
    catalogLive: true,
    catalogInBackground: true,
    seedModels: () => [{ id: 'flash', seed: true }, { id: 'not-a-seed' }],
    catalogAccessScope: () => scope,
    // Захватываем владельца до задержки, чтобы поздний ответ по старому
    // доступу заведомо отличался от актуального каталога.
    async catalog() {
      const current = scope;
      const gate = gates[calls++];

      await gate.promise;

      return [{ id: current + '-live' }];
    },
  });
  executors.set('other', {
    id: 'other',
    probe: async () => ({ ok: true, version: '1' }),
    catalogLive: true,
    async catalog() {
      otherCalls++;

      return [{ id: 'other-model' }];
    },
  });

  const early = getModelsRegistry(config);

  assert.equal(await settle(early, WAIT_MS), 'resolved');
  assert.deepEqual(ids(await early), ['flash']);
  await waitFor(() => calls === 1);
  assert.deepEqual(ids(await getModelsRegistry(config)), ['flash']);
  scope = 'second';
  invalidateModelsRegistry(config.modelsPath);

  const changed = getModelsRegistry(config);

  first.resolve();
  assert.deepEqual(ids(await changed), ['flash']);
  await waitFor(() => calls === 2);
  assert.equal(notifications, 0);
  second.resolve();
  await waitFor(() => notifications === 1);
  assert.deepEqual(ids(await getModelsRegistry(config)), ['second-live']);
  assert.equal(otherCalls, 2);

  const refreshed = getModelsRegistry(config, { refresh: true });

  await waitFor(() => calls === 3);
  assert.equal(await settle(refreshed), 'pending');
  force.resolve();
  assert.deepEqual(ids(await refreshed), ['second-live']);
  assert.equal(notifications, 1);
  assert.equal(otherCalls, 3);
});

// Модуль чатов может начать чтение раньше регистрации исполнителей при запуске.
// Ответ от CLI приходит уже после того, как окно сможет получить событие об обновлении.
test('подписка во время первого probe разрешает не ждать полный каталог', async (t) => {
  const { config } = await registryFixture(t);
  const executors = await getExecutors();
  const started = deferred();
  const probed = deferred();
  const live = deferred();
  let notified = false;

  t.after(() => {
    probed.resolve();
    live.resolve();
  });

  executors.set(PROVIDER, {
    id: PROVIDER,
    async probe() {
      started.resolve();
      await probed.promise;

      return { ok: true, version: '1' };
    },
    catalogLive: true,
    catalogInBackground: true,
    seedModels: () => [{ id: 'flash', seed: true }],
    catalogAccessScope: () => 'first',
    async catalog() {
      await live.promise;

      return [{ id: 'live' }];
    },
  });

  const early = getModelsRegistry(config);

  await started.promise;
  t.after(watchLiveModels(config.modelsPath, () => {
    notified = true;
  }));
  probed.resolve();
  assert.equal(await settle(early, WAIT_MS), 'resolved');
  assert.deepEqual(ids(await early), ['flash']);
  live.resolve();
  await waitFor(() => notified);
  assert.deepEqual(ids(await getModelsRegistry(config)), ['live']);
});

test('без подписки разовая проверка дожидается полного каталога', async (t) => {
  const { config } = await registryFixture(t);
  const executors = await getExecutors();

  executors.set(PROVIDER, {
    id: PROVIDER,
    probe: async () => ({ ok: true, version: '1' }),
    catalogLive: true,
    catalogInBackground: true,
    seedModels: () => [{ id: 'flash', seed: true }],
    catalogAccessScope: () => 'first',
    catalog: async () => [{ id: 'live' }],
  });

  const stop = watchLiveModels(config.modelsPath, () => assert.fail('отписка не сработала'));

  stop();
  assert.deepEqual(ids(await getModelsRegistry(config)), ['live']);
});

test('при старте чатов независимые каталоги читаются параллельно с ограничением', async (t) => {
  const f = await registryFixture(t);
  const executors = await getExecutors();
  const gate = deferred();
  const started = [];
  const providers = [PROVIDER, 'second', 'third', 'fourth'];

  for (const id of providers) {
    executors.set(id, {
      id,
      probe: async () => ({ version: '1' }),
      seedModels: () => [],
      async catalog() {
        started.push(id);
        await gate.promise;

        return [{ id: id + '-model' }];
      },
    });
  }

  const store = new ChatHistoryStore({
    chatsDir: path.join(f.root, 'chats'),
    registryProvider: () => getModelsRegistry(f.config),
  });

  t.after(() => store.closeCatalog());

  const first = store.webCatalog();
  const registry = getModelsRegistry(f.config);

  try {
    await waitFor(() => started.length >= 3);
    assert.deepEqual(started, providers.slice(0, 3));
  } finally {
    gate.resolve();
    await first;
  }

  assert.deepEqual(started, providers);
  assert.deepEqual(Object.keys(await registry), providers);

  const saved = JSON.parse(await fs.readFile(f.config.modelsPath, 'utf8'));

  for (const id of providers) {
    assert.equal(saved[id][0].id, id + '-model');
    assert.equal(saved._meta[id].catalogVersion, '1');
  }
});

test('ошибка каталога не освобождает очередь файла до окончания параллельной проверки', async (t) => {
  const f = await registryFixture(t);
  const executors = await getExecutors();
  const gate = f.blockNextBuild();
  const failed = deferred();

  executors.set('broken', {
    id: 'broken',
    probe: async () => ({ version: '1' }),
    catalog: async () => [],
    catalogAccessScope() {
      failed.resolve();

      throw new Error('недоступен профиль');
    },
  });

  const first = getModelsRegistry(f.config);
  const rejection = assert.rejects(first, /недоступен профиль/);

  try {
    assert.equal(await settle(Promise.all([gate.started, failed.promise]), WAIT_MS), 'resolved');
    executors.delete('broken');

    const refresh = getModelsRegistry(f.config, { refresh: true });

    assert.equal(await settle(first), 'pending');
    assert.equal(f.state.builds, 1);
    gate.release();
    await rejection;
    assert.deepEqual(ids(await refresh), ['a']);
    assert.equal(f.state.builds, 2);
  } finally {
    gate.release();
  }
});

test('свежий реестр отдаётся из памяти без повторной сборки', async (t) => {
  const f = await registryFixture(t);
  const first = await getModelsRegistry(f.config, { refresh: true });

  await f.writeCatalog('b');
  t.mock.timers.tick(59_000);

  assert.equal(await getModelsRegistry(f.config), first);
  assert.equal(f.state.builds, 1);
});

test('устаревший реестр отдаётся сразу, а пересборка идёт в фоне', async (t) => {
  const f = await registryFixture(t);
  const first = await getModelsRegistry(f.config, { refresh: true });

  await f.writeCatalog('b');

  const gate = f.blockNextBuild();

  t.mock.timers.tick(61_000);

  const call = getModelsRegistry(f.config);

  assert.equal(await settle(call), 'resolved');
  assert.equal(await call, first);

  await gate.started;
  assert.equal(f.state.builds, 2);

  gate.release();

  const fresh = await waitFor(async () => {
    const registry = await getModelsRegistry(f.config);

    return registry === first ? null : registry;
  });

  assert.deepEqual(ids(fresh), ['b']);
  assert.equal(f.state.builds, 2);
});

test('параллельные запросы к устаревшему реестру запускают одну пересборку', async (t) => {
  const f = await registryFixture(t);
  const first = await getModelsRegistry(f.config, { refresh: true });
  const gate = f.blockNextBuild();

  t.mock.timers.tick(61_000);

  const calls = Promise.all(Array.from({ length: 5 }, () => getModelsRegistry(f.config)));

  assert.equal(await settle(calls), 'resolved');
  assert.ok((await calls).every((registry) => registry === first));

  await gate.started;
  gate.release();

  await waitFor(async () => (await getModelsRegistry(f.config)) !== first);
  assert.equal(f.state.builds, 2);
});

test('без готового реестра параллельные вызовы ждут одну общую сборку', async (t) => {
  const f = await registryFixture(t);
  const gate = f.blockNextBuild();
  const calls = Promise.all([1, 2, 3].map(() => getModelsRegistry(f.config)));

  assert.equal(await settle(calls), 'pending');

  gate.release();

  const results = await calls;

  assert.equal(f.state.builds, 1);
  assert.ok(results.every((registry) => registry === results[0]));
  assert.deepEqual(ids(results[0]), ['a']);
});

test('refresh ждёт идущую сборку, строит свою, и её итог не затирается', async (t) => {
  const f = await registryFixture(t);

  await getModelsRegistry(f.config, { refresh: true });

  const gate = f.blockNextBuild();

  t.mock.timers.tick(61_000);
  getModelsRegistry(f.config);
  await gate.started;
  await f.writeCatalog('c');

  const refreshed = getModelsRegistry(f.config, { refresh: true });

  assert.equal(await settle(refreshed), 'pending');

  gate.release();

  assert.deepEqual(ids(await refreshed), ['c']);
  assert.equal(f.state.builds, 3);
  assert.deepEqual(ids(await getModelsRegistry(f.config)), ['c']);
});

test('сбой фоновой пересборки оставляет прежний реестр и повторяется не раньше минуты', async (t) => {
  const f = await registryFixture(t);
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);

  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));

  const first = await getModelsRegistry(f.config, { refresh: true });

  await f.writeCatalog(null);
  f.state.failSeed = true;
  t.mock.timers.tick(61_000);

  assert.equal(await getModelsRegistry(f.config), first);
  await waitFor(() => f.state.seeds === 1);
  await sleep(50);

  t.mock.timers.tick(30_000);
  assert.equal(await getModelsRegistry(f.config), first);
  await sleep(50);
  assert.equal(f.state.seeds, 1);

  f.state.failSeed = false;
  t.mock.timers.tick(31_000);
  assert.equal(await getModelsRegistry(f.config), first);

  const fresh = await waitFor(async () => {
    const registry = await getModelsRegistry(f.config);

    return registry === first ? null : registry;
  });

  assert.deepEqual(ids(fresh), ['seeded']);
  assert.equal(f.state.seeds, 2);
  assert.deepEqual(unhandled, []);
});

test('без готового реестра сбой сборки уходит вызывающему, а следующий вызов пробует снова', async (t) => {
  const f = await registryFixture(t);

  await f.writeCatalog(null);
  f.state.failSeed = true;

  await assert.rejects(getModelsRegistry(f.config), /сбой сборки реестра/);

  f.state.failSeed = false;

  assert.deepEqual(ids(await getModelsRegistry(f.config)), ['seeded']);
  assert.equal(f.state.seeds, 2);
});

test('реестры разных файлов не подменяют друг друга', async (t) => {
  const f = await registryFixture(t);
  const otherPath = path.join(f.root, 'other-models.json');

  await f.writeCatalog('b', otherPath);
  await getModelsRegistry(f.config, { refresh: true });

  assert.deepEqual(ids(await getModelsRegistry({ modelsPath: otherPath })), ['b']);
  assert.deepEqual(ids(await getModelsRegistry(f.config)), ['a']);
});

test('сохранение меты чата не ждёт пересборку устаревшего реестра', async (t) => {
  const f = await registryFixture(t);

  await getModelsRegistry(f.config, { refresh: true });

  const gate = f.blockNextBuild();
  const store = new ChatHistoryStore({
    chatsDir: path.join(f.root, 'chats'),
    registryProvider: () => getModelsRegistry(f.config),
  });

  // Регистрация модуля уже открыла worker. Измеряем ожидание реестра
  // при записи, не включая однократное создание базы пустого профиля.
  await store.ensureDir();
  t.mock.timers.tick(61_000);

  const saved = store.saveMeta({ activeId: 'chat-1' });

  assert.equal(await settle(saved), 'resolved');
  assert.equal((await saved).activeId, 'chat-1');

  await gate.started;
  gate.release();
  await store.closeCatalog();
});
