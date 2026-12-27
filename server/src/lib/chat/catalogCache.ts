import { randomUUID } from 'node:crypto';
import { promises as fs, watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import path from 'node:path';

import { isChatSpeed } from '../../../../shared/chat/chatSpeed.ts';
import type { WebChatHead } from '../../../../shared/chat/chatListProjection.ts';
import { sha256 } from '../../../../shared/node/hash.ts';
import type { ChatHead } from './historyStore.ts';

interface FileStat {
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

export interface CatalogHead extends FileStat {
  head: ChatHead | null;
  web: WebChatHead | null;
  worktreeHash: string;
  needsWorkdirRecovery: boolean;
  migrationChecked: boolean;
}

export interface SearchText extends FileStat {
  chat: {
    title: unknown;
    taskId: unknown;
    messages: Array<{ text: string }>;
  };
  lowercase: string[];
}

type CacheLog = {
  warn?: (fields: Record<string, unknown>, message: string) => void;
};

const CACHE_FORMAT = 3;
const RECHECK_MS = 30_000;
export const CHAT_MONTH_PATTERN = /^\d{4}-\d{2}$/;
const CHAT_FILE_PATTERN = /^[A-Za-z0-9_-]{1,64}\.json$/;
const FILE_PATTERN = /^\d{4}-\d{2}\/[A-Za-z0-9_-]{1,64}\.json$/;
const HEAD_KEYS = new Set([
  'id', 'title', 'purpose', 'taskId', 'logicalIdentity', 'model', 'modelRef', 'unread',
  'archived', 'createdAt', 'updatedAt', 'preview',
]);
const WEB_KEYS = new Set([
  ...HEAD_KEYS, 'version', 'previewSource', 'hasDraft', 'hasContent', 'pendingDelivery',
  'lastReply', 'closedAt', 'revision', 'effort', 'speed', 'mode', 'modeSelection', 'catalogProjectId',
  'pinned', 'interrupted', 'autoTitle', 'manualTitle',
]);
const ENTRY_KEYS = new Set([
  'file', 'ino', 'size', 'mtimeMs', 'ctimeMs', 'head', 'web',
  'needsWorkdirRecovery', 'migrationChecked', 'worktreeHash',
]);

/**
 * Замена файла через rename меняет inode/ctime даже при прежнем размере и mtime.
 * Эти же признаки связывают текст поиска и короткие шапки с одним файлом.
 */
export function sameFileStat(left: FileStat, right: FileStat): boolean {
  return left.ino === right.ino && left.size === right.size
    && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}

/**
 * Наблюдает только корень и помесячные папки. Локальная запись помечает путь сама,
 * а полный проход восстанавливает картину после ошибки или пропущенного события ОС.
 */
export class ChatCatalogChanges {
  private readonly dir: string;

  private readonly dirty = new Set<string>();

  private readonly watchers = new Map<string, FSWatcher>();

  private lastScan = -Infinity;

  private closed = false;

  constructor(dir: string) {
    this.dir = dir;
  }

  record(file: string): void {
    if (FILE_PATTERN.test(path.relative(this.dir, file).split(path.sep).join('/'))) {
      this.dirty.add(file);
    }
  }

  /**
   * Забирает изменения одним снимком. События, пришедшие во время чтения,
   * собираются отдельно и остаются видимыми следующей порции.
   */
  take(): { full: boolean; files: string[] } {
    const full = performance.now() - this.lastScan >= RECHECK_MS;
    const files = [...this.dirty];

    if (full) {
      this.lastScan = performance.now();

      for (const directory of this.watchers.keys()) {
        this.unwatch(directory);
      }
    }

    this.dirty.clear();

    return { full, files };
  }

  /**
   * Удаление или замена папки меняет её inode. Наблюдатель старого каталога
   * закрывается, а после сверки открывается наблюдатель по новому пути.
   */
  watchRoot(): void {
    this.watch(this.dir, (name) => {
      if (!name || CHAT_MONTH_PATTERN.test(name)) {
        this.lastScan = -Infinity;

        if (name) {
          this.unwatch(path.join(this.dir, name));
        } else {
          for (const directory of this.watchers.keys()) {
            if (directory !== this.dir) {
              this.unwatch(directory);
            }
          }
        }
      }
    });
  }

  /**
   * Подписка создаётся до чтения имён файлов месяца. Изменение без имени
   * требует полной сверки вместо догадки о том, какой чат затронут.
   */
  watchMonth(directory: string): void {
    this.watch(directory, (name) => {
      if (!name) {
        this.lastScan = -Infinity;
      } else if (CHAT_FILE_PATTERN.test(name)) {
        this.dirty.add(path.join(directory, name));
      }
    });
  }

  close(): void {
    this.closed = true;

    for (const directory of this.watchers.keys()) {
      this.unwatch(directory);
    }
  }

  /**
   * Если ОС не может следить за каталогом, следующие чтения сверяют его с диском
   * до восстановления подписки. Ошибка watcher не делает каталог недоступным.
   */
  private watch(directory: string, onChange: (name: string | null) => void): void {
    if (this.closed || this.watchers.has(directory)) {
      return;
    }

    try {
      const watcher = watch(directory, { persistent: false }, (_event, name) => onChange(name));

      this.watchers.set(directory, watcher);
      watcher.on('error', () => {
        if (this.watchers.get(directory) === watcher) {
          this.unwatch(directory);
          this.lastScan = -Infinity;
        }
      });
    } catch {
      this.lastScan = -Infinity;
    }
  }

  private unwatch(directory: string): void {
    this.watchers.get(directory)?.close();
    this.watchers.delete(directory);
  }
}

/**
 * Кэш содержит только проекции, а не произвольные поля исходной истории.
 * Повреждение записи отвергает весь кэш: файлы чатов остаются источником истины.
 */
function validEntry(value: CatalogHead, id: string): boolean {
  const head = value?.head;
  const web = value?.web;
  const lastReply = web?.lastReply;

  return !!head && !!web && head.id === id && web.id === id
    && ['ino', 'size', 'mtimeMs', 'ctimeMs'].every((key) =>
      Number.isFinite(value[key as keyof FileStat]))
    && typeof value.worktreeHash === 'string'
    && (value.worktreeHash === '' || /^[a-f0-9]{64}$/u.test(value.worktreeHash))
    && typeof value.needsWorkdirRecovery === 'boolean'
    && typeof value.migrationChecked === 'boolean'
    && typeof head.preview === 'string' && typeof web.previewSource === 'string'
    && isChatSpeed(web.speed)
    && (web.interrupted === undefined || web.interrupted === true)
    && (web.pinned === undefined || typeof web.pinned === 'boolean')
    && (web.autoTitle === undefined || typeof web.autoTitle === 'string')
    && (web.manualTitle === undefined || typeof web.manualTitle === 'string')
    && (web.catalogProjectId === null || typeof web.catalogProjectId === 'string')
    && typeof web.version === 'string' && /^[a-f0-9]{64}$/.test(web.version)
    && ['hasDraft', 'hasContent', 'pendingDelivery'].every((key) => typeof web[key] === 'boolean')
    && (lastReply === null || !!lastReply && typeof lastReply.key === 'string'
      && typeof lastReply.text === 'string')
    && Object.keys(value).every((key) => ENTRY_KEYS.has(key))
    && Object.keys(head).every((key) => HEAD_KEYS.has(key))
    && Object.keys(web).every((key) => WEB_KEYS.has(key));
}

/**
 * Производный приватный файл ускоряет рестарт, но не заменяет проверку stat.
 * Другой каталог, версия мигратора или реестр моделей требуют нового прохода.
 */
export class ChatCatalogCache {
  private readonly dir: string;

  private readonly log: CacheLog | null;

  private readonly file: string;

  private migration = '';

  private root = '';

  private saved = new Map<string, CatalogHead>();

  private current = false;

  constructor(dir: string, log: CacheLog | null) {
    this.dir = dir;
    this.log = log;
    this.file = path.join(dir, '.web-heads.json');
  }

  /**
   * Загрузка принимает только целый кэш текущей папки и текущего мигратора.
   * Ошибка чтения, JSON, checksum или структуры равнозначна отсутствию кэша.
   */
  async load(migration: string): Promise<Map<string, CatalogHead>> {
    this.current = false;
    this.migration = migration;
    this.root = await fs.realpath(this.dir);

    const entries = new Map<string, CatalogHead>();

    try {
      const cache = JSON.parse(await fs.readFile(this.file, 'utf8'));

      if (cache.format !== CACHE_FORMAT || cache.root !== this.root || cache.migration !== migration
        || typeof cache.entries !== 'string' || cache.digest !== sha256(cache.entries)) {
        return entries;
      }

      for (const [id, entry] of Object.entries(JSON.parse(cache.entries))) {
        const value = entry as CatalogHead & { file: string };

        if (!FILE_PATTERN.test(value.file) || path.basename(value.file, '.json') !== id
          || !validEntry(value, id)) {
          return new Map();
        }

        const { file, ...head } = value;

        entries.set(path.join(this.dir, file), head);
      }

      this.saved = new Map(entries);
      this.current = true;
    } catch {
      // Кэш восстанавливается из файлов; его отказ не препятствует загрузке истории.
      entries.clear();
    }

    return entries;
  }

  /**
   * Неизменная сверка ничего не пишет; новый снимок публикуется через tmp+rename.
   * Отказ производного кэша не превращается в отказ списка или миграции истории.
   */
  async save(heads: Map<string, CatalogHead>): Promise<void> {
    if (!this.migration || this.current && heads.size === this.saved.size
      && [...heads].every(([file, head]) => this.saved.get(file) === head)) {
      return;
    }

    // Запись истории может обновить живую карту, пока мы ждём rename.
    // Сравниваем следующую сверку именно с опубликованными карточками.
    const snapshot = new Map(heads);
    const entries = JSON.stringify(Object.fromEntries([...snapshot].flatMap(([file, value]) => {
      const relative = path.relative(this.dir, file);

      return value.web && FILE_PATTERN.test(relative)
        ? [[value.web.id, { file: relative, ...value }]] : [];
    })));
    const json = JSON.stringify({
      format: CACHE_FORMAT,
      root: this.root,
      migration: this.migration,
      entries,
      digest: sha256(entries),
    });
    const temp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;

    try {
      await fs.writeFile(temp, json, { mode: 0o600, flag: 'wx' });
      await fs.rename(temp, this.file);
      this.saved = snapshot;
      this.current = true;
    } catch (error) {
      this.log?.warn?.({ err: (error as Error).message }, 'кэш шапок не сохранён');
    } finally {
      await fs.unlink(temp).catch(() => {});
    }
  }
}
