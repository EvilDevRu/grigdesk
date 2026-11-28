import { promises as fs } from 'node:fs';
import path from 'node:path';

import { IN_TURN_SEGMENT_RE } from '../../../../shared/chat/chatInTurnContracts.ts';
import { recordOrEmpty } from '../../../../shared/lib/objects.ts';
import { writeDurableFile } from '../durableFile.ts';

const WAKE_MS = 1000;
const RETRY_MS = 30_000;

export interface ScheduleOwner {
  provider: string;
  sessionId: string;
  nextAt: number;
}

export interface ExecutorScheduleRun {
  dispatchSessionId?: string;
  validate?: () => Promise<void>;
  beforePrompt?: (sessionId: string) => Promise<void>;
  onNext: (sessionId: string, nextAt: number | null) => Promise<void>;
}

/**
 * Хост хранит только срок следующей проверки и привязку чата.
 * Правила, текст поручения и история доставок остаются в Harness.
 */
export class ChatScheduledTurns {
  private readonly rows = new Map<string, ScheduleOwner>();
  private readonly active = new Set<string>();
  private readonly retryAfter = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private closed = false;
  private readonly directory: string;
  private readonly deliver: (chatKey: string, owner: ScheduleOwner) => Promise<void>;
  private readonly report: (error: unknown) => void;

  constructor(
    directory: string,
    deliver: (chatKey: string, owner: ScheduleOwner) => Promise<void>,
    report: (error: unknown) => void,
  ) {
    this.directory = directory;
    this.deliver = deliver;
    this.report = report;
  }

  /**
   * После рестарта загружает приватный индекс. Повреждённая запись не может
   * выбрать каталог или сессию и не мешает восстановлению других чатов.
   */
  async start(): Promise<void> {
    const files = await fs.readdir(this.directory).catch((error) => {
      if (error.code !== 'ENOENT') {
        throw error;
      }

      return [];
    });

    for (const file of files) {
      const chatKey = file.slice(0, -5);

      if (!file.endsWith('.json') || !IN_TURN_SEGMENT_RE.test(chatKey)) {
        continue;
      }

      try {
        const row = recordOrEmpty(JSON.parse(await fs.readFile(path.join(this.directory, file), 'utf8')));

        if (typeof row.provider === 'string' && typeof row.sessionId === 'string'
          && typeof row.nextAt === 'number' && Number.isSafeInteger(row.nextAt) && row.nextAt >= 0) {
          this.rows.set(chatKey, {
            provider: row.provider,
            sessionId: row.sessionId,
            nextAt: row.nextAt,
          });
        }
      } catch (error) {
        this.report(error);
      }
    }

    if (!this.closed) {
      this.timer = setInterval(() => this.tick(), WAKE_MS);
      this.timer.unref();
    }
  }

  /**
   * Нулевой срок помечает запуск, который мог изменить расписание до аварии.
   * Перед изменением индекса владелец держит обычную блокировку хода чата.
   */
  async save(chatKey: string, provider: string, sessionId: string, nextAt: number | null): Promise<void> {
    if (!IN_TURN_SEGMENT_RE.test(chatKey)) {
      throw new Error('Некорректный идентификатор чата расписания.');
    }

    const file = path.join(this.directory, `${chatKey}.json`);

    if (nextAt === null) {
      await fs.rm(file, { force: true });
      this.rows.delete(chatKey);
    } else {
      const row = {
        provider,
        sessionId,
        nextAt,
      };

      await writeDurableFile(file, JSON.stringify(row));
      this.rows.set(chatKey, row);
    }

    this.retryAfter.delete(chatKey);
  }

  isCurrent(chatKey: string, owner: ScheduleOwner): boolean {
    return this.rows.get(chatKey) === owner;
  }

  /**
   * После начала слива сервер не открывает новые ходы расписания.
   * Уже начатые ходы останавливает общий реестр запусков чата.
   */
  close(): void {
    this.closed = true;
    clearInterval(this.timer);
  }

  /**
   * Запускает проверку отдельно для каждого просроченного чата.
   * Неизменившаяся запись ждёт перед повторной проверкой недоступной сессии.
   */
  private tick(): void {
    const now = Date.now();

    for (const [chatKey, owner] of this.rows) {
      if (owner.nextAt > now || this.active.has(chatKey) || (this.retryAfter.get(chatKey) ?? 0) > now) {
        continue;
      }

      this.active.add(chatKey);
      void this.deliver(chatKey, owner).catch(this.report).finally(() => {
        this.active.delete(chatKey);

        if (this.rows.get(chatKey) === owner) {
          this.retryAfter.set(chatKey, Date.now() + RETRY_MS);
        }
      });
    }
  }
}
