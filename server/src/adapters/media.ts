// MediaAdapter — локальное распознавание речи из видео/аудио.
// Движок выбирается независимо от диктовки и сохраняется в задании.
// ingest сразу возвращает jobId, статус читается поллингом (файлы в mediaDir/jobs).
import path from 'node:path';
import { cutClipAt, extractFramesAt } from '../lib/media/ingest.ts';
import { SpeechRuntime } from '../lib/speech/runtime.ts';

export class MediaAdapter {
  readonly speechRuntime: SpeechRuntime;

  readonly mediaDir: string;

  readonly jobsDir: string;

  constructor({
    mediaDir,
    speechRuntime = null,
    speech = null,
    mediaHfDir = undefined,
    pythonPath = undefined,
    transcribePath = undefined,
  }: {
    mediaDir?: string;
    speechRuntime?: SpeechRuntime | null;
    speech?: SpeechRuntime | null;
    mediaHfDir?: string;
    pythonPath?: string;
    transcribePath?: string;
  }) {
    this.speechRuntime = speechRuntime || speech || new SpeechRuntime({
      mediaDir: String(mediaDir),
      mediaHfDir,
      pythonPath,
      transcribePath,
    });
    this.mediaDir = mediaDir || this.speechRuntime.mediaDir;
    this.jobsDir = this.speechRuntime.jobsDir || path.join(this.mediaDir, 'jobs');
  }

  /**
   * Экран встреч показывает состояние движка записи и инструментов извлечения
   * звука. Состояние диктовки остаётся доступным в полном снимке настроек.
   */
  async doctor() {
    const report = await this.speechRuntime.meetingCapabilities();
    const video = report.video as {
      ready: boolean;
      reason: string | null;
      checks: unknown[];
    } | undefined;

    if (!video) {
      return report;
    }

    return {
      ...report,
      ...video,
      ok: video.ready,
      local: {
        ready: video.ready,
        reason: video.reason,
        checks: video.checks,
      },
    };
  }

  capabilities(options?: { refresh?: boolean }) { return this.speechRuntime.capabilities(options); }

  /** Короткий one-shot путь диктовки через тот же runtime. */
  transcribe(options: Parameters<SpeechRuntime['transcribe']>[0]) {
    return this.speechRuntime.transcribe(options);
  }

  /** Запуск распознавания в фоне → { jobId }. */
  ingest({
    filePath,
    model = null,
    videoModel = null,
    lang = null,
    language = null,
    frames = 0,
    settings = null,
    speechSettings = null,
    options = null,
  }: {
    filePath: string;
    model?: string | null;
    videoModel?: string | null;
    lang?: string | null;
    language?: string | null;
    frames?: number;
    settings?: Record<string, unknown> | null;
    speechSettings?: Record<string, unknown> | null;
    options?: unknown;
  }): { jobId: string } {
    const source = (settings?.speech || settings || speechSettings || {}) as Record<string, unknown>;
    const mergedSettings = {
      ...this.speechRuntime.settings,
      ...source,
      ...(model || videoModel ? { videoModel: videoModel || model } : {}),
      ...(language || lang ? {
        language: language || lang,
        videoLanguage: language || lang,
      } : {}),
    };
    const { jobId } = this.speechRuntime.startVideoJob({
      filePath,
      frames,
      settings: mergedSettings,
      options,
    });
    return { jobId };
  }

  /** Статус/результат job по jobId. */
  status(jobId: string) { return this.speechRuntime.readVideoJob(jobId); }

  /** Извлечь кадры в указанные секунды. */
  extractFrames({ filePath, seconds, name }: {
    filePath: string;
    seconds: number[];
    name?: string;
  }) {
    const destDir = path.join(this.mediaDir, `frames-${name || Date.now()}`);
    return extractFramesAt({ filePath, seconds, destDir });
  }

  /** Куда ложатся сами записи. Одно имя каталога на загрузку, уборку и подсчёт места. */
  get uploadsDir() { return path.join(this.mediaDir, 'uploads'); }

  /** Корень кадров встреч. Наружу отдаётся имя внутри него, а не путь. */
  get framesRoot() { return path.join(this.mediaDir, 'meeting-frames'); }

  /**
   * Кадры одного разбора встречи. Все части пишут в общий каталог разбора, поэтому
   * имя несёт номер части: у частей секунды локальные и совпадают между собой.
   */
  meetingFrames({ filePath, seconds, run, part = 0 }: {
    filePath: string;
    seconds: number[];
    run: string;
    part?: number;
  }) {
    return extractFramesAt({
      filePath,
      seconds,
      destDir: path.join(this.framesRoot, run),
      prefix: `p${part}-`,
    });
  }

  /** Корень фрагментов записи. Наружу, как и у кадров, отдаётся имя внутри него. */
  get clipsRoot() { return path.join(this.mediaDir, 'meeting-clips'); }

  /**
   * Кусок записи вокруг места задачи. Номер части в имени обязателен по той же причине,
   * что и у кадров: секунды у частей локальные и совпадают между собой.
   */
  meetingClip({ filePath, from, seconds, run, part = 0 }: {
    filePath: string;
    from: number;
    seconds: number;
    run: string;
    part?: number;
  }) {
    return cutClipAt({
      filePath,
      from,
      seconds,
      destDir: path.join(this.clipsRoot, run),
      prefix: `p${part}-`,
    });
  }
}
