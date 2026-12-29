// Durable журнал уточнений внутри активного хода.
//
// Запись на пару (chatKey, messageId): приём, исходный текст, состояние доставки, revision и
// общий sequence запуска. Журнал — источник истины о приёме: окно, транспорт и восстановление
// после падения читают его, а не память процесса. Файл на уточнение, tmp+rename, очередь
// записей одного id — как у журнала ходов.
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { writeDurableFile } from '../durableFile.ts';
import { assertFreeReceipt, readReceipt, receiptDirectory, receiptFiles } from './receiptFiles.ts';
import type { ReceiptChanges, ReceiptRef } from './storage/receipts.ts';
import { ChatTurnLocks } from './turnLocks.ts';

import {
  IN_TURN_ACTIVE_LIMIT,
  IN_TURN_ID_RE,
  IN_TURN_RETENTION_MS,
  IN_TURN_SEGMENT_RE,
  canTransition,
  isPendingDelivery,
} from '../../../../shared/chat/chatInTurnContracts.ts';
import type { InTurnDeliveryState, InTurnReceipt } from '../../../../shared/chat/chatInTurnContracts.ts';

export interface InTurnRecord extends InTurnReceipt {
  fingerprint: string;
  historyClearId?: string;
  consumedAt?: number;
  failedAt?: number;
  savedToHistoryAt?: number;
}

const STATES = new Set<string>([
  'accepted',
  'delivering',
  'forwarded',
  'consumed',
  'failed',
  'unknown',
]);

const PRUNE_EVERY_PUTS = 200;
const RECENT_LIMIT = 128;

type Sync = (changes: ReceiptChanges) => Promise<void>;

function ref({ chatKey, runId, messageId, sequence }: InTurnRecord): ReceiptRef {
  return {
    chatKey,
    runId,
    messageId,
    sequence,
  };
}

/**
 * Битый или чужой файл не получает доставки после рестарта.
 * Он сохраняет имя на диске до отдельного решения владельца.
 */
function isInTurnRecord(value: unknown): value is InTurnRecord {
  const entry = value as Partial<InTurnRecord> | null;

  return !!entry
    && typeof entry.chatKey === 'string'
    && IN_TURN_SEGMENT_RE.test(entry.chatKey)
    && typeof entry.messageId === 'string'
    && IN_TURN_ID_RE.test(entry.messageId)
    && typeof entry.runId === 'string'
    && IN_TURN_ID_RE.test(entry.runId)
    && STATES.has(String(entry.state))
    && (entry.historyClearId === undefined || typeof entry.historyClearId === 'string')
    && typeof entry.text === 'string'
    && (entry.attachments === undefined || Array.isArray(entry.attachments))
    && Number.isSafeInteger(entry.revision)
    && Number.isSafeInteger(entry.sequence)
    && Number.isSafeInteger(entry.acceptedAt);
}

export class ChatInTurnLedger {
  readonly dir: string;

  private readonly now: () => number;

  private readonly retentionMs: number;

  private readonly recent = new Map<string, InTurnRecord>();
  private readonly live = new Map<string, Map<string, InTurnRecord>>();
  private readonly writes = new ChatTurnLocks();
  private readonly sync: Sync;
  private loading: Promise<void> | null = null;
  private putsSincePrune = 0;
  private pruning?: Promise<void>;

  constructor({
    dir,
    now = () => Date.now(),
    retentionMs = IN_TURN_RETENTION_MS,
    sync = async () => {},
  }: {
    dir: string;
    now?: () => number;
    retentionMs?: number;
    sync?: Sync;
  }) {
    this.dir = dir;
    this.now = now;
    this.retentionMs = retentionMs;
    this.sync = sync;
  }

  load() {
    this.loading ??= this.scan(true);

    return this.loading;
  }

  begin(runId: string) {
    this.live.set(runId, new Map());
  }

  end(runId: string) {
    this.live.delete(runId);
  }

  /**
   * Только начало активной порции и backlog живут до закрытия запуска.
   * Остальные квитанции доступны адресно, число недавних ограничено.
   */
  private remember(record: InTurnRecord) {
    const key = this.keyOf(record.chatKey, record.messageId);
    const live = this.live.get(record.runId);

    if (live) {
      if (record.sequence <= IN_TURN_ACTIVE_LIMIT + 1 || isPendingDelivery(record.state)) {
        live.set(key, record);
      } else {
        live.delete(key);
      }
    }

    this.recent.delete(key);
    this.recent.set(key, record);

    if (this.recent.size > RECENT_LIMIT) {
      this.recent.delete(this.recent.keys().next().value!);
    }
  }

  /**
   * Синхронный путь используется доставкой только для живого backlog.
   * Отсутствие записи в памяти ещё не означает, что id свободен.
   */
  get(chatKey: string, messageId: string): InTurnRecord | null {
    const key = this.keyOf(chatKey, messageId);
    const cached = this.recent.get(key);

    if (cached) {
      return cached;
    }

    for (const live of this.live.values()) {
      if (live.has(key)) {
        return live.get(key)!;
      }
    }

    return null;
  }

  /**
   * Проверка повтора обращается прямо к исходной квитанции по двум
   * проверенным идентификаторам, в том числе после перезапуска и очистки.
   */
  async lookup(chatKey: string, messageId: string, repairIndex = false) {
    if (!IN_TURN_SEGMENT_RE.test(chatKey) || !IN_TURN_ID_RE.test(messageId)) {
      return null;
    }

    const key = this.keyOf(chatKey, messageId);

    return this.writes.run({ chatKey: key }, async () => {
      const row = this.get(chatKey, messageId) || await this.read(chatKey, messageId);

      if (row && repairIndex) {
        await this.sync({ add: [ref(row)] });
      }

      return row;
    });
  }

  byRun(runId: string) {
    const candidates = this.live.get(runId) ?? this.recent;

    return [...candidates.values()].filter((entry) => entry.runId === runId)
      .sort((left, right) => left.sequence - right.sequence);
  }

  pendingCount(runId: string): number {
    return this.byRun(runId).filter((entry) => isPendingDelivery(entry.state)).length;
  }

  /**
   * Публикуем в памяти только устойчивую запись. Идентификаторы
   * резервируются координатором до чтения с диска и выдачи sequence.
   */
  async put(record: InTurnRecord): Promise<InTurnRecord> {
    this.assertSegments(record.chatKey, record.messageId);

    const stored = { ...record };
    const chatKey = this.keyOf(stored.chatKey, stored.messageId);

    await this.writes.run({ chatKey }, async () => {
      await assertFreeReceipt(this.dir, this.fileOf(stored.chatKey, stored.messageId));
      await this.persist(stored);
      await this.sync({ add: [ref(stored)] });
    });

    if (++this.putsSincePrune >= PRUNE_EVERY_PUTS) {
      this.putsSincePrune = 0;
      void this.prune().catch(() => {});
    }

    return stored;
  }

  /**
   * late ACK может прийти одновременно с завершением запуска. Валидация
   * перехода и публикация нового состояния сериализованы для одной записи.
   */
  async update(
    chatKey: string,
    messageId: string,
    patch: Pick<InTurnRecord, 'state' | 'consumedAt' | 'failedAt' | 'error'>,
    expectedRun?: string,
  ): Promise<InTurnRecord | null> {
    const key = this.keyOf(chatKey, messageId);

    return this.writes.run({ chatKey: key }, async () => {
      const current = this.get(chatKey, messageId) || await this.read(chatKey, messageId);

      if (!current || (expectedRun && current.runId !== expectedRun)) {
        return null;
      }
      if (!canTransition(current.state, patch.state)) {
        return current;
      }

      const next = {
        ...current,
        state: patch.state,
        ...(patch.error !== undefined ? { error: patch.error } : {}),
        ...(patch.failedAt !== undefined ? { failedAt: patch.failedAt } : {}),
        ...(patch.consumedAt !== undefined ? { consumedAt: patch.consumedAt } : {}),
        revision: current.revision + 1,
        updatedAt: this.now(),
      };

      await this.persist(next);

      return next;
    });
  }

  /**
   * Служебная отметка не меняет ни revision доставки, ни дедлайн TTL.
   * Внутри очереди перечитываем исход, чтобы не потерять одновременный ACK.
   */
  async markSavedToHistory(chatKey: string, messageId: string): Promise<void> {
    const key = this.keyOf(chatKey, messageId);

    await this.writes.run({ chatKey: key }, async () => {
      const current = this.get(chatKey, messageId) || await this.read(chatKey, messageId);

      if (current && !current.savedToHistoryAt) {
        await this.persist({ ...current, savedToHistoryAt: this.now() });
      }
    });
  }

  /**
   * После аварии не повторяем передачу в транспорт. Неотправленное
   * остаётся failed, а попытка без подтверждения получает unknown.
   */
  async sweepDeadRuns(active: ReadonlySet<string>) {
    let count = 0;

    for await (const entry of this.records()) {
      if (active.has(entry.runId) || !isPendingDelivery(entry.state)) {
        continue;
      }

      const state: InTurnDeliveryState = entry.state === 'delivering' ? 'unknown' : 'failed';
      const error = entry.state === 'delivering'
        ? 'Доставка не подтверждена: сервер перезапустился во время передачи.'
        : 'Сообщение не передано: сервер перезапустился.';

      await this.update(entry.chatKey, entry.messageId, {
        state,
        error,
        ...(state === 'failed' ? { failedAt: this.now() } : {}),
      });
      count++;
    }

    return count;
  }

  private keyOf(chatKey: string, messageId: string) {
    return `${chatKey}\u0000${messageId}`;
  }

  private assertSegments(chatKey: string, messageId: string) {
    if (!IN_TURN_SEGMENT_RE.test(chatKey) || !IN_TURN_ID_RE.test(messageId)) {
      throw new Error('in_turn_bad_storage_segment');
    }
  }

  private fileOf(chatKey: string, messageId: string) {
    return path.join(this.dir, chatKey, `${messageId}.json`);
  }

  /**
   * Имя файла и имя родительской папки должны совпасть с данными
   * записи. Чужой messageId не может подтвердить приём текущего.
   */
  private async read(chatKey: string, messageId: string) {
    if (!await receiptDirectory(this.dir) || !await receiptDirectory(path.join(this.dir, chatKey))) {
      return null;
    }

    const record = await readReceipt(this.fileOf(chatKey, messageId));

    return isInTurnRecord(record) && record.chatKey === chatKey && record.messageId === messageId
      ? record : null;
  }

  private async persist(record: InTurnRecord) {
    await writeDurableFile(this.fileOf(record.chatKey, record.messageId), JSON.stringify(record));
    this.remember(record);
  }

  /**
   * Один и тот же обход нужен сверке старых квитанций и уборке.
   * Содержимое одного запуска не накапливается в памяти.
   */
  async *records(only = ''): AsyncGenerator<InTurnRecord> {
    if (only && !await receiptDirectory(this.dir)) {
      return;
    }

    const folders = only ? [only] : receiptFiles(this.dir, true);

    for await (const chatKey of folders) {
      if (!IN_TURN_SEGMENT_RE.test(chatKey)) {
        continue;
      }

      for await (const name of receiptFiles(path.join(this.dir, chatKey))) {
        const id = name.slice(0, -5);

        if (IN_TURN_ID_RE.test(id)) {
          const record = await this.read(chatKey, id);

          if (record) {
            yield record;
          }
        }
      }
    }
  }

  private expired(entry: InTurnRecord, cutoff: number) {
    return !isPendingDelivery(entry.state) && entry.savedToHistoryAt
      && (entry.updatedAt || entry.acceptedAt) < cutoff;
  }

  /**
   * После сбоя между записью файла и обновлением индекса эта же
   * квитанция будет проиндексирована при следующей сверке.
   */
  private async scan(initial: boolean) {
    const cutoff = this.now() - this.retentionMs;
    const add: ReceiptRef[] = [];

    if (initial) {
      await this.sync({ scan: 'start' });
    }

    for await (const entry of this.records()) {
      if (this.expired(entry, cutoff)) {
        await this.removeExpired(entry, cutoff);
      } else if (initial) {
        add.push(ref(entry));
        this.remember(entry);

        if (add.length === 128) {
          await this.sync({ scan: 'batch', add: add.splice(0) });
        }
      }
    }

    if (initial) {
      await this.sync({ scan: 'finish', add });
    }
  }

  /**
   * Повторная проверка не удаляет более свежую отметку доставки.
   * При отказе синхронизации файл остаётся доступен по паре ключей.
   */
  private async removeExpired(entry: InTurnRecord, cutoff: number) {
    const { chatKey, messageId } = entry;
    const key = this.keyOf(chatKey, messageId);

    await this.writes.run({ chatKey: key }, async () => {
      const current = await this.read(chatKey, messageId);

      if (current && this.expired(current, cutoff) && !this.live.has(current.runId)) {
        await this.sync({ remove: [ref(current)] });
        await fs.rm(this.fileOf(chatKey, messageId), { force: true });
        this.recent.delete(key);
      }
    });
  }

  prune() {
    this.pruning ??= this.scan(false).finally(() => {
      this.pruning = undefined;
    });

    return this.pruning;
  }

  async close() {
    await this.pruning;
    await this.writes.close();
  }
}
