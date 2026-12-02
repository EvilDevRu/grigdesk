// Проверяет передачу захваченного UI-контекста при отправке обычного чата.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  apiHarness,
  chatStoreFixture,
  setChatContextCapture,
} from './helpers/chat-store.js';

function session(extra = {}) {
  return {
    id: 'c1', taskId: null, title: 'Разговор', purpose: '', model: 'test-model',
    modelRef: { provider: 'test-provider', model: 'test-model' }, effort: '',
    mode: 'acceptEdits', messages: [], createdAt: 1, updatedAt: 1, ...extra,
  };
}

test('COMP-CTX-11: отправка фиксирует контекст один раз и сохраняет маршрут чата', async () => {
  const chat = await chatStoreFixture({ sessions: [session()] });
  let captures = 0;
  let request = null;

  setChatContextCapture(() => {
    captures += 1;

    return Object.freeze({
      promptContext: Object.freeze({
        page: 'Конвейер',
        path: '/pipeline',
        details: { pipeline: { taskId: '777' } },
      }),
    });
  });
  apiHarness.post = async (url, body) => {
    request = { url, body };
    return { reply: 'Готово' };
  };

  assert.equal(await chat.send('c1', 'Проверь здесь'), true);
  assert.equal(captures, 1);
  assert.equal(request.url, '/api/chat', 'контекст задачи сохраняет общий адрес хода');
  assert.deepEqual(request.body.context, {
    page: 'Конвейер',
    path: '/pipeline',
    details: { pipeline: { taskId: '777' } },
  });
});

test('COMP-ENSURE-06: клиент оставляет создание серверных чатов и привязку компаньона серверу', async () => {
  const companion = session({ id: 'companion', purpose: 'companion', taskId: '8' });
  const chat = await chatStoreFixture({ sessions: [companion] });

  const serverOwnedError = /создаётся только на сервере/i;

  assert.throws(() => chat.newSession({ purpose: 'companion', taskId: '9' }), serverOwnedError);
  assert.throws(() => chat.newSession({ purpose: 'route-editor' }), serverOwnedError);
  assert.equal(chat.setTask('companion', '9'), false);
  assert.equal(chat.sessions[0].taskId, '8');
});
