import type {
  SpeechInstallJob,
  SpeechInstallOperation,
} from '../../../../shared/media/speechInstallation.ts';
import { isRecord } from '../../../../shared/lib/objects.ts';

import type { ProcessRunner } from '../media/ingest.ts';
import type { ProbeContext, SpeechReadiness } from './driverStatus.ts';
import type { SpeechOptions } from './options.ts';
import type { SpeechTranscript } from './transport.ts';

export type SpeechScenario = 'dictation' | 'video';

export interface DriverDescription {
  api: 1;
  id: string;
  label: string;
  scenarios: readonly SpeechScenario[];
  models: readonly string[];
  defaultModel: string;
  languages: readonly string[];
  options: readonly string[];
  streaming: boolean;
  wordTimestamps: boolean;
}

/**
 * Для старой записи встречи оставляем общий язык. Явно выбранный язык
 * встречи становится независимым от последующих правок диктовки.
 */
export function scenarioSettings(source: unknown, scenario: SpeechScenario): Record<string, unknown> {
  const values = isRecord(source) && isRecord(source.speech) ? source.speech : source;
  const settings = isRecord(values) ? values : {};

  if (scenario === 'video' && settings.videoLanguage != null) {
    return { ...settings, language: settings.videoLanguage };
  }

  return settings;
}

export interface DriverOptions {
  driverId: string;
  scenario: SpeechScenario;
  model: string;
  language: string;
  dictionary: string;
}

export type FileSpeech = SpeechOptions | DriverOptions;

export interface JobPaths {
  mediaHfDir: string;
  pythonPath: string;
  transcribePath: string;
}

export interface FileContext extends JobPaths {
  baseEnv: NodeJS.ProcessEnv;
  progressFile: string;
  signal?: AbortSignal;
  runner: ProcessRunner;
}

export interface FileDriver {
  format: 'wav' | 's16le';
  device: string;
  check(): Promise<void>;
  decode(file: string, offset: number): Promise<SpeechTranscript>;
}

export interface DriverInstaller {
  inspect(): Promise<{
    managed: boolean;
    installed: boolean;
  }>;
  install(
    operation: SpeechInstallOperation,
    model: string,
    signal: AbortSignal,
    stage: (value: SpeechInstallJob['stage']) => Promise<void>,
  ): Promise<void>;
}

/**
 * Схема старых заданий Whisper не содержит идентификатор. Для остальных
 * драйверов он обязателен и должен соответствовать проверенной модели.
 */
export interface SpeechDriver {
  description: DriverDescription;
  resolve(settings: unknown, scenario: SpeechScenario): FileSpeech;
  normalize(value: unknown, scenario: SpeechScenario): FileSpeech;
  open(speech: FileSpeech, context: FileContext): Promise<FileDriver>;
  probe(context: ProbeContext): Promise<SpeechReadiness>;
  worker?(paths: JobPaths, baseEnv: NodeJS.ProcessEnv): {
    runtime: Record<string, string>;
    env: NodeJS.ProcessEnv;
  };
  installer?(root: string, request: typeof fetch): Promise<DriverInstaller>;
  retry?(speech: FileSpeech, error: unknown): Promise<{
    speech: FileSpeech;
    execution: {
      engine: string;
      mode: string;
      device: string;
      fallback: string;
    };
  } | null>;
}
