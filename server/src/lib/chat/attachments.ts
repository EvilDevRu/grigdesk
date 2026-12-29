import { randomBytes } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { syncDirectory } from '../../../../shared/node/files.ts';
import type { InTurnAttachment } from '../../../../shared/chat/chatInTurnContracts.ts';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
// Тип картинки по расширению: окно рисует миниатюру только для image/*.
const ATTACHMENT_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.pdf': 'application/pdf',
};
const ATTACHMENT_NAME_LIMIT = 200;
const MONTHLY_ATTACHMENT = /^(\d{4}-(?:0[1-9]|1[0-2]))-([\w-]{12}-.+)$/u;

// Вложение чата после проверки: идентификатор для API и путь к файлу.
export interface ChatAttachment {
  file: string;
  path: string;
}

/**
 * Новый файл попадает в каталог UTC-месяца загрузки. Месяц в идентификаторе
 * позволяет найти файл без перебора папок и сохранить URL с одним сегментом.
 */
export async function storeChatAttachment(
  root: string,
  safeName: string,
  source: Readable & { readonly truncated?: boolean },
): Promise<ChatAttachment | null> {
  const month = new Date(Date.now()).toISOString().slice(0, 7);
  const id = randomBytes(9).toString('base64url');
  const name = `${id}-${safeName}`;

  await fs.mkdir(root, { recursive: true, mode: 0o700 });

  const base = await fs.realpath(root);
  const directory = path.join(base, month);

  await fs.mkdir(directory, { recursive: true, mode: 0o700 });

  if (!(await fs.lstat(directory)).isDirectory()) {
    throw new Error('invalid_chat_attachment_directory');
  }

  const temporary = path.join(directory, `.upload-${id}`);
  const handle = await fs.open(temporary, 'wx', 0o600);

  try {
    await pipeline(source, handle.createWriteStream({ flush: true }));

    if (source.truncated) {
      return null;
    }

    await fs.rename(temporary, path.join(directory, name));

    // Соседняя загрузка могла ещё не подтвердить первую папку месяца.
    if (process.platform !== 'win32') {
      await syncDirectory(directory);
      await syncDirectory(base);
      await syncDirectory(path.dirname(base));
    }

    return { file: `${month}-${name}`, path: path.join(root, month, name) };
  } finally {
    await handle.close().catch(() => {});
    await fs.rm(temporary, { force: true });
  }
}

/**
 * По идентификатору ищет обычный файл в прежнем корне или в месяце из идентификатора.
 * Конечный файл и каталог месяца должны лежать по построенному сервером пути.
 */
export async function resolveChatAttachment(
  root: string,
  token: unknown,
  { imageOnly = true } = {},
): Promise<ChatAttachment | null> {
  const file = String(token || '').trim();
  if (!root || !file || path.basename(file) !== file || (imageOnly && !IMAGE_EXTENSIONS.has(
    path.extname(file).toLowerCase(),
  ))) {
    return null;
  }

  const canonical = await fs.realpath(root).catch(() => null);

  if (!canonical) {
    return null;
  }

  const candidates = [path.join(canonical, file)];
  const [, month, name] = MONTHLY_ATTACHMENT.exec(file) ?? [];

  if (month && name) {
    candidates.push(path.join(canonical, month, name));
  }

  for (const candidate of candidates) {
    const entry = await fs.lstat(candidate).catch(() => null);

    if (entry?.isFile() && await fs.realpath(candidate).catch(() => null) === candidate) {
      return { file, path: candidate };
    }
  }

  return null;
}

/**
 * При скачивании открываем уже проверенное расположение и сверяем
 * дескриптор с текущим файлом. Размер ответа фиксируем до начала чтения.
 * За закрытие при обрыве отвечает поток, возвращённый HTTP-серверу.
 */
export async function openChatAttachment(file: string) {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let streaming = false;

  try {
    const stat = await handle.stat();
    const current = await fs.lstat(file);

    if (!stat.isFile() || !current.isFile() || stat.nlink !== 1 || stat.ino !== current.ino
      || stat.dev !== current.dev || await fs.realpath(file) !== file) {
      return null;
    }
    if (stat.size === 0) {
      return { size: 0, stream: Buffer.alloc(0) };
    }

    const stream = handle.createReadStream({ start: 0, end: stat.size - 1 });

    streaming = true;

    return { size: stat.size, stream };
  } finally {
    if (!streaming) {
      await handle.close();
    }
  }
}

/** Старый клиент сохранял абсолютный path; принимаем его только внутри того же root. */
export async function resolveLegacyChatAttachment(
  root: string,
  candidate: unknown,
): Promise<ChatAttachment | null> {
  const requested = String(candidate || '').trim();
  if (!root || !path.isAbsolute(requested) || !IMAGE_EXTENSIONS.has(
    path.extname(requested).toLowerCase(),
  )) {
    return null;
  }

  try {
    const [rootReal, entryStat] = await Promise.all([
      fs.realpath(root),
      fs.lstat(requested),
    ]);
    if (!entryStat.isFile() || entryStat.isSymbolicLink()) {
      return null;
    }
    const resolved = await fs.realpath(requested);
    const relative = path.relative(rootReal, resolved);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      return null;
    }
    return { file: path.basename(resolved), path: resolved };
  } catch {
    return null;
  }
}

/**
 * Блок вложений в prompt агента: пути файлов, которые он откроет сам. Одна формулировка
 * для обычного хода и уточнения, чтобы агент видел приложенное одинаково. Инструмент
 * разбора упоминается только у исполнителя с одноразовым входом изображений.
 */
export function chatAttachmentsBlock(
  paths: readonly string[],
  { vision = true }: { vision?: boolean } = {},
): string {
  if (!paths.length) {
    return '';
  }

  const list = paths.map((file) => `- ${file}`).join('\n');
  const fallback = vision
    ? 'Если read_image недоступен или отказал, вызови grigdesk_vision с action=describe '
      + 'и путём из списка — он опишет картинку текстом:'
    : 'Если инструмент чтения изображений недоступен, сообщи об этом человеку.';

  return '[Вложения]\nПользователь приложил файлы. Изображения открой подходящим инструментом '
    + `чтения изображений (Read или read_image — что доступно в этом окружении). ${fallback}\n`
    + `${list}\n[/Вложения]\n\n`;
}

/**
 * Запись вложения для окна: адрес строится по проверенному сервером имени файла.
 * Имя для показа отделено от имени на диске, MIME определяется по расширению файла.
 */
export function describeChatAttachment(file: string, name: unknown): InTurnAttachment {
  return {
    file,
    name: String(name || file).slice(0, ATTACHMENT_NAME_LIMIT),
    url: `/api/chat/attachment/${encodeURIComponent(file)}`,
    mime: ATTACHMENT_MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
  };
}

/**
 * В историю попадают только существующие вложения. Для уточнения любая
 * недоступная картинка отклоняет запрос, как и неподдерживаемый тип файла.
 */
export async function resolveMessageAttachments(
  root: string,
  value: unknown,
  { imageOnly = false } = {},
): Promise<InTurnAttachment[] | null> {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    return null;
  }

  const attachments: InTurnAttachment[] = [];

  for (const item of value as Array<{ file?: unknown; name?: unknown } | null>) {
    const resolved = await resolveChatAttachment(root, item?.file, { imageOnly });

    if (resolved) {
      attachments.push(describeChatAttachment(resolved.file, item?.name));
    } else if (imageOnly) {
      return null;
    }
  }

  return attachments;
}

export default resolveChatAttachment;
