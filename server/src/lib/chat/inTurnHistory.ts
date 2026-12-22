// Проекция разговора для следующего хода: единственный источник — лента writer.
//
// Раньше проекция склеивала окно (оно могло быть закрыто), durable-журналы уточнений
// и ответов и pending: лента писалась клиентом и отставала. Теперь сервер — автор
// ленты, и все принятые реплики, завершённые блоки и финалы уже лежат в chat-файле.
// Модуль остаётся как тонкий читатель: сообщения конкретного запуска (для канала
// уточнений и страниц восстановления) и история до текущего хода (для исполнителя).
//
// Неизменяемость: функция только читает; незавершённые блоки (complete:false) в
// проекцию для модели не попадают — они видим окну, но не становятся инструкцией.
import type { InTurnAssistantBlock } from '../../../../shared/chat/chatInTurnContracts.ts';

import type { ChatHistoryWriter } from './historyWriter.ts';
import type { StoredChat } from './historyStore.ts';

// Сообщение ленты в том виде, в каком его понимают маршруты и исполнитель.
export interface ProjectedMessage {
  role: string;
  text: string;
  [field: string]: unknown;
}

export class InTurnHistory {
  private readonly writer: ChatHistoryWriter;

  constructor({ writer }: {
    writer: ChatHistoryWriter;
  }) {
    this.writer = writer;
  }

  /**
   * Сообщения одного запуска в порядке ленты: уточнения, завершённые блоки, финал.
   * `includeIncomplete` добавляет брошенные черновики (окно восстанавливает показ);
   * для модели они молчат, как и прежде.
   */
  async runMessages(
    chatKey: string,
    runId: string,
    options: { includeIncomplete?: boolean } = {},
  ): Promise<ProjectedMessage[]> {
    const record = await this.writer.read(chatKey);

    return messagesOfRun(record, runId, options);
  }

  /**
   * Страница завершённого запуска читает опубликованные блоки с их исходным курсором.
   * Старым блокам без номера выделяем позиции после уточнений и нумерованных блоков.
   */
  async runBlocks(
    chatKey: string,
    runId: string,
    lastReceiptSequence: number,
  ): Promise<InTurnAssistantBlock[]> {
    const record = await this.writer.read(chatKey);
    const blocks = (record?.messages || []).filter((message) => message.role === 'assistant'
      && message.runId === runId && typeof message.assistantMessageId === 'string'
      && message.assistantMessageId !== '');
    let lastSequence = blocks.reduce((last, message) => Math.max(last, Number(message.sequence) || 0),
      lastReceiptSequence);

    return blocks.map((message) => ({
      chatKey,
      runId,
      assistantMessageId: String(message.assistantMessageId),
      text: String(message.text ?? ''),
      sequence: Number(message.sequence) || ++lastSequence,
      revision: Number(message.revision) || 1,
      complete: message.complete !== false,
      startedAt: Number(message.startedAt || message.at || 0),
      ...(typeof message.completedAt === 'number' ? { completedAt: message.completedAt } : {}),
      ...(message.truncated === true ? { truncated: true } : {}),
      ...(message.abandoned === true ? { abandoned: true } : {}),
    }));
  }

  /**
   * История до текущего хода: всё, что лента знает на момент приёма, без реплики
   * самого хода. Исполнитель получает её как контекст, повтор не дублирует prompt.
   */
  async historyBeforeTurn(chatKey: string, turnId: string | undefined, message: string) {
    const record = await this.writer.read(chatKey);
    const messages = (record?.messages || []) as ProjectedMessage[];
    const index = turnId
      ? messages.findIndex((entry) => entry.role === 'user' && entry.turnId === turnId)
      : -1;

    if (index >= 0) {
      return messages.slice(0, index);
    }

    const last = messages.at(-1);

    return last?.role === 'user' && last.text === message ? messages.slice(0, -1) : [...messages];
  }
}

/**
 * Срез ленты по запуску. Отдельная функция: её же читают страницы уточнений,
 * сверяя тот же порядок без повторного чтения файла.
 */
export function messagesOfRun(
  record: StoredChat | null | undefined,
  runId: string,
  options: { includeIncomplete?: boolean } = {},
): ProjectedMessage[] {
  return ((record?.messages || []) as ProjectedMessage[])
    .filter((message) => (message.runId === runId || message.parentTurnId === runId
      || (message.role === 'user' && message.kind === 'in-turn' && message.runId === runId))
      && (options.includeIncomplete === true || message.complete !== false));
}
