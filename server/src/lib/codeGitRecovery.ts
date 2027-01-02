import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { sha256, sha256File } from '../../../shared/node/hash.ts';
import { editorBytes, editorHead, editorTarget } from './codeEditor.ts';
import { reviewGit } from './codeGitReview.ts';
import { CodeGitError } from './git.ts';

const maxBytes = 32 * 1024 * 1024;
const lifetime = 60 * 60 * 1000;

interface SelectionIndex {
  identity: string;
  entries: Map<string, string>;
}

type Original = {
  permissions: number;
  bytes: Buffer;
} | null;

interface Backup {
  token: string;
  before: Map<string, Original>;
  after: Map<string, string>;
  index: SelectionIndex;
  timer: NodeJS.Timeout;
}

function stale() {
  return new CodeGitError('stale_changes', 'Копия устарела. Проверьте текущее состояние файлов.', 409);
}

/**
 * Файл при добавлении в индекс может быть намного больше бюджета отката.
 * Операциям без копии и сверке после отката нужен только отпечаток, читаем потоком.
 */
export async function diskVersion(root: string, file: string, restoring = true) {
  const absolute = path.join(root, file);
  const stat = await fs.lstat(absolute).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error;
    }

    return null;
  });

  if (!stat) {
    return '';
  }

  if (!stat.isFile()) {
    throw new CodeGitError('bad_path', 'Нужен обычный файл.', 400);
  }
  if (restoring && (stat.nlink !== 1 || stat.mode & 0o7000)) {
    throw stale();
  }

  return JSON.stringify([stat.mode & 0o777, await sha256File(absolute)]);
}

/**
 * Смена ветки на том же коммите и пересоздание дерева под тем же именем
 * тоже делают подтверждение устаревшим. У detached HEAD нет символической ссылки.
 */
async function treeIdentity(root: string) {
  const [stat, head, branch] = await Promise.all([
    fs.stat(root, { bigint: true }),
    editorHead(root),
    reviewGit(root, ['symbolic-ref', '--quiet', 'HEAD']).catch((error) => {
      if (error.code === 1) {
        return Buffer.alloc(0);
      }

      throw error;
    }),
  ]);

  return JSON.stringify([root, String(stat.dev), String(stat.ino), head.toString(), branch.toString()]);
}

/**
 * Отдельные записи позволяют проверить только выбранную порцию, не завися
 * от действий с соседними файлами. Разделитель NUL сохраняет пробелы и табуляцию.
 */
export async function selectionIndex(root: string, paths: string[]): Promise<SelectionIndex> {
  const identity = await treeIdentity(root);
  const entries = new Map<string, string>();

  for (let offset = 0; offset < paths.length; offset += 500) {
    const args = ['ls-files', '--stage', '-z', '--', ...paths.slice(offset, offset + 500)];

    for (const record of (await reviewGit(root, args)).toString().split('\0')) {
      if (record) {
        const tab = record.indexOf('\t');
        const name = record.slice(tab + 1);

        entries.set(name, (entries.get(name) || '') + record.slice(0, tab) + '\n');
      }
    }
  }

  return { identity, entries };
}

/**
 * Для нового файла отсутствие записи значимо. При восстановлении части
 * порций не сравниваем оставшиеся за пределами операции записи.
 */
async function checkIndex(root: string, files: string[], expected: SelectionIndex) {
  const current = await selectionIndex(root, files);

  if (current.identity !== expected.identity
    || files.some((file) => current.entries.get(file) !== expected.entries.get(file))) {
    throw stale();
  }
}

/**
 * После отката отслеживаемый файл должен совпадать с индексом, включая
 * преобразования Git для рабочей копии. Новые файлы проверяем по отсутствию.
 */
async function changedFiles(root: string, files: string[], index: SelectionIndex) {
  const changed = new Set<string>();

  for (let i = 0; i < files.length; i += 500) {
    const tracked = files.slice(i, i + 500).filter((file) => index.entries.has(file));

    if (tracked.length) {
      const diff = await reviewGit(root, ['diff', '--name-only', '-z', '--', ...tracked]);

      for (const name of diff.toString().split('\0').filter(Boolean)) {
        changed.add(name);
      }
    }
  }

  return changed;
}

/**
 * Предки должны оставаться каталогами. Пропущенные после удаления папки
 * разрешается создать только внутри проверенного корня при восстановлении.
 */
async function checkRecoveryPath(root: string, relative: string) {
  const parts = relative.split('/');

  if (process.platform !== 'linux' || relative.includes('\\')
    || parts.some((part) => !part || part === '.' || part === '..' || part === '.git')) {
    throw new CodeGitError('editor_unavailable', 'Копия для этого пути недоступна.', 403);
  }

  let parent = root;

  for (const part of parts.slice(0, -1)) {
    parent = path.join(parent, part);

    try {
      if (!(await fs.lstat(parent)).isDirectory()) {
        throw stale();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }

      throw error;
    }
  }
}

/**
 * Снимаем копию по открытому дескриптору с ограниченным чтением. Удалённый
 * отслеживаемый файл и пустой файл на диске требуют разных способов возврата.
 */
async function originalSide(root: string, file: string, budget: number): Promise<Original> {
  const data = await editorTarget(root, '', file, budget, editorBytes).catch((error) => {
    if (error instanceof CodeGitError && error.code === 'no_file') {
      return null;
    }

    throw error;
  });

  if (!data) {
    return null;
  }
  if (data.tooBig) {
    throw new CodeGitError(
      'recovery_limit',
      'Копия для отката превысила 32 МиБ. Выберите меньше файлов; файл больше 32 МиБ откатите в терминале.',
      413,
    );
  }
  if (data.stat.uid !== process.getuid?.() || data.stat.mode & 0o7000) {
    throw new CodeGitError('editor_unavailable', 'Не удастся восстановить права файла.', 403);
  }

  return {
    bytes: data.content,
    permissions: data.mode,
  };
}

/**
 * Повторная сверка выполняется по дескриптору родителя перед заменой.
 * При возврате удалённого файла link отказывает, если имя успели занять.
 */
async function restoreFile(root: string, relative: string, original: Original, expected: string) {
  await editorTarget(root, '', relative, maxBytes, async (target) => {
    const name = path.basename(target.filename);
    const temporary = path.join(target.directory, '.grigdesk-' + randomUUID());
    const handle = original ? await fs.open(temporary, 'wx', 0o600) : null;

    try {
      if (handle && original) {
        await handle.writeFile(original.bytes);
        await handle.chmod(original.permissions);
        await handle.sync();
      }

      const current = await diskVersion(target.directory, name);

      if (current !== expected
        || await fs.realpath(target.directory) !== target.expectedDirectory) {
        throw stale();
      }

      if (!original) {
        await fs.unlink(target.filename);
      } else if (current) {
        await fs.rename(temporary, target.filename);
      } else {
        await fs.link(temporary, target.filename);
      }
    } finally {
      if (handle) {
        await handle.close();
        await fs.unlink(temporary).catch(() => undefined);
      }
    }
  }, !!original);
}

/**
 * Сохраняем те же байты, которые вошли в сверку подтверждённого состава.
 * Отказ по размеру происходит до первого вызова изменяющей команды Git.
 */
export class RecoveryDraft {
  readonly files = new Map<string, Original>();
  private remaining = maxBytes;
  index!: SelectionIndex;

  /**
   * Бюджет общий для всех файлов, включая разные порции одной команды.
   * Сверяем размер после чтения на случай дописывания внешним редактором.
   */
  async capture(root: string, file: string) {
    await checkRecoveryPath(root, file);

    const entry = this.index.entries.get(file);

    if (entry && !/^100(?:644|755) [a-f0-9]+ 0\n$/u.test(entry)) {
      throw new CodeGitError('bad_path', 'Откат возможен только для обычных файлов.', 400);
    }

    const side = await originalSide(root, file, this.remaining);

    this.remaining -= side?.bytes.length || 0;
    this.files.set(file, side);

    return side ? JSON.stringify([side.permissions, sha256(side.bytes)]) : '';
  }

  /**
   * Между чтением общего статуса и применением очередной порции внешний
   * редактор мог сохранить файл. Повторяем сверку перед самой записью.
   */
  async check(root: string, paths: string[]) {
    await checkIndex(root, paths, this.index);

    for (const file of paths) {
      await checkRecoveryPath(root, file);

      const original = this.files.get(file);
      const current = await originalSide(root, file, maxBytes);

      if (original === undefined || original?.permissions !== current?.permissions
        || (original && current && !original.bytes.equals(current.bytes))) {
        throw stale();
      }
    }
  }

  /**
   * Git может успеть изменить часть файлов перед отказом на соседнем пути.
   * Восстанавливаем состав по факту только для действительно запущенной порции.
   */
  async processed(root: string, paths: string[]) {
    const completed = new Set<string>();
    const changed = await changedFiles(root, paths, this.index).catch(() => new Set(paths));

    for (const file of paths) {
      if (this.index.entries.has(file)) {
        if (!changed.has(file)) {
          completed.add(file);
        }
      } else {
        const missing = await fs.lstat(path.join(root, file)).then(
          () => false,
          (error: NodeJS.ErrnoException) => error.code === 'ENOENT',
        );

        if (missing) {
          completed.add(file);
        }
      }
    }

    return completed;
  }
}

/**
 * На одну рабочую копию доступна отмена последнего отката или удаления.
 * Файлы не попадают в профиль, журнал, объекты Git или в ответ клиенту.
 */
export class GitRecovery {
  private readonly copies = new Map<string, Backup>();

  /**
   * При смене ветки скрываем чужой список и сохраняем копию до истечения
   * срока. При возврате на исходную вершину действие снова доступно.
   */
  async info(root: string) {
    const copy = this.copies.get(root);

    if (!copy || await treeIdentity(root) !== copy.index.identity || this.copies.get(root) !== copy) {
      return undefined;
    }

    return { token: copy.token, paths: [...copy.before.keys()] };
  }

  private forget(root: string) {
    clearTimeout(this.copies.get(root)?.timer);
    this.copies.delete(root);
  }

  /**
   * Тестовый или рабочий сервер при остановке сразу освобождает копии.
   * Таймеры не должны удерживать старый экземпляр модуля до истечения часа.
   */
  clear() {
    for (const root of this.copies.keys()) {
      this.forget(root);
    }
  }

  /**
   * Только реально обработанные порции доступны для возврата. Сохраняем также
   * состояние после Git, чтобы отмена не затирала более поздние изменения.
   */
  async remember(root: string, draft: RecoveryDraft, paths: string[]) {
    if (!paths.length) {
      return;
    }

    const before = new Map<string, Original>();
    const after = new Map<string, string>();

    for (const file of paths) {
      await checkRecoveryPath(root, file);
      before.set(file, draft.files.get(file)!);
      after.set(file, draft.index.entries.has(file) ? await diskVersion(root, file) : '');
    }

    this.forget(root);

    while (this.copies.size >= 4) {
      this.forget(this.copies.keys().next().value!);
    }

    this.copies.set(root, {
      before,
      after,
      index: draft.index,
      token: sha256(randomUUID()),
      timer: setTimeout(() => this.forget(root), lifetime).unref(),
    });
  }

  /**
   * Сначала проверяем всю операцию до первой записи. Берём байты и имена
   * исключительно из серверной копии и не меняем HEAD или индекс.
   */
  async restore(root: string, token: unknown, paths: unknown) {
    const copy = this.copies.get(root);

    if (!copy || token !== copy.token || !Array.isArray(paths)
      || JSON.stringify(paths) !== JSON.stringify([...copy.before.keys()])) {
      throw stale();
    }

    await checkIndex(root, paths, copy.index);

    // Правка сразу после git restore ещё до замера версии тоже чужая.
    // Для удалённых неотслеживаемых файлов проверяем отсутствие имени ниже.
    if ((await changedFiles(root, paths, copy.index)).size) {
      throw stale();
    }

    for (const file of copy.before.keys()) {
      await checkRecoveryPath(root, file);

      if (await diskVersion(root, file) !== copy.after.get(file)) {
        throw stale();
      }
    }

    for (const [file, original] of copy.before) {
      await restoreFile(root, file, original, copy.after.get(file)!);
      copy.before.delete(file);
      copy.after.delete(file);
    }

    this.forget(root);

    return { ok: true };
  }
}
