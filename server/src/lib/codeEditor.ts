import { randomUUID } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import { isUtf8 } from 'node:buffer';
import path from 'node:path';

import { sha256 } from '../../../shared/node/hash.ts';
import type { CodeWorktree } from '../../../shared/plugins/code/codeContracts.ts';
import { reviewGit } from './codeGitReview.ts';
import { CodeGitError } from './git.ts';

interface Target {
  directory: string;
  expectedDirectory: string;
  filename: string;
  identity: string;
  limit: number;
}

const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/**
 * Репозиторий до первого коммита тоже допускает подготовку изменений.
 * Только отсутствие HEAD даёт пустую версию, ошибки Git передаём вызывающему.
 */
export async function editorHead(root: string) {
  return reviewGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch((error) => {
    if (error.code === 1) {
      return Buffer.alloc(0);
    }

    throw error;
  });
}

/**
 * Отпечаток учитывает полные идентификаторы объектов и режимы в индексе.
 * Файлы вне индекса, кэш stat и локальная настройка переименований на него не влияют.
 */
export async function editorIndexVersion(tree: CodeWorktree): Promise<string> {
  const [head, staged] = await Promise.all([
    editorHead(tree.path),
    reviewGit(tree.path, ['diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '-z']),
  ]);

  return sha256(JSON.stringify([tree.path, tree.branch, head.toString('ascii'), sha256(staged)]));
}

/**
 * Обычная веб-панель не передаёт версию. Если редактор показал снимок индекса,
 * подтверждение коммита или генерации сообщения привязано именно к нему.
 */
export async function checkEditorIndex(tree: CodeWorktree, expected: unknown) {
  if (expected !== undefined && expected !== await editorIndexVersion(tree)) {
    throw new CodeGitError('editor_index_changed', 'Индекс или HEAD изменился. Проверьте состав коммита.');
  }
}

function stale() {
  return new CodeGitError('editor_stale', 'Файл изменился на диске. Сравните версии перед записью.');
}

function unavailable() {
  return new CodeGitError('editor_unavailable', 'Этот файл недоступен для редактирования.', 403);
}

/**
 * Открытый каталог после переноса всё ещё доступен по дескриптору.
 * Перед записью сверяем его адрес с папкой внутри выбранной копии.
 */
async function checkDirectory(target: Target) {
  const actual = await fs.realpath(target.directory).catch(() => null);

  if (actual !== target.expectedDirectory) {
    throw stale();
  }
}

/**
 * Вложенные каталоги открываются по одному без перехода по ссылкам. Дескриптор
 * родителя остаётся открытым до публикации файла. Путь до этого проверен reviewPath.
 */
export async function editorTarget<T>(
  root: string,
  branch: string,
  relative: string,
  limit: number,
  apply: (target: Target) => Promise<T>,
  createParents = false,
): Promise<T> {
  const segments = relative.split('/');
  const invalid = segments.some((part) => !part || part === '.' || part === '..');
  const name = segments.pop();

  if (process.platform !== 'linux' || invalid || !name
      || relative.includes('\\') || relative.includes('\0')) {
    throw unavailable();
  }

  let parent = await fs.open(root, directoryFlags).catch(() => null);

  if (!parent) {
    throw unavailable();
  }

  try {
    for (const part of segments) {
      const child = '/proc/self/fd/' + parent.fd + '/' + part;

      if (createParents) {
        await fs.mkdir(child, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'EEXIST') {
            throw error;
          }
        });
      }

      const nested = await fs.open(child, directoryFlags);

      await parent.close();
      parent = nested;
    }

    const directory = '/proc/self/fd/' + parent.fd;

    const expectedDirectory = path.dirname(path.join(root, relative));

    if (await fs.realpath(directory) !== expectedDirectory) {
      throw unavailable();
    }

    return await apply({
      directory,
      expectedDirectory,
      filename: directory + '/' + name,
      identity: JSON.stringify([root, branch, relative]),
      limit,
    });
  } catch (error) {
    if (error instanceof CodeGitError) {
      throw error;
    }

    const code = (error as NodeJS.ErrnoException).code;

    if (code === 'EEXIST') {
      throw stale();
    }
    if (code === 'ENOENT') {
      throw new CodeGitError('no_file', 'Файл или родительский каталог отсутствует.', 404);
    }

    throw unavailable();
  } finally {
    await parent.close();
  }
}

function version(target: Target, mode: number, content: Buffer): string {
  return sha256(JSON.stringify([target.identity, mode, sha256(content)]));
}

/**
 * Удерживаем именно открытый файл, исключаем устройства, FIFO и жёсткие ссылки.
 * Редактор и откат Git читают одну ограниченную версию без перекодировки.
 */
export async function editorBytes(target: Target) {
  const info = await fs.lstat(target.filename);

  if (!info.isFile() || info.nlink !== 1) {
    throw unavailable();
  }

  const file = await fs.open(target.filename, readFlags);

  try {
    const stat = await file.stat();

    if (!stat.isFile() || stat.nlink !== 1 || stat.ino !== info.ino || stat.dev !== info.dev) {
      throw stale();
    }

    const size = stat.size;
    const mode = stat.mode & 0o777;
    const tooBig = size > target.limit;
    const bytes = Buffer.alloc(tooBig ? 0 : size + 1);

    if (!tooBig && (await file.read(bytes)).bytesRead !== size) {
      throw stale();
    }

    const after = await file.stat();

    if (after.size !== size || after.ctimeMs !== stat.ctimeMs || after.nlink !== 1) {
      throw stale();
    }

    return {
      stat,
      mode,
      size,
      tooBig,
      content: bytes.subarray(0, size),
    };
  } finally {
    await file.close();
  }
}

/**
 * Неверный UTF-8 нельзя преобразовывать с заменой байтов при обратной записи.
 * Версия для сохранения доступна только владельцу обычного текстового файла.
 */
async function snapshot(target: Target) {
  const { stat, mode, size, tooBig, content } = await editorBytes(target);
  const binary = !tooBig && (content.includes(0) || !isUtf8(content));
  const writable = stat.uid === process.getuid?.() && (mode & 0o200) !== 0 && !(stat.mode & 0o7000);

  return {
    mode,
    size,
    binary,
    tooBig,
    readOnly: !writable,
    content: binary ? '' : content.toString('utf8'),
    version: binary || tooBig || !writable ? '' : version(target, mode, content),
  };
}

/**
 * Проверка открытой вкладки может вернуть только совпадение версии.
 * Содержимое остаётся доступным для просмотра при отсутствии прав на запись.
 */
export async function readEditorFile(target: Target, known: unknown) {
  const { mode: _mode, ...data } = await snapshot(target);

  return data.version && known === data.version ? { unchanged: true, version: data.version } : data;
}

/**
 * Новый файл публикуется без замены занятого имени. Для существующего документа
 * проверяем версию после записи во временный файл, непосредственно перед rename.
 */
export async function saveEditorFile(target: Target, body: Record<string, unknown>) {
  const { content, version: expected, create } = body;
  const creating = create === true;

  const validVersion = typeof expected === 'string' && /^[a-f0-9]{64}$/u.test(expected);

  if (typeof content !== 'string' || content.includes('\0') || Buffer.from(content).toString() !== content
      || (creating ? expected !== undefined : !validVersion)) {
    throw new CodeGitError('bad_document', 'Нужны текст UTF-8 и версия либо явное создание.', 400);
  }

  const bytes = Buffer.from(content);

  if (bytes.length > target.limit) {
    throw new CodeGitError('too_large', 'Файл превышает лимит редактора.', 413);
  }

  await checkDirectory(target);

  const current = creating ? null : await snapshot(target);

  if (current && !current.version) {
    throw unavailable();
  }

  if (current && current.version !== expected) {
    throw stale();
  }

  const mode = current?.mode ?? (0o666 & ~process.umask());
  const temporary = target.directory + '/.grigdesk-' + randomUUID();
  const file = await fs.open(temporary, 'wx', 0o600);

  try {
    await file.writeFile(bytes);
    await file.chmod(mode);
    await file.sync();

    if (!creating) {
      const latest = await snapshot(target);

      if (!latest.version) {
        throw unavailable();
      }

      if (latest.version !== expected) {
        throw stale();
      }
    }

    await checkDirectory(target);

    if (creating) {
      await fs.link(temporary, target.filename);
    } else {
      await fs.rename(temporary, target.filename);
    }

    return {
      ok: true,
      version: version(target, mode, bytes),
    };
  } finally {
    await file.close();
    await fs.unlink(temporary).catch(() => undefined);
  }
}
