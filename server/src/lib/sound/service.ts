import { promises as fs } from 'node:fs';
import path from 'node:path';

import { readTextOrNull, withWorkDirectory } from '../../../../shared/node/files.ts';
import { writeDurableFile } from '../durableFile.ts';
import type { VoiceEngine } from '../showcase/voice/contract.ts';
import { createSerialQueue } from '../trackers/serialQueue.ts';
import { importChatAudio, openAudio, readWave, type ChatAudioReader } from './audio.ts';
import { SoundError } from './errors.ts';
import { MAX_BYTES, MAX_TAKES, readTakes, TAKE_ID, type Take } from './takes.ts';
import { synthesize, voiceCatalog } from './voices.ts';

interface SoundOptions {
  directory: string;
  engines: VoiceEngine[];
  preferred: () => string;
}

const MAX_STORAGE = 2 * 1024 * 1024 * 1024;
const TAKE_FILE = /^[a-f0-9]{32}\.wav$/u;

/**
 * Серверная библиотека общая для окон этой машины. Список обновляется атомарно
 * после публикации WAV, синтез и копирование никогда не держат очередь метаданных.
 */
export function createSoundService({ directory, engines, preferred }: SoundOptions) {
  const index = path.join(directory, 'library.json');
  const update = createSerialQueue();
  let active: AbortController | null = null;
  let reader: ChatAudioReader | undefined;
  let swept = false;

  function connectChat(open: ChatAudioReader) {
    reader = open;
  }

  function cancel() {
    active?.abort();
  }

  /**
   * Только идентификатор фиксированной формы попадает в имя файла. В том числе
   * при повреждении индекса нельзя подставить в удаление сохранённую строку пути.
   */
  function audioPath(id: unknown) {
    if (typeof id !== 'string' || !TAKE_ID.test(id)) {
      throw new SoundError('bad_take');
    }

    return path.join(directory, id + '.wav');
  }

  /**
   * Обрыв между записью WAV и публикацией индекса оставляет файл без записи, а
   * квота считает только индекс. Такие файлы убираем. С проверкой занятости файл
   * удаляем лишь когда ни один синтез не держит свой ещё не опубликованный дубль.
   */
  async function sweep(takes: Take[], guard: boolean) {
    const names = await fs.readdir(directory).catch(() => [] as string[]);
    const known = new Set(takes.map((item) => item.id + '.wav'));

    for (const name of names) {
      if (!TAKE_FILE.test(name) || known.has(name) || (guard && active !== null)) {
        continue;
      }

      // Неудачная уборка не должна закрывать чтение списка: файл останется до следующего раза.
      await fs.rm(path.join(directory, name), {
        force: true,
      }).catch(() => undefined);
    }
  }

  /**
   * Отсутствие каталога нормально при первом открытии. Повреждение не выдаём
   * за пустую библиотеку, иначе следующая запись затрёт прежние ссылки.
   */
  async function list(): Promise<Take[]> {
    const raw = await readTextOrNull(index);
    const takes = raw === null ? [] : readTakes(JSON.parse(raw));

    if (!swept) {
      swept = true;
      await sweep(takes, true);
    }

    return takes;
  }

  function publish(takes: Take[]) {
    return writeDurableFile(index, JSON.stringify(takes));
  }

  /**
   * Лимит проверяем с запасом на самый большой новый файл до расхода квоты.
   * Даже незакреплённые дубли удаляет только человек явной командой.
   */
  function checkSpace(takes: Take[]) {
    const total = takes.reduce((sum, item) => sum + item.size, 0);

    if (takes.length >= MAX_TAKES || total + MAX_BYTES > MAX_STORAGE) {
      throw new SoundError('library_full', 409);
    }
  }

  /**
   * Одновременный запуск не ставим в очередь платных вызовов. Повтор того же
   * запроса после потери успешного ответа только находит уже опубликованный дубль.
   */
  async function create(id: string, input: unknown, fromChat: boolean) {
    const file = audioPath(id);

    if (active) {
      throw new SoundError('sound_busy', 409);
    }

    const controller = new AbortController();
    const { signal } = controller;

    active = controller;

    try {
      const current = await list();

      if (current.some((item) => item.id === id)) {
        return {
          takes: current,
          selected: id,
        };
      }

      // Наш дубель ещё не записан, а другой синтез исключён занятостью выше.
      await sweep(current, false);
      checkSpace(current);

      await fs.mkdir(directory, {
        recursive: true,
        mode: 0o700,
      });

      return await withWorkDirectory(directory, async (work) => {
        signal.throwIfAborted();

        const result = fromChat
          ? await importChatAudio(reader, input, work, signal)
          : await synthesize(engines, input, work, signal);

        if (path.dirname(result.file) !== work) {
          throw new SoundError('bad_audio');
        }

        const { data, peaks, durationMs } = await readWave(result.file);
        const take: Take = {
          ...result.source,
          id,
          createdAt: new Date().toISOString(),
          saved: false,
          size: data.length,
          durationMs,
          peaks,
        };

        signal.throwIfAborted();
        await writeDurableFile(file, data);

        const takes = await update(async () => {
          const latest = [take, ...await list()];

          await publish(latest);

          return latest;
        });

        return {
          takes,
          selected: id,
        };
      });
    } finally {
      active = null;
    }
  }

  /**
   * Сохранение и удаление меняют только указанную запись. Вставленный в сцену
   * файл принадлежит уже ролику, очистка библиотеки на него не влияет.
   */
  function change(id: string, saved: boolean | null) {
    return update(async () => {
      const file = audioPath(id);
      const takes = await list();
      const position = takes.findIndex((item) => item.id === id);
      const item = takes[position];

      if (!item) {
        throw new SoundError('take_missing', 404);
      }

      if (saved === null) {
        takes.splice(position, 1);
      } else {
        item.saved = saved;
      }

      await publish(takes);

      if (saved === null) {
        await fs.rm(file, { force: true });
        await sweep(takes, true);
      }

      return { takes };
    });
  }

  /**
   * И скачивание, и установка записи в сцену читают ограниченный поток с одного
   * открытого дескриптора. Удаление дубля в другом окне не подменит его содержимое.
   */
  async function audio(id: string, forNarration = false) {
    const file = audioPath(id);
    const item = (await list()).find((take) => take.id === id);

    if (!item) {
      throw new SoundError('take_missing', 404);
    }

    if (forNarration && item.kind !== 'speech') {
      throw new SoundError('bad_audio');
    }

    const opened = await openAudio(file, item.size).catch(() => null);

    if (!opened) {
      throw new SoundError('take_missing', 404);
    }

    return {
      size: opened.size,
      preview: {
        engine: item.engine,
        voice: item.voice,
        peaks: item.peaks,
      },
      stream: opened.handle.createReadStream({ end: opened.size - 1 }),
    };
  }

  return {
    connectChat,
    cancel,
    list,
    catalog: () => voiceCatalog(engines, preferred()),
    create,
    change,
    audio,
  };
}

export type SoundService = ReturnType<typeof createSoundService>;
