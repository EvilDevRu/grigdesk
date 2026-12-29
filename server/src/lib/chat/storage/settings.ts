import { isDeepStrictEqual } from 'node:util';

import { canonicalJson } from '../../../../../shared/lib/canonicalJson.ts';
import { sha256 } from '../../../../../shared/node/hash.ts';
import type { StoredChat } from '../historyStore.ts';
import { CHAT_SCHEMA, CHAT_SURFACES, migrateChatModelRecord, migrateDefaultModel } from '../modelRef.ts';
import type { ModelRegistry } from '../modelRef.ts';
import type { HistoryDatabase } from './database.ts';
import { publish, snapshot } from './repository.ts';

export interface Normalization {
  registry: ModelRegistry;
  surface: string;
  after: string;
}

/**
 * Старый id сессии служит только для диагностики. Разрешение на resume
 * по-прежнему даёт единственная привязка с проверенным владельцем.
 */
export function legacySessionState(chat: StoredChat) {
  if (chat.sessionBindingState?.state) {
    return chat.sessionBindingState;
  }

  return chat.sessionId
    ? { state: 'legacy_unbound', reason: 'missing_server_identity' }
    : { state: 'none' };
}

/**
 * Общий критерий готовности для прямого GET и порционной нормализации.
 * Чтение запускается независимо от каталога уже подготовленных чатов.
 */
export function normalizedChat(chat: StoredChat, registry: ModelRegistry, fallback: string) {
  const surface = CHAT_SURFACES.has(String(chat.surface)) ? chat.surface : fallback;
  const next = migrateChatModelRecord(chat, registry, { surface }).chat as StoredChat;

  next.revision = Number.isSafeInteger(chat.revision) && Number(chat.revision) >= 0 ? chat.revision : 0;
  next.sessionBindingState = legacySessionState(chat);

  return isDeepStrictEqual(chat, next) ? null : next;
}

/**
 * Обновление реестра моделей не затрагивает байты сообщений. После обрыва
 * проходим предыдущие порции повторно, не меняя их версий и ревизий.
 */
export function normalizeBatch(db: HistoryDatabase, { registry, surface, after }: Normalization) {
  const signature = sha256(canonicalJson({
    registry: JSON.parse(JSON.stringify(registry)),
    surface,
    schema: CHAT_SCHEMA,
  }));
  const all = db.setting('registry') !== signature;
  const ids = db.all<{ id: string }>(`SELECT id FROM chats
    WHERE id>? ${all ? '' : 'AND normalized=0'} ORDER BY id LIMIT 128`, after);

  return db.transaction(() => {
    let changed = false;

    for (const { id } of ids) {
      const current = snapshot(db, id, true)!;
      const next = normalizedChat(current.chat, registry, surface);

      if (next) {
        publish(db, current.tape, next, current.hints);
        changed = true;
      }

      db.run('UPDATE chats SET normalized=1 WHERE id=? AND normalized=0', id);
    }

    if (ids.length < 128) {
      const raw = db.setting('meta')!;
      const { meta } = migrateDefaultModel(JSON.parse(raw), registry);

      meta.schema = CHAT_SCHEMA;

      if (raw !== JSON.stringify(meta)) {
        db.setMeta(JSON.stringify(meta));
        changed = true;
      }
      if (all) {
        db.set('registry', signature);
      }

      return { changed, next: '' };
    }

    return { changed, next: ids.at(-1)!.id };
  });
}
