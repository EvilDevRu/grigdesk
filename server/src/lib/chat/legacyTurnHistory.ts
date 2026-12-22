import { promises as fs } from 'node:fs';
import path from 'node:path';

import { IN_TURN_ID_RE } from '../../../../shared/chat/chatInTurnContracts.ts';
import { turnJournalMessageKey } from '../../../../shared/chat/chatMessageIdentity.ts';
import type { ChatMessage, StoredChat } from './historyStore.ts';
import type { ChatHistoryWriter } from './historyWriter.ts';
import type { ChatInTurnLedger } from './inTurnLedger.ts';
import type { TurnEntry } from './turnLedger.ts';

/**
 * В прежнем формате законченные блоки могли существовать только в журнале запуска.
 * Читаем исключительно каталог подтверждённого запуска, без индексов и черновиков.
 */
async function readBlocks(root: string, entry: TurnEntry, runId: string) {
  const dir = path.join(root, 'in-turn-assistant', runId);
  const files = await fs.readdir(dir, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') {
      return [];
    }

    throw error;
  });
  const messages: ChatMessage[] = [];
  let invalid = 0;

  for (const file of files) {
    const id = file.name.slice(0, -5);

    if (!file.isFile() || !file.name.endsWith('.json') || !IN_TURN_ID_RE.test(id)) {
      continue;
    }

    const raw = await fs.readFile(path.join(dir, file.name), 'utf8');
    let block;

    try {
      block = JSON.parse(raw);
    } catch {
      invalid += 1;
      continue;
    }

    if (block?.runId !== runId || block.chatKey !== entry.chatKey || block.assistantMessageId !== id
      || (block.parentTurnId && block.parentTurnId !== entry.turnId)) {
      invalid += 1;
      continue;
    }
    if (block.complete !== true || block.abandoned
      || !Number.isSafeInteger(block.sequence) || typeof block.text !== 'string' || !block.text.trim()) {
      continue;
    }

    messages.push({
      role: 'assistant',
      kind: 'assistant-block',
      runId,
      parentTurnId: entry.turnId,
      assistantMessageId: id,
      text: block.text,
      sequence: block.sequence,
      revision: block.revision,
      startedAt: block.startedAt,
      completedAt: block.completedAt,
      serverCanonical: true,
    });
  }

  return { rows: messages, invalid };
}

/**
 * Старая очистка меняла эпоху мобильной истории. При несовпадении разрешена только
 * запись, для которой в текущей ленте сохранился исходный вопрос с точным id.
 */
export function clearedBeforeUpgrade(chat: StoredChat, entry: TurnEntry): boolean {
  return !chat.historyClearId && Number(chat.mobileHistoryEpoch || 0) > 0
    && Number(chat.mobileHistoryEpoch) !== entry.mobileHistoryEpoch
    && !chat.messages?.some((m) => m.role === 'user' && m.kind !== 'in-turn' && m.turnId === entry.turnId);
}

/**
 * Не меняем уже записанные сообщения и поля сессии. Новые строки вставляем по
 * sequence до финала своего хода, даже если на диске есть начало следующего.
 */
function insertMissing(chat: StoredChat, entry: TurnEntry, runId: string, rows: ChatMessage[]) {
  const messages = [...(chat.messages || [])];
  const known = new Set(messages.map(turnJournalMessageKey));
  const question = messages.findIndex((m) => m.role === 'user' && m.kind !== 'in-turn'
    && m.turnId === entry.turnId);

  if (question < 0 || chat.historyClearId !== entry.historyClearId) {
    return null;
  }

  let cursor = question + 1;

  for (const row of rows.sort((a, b) => Number(a.sequence) - Number(b.sequence))) {
    const key = turnJournalMessageKey(row);

    if (!key || known.has(key)) {
      continue;
    }

    while (cursor < messages.length) {
      const current = messages[cursor]!;

      if (current.runId !== runId || !['in-turn', 'assistant-block'].includes(String(current.kind))
        || Number(current.sequence) > Number(row.sequence)) {
        break;
      }

      cursor += 1;
    }

    messages.splice(cursor, 0, row);
    known.add(key);
    cursor += 1;
  }

  return messages.length === chat.messages?.length ? null : { messages };
}

/**
 * Восстановление не отправляет ввод повторно. Неподтверждённое уточнение нельзя
 * добавлять в контекст модели. Завершённый ход и обрыв используют одну сверку.
 */
export async function recoverTurnHistory(
  root: string,
  writer: ChatHistoryWriter,
  ledger: ChatInTurnLedger,
  entry: TurnEntry,
): Promise<number> {
  const { chatKey, runId } = entry;

  if (!runId || !IN_TURN_ID_RE.test(runId)) {
    return 0;
  }

  const { rows, invalid } = await readBlocks(root, entry, runId);

  for (const receipt of ledger.byRun(runId)) {
    if (receipt.chatKey !== chatKey || receipt.parentTurnId !== entry.turnId
      || !['forwarded', 'consumed'].includes(receipt.state)) {
      continue;
    }

    rows.push({
      role: 'user',
      kind: 'in-turn',
      text: receipt.text,
      messageId: receipt.messageId,
      parentTurnId: entry.turnId,
      runId,
      sequence: receipt.sequence,
      sentAt: receipt.acceptedAt,
      serverCanonical: true,
      ...(receipt.attachments?.length ? { attachments: receipt.attachments } : {}),
    });
  }

  if (rows.length) {
    await writer.mutateChat(chatKey, (chat, exists) => (
      exists ? insertMissing(chat, entry, runId, rows) : null
    ), { keepOrder: true });
  }

  return invalid;
}
