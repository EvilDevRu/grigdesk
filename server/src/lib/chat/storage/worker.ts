import { parentPort, workerData } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';

import { ChatHistoryError } from '../historyError.ts';
import { allHeads, findScope, readHead, recipients, webHeads, worktreeCounts } from './heads.ts';
import { search } from './search.ts';
import { artifactOutcome, blockSlice, publishedBlock, stoppedBrief, turnEvidence } from './lookups.ts';
import { catalog, forgetCatalog } from './catalog.ts';
import { receiptPage, storedReceipt, syncReceipts } from './receipts.ts';
import { admissionState, questionOwner } from './admissions.ts';
import { normalizeBatch } from './settings.ts';
import { collector } from './cleanup.ts';
import { cleanResponses } from './responses.ts';
import { page } from './reading.ts';
import { removeChat, snapshot } from './repository.ts';
import { writeGroup } from './write.ts';
import type { MutationRequest } from './write.ts';
import { verifyDatabase } from './verification.ts';
import { openDatabase } from './bootstrap.ts';
import type { Failure, Request, Response } from './contract.ts';
import type { HistoryDatabase } from './database.ts';

/**
 * Сохраняем публичный код доменной ошибки. Системные сообщения SQLite
 * и фрагменты разбираемого JSON не покидают границу хранилища.
 * Экспорт нужен адресной проверке маппинга отказов без запуска потока.
 */
export function failure(error: unknown): Failure {
  if (error instanceof ChatHistoryError) {
    return {
      code: error.code,
      message: error.message,
      statusCode: error.statusCode,
      conflicts: error.conflicts,
    };
  }

  const cause = error as { code?: string; errcode?: number } | null | undefined;
  const full = cause?.code === 'ENOSPC' || cause?.errcode === 13;

  return {
    code: full ? 'ENOSPC' : 'history_io',
    statusCode: full ? 507 : 500,
    message: full ? 'Недостаточно места для истории.' : 'Ошибка хранилища истории.',
  };
}

/**
 * Одна команда видит согласованное состояние. Никаких пользовательских
 * callbacks между подготовкой SQL и фиксацией не выполняется.
 */
function dispatch(db: HistoryDatabase, request: Exclude<Request, MutationRequest>) {
  switch (request.op) {
    case 'snapshot':
      return snapshot(db, request.input);
    case 'page':
      return page(db, request.input);
    case 'remove':
      return removeChat(db, request.input.id, request.input.at);
    case 'deleted':
      return !!db.get(`SELECT 1 FROM tombstones WHERE id=?
        AND NOT EXISTS (SELECT 1 FROM chats WHERE id=tombstones.id)`, request.input);
    case 'meta':
      return JSON.parse(db.setting('meta')!);
    case 'saveMeta':
      return db.transaction(() => db.setMeta(JSON.stringify(request.input)));
    case 'normalize':
      return normalizeBatch(db, request.input);
    case 'ids':
      return new Set(db.all('SELECT id FROM chats').map((row) => row.id));
    case 'recovery':
      return db.all('SELECT id FROM chats WHERE recovery=1').map((row) => row.id);
    case 'worktrees':
      return worktreeCounts(db, request.input);
    case 'scope':
      return findScope(db, request.input);
    case 'head':
      return readHead(db, request.input);
    case 'recipients':
      return recipients(db, request.input);
    case 'heads':
      return allHeads(db);
    case 'webHeads':
      return webHeads(db);
    case 'search':
      return search(db, request.input.query, request.input.archived);
    case 'block':
      return publishedBlock(db, request.input);
    case 'blocks':
      return blockSlice(db, request.input);
    case 'syncReceipts':
      return syncReceipts(db, request.input);
    case 'receiptPage':
      return receiptPage(db, request.input);
    case 'storedReceipt':
      return storedReceipt(db, request.input);
    case 'admission':
      return admissionState(db, request.input);
    case 'owner':
      return questionOwner(db, request.input);
    case 'artifactOutcome':
      return artifactOutcome(db, request.input.id, request.input.runId);
    case 'evidence':
      return turnEvidence(db, request.input.id, request.input.turnId);
    case 'stopped':
      return stoppedBrief(db, request.input);
    case 'catalog':
      return catalog(db, request.input);
    case 'forgetCatalog':
      return forgetCatalog(db, request.input);
    case 'stats':
      return {
        reads: db.reads,
        cleanupPending: !!db.get('SELECT 1 FROM tapes WHERE retired=1 LIMIT 1'),
        commits: db.commits,
        wal: db.get('PRAGMA journal_mode')?.journal_mode === 'wal',
        fts: db.searchable,
        workerHeap: process.memoryUsage().heapUsed,
      };
    case 'report':
      return db.report ?? null;
    case 'verify':
      return verifyDatabase(db);
    case 'checkpoint':
      return db.checkpoint();
    case 'close':
      try {
        db.checkpoint();
      } finally {
        db.close();
      }

      return;
  }
}

/**
 * Собираем только уже ожидающие команды, не вводя паузы на таймере.
 * Любое чтение и закрытие сначала завершают все предшествующие записи.
 */
function writeQueue(db: HistoryDatabase, send: (response: Response) => void, cleanup: () => void) {
  let pending: MutationRequest[] = [];
  let timer: NodeJS.Immediate | undefined;

  /**
   * Передача ACK начинается строго после COMMIT. При потере канала
   * клиент сверит идентификатор даже если успел получить часть ответов.
   */
  function flush() {
    if (!pending.length) {
      return;
    }

    clearImmediate(timer);
    timer = undefined;

    const batch = pending;
    let results: ReturnType<typeof writeGroup>;

    pending = [];

    try {
      results = writeGroup(db, batch);
    } catch (error) {
      const problem = failure(error);

      for (const { id } of batch) {
        send({ id, failure: problem });
      }

      return;
    }

    for (const [index, request] of batch.entries()) {
      const result = results[index];
      const id = request.id;

      if (result instanceof ChatHistoryError) {
        send({ id, failure: failure(result) });
      } else {
        send({ id, result });

        if (request.op === 'write') {
          const { change } = request.input;

          if (change.type === 'replace' || (change.type === 'edit' && change.clear)) {
            cleanup();
          }
        }
      }
    }
  }

  return {
    flush,
    push(request: MutationRequest) {
      pending.push(request);

      if (pending.length >= 8) {
        flush();
      } else {
        timer ??= setImmediate(flush);
      }
    },
  };
}

/**
 * Готовность подтверждается после открытия и контроля схемы. Сбой старта
 * передаётся тем же каналом, что ошибки последующих команд.
 */
async function start(port: MessagePort) {
  try {
    if (workerData.maintenance) {
      const { maintain } = await import('./maintenance.ts');
      const result = await maintain(workerData.maintenance);

      port.postMessage({ id: 0, result });
      port.close();

      return;
    }

    const db = await openDatabase(workerData.root, workerData.migrate, workerData.expectedId);

    try {
      if (!workerData.expectedId) {
        cleanResponses(db.root);
        db.run('DELETE FROM usage_receipts');
      }
    } catch (error) {
      db.close();

      throw error;
    }

    const garbage = collector(db);
    const writes = writeQueue(db, (message) => port.postMessage(message), garbage.schedule);

    garbage.schedule();
    port.on('message', (request: Request) => {
      if (request.op === 'write' || request.op === 'events') {
        writes.push(request);

        return;
      }

      writes.flush();

      try {
        const result = dispatch(db, request);

        port.postMessage({ id: request.id, result });
      } catch (error) {
        port.postMessage({ id: request.id, failure: failure(error) });
      } finally {
        if (request.op === 'close') {
          garbage.stop();
          port.close();
        } else if (request.op === 'remove') {
          garbage.schedule();
        }
      }
    });
    port.postMessage({ id: 0, result: db.setting('id') });
  } catch (error) {
    port.postMessage({ id: 0, failure: failure(error) });
    port.close();
  }
}

if (parentPort) {
  void start(parentPort);
}
