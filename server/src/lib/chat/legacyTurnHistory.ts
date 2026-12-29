import path from 'node:path';

import { IN_TURN_ID_RE } from '../../../../shared/chat/chatInTurnContracts.ts';
import type { ChatMessage, StoredChat } from './historyStore.ts';
import type { ChatHistoryWriter } from './historyWriter.ts';
import type { ChatInTurnLedger } from './inTurnLedger.ts';
import { readReceipt, receiptDirectory, receiptFiles } from './receiptFiles.ts';
import type { ChatTurnLedger, TurnEntry } from './turnLedger.ts';
import type { TurnWorkspace } from './workdirMemory.ts';
import { isRecord } from '../../../../shared/lib/objects.ts';

const RECOVERY_ROWS = 64;
const RECOVERY_BYTES = 1024 * 1024;

/**
 * В прежнем формате законченные блоки могли существовать только в журнале запуска.
 * Читаем исключительно каталог подтверждённого запуска, без индексов и черновиков.
 */
async function* readBlocks(
  root: string, entry: TurnEntry, runId: string,
): AsyncGenerator<ChatMessage | null> {
  const parent = path.join(root, 'in-turn-assistant');
  const dir = path.join(parent, runId);

  if (!await receiptDirectory(parent)) {
    return;
  }

  for await (const name of receiptFiles(dir)) {
    const id = name.slice(0, -5);

    if (!IN_TURN_ID_RE.test(id)) {
      continue;
    }

    const block = await readReceipt(path.join(dir, name));

    if (!isRecord(block) || block.runId !== runId || block.chatKey !== entry.chatKey
      || block.assistantMessageId !== id || (block.parentTurnId && block.parentTurnId !== entry.turnId)) {
      yield null;
      continue;
    }
    if (block.complete !== true || block.abandoned
      || !Number.isSafeInteger(block.sequence) || typeof block.text !== 'string' || !block.text.trim()) {
      continue;
    }

    yield {
      role: 'assistant',
      kind: 'assistant-block',
      runId,
      parentTurnId: entry.turnId,
      assistantMessageId: id,
      text: block.text,
      sequence: Number(block.sequence),
      revision: block.revision,
      startedAt: block.startedAt,
      completedAt: block.completedAt,
      serverCanonical: true,
    };
  }
}

/**
 * Пути предоставляет только квитанция принявшего ход сервера. Резервный
 * ответ ссылается на прежнюю сессию и уже подтверждённый ключ папки.
 */
export async function restoredWorkspace(
  ledger: ChatTurnLedger, entry: TurnEntry, result: Record<string, unknown>,
): Promise<TurnWorkspace | undefined> {
  const marker = result.historyCompletion;

  if (!isRecord(marker) || typeof marker.previousRunId !== 'string'
    || !entry.runId || entry.runId !== result.runId) {
    return;
  }

  const source = await ledger.read(entry.turnId);
  const workspace = source?.workspace;

  if (!workspace?.workspaceKey || source?.chatKey !== entry.chatKey
    || source.runId !== entry.runId || workspace.workspaceKey !== marker.workspaceKey) {
    return;
  }

  const summary = isRecord(result.compact) && result.compact.kind === 'summary';

  return {
    workspace,
    previousRunId: marker.previousRunId,
    consumeSeed: marker.consumeSeed === true,
    ...(summary ? { summarySeed: String((result.compact as { seed?: string }).seed || '') } : {}),
  };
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

  let rows: ChatMessage[] = [];
  let bytes = 0;
  let invalid = 0;

  /**
   * Очерёдность файлов не влияет на вставку в ленту. При обрыве
   * следующие порции продолжат сверку по исходным ключам сообщений.
   */
  const flush = async () => {
    if (rows.length) {
      await writer.recover(chatKey, entry.turnId, runId, entry.historyClearId, rows);
      rows = [];
      bytes = 0;
    }
  };

  /**
   * Даже множество блоков одного старого запуска не попадает в один RPC.
   * Единственное сообщение крупнее целевой порции передаётся отдельно.
   */
  const enqueue = async (message: ChatMessage) => {
    const size = Buffer.byteLength(JSON.stringify(message));

    if (rows.length >= RECOVERY_ROWS || bytes + size > RECOVERY_BYTES) {
      await flush();
    }

    rows.push(message);
    bytes += size;
  };

  for await (const block of readBlocks(root, entry, runId)) {
    if (block) {
      await enqueue(block);
    } else {
      invalid++;
    }
  }

  for await (const receipt of ledger.records(chatKey)) {
    if (receipt.runId !== runId || receipt.parentTurnId !== entry.turnId
      || (receipt.historyClearId !== undefined && receipt.historyClearId !== (entry.historyClearId || ''))
      || !['forwarded', 'consumed'].includes(receipt.state)) {
      continue;
    }

    await enqueue({
      role: 'user',
      kind: 'in-turn',
      text: receipt.text,
      messageId: receipt.messageId,
      parentTurnId: entry.turnId,
      runId,
      sequence: receipt.sequence,
      sentAt: receipt.acceptedAt,
      receipt: { acceptedAt: receipt.acceptedAt },
      serverCanonical: true,
      ...(receipt.attachments?.length ? { attachments: receipt.attachments } : {}),
    });
  }

  await flush();

  return invalid;
}
