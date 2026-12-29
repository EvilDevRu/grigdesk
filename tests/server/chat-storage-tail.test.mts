import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { ChatHistoryWriter } from '../../server/src/lib/chat/historyWriter.ts';
import { HistoryClient, uncertainWrite } from '../../server/src/lib/chat/storage/client.ts';
import { MAX_CHAT_STEPS, pushChatStep } from '../../server/src/lib/chat/streamSteps.ts';
import type { ChatStep } from '../../server/src/lib/chat/streamSteps.ts';
import type { StepBatch } from '../../server/src/lib/chat/storage/steps.ts';
import type { ExecutorRunInput } from '../../server/src/lib/executors/index.ts';
import { chatAppFixture, saveChat, turnBody, waitFor } from './helpers/chat-turns.js';
import { historyFault } from './helpers/history-fault.mts';
import { inspectHistory } from './helpers/history.mts';

const scenarios = [
  [65, 'before', 'явный массив'],
  [65, 'before', 'без массива'],
  [65, 'before', 'резерв'],
  [65, 'before', 'другой снимок'],
  [65, 'before', 'старый резерв'],
  [65, 'before', 'изменённый резерв'],
  [65, 'before', 'повтор финала'],
  [65, 'after', 'явный массив'],
  [449, 'before', 'явный массив'],
  [449, 'before', 'без массива'],
  [449, 'before', 'резерв'],
  [449, 'after', 'без массива'],
] as const;

for (const [total, point, mode] of scenarios) {
  const phase = point === 'before' ? 'до' : 'после';

  test(`D9-окно: ${total} действий, обрыв ${phase} COMMIT, ${mode}`, async (t) => {
    const probe = historyFault(t, {
      op: 'events',
      point,
      size: 1,
    });
    const original = ChatHistoryWriter.prototype.appendEvents;
    let attempts = 0;

    // Первые полные пакеты действительно подтверждены. Обрываем обе
    // попытки передать ровно одно последнее действие с исходной позицией.
    t.mock.method(ChatHistoryWriter.prototype, 'appendEvents', function (
      this: ChatHistoryWriter, id: string, generation: string, batch: StepBatch,
    ) {
      if (batch.from === total - 1 && ++attempts === 1) {
        probe.arm(2);
      }

      return original.call(this, id, generation, batch);
    });

    const visible: ChatStep[] = [];
    const alternate = mode === 'изменённый резерв' || mode === 'старый резерв';
    const explicit = mode === 'явный массив' || mode === 'другой снимок' || alternate;
    const executor = {
      id: 'test-provider',
      /**
       * Действия совпадают попарно, порядок задаёт номер в запуске.
       * У адаптера собственное время плашки о вытесненных шагах.
       */
      async run(options: ExecutorRunInput) {
        for (let i = 0; i < total; i++) {
          const event = {
            k: 'res',
            text: 'Результат',
            at: Math.floor(i / 2) + 1,
          };

          pushChatStep(visible, event, MAX_CHAT_STEPS, () => 777);
          options.onStep!(event);
        }

        if (mode === 'другой снимок') {
          // Последний шаг адаптера отличается только за пределами записанного префикса.
          visible[total - 1] = { ...visible[total - 1]!, text: 'Другой результат' };
        }

        return { reply: 'Готово', ...(explicit ? { steps: visible } : {}) };
      },
    };
    const { app, config, events, root } = await chatAppFixture(t, { executor });

    await saveChat(app, 'active');

    const turnId = 'turn-storage-9999';
    const receipt = path.join(config.chatsDir, 'turn-results', turnId + '.json');
    const writer = ChatHistoryWriter.prototype;
    const refuse = mode === 'резерв' || alternate ? t.mock.method(writer, 'appendFinal', async () => {
      throw new Error('Временно недоступна запись финала');
    }) : undefined;
    const append = writer.appendFinal;
    const revisions: number[] = [];

    if (mode === 'повтор финала') {
      t.mock.method(writer, 'appendFinal', async function (
        this: ChatHistoryWriter, ...args: Parameters<typeof append>
      ) {
        const result = await append.apply(this, args);

        revisions.push(result.revision);

        if (revisions.length === 1) {
          throw uncertainWrite();
        }

        return result;
      });
    }

    const response = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: turnBody('active', turnId),
    });

    assert.equal(response.statusCode, 202, response.body);

    if (refuse) {
      await waitFor(() => fs.stat(receipt).catch(() => null));
      assert.equal(refuse.mock.callCount(), 2);
    } else {
      await waitFor(() => events.find((e) => e.event === 'chat-done'));
    }

    assert.equal(attempts, 2);
    assert.equal(probe.counts().remaining, 0);
    assert.equal(events.filter((e) => e.event === 'chat-step').length, total);
    await app.close();
    refuse?.mock.restore();

    if (mode === 'повтор финала') {
      assert.equal(revisions.length, 2);
      assert.equal(revisions[0], revisions[1], 'лишняя ревизия после повтора финала');
    }
    if (alternate) {
      // Для несовместимого или прежнего резерва совпадение длины ничего
      // не доказывает. Сохраняем самостоятельный снимок без склейки.
      const content = JSON.parse(await fs.readFile(receipt, 'utf8'));

      if (mode === 'старый резерв') {
        delete content.historyLiveStepEnd;
      } else {
        visible[0] = { ...visible[0]!, text: 'Другой снимок' };
        content.steps = visible;
      }

      await fs.writeFile(receipt, JSON.stringify(content));
    }

    const next = await chatAppFixture(t, { executor, root });
    const page = await next.app.inject('/api/chat/store/chat/active?window=1');
    const saved: ChatStep[] = page.json().chat.messages.at(-1).steps ?? [];
    const physical = inspectHistory(config.chatsDir, (db) => db.get('SELECT count(*) AS n FROM steps')!.n);

    assert.equal(page.statusCode, 200);
    assert.equal(saved.length, Math.min(total, MAX_CHAT_STEPS), 'потеряно окно');
    assert.equal(saved[0]?.dropped, visible[0]?.dropped);

    const independent = mode === 'другой снимок' || alternate;
    const expected = independent ? total + total - 1 : total;

    assert.equal(physical, expected, 'неверное число строк шагов');

    if (total > MAX_CHAT_STEPS && !explicit) {
      assert.deepEqual(saved.slice(1), visible.slice(1));
    } else {
      assert.deepEqual(saved, visible);
    }

    await assert.rejects(fs.stat(receipt), { code: 'ENOENT' });
    await next.app.close();

    const client = await HistoryClient.open(config.chatsDir);

    try {
      assert.deepEqual(await client.call('verify', undefined), { chats: 1, messages: 2 });
    } finally {
      await client.close();
    }
  });
}

const blockFailures = [
  [0, 'before'],
  [1, 'before'],
  [1, 'after'],
  [400, 'before'],
  [400, 'after'],
  [1, 'conflict'],
] as const;

for (const [prefix, point] of blockFailures) {
  const phase = point === 'before' ? 'до COMMIT' : point === 'after' ? 'после COMMIT' : 'конфликт';

  test(`D9-блок: ${phase}, число подтверждённых шагов ${prefix}`, async (t) => {
    const probe = historyFault(t, {
      op: 'events',
      point: point === 'after' ? 'after' : 'before',
      size: 1,
    });
    const data = Array.from({ length: prefix + 2 }, (_, pos) => ({
      k: 'res',
      text: 'Результат ' + pos,
      at: pos + 1,
    }));
    const write = ChatHistoryWriter.prototype.appendEvents;
    let attempts = 0;
    let aborted = false;

    t.mock.method(ChatHistoryWriter.prototype, 'appendEvents', async function (
      this: ChatHistoryWriter, id: string, generation: string, batch: StepBatch,
    ) {
      if (batch.from === prefix && ++attempts === 1) {
        if (point === 'conflict') {
          // На диске уже другое действие с тем же номером. Привязка
          // чужого результата к опубликованному тексту недопустима.
          await write.call(this, id, generation, {
            ...batch,
            events: [{ ...data[prefix]!, text: 'Другой результат' }],
          });
        } else {
          probe.arm(2);
        }
      }

      return write.call(this, id, generation, batch);
    });

    const executor = {
      id: 'test-provider',
      /**
       * Следующее действие уже показано, когда приходит отказ записи блока.
       * Оно относится только к итогу, даже при сдвиге окна из 400 событий.
       */
      async run(options: ExecutorRunInput) {
        const close = (n: number) => options.onAssistantMessage!({
          assistantMessageId: 'part-' + n,
          text: 'Блок ' + n,
          sourceRevision: 1,
          complete: true,
        });

        if (prefix) {
          data.slice(0, prefix).forEach((step) => options.onStep!(step));
          await close(1);
        }

        options.onStep!(data[prefix]!);

        const pending = close(2);

        options.onStep!(data[prefix + 1]!);
        await pending;
        aborted = !!options.signal?.aborted;

        throw Object.assign(new Error('Остановлен'), { stopped: true });
      },
    };
    const { app, config, events, root } = await chatAppFixture(t, { executor });

    await saveChat(app, 'active');

    const response = await app.inject({
      method: 'POST',
      url: '/api/chat',
      payload: turnBody('active', 'turn-storage-9999'),
    });

    assert.equal(response.statusCode, 202, response.body);
    await waitFor(() => events.find((e) => e.event === 'chat-done'));
    assert.equal(attempts, 2);
    assert.ok(aborted);
    assert.equal(probe.counts().remaining, 0);
    await app.close();

    const next = await chatAppFixture(t, { executor, root });
    const page = await next.app.inject('/api/chat/store/chat/active?window=6');

    assert.equal(page.statusCode, 200);

    const messages = page.json().chat.messages;
    const block = messages.at(-2);
    const final = messages.at(-1);
    const state = inspectHistory(config.chatsDir, (db) => ({
      rows: db.all('SELECT segment,step_end FROM messages ORDER BY pos'),
      count: db.get('SELECT count(*) AS n FROM steps')!.n,
    }));

    assert.equal(block.text, 'Блок 2');
    assert.equal(final.stopped, true);
    assert.equal(final.steps.at(-1).text, data[prefix + 1]!.text);

    if (point === 'conflict') {
      assert.equal(block.steps, undefined, 'блок присвоил чужой результат');
      assert.deepEqual(final.steps, data);
      assert.equal(state.count, prefix + 1 + data.length);

      return;
    }

    assert.equal(state.count, data.length, 'позиции продублированы при записи блока');
    assert.equal(state.rows.at(-2)!.step_end, prefix + 1, 'потеряна исходная граница блока');
    assert.equal(state.rows.at(-2)!.segment, state.rows.at(-1)!.segment);
    assert.equal(state.rows.at(-1)!.step_end, data.length);

    if (prefix) {
      assert.deepEqual(messages[1].steps, data.slice(0, prefix));
    }
    if (prefix === MAX_CHAT_STEPS) {
      assert.equal(block.steps[0].dropped, 2);
      assert.deepEqual(block.steps.slice(1), data.slice(2, -1));
      assert.equal(final.steps[0].dropped, 3);
      assert.deepEqual(final.steps.slice(1), data.slice(3));
    } else {
      assert.deepEqual(block.steps, data.slice(0, -1));
      assert.deepEqual(final.steps, data);
    }
  });
}
