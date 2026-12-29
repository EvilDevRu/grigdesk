import { promises as fs } from 'node:fs';

import type { ChatMessage, StoredChat } from '../../../server/src/lib/chat/historyStore.ts';
import { HistoryDatabase } from '../../../server/src/lib/chat/storage/database.ts';
import type { MessageRow } from '../../../server/src/lib/chat/storage/payload.ts';
import { ChatHistoryStore } from '../../../server/src/lib/chat/historyStore.ts';
import { HistoryClient } from '../../../server/src/lib/chat/storage/client.ts';
import { storagePaths } from '../../../server/src/lib/chat/storage/paths.ts';
import { materialize } from '../../../server/src/lib/chat/storage/payload.ts';
import { snapshot } from '../../../server/src/lib/chat/storage/repository.ts';

/**
 * Проверки на синтетических данных читают только подтверждённое состояние
 * отдельным read-only соединением. Вызов завершается до новой записи.
 */
export function inspectHistory<T>(root: string, check: (db: HistoryDatabase) => T) {
  const db = new HistoryDatabase(root, storagePaths(root).file, true);

  try {
    return check(db);
  } finally {
    db.close();
  }
}

/**
 * Прямое чтение с диска в тестах не зависит от ответов HTTP и писателя.
 * Вспомогательный массив ограничен заведомо малой лентой конкретной фикстуры.
 */
export function storedChat(root: string, id: string): StoredChat & { messages: ChatMessage[] } | null {
  return inspectHistory(root, (db) => {
    const record = snapshot(db, id, true);

    if (!record) {
      return null;
    }

    const rows = db.all<MessageRow>('SELECT * FROM messages WHERE tape=? ORDER BY pos', record.tape);

    return { ...record.chat, messages: rows.map((row) => materialize(db, row)) };
  });
}

/**
 * Синтетическая месячная история создаётся до запуска модуля.
 * Для тестов старых форматов отдельно воспроизводим обязательный этап CLI.
 */
export async function migrateFixture(root: string) {
  const names = await fs.readdir(root).catch((error) => {
    if (error.code !== 'ENOENT') {
      throw error;
    }

    return [];
  });

  if (names.some((name) => /^\d{4}-\d\d$/.test(name) || ['meta.json', 'deleted.json'].includes(name))) {
    const client = await HistoryClient.open(root, true);

    await client.close();
  }
}

/**
 * В работающем модуле все авторы, в том числе тест второго устройства,
 * проходят через ту же очередь и сверку версии.
 */
export async function seedChat(root: string, chat: StoredChat & { id: string }) {
  const store = new ChatHistoryStore({ chatsDir: root });

  try {
    return await store.withChatLock(chat.id, async () => {
      const current = await store.readEntry(chat.id);

      return store.commit(chat.id, {
        type: 'replace',
        base: current?.version || '',
        chat,
      });
    });
  } finally {
    await store.closeCatalog();
  }
}
