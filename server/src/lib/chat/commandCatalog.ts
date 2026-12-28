import type { StoredChat } from './historyStore.ts';
import { normalizeModelRef } from './modelRef.ts';

export interface SessionCommand {
  cmd: string;
  desc: string;
  run: 'prompt' | 'none';
  kind?: 'skill';
  args?: boolean;
  userMessage?: boolean;
}

export interface SessionCommandCatalog {
  commands: SessionCommand[];
  // Отсутствие поддержки отличается от достоверного пустого списка.
  skills?: SessionCommand[];
}

export interface CommandOptions {
  onCommandCatalog?: (sessionId: string, catalog: SessionCommandCatalog) => void;
  // Выбор в редакторе требует подтверждения режима. Само имя не разрешает вызов RPC.
  userCommand?: string;
  preferNativeCompact?: boolean;
}

interface Snapshot {
  model: string;
  provider: string;
  workspaceKey: string;
  sessionId: string;
  catalog: SessionCommandCatalog;
}

/**
 * Каталог сессионных команд живёт только в памяти сервера. Данные разных папок
 * не попадают в общий реестр исполнителей, индекс истории или сохраняемую ленту.
 */
export class ChatCommandCatalogs {
  private readonly snapshots = new Map<string, Snapshot>();

  /**
   * Оставляем по одному ответу на разговор. Давно не использованные снимки
   * вытесняются без последствий для открытия чата или отправки текста.
   */
  put(chatId: string, snapshot: Snapshot) {
    this.snapshots.delete(chatId);
    this.snapshots.set(chatId, snapshot);

    if (this.snapshots.size > 128) {
      this.snapshots.delete(this.snapshots.keys().next().value!);
    }
  }

  /**
   * При смене профиля доступа прежние папки навыков больше не принадлежат
   * текущему исполнителю, даже если идентификатор чата не изменился.
   */
  forgetProvider(provider: string) {
    for (const [chatId, snapshot] of this.snapshots) {
      if (snapshot.provider === provider) {
        this.snapshots.delete(chatId);
      }
    }
  }

  /**
   * После смены модели, папки или сброса памяти клиент снова пользуется
   * общим каталогом до получения списка от нового процесса исполнителя.
   */
  get(chat: StoredChat | null) {
    const snapshot = chat?.id && this.snapshots.get(chat.id);
    const ref = normalizeModelRef(chat?.modelRef);

    if (!snapshot || !ref || snapshot.provider !== ref.provider || snapshot.model !== ref.model
      || snapshot.sessionId !== chat?.sessionId
      || snapshot.workspaceKey !== chat.workdirState?.committed?.workspaceKey) {
      return undefined;
    }

    return snapshot.catalog;
  }
}
