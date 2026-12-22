import assert from 'node:assert/strict';
import test from 'node:test';

import { chatStoreFixture } from './helpers/chat-store.js';
import { drain, loadApi, memoryStorage, SERVER_CHAT, SNAPSHOT_KEY, LEGACY_KEY } from './helpers/chat-load.js';

/**
 * Отложенная запись снимка принадлежит только текущей фикстуре и её storage.
 * После dispose сбрасываем таймеры, чтобы они не попали в следующий тест.
 */
function isolatePersistenceTimers(t, chat) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => {
    chat.$dispose();
    t.mock.timers.reset();
  });
}

test('LOAD-KEEP-01', async (t) => {
  memoryStorage(t);

  const { api, calls } = loadApi(async () => ({ sessions: [], archived: [] }));
  const chat = await chatStoreFixture({}, { api, unloaded: true });

  isolatePersistenceTimers(t, chat);
  await chat.ensure();
  assert.equal(chat.loaded, true);
  assert.equal(chat.sessions.length, 1);
  assert.equal(chat.activeId, chat.sessions[0].id);
  await chat.ensure();
  assert.equal(chat.sessions.length, 1);
  assert.equal(calls.filter(([method, url]) => (
    method === 'GET' && url === '/api/chat/store/list?page=1&archived=0&limit=40'
  )).length, 1);
});
