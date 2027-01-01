import { execFile } from 'node:child_process';
import { constants, createWriteStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

import { isRecord } from '../../../../shared/lib/objects.ts';
import type { openChatMedia } from '../chat/media.ts';
import { SoundError } from './errors.ts';
import { BARS, MAX_BYTES, MAX_SECONDS, type TakeSource } from './takes.ts';

const decode = promisify(execFile);

/**
 * Декодер получает минимум окружения: путь к программам, домашний каталог и прокси,
 * как и пакет voice. Ключи облака и остальные настройки сервера в дочерний процесс
 * не переходят, поэтому вывод или дамп FFmpeg не может их раскрыть.
 */
export function decoderEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};

  for (const name of ['PATH', 'HOME', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']) {
    if (env[name] !== undefined) {
      result[name] = env[name];
    }
  }

  return result;
}

export type ChatAudioReader = (id: string, file: string) => ReturnType<typeof openChatMedia>;

/**
 * Открываем только обычную приватную запись. Нельзя начать раздачу или передать
 * в ролик другой файл, подменив дубль ссылкой либо изменив ожидаемый размер.
 */
export async function openAudio(file: string, expected?: number) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

  try {
    const stat = await handle.stat();

    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 44 || stat.size > MAX_BYTES
      || (expected !== undefined && stat.size !== expected)) {
      throw new SoundError('bad_audio');
    }

    return {
      size: stat.size,
      handle,
    };
  } catch (error) {
    await handle.close();

    throw error;
  }
}

/**
 * Уровни берутся из реальных отсчётов, для стерео учитываются оба канала.
 * В клиент передаём компактную огибающую, сам WAV загружается по требованию.
 */
function envelope(pcm: Buffer, frameBytes: number) {
  const bars = Array<number>(BARS).fill(0);
  const frames = pcm.length / frameBytes;

  for (let i = 0; i < BARS; i += 1) {
    const first = Math.floor(frames * i / BARS) * frameBytes;
    const end = Math.floor(frames * (i + 1) / BARS) * frameBytes;
    const step = frameBytes * Math.max(1, Math.floor((end - first) / frameBytes / 4096));
    let peak = 0;

    for (let pos = first; pos < end; pos += step) {
      peak = Math.max(peak, Math.abs(pcm.readInt16LE(pos)));

      if (frameBytes === 4) {
        peak = Math.max(peak, Math.abs(pcm.readInt16LE(pos + 2)));
      }
    }

    bars[i] = Math.round(100 * Math.sqrt(peak / 32768));
  }

  return bars;
}

/**
 * Проверяем RIFF до публикации. Длительность вычисляется из целых кадров PCM,
 * с учётом служебных чанков и выравнивания нечётных размеров до границы слова.
 */
export function inspectWave(data: Buffer) {
  if (data.length < 44 || data.toString('latin1', 0, 4) !== 'RIFF'
    || data.toString('latin1', 8, 12) !== 'WAVE' || data.readUInt32LE(4) !== data.length - 8) {
    throw new SoundError('bad_audio');
  }

  let rate = 0;
  let frameBytes = 0;
  let pcm: Buffer | undefined;
  let offset = 12;

  while (offset + 8 <= data.length) {
    const tag = data.toString('latin1', offset, offset + 4);
    const length = data.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + length;

    if (end > data.length) {
      throw new SoundError('bad_audio');
    }

    if (tag === 'fmt ') {
      if (rate || length < 16 || data.readUInt16LE(start) !== 1 || data.readUInt16LE(start + 14) !== 16) {
        throw new SoundError('bad_audio');
      }

      rate = data.readUInt32LE(start + 4);
      frameBytes = data.readUInt16LE(start + 2) * 2;

      if (rate < 8000 || rate > 192000 || ![2, 4].includes(frameBytes)
        || data.readUInt16LE(start + 12) !== frameBytes
        || data.readUInt32LE(start + 8) !== frameBytes * rate) {
        throw new SoundError('bad_audio');
      }
    } else if (tag === 'data') {
      if (pcm || !frameBytes || !length || length % frameBytes) {
        throw new SoundError('bad_audio');
      }

      pcm = data.subarray(start, end);
    }

    offset = end + length % 2;
  }

  if (!pcm || offset !== data.length) {
    throw new SoundError('bad_audio');
  }

  const durationMs = Math.round(1000 * pcm.length / (rate * frameBytes));

  if (!durationMs || durationMs > MAX_SECONDS * 1000) {
    throw new SoundError('bad_duration');
  }

  return {
    durationMs,
    peaks: envelope(pcm, frameBytes),
  };
}

/**
 * Ограничиваем чтение исходным размером даже при изменении файла параллельно.
 * Для публикации используем те же байты, на которых построена огибающая.
 */
export async function readWave(file: string, expected?: number) {
  const { handle, size } = await openAudio(file, expected);

  try {
    const data = Buffer.alloc(size);
    let offset = 0;

    while (offset < size) {
      const result = await handle.read(data, offset, size - offset, offset);

      if (!result.bytesRead) {
        throw new SoundError('bad_audio');
      }

      offset += result.bytesRead;
    }

    return {
      data,
      ...inspectWave(data),
    };
  } finally {
    await handle.close();
  }
}

const formats = new Map([
  ['audio/wav', 'wav'],
  ['audio/mpeg', 'mp3'],
  ['audio/flac', 'flac'],
  ['audio/ogg', 'ogg'],
  ['audio/mp4', 'mov'],
  ['audio/aac', 'aac'],
  ['audio/webm', 'matroska'],
  ['audio/aiff', 'aiff'],
  ['audio/amr', 'amr'],
  ['audio/x-caf', 'caf'],
  ['audio/x-ms-wma', 'asf'],
]);

/**
 * Готовый WAV Sound часто является PCM16. Для другого представления декодируем
 * проверенную копию с явным форматом, без сети, видео и переноса метаданных.
 */
async function convert(source: string, format: string, file: string, signal: AbortSignal) {
  try {
    await decode('ffmpeg', [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror',
      '-protocol_whitelist', 'file', '-f', format, '-i', source,
      '-map', '0:a:0', '-map_metadata', '-1', '-vn',
      '-t', String(MAX_SECONDS + 1), '-fs', String(MAX_BYTES + 1),
      '-acodec', 'pcm_s16le', '-ar', '48000', '-ac', '2', file,
    ], {
      timeout: 60_000,
      signal,
      env: decoderEnv(),
    });
  } catch (error) {
    if (signal.aborted) {
      throw new SoundError('cancelled', 499);
    }

    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new SoundError('decoder_missing', 503);
    }

    throw new SoundError('bad_audio');
  }
}

/**
 * Путь из карточки чата разрешает только штатный читатель этого чата. В хранилище
 * остаётся самостоятельная копия без адреса, истории разговора и связи с уборкой запуска.
 */
export async function importChatAudio(
  reader: ChatAudioReader | undefined,
  input: unknown,
  work: string,
  signal: AbortSignal,
): Promise<{ file: string; source: TakeSource }> {
  if (!reader || !isRecord(input) || typeof input.chatId !== 'string' || input.chatId.length > 200
    || typeof input.file !== 'string' || !input.chatId || !input.file
    || (input.kind !== 'speech' && input.kind !== 'effect' && input.kind !== 'music')) {
    throw new SoundError('bad_import');
  }

  const media = await reader(input.chatId, input.file);

  if (!media) {
    throw new SoundError('audio_unavailable', 404);
  }

  const format = formats.get(media.type);
  const file = path.join(work, 'chat.audio');

  if (!format || media.size > MAX_BYTES) {
    media.stream.destroy();

    throw new SoundError(media.size > MAX_BYTES ? 'audio_large' : 'bad_audio');
  }

  await pipeline(media.stream, createWriteStream(file, {
    flags: 'wx',
    mode: 0o600,
  }), { signal });

  const { size } = await stat(file);

  if (size !== media.size) {
    throw new SoundError('bad_audio');
  }

  const source: TakeSource = {
    kind: input.kind,
    title: Array.from(path.basename(input.file)).slice(0, 100).join(''),
    engine: 'chat',
    voice: '',
    pace: '',
    language: '',
    warning: false,
  };

  if (format === 'wav') {
    const handle = await open(file, 'r');

    try {
      const header = Buffer.alloc(36);

      await handle.read(header, 0, header.length, 0);

      if (header.toString('latin1', 12, 16) === 'fmt '
        && header.readUInt16LE(20) === 1 && header.readUInt16LE(34) === 16
        && [1, 2].includes(header.readUInt16LE(22))
        && header.readUInt32LE(24) >= 8000 && header.readUInt32LE(24) <= 192000) {
        return {
          file,
          source,
        };
      }
    } finally {
      await handle.close();
    }
  }

  const output = path.join(work, 'decoded.wav');

  await convert(file, format, output, signal);

  return {
    file: output,
    source,
  };
}
