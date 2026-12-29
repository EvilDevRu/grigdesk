// Сравнительный прогон из корня проверяемого дерева. Запускается только
// по явному запросу на одной синтетической нагрузке под сторожем памяти.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import type { ChatHistoryStore as Store } from '../../server/src/lib/chat/historyStore.ts';
import type { ChatHistoryWriter as Writer } from '../../server/src/lib/chat/historyWriter.ts';
import type { ChatStep } from '../../server/src/lib/chat/streamSteps.ts';
import type { StepBatch } from '../../server/src/lib/chat/storage/steps.ts';

interface TimedWindow {
  window: { total: number; before: string | null };
  chat: { messages: Array<{ text: string }> };
}

interface LegacyMeter {
  writeAtomic?: (file: string, data: string | Buffer, ...args: unknown[]) => Promise<void>;
}

const source = resolve(existsSync('src/lib/chat') ? 'src/lib/chat' : 'server/src/lib/chat');
const lib = (key: string) => import(pathToFileURL(join(source, key + '.ts')).href);
const v2 = existsSync(join(source, 'storage/client.ts'));
const { ChatHistoryStore } = await lib('historyStore');
const { ChatHistoryWriter } = await lib('historyWriter');
const { ChatCatalogPaging } = await lib('catalogPaging');
const { migrateChatModelRecord } = await lib('modelRef');
const { pushChatStep } = await lib('streamSteps');
const { HistoryClient } = v2 ? await lib('storage/client') : {};
const { LiveSteps } = v2 ? await lib('liveSteps') : {};
const suite = process.env.HISTORY_CASE;
const mib = 1024 ** 2;
const now = Date.UTC(2026, 3, 5);
const empty = migrateChatModelRecord({
  title: 'Synthetic',
  schema: 2,
  surface: 'chats',
  revision: 1,
  sessionBindingState: { state: 'none' },
  unread: true,
  archived: false,
  createdAt: now,
  updatedAt: now,
}, {}).chat;

const round = (value: number) => Math.round(value * 10) / 10;
const io = () => Object.fromEntries(readFileSync('/proc/self/io', 'utf8').trim().split('\n')
  .map((line) => line.split(': ')));
const report = (data: Record<string, unknown>) => console.log('MEASURE', JSON.stringify({ suite, ...data }));

/**
 * Частота таймера и источник счётчиков одинаковы для двух реализаций.
 * Пик ОС включает все потоки. Heap здесь относится к главному потоку.
 */
async function measure<T>(name: string, fn: () => Promise<T>) {
  await delay(12);

  let heap = 0;
  let rss = 0;
  let worst = 0;
  let last = performance.now();

  /**
   * Последняя проба обязательна и для синхронного участка, который
   * мог удерживать главный поток от начала до конца измерения.
   */
  function sample() {
    const current = performance.now();

    worst = Math.max(worst, current - last - 5);
    last = current;

    const memory = process.memoryUsage();

    heap = Math.max(heap, memory.heapUsed);
    rss = Math.max(rss, memory.rss);
  }

  const timer = setInterval(sample, 5);
  const a = io();
  const t = performance.now();

  try {
    return await fn();
  } finally {
    const ms = round(performance.now() - t);
    const b = io();

    sample();
    clearInterval(timer);
    report({
      name,
      ms,
      heap: round(heap / mib),
      rss: round(rss / mib),
      peak: round(process.resourceUsage().maxRSS / 1024),
      delay: round(worst),
      read: b.rchar - a.rchar,
      write: b.wchar - a.wchar,
      physicalRead: b.read_bytes - a.read_bytes,
      physicalWrite: b.write_bytes - a.write_bytes,
    });
  }
}

/**
 * Фиксированный псевдослучайный текст — контроль с худшей сжимаемостью.
 * В основной серии повторяем однородное наполнение исходного опыта.
 */
function payload(size: number, seed: number) {
  if (suite !== 'mixed') {
    return 's'.repeat(size);
  }

  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-_';
  let word = seed + 1;
  let body = '';

  for (let i = 0; i < size; i++) {
    word = (Math.imul(word, 1664525) + 1013904223) >>> 0;
    body += chars[word >>> 26];
  }

  return body;
}

/**
 * Блок из 32 сообщений используется при генерации длинного чата.
 * Одинаковые тела после границы запуска остаются разными событиями.
 */
function message(x: number, size: number) {
  return {
    role: 'assistant',
    text: 'result-' + x + '-' + 'A'.repeat(190),
    runId: 'r' + x,
    turnId: 't' + x,
    steps: [{
      k: 'res',
      at: x,
      text: payload(size, x),
    }],
  };
}

/**
 * Создание источников не входит в измерение старта. Большой файл пишем
 * частями, поэтому сам генератор не зависит от доступной кучи Node.
 */
async function generate(root: string, count: number, rows: number, size: number) {
  const month = join(root, '2026-04');

  await fs.mkdir(month);

  const common = Array.from({ length: 32 }, (_, i) => JSON.stringify(message(i, size))).join(',');
  const group = Buffer.from(',' + common);
  let bytes = 0;

  for (let id = 0; id < count; id++) {
    const file = join(month, 'c' + id + '.json');
    const header = JSON.stringify({
      ...empty,
      id: 'c' + id,
      updatedAt: now + id,
    }).slice(0, -1);
    const q = JSON.stringify({ role: 'user', text: 'Question ' + id + (id % 101 === 0 ? ' SignalXYZ' : '') });
    const head = header + ',"messages":[' + q;

    if (rows === 32) {
      await fs.writeFile(file, head + ',' + common + ']}');
    } else {
      const out = await fs.open(file, 'wx');

      try {
        await out.writeFile(head);

        for (let i = 0; i < rows / 32; i++) {
          await out.writeFile(group);
        }

        await out.writeFile(']}');
      } finally {
        await out.close();
      }
    }

    bytes += Buffer.byteLength(head) + group.length * rows / 32 + 2;
  }

  report({
    name: 'input',
    count,
    rows,
    bytes,
  });
}

/**
 * Учитываем сохранённые оригиналы отдельно от используемой базы.
 * Сопоставляем объём файлов во время работы и после финального checkpoint.
 */
async function sizes(root: string, name: string) {
  const info: Record<string, number> = {};

  /**
   * Внутри .history-v2 показываем раздельно журнал и закрытый архив.
   * Файлы синтетики рядом с базой не исключаются из подсчёта.
   */
  async function walk(dir: string, section?: string) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      const key = section || entry.name;

      if (entry.isDirectory()) {
        await walk(file, key === '.history-v2' ? undefined : key);
      } else {
        info[key] = (info[key] || 0) + (await fs.stat(file)).size;
      }
    }
  }

  await walk(root);
  report({ name, info });
}

/**
 * Исходное удаление дополнительно собирало список для очистки привязок.
 * В v2 сервер сверяет только памятку данного клиента и не обходит каталог.
 */
async function remove(store: Store, id: string) {
  assert.ok(await store.remove(id));

  if (v2) {
    assert.ok(await store.isDeletedChat(id));
  } else {
    await store.storedChatIds();
  }
}

/**
 * Один первоначальный перенос и отдельные холодный и повторный старты.
 * Не чистим системный page cache, поэтому приводим логический и физический I/O.
 */
async function prepare(root: string, count: number) {
  const big = count === 1;

  await generate(root, count, big ? 3360 : 32, big ? 130740 : count === 3500 ? 18800 : 3650);

  if (v2) {
    await measure('migration', async () => {
      const client = await HistoryClient.open(root, true);

      try {
        assert.equal((await client.call('report', undefined)).files, count);
        report({ name: 'importStats', ...await client.call('stats', undefined) });
      } finally {
        await client.close();
      }
    });
  }

  const store = new ChatHistoryStore({ chatsDir: root });

  try {
    await measure('cold', () => store.prepareWeb());
  } finally {
    await store.closeCatalog();
  }
}

/**
 * Новый процесс читает уже подготовленный каталог. Генератор и импорт
 * живут в дочернем процессе, который полностью завершится до замеров чтения.
 */
async function prepareElsewhere(folder: string) {
  const child = fork(new URL(import.meta.url), ['--prepare-only', basename(folder)], {
    execArgv: [],
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  const [code, signal] = await once(child, 'close');

  assert.equal(code, 0, String(signal || code));

  return join(folder, 'chats');
}

/**
 * Оба режима вызывают одни методы на одинаковых входных данных.
 * Во втором режиме ограничиваемся первыми интерактивными действиями.
 */
async function scenario(folder: string, count: number) {
  const big = count === 1;
  const clean = process.env.HISTORY_FRESH_PROCESS === '1';
  const root = clean ? await prepareElsewhere(folder) : folder;

  if (!clean) {
    await prepare(root, count);
  }

  const store = new ChatHistoryStore({ chatsDir: root });

  const writer = new ChatHistoryWriter({ store });
  const pager = new ChatCatalogPaging(store, () => new Set());

  try {
    await measure('warm', () => store.prepareWeb());

    const page = await measure<{ sessions: unknown[] }>('page', () => (
      pager.page({ page: '1', archived: '0' })
    ));

    assert.equal(page.sessions.length, Math.min(40, count));

    if (!clean) {
      await sizes(root, 'store');
    }

    global.gc?.();

    let front = await measure<TimedWindow>('open', () => writer.readWindow('c0'));

    assert.ok(front.chat.messages.length);
    assert.equal(front.window.total, big ? 3361 : 33);
    assert.match(front.chat.messages.at(-1)?.text || '', /^result-31-/);
    await measure('repeat', () => writer.readWindow('c0'));
    await measure('scroll', async () => {
      for (let i = 0; i < 10 && front.window.before; i++) {
        front = await writer.readWindow('c0', { before: front.window.before });
      }
    });
    await measure('search', async () => {
      const found = await store.searchWeb('signalxyz', false);

      assert.equal(found.length, Math.ceil(count / 101));
    });

    if (clean) {
      if (v2) {
        report({ name: 'readyStats', ...await store.request('stats') });
      }

      return;
    }

    await measure('search2', () => store.searchWeb('xyz', false));
    await measure('searchPrefix', async () => {
      assert.equal((await store.searchWeb('result-31-aab', false)).length, 0);
    });
    await measure('searchCommon', async () => {
      assert.equal((await store.searchWeb('result-31-', false)).length, count);
    });
    await measure('searchRepeat', async () => {
      assert.equal((await store.searchWeb('result-31-', false)).length, count);
    });
    await measure('searchShort', async () => {
      assert.equal((await store.searchWeb('xy', false)).length, Math.ceil(count / 101));
    });
    global.gc?.();
    await measure('title', () => writer.patchMeta('c0', { title: 'Renamed' }));

    const settings = { keepOrder: true, metadataOnly: true };

    await measure('read', () => writer.mutateChat('c0', () => ({ unread: false }), settings));
    await measure('draft', () => writer.mutateChat('c0', () => ({ draft: 'abcd' }), settings));
    await measure('append', () => writer.appendUser('c0', {
      role: 'user',
      turnId: 'one',
      text: 'x',
      sentAt: now + 1,
    }));

    if (v2) {
      report({ name: 'beforeDelete', ...await store.request('stats') });
    }

    await measure('delete', () => remove(store, 'c0'));

    if (count > 1) {
      await measure('delete25', async () => {
        for (let i = 1; i <= 25; i++) {
          await remove(store, 'c' + i);
        }
      });
    }
    if (v2) {
      report({ name: 'afterDelete', ...await store.request('stats') });
    }

    await writer.drain();
  } finally {
    await store.closeCatalog();
  }

  await sizes(root, 'after');
}

/**
 * Контроль старого пути с appendSteps и нового рабочего пути с порциями.
 * На вход обеим версиям поступает один и тот же порядок действий и блоков.
 */
async function runTurn(
  writer: Writer, id: string, blocks: number, per: number, size: number, live: boolean,
) {
  const steps: ChatStep[] = [];
  let failed;
  const stream = live && new LiveSteps({
    runId: id,
    save: (batch: StepBatch) => writer.appendEvents(id, '', batch),
    onFailure: (error: unknown) => {
      failed = error;
    },
  });

  await writer.create({ id, createdAt: now });

  for (let j = 0; j < blocks; j++) {
    for (let k = 0; k < per; k++) {
      const n = j * per + k;
      const event = {
        k: 'tool',
        id: 's' + n,
        at: now + n,
        text: 'x'.repeat(size),
      };

      if (stream) {
        stream.push(event);
      } else {
        pushChatStep(steps, event, 400);
      }
    }

    await writer.appendBlock(id, {
      role: 'assistant',
      runId: id,
      sequence: j + 1,
      assistantMessageId: 'b' + j,
      text: 'block' + j,
      startedAt: now + j,
    }, stream ? stream.capture() : undefined);

    if (!stream) {
      await writer.appendSteps(id, id, [...steps]);
    }
  }

  assert.ifError(failed);
}

/**
 * Число физических строк сверяем после закрытия писателя. Сумма длин
 * проекций в прежнем HTTP-контракте закономерно больше числа событий.
 */
async function countRows(root: string) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(root, '.history-v2/history.sqlite'), { readOnly: true });

  try {
    const rows = db.prepare(`SELECT c.id,count(*) AS n FROM steps s
      JOIN turns t ON t.id=s.segment JOIN chats c ON c.tape=t.tape GROUP BY c.id`).all();

    assert.equal(rows.length, 10);

    for (const row of rows) {
      assert.equal(row.n, row.id === 'long' ? 2000 : 200);
    }

    report({ name: 'physical', rows });
  } finally {
    db.close();
  }
}

/**
 * За пределами времён замеряем прежнюю цену полного DTO. Такой запрос
 * специально сделан только для маленькой выборки из двадцати блоков.
 */
async function turns(root: string, live: boolean) {
  const store = new ChatHistoryStore({ chatsDir: root });
  const writer = new ChatHistoryWriter({ store });
  let calls = 0;
  let bytes = 0;
  const meter: LegacyMeter = store;
  const old = meter.writeAtomic?.bind(store);

  await store.prepareWeb();

  if (old) {
    meter.writeAtomic = async (file, data, ...args) => {
      calls++;
      bytes += Buffer.byteLength(data);

      return old(file, data, ...args);
    };
  }

  try {
    await measure('writer20', () => runTurn(writer, 'short', 20, 10, 1000, live));

    const short = await writer.read('short');
    const messages: Array<{ steps: ChatStep[] }> = short.messages;
    const stored = messages.reduce((n, m) => n + m.steps.length, 0);

    assert.equal(stored, 2100);
    report({
      name: 'snapshot',
      calls,
      bytes,
      logical: stored,
      unique: 200,
      wireBytes: Buffer.byteLength(JSON.stringify(short)),
    });

    await measure('mark', () => writer.patchMeta('short', { unread: false }));
    await measure('writer2000', () => runTurn(writer, 'long', 50, 40, 220, live));
    await measure('parallel8', () => Promise.all(Array.from({ length: 8 },
      (_, i) => runTurn(writer, 'p' + i, 20, 10, 220, live))));
    await writer.drain();

    if (v2) {
      report({ name: 'end', ...await store.request('stats') });
      await sizes(root, 'beforeCheckpoint');
      await store.request('verify');
    }
  } finally {
    await store.closeCatalog();
  }

  if (v2) {
    await countRows(root);
  }

  await sizes(root, 'turn-store');
}

const enabled = process.env.GRIGDESK_TEST_LARGE_HISTORY === '1' && !!suite;

// У дочернего процесса нет аргумента с путём к архиву. Создаём только
// новую директорию под mkdtemp родительского теста, без повторного открытия.
if (enabled && process.send && process.argv[2] === '--prepare-only') {
  const name = process.argv[3] || '';

  assert.match(name, /^history-bench-[A-Za-z0-9]{6}$/);
  assert.ok(suite && ['1', '1000', '3500', '10000', 'mixed'].includes(suite));

  const root = join(tmpdir(), name, 'chats');

  await fs.mkdir(root, { mode: 0o700 });
  await prepare(root, suite === 'mixed' ? 3500 : Number(suite));
  process.disconnect();
} else {
  test('Синтетическое хранилище ' + (suite || ''), {
    skip: !enabled || process.platform !== 'linux',
    timeout: 1800000,
  }, async (t) => {
    const root = await fs.mkdtemp(join(tmpdir(), 'history-bench-'));

    t.after(() => fs.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
    }));

    if (suite === 'turns' || suite === 'live') {
      assert.ok(v2 || suite !== 'live');
      await turns(root, suite === 'live');
    } else {
      assert.ok(suite && ['1', '1000', '3500', '10000', 'mixed'].includes(suite));
      await scenario(root, suite === 'mixed' ? 3500 : Number(suite));
    }
  });
}
