import assert from 'node:assert/strict';
import test from 'node:test';

import inboxModule from '../../server/src/modules/inbox/index.ts';
import { inboxConsumerFixture, REVISION } from './helpers/trackerInbox.js';
import { multiFixture, saveMulti } from './helpers/trackerMulti.js';
import { trackerCalls } from './helpers/trackerFixture.js';

/**
 * Настройки, маршруты и оба драйвера настоящие для тестового окружения.
 * Вместо переписки используем одно сообщение с назначениями основной доски.
 */
async function setup(t, prepare) {
  let inbox;
  const fixture = await multiFixture(t, {
    register: async ({ app, runtime }) => {
      inbox = inboxConsumerFixture({
        b24: runtime.tracker,
        prepare,
      });
      await app.register(inboxModule, {
        coordinator: {
          list: async () => ({ items: [] }),
          summary: async () => ({}),
          status: async () => ({}),
          activate: async () => ({}),
          deactivate: async () => ({}),
        },
        taskService: inbox.service,
        trackerCatalog: runtime.catalog,
      });
    },
  });
  const boards = async () => (await fixture.request('GET', '/api/inbox')).json().taskBoards;
  const submit = (options) => fixture.request('POST', `/api/inbox/items/${inbox.itemRef}/task`, {
    messageRefs: [inbox.messageRef],
    revision: REVISION,
    ...options,
  });

  return {
    fixture,
    boards,
    submit,
    calls: inbox.calls,
  };
}

test('выбранная доска получает единственную задачу, её же ссылка сохраняется в решении', async (t) => {
  const { fixture, boards, submit, calls } = await setup(t);
  const options = await boards();

  assert.equal(options.length, 2);
  assert.equal(options.find((entry) => entry.primary).id, 'fixture-b');

  const board = options.find((entry) => entry.id === 'fixture-a');
  const result = await submit({
    board: board.id,
    generation: board.generation,
    groupId: 9,
  });

  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().taskUrl, 'https://fixture-a.fixture/t/43');
  assert.equal(calls.decide[0].taskUrl, result.json().taskUrl);
  assert.equal(fixture.runtime.selection.read().default, 'fixture-b');
  assert.deepEqual(await trackerCalls(fixture.config, 'fixture-b'), []);

  const writes = (await trackerCalls(fixture.config, 'fixture-a'))
    .filter((call) => call.method === 'createTask');

  assert.equal(writes.length, 1);
  assert.equal(writes[0].args[0].groupId, 9);
  assert.deepEqual(Object.keys(writes[0].args[0]).sort(), ['description', 'groupId', 'priority', 'title']);
});

test('основная доска получает назначения из правила, если проект не меняли', async (t) => {
  const { fixture, boards, submit } = await setup(t);
  const primary = (await boards()).find((entry) => entry.primary);
  const result = await submit({
    board: primary.id,
    generation: primary.generation,
  });

  assert.equal(result.statusCode, 200, result.body);

  const calls = await trackerCalls(fixture.config, primary.id);
  const [fields] = calls.find((call) => call.method === 'createTask').args;

  assert.equal(fields.groupId, 77);
  assert.equal(fields.responsibleId, 12);
  assert.equal(fields.priority, 2);
  assert.equal('images' in fields, false);
});

test('устаревшая или отключённая доска не заменяется основной даже до чтения сообщений', async (t) => {
  const { fixture, boards, submit, calls } = await setup(t);
  const board = 'fixture-a';
  const { generation } = (await boards()).find((entry) => entry.id === board);

  assert.equal((await submit({ board: '' })).statusCode, 400);
  assert.equal((await submit({ generation })).statusCode, 400);
  assert.equal((await submit({ board: 'gone' })).statusCode, 404);

  const stale = await submit({
    board,
    generation: generation + 1,
  });

  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().error, 'tracker_context_changed');
  await saveMulti(fixture, ['fixture-b'], 'fixture-b');
  assert.deepEqual((await boards()).map((entry) => entry.id), ['fixture-b']);
  assert.equal((await submit({ board })).json().error, 'tracker_disabled');
  assert.equal(calls.resolve, 0);
  assert.deepEqual(await trackerCalls(fixture.config, 'fixture-b'), []);
});

test('смена поколения при подготовке отменяет запись в выбранный трекер', async (t) => {
  const board = 'fixture-a';
  const { fixture, boards, submit, calls } = await setup(t, async () => {
    fixture.runtime.registry.bumpContext(board, true);
  });
  const { generation } = (await boards()).find((entry) => entry.id === board);
  const result = await submit({
    board,
    generation,
  });

  assert.equal(result.statusCode, 409);
  assert.equal(result.json().error, 'tracker_context_changed');
  assert.deepEqual(calls.decide, []);
  assert.deepEqual(await trackerCalls(fixture.config, board), []);
  assert.deepEqual(await trackerCalls(fixture.config, 'fixture-b'), []);
});
