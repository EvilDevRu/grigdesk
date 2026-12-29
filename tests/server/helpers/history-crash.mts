// Сценарий запускается только дочерним процессом именованного теста.
// Защита по имени синтетического корня обязательна перед воспроизведением сбоя.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

import { openDatabase } from '../../../server/src/lib/chat/storage/bootstrap.ts';
import { HistoryDatabase } from '../../../server/src/lib/chat/storage/database.ts';
import { claimHistory } from '../../../server/src/lib/chat/storage/ownership.ts';
import { collectBatch } from '../../../server/src/lib/chat/storage/cleanup.ts';
import { removeChat } from '../../../server/src/lib/chat/storage/repository.ts';
import { write } from '../../../server/src/lib/chat/storage/write.ts';
import { ChatTurnLedger } from '../../../server/src/lib/chat/turnLedger.ts';

const [phase, root] = process.argv.slice(2);

assert.ok(phase && root);
assert.match(path.basename(path.dirname(root)), /^history-restart-/);
assert.equal(path.basename(root), 'chats');
await claimHistory(root);

const crash = () => process.kill(process.pid, 'SIGKILL');

if (phase === 'moving') {
  const rename = fs.renameSync;

  fs.renameSync = (from, to) => {
    rename(from, to);

    if (typeof to === 'string' && path.basename(path.dirname(to)) === 'legacy') {
      crash();
    }
  };

  syncBuiltinESMExports();
}
if (phase === 'migrating' || phase === 'schema') {
  const run = HistoryDatabase.prototype.run;
  let files = 0;

  HistoryDatabase.prototype.run = function (sql, ...args) {
    const result = run.call(this, sql, ...args);

    if ((phase === 'schema' && args[0] === 'state')
      || (sql.includes('INSERT INTO migrations') && ++files === 66)) {
      crash();
    }

    return result;
  };
}

const db = await openDatabase(root, true);

if (phase === 'cleanup') {
  assert.ok(removeChat(db, 'item', 100));

  const chunks = () => Number(db.get('SELECT count(*) AS n FROM text_chunks')!.n);
  const count = chunks();

  assert.ok(collectBatch(db));
  assert.equal(chunks(), count - 8);
  assert.ok(chunks() > 8);

  const first = db.transaction.bind(db);

  db.transaction = (operation) => first(() => {
    const result = operation();

    assert.equal(chunks(), count - 16);
    crash();

    return result;
  });

  collectBatch(db);
}

assert.ok(['before', 'after'].includes(phase), 'точка миграции не достигнута');

const ledger = new ChatTurnLedger({ dir: path.join(root, 'turns') });
const entry = {
  turnId: 'question-kill',
  chatKey: 'item',
  state: 'queued' as const,
  acceptedAt: Date.now(),
  userText: 'Испытание восстановления',
  userSentAt: Date.now(),
};
const transaction = db.transaction.bind(db);

db.transaction = (job) => transaction(() => {
  const result = job();

  if (phase === 'before') {
    crash();
  }

  return result;
});

await ledger.put(entry, async () => {
  write(db, {
    id: 'item',
    change: {
      type: 'user',
      message: {
        role: 'user',
        turnId: entry.turnId,
        text: entry.userText,
        sentAt: entry.userSentAt,
      },
    },
    now: Date.now(),
    surface: 'web',
  });

  crash();
});

throw new Error('точка записи не достигнута');
