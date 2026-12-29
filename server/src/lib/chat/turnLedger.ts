// Идентификатор принятого хода переживает перезапуск. Текст вопроса
// хранится в резерве только до подтверждения сообщения в основной ленте.
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { writeDurableFile } from '../durableFile.ts';
import { assertFreeReceipt, readReceipt, receiptDirectory, receiptFiles } from './receiptFiles.ts';
import type { AdmissionState } from './storage/admissions.ts';
import { ChatHistoryError } from './historyError.ts';
import { ChatTurnLocks } from './turnLocks.ts';
import type { InTurnAttachment } from '../../../../shared/chat/chatInTurnContracts.ts';
import type { ModelRef } from './modelRef.ts';
import type { ResolvedWorkdir } from './workdir.ts';
import type { ChatModeSelection } from '../../../../shared/chat/chatPermissionModes.ts';

export type TurnState = 'queued' | 'running' | 'done';

export interface TurnEntry {
  turnId: string;
  chatKey: string;
  state: TurnState;
  acceptedAt: number;
  startedAt?: number;
  // Сохраняется при переходе в running. В старых журналах и у очереди автора нет.
  modelRef?: ModelRef;
  finishedAt?: number;
  // Чем кончился ход: reply, stopped, error, refused или interrupted.
  outcome?: string;
  // Вопрос человека: итог после падения сервера обязан нести его, как обычный pending.
  reservation?: true;
  attachments?: InTurnAttachment[];
  userText?: string;
  historyClearId?: string;
  mobileHistoryEpoch?: number;
  userSentAt?: number;
  hadAttachments?: boolean;
  workspace?: ResolvedWorkdir;
  permissionMode?: string;
  modeSelection?: ChatModeSelection;
  runId?: string;
}

export const TURN_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;

// Сколько помнить законченный ход. Повтор после потерянного подтверждения приходит
// за секунды или минуты; неделя закрывает и уснувший ноутбук с открытой вкладкой.
const DEFAULT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
// Уборка по ходу работы, чтобы долгий аптайм не копил память без рестарта.
const PRUNE_EVERY_PUTS = 200;
const TURN_STATES = new Set<string>(['queued', 'running', 'done']);

/**
 * Проверяем ключи и формат резерва до сверки владения. Даже при
 * отсутствии вопроса повреждённое подтверждение нельзя удалять автоматически.
 */
export function isTurnEntry(value: unknown): value is TurnEntry {
  const entry = value as Partial<TurnEntry> | null;

  return !!entry
    && typeof entry.turnId === 'string'
    && TURN_ID_RE.test(entry.turnId)
    && typeof entry.chatKey === 'string'
    && !!entry.chatKey
    && (entry.reservation === undefined || (entry.reservation === true && entry.state === 'queued'
      && typeof entry.userText === 'string' && Number.isSafeInteger(entry.userSentAt)
      && (entry.historyClearId === undefined || typeof entry.historyClearId === 'string')
      && (entry.attachments === undefined || Array.isArray(entry.attachments))))
    && TURN_STATES.has(String(entry.state))
    && Number.isSafeInteger(entry.acceptedAt);
}

type Check = (entry: TurnEntry) => Promise<AdmissionState>;

const RECENT_LIMIT = 1024;

/**
 * Список активных запросов и последние статусы не удерживают копий
 * вопроса или рабочих папок. При восстановлении старого вопроса читаем его файл.
 */
function status(entry: TurnEntry) {
  const { reservation, userText, attachments, workspace, modeSelection, permissionMode, ...small } = entry;

  return small;
}

export class ChatTurnLedger {
  readonly dir: string;

  private readonly now: () => number;

  private readonly retentionMs: number;

  private readonly active = new Map<string, TurnEntry>();
  private readonly recent = new Map<string, TurnEntry>();
  private readonly checks?: Check;
  private readonly retain?: (id: string) => Promise<boolean>;
  private readonly writes = new ChatTurnLocks();
  private loading: Promise<TurnEntry[]> | null = null;
  private putsSincePrune = 0;
  private pruning?: Promise<void>;

  constructor({
    dir,
    now = () => Date.now(),
    retentionMs = DEFAULT_RETENTION_MS,
    checks,
    retain,
  }: {
    dir: string;
    now?: () => number;
    retentionMs?: number;
    checks?: Check;
    retain?: (id: string) => Promise<boolean>;
  }) {
    this.dir = dir;
    this.now = now;
    this.retentionMs = retentionMs;
    this.checks = checks;
    this.retain = retain;
  }

  /**
   * Только первый проход отдаёт список для начальной сверки. Следующие
   * обращения не удерживают в Promise состав очереди на момент аварии.
   */
  load(): Promise<TurnEntry[]> {
    this.loading ??= this.readAll().then((pending) => {
      this.loading = Promise.resolve([]);

      return pending;
    });

    return this.loading;
  }

  get(turnId: string): TurnEntry | null {
    return this.active.get(turnId) || this.recent.get(turnId) || null;
  }

  /**
   * Адресный доступ к редкому старому ходу не раздувает кэш. Во время
   * приёма только память выдаёт опубликованное состояние, файл ещё резерв.
   */
  async lookup(turnId: string): Promise<TurnEntry | null> {
    return this.writes.run({ chatKey: turnId }, async () => this.get(turnId) || await this.read(turnId));
  }

  /**
   * Читаем один старый вопрос при восстановлении. Файл неверного владельца
   * не даёт права запускать, подменять и завершать чужой ход.
   */
  async read(id: string) {
    if (!TURN_ID_RE.test(id) || !await receiptDirectory(this.dir)) {
      return null;
    }

    const record = await readReceipt(this.fileOf(id));

    return isTurnEntry(record) && record.turnId === id ? record : null;
  }

  /** Очередь состоит только из активных ходов и отсортирована по времени приёма. */
  queued(chatKey = ''): TurnEntry[] {
    return [...this.active.values()]
      .filter((entry) => entry.state === 'queued' && (!chatKey || entry.chatKey === chatKey))
      .sort((left, right) => left.acceptedAt - right.acceptedAt);
  }

  /**
   * Отсутствие вопроса в том же поколении разрешает повтор приёма.
   * При конфликте или отказе чтения оставляем файл до выяснения судьбы записи.
   */
  async reconcile(entry: TurnEntry): Promise<TurnEntry | null> {
    if (!entry.reservation || !this.checks) {
      return entry;
    }

    const result = await this.checks(entry);

    if (result === 'absent') {
      await fs.rm(this.fileOf(entry.turnId), { force: true });

      return null;
    }
    if (result === 'conflict') {
      throw new ChatHistoryError('turn_conflict', 'Вопрос не соответствует владельцу резерва.');
    }

    const next = status(entry);

    if (result === 'obsolete') {
      next.state = 'done';
      next.finishedAt = this.now();
      next.outcome = 'interrupted';
      await this.persist(entry.turnId, next);
    }

    this.publish(next);

    return next;
  }

  /**
   * Сначала долговечный резерв, затем сообщение в БД. При потере ответа
   * публикация возможна только после независимой сверки вопроса и владельца.
   */
  async put(entry: TurnEntry, appendUser?: () => Promise<unknown>): Promise<TurnEntry> {
    if (!isTurnEntry(entry)) {
      throw new Error('Недопустимый ключ записи журнала ходов.');
    }

    const saved: TurnEntry = appendUser ? { ...entry, reservation: true } : { ...entry };

    const accepted = await this.writes.run({ chatKey: entry.turnId }, async () => {
      await assertFreeReceipt(this.dir, this.fileOf(saved.turnId));
      await this.persist(saved.turnId, saved);

      try {
        await appendUser?.();
      } catch (error) {
        const confirmed = await this.reconcile(saved);

        if (!confirmed || confirmed.reservation || confirmed.state === 'done') {
          throw error;
        }

        return confirmed;
      }

      const next = status(saved);

      this.publish(next);

      return next;
    });

    if (++this.putsSincePrune >= PRUNE_EVERY_PUTS) {
      this.putsSincePrune = 0;
      void this.prune().catch(() => {});
    }

    return accepted;
  }

  /**
   * Линеаризуем чтение и запись одного turnId. После принятого результата
   * поздняя запись running не вправе откатить терминальное состояние.
   */
  async update(turnId: string, patch: Partial<TurnEntry>): Promise<TurnEntry | null> {
    return this.writes.run({ chatKey: turnId }, async () => {
      const current = this.get(turnId) || await this.read(turnId);

      if (!current || (current.state === 'done' && patch.state !== 'done')) {
        return current;
      }

      const next = status({
        ...current,
        ...patch,
        turnId,
        chatKey: current.chatKey,
      });

      try {
        // До подтверждения результата хранится выбранная сервером папка.
        // Кэш статусов и завершённый ход эту копию не удерживают.
        const durable = next.state === 'running' && patch.workspace
          ? { ...next, workspace: patch.workspace } : next;

        await this.persist(turnId, durable);
      } finally {
        // Финал уже принят базой. Даже если журнал не обновился, не затираем
        // этот результат сообщением об аварии. При старте пройдёт сверка.
        if (next.state === 'done') {
          this.publish(next);
        }
      }

      if (next.state !== 'done') {
        this.publish(next);
      }

      return next;
    });
  }

  /**
   * Готовые ходы ограничены по количеству и не конкурируют с активными.
   * Более старый статус остаётся доступен адресно по id в пределах TTL.
   */
  private publish(entry: TurnEntry) {
    const { turnId } = entry;

    if (entry.state !== 'done') {
      this.active.set(turnId, entry);

      return;
    }

    this.active.delete(turnId);
    this.recent.set(turnId, entry);

    if (this.recent.size > RECENT_LIMIT) {
      this.recent.delete(this.recent.keys().next().value!);
    }
  }

  private fileOf(turnId: string): string {
    return path.join(this.dir, turnId + '.json');
  }

  private persist(turnId: string, entry: TurnEntry) {
    return writeDurableFile(this.fileOf(turnId), JSON.stringify(entry));
  }

  private expired(entry: TurnEntry, cutoff: number) {
    return entry.state === 'done' && (entry.finishedAt || entry.acceptedAt) < cutoff;
  }

  /**
   * Старый процесс мог оставить результат дольше недели. Сначала
   * резервируем его журнал, затем сверяем ещё незавершённые вопросы.
   */
  private async readAll() {
    const cutoff = this.now() - this.retentionMs;
    const pending: TurnEntry[] = [];

    for await (const file of receiptFiles(this.dir)) {
      const id = file.slice(0, -5);
      const entry = await this.read(id);

      if (!entry) {
        continue;
      }
      if (this.expired(entry, cutoff) && !await this.retain?.(id)) {
        await fs.rm(this.fileOf(id), { force: true });
        continue;
      }

      const verified = await this.reconcile(entry);

      if (verified) {
        const item = status(verified);

        this.publish(item);

        if (item.state !== 'done') {
          pending.push(item);
        }
      }
    }

    return pending.sort((left, right) => left.acceptedAt - right.acceptedAt);
  }

  /**
   * Уборка никогда не работает параллельно с другим проходом.
   * Закрытие хранилища дожидается уже начатого обхода.
   */
  prune() {
    this.pruning ??= this.pruneFiles().finally(() => {
      this.pruning = undefined;
    });

    return this.pruning;
  }

  async close() {
    await this.pruning;
    await this.writes.close();
  }

  /**
   * Под блокировкой id ещё раз проверяем фактическую дату удаления.
   * Ходы без терминального состояния никогда не истекают автоматически.
   */
  private async pruneFiles() {
    const cutoff = this.now() - this.retentionMs;

    for await (const name of receiptFiles(this.dir)) {
      const id = name.slice(0, -5);

      await this.writes.run({ chatKey: id }, async () => {
        const current = await this.read(id);

        if (current && this.expired(current, cutoff) && !await this.retain?.(id)) {
          await fs.rm(this.fileOf(id), { force: true });
          this.recent.delete(id);
        }
      });
    }
  }
}
