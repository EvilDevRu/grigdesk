import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setImmediate, setTimeout as sleep } from 'node:timers/promises';

import providersModule from '../../server/src/modules/providers/index.ts';
import { createUsageReadCache } from '../../server/src/lib/providerUsage.ts';
import { captureOperationalEvents } from './helpers/operational-logs.js';

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const Fastify = require('fastify');

/**
 * Проба удерживается тестом вместо настоящего пятисекундного внешнего вызова.
 * Синтетический адаптер и временные пути исключают доступ к пользовательскому состоянию.
 */
async function fixture(t, catalog = (item) => [item]) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'providers-background-'));
  const app = Fastify();
  const events = [];
  const modelReads = [];
  let pending = null;
  let builds = 0;
  let version = '1.0.0';
  let models = [];
  const adapter = {
    id: 'background-fixture',
    name: 'Fixture',
    bin: () => '/bin/true',
    run: async () => ({}),
    latestVersion: async () => '',
    auth: async () => ({
      mode: 'none',
      label: 'ok',
      available: true,
    }),
    probe: async () => {
      builds += 1;

      if (pending) {
        await pending;
      }

      return { ok: true, version };
    },
  };

  app.decorate('sse', { broadcast: (name) => events.push(name) });
  await app.register(providersModule, {
    config: {
      modelsPath: path.join(root, 'models.json'),
      providerUsageSeenPath: path.join(root, 'usage.json'),
    },
    getProviderAdapters: async () => new Map(catalog(adapter).map((item) => [item.id, item])),
    getModelsRegistry: async (_config, options) => {
      modelReads.push(!!options?.refresh);

      return { [adapter.id]: models };
    },
  });
  t.after(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  return {
    app,
    adapter,
    events,
    modelReads,
    builds: () => builds,
    setModels(ids) {
      models = ids.map((id) => ({ id }));
    },
    hold() {
      let finish;

      pending = new Promise((resolve) => {
        finish = resolve;
      });

      return () => {
        version = '2.0.0';
        pending = null;
        finish();
      };
    },
  };
}

// Первый исполнитель намеренно медленнее следующих. Порядок карточек задаёт
// регистрация, а максимальное число процессов не растёт вместе с каталогом.
test('реестр проверяет до трёх независимых CLI сразу и сохраняет порядок', async (t) => {
  const ids = ['one', 'two', 'three', 'four', 'five', 'six'];
  let active = 0;
  let peak = 0;
  const own = await fixture(t, (base) => ids.map((id) => ({
    ...base,
    id,
    /**
     * Считаем одновременные пробы без запуска CLI. Разные задержки меняют порядок
     * завершения и позволяют проверить соответствие результата исполнителю.
     */
    async probe() {
      active++;
      peak = Math.max(peak, active);
      await sleep(id === 'one' ? 100 : 10);
      active--;

      return { ok: true, version: '1' };
    },
  })));

  const response = await own.app.inject('/api/providers?wait=1');

  assert.equal(peak, 3);
  assert.equal(active, 0);
  assert.deepEqual(response.json().providers.map((item) => item.id), ids);
});

test('холодный /api/providers: p95 < 1,5 с, один сбор для вкладок и поздний SSE', async (t) => {
  const own = await fixture(t);
  const logged = captureOperationalEvents(t, 'providers.catalog.');
  const release = own.hold();

  t.after(release);

  const responses = await Promise.all(Array.from({ length: 20 }, async () => {
    const start = performance.now();
    const response = await own.app.inject('/api/providers');

    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().providers, []);

    return performance.now() - start;
  }));
  const p95 = responses.sort((a, b) => a - b)[18];

  t.diagnostic(`недоступная проба: p95=${Math.round(p95)} мс, запросов=20`);
  assert.ok(p95 < 1500, `p95=${p95}`);
  assert.equal(own.builds(), 1);
  assert.equal(logged.filter((event) => event.event === 'providers.catalog.cold').length, 1);
  release();
  await setImmediate();
  await setImmediate();
  assert.deepEqual(own.events, ['providers-update']);
  assert.equal((await own.app.inject('/api/providers')).json().providers[0].version, '2.0.0');
});

test('журнал готового каталога различает исчезновение модели и недоступность исполнителя', async (t) => {
  const own = await fixture(t);
  const logged = captureOperationalEvents(t, 'providers.catalog.');

  own.setModels(['private-model-old']);
  await own.app.inject('/api/providers?wait=1');
  own.setModels(['private-model-new']);
  await own.app.inject('/api/providers?refresh=1');
  await own.app.inject('/api/providers?refresh=1');

  own.adapter.auth = async () => ({
    mode: 'none',
    label: 'не подключён',
    available: false,
  });
  await own.app.inject('/api/providers?refresh=1');

  assert.deepEqual(logged.map(({ state, modelCount, removedModelCount }) => [
    state, modelCount, removedModelCount,
  ]), [
    ['ready', 1, 0],
    ['ready', 1, 1],
    ['access_unavailable', 1, 0],
  ]);
  assert.doesNotMatch(JSON.stringify(logged), /private-model/);
});

test('сбой фоновой пробы журналируется один раз и сохраняет прежний снимок', async (t) => {
  let now = Date.now();

  t.mock.method(Date, 'now', () => now);

  const own = await fixture(t);
  const logged = captureOperationalEvents(t, 'providers.catalog.build_failed');
  const ready = (await own.app.inject('/api/providers?wait=1')).json();

  now += 61_000;
  own.adapter.probe = async () => {
    throw new Error('private-probe-error');
  };

  const stale = (await own.app.inject('/api/providers')).json();

  assert.deepEqual(stale, ready);
  assert.equal((await own.app.inject('/api/providers?wait=1')).statusCode, 500);
  assert.equal((await own.app.inject('/api/providers?wait=1')).statusCode, 500);
  assert.deepEqual(logged.map((entry) => entry.retainedSnapshot), [true]);
  assert.doesNotMatch(JSON.stringify(logged), /private-probe-error/);
});

// Три медленных CLI без приоритета заблокировали бы проверку четвёртого.
// Общий список по-прежнему должен следовать порядку регистрации.
test('новый чат получает готовую карточку раньше общего реестра', async (t) => {
  const started = [];
  const ids = ['one', 'two', 'three', 'background-fixture'];
  const own = await fixture(t, (base) => ids.map((id) => ({
    ...base,
    id,
    async probe() {
      started.push(id);

      if (id === base.id) {
        return {
          ok: true,
          version: '1',
        };
      }

      return base.probe();
    },
  })));
  const release = own.hold();

  t.after(release);
  own.setModels(['wanted']);

  const selected = '/api/providers?wait=1&chatProvider=background-fixture';

  // Повторный запрос в той же сборке тоже не ждёт соседей.
  for (let i = 0; i < 2; i++) {
    const response = await Promise.race([own.app.inject(selected), sleep(1500, null, { ref: false })]);

    assert.ok(response, 'Создание чата ждёт чужие CLI');
    assert.equal(response.statusCode, 200);

    const cards = response.json().providers;

    assert.deepEqual(cards.map((card) => card.id), ['background-fixture']);
    assert.equal(cards[0].available, true);
    assert.deepEqual(cards[0].models.map((model) => model.id), ['wanted']);
  }

  let finished = false;
  const full = own.app.inject('/api/providers?wait=1').then((response) => {
    finished = true;

    return response.json().providers;
  });

  await setImmediate();
  assert.equal(finished, false);
  release();
  assert.deepEqual((await full).map((card) => card.id), ids);
  assert.deepEqual(started.sort(), [...ids].sort());

  const missing = await own.app.inject('/api/providers?wait=1&chatProvider=unknown');

  assert.deepEqual(missing.json().providers, []);
  assert.equal((await own.app.inject(selected)).json().providers.length, 1);
  assert.deepEqual(own.modelReads, [false]);
});

// После истечения срока карточки сначала проверяем программу заново. Сброс
// через удаление во время проверки соседей отзывает также её ранний результат.
test('истёкшая и отозванная карточки не подтверждают доступ к чату', async (t) => {
  let now = Date.now();

  t.mock.method(Date, 'now', () => now);

  let slow;
  const own = await fixture(t, (base) => {
    slow ??= {
      ...base,
      id: 'slow',
    };

    return [base, slow];
  });
  const selected = '/api/providers?wait=1&chatProvider=background-fixture';
  const warm = await own.app.inject(selected);

  assert.equal(warm.json().providers[0].available, true);
  await own.app.inject('/api/providers?wait=1');
  now += 61_000;

  const release = own.hold();

  t.after(release);
  own.adapter.probe = async () => ({
    ok: true,
    version: '2',
  });

  const renewing = await Promise.race([own.app.inject(selected), sleep(1500, null, { ref: false })]);

  assert.ok(renewing);
  assert.equal(renewing.json().providers[0].version, '2');
  assert.equal(own.builds(), 3);
  await own.app.invalidateProviderRuntime(own.adapter.id, { removed: true });
  own.adapter.probe = async () => ({ ok: false });

  const removed = await Promise.race([own.app.inject(selected), sleep(1500, null, { ref: false })]);

  assert.ok(removed);
  assert.equal(removed.json().providers[0].available, false);
  assert.equal(own.builds(), 4);
  release();

  const full = await own.app.inject('/api/providers?wait=1');

  assert.equal(full.json().providers[0].available, false);
  assert.equal(full.json().providers.length, 2);
});

// Обновление отзывает ещё идущую проверку. Даже если старая версия вернулась
// первой, новый чат должен дождаться ответа текущего поколения.
test('проверка исполнителя чата отбрасывает результат до сброса доступа', async (t) => {
  const own = await fixture(t);
  const started = [];
  const gates = [];
  const selected = '/api/providers?wait=1&chatProvider=background-fixture';

  own.adapter.probe = () => new Promise((resolve) => {
    gates.push(resolve);
    started.shift()();
  });

  const first = new Promise((resolve) => started.push(resolve));
  const second = new Promise((resolve) => started.push(resolve));
  const result = own.app.inject(selected).then((response) => response.json().providers);

  await first;

  const refresh = own.app.inject('/api/providers?refresh=1').then((response) => response.json().providers);

  await second;
  gates[0]({
    ok: true,
    version: '1',
  });
  await setImmediate();
  gates[1]({ ok: false });

  const [current, fresh] = await Promise.all([result, refresh]);

  assert.deepEqual(current, fresh);
  assert.equal(current[0].available, false);
  assert.deepEqual(own.modelReads, [false, true, false]);
});

test('wait ждёт холодный общий сбор без refresh каталога и сохраняет быстрый обычный GET', async (t) => {
  const own = await fixture(t);
  const release = own.hold();
  let settled = false;

  t.after(release);

  const strict = own.app.inject('/api/providers?wait=1').then((response) => {
    settled = true;

    return response;
  });
  const ordinary = await own.app.inject('/api/providers');

  assert.equal(ordinary.statusCode, 200);
  assert.deepEqual(ordinary.json().providers, []);
  assert.equal(settled, false, 'строгое чтение не принимает холодный fallback');
  assert.equal(own.builds(), 1);
  release();

  const ready = await strict;

  assert.equal(ready.statusCode, 200);
  assert.equal(ready.json().providers[0].version, '2.0.0');
  assert.deepEqual(own.modelReads, [false], 'ожидание не пересобирает каталог моделей');
  await own.app.inject('/api/providers?wait=1');
  assert.equal(own.builds(), 1, 'готовый снимок переиспользуется без сброса');
});

test('просроченный снимок отдаётся сразу; refresh ждёт общий сбор и не получает stale', async (t) => {
  const own = await fixture(t);
  const first = (await own.app.inject('/api/providers')).json();
  const now = Date.now();

  t.mock.method(Date, 'now', () => now + 61_000);

  const release = own.hold();

  t.after(release);

  const start = performance.now();
  const stale = (await own.app.inject('/api/providers')).json();

  assert.ok(performance.now() - start < 250);
  assert.deepEqual(stale, first);

  let settled = false;
  const explicit = own.app.inject('/api/providers?refresh=1').then((response) => {
    settled = true;

    return response;
  });

  await sleep(1300);
  assert.equal(settled, false);
  release();
  assert.equal((await explicit).json().providers[0].version, '2.0.0');
});

test('отказ фонового сбора сохраняет успешный снимок, следующий успех уведомляет читателей', async () => {
  let now = 0;
  let reject;
  let value = ['A'];
  let ready = 0;
  const cache = createUsageReadCache(() => value, { now: () => now });

  await cache.read();
  now = 61_000;
  value = new Promise((_resolve, fail) => {
    reject = fail;
  });

  assert.deepEqual(await cache.readStale(10, [], () => ready += 1), ['A']);
  reject(new Error('Сервис недоступен'));
  await setImmediate();
  assert.equal(ready, 0);
  value = ['B'];
  assert.deepEqual(await cache.readStale(10, [], () => ready += 1), ['A']);
  await setImmediate();
  assert.deepEqual(await cache.read(), ['B']);
  assert.equal(ready, 1);
});

test('проверка версий сохраняет карточки во время повторного сбора', async (t) => {
  const own = await fixture(t);
  const first = (await own.app.inject('/api/providers')).json();

  own.adapter.latestVersion = async () => '2.0.0';
  await own.app.inject({ method: 'POST', url: '/api/providers/check-updates' });

  const release = own.hold();

  t.after(release);

  const start = performance.now();
  const stale = (await own.app.inject('/api/providers')).json();

  assert.deepEqual(stale, first, 'Проверка версий убрала уже загруженные карточки');
  assert.ok(performance.now() - start < 250);
  assert.deepEqual(own.events, ['providers-update']);
  release();
  await setImmediate();
  await setImmediate();

  const current = (await own.app.inject('/api/providers')).json().providers[0];

  assert.equal(current.version, '2.0.0');
  assert.equal(current.latest, '2.0.0');
  assert.equal(current.updateAvailable, true);
  assert.deepEqual(own.events, ['providers-update', 'providers-update']);
});

test('инвалидация не возвращает старый fallback и не рассылает старый поздний сбор', async () => {
  const gates = [];
  let ready = 0;
  const cache = createUsageReadCache(() => new Promise((resolve) => gates.push(resolve)));

  assert.deepEqual(await cache.readStale(10, [], () => ready += 1), []);
  cache.clear();

  const current = cache.read();

  await setImmediate();
  gates[1](['current']);
  assert.deepEqual(await current, ['current']);
  gates[0](['old']);
  await setImmediate();
  assert.deepEqual(await cache.read(), ['current']);
  assert.equal(ready, 0);
});

test('expire сохраняет снимок и отсекает предыдущий незавершённый сбор', async () => {
  const gates = [];
  let ready = 0;
  const cache = createUsageReadCache(() => new Promise((resolve) => gates.push(resolve)));
  const initial = cache.read();

  await setImmediate();
  gates[0](['initial']);
  await initial;
  cache.expire();
  assert.deepEqual(await cache.readStale(10, [], () => ready += 1), ['initial']);
  cache.expire();
  assert.deepEqual(await cache.readStale(10, [], () => ready += 1), ['initial']);
  gates[1](['obsolete']);
  await setImmediate();
  assert.equal(ready, 0);

  const current = cache.read();

  gates[2](['current']);
  assert.deepEqual(await current, ['current']);
  await setImmediate();
  assert.equal(ready, 1);
});

test('быстрый отказ без снимка сохраняет исходную ошибку', async () => {
  const error = new Error('Сборка реестра отказала');
  const cache = createUsageReadCache(() => Promise.reject(error));

  await assert.rejects(cache.readStale(1200, [], () => {}), (actual) => actual === error);
});

// Исполнитель из начала списка ещё не проверен. Быстрая карточка второго
// не должна опередить его, а медленная третья не должна задерживать чат.
test('первый чат без предпочтений ждёт только начало списка до доступной модели', async (t) => {
  let unblock;
  const first = new Promise((resolve) => {
    unblock = resolve;
  });
  const own = await fixture(t, (base) => [
    {
      ...base,
      id: 'unavailable',
      async probe() {
        await first;

        return { ok: false };
      },
    },
    { ...base, probe: async () => ({ ok: true }) },
    { ...base, id: 'slow' },
  ]);
  const release = own.hold();

  t.after(release);
  t.after(unblock);
  own.setModels(['wanted']);

  const full = own.app.inject('/api/providers?wait=1');
  let done = false;
  const path = '/api/providers?wait=1&chatStart=1';
  const chat = own.app.inject(path).then((response) => {
    done = true;

    return response.json().providers;
  });

  await sleep(80);
  assert.equal(done, false);
  unblock();

  try {
    const rows = await Promise.race([chat, sleep(900, null, { ref: false })]);

    assert.ok(rows, 'Новый чат ждёт проверки постороннего исполнителя');
    assert.deepEqual(rows.map((row) => row.id), ['background-fixture']);
    assert.deepEqual((await own.app.inject(path)).json().providers, rows);
  } finally {
    release();
  }

  assert.equal((await full).json().providers.length, 3);
  assert.deepEqual(own.modelReads, [false]);
});

// Клиент нажал «+» уже после начала проверок. Используем первый свободный
// слот для выбранной программы, сохраняя предел и порядок итогового списка.
test('поздний запрос модели получает приоритет в уже начатой проверке', async (t) => {
  let unblock;
  const first = new Promise((resolve) => {
    unblock = resolve;
  });
  const started = [];
  const ids = ['one', 'two', 'three', 'four', 'background-fixture'];
  const own = await fixture(t, (base) => ids.map((id) => ({
    ...base,
    id,
    /**
     * В начале три места заняты. Отпускаем только первую проверку
     * и следим за порядком двух оставшихся исполнителей.
     */
    async probe() {
      started.push(id);

      if (id === 'one') {
        await first;
      } else if (id !== base.id) {
        return base.probe();
      }

      return { ok: true };
    },
  })));
  const release = own.hold();

  t.after(release);
  t.after(unblock);
  own.setModels(['wanted']);

  const full = own.app.inject('/api/providers?wait=1');

  try {
    for (let i = 0; i < 100 && started.length < 3; i++) {
      await sleep(10);
    }

    assert.deepEqual(started, ids.slice(0, 3));

    const selected = own.app.inject('/api/providers?wait=1&chatProvider=background-fixture');

    await setImmediate();
    unblock();

    const response = await Promise.race([selected, sleep(900, null, { ref: false })]);

    assert.equal(started[3], 'background-fixture');
    assert.equal(response?.json().providers[0]?.id, 'background-fixture');
  } finally {
    release();
    unblock();
  }

  assert.deepEqual((await full).json().providers.map((row) => row.id), ids);
});
