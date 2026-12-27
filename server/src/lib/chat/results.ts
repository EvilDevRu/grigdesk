// Проверка подготовленных агентом файлов для карточек и скачивания.
// Путь приходит только из ссылки сообщения, а право доступа даёт реестр
// запусков конкретного чата, а не текущая рабочая папка или имя файла.
import { promises as fs } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

import resultFormats from '../../../../shared/chat/resultFormats.json' with { type: 'json' };
import { imageType } from './chatImages.ts';
import { chatMediaMIMEs, matchesMedia } from './media.ts';
import type { ChatArtifactRuns } from './artifactRuns.ts';

export const RESULT_PAGE_LIMIT = 40;
export const RESULT_TEXT_LIMIT = 128 * 1024 * 1024;
const RESULT_LIMITS: Record<string, number> = {
  image: 10_000_000,
  audio: 256 * 1024 * 1024,
  video: 1024 * 1024 * 1024,
  pdf: RESULT_TEXT_LIMIT,
  docx: RESULT_TEXT_LIMIT,
  xlsx: RESULT_TEXT_LIMIT,
  csv: RESULT_TEXT_LIMIT,
  json: RESULT_TEXT_LIMIT,
  zip: RESULT_TEXT_LIMIT,
};
const formats = resultFormats as Record<string, string>;
const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};
const DIRECT_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  json: 'application/json',
  zip: 'application/zip',
};

export interface ResultMeta {
  path: string;
  name: string;
  kind?: string;
  size: number;
  available: boolean;
  error?: string;
}

interface OpenedResult {
  info: {
    name: string;
    kind: string;
    mime: string;
    size: number;
  };
  handle: FileHandle;
}

/**
 * Пропускает только абсолютный нормализованный путь без служебных сегментов,
 * ссылок и схем. Реальную принадлежность чату проверяет ChatArtifactRuns.
 */
export function validResultPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096
    && path.isAbsolute(value) && path.normalize(value) === value
    && !/[\\\p{Cc}\p{Cf}]/u.test(value)
    && !/(?:^|\/)(?:\.{1,2}|\.git|\.state)(?:\/|$)/u.test(value)
    && !/^[^/]*:/u.test(value);
}

function zipMagic(header: Buffer) {
  return header.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
    || header.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
}

/**
 * Вид файла и его MIME определяются по расширению и первым байтам.
 * Расширение само по себе не даёт права выдать исполняемый HTML или скрипт.
 */
function detectType(requested: string, header: Buffer): { kind: string; mime: string } | null {
  const ext = path.extname(requested).slice(1).toLowerCase();
  const declared = formats[ext];

  if (declared === 'markdown' || declared === 'text') {
    return null;
  }

  if (declared === 'image') {
    const expected = IMAGE_MIME[ext];

    return expected && imageType(header) === expected ? { kind: 'image', mime: expected } : null;
  }

  if (declared === 'pdf') {
    const pdf = header.subarray(0, 5).toString('latin1') === '%PDF-';

    return pdf ? { kind: 'pdf', mime: DIRECT_MIME.pdf! } : null;
  }

  if (declared === 'docx' || declared === 'xlsx' || declared === 'zip') {
    return zipMagic(header) ? { kind: declared, mime: DIRECT_MIME[declared]! } : null;
  }

  if (declared === 'csv' || declared === 'json') {
    return header.includes(0) ? null : { kind: declared, mime: DIRECT_MIME[declared]! };
  }

  const media = chatMediaMIMEs(requested);

  if (media.video && matchesMedia(media.video, header)) {
    return { kind: 'video', mime: media.video };
  }

  if (media.audio && matchesMedia(media.audio, header)) {
    return { kind: 'audio', mime: media.audio };
  }

  return null;
}

/**
 * Называет ожидаемый вид по расширению до чтения файла. Неизвестный или
 * текстовый вид сюда не попадает — такие результаты отдают документы.
 */
function candidateKind(requested: string): string {
  const ext = path.extname(requested).slice(1).toLowerCase();
  const declared = formats[ext];

  if (declared) {
    return declared;
  }

  const media = chatMediaMIMEs(requested);

  // Вид нужен конкретный: пределы аудио и видео различаются в четыре раза.
  return media.video ? 'video' : media.audio ? 'audio' : '';
}

async function fail(handle: FileHandle, error: string) {
  await handle.close().catch(() => {});

  return { error };
}

/**
 * Открывает и проверяет один файл запуска. Возвращается только проверенный
 * дескриптор; при любом отказе он закрывается до выхода из функции.
 */
async function openResult(runs: ChatArtifactRuns, chatId: string,
  requested: unknown): Promise<OpenedResult | { error: string }> {
  if (!validResultPath(requested)) {
    return { error: 'unavailable' };
  }

  const handle = await runs.openFile(chatId, requested).catch(() => null);

  if (!handle) {
    return { error: 'unavailable' };
  }

  try {
    const candidate = candidateKind(requested);

    if (!candidate || candidate === 'markdown' || candidate === 'text') {
      return await fail(handle, candidate ? 'unsupported' : 'unavailable');
    }

    const stat = await handle.stat();

    if (!stat.isFile() || stat.nlink !== 1) {
      return await fail(handle, 'unavailable');
    }

    const limit = RESULT_LIMITS[candidate] || RESULT_TEXT_LIMIT;

    if (stat.size > limit) {
      return await fail(handle, 'too_large');
    }

    const actual = await fs.realpath(`/proc/self/fd/${handle.fd}`).catch(() => '');

    if (actual !== requested) {
      return await fail(handle, 'unavailable');
    }

    const header = Buffer.alloc(Math.min(stat.size, 4096));

    if (header.length) {
      const { bytesRead } = await handle.read(header, 0, header.length, 0);

      if (bytesRead !== header.length) {
        return await fail(handle, 'unavailable');
      }
    }

    const type = detectType(requested, header);

    if (!type) {
      return await fail(handle, 'unavailable');
    }

    const info = {
      name: path.basename(requested),
      kind: type.kind,
      mime: type.mime,
      size: stat.size,
    };

    return { info, handle };
  } catch {
    return await fail(handle, 'unavailable');
  }
}

/**
 * Метаданные для карточек: содержимое не читается целиком, дескриптор сразу
 * закрывается. Ошибка одной ссылки не мешает остальным файлам сообщения.
 */
export async function inspectResults(runs: ChatArtifactRuns, chatId: string,
  paths: unknown[]): Promise<ResultMeta[]> {
  const result: ResultMeta[] = [];

  for (const value of paths.slice(0, RESULT_PAGE_LIMIT)) {
    if (typeof value !== 'string' || !value) {
      const empty = {
        path: '',
        name: '',
        size: 0,
        available: false,
        error: 'unavailable',
      };

      result.push(empty);
      continue;
    }

    const opened = await openResult(runs, chatId, value);

    if ('error' in opened) {
      const missing = {
        path: value,
        name: path.basename(value),
        size: 0,
        available: false,
        error: opened.error,
      };

      result.push(missing);
      continue;
    }

    await opened.handle.close().catch(() => {});

    const found = {
      path: value,
      name: opened.info.name,
      kind: opened.info.kind,
      size: opened.info.size,
      available: true,
    };

    result.push(found);
  }

  return result;
}

/**
 * Отдаёт поток проверенного файла вместе с типом и размером. Поток владеет
 * дескриптором до конца передачи; размер уже подтверждён по открытому файлу.
 */
export async function openResultFile(runs: ChatArtifactRuns, chatId: string,
  requested: unknown): Promise<{ info: OpenedResult['info']; stream: Readable } | { error: string }> {
  const opened = await openResult(runs, chatId, requested);

  if ('error' in opened) {
    return opened;
  }

  const { info, handle } = opened;

  if (info.size === 0) {
    await handle.close().catch(() => {});

    return { info, stream: Readable.from([]) };
  }

  const stream = handle.createReadStream({
    start: 0,
    end: info.size - 1,
    autoClose: true,
  });

  return { info, stream };
}
