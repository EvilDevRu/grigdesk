import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import type { ExecutorRunInput } from '../../server/src/lib/executors/index.ts';
import { ChatHistoryWriter } from '../../server/src/lib/chat/historyWriter.ts';
import { openDatabase } from '../../server/src/lib/chat/storage/bootstrap.ts';
import { insertMessage } from '../../server/src/lib/chat/storage/messages.ts';
import { newTape } from '../../server/src/lib/chat/storage/repository.ts';
import { HistoryClient } from '../../server/src/lib/chat/storage/client.ts';
import { chatAppFixture, saveChat, turnBody, waitFor } from './helpers/chat-turns.js';
import { historyFault } from './helpers/history-fault.mts';
import { inspectHistory, storedChat } from './helpers/history.mts';

const ids = Array.from({ length: 8 }, (_, i) => 'pending-' + i);

/**
 * Клиент и процесс теста владеют отдельной папкой. Повторно открываем
 * базу через обычный клиент и не удаляем каталог до завершения worker.
 */
async function opened(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'history-rpc-'));
  const client = await HistoryClient.open(root);

  t.after(async () => {
    await client.close();
    await fs.rm(root, {
      force: true,
      recursive: true,
      maxRetries: 5,
    });
  });

  return client;
}

/**
 * У всех сообщений свой ключ. Запрос при повторе идентичен первому.
 * Поэтому плюс одна запись в любом чате покажет нарушение идемпотентности.
 */
function question(client: HistoryClient, id: string) {
  return client.call('write', {
    id,
    now: 5,
    surface: 'chats',
    change: {
      type: 'user',
      message: {
        role: 'user',
        text: 'Текст ' + id,
        turnId: 'turn-' + id,
        sentAt: 4,
      },
    },
  });
}

test('M2: разные результаты в одной позиции разделяют сегменты до проверки переноса', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'history-rpc-'));

  t.after(() => fs.rm(root, { force: true, recursive: true }));

  const db = await openDatabase(root);
  const legacy = createHash('sha256').update('[');
  const tool = {
    k: 'tool',
    at: 1,
    text: 'Одна команда',
  };
  const first = {
    k: 'res',
    at: 2,
    text: 'Первый результат',
  };
  const second = { ...first, text: 'Второй результат' };
  const sets = [[tool, first], [tool, second], [tool, second, second]];

  try {
    db.transaction(() => {
      const tape = newTape(db);

      for (const [pos, steps] of sets.entries()) {
        insertMessage(db, tape, pos, {
          role: 'assistant',
          kind: 'assistant-block',
          serverCanonical: true,
          runId: 'snapshot-run',
          assistantMessageId: 'block-' + pos,
          sequence: pos + 1,
          text: 'Блок ' + pos,
          steps,
        }, { legacy });
      }
    });

    const refs = db.all('SELECT segment FROM messages ORDER BY pos').map((row) => row.segment);

    assert.notEqual(refs[0], refs[1], 'нельзя склеить разные результаты на одной позиции');
    assert.equal(refs[1], refs[2], 'подтверждённое пересечение должно остаться общим');
    assert.equal(db.get('SELECT count(*) AS n FROM turns')!.n, 2);
    assert.equal(db.get('SELECT count(*) AS n FROM steps')!.n, 5);
  } finally {
    db.close();
  }
});

for (const point of ['before', 'after'] as const) {
  const position = point === 'before' ? 'до' : 'после';

  test(`D1: обрыв worker ${position} COMMIT, восемь записей без ACK`, async (t) => {
    const probe = historyFault(t, {
      op: 'write',
      point,
      size: ids.length,
    });
    const client = await opened(t);
    const committed = point === 'after';
    const exited = once(client['channel'].worker, 'exit');

    probe.arm();

    const pending = ids.map((id) => question(client, id));
    const settled = Promise.allSettled(pending);

    assert.deepEqual(await exited, [71]);
    assert.deepEqual(probe.counts(), {
      remaining: 0,
      releases: ids.length,
      commits: Number(committed),
      errcode: 0,
    });

    // Обрыв обязан завершить каждый запрос, в том числе последний.
    // Микрозадачи отклонения уже пройдут до следующего оборота цикла.
    const results = await Promise.race([settled, setImmediate().then(() => [])]);

    assert.equal(results.length, ids.length, 'после выхода worker остались неотвеченные записи');

    for (const result of results) {
      assert.equal(result.status, 'rejected');
      assert.equal(result.reason.code, 'history_uncertain');
      assert.equal(result.reason.statusCode, 503);
    }

    assert.deepEqual(await client.call('ids', undefined), new Set(committed ? ids : []));
    await Promise.all(ids.map((id) => question(client, id)));
    assert.deepEqual(await client.call('verify', undefined), { chats: ids.length, messages: ids.length });

    for (const id of ids) {
      const row = storedChat(client.root, id)!;

      assert.equal(row.revision, 1);
      assert.deepEqual(row.messages.map((m) => m.text), ['Текст ' + id]);
    }
  });
}

test('D2-маппинг: импорт обработчика в главном потоке не запускает worker', async () => {
  const { failure } = await import('../../server/src/lib/chat/storage/worker.ts');

  await setImmediate();

  for (const error of [{ errcode: 13 }, { code: 'ENOSPC' }]) {
    const response = failure(error);

    assert.equal(response.statusCode, 507, 'код нехватки места');
    assert.equal(response.code, 'ENOSPC');
  }
});

test('D2-маппинг: неожиданный отказ передаётся как ошибка ввода-вывода без внутренних данных', async () => {
  const { failure } = await import('../../server/src/lib/chat/storage/worker.ts');

  for (const error of [new Error('Служебное сообщение'), null, undefined]) {
    const response = failure(error);

    assert.equal(response.statusCode, 500, 'отображение неизвестного отказа');
    assert.equal(response.code, 'history_io');
    assert.doesNotMatch(response.message, /Служебное сообщение/);
  }
});

test('D2: SQLITE_FULL в общем COMMIT возвращает 507 каждому PATCH без ложных событий', async (t) => {
  const probe = historyFault(t, {
    op: 'write',
    point: 'full',
    size: ids.length,
  });
  const { app, config, events } = await chatAppFixture(t);

  await app.ready();

  for (const id of ids) {
    await saveChat(app, id);
  }

  const before = ids.map((id) => storedChat(config.chatsDir, id));
  const patch = (id: string) => app.inject({
    method: 'PATCH',
    url: '/api/chat/store/chat/' + id,
    payload: { expectedRevision: 1, patch: { draft: 'Черновик ' + id } },
  });

  events.length = 0;
  probe.arm();

  const results = await Promise.all(ids.map(patch));

  assert.deepEqual(probe.counts(), {
    remaining: 0,
    releases: ids.length,
    commits: 0,
    errcode: 13,
  });

  for (const result of results) {
    assert.equal(result.statusCode, 507, 'код ответа после отказа COMMIT');
    assert.equal(result.json().error, 'ENOSPC');
  }

  assert.deepEqual(ids.map((id) => storedChat(config.chatsDir, id)), before);
  assert.ok(!events.some(({ event }) => event === 'chat-store'));

  const retry = await patch(ids[0]!);

  assert.equal(retry.statusCode, 200, retry.body);
  assert.equal(storedChat(config.chatsDir, ids[0]!)?.draft, 'Черновик ' + ids[0]);
  assert.equal(storedChat(config.chatsDir, ids[0]!)?.revision, 2);
});

test('D3: команда 513 получает 503 до передачи и не появляется на диске', async (t) => {
  const client = await opened(t);
  const emit = t.mock.method(client['channel'].worker, 'postMessage');

  // До следующего оборота цикла порт не получит ни одного ответа.
  // Ждём после отправки всего набора, чтобы не зависеть от скорости SQLite.
  const calls = Array.from({ length: 512 }, () => client.call('stats', undefined));
  const tooMany = question(client, 'overflow');
  const results = await Promise.allSettled([...calls, tooMany]);

  assert.ok(results.slice(0, 512).every((result) => result.status === 'fulfilled'));

  const last = results[512]!;

  assert.equal(last.status, 'rejected', 'команда 513 не должна попасть в очередь worker');
  assert.equal(last.reason.code, 'history_busy');
  assert.equal(last.reason.statusCode, 503);
  assert.equal(emit.mock.callCount(), 512);
  assert.ok(emit.mock.calls.every(({ arguments: [message] }) => message.op === 'stats'));
  assert.equal(await client.call('snapshot', 'overflow'), null);
  assert.equal(storedChat(client.root, 'overflow'), null);

  await question(client, 'overflow');
  assert.equal(storedChat(client.root, 'overflow')!.revision, 1);
});

test('D4: события и поиск восьми чатов через worker до и после очистки одного поколения', async (t) => {
  const client = await opened(t);
  const event = {
    k: 'res',
    at: 7,
    text: 'Ответ 🔎\0' + 'я'.repeat(800),
  };
  const runId = 'common-id';
  const push = (id: string, generation: string, from: number, events = [event]) => client.call('events', {
    id,
    generation,
    batch: {
      runId,
      from,
      events,
    },
  });
  const search = () => client.call('search', { query: 'ТеКсТ', archived: false });
  const found = (list: string[]) => list.map((id) => ({ id, snippetSource: 'Текст ' + id }));

  const pending = ids.map((id) => question(client, id));
  const before = search();
  const writes = ids.flatMap((id) => [
    push(id, '', 0, [event, event]),
    push(id, '', 0, [event, event]),
    push(id, '', 1, [event, { ...event, text: id }]),
  ]);

  await Promise.all([...pending, ...writes]);
  assert.deepEqual(await before, found(ids));

  await Promise.all(ids.map(async (id) => {
    await assert.rejects(push(id, '', 1, [{ ...event, text: 'подмена' }]), {
      code: 'history_step_conflict',
    });
    await client.call('write', {
      id,
      now: 9,
      surface: 'chats',
      change: {
        type: 'final',
        span: { from: 0, end: 3 },
        final: {
          role: 'assistant',
          text: 'Закрыто',
          runId,
          turnId: 'turn-' + id,
          at: 9,
        },
      },
    });

    const row = await client.call('page', { id, limit: 1 });

    assert.deepEqual(row?.chat.messages?.[0]?.steps,
      [event, event, { ...event, text: id }], 'содержимое StepBatch');
  }));

  const count = () => inspectHistory(client.root, (db) => db.get(`SELECT count(*) AS n FROM steps s
    JOIN turns t ON t.id=s.segment JOIN chats c ON c.tape=t.tape`)!.n);

  assert.equal(count(), ids.length * 3);
  assert.deepEqual(await search(), found(ids));

  const id = ids[0]!;
  const base = (await client.call('snapshot', id))!.version;
  const clear = client.call('write', {
    id,
    now: 10,
    surface: 'chats',
    change: {
      type: 'edit',
      clear: true,
      base,
      patch: { historyClearId: 'new' },
    },
  });
  const old = assert.rejects(push(id, '', 0), {
    code: 'chat_changed',
    statusCode: 409,
  }, 'события старого поколения');
  const after = search();
  const next = push(id, 'new', 0, [{ ...event, text: 'Новый шаг' }]);

  await Promise.all([clear, old, next]);
  assert.deepEqual(await after, found(ids.slice(1)), 'результат поиска после смены поколения');
  assert.equal(count(), (ids.length - 1) * 3 + 1);
  assert.deepEqual(await client.call('verify', undefined), { chats: ids.length, messages: 14 });
});

// Для хода отказ прерывает исполнителя. Для готового ответа запоздалый
// отказ происходит при закрытии. Отдельно проверяем резерв turn-results.
const outages = [
  ['финал', 'after', 1, true],
  ['ход', 'after', 2, true],
  ['ход', 'before', 2, true],
  ['ход', 'after', 2, false],
  ['ход', 'before', 2, false],
  ['финал', 'after', 2, false],
  ['финал', 'before', 2, false],
  ['резерв', 'before', 2, false],
  ['резерв', 'after', 2, false],
] as const;

for (const [phase, point, losses, explicit] of outages) {
  const running = phase === 'ход';
  const backup = phase === 'резерв';
  const position = point === 'before' ? 'до' : 'после';
  const tail = explicit ? 'с шагами' : 'без шагов';
  const label = `D9: ${phase}, обрывов ${losses} ${position} COMMIT, ответ ${tail}`;

  test(label, async (t) => {
    const probe = historyFault(t, {
      op: 'events',
      point,
      size: 1,
    });
    const step = {
      k: 'res',
      text: 'Один шаг',
      at: 123,
    };
    const extra = explicit ? { steps: [step] } : {};
    let stopped = 0;
    const executor = {
      id: 'test-provider',
      /**
       * Публикуем ровно одно действие. Адаптер может вернуть те же шаги
       * в итоге, но контракт разрешает ответ или остановку и без них.
       */
      async run(options: ExecutorRunInput) {
        const signal = options.signal!;

        signal.addEventListener('abort', () => {
          stopped++;
        });
        options.onStep!(step);

        if (running) {
          await once(signal, 'abort');

          throw Object.assign(new Error('Исполнитель остановлен'), { stopped: true, ...extra });
        }

        return { reply: 'Готово', ...extra };
      },
    };
    const { app, config, events, root } = await chatAppFixture(t, { executor });

    await saveChat(app, 'active');

    const writer = t.mock.method(ChatHistoryWriter.prototype, 'appendEvents');
    const rpc = t.mock.method(HistoryClient.prototype, 'call');

    const receipt = path.join(config.chatsDir, 'turn-results', 'turn-storage-9999.json');
    const refuse = backup ? t.mock.method(ChatHistoryWriter.prototype, 'appendFinal', async () => {
      throw new Error('Временно недоступна запись финала');
    }) : undefined;

    probe.arm(losses);

    const ack = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: turnBody('active', 'turn-storage-9999'),
    });

    assert.equal(ack.statusCode, 202, ack.body);

    if (refuse) {
      await waitFor(() => fs.stat(receipt).catch(() => null));
      assert.equal(refuse.mock.callCount(), 2);
    } else {
      await waitFor(() => events.find((e) => e.event === 'chat-done'));
    }

    const calls = rpc.mock.calls.filter(({ arguments: args }) => args[0] === 'events');
    const shown = events.filter((e) => e.event === 'chat-step').map((e) => e.data.step);

    assert.equal(writer.mock.callCount(), 2, 'один повтор на уровне LiveSteps');
    assert.equal(calls.length, 2, 'писатель не должен повторять внутри appendEvents');
    assert.deepEqual(calls[0]!.arguments, calls[1]!.arguments);
    assert.deepEqual(probe.counts(), {
      remaining: 0,
      releases: 0,
      commits: point === 'after' ? losses : 0,
      errcode: 0,
    });
    assert.equal(stopped, Number(losses === 2));
    assert.deepEqual(shown, [step]);
    await app.close();
    refuse?.mock.restore();

    const next = await chatAppFixture(t, { executor, root });
    const page = await next.app.inject('/api/chat/store/chat/active?window=1');
    const final = page.json().chat.messages.at(-1);
    const count = inspectHistory(config.chatsDir, (db) => db.get('SELECT count(*) AS n FROM steps')!.n);

    assert.equal(page.statusCode, 200);

    if (backup) {
      await assert.rejects(fs.stat(receipt), { code: 'ENOENT' });
    }

    assert.deepEqual(final.steps, shown, 'после открытия не виден уже показанный шаг');
    assert.equal(count, 1, 'один шаг хранится ровно один раз');

    if (running) {
      assert.equal(final.stopped, true);
      assert.match(final.text, /записать.*истори/iu);
    } else {
      assert.equal(final.text, 'Готово');
    }
  });
}
