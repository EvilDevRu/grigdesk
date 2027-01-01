import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { configureWindowsProcessIdentity } from '../../shared/node/windowsProcessIdentity.ts';
import { CHAT_IMAGE_FIXTURES } from '../fixtures/chatImages.mjs';
import { chatAppFixture, seedChatFile, TEST_MODEL_REF, turnBody } from './helpers/chat-turns.js';

const factoryRoot = process.env.GRIGDESK_WINDOWS_PROVIDER_TEST;
const skip = process.platform !== 'win32' || !factoryRoot;

// Фабрика и файловая система настоящие. Профиль, TEMP, история и исполнитель тестовые.
// Нужен тот же каталог с factory.exe, что в provider-desktop-install.test.mts.
test('Windows сохраняет папку нового чата и читает PNG только в его корнях', { skip }, async (t) => {
  const factoryBin = path.join(factoryRoot, 'factory.exe');
  const folders = [];

  configureWindowsProcessIdentity(factoryBin);

  const { app, root } = await chatAppFixture(t, {
    configOverrides: { factoryBin },
    executor: {
      id: 'test-provider',
      workdir: { switch: 'resume', roots: 'multi' },
      async run({ cwd }) {
        folders.push(cwd);

        return { reply: 'Готово' };
      },
    },
  });
  const profile = path.join(await fs.realpath(root), 'Профиль');
  const expected = path.join(profile, 'GrigDesk', 'Workspace');
  let temporary = path.join(profile, 'AppData', 'Local', 'Temp');

  await fs.mkdir(temporary, { recursive: true });
  t.mock.method(os, 'homedir', () => profile);
  t.mock.method(os, 'tmpdir', () => temporary);

  const workdir = { kind: 'grigdesk' };
  const initial = { modelRef: TEST_MODEL_REF, workdir };

  /**
   * Клиент сверяет ключ, а исполнитель получает физическую папку.
   * Оба значения должны совпадать до и после сохранения карточки.
   */
  async function preview(chatKey) {
    const reply = await app.inject({
      method: 'POST',
      url: '/api/chat/workdir/preview',
      payload: chatKey ? { chatKey } : { modelRef: TEST_MODEL_REF },
    });

    assert.equal(reply.statusCode, 200, reply.body);

    return reply.json();
  }

  await seedChatFile(app, {
    id: 'before',
    ...initial,
    messages: [],
    createdAt: Date.now(),
  });
  assert.equal((await preview('before')).target.cwd, profile);

  const { target, workspaceKey } = await preview();
  const created = await app.inject({
    method: 'PATCH',
    url: '/api/chat/store/chat/new-chat?window=1',
    payload: { expectedRevision: 0, patch: initial },
  });

  assert.equal(target.cwd, expected);
  assert.equal(created.statusCode, 200, created.body);
  assert.equal((await preview('new-chat')).workspaceKey, workspaceKey);

  for (const id of ['new-chat', 'first-turn']) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: turnBody(id, undefined, 'Проверка', { workspaceKey, workdir }),
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.equal((await preview(id)).target.cwd, expected);
  }

  assert.deepEqual(folders, [expected, expected]);

  const file = 'Снимок 1.png';
  const image = (name) => app.inject('/api/chat/new-chat/image?path=' + encodeURIComponent(name));

  await fs.writeFile(path.join(expected, file), CHAT_IMAGE_FIXTURES.png);
  await fs.writeFile(path.join(profile, file), CHAT_IMAGE_FIXTURES.png);

  for (const name of [file, path.join(expected, file), path.join(expected, file).replaceAll('\\', '/')]) {
    const response = await image(name);

    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['content-type'], 'image/png');
    assert.deepEqual(response.rawPayload, CHAT_IMAGE_FIXTURES.png);
  }

  assert.equal((await image(path.join(profile, file))).statusCode, 403);

  temporary = root;
  assert.equal((await preview()).target.cwd, profile);
  assert.equal((await preview('new-chat')).workspaceKey, workspaceKey);
  assert.equal((await preview('before')).target.cwd, profile);
});
