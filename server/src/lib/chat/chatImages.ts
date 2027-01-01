// Выдача картинки ограничена рабочей областью разговора и растровыми форматами.
import { constants, promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';

import { windowsProcessHelper } from '../../../../shared/node/windowsProcessIdentity.ts';
import { readWindowsContainedBytes } from '../../../../shared/node/windowsProtectedFiles.ts';
import { config } from '../../config.ts';

export const CHAT_IMAGE_MAX_BYTES = 10_000_000;

export interface ChatImageRequest {
  cwd: string | null;
  extraDirs?: string[];
  // Каталоги исполнителя вне рабочей папки; несуществующий каталог просто не участвует.
  imageRoots?: string[];
  fixedImageRoots?: string[];
  // Vision-инструмент читает ровно названный файл: конечная символическая ссылка
  // отклоняется, а превью чата сохраняет прежний внутренний alias.
  rejectSymlinks?: boolean;
  requested: unknown;
}

export type ChatImageResult = { bytes: Buffer; type: string } | { status: number; error: string };
export type ChatImageFileSystem = Pick<typeof fs, 'lstat' | 'realpath' | 'open'>;

/**
 * Читает подтверждённый растровый файл из текущей рабочей области разговора
 * или из объявленного исполнителем каталога картинок.
 * Возвращает только байты или контролируемую ошибку, без путей и сырых fs сообщений.
 */
export async function readChatImage(
  {
    cwd, extraDirs = [], imageRoots = [], fixedImageRoots = [], rejectSymlinks = false, requested,
  }: ChatImageRequest,
  fileSystem: ChatImageFileSystem = fs,
): Promise<ChatImageResult> {
  if (typeof requested !== 'string' || !requested.trim() || requested.length > 4096 ||
      /[\u0000-\u001f\u007f]/.test(requested) || cwd === null && !path.isAbsolute(requested)) {
    return { status: 400, error: 'bad_path' };
  }

  try {
    const workRoots = [...cwd === null ? [] : [cwd], ...extraDirs].map((root) => path.resolve(root));
    const workCanonical = await Promise.all(workRoots.map((root) => fileSystem.realpath(root)));
    const [executorRoots, fixedRoots] = await Promise.all([
      existingRoots(imageRoots, fileSystem),
      existingRoots(fixedImageRoots, fileSystem, true),
    ]);
    const added = [...executorRoots, ...fixedRoots];
    const requestedRoots = [...workRoots, ...added.map(([root]) => root)];
    const canonicalRoots = [...workCanonical, ...added.map(([, root]) => root)];
    const file = cwd === null ? path.resolve(requested) : path.resolve(cwd, requested);

    if (!requestedRoots.some((root) => isWithinChatImageRoot(file, root))) {
      return { status: 403, error: 'outside_workdir' };
    }

    if (hiddenPath(file, requestedRoots)) {
      return { status: 404, error: 'hidden' };
    }

    if (process.platform === 'win32' && file.slice(path.parse(file).root.length).includes(':')) {
      return { status: 404, error: 'no_file' };
    }

    const canonical = await fileSystem.realpath(file);
    const root = canonicalRoots.find((candidate) => isWithinChatImageRoot(canonical, candidate));

    if (!root) {
      return { status: 403, error: 'outside_workdir' };
    }

    if (hiddenPath(canonical, canonicalRoots)) {
      return { status: 404, error: 'hidden' };
    }

    if (rejectSymlinks) {
      const entry = await fileSystem.lstat(file);

      if (!entry.isFile() || entry.isSymbolicLink()) {
        return { status: 404, error: 'no_file' };
      }
    }

    // В Windows нет /proc. Фабрика проверяет физическое имя открытого
    // файла и читает его через тот же handle, без повторного открытия по пути.
    if (process.platform === 'win32') {
      const relative = path.relative(root, canonical).split(path.sep).join('/');
      const bytes = await readWindowsContainedBytes(
        windowsProcessHelper(), root, relative, CHAT_IMAGE_MAX_BYTES, 'file',
      );

      return bytes ? checkedImage(file, bytes) : { status: 404, error: 'no_file' };
    }

    const handle = await fileSystem.open(canonical,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

    try {
      const stat = await handle.stat();

      if (!stat.isFile()) {
        return { status: 404, error: 'no_file' };
      }

      const opened = await fileSystem.realpath(`/proc/self/fd/${handle.fd}`);

      if (!canonicalRoots.some((root) => isWithinChatImageRoot(opened, root))) {
        return { status: 403, error: 'outside_workdir' };
      }

      if (hiddenPath(opened, canonicalRoots)) {
        return { status: 404, error: 'hidden' };
      }

      if (stat.size > CHAT_IMAGE_MAX_BYTES) {
        return { status: 413, error: 'too_big' };
      }

      const bytes = await boundedRead(handle, stat.size);

      if (!bytes) {
        return { status: 413, error: 'too_big' };
      }

      return checkedImage(file, bytes);
    } finally {
      await handle.close();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;

    if (code === 'EFBIG') {
      return { status: 413, error: 'too_big' };
    }

    if (['ENOENT', 'ENOTDIR', 'EISDIR', 'EACCES', 'EPERM', 'ELOOP', 'ENXIO', 'ENODEV'].includes(code || '')) {
      return { status: 404, error: 'no_file' };
    }

    return { status: 500, error: 'image_read_failed' };
  }
}

/**
 * Каталог картинок исполнителя появляется только после первой генерации.
 * Отсутствующий каталог отбрасывается, а не превращает любой запрос в отказ.
 */
async function existingRoots(
  roots: string[],
  fileSystem: ChatImageFileSystem,
  fixed = false,
): Promise<Array<[string, string]>> {
  const found = await Promise.all(roots.map(async (root): Promise<[string, string] | null> => {
    const resolved = path.resolve(root);

    try {
      const canonical = await fileSystem.realpath(resolved);

      return fixed && resolved !== canonical ? null : [resolved, canonical];
    } catch {
      return null;
    }
  }));

  return found.filter((entry): entry is [string, string] => entry !== null);
}

const IMAGE_EXTENSIONS: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

/**
 * На всех платформах сверяем сигнатуру с расширением запрошенного пути.
 * Даже разрешённая ссылка внутри рабочей области не меняет тип ответа.
 */
function checkedImage(file: string, bytes: Buffer): ChatImageResult {
  const type = imageType(bytes);
  const expected = IMAGE_EXTENSIONS[path.extname(file).toLowerCase()];

  if (!type || type !== expected) {
    return { status: 415, error: 'not_image' };
  }

  return { bytes, type };
}

/**
 * Containment сравнивает сегменты пути, включая отдельный случай корня /.
 * Сосед с общим префиксом и любой выход через .. остаются вне области.
 */
export function isWithinChatImageRoot(file: string, root: string): boolean {
  const relative = path.relative(root, file);

  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

/**
 * Служебные каталоги не публикуются через маршрут изображения.
 * Исключение принадлежит только artifacts непосредственно в объявленном корне.
 */
function hiddenPath(file: string, roots: string[]): boolean {
  if ([config.dataStateDir, config.mobileDir].some((directory) => isWithinChatImageRoot(file, directory))) {
    return true;
  }

  const base = path.parse(file).root;
  const segments = path.relative(base, file).split(path.sep);
  const parts = process.platform === 'win32' ? segments.map((part) => part.toLowerCase()) : segments;

  if (parts.includes('.git')) {
    return true;
  }

  const firstState = parts.indexOf('.state');

  if (firstState < 0) {
    return false;
  }

  const owner = path.join(base, ...segments.slice(0, firstState));

  return parts[firstState + 1] !== 'artifacts' || !roots.some((root) => path.relative(root, owner) === '') ||
    parts.slice(firstState + 1).includes('.state');
}

/**
 * Сигнатура растрового формата подтверждает расширение, не декодируя файл на сервере.
 * Повреждение после заголовка обрабатывается браузером как ошибка изображения.
 */
export function imageType(bytes: Buffer): string {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return 'image/png';
  }

  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) {
    return 'image/jpeg';
  }

  if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('ascii'))) {
    return 'image/gif';
  }

  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }

  return '';
}

/**
 * Чтение идёт с одного fd, и буфер равен проверенному размеру плюс один байт: память
 * пропорциональна файлу, а не лимиту. Лишний байт ловит рост после fstat — такой файл
 * уже не тот, что прошёл проверку размера, и отдаётся как слишком большой.
 */
async function boundedRead(handle: FileHandle, size: number): Promise<Buffer | null> {
  const buffer = Buffer.alloc(Math.min(size, CHAT_IMAGE_MAX_BYTES) + 1);
  let count = 0;

  while (count < buffer.length) {
    const { bytesRead } = await handle.read(buffer, count, buffer.length - count, count);

    if (!bytesRead) {
      break;
    }

    count += bytesRead;
  }

  return count > size ? null : buffer.subarray(0, count);
}
