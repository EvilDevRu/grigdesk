import assert from 'node:assert/strict';
import test from 'node:test';

import { readTimerSummary } from '../../server/src/lib/trackers/timerSummary.ts';
import { controlDriver, driverContext, multiFixture, saveMulti } from './helpers/trackerMulti.js';
import { trackerCalls } from './helpers/trackerFixture.js';

const endpoint = '/api/trackers/timers';
const live = {
  timerRunning: true,
  timerStartedAt: '1700000000',
  timerElapsed: 160,
  description: 'Не отдавать в заголовок',
};

test('Таймеры двух подключений с одним номером не зависят от основной доски', async (t) => {
  const fixture = await multiFixture(t);
  const anonymous = await fixture.app.inject({ method: 'GET', url: endpoint });

  assert.equal(anonymous.statusCode, 401);

  const expected = [];

  for (const id of ['fixture-a', 'fixture-b']) {
    await controlDriver(fixture, id, { task: live });

    const { source, generation } = await driverContext(fixture, id);

    expected.push({
      driver: id,
      name: fixture.runtime.catalog().drivers.find((entry) => entry.id === id).name,
      source,
      generation,
      id: '42',
      key: '',
      title: id,
      started: 1700000000,
      elapsed: 160,
    });
  }

  const response = await fixture.request('GET', endpoint);

  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(response.json(), { timers: expected, unavailable: [] });
});

test('Отказ одной доски и неизвестный учёт не подменяют подтверждённый пустой список', async (t) => {
  const fixture = await multiFixture(t);

  await controlDriver(fixture, 'fixture-a', { dashboardError: 'Не показывать подробности' });
  await controlDriver(fixture, 'fixture-b', { task: live });

  const partial = (await fixture.request('GET', endpoint)).json();

  assert.deepEqual(partial.unavailable, ['fixture-a']);
  assert.deepEqual(partial.timers.map((item) => item.driver), ['fixture-b']);

  await controlDriver(fixture, 'fixture-b', { task: { ...live, timerKnown: false } });

  assert.deepEqual((await fixture.request('GET', endpoint)).json(), {
    timers: [],
    unavailable: ['fixture-a', 'fixture-b'],
  });

  await saveMulti(fixture, ['fixture-b'], 'fixture-b');
  await controlDriver(fixture, 'fixture-b', { task: { timerRunning: false } });

  assert.deepEqual((await fixture.request('GET', endpoint)).json(), { timers: [], unavailable: [] });
  assert.equal((await trackerCalls(fixture.config, 'fixture-a'))
    .filter((call) => call.method === 'getDashboard').length, 2);
});

/**
 * Синтетический фасад отдаёт все пять ролей, включая дубль и длинный номер.
 * Каталог можно сменить между завершением первой ветки и сборкой ответа.
 */
function scenario() {
  const calls = [];
  const drivers = ['alpha', 'beta', 'other'].map((id) => ({
    id,
    name: id,
    generation: 1,
    capabilities: { timer: id !== 'other' },
  }));
  const ids = drivers.map((item) => item.id);
  const dashboard = (id) => ({
    source: id + '@' + 'a'.repeat(64),
    trackerId: id,
    generation: 1,
    tasks: [],
  });

  const runtime = {
    catalog: () => ({
      drivers: structuredClone(drivers),
      enabledIds: ids,
      activeIds: ids,
    }),
    tracker: {
      forDriver: (id) => ({
        getDashboard: async (options) => {
          calls.push({ id, options });

          return runtime.read(id);
        },
      }),
    },
    read: dashboard,
  };

  return {
    calls,
    drivers,
    runtime,
    dashboard,
  };
}

test('Сводка читает все роли один раз, исключает чужие адреса и не вызывает пакеты без учёта', async () => {
  const { calls, runtime, dashboard } = scenario();
  const options = { background: true, signal: new AbortController().signal };

  runtime.read = (id) => {
    const data = dashboard(id);
    const task = {
      ...live,
      source: data.source,
      title: 'Проверить',
      id: 5,
    };

    if (id === 'beta') {
      return { ...data, tasks: [{ ...task, source: 'other' }] };
    }

    return {
      ...data,
      tasks: [task],
      toReview: [{ ...task, id: 6 }],
      created: [{ ...task, id: 7 }],
      accomplice: [{ ...task, id: 8 }],
      auditor: [{ ...task, title: 'Копия' }, { ...task, id: '12345678901234567890' }],
    };
  };

  const result = await readTimerSummary(runtime, options);

  assert.deepEqual(result.timers.map((item) => item.id), ['5', '6', '7', '8', '12345678901234567890']);
  assert.equal(result.timers[0].title, 'Проверить');
  assert.deepEqual(result.unavailable, ['beta']);
  assert.deepEqual(calls, [{ id: 'alpha', options }, { id: 'beta', options }]);
});

test('Отсутствие источника или повреждённое состояние учёта исключает быструю запись', async () => {
  const { runtime, dashboard } = scenario();

  runtime.read = (id) => {
    const data = dashboard(id);
    const task = {
      ...live,
      source: data.source,
      id: 8,
      title: 'Проверить',
    };

    if (id === 'alpha') {
      return {
        ...data,
        source: undefined,
        tasks: [task],
      };
    }

    const invalid = {
      ...task,
      id: 9,
      timerRunning: 1,
    };

    return { ...data, tasks: [{ ...task, timerKnown: 'false' }, invalid] };
  };

  assert.deepEqual(await readTimerSummary(runtime, { background: true }), {
    timers: [],
    unavailable: ['alpha', 'beta'],
  });
});

test('Завершившаяся ветка не выдаёт таймеры прежнего владельца, отмена не превращается в успех', async () => {
  const { drivers, runtime, dashboard } = scenario();
  const controller = new AbortController();
  const options = { signal: controller.signal, background: true };

  runtime.read = async (id) => {
    const data = dashboard(id);

    if (id === 'beta') {
      await Promise.resolve();
      drivers[0].generation++;

      return data;
    }

    const task = {
      ...live,
      source: data.source,
      id: 7,
      title: 'Старая',
    };

    return { ...data, tasks: [task] };
  };

  assert.deepEqual(await readTimerSummary(runtime, options), { timers: [], unavailable: ['alpha'] });

  runtime.read = () => controller.abort();
  await assert.rejects(readTimerSummary(runtime, options), { name: 'AbortError' });
});
