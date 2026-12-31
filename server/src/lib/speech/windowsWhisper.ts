import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import type {
  SpeechInstallJob, SpeechInstallOperation,
} from '../../../../shared/media/speechInstallation.ts';
import { writeDurableFile } from '../durableFile.ts';
import { runCommand, type PluginCommandRunner } from '../packageInstall/runCommand.ts';
import { speechModelMissing, speechUnavailable } from './errors.ts';
import { GgmlCache } from './ggmlCache.ts';
import type { SpeechOptions } from './options.ts';
import type { SpeechReadiness } from './runtime.ts';

const MARKER = 'grigdesk-windows-whisper-v1\n';

/**
 * Qt присылает завершённый WAV с монофоническим PCM16, 16 кГц.
 * Проба загрузки весов использует такой же заголовок и секунду тишины.
 */
function wavHeader(bytes: number): Buffer {
  const header = Buffer.alloc(44);

  header.write('RIFF');
  header.writeUInt32LE(36 + bytes, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(bytes, 40);

  return header;
}

/**
 * Серверный комплект Windows содержит CPU-декодер. Установка активирует только
 * его собственную метку после проверки весов, удаление сохраняет кэш и словарь.
 */
export class WindowsWhisper {
  private readonly binary: string;
  private readonly marker: string;
  private readonly cache: GgmlCache;
  private readonly runner: PluginCommandRunner;
  private readonly shutdown = new AbortController();

  constructor(options: {
    rootDir: string;
    dataHome: string;
    mediaHfDir: string;
    cache?: GgmlCache;
    runner?: PluginCommandRunner;
  }) {
    this.binary = path.join(options.rootDir, 'runtime', 'whisper', 'whisper-cli.exe');
    this.marker = path.join(options.dataHome, 'state', 'speech-install', 'windows-whisper');
    this.cache = options.cache ?? new GgmlCache(options.mediaHfDir);
    this.runner = options.runner ?? runCommand;
  }

  async inspect() {
    const stat = await fs.lstat(this.marker).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        throw error;
      }

      return null;
    });
    const installed = Boolean(stat?.isFile() && stat.size === MARKER.length
      && await fs.readFile(this.marker, 'utf8') === MARKER);

    return { managed: !stat || installed, installed };
  }

  /**
   * Исполняемый файл без явной установки не включает распознавание.
   * Наличие выбранной модели общая диагностика проверяет отдельно.
   */
  async readiness(): Promise<SpeechReadiness> {
    const state = await this.inspect();
    const exe = await fs.lstat(this.binary).catch(() => null);
    // Отсутствие метки отключает все модели, включая уже скачанные.
    // Сам декодер при этом исправен. В чате предложим установить модель.
    const ready = state.managed && Boolean(exe?.isFile());

    return {
      environmentReady: ready,
      environmentChecks: [{ name: 'Whisper для Windows', ok: ready }],
      models: ready && state.installed ? await this.cache.statuses() : [],
      venvPython: '',
    };
  }

  /**
   * И скачанные веса, и прежний кэш проверяем через реальный запуск движка.
   * Для этого не нужны доступ к микрофону и пользовательская запись.
   */
  async install(operation: SpeechInstallOperation, model: string, signal: AbortSignal,
    stage: (value: SpeechInstallJob['stage']) => Promise<void>): Promise<void> {
    if (operation === 'uninstall') {
      if (!(await this.inspect()).installed) {
        throw new Error('Не найдена метка установки Whisper.');
      }

      await fs.unlink(this.marker);

      return;
    }

    await stage('model');
    await this.cache.prepare(model, signal, async (file) => {
      await stage('verification');

      const sample = path.join(path.dirname(this.marker), `check-${randomUUID()}.wav`);

      await fs.writeFile(sample, Buffer.concat([wavHeader(32_000), Buffer.alloc(32_000)]), { flag: 'wx' });

      try {
        await this.decode(file, sample, ['-l', 'en', '-bs', '1'], signal);
      } finally {
        await fs.rm(sample, { force: true });
      }
    });
    signal.throwIfAborted();
    await writeDurableFile(this.marker, MARKER);
  }

  /**
   * Только короткая запись из чата. Границы слов у однократной диктовки
   * отсутствуют, весь текст занимает один отрезок длительностью с запись.
   */
  async transcribe(file: string, speech: SpeechOptions, signal?: AbortSignal | null) {
    const model = await this.cache.lookup(speech.model);

    if (!model || !(await this.inspect()).installed) {
      throw speechModelMissing('Установите модель в настройках речи.');
    }

    const stat = await fs.stat(file);
    const size = stat.size - 44;

    if (!stat.isFile() || size < 3200 || size > (2 << 20) || size % 2 !== 0
      || !(await fs.readFile(file)).subarray(0, 44).equals(wavHeader(size))) {
      throw speechUnavailable('Для диктовки нужен WAV из чата GrigDesk.');
    }

    const args = ['-l', speech.language, '-bs', String(speech.beamSize)];
    const prompt = speech.hotwords.replace(/[\0\r\n]/g, ' ').trim().slice(0, 1024);

    if (prompt) {
      args.push('--prompt', prompt);
    }

    const text = await this.decode(model, file, args, signal);
    const duration = size / 32_000;

    return {
      transcript: {
        duration,
        segments: text ? [{
          text,
          start: 0,
          end: duration,
        }] : [],
        words: [],
        wordTimestamps: false,
        wordTimingStatus: 'not-requested',
        wordTimingReason: '',
      },
      execution: {
        engine: 'whisper',
        mode: 'one-shot',
        device: 'cpu',
      },
    };
  }

  /**
   * Сервер владеет всем Job Object до завершения команды. В дочернее окружение
   * не попадают ключи и настройки агентов, журнал установки не содержит расшифровку.
   */
  private async decode(model: string, audio: string, args: string[], signal?: AbortSignal | null) {
    const stop = this.shutdown.signal;
    const cancellation = signal ? AbortSignal.any([signal, stop]) : stop;
    const result = await this.runner(this.binary, [
      '-m', model, '-f', audio, '-ng', '-t', '4', '-np', '-nt', ...args,
    ], {
      cwd: path.dirname(this.binary),
      env: {
        SystemRoot: process.env.SystemRoot,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
      },
      timeoutMs: 115_000,
      signal: cancellation,
    });

    cancellation.throwIfAborted();

    if (result.code !== 0 || result.aborted || result.timedOut || result.signal || result.stdoutTruncated) {
      throw speechUnavailable('Не удалось запустить локальное распознавание речи.');
    }

    return result.stdout.trim().replace(/[\r\n]+/g, ' ');
  }

  close(): void {
    this.shutdown.abort();
  }
}
