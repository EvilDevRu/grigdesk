import { Worker } from 'node:worker_threads';

import { helperCommand } from '../../runtimePaths.ts';
import { ChatHistoryError } from '../historyError.ts';
import type { HistoryCommands, HistoryOperation, HistoryPort, Response } from './contract.ts';
import { claimHistory, historyRoot } from './ownership.ts';

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

const MAX_PENDING = 512;

/**
 * Неизвестный результат нельзя выдавать за доказанный отказ COMMIT.
 * Вызывающий сверяет сообщение или квитанцию перед безопасным повтором.
 */
export function uncertainWrite() {
  return new ChatHistoryError('history_uncertain', 'Потеряно подтверждение записи истории.', {
    statusCode: 503,
  });
}

class Channel {
  readonly worker: Worker;
  readonly ready: Promise<string>;
  readonly pending = new Map<number, Pending>();
  private sequence = 0;
  stopped = false;

  constructor(root: string, migrate: boolean, expectedId?: string) {
    const script = helperCommand('chat-history-worker', []).args[0]!;

    this.worker = new Worker(script, {
      execArgv: [],
      workerData: {
        root,
        migrate,
        expectedId,
      },
    });
    this.ready = new Promise<unknown>((resolve, reject) => this.pending.set(0, { resolve, reject }))
      .then((id) => {
        if (typeof id !== 'string' || id.length !== 36) {
          throw uncertainWrite();
        }

        return id;
      });
    this.worker.on('message', (message: Response) => this.receive(message));
    // За error приходит exit. Не открываем следующий handle WAL, пока
    // предыдущий поток не закончил освобождение своего соединения.
    this.worker.once('error', () => {
      void this.worker.terminate();
    });
    this.worker.once('exit', () => this.failed());
  }

  /**
   * Поток удерживает процесс лишь до ответа на последний запрос. Тип
   * доменной ошибки восстанавливается для действующих HTTP-обработчиков.
   */
  private receive({ id, result, failure }: Response) {
    const pending = this.pending.get(id);

    if (!pending) {
      return;
    }

    this.pending.delete(id);

    if (failure) {
      if (id === 0) {
        this.stopped = true;
      }

      pending.reject(new ChatHistoryError(failure.code, failure.message, failure));
    } else {
      pending.resolve(result);
    }

    if (!this.pending.size) {
      this.worker.unref();
    }
  }

  /**
   * При выходе отклоняем всю очередь. Повторную доставку решает автор
   * конкретной операции, знакомый с её устойчивым идентификатором.
   */
  private failed() {
    this.stopped = true;

    for (const { reject } of this.pending.values()) {
      reject(uncertainWrite());
    }

    this.pending.clear();
  }

  /**
   * Очередь ограничена до копирования данных в MessagePort. Отказ
   * при переполнении однозначен, команда ещё не передана исполнителю.
   */
  async send<K extends HistoryOperation>(op: K, input: HistoryCommands[K][0]) {
    await this.ready;

    if (this.stopped) {
      throw uncertainWrite();
    }
    if (op !== 'close' && this.pending.size >= MAX_PENDING) {
      throw new ChatHistoryError('history_busy', 'Очередь истории заполнена.', { statusCode: 503 });
    }

    const id = ++this.sequence;
    const result = new Promise<HistoryCommands[K][1]>((resolve, reject) => {
      this.pending.set(id, { resolve: (value) => resolve(value as HistoryCommands[K][1]), reject });
    });

    this.worker.ref();

    try {
      this.worker.postMessage({
        id,
        op,
        input,
      });
    } catch (error) {
      this.pending.delete(id);

      if (!this.pending.size) {
        this.worker.unref();
      }

      throw error;
    }

    return result;
  }

  /**
   * Команда закрытия следует за всеми посланными запросами. Владелец
   * отпустит папку только после завершения worker и закрытия его дескрипторов.
   */
  async close() {
    try {
      if (!this.stopped) {
        await this.send('close', undefined);
      }
    } finally {
      await this.worker.terminate();
    }
  }
}

export class HistoryClient implements HistoryPort {
  readonly root: string;
  private channel: Channel;
  private databaseId = '';
  private release: () => void;
  private closing: Promise<void> | null = null;

  private constructor(root: string, release: () => void, migrate: boolean) {
    this.root = root;
    this.release = release;
    this.channel = new Channel(root, migrate);
  }

  /**
   * Эксклюзивное владение охватывает также журналы вне SQLite.
   * Пока схема не проверена, сервер не начинает восстановление ходов.
   */
  static async open(directory: string, migrate = false) {
    const root = await historyRoot(directory);
    const release = await claimHistory(root);
    let client: HistoryClient | undefined;

    try {
      client = new HistoryClient(root, release, migrate);
      client.databaseId = await client.channel.ready;

      return client;
    } catch (error) {
      await client?.channel.worker.terminate();
      release();

      throw error;
    }
  }

  /**
   * Перезапуск после обрыва допустим только с готовой базой, без
   * неявной миграции. Не пересылаем незавершённые операции сами.
   */
  async call<K extends HistoryOperation>(op: K, input: HistoryCommands[K][0]) {
    if (this.closing) {
      throw new ChatHistoryError('history_closed', 'Хранилище истории закрыто.');
    }

    if (this.channel.stopped) {
      this.channel = new Channel(this.root, false, this.databaseId);
    }

    return this.channel.send(op, input);
  }

  close() {
    this.closing ??= this.channel.close().finally(this.release);

    return this.closing;
  }
}
