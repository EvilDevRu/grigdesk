import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import type { Stats } from 'node:fs';
import path from 'node:path';

import { sameFileStat } from './catalogCache.ts';
import { CHAT_SCHEMA } from './modelRef.ts';
import type { ChatMeta } from './historyStore.ts';

interface PendingFile {
  temporary: string;
  original: Stats;
}

const privateFile = { mode: 0o600, flag: 'wx' };

/**
 * Исходные байты сразу уходят в резервную копию, новые — во временный файл рядом
 * с целевым. До публикации манифеста все исходники остаются на своих местах.
 */
export class HistoryMigration {
  private readonly dir: string;
  private readonly backup: string;
  private readonly files = new Map<string, PendingFile>();

  constructor(dir: string, timestamp: number) {
    this.dir = dir;
    this.backup = path.join(dir, '.migration-backups', `${timestamp}-chat-schema-v2-${randomUUID()}`);
  }

  /**
   * Копируем только изменённые истории. Запоминаем временный путь до записи,
   * чтобы при нехватке места можно было убрать и неполный файл.
   */
  async stage(file: string, original: Stats, bytes: Buffer, next: string | Buffer) {
    const target = path.join(this.backup, path.relative(this.dir, file));
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;

    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await fs.writeFile(target, bytes, privateFile);
    this.files.set(file, { temporary, original });
    await fs.writeFile(temporary, next, privateFile);
  }

  /**
   * Ошибка копирования или внешняя правка во время обхода останавливает публикацию.
   * При частичном отказе rename готовая копия позволяет откатить все изменения.
   */
  async publish(meta: ChatMeta | null, timestamp: number, updated: (file: string, stat: Stats) => void) {
    if (!this.files.size && !meta) {
      return null;
    }

    await fs.mkdir(this.backup, { recursive: true, mode: 0o700 });

    if (meta && Object.keys(meta).length) {
      await fs.writeFile(path.join(this.backup, 'meta.json'), JSON.stringify(meta), privateFile);
    }

    const manifest = {
      schema: 1,
      targetSchema: CHAT_SCHEMA,
      createdAt: new Date(timestamp).toISOString(),
      chats: this.files.size,
    };

    await fs.writeFile(path.join(this.backup, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n',
      privateFile);

    for (const [file, { temporary, original }] of this.files) {
      if (!sameFileStat(original, await fs.stat(file))) {
        throw new Error('История изменилась во время миграции');
      }

      await fs.rename(temporary, file);
      this.files.delete(file);
      updated(file, await fs.stat(file));
    }

    return this.backup;
  }

  /**
   * Удаляем только неопубликованные файлы этой попытки. Резервные копии
   * сохраняются и после ошибки, чтобы восстановление оставалось доступным.
   */
  async discardPending() {
    for (const { temporary } of this.files.values()) {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
  }
}
