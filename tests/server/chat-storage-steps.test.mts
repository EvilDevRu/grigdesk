import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { MessageRow } from '../../server/src/lib/chat/storage/payload.ts';
import type { ChatMessage } from '../../server/src/lib/chat/historyStore.ts';
import type { ChatStep } from '../../server/src/lib/chat/streamSteps.ts';

import { inspectHistory } from './helpers/history.mts';
import { HistoryClient } from '../../server/src/lib/chat/storage/client.ts';
import { fileHash } from '../../server/src/lib/chat/storage/inventory.ts';
import { storagePaths } from '../../server/src/lib/chat/storage/paths.ts';
import { pushChatStep } from '../../server/src/lib/chat/streamSteps.ts';
import { openDatabase } from '../../server/src/lib/chat/storage/bootstrap.ts';
import { materialize } from '../../server/src/lib/chat/storage/payload.ts';
import { appendEvents } from '../../server/src/lib/chat/storage/steps.ts';

/**
 * Синтетический журнал проходит настоящий перенос. Сверяем каждое
 * сообщение и физические строки в этом же закрытом для сервера каталоге.
 */
async function imported(t: TestContext, messages: ChatMessage[]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'history-segments-'));
  const month = path.join(root, '2026-03');

  await fs.mkdir(month);
  await fs.writeFile(path.join(month, 'sample.json'), JSON.stringify({ id: 'sample', messages }));

  const db = await openDatabase(root, true);

  t.after(async () => {
    db.close();
    await fs.rm(root, {
      force: true,
      recursive: true,
      maxRetries: 5,
    });
  });

  for (const row of db.rows<MessageRow>('SELECT * FROM messages ORDER BY pos')) {
    assert.deepEqual(materialize(db, row), messages[row.pos]);
  }

  return db;
}

const block = (sequence: number, steps: ChatStep[], update = {}) => ({
  role: 'assistant',
  kind: 'assistant-block',
  serverCanonical: true,
  runId: 'run',
  assistantMessageId: 'b' + sequence,
  sequence,
  text: 'Блок ' + sequence,
  steps: [...steps],
  ...update,
});

test('20 снимков из 2100 позиций содержат 200 фактических событий одного запуска', async (t) => {
  const steps: ChatStep[] = [];
  const blocks = [];

  for (let i = 1; i <= 200; i++) {
    steps.push({
      k: 'tool',
      text: 'Одинаковая команда',
      at: i,
    });

    if (i % 10 === 0) {
      blocks.push(block(i / 10, steps));
    }
  }

  const db = await imported(t, blocks);

  assert.equal(db.get('SELECT count(*) AS n FROM steps')!.n, 200);
  assert.equal(db.get('SELECT count(*) AS n FROM turns')!.n, 1);
});

test('скользящее окно без разрыва хранит только прирост и точную метку каждого блока', async (t) => {
  const steps: ChatStep[] = [];
  const blocks = [];

  for (let i = 1; i <= 2000; i++) {
    pushChatStep(steps, {
      k: 'res',
      at: i,
      text: 'Одинаковый ответ',
    }, 400, () => i);

    if (i % 40 === 0) {
      blocks.push(block(i / 40, steps));
    }
  }

  const db = await imported(t, blocks);

  assert.equal(db.get('SELECT count(*) AS n FROM steps')!.n, 2000);
});

test('блок того же запуска без новых действий делит сегмент с предыдущим', async (t) => {
  const steps: ChatStep[] = [
    {
      k: 'tool',
      at: 1,
      text: 'команда',
    },
    {
      k: 'res',
      at: 2,
      text: 'результат',
    },
  ];

  // Старый писатель клал в каждый завершённый блок копию накопительного
  // массива. Между вторым и третьим блоком агент ничего не делал.
  const db = await imported(t, [block(1, steps), block(2, [...steps]), block(3, [...steps])]);

  assert.equal(db.get('SELECT count(*) AS n FROM steps')!.n, steps.length);
  assert.equal(db.get('SELECT count(*) AS n FROM turns')!.n, 1);

  const rows = db.all<{ step_from: number; step_end: number }>(
    'SELECT step_from,step_end FROM messages ORDER BY pos',
  );
  const ranges = rows.map(({ step_from, step_end }) => ({ step_from, step_end }));

  assert.deepEqual(ranges, [
    { step_from: 0, step_end: 2 },
    { step_from: 0, step_end: 2 },
    { step_from: 0, step_end: 2 },
  ]);
});

test('реальные повторы сохранены, другой запуск и двусмысленные границы не склеиваются', async (t) => {
  const event = {
    k: 'tool',
    at: 1,
    text: 'одна команда',
  };
  const missing = { k: 'res', text: 'без времени' };
  const messages = [
    block(1, [event, event]),
    block(3, [event, event, event], { runId: 'other' }),
    block(4, [event, event, event], { serverCanonical: false }),
    block(5, [event, event, event, event]),
    block(5, [event, event, event, event, event]),
    block(6, [missing]),
    block(7, [missing, event]),
    { role: 'user', text: 'новая граница' },
    block(8, [missing, event, event]),
    block(9, [{ ...missing, at: 42 }, event, event, event]),
    { role: 'assistant', steps: [event, event] },
    { role: 'assistant', steps: [] },
  ];
  const db = await imported(t, messages);
  const count = messages.reduce((sum, item) => sum + (item.steps?.length || 0), 0);

  assert.equal(db.get('SELECT count(*) AS n FROM steps')!.n, count);
});

test('потерянный ACK порции не дублирует события, конфликт и пропуск откатываются', async (t) => {
  const db = await imported(t, []);
  const tape = db.get<{ tape: number }>('SELECT tape FROM chats')!.tape;
  const event = {
    k: 'text',
    text: 'повтор',
    at: 1,
  };
  const append = (from: number, events: ChatStep[]) => db.transaction(() => appendEvents(db, tape, {
    runId: 'live',
    from,
    events,
  }));

  append(0, [event, event]);
  append(0, [event, event]);
  append(1, [event, event]);
  assert.throws(() => append(0, [{ ...event, text: 'другое' }]), { code: 'history_step_conflict' });
  assert.throws(() => append(4, [event]), { code: 'history_step_conflict' });
  assert.equal(db.get('SELECT count(*) AS n FROM steps')!.n, 3);
});

test('для уже закрытого запуска возможен точный повтор, дописать новые шаги нельзя', async (t) => {
  const db = await imported(t, []);
  const tape = db.get<{ tape: number }>('SELECT tape FROM chats')!.tape;
  const event = { k: 'text', text: 'Один шаг' };
  const append = (from: number, events: ChatStep[]) => db.transaction(() => appendEvents(db, tape, {
    runId: 'live',
    from,
    events,
  }));

  append(0, [event]);
  db.run("UPDATE turns SET state='done'");
  append(0, [event]);
  assert.throws(() => append(0, [event, event]), { code: 'history_step_conflict' });
  assert.throws(() => append(1, [event]), { code: 'history_step_conflict' });
  assert.equal(db.get('SELECT count(*) AS n FROM steps')!.n, 1);
});

test('сомнительные границы одного runId не дают объединять разные действия', async (t) => {
  const action = {
    k: 'res',
    text: 'Повтор',
    at: 100,
  };
  const boundaries: Array<[Record<string, unknown>, Record<string, unknown>]> = [
    [{ parentTurnId: 'первый' }, { parentTurnId: 'второй' }],
    [{ parentTurnId: 'первый' }, {}],
    [{ turnId: 'первый' }, { turnId: 'второй' }],
    [{ sequence: 0 }, {}],
    [{ assistantMessageId: 7 }, {}],
    [{}, { assistantMessageId: 7 }],
    [{}, { abandoned: true, complete: false }],
    [{}, { kind: 'in-turn' }],
    [{}, { stopped: true }],
    [{}, { interruptedBy: 'server_shutdown' }],
    [{}, { parentTurnId: { key: 'id' } }],
    [{}, { complete: false }],
    [{}, { runId: 'другой' }],
  ];
  const messages = boundaries.flatMap(([before, after]) => [
    block(1, [action], before),
    block(2, [action, action], after),
    { role: 'user', text: 'Другой вопрос' },
  ]);
  const db = await imported(t, messages);

  assert.equal(db.get('SELECT count(*) AS n FROM steps')!.n, boundaries.length * 3);
});

test('повтор идентификатора блока или возвращение завершённого запуска разделяет сегменты', async (t) => {
  const action = {
    k: 'res',
    text: 'Повтор',
    at: 100,
  };
  const rows = [
    block(1, [action]),
    block(2, [action, action]),
    block(3, [action, action, action], { assistantMessageId: 'b1' }),
    block(4, [action, action, action, action]),
    {
      role: 'assistant',
      runId: 'run',
      turnId: 't',
      text: 'готово',
    },
    { role: 'user', text: 'повторить' },
    block(5, [action]),
    block(6, [action, action]),
  ];
  const db = await imported(t, rows);
  const links = db.all<{ segment: number }>('SELECT segment FROM messages WHERE block=1 ORDER BY pos');

  assert.equal(links[0]!.segment, links[1]!.segment);
  assert.notEqual(links[1]!.segment, links[2]!.segment);
  assert.notEqual(links[2]!.segment, links[3]!.segment);
  assert.notEqual(links[4]!.segment, links[5]!.segment);
});

/**
 * Наполнение близко к предельной длине шага результата. Детерминированные
 * строки с разным содержимым не сворачиваются в одну серию одинаковых байтов.
 */
function resultText(n: number) {
  const data = Buffer.allocUnsafe(873);
  let seed = n;

  for (let pos = 0; pos < data.length; pos++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data[pos] = seed >>> 24;
  }

  return data.toString('base64');
}

test('более 400 МиБ скользящих снимков проходят перенос, окно и побайтовый возврат', {
  skip: process.env.GRIGDESK_TEST_LARGE_HISTORY !== '1',
  timeout: 420000,
}, async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'history-step-archive-'));
  const root = path.join(folder, 'chats');
  const out = path.join(folder, 'export');
  const name = '2026-03/rolling.json';
  const file = path.join(root, name);
  const steps: ChatStep[] = [];
  const count = 9200;
  let positions = 0;

  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  await fs.mkdir(path.dirname(file), { recursive: true });

  const handle = await fs.open(file, 'wx');

  try {
    await handle.writeFile('{"id":"rolling","messages":[');

    for (let n = 1; n <= count; n++) {
      const result = {
        k: 'res',
        at: n,
        id: 'key-' + n,
        text: resultText(n),
      };

      pushChatStep(steps, result, 400, () => n);

      if (n % 10 === 0) {
        const separator = n === 10 ? '' : ',';

        positions += steps.length - Number(!!steps[0]?.truncated);
        await handle.writeFile(separator + JSON.stringify(block(n / 10, steps)));
      }
    }

    await handle.writeFile(']}');
  } finally {
    await handle.close();
  }

  const bytes = (await fs.stat(file)).size;
  const source = fileHash(file);

  assert.ok(bytes > 400 * 1024 ** 2 && bytes < 500 * 1024 ** 2);
  assert.equal(positions, 359320);

  const started = performance.now();
  const client = await HistoryClient.open(root, true);
  const migrated = performance.now();

  try {
    const initial = await client.call('stats', undefined);
    const page = await client.call('page', { id: 'rolling', limit: 40 });
    const final = await client.call('stats', undefined);

    assert.equal(page?.window?.total, count / 10);
    assert.deepEqual(page?.chat.messages, [block(count / 10, steps)]);
    assert.equal(final.reads.messages - initial.reads.messages, 1);
    assert.equal(final.reads.steps - initial.reads.steps, 399);
    t.diagnostic(JSON.stringify({
      bytes,
      positions,
      count,
      migrationMs: Math.round(migrated - started),
      windowMs: Math.round(performance.now() - migrated),
      workerHeap: final.workerHeap,
      peakRSS: process.resourceUsage().maxRSS,
    }));
  } finally {
    await client.close();
  }

  const paths = storagePaths(root);

  inspectHistory(root, (db) => {
    assert.equal(db.get('SELECT count(*) AS n FROM steps')!.n, count);
    assert.equal(db.get('SELECT count(*) AS n FROM turns')!.n, 1);
  });

  t.diagnostic('Размер базы после checkpoint, байт ' + (await fs.stat(paths.file)).size);

  const cli = fileURLToPath(new URL('../../server/scripts/chatStorage.mts', import.meta.url));
  const result = spawnSync(process.execPath, [cli, 'export', '--chats-dir', root, '--out', out], {
    timeout: 240000,
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(fileHash(path.join(paths.originals, name)), source);
  assert.equal(fileHash(path.join(out, name)), source);
});

test('проверка отличает повреждённое состояние запуска от незавершённых действий', async (t) => {
  const db = await imported(t, [block(1, [{ k: 'text', text: 'начало' }])]);
  const { verifyDatabase } = await import('../../server/src/lib/chat/storage/verification.ts');
  const tape = db.get<{ tape: number }>('SELECT tape FROM chats')!.tape;

  db.transaction(() => appendEvents(db, tape, {
    runId: 'running',
    from: 0,
    events: [{ k: 'res', text: 'фрагмент' }],
  }));
  assert.deepEqual(verifyDatabase(db), { chats: 1, messages: 1 });

  for (const update of [
    "state='running' WHERE origin='snapshot'",
    "origin='opaque' WHERE origin='live'",
    "state='saved' WHERE origin='live'",
    "run='' WHERE origin='live'",
  ]) {
    db.run('SAVEPOINT fault');

    try {
      db.run('UPDATE turns SET ' + update);
      assert.throws(() => verifyDatabase(db), { code: 'history_inconsistent' }, update);
    } finally {
      db.run('ROLLBACK TO fault');
      db.run('RELEASE fault');
    }
  }
});
