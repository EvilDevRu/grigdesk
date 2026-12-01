// Durable журнал видимых ответов агента внутри запуска.
//
// Каждый законченный текстовый блок лежит отдельным файлом: он переживает F5, второе окно и
// падение сервера, а окно собирает ответ страницами, не зная заранее списка id. Потоковые
// дельты живут в памяти и попадают на диск только при завершении блока — иначе каждый токен
// превращался бы в запись файла.
import { promises as fs } from 'node:fs';
import path from 'node:path';

import {
  IN_TURN_BLOCK_TEXT_LIMIT,
  IN_TURN_ID_RE,
  IN_TURN_RETENTION_MS,
  IN_TURN_SEGMENT_RE,
  cutInTurnText,
} from '../../../../shared/chat/chatInTurnContracts.ts';
import type { InTurnAssistantBlock } from '../../../../shared/chat/chatInTurnContracts.ts';
import { syncDirectory } from '../../../../shared/node/files.ts';
import { writeDurableFile } from '../durableFile.ts';

export interface AssistantBlockRecord extends InTurnAssistantBlock {
  savedToHistoryAt?: number;
}

/**
 * Запись с диска проверяется целиком: битый файл не становится ответом и не может
 * подменить уже показанный блок при восстановлении.
 */
function isAssistantBlock(value: unknown): value is AssistantBlockRecord {
  const entry = value as Partial<AssistantBlockRecord> | null;

  return !!entry
    && typeof entry.runId === 'string'
    && IN_TURN_ID_RE.test(entry.runId)
    && typeof entry.chatKey === 'string'
    && IN_TURN_SEGMENT_RE.test(entry.chatKey)
    && typeof entry.assistantMessageId === 'string'
    && IN_TURN_ID_RE.test(entry.assistantMessageId)
    && Number.isSafeInteger(entry.sequence)
    && Number.isSafeInteger(entry.revision)
    && typeof entry.text === 'string'
    && typeof entry.complete === 'boolean'
    && (entry.abandoned === undefined || typeof entry.abandoned === 'boolean')
    && Number.isSafeInteger(entry.startedAt);
}

/** Блок больше не нужен окну и истории: перенесён в историю или брошен транспортом. */
function isSettledBlock(block: AssistantBlockRecord): boolean {
  return block.abandoned === true || (block.complete && !!block.savedToHistoryAt);
}

const INDEX_DIR = '.index-v1';
const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const SCAN_WORKERS = 12;

function isOpen(block: AssistantBlockRecord): boolean {
  return !block.complete && !block.abandoned;
}

/**
 * Пустой каталог допустим при первом запуске или после уборки.
 * Другие ошибки нельзя выдавать за отсутствие незавершённых блоков.
 */
async function entriesOf(directory: string) {
  try {
    return await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }

    throw error;
  }
}

export class ChatAssistantMessages {
  readonly dir: string;

  private readonly now: () => number;

  private readonly retentionMs: number;

  private readonly blocks = new Map<string, Map<string, AssistantBlockRecord>>();

  private readonly drafts = new Map<string, string>();

  private readonly writes = new Map<string, Promise<void>>();

  private readonly runReads = new Map<string, Promise<AssistantBlockRecord[]>>();

  private loading: Promise<void> | null = null;

  private lastCleanup = 0;

  constructor({
    dir,
    now = () => Date.now(),
    retentionMs = IN_TURN_RETENTION_MS,
  }: {
    dir: string;
    now?: () => number;
    retentionMs?: number;
  }) {
    this.dir = dir;
    this.now = now;
    this.retentionMs = retentionMs;
  }

  /**
   * Загружает открытые блоки до приёма новых ходов. При первом чтении старого формата
   * завершение сверки фиксируется только после записи всех найденных отметок.
   */
  load(): Promise<void> {
    this.loading ??= this.loadIndex().catch((error) => {
      this.loading = null;

      throw error;
    });

    return this.loading;
  }

  get(runId: string, assistantMessageId: string): AssistantBlockRecord | null {
    return this.blocks.get(runId)?.get(assistantMessageId) ?? null;
  }

  /** Блоки, которыми владеет текущий процесс, в порядке sequence. */
  byRun(runId: string): AssistantBlockRecord[] {
    const blocks = this.blocks.get(runId);

    return [...(blocks?.values() ?? [])].sort((left, right) => left.sequence - right.sequence);
  }

  /**
   * История читает только каталог нужного запуска. Одновременные запросы делят чтение,
   * а законченные записи прошлого процесса не остаются в памяти после выдачи.
   */
  async readRun(runId: string): Promise<AssistantBlockRecord[]> {
    if (!IN_TURN_ID_RE.test(runId)) {
      return [];
    }

    await this.load();

    let reading = this.runReads.get(runId);

    if (!reading) {
      reading = this.readRunFiles(runId).finally(() => {
        this.runReads.delete(runId);
      });
      this.runReads.set(runId, reading);
    }

    const records = new Map((await reading).map((block) => [block.assistantMessageId, block]));

    for (const block of this.blocks.get(runId)?.values() ?? []) {
      records.set(block.assistantMessageId, block);
    }

    const cutoff = this.now() - this.retentionMs;

    return [...records.values()].filter((block) => !this.expired(block, cutoff))
      .sort((left, right) => left.sequence - right.sequence);
  }

  /** Незавершённые блоки: их текст ещё копится в памяти и честно помечается `complete: false`. */
  live(runId: string): AssistantBlockRecord[] {
    return this.byRun(runId)
      .filter((block) => !block.complete && !block.abandoned)
      .map((block) => ({
        ...block,
        text: this.drafts.get(this.keyOf(runId, block.assistantMessageId)) || block.text,
      }));
  }

  /**
   * Начало видимого блока. Дубликат того же id не создаёт вторую запись: адаптер может
   * объявить блок и до, и после первого текста, а идентичность обязана остаться одной.
   */
  async begin(input: {
    runId: string;
    chatKey: string;
    assistantMessageId: string;
    sequence: number;
  }): Promise<AssistantBlockRecord> {
    return this.change(input.runId, input.assistantMessageId, (existing) => existing ?? {
      runId: input.runId,
      chatKey: input.chatKey,
      assistantMessageId: input.assistantMessageId,
      sequence: input.sequence,
      revision: 1,
      text: '',
      complete: false,
      startedAt: this.now(),
    });
  }

  /**
   * Накопление дельты в памяти. Возвращает текущий текст блока, чтобы адаптер мог
   * показать его живо, не дожидаясь завершения и не трогая диск на каждый токен.
   */
  appendDelta(runId: string, assistantMessageId: string, delta: string): string {
    const key = this.keyOf(runId, assistantMessageId);
    const block = this.get(runId, assistantMessageId);

    if (!block || block.complete || block.abandoned) {
      return block?.text || '';
    }

    const next = `${this.drafts.get(key) || ''}${String(delta ?? '')}`;

    this.drafts.set(key, next);

    return next;
  }

  /**
   * Замена накопленного текста блока: адаптер присылает уже собранный текст, а не дельту.
   * На диск это не пишется — durable становится только завершённый блок.
   */
  setDraft(runId: string, assistantMessageId: string, text: string): void {
    const key = this.keyOf(runId, assistantMessageId);
    const block = this.get(runId, assistantMessageId);

    if (!block || block.complete || block.abandoned) {
      return;
    }

    this.drafts.set(key, String(text ?? ''));
  }

  /**
   * Завершение блока: текст обрезается по пределу с видимой меткой, запись становится
   * durable до публикации события завершения. Итоговый текст можно передать явно —
   * тогда очистка служебных маркеров не теряет идентичность блока.
   */
  async complete(
    runId: string,
    assistantMessageId: string,
    options: { text?: string } = {},
  ): Promise<AssistantBlockRecord | null> {
    return this.change(runId, assistantMessageId, (block, draft) => {
      if (!block || block.complete) {
        return block;
      }

      const cut = cutInTurnText(options.text ?? draft, IN_TURN_BLOCK_TEXT_LIMIT);
      // Поздно завершённый брошенный черновик становится обычным полным блоком.
      const { abandoned: _abandoned, ...open } = block;

      return {
        ...open,
        text: cut.text,
        ...(cut.truncated ? { truncated: true } : {}),
        complete: true,
        revision: block.revision + 1,
        completedAt: this.now(),
      };
    });
  }

  /**
   * Снять незавершённый блок при обрыве или закрытии запуска: накопленный текст сохраняется
   * и остаётся видимым, но полным блок не объявляется — после обрыва это было бы неправдой.
   * Отметка `abandoned` говорит окну, что текст больше не пишется. Текст можно передать явно.
   */
  async abandon(
    runId: string,
    assistantMessageId: string,
    options: { text?: string } = {},
  ): Promise<AssistantBlockRecord | null> {
    return this.change(runId, assistantMessageId, (block, draft) => {
      if (!block || !isOpen(block)) {
        return block;
      }

      return {
        ...block,
        text: cutInTurnText(options.text ?? draft).text,
        revision: block.revision + 1,
        completedAt: this.now(),
        abandoned: true,
      };
    });
  }

  /**
   * Текст перенесён в историю: только после этой отметки завершённый блок можно убирать
   * по сроку хранения, иначе уборка съела бы единственную копию ответа.
   */
  async markSavedToHistory(runId: string, assistantMessageId: string): Promise<void> {
    await this.change(runId, assistantMessageId, (block) => (
      block ? { ...block, savedToHistoryAt: this.now() } : null
    ));
  }

  /**
   * Уборка работает после готовности сервера и не чаще одного раза в сутки.
   * Перезапуск сохраняет время предыдущего полного прохода.
   */
  async pruneIfDue(): Promise<void> {
    await this.load();

    if (this.now() - this.lastCleanup >= CLEANUP_INTERVAL_MS) {
      await this.prune();
    }
  }

  /**
   * Возраст проверяется под очередью записи блока. Незавершённый или ещё не перенесённый
   * ответ остаётся на диске даже после истечения срока.
   */
  async prune(): Promise<void> {
    await this.load();

    const cutoff = this.now() - this.retentionMs;

    await this.walk(async (runId, id) => {
      await this.chain(this.keyOf(runId, id), async () => {
        const block = this.get(runId, id) ?? await this.readBlock(runId, id);

        if (block && this.expired(block, cutoff)) {
          await fs.rm(this.fileOf(runId, id), { force: true });

          const run = this.blocks.get(runId);

          run?.delete(id);

          if (!run?.size) {
            this.blocks.delete(runId);
          }
        }
      });
    });
    await this.checkpointCleanup();
  }

  /**
   * Восстановление после падения: незавершённые блоки мёртвых запусков уже никто не допишет.
   * Текст берётся с диска — черновик в памяти погиб вместе с прошлым процессом. Блок не
   * объявляется полным, а отметка обрыва даёт ему общий срок хранения. Повтор ничего не меняет.
   */
  async sweepDeadRuns(activeRunIds: ReadonlySet<string>): Promise<AssistantBlockRecord[]> {
    await this.load();

    const touched: AssistantBlockRecord[] = [];

    for (const [runId, blocks] of this.blocks) {
      if (activeRunIds.has(runId)) {
        continue;
      }

      for (const block of blocks.values()) {
        if (!isOpen(block)) {
          continue;
        }

        const abandoned = await this.abandon(runId, block.assistantMessageId, { text: block.text });

        if (abandoned) {
          touched.push(abandoned);
        }
      }
    }

    return touched;
  }

  private keyOf(runId: string, assistantMessageId: string): string {
    return `${runId}\u0000${assistantMessageId}`;
  }

  private assertSegments(runId: string, assistantMessageId: string): void {
    if (!IN_TURN_ID_RE.test(runId) || !IN_TURN_ID_RE.test(assistantMessageId)) {
      throw new Error('in_turn_bad_storage_segment');
    }
  }

  private fileOf(runId: string, assistantMessageId: string): string {
    return path.join(this.dir, runId, `${assistantMessageId}.json`);
  }

  private markerOf(runId: string, assistantMessageId: string): string {
    return path.join(this.dir, INDEX_DIR, `${runId}.${assistantMessageId}`);
  }

  private expired(block: AssistantBlockRecord, cutoff: number): boolean {
    return isSettledBlock(block) && (block.completedAt || block.startedAt) < cutoff;
  }

  /**
   * Индекс записывается раньше открытого блока и освобождается только после durable записи
   * закрытого. Падение в любой промежуточный момент оставляет максимум лишнюю отметку.
   */
  private async persist(block: AssistantBlockRecord): Promise<void> {
    const marker = this.markerOf(block.runId, block.assistantMessageId);
    const file = this.fileOf(block.runId, block.assistantMessageId);

    if (isOpen(block)) {
      await writeDurableFile(marker, '');
    }

    await writeDurableFile(file, JSON.stringify(block));

    // Даже если mkdir уже выиграла параллельная запись другого блока, связь
    // каталога запуска должна пережить подтверждение любой из двух записей.
    if (process.platform !== 'win32') {
      await syncDirectory(this.dir);
    }
    if (!isOpen(block)) {
      await fs.rm(marker, { force: true }).catch(() => {});
    }
  }

  /**
   * Изменения одного id читают предыдущий подтверждённый исход под общей очередью.
   * Диск получает только новую версию, а ошибка оставляет возможность повторить запись.
   */
  private async change<Result extends AssistantBlockRecord | null>(
    runId: string,
    id: string,
    update: (block: AssistantBlockRecord | null, draft: string) => Result,
  ): Promise<Result> {
    this.assertSegments(runId, id);
    await this.load();

    const key = this.keyOf(runId, id);

    return this.chain(key, async () => {
      const previous = this.get(runId, id) ?? await this.readBlock(runId, id);
      const block = update(previous, this.drafts.get(key) ?? '');

      if (block && block !== previous) {
        await this.persist(block);
      }
      if (block) {
        this.remember(block);

        if (!isOpen(block)) {
          this.drafts.delete(key);
        }
      }

      return block;
    });
  }

  private remember(block: AssistantBlockRecord): void {
    const run = this.blocks.get(block.runId) ?? new Map<string, AssistantBlockRecord>();

    run.set(block.assistantMessageId, block);
    this.blocks.set(block.runId, run);
  }

  /**
   * Очередь операций с файлом одного блока: следующая ждёт предыдущую, даже упавшую,
   * поэтому поздняя запись не может лечь поверх более новой. Хвост снимается сам.
   */
  private chain<Result>(key: string, job: () => Promise<Result>): Promise<Result> {
    const previous = this.writes.get(key) || Promise.resolve();
    const next = previous.then(job, job);
    const tail = next.then(() => {}, () => {});

    this.writes.set(key, tail);
    void tail.then(() => {
      if (this.writes.get(key) === tail) {
        this.writes.delete(key);
      }
    });

    return next;
  }

  /**
   * Сверка старого формата читает каждый блок один раз и помечает только открытые.
   * При готовом индексе достаточно прочитать отмеченные файлы и удалить ложные отметки.
   */
  private async loadIndex(): Promise<void> {
    const index = path.join(this.dir, INDEX_DIR);
    const entries = await entriesOf(index);
    const ready = entries.find((entry) => entry.name === 'ready' && entry.isFile());

    if (!ready) {
      const cutoff = this.now() - this.retentionMs;

      await this.walk(async (runId, id) => {
        const block = await this.readBlock(runId, id);

        if (block && isOpen(block)) {
          await writeDurableFile(this.markerOf(runId, id), '');
          this.remember(block);
        } else if (block && this.expired(block, cutoff)) {
          await fs.rm(this.fileOf(runId, id), { force: true });
        }
      });
      await this.checkpointCleanup();

      return;
    }

    this.lastCleanup = (await fs.stat(path.join(index, 'ready'))).mtimeMs;

    for (const { name } of entries) {
      const [runId = '', id = '', extra] = name.split('.');

      if (extra !== undefined || !IN_TURN_ID_RE.test(runId) || !IN_TURN_ID_RE.test(id)) {
        continue;
      }

      const block = await this.readBlock(runId, id);

      if (block && isOpen(block)) {
        this.remember(block);
      } else {
        await fs.rm(this.markerOf(runId, id), { force: true }).catch(() => {});
      }
    }
  }

  /**
   * Публикует итог обхода атомарно после всех отметок. Потеря индекса оставляет исходные
   * файлы на месте и приводит к повторной сверке при следующем запуске.
   */
  private async checkpointCleanup(): Promise<void> {
    await writeDurableFile(path.join(this.dir, INDEX_DIR, 'ready'), '');

    if (process.platform !== 'win32') {
      await syncDirectory(this.dir);
    }

    this.lastCleanup = this.now();
  }

  /**
   * Полный обход нужен при миграции и периодической уборке. Работники ограничивают
   * одновременный I/O и не собирают тексты всего журнала в один снимок.
   */
  private async walk(visit: (runId: string, id: string) => Promise<void>): Promise<void> {
    const entries = await entriesOf(this.dir);
    const runs = entries.filter((entry) => entry.isDirectory() && IN_TURN_ID_RE.test(entry.name));
    let next = 0;

    const results = await Promise.allSettled(Array.from({ length: SCAN_WORKERS }, async () => {
      while (next < runs.length) {
        const runId = runs[next++]!.name;

        for (const id of await this.blockIds(runId)) {
          await visit(runId, id);
        }

      }
    }));
    const failed = results.find((result) => result.status === 'rejected');

    if (failed) {
      throw failed.reason;
    }
  }

  /**
   * Имя файла определяет id блока. В обход не входят временные файлы, ссылки и
   * соседние служебные каталоги.
   */
  private async blockIds(runId: string): Promise<string[]> {
    const entries = await entriesOf(path.join(this.dir, runId));

    return entries.flatMap((file) => {
      const id = path.basename(file.name, '.json');

      return file.isFile() && file.name.endsWith('.json') && IN_TURN_ID_RE.test(id) ? [id] : [];
    });
  }

  /**
   * Считывает один запуск по его физическим именам. Разбитые JSON пропускаются,
   * как при первоначальном проходе старого формата.
   */
  private async readRunFiles(runId: string): Promise<AssistantBlockRecord[]> {
    const blocks: AssistantBlockRecord[] = [];

    for (const id of await this.blockIds(runId)) {
      const block = await this.readBlock(runId, id);

      if (block) {
        blocks.push(block);
      }
    }

    return blocks;
  }

  /**
   * Только корректная запись с совпадающими идентификаторами участвует в восстановлении.
   * Ошибка файловой системы оставляет повтору индекс и исходную отметку.
   */
  private async readBlock(runId: string, id: string): Promise<AssistantBlockRecord | null> {
    try {
      const block: unknown = JSON.parse(await fs.readFile(this.fileOf(runId, id), 'utf8'));

      return isAssistantBlock(block) && block.runId === runId && block.assistantMessageId === id
        ? block : null;
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }

      throw error;
    }
  }
}
