import assert from 'node:assert/strict';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import threads, { isMainThread, parentPort, workerData } from 'node:worker_threads';
import type { WorkerOptions } from 'node:worker_threads';

import type { Request } from '../../../server/src/lib/chat/storage/contract.ts';

const entry = fileURLToPath(new URL('../../../server/src/lib/chat/storage/worker.ts', import.meta.url));
const counter = () => new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));

interface Scenario {
  op: 'events' | 'write';
  point: 'before' | 'after' | 'full';
  size: number;
}

interface Probe extends Scenario {
  remaining: Int32Array;
  sent: Int32Array;
  releases: Int32Array;
  commits: Int32Array;
  error: Int32Array;
}

/**
 * Индекс FTS5 дописывает отложенные данные именно при COMMIT. Ставим
 * лимит после записи чатов, чтобы получить ошибку самого SQLite в этой точке.
 */
function failAtCommit(db: DatabaseSync, probe: Probe, commit: () => void) {
  const max = db.prepare('PRAGMA max_page_count').get()!.max_page_count;
  const terms = Array.from({ length: 3000 }, (_, i) => 'x' + i.toString(36));

  db.exec("CREATE VIRTUAL TABLE probe_full USING fts5(body,detail=none,content='')");

  const current = db.prepare('PRAGMA page_count').get()!.page_count;

  db.exec('PRAGMA max_page_count=' + current);
  db.prepare('INSERT INTO probe_full(body) VALUES(?)').run(terms.join(' '));

  try {
    commit();
    Atomics.add(probe.commits, 0, 1);
  } catch (error) {
    Atomics.store(probe.error, 0, Number((error as { errcode?: number }).errcode));

    throw error;
  } finally {
    db.exec('PRAGMA max_page_count=' + max);
  }
}

/**
 * Ловушка действует только для явно отмеченной операции тестового worker.
 * Вызов exit завершает его поток в точке до передачи первого подтверждения.
 */
function watchCommit(probe: Probe) {
  assert.ok(!isMainThread && parentPort);
  assert.match(path.basename(workerData.root), /^(?:history-rpc-[\w-]+|chats)$/);

  const exec = DatabaseSync.prototype.exec;
  let armed = false;

  parentPort.on('message', (message: Request) => {
    if (message.op === probe.op && Atomics.load(probe.remaining, 0) > 0) {
      armed = true;

      if (probe.size > 1) {
        Atomics.wait(probe.sent, 0, 0, 5000);
        assert.equal(Atomics.load(probe.sent, 0), probe.size);
      }
    }
  });

  DatabaseSync.prototype.exec = function (sql) {
    if (armed && sql === 'RELEASE single_change') {
      Atomics.add(probe.releases, 0, 1);
    }
    if (!armed || sql !== 'COMMIT') {
      return exec.call(this, sql);
    }

    armed = false;
    Atomics.sub(probe.remaining, 0, 1);

    if (probe.point === 'full') {
      return failAtCommit(this, probe, () => exec.call(this, sql));
    }
    if (probe.point === 'after') {
      exec.call(this, sql);
      Atomics.add(probe.commits, 0, 1);
    }

    process.exit(71);
  };
}

if (!isMainThread && workerData?.historyFault) {
  watchCommit(workerData.historyFault);
}

/**
 * Подключаем перехват к настоящему worker только в процессе данного теста.
 * Составляем полную порцию из независимых запросов, не меняя их полезную нагрузку.
 */
export function historyFault(t: TestContext, scenario: Scenario) {
  const probe: Probe = {
    ...scenario,
    remaining: counter(),
    sent: counter(),
    releases: counter(),
    commits: counter(),
    error: counter(),
  };
  const Original = threads.Worker;

  threads.Worker = class extends Original {
    constructor(file: string | URL, options: WorkerOptions = {}) {
      if (file !== entry) {
        super(file, options);

        return;
      }

      super(file, {
        ...options,
        workerData: { ...options.workerData, historyFault: probe },
        execArgv: ['--import', import.meta.url],
      });

      if (probe.size > 1) {
        const held: Request[] = [];

        this.postMessage = (message: Request) => {
          if (message.op !== probe.op || !Atomics.load(probe.remaining, 0)) {
            return super.postMessage(message);
          }

          held.push(message);

          if (held.length === probe.size) {
            for (const request of held.splice(0)) {
              super.postMessage(request);
            }

            Atomics.store(probe.sent, 0, probe.size);
            Atomics.notify(probe.sent, 0);
          }
        };
      }
    }
  };
  syncBuiltinESMExports();
  t.after(() => {
    threads.Worker = Original;
    syncBuiltinESMExports();
  });

  return {
    arm(count = 1) {
      Atomics.store(probe.remaining, 0, count);
    },
    counts() {
      return {
        remaining: Atomics.load(probe.remaining, 0),
        releases: Atomics.load(probe.releases, 0),
        commits: Atomics.load(probe.commits, 0),
        errcode: Atomics.load(probe.error, 0),
      };
    },
  };
}
