import { isDeepStrictEqual } from 'node:util';
import { IN_TURN_PAGE_LIMIT } from '../../../../shared/chat/chatInTurnContracts.ts';
import type { InTurnAssistantBlock } from '../../../../shared/chat/chatInTurnContracts.ts';

import type { HistoryPage } from './storage/contract.ts';
import type { ChatHistoryStore } from './historyStore.ts';
import type { ChatInTurnLedger, InTurnRecord } from './inTurnLedger.ts';
import type { ChatTurnLedger } from './turnLedger.ts';
import type { ChatHistoryWriter } from './historyWriter.ts';

export class InTurnHistory {
  private readonly writer: ChatHistoryWriter;
  private readonly store: ChatHistoryStore;
  private readonly ledger: ChatInTurnLedger;
  private readonly turns: ChatTurnLedger;
  private readonly warn: () => void;

  constructor(options: {
    writer: ChatHistoryWriter;
    store: ChatHistoryStore;
    ledger: ChatInTurnLedger;
    turns: ChatTurnLedger;
    warn: () => void;
  }) {
    this.writer = options.writer;
    this.store = options.store;
    this.ledger = options.ledger;
    this.turns = options.turns;
    this.warn = options.warn;
  }

  /**
   * Источник текста, вложений, порядка и родителя — исходная квитанция.
   * Даже при повторной доставке нельзя выбирать новый активный запуск.
   */
  async save(entry: InTurnRecord, duplicate: boolean) {
    if (entry.savedToHistoryAt) {
      return;
    }

    const { chatKey, runId, messageId, sequence, parentTurnId, attachments } = entry;

    if (!duplicate) {
      await this.writer.appendUser(chatKey, {
        role: 'user',
        turnId: parentTurnId || '',
        text: entry.text,
        sentAt: entry.sentAt || entry.acceptedAt,
        ...(attachments?.length ? { attachments } : {}),
        inTurn: {
          runId,
          messageId,
          sequence,
          acceptedAt: entry.acceptedAt,
        },
      }, entry.historyClearId || '');
    } else if (!await this.store.request('storedReceipt', entry)) {
      if (!await this.recover(entry)) {
        return;
      }
    }

    // Сбой отметки после commit не превращает доставку в отказ. Сам файл
    // останется до повторной сверки, его удаление по TTL пока запрещено.
    await this.ledger.markSavedToHistory(chatKey, messageId).catch(this.warn);
  }

  /**
   * Из старого журнала можно вернуть только доставленный текст доказанного
   * родителя. Отсутствие вопроса или другая эпоха ничего не добавят в чат.
   */
  private async recover(entry: InTurnRecord) {
    const { chatKey, parentTurnId, runId, historyClearId, attachments } = entry;

    if (!parentTurnId || !['forwarded', 'consumed'].includes(entry.state)) {
      return false;
    }

    const parent = await this.turns.lookup(parentTurnId);

    if (!parent || parent.chatKey !== chatKey || parent.runId !== runId
      || (historyClearId !== undefined && historyClearId !== (parent.historyClearId || ''))) {
      return false;
    }

    await this.writer.recover(chatKey, parentTurnId, runId, parent.historyClearId, [{
      role: 'user',
      kind: 'in-turn',
      text: entry.text,
      messageId: entry.messageId,
      parentTurnId,
      runId,
      sequence: entry.sequence,
      receipt: { acceptedAt: entry.acceptedAt },
      sentAt: entry.sentAt || entry.acceptedAt,
      serverCanonical: true,
      ...(attachments?.length ? { attachments } : {}),
    }]);

    return this.store.request('storedReceipt', entry);
  }

  /**
   * Включает квитанции уже завершённых запусков старой версии. Сверяем
   * по одной, не отправляя ничего в транспорт. Неподтверждённое оставляем.
   */
  async repair() {
    for await (const entry of this.ledger.records()) {
      await this.save(entry, true);
    }
  }

  /**
   * Время принятия сохраняется в новых репликах. Из журнала возвращаем
   * состояние с собственной ревизией и прежнее время старым сообщениям.
   * Файл мог исчезнуть по сроку или сменить владельца после снимка ленты.
   */
  async windowReceipts({ chat, receiptIndices }: HistoryPage) {
    const hints = [];

    for (const index of receiptIndices || []) {
      const row = chat.messages?.[index];

      if (!chat.id || !row || typeof row.messageId !== 'string') {
        continue;
      }

      const entry = await this.ledger.lookup(chat.id, row.messageId).catch(() => null);

      if (!entry || entry.runId !== row.runId || entry.sequence !== row.sequence
        || (entry.parentTurnId || '') !== (row.parentTurnId || row.turnId || '')
        || (entry.historyClearId !== undefined && entry.historyClearId !== (chat.historyClearId || ''))
        || entry.text !== row.text || !isDeepStrictEqual(entry.attachments || [], row.attachments || [])) {
        continue;
      }

      const { runId, messageId, sequence, acceptedAt, revision, state } = entry;

      hints.push({
        index,
        runId,
        messageId,
        sequence,
        acceptedAt,
        revision,
        state,
      });
    }

    return hints;
  }

  /**
   * Страница завершённого запуска читает опубликованные блоки с их исходным курсором.
   * Старым блокам без номера выделяем позиции после уточнений и нумерованных блоков.
   */
  async runBlocks(
    chatKey: string,
    runId: string,
    lastReceiptSequence: number,
    after: number,
    active: InTurnAssistantBlock[],
  ) {
    const { messages, last } = await this.writer.blockSlice(
      chatKey, runId, after, lastReceiptSequence, IN_TURN_PAGE_LIMIT + 1,
    );
    const combined = new Map(messages.map((block) => [block.assistantMessageId, block]));

    for (const block of active) {
      if (block.chatKey === chatKey && block.runId === runId && block.sequence > after) {
        combined.set(block.assistantMessageId, block);
      }
    }

    const blocks = [...combined.values()];

    return { blocks, last };
  }
}
