import { constants, promises as fs } from 'node:fs';
import path from 'node:path';

import audioFormats from '../../../../shared/chat/audioFormats.json' with { type: 'json' };
import videoFormats from '../../../../shared/chat/videoFormats.json' with { type: 'json' };
import type { GrigDeskConfig } from '../../config.ts';
import type { ChatArtifactRuns } from './artifactRuns.ts';
import { isWithinChatImageRoot as inside } from './chatImages.ts';
import type { ResolvedWorkdir } from './workdir.ts';

export const CHAT_AUDIO_LIMIT = 256 * 1024 * 1024;
export const CHAT_VIDEO_LIMIT = 1024 * 1024 * 1024;
const audioTypes = new Map(Object.entries(audioFormats));
const videoTypes = new Map(Object.entries(videoFormats));

/**
 * Типы медиа по расширению имени: для Webm возможны обе дорожки одновременно,
 * поэтому результат — пара необязательных MIME, а не один тип.
 */
export function chatMediaMIMEs(filePath: string) {
  const ext = path.extname(filePath).slice(1).toLowerCase();

  return {
    audio: audioTypes.get(ext),
    video: videoTypes.get(ext),
  };
}

const asf = Buffer.from('3026b2758e66cf11a6d900aa0062ce6c', 'hex');
const asfAudio = Buffer.from('409e69f84d5bcf11a8fd00805f5c442b', 'hex');
const asfVideo = Buffer.from('c0ef19bc4d5bcf11a8fd00805f5c442b', 'hex');

interface MediaSource {
  chatId: string;
  runs: ChatArtifactRuns | null;
  config: GrigDeskConfig;
  workspace: () => Promise<ResolvedWorkdir>;
}

/**
 * Четыре заголовка подряд отличают транспортный поток от исходника TypeScript.
 * В M2TS перед каждым пакетом есть четыре байта с меткой времени.
 */
function transportStream(header: Buffer, stride: number): boolean {
  if (header.length < 4 * stride) {
    return false;
  }

  for (let pos = stride - 188; pos < 4 * stride; pos += stride) {
    if (header[pos] !== 0x47 || (header.readUInt8(pos + 3) & 0x30) === 0) {
      return false;
    }
  }

  return true;
}

/**
 * Расширение само по себе не даёт права получить содержимое файла.
 * В WebM отдельно распознаём звук без картинки и ролик с видеодорожкой.
 */
export function matchesMedia(type: string, header: Buffer): boolean {
  const data = header.toString('latin1');

  switch (type) {
    case 'audio/wav':
      return /^(RIFF|RF64|RIFX)/u.test(data) && data.slice(8, 12) === 'WAVE';
    case 'audio/mpeg':
      return /^ID3[\x02-\x04][^\xff][\s\S][\x00-\x7f]{4}/u.test(data)
        || header[0] === 255 && (header.readUInt8(1) & 0xe6) === 0xe2 && (header.readUInt8(1) & 0x18) !== 8;
    case 'audio/flac':
      return data.startsWith('fLaC');
    case 'audio/ogg':
      return data.startsWith('OggS') && /OpusHead|\x01vorbis|Speex   |\x7fFLAC/u.test(data);
    case 'audio/aac':
      return data.startsWith('ADIF') || header[0] === 255 && (header.readUInt8(1) & 0xf6) === 0xf0;
    case 'audio/mp4':
      return data.slice(4, 8) === 'ftyp' && /^(M4[AB] |isom|iso[2-9]|mp4[12])/u.test(data.slice(8));
    case 'audio/aiff':
      return data.startsWith('FORM') && /^AIF[FC]/u.test(data.slice(8));
    case 'audio/amr':
      return data.startsWith('#!AMR\n') || data.startsWith('#!AMR-WB\n');
    case 'audio/x-caf':
      return data.startsWith('caff\0\x01') && data.slice(8, 12) === 'desc';
    case 'audio/x-ms-wma':
      return header.subarray(0, asf.length).equals(asf) && header.includes(asfAudio)
        && !header.includes(asfVideo);
    case 'audio/webm':
      return data.startsWith('\x1a\x45\xdf\xa3') && data.includes('webm')
        && /A_(OPUS|VORBIS)/u.test(data) && !/V_(VP8|VP9|AV1)/u.test(data);
    case 'video/webm':
      return data.startsWith('\x1a\x45\xdf\xa3') && data.includes('webm') && /V_(VP8|VP9|AV1)/u.test(data);
    case 'video/x-matroska':
      return data.startsWith('\x1a\x45\xdf\xa3') && data.includes('matroska') && data.includes('V_');
    case 'video/mp4':
      return data.slice(4, 8) === 'ftyp'
        && /^(isom|iso[2-9]|mp4[12]|M4V |avc1|dash|MSNV)/u.test(data.slice(8));
    case 'video/quicktime':
      return data.slice(4, 12) === 'ftypqt  ';
    case 'video/3gpp':
      return data.slice(4, 11) === 'ftyp3gp';
    case 'video/3gpp2':
      return /^ftyp3g2[abc]/u.test(data.slice(4, 12));
    case 'video/x-msvideo':
      return data.startsWith('RIFF') && data.slice(8, 12) === 'AVI ';
    case 'video/mpeg':
      return data.startsWith('\x00\x00\x01\xba') || data.startsWith('\x00\x00\x01\xb3');
    case 'video/mp2t':
      return transportStream(header, 188) || transportStream(header, 192);
    case 'video/x-ms-wmv':
    case 'video/x-ms-asf':
      return header.subarray(0, asf.length).equals(asf) && header.includes(asfVideo);
    case 'video/x-flv':
      return data.startsWith('FLV\x01') && (header[4] === 1 || header[4] === 5);
    case 'video/x-f4v':
      return data.slice(4, 12) === 'ftypf4v ';
    case 'video/ogg':
      return data.startsWith('OggS') && data.includes('\x80theora');
    default:
      return false;
  }
}

/**
 * Папка запуска принадлежит конкретному чату, даже если его рабочая папка
 * охватывает всё хранилище. Отказ реестра нельзя обойти вторым способом чтения.
 */
async function openMediaSource(source: MediaSource, name: string) {
  const { config, runs, chatId } = source;
  const managed = path.isAbsolute(name) && runs ? await runs.openFile(chatId, name) : null;

  if (managed) {
    return { file: managed, expected: name };
  }

  const workspace = await source.workspace();
  const file = path.resolve(workspace.cwd, name);
  const roots = [workspace.cwd, ...workspace.extraDirs];
  const hidden = [config.artifactsDir, config.chatsDir, config.dataStateDir, config.mobileDir];

  if (!roots.some((root) => inside(file, root)) || /\/\.(?:git|state)\//u.test(file)) {
    return null;
  }

  for (const dir of hidden) {
    if (dir && (inside(file, dir) || inside(file, await fs.realpath(dir).catch(() => dir)))) {
      return null;
    }
  }

  if (await fs.realpath(file) !== file) {
    return null;
  }

  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

  return { file: handle, expected: file };
}

/**
 * Даже при замене пути между проверками отдаём только проверенный дескриптор.
 * Поток владеет им до завершения или обрыва, рост за границу размера не передаётся.
 */
export async function openChatMedia(source: MediaSource, requested: unknown, audioOnly = false) {
  if (typeof requested !== 'string' || Buffer.byteLength(requested) > 4096
    || /[\\\p{Cc}\p{Cf}]|(?:^|\/)(?:\.{1,2}|\.git|\.state)\//u.test(requested)
    || path.normalize(requested) !== requested || /^[^/]*:/u.test(requested)) {
    return null;
  }

  const ext = path.extname(requested).slice(1).toLowerCase();
  const audio = audioTypes.get(ext);
  const video = audioOnly ? undefined : videoTypes.get(ext);

  if (!audio && !video) {
    return null;
  }

  const opened = await openMediaSource(source, requested).catch(() => null);

  if (!opened) {
    return null;
  }

  const { file, expected } = opened;
  let streaming = false;

  try {
    const stat = await file.stat();

    const limit = video ? CHAT_VIDEO_LIMIT : CHAT_AUDIO_LIMIT;

    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 12 || stat.size > limit) {
      return null;
    }

    if (await fs.realpath('/proc/self/fd/' + file.fd) !== expected) {
      return null;
    }

    const header = Buffer.alloc(Math.min(stat.size, 4096));
    const { bytesRead } = await file.read(header, 0, header.length, 0);

    const type = video && matchesMedia(video, header) ? video
      : audio && stat.size <= CHAT_AUDIO_LIMIT && matchesMedia(audio, header) ? audio : null;

    if (bytesRead !== header.length || !type) {
      return null;
    }

    const stream = file.createReadStream({ start: 0, end: stat.size - 1 });

    streaming = true;

    return {
      type,
      size: stat.size,
      stream,
    };
  } catch {
    return null;
  } finally {
    if (!streaming) {
      await file.close();
    }
  }
}
