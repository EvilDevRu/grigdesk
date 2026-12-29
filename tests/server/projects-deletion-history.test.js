import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { ChatHistoryStore } from '../../server/src/lib/chat/historyStore.ts';
import { createProjectsService } from '../../server/src/modules/projects/service.ts';
import { writeChat } from './helpers/chat-list.js';
import { TEST_MODEL_REF } from './helpers/chat-turns.js';
import {
  pdFixture, pdHistoryApp, pdSeedHistory, pdAssertHistory, pdHistoryBytes,
  pdChat, pdDeferred, PD_CHOICE, PD_PNG,
} from './helpers/projects-deletion.js';

test('PD-H1: DELETE сохраняет содержимое старого разговора после рестарта', async (t) => {
  const f = await pdFixture(t, { source: 'prefs' });
  const h = await pdHistoryApp(t, f);
  const ref = await pdSeedHistory(h, f);

  await f.service.archive('demo', 1);
  // Повреждение сохранённого источника не затрагивает активную историю.
  const legacy = path.join(h.config.chatsDir, '.history-v2', 'legacy', '1970-01');

  await fs.mkdir(legacy, { recursive: true });
  await fs.writeFile(path.join(legacy, 'unrelated.json'), '{битый чужой чат');

  const before = await pdHistoryBytes(h);
  const removed = await h.app.inject({

    method: 'DELETE',
    url: '/api/projects/demo',
    payload: { expectedRevision: 2 },

  });

  assert.equal(removed.statusCode, 204, removed.body);
  assert.deepEqual(await pdHistoryBytes(h), before);
  await pdAssertHistory(h, f, ref);

  const meta = f.prefs.readStored().projectsMeta;

  f.prefs.write({
    projectsMeta: {
      ...meta, tombstones: { ...meta.tombstones, demo: { ...meta.tombstones.demo, revision: 99 } },
    }
  });

  const wrongRevision = await h.app.inject('/api/chat/legacy/image?path=image.png');

  assert.equal(wrongRevision.statusCode, 404, wrongRevision.body);
  f.prefs.write({ projectsMeta: meta });
  await h.app.close();
  f.service = createProjectsService({ config: f.config, prefs: f.prefs });

  const restarted = await pdHistoryApp(t, f);

  assert.deepEqual(await pdHistoryBytes(restarted), before);
  await pdAssertHistory(restarted, f, ref);

  // Клиентской записи ленты нет: подделать чат с памяти мёртвого проекта можно
  // только ходом — сервер отвергает работу с удалённым проектом на приёме.
  const forgedTurn = await restarted.app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: {
      chatKey: 'forged',
      modelRef: { provider: 'test-provider', model: 'test-model' },
      message: 'Дальше',
      workdir: {
        kind: 'project',
        projectId: 'demo',
        repoKey: 'main',
      },
    },
  });

  assert.notEqual(forgedTurn.statusCode, 200, forgedTurn.body);

  for (const [id, cwd, extra] of [['legacy', f.main, f.extra], ['explicit', f.extra, f.main]]) {
    const turn = await restarted.app.inject({

      method: 'POST',
      url: '/api/chat',

      payload: {
        chatKey: id,
        modelRef: {
          provider: 'test-provider',
          model: 'test-model'
        },
        message: 'Дальше'
      },

    });

    assert.equal(turn.statusCode, 200, turn.body);
    assert.equal(restarted.runs.at(-1).cwd, cwd);
    assert.equal(restarted.runs.at(-1).extraDirs.includes(extra), true);
  }
});

test('PD-H-inflight-delete: удаление во время записи ленты сохраняет оба разговора', async (t) => {
  const f = await pdFixture(t, { source: 'prefs' });
  const h = await pdHistoryApp(t, f);

  for (const dir of [f.main, f.extra]) {
    await fs.writeFile(path.join(dir, 'image.png'), PD_PNG);
    await fs.writeFile(path.join(dir, 'document.md'), '# Старый документ\n');
  }

  // Стартовое состояние создаётся до контрольной паузы на следующем чате.
  for (const [id, workdir] of [['first', PD_CHOICE], ['second', { ...PD_CHOICE, repoKey: 'extra' }]]) {
    await writeChat(h, {
      ...pdChat(id, workdir),
      schema: 2,
      surface: 'chats',
      modelRefState: { state: 'resolved' },
      sessionBindingState: { state: 'none' },
      revision: 1,
      updatedAt: 2000,
    });
  }

  await f.service.archive('demo', 1);

  const entered = pdDeferred();
  const release = pdDeferred();
  const commit = ChatHistoryStore.prototype.commit;

  // Пауза после записи нового чата. Удаление должно дождаться
  // её конца в общей очереди регистраций, а не рвать сохранение на середине.
  t.mock.method(ChatHistoryStore.prototype, 'commit', async function(target, ...args) {
    const result = await commit.apply(this, [target, ...args]);

    if (target === 'third') {
      entered.resolve();
      await release.promise;
    }

    return result;
  });

  const creating = h.app.inject({

    method: 'POST',
    url: '/api/chat',
    payload: {
      chatKey: 'third',
      modelRef: TEST_MODEL_REF,
      message: 'Дальше',
      workdir: { kind: 'grigdesk' },
    },

  });

  await entered.promise;

  const removing = h.app.inject({

    method: 'DELETE',
    url: '/api/projects/demo',
    payload: { expectedRevision: 2 },

  });

  release.resolve();

  const removed = await removing;

  assert.equal(removed.statusCode, 204, removed.body);

  const created = await creating;

  // Чат, чья запись началась до tombstone, завершается успешно.
  assert.ok(created.statusCode === 200 || created.statusCode === 202, created.body);

  await h.app.close();
  f.service = createProjectsService({ config: f.config, prefs: f.prefs });

  const restarted = await pdHistoryApp(t, f);
  const store = (await restarted.app.inject('/api/chat/store/list')).json();

  assert.deepEqual(store.sessions.map((chat) => chat.id).sort(), ['first', 'second', 'third']);

  for (const id of ['first', 'second']) {
    const full = (await restarted.app.inject(`/api/chat/store/chat/${id}`)).json();

    assert.equal(full.chat.messages[0].text, `${id} сообщение 0`);

    const image = await restarted.app.inject(`/api/chat/${id}/image?path=image.png`);

    assert.equal(image.statusCode, 200, image.body);
    assert.equal(image.rawPayload.equals(PD_PNG), true);

    const file = path.join(id === 'first' ? f.main : f.extra, 'document.md');
    const resolved = await restarted.reader.resolveAbsolute(file, `chat:${id}`);

    assert.equal((await restarted.reader.read(resolved.ref)).content, '# Старый документ\n');
  }

  // Новый разговор по мёртвому проекту отвергается приёмом: tombstone не обходится.
  const rejected = await restarted.app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: {
      chatKey: 'new',
      modelRef: TEST_MODEL_REF,
      message: 'Дальше',
      workdir: PD_CHOICE,
    },
  });

  assert.equal(rejected.statusCode, 409, rejected.body);
  assert.equal(rejected.json().error, 'workdir_unknown_project');
});
