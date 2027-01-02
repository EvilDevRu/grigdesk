import {
  closeSync,
  fstatSync,
  openSync,
  readSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';

import type { SpeechTranscriptSpan } from '../transport.ts';
import { TinyDecoder } from './decoder.ts';
import type { TinyRequest } from './run.ts';

const second = 32_000;

type Word = SpeechTranscriptSpan & { join?: boolean };

/**
 * Для часовой встречи держим в памяти только одно окно PCM и текст.
 * Чтение по позиции позволяет после определения языка заново начать с нуля.
 */
function* chunks(fd: number, offset: number, bytes: number, seconds: number) {
  const block = Buffer.alloc(second * seconds);

  for (let cursor = 0; cursor < bytes;) {
    const length = Math.min(block.length, bytes - cursor);
    let read = 0;

    while (read < length) {
      const count = readSync(fd, block, read, length - read, offset + cursor + read);

      if (!count) {
        throw new Error('Запись оборвалась во время распознавания.');
      }

      read += count;
    }

    cursor += length;

    yield block.subarray(0, length);
  }
}

/**
 * Временные границы принадлежат модели. При склейке слова или наложении меток
 * объединяем соседние интервалы без выдуманных времён между ними.
 */
function transcript(raw: Word[], duration: number, language: string) {
  const words: SpeechTranscriptSpan[] = [];
  const segments: SpeechTranscriptSpan[] = [];

  for (const word of raw) {
    const last = words.at(-1);
    const start = Math.max(0, word.start);
    const end = Math.min(duration, word.end);
    const text = word.text.trim();

    if (!text) {
      continue;
    }

    if (last && (word.join || start < last.end || end <= start)) {
      last.text += (word.join ? '' : ' ') + text;
      last.end = Math.max(last.end, end);
    } else if (end > start) {
      words.push({
        start,
        end,
        text,
      });
    }
  }

  for (const word of words) {
    const last = segments.at(-1);

    if (last && word.start - last.end < 0.9 && word.end - last.start < 15 && !/[.!?…]$/u.test(last.text)) {
      last.text += ' ' + word.text;
      last.end = word.end;
    } else {
      segments.push({ ...word });
    }
  }

  return {
    duration,
    language,
    segments,
    words,
    word_timestamps: true,
  };
}

/**
 * Записываем только число обработанных секунд. Временный файл
 * предотвращает чтение неполного JSON при параллельном опросе.
 */
function progress(file: string, done: number, total: number) {
  try {
    writeFileSync(file + '.tmp', JSON.stringify({
      done: Math.min(total, done),
      total,
    }));
    renameSync(file + '.tmp', file);
  } catch {
    // Как и у Whisper, сбой индикатора не должен прерывать расшифровку.
  }
}

/**
 * Проверка установки загружает все три модели и декодирует секунду тишины.
 * Рабочий режим дополнительно выбирает язык по первым блокам с речью.
 */
function recognize({ directory, source }: TinyRequest) {
  const decoder = new TinyDecoder(directory, !source || source.language === 'auto');
  const words: Word[] = [];

  if (!source) {
    decoder.start('ru', '');
    decoder.drain(Buffer.alloc(second), words);
    decoder.drain(null, words);

    return transcript(words, 1, 'ru');
  }

  const fd = openSync(source.file, 'r');

  try {
    const size = fstatSync(fd).size - source.offset;
    const duration = size / second;
    let language = source.language;

    if (size <= 0 || size % 2 !== 0) {
      throw new Error('Повреждены данные PCM.');
    }

    if (language === 'auto') {
      for (const block of chunks(fd, source.offset, size, 30)) {
        const result = decoder.detect(block);

        if (result) {
          language = result;
          break;
        }
      }

      if (language === 'auto') {
        return transcript([], duration, '');
      }
    }

    decoder.start(language, source.dictionary);

    for (const block of chunks(fd, source.offset, size, 5)) {
      const position = decoder.drain(block, words);

      if (source.progressFile) {
        progress(source.progressFile, position, duration);
      }
    }

    decoder.drain(null, words);

    if (source.progressFile) {
      progress(source.progressFile, duration, duration);
    }

    return transcript(words, duration, language);
  } finally {
    closeSync(fd);
  }
}

parentPort?.postMessage(recognize(workerData));
