import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

import pack from '../../../../../shared/media/tinyasr.json' with { type: 'json' };
import type { SpeechTranscriptSpan } from '../transport.ts';

type Operation = (...args: number[]) => number;

interface TinyExports {
  memory: WebAssembly.Memory;
  tinyasr_version: Operation;
  tinyasr_alloc: Operation;
  tinyasr_load: Operation;
  tinylid_load: Operation;
  tinylid_set_vad: Operation;
  tinylid_detect: Operation;
  tinyasr_file_new: Operation;
  tinyasr_file_set_context: Operation;
  tinyasr_file_push: Operation;
  tinyasr_file_next: Operation;
  tinyasr_file_finish: Operation;
  tinyasr_file_position: Operation;
}

/**
 * Воркер заново сверяет именно исполняемые байты. Даже при подмене файла
 * после диагностики в WebAssembly не попадёт неподтверждённый код.
 */
function readAsset(directory: string, id: keyof typeof pack.files): Buffer {
  const item = pack.files[id];
  const file = path.join(directory, path.basename(item.name));
  const info = lstatSync(file);

  if (!info.isFile() || info.size !== item.size) {
    throw new Error('Не найден файл TinyASR.');
  }

  const bytes = readFileSync(file);

  if (createHash('sha256').update(bytes).digest('hex') !== item.sha256) {
    throw new Error('Контрольная сумма файла TinyASR не совпадает.');
  }

  if (!('bytes' in item)) {
    return bytes;
  }

  const raw = gunzipSync(bytes, { maxOutputLength: item.bytes });

  if (raw.length !== item.bytes || createHash('sha256').update(raw).digest('hex') !== item.rawSha256) {
    throw new Error('Ошибка распаковки файла TinyASR.');
  }

  return raw;
}

/**
 * Одна приватная линейная память на файл, без WASI, сети и доступа к хосту.
 * Указатели принадлежат только этому воркеру и освобождаются при его выходе.
 */
export class TinyDecoder {
  private readonly api: TinyExports;
  private readonly model: number;
  private readonly error: number;
  private readonly samples: number;
  private readonly lid: number;
  private readonly candidates: number;
  private readonly language: number;
  private file = 0;

  constructor(directory: string, detect: boolean) {
    const module = new WebAssembly.Module(new Uint8Array(readAsset(directory, 'wasm')));
    const instance = new WebAssembly.Instance(module, { env: { now: () => performance.now() / 1000 } });

    this.api = instance.exports as unknown as TinyExports;

    if (this.api.tinyasr_version() !== pack.abi) {
      throw new Error('Неподдерживаемая версия TinyASR.');
    }

    this.error = this.allocate(512);
    this.samples = this.allocate(30 * 16_000 * 4);
    this.language = this.allocate(32);
    this.candidates = this.string(pack.languages.join(','));

    const model = this.push(readAsset(directory, 'model'));
    const vad = this.push(readAsset(directory, 'vad'));

    this.model = this.api.tinyasr_load(...model, ...vad, this.error, 512);

    if (!this.model) {
      throw new Error('Ошибка загрузки модели TinyASR.');
    }

    this.lid = detect ? this.api.tinylid_load(...this.push(readAsset(directory, 'lid'))) : 0;

    if (detect && (!this.lid || this.api.tinylid_set_vad(this.lid, ...vad) !== 0)) {
      throw new Error('Ошибка загрузки модели определения языка.');
    }
  }

  private allocate(size: number): number {
    const pointer = this.api.tinyasr_alloc(size);

    if (!pointer) {
      throw new Error('Недостаточно памяти для TinyASR.');
    }

    return pointer;
  }

  private push(value: Buffer): [number, number] {
    const pointer = this.allocate(value.length);

    new Uint8Array(this.api.memory.buffer, pointer, value.length).set(value);

    return [pointer, value.length];
  }

  private string(text: string): number {
    return this.push(Buffer.from(text + '\0'))[0];
  }

  /**
   * Вызов декодера может увеличить память и отсоединить прежний ArrayBuffer.
   * Взятый у C API результат читаем до следующего вызова.
   */
  private read(pointer: number): string {
    const bytes = Buffer.from(this.api.memory.buffer, pointer);
    const end = bytes.indexOf(0);

    if (end < 0) {
      throw new Error('Повреждён ответ TinyASR.');
    }

    return bytes.toString('utf8', 0, end);
  }

  private audio(bytes: Buffer): number {
    const samples = new Float32Array(this.api.memory.buffer, this.samples, bytes.length / 2);

    for (let index = 0; index < samples.length; index++) {
      samples[index] = bytes.readInt16LE(index * 2) / 32768;
    }

    return samples.length;
  }

  /**
   * Определяем один язык на всю запись среди поддерживаемых установленным пакетом.
   * Тишина в начале означает, что нужно прочитать следующий блок.
   */
  detect(bytes: Buffer): string | null {
    const count = this.audio(bytes);
    const result = this.api.tinylid_detect(
      this.lid, this.samples, count, this.candidates, this.language, 32, 0,
    );

    if (result === 0) {
      return null;
    }

    const language = this.read(this.language);

    if (result !== 1 || !pack.languages.includes(language)) {
      throw new Error('Не удалось определить язык записи.');
    }

    return language;
  }

  /**
   * Словарь является текстовой подсказкой модели. Исправление уже распознанных
   * фраз по подстроке испортило бы исходные слова и временные границы.
   */
  start(language: string, dictionary: string) {
    this.file = this.api.tinyasr_file_new(this.model, this.string(language), 4, this.error, 512);

    if (!this.file) {
      throw new Error('TinyASR не поддерживает выбранный язык.');
    }

    if (dictionary) {
      this.api.tinyasr_file_set_context(this.file, 0, 0, this.string(dictionary), 0);
    }
  }

  /**
   * Декодер может вернуть несколько блоков за один вызов, особенно в конце.
   * Оставшиеся данные обязательно вычитываем после последнего фрагмента PCM.
   */
  drain(bytes: Buffer | null, words: SpeechTranscriptSpan[]): number {
    if (bytes) {
      this.api.tinyasr_file_push(this.file, this.samples, this.audio(bytes));
    } else {
      this.api.tinyasr_file_finish(this.file);
    }

    for (;;) {
      const result = this.api.tinyasr_file_next(this.file);

      if (!result) {
        break;
      }

      words.push(...JSON.parse(this.read(result)));
    }

    return this.api.tinyasr_file_position(this.file);
  }
}
