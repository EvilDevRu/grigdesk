import { existsSync } from 'node:fs';

import type { ProcessFailure } from '../media/ingest.ts';
import type { SpeechModelStatus } from './capabilities.ts';
import { SPEECH_LANGUAGES, SPEECH_MODEL_CATALOG, SPEECH_MODEL_IDS } from './catalog.ts';
import {
  scenarioSettings,
  type DriverDescription,
  type FileContext,
  type FileDriver,
  type FileSpeech,
  type SpeechDriver,
} from './driverContract.ts';
import type { ProbeContext, SpeechReadiness } from './driverStatus.ts';
import { isCudaRuntimeFailure, speechModelMissing, speechUnavailable } from './errors.ts';
import { normalizeSpeechOptions, resolveSpeechOptions } from './options.ts';
import { pythonEnv } from './pythonEnv.ts';

/**
 * Каталог доступен валидатору настроек до создания runtime. Опции описывают
 * разделы штатной формы, драйвер не отдаёт в окно разметку или обработчики.
 */
export const whisperDescription: DriverDescription = Object.freeze({
  api: 1,
  id: 'whisper',
  label: 'Whisper',
  scenarios: ['dictation', 'video'] as const,
  models: SPEECH_MODEL_IDS,
  defaultModel: 'medium',
  languages: SPEECH_LANGUAGES,
  options: ['quality', 'model', 'compute', 'dictionary', 'context', 'vad'],
  streaming: true,
  wordTimestamps: true,
});

/**
 * При отказе диагностики оставляем в форме весь список моделей.
 * Признак готовности требует подтверждения наличия файлов.
 */
function fallbackModels(): SpeechModelStatus[] {
  return Object.values(SPEECH_MODEL_CATALOG).map((model) => Object.freeze({
    modelId: model.modelId,
    repo: model.repo,
    revision: model.revision,
    cached: false,
    sizeMb: 0,
  }));
}

/**
 * Внешний Python и штатный venv проверяют окружение и наличие весов независимо.
 * Каждая из двух диагностик даёт собственную причину отказа.
 */
async function probeWhisper(context: ProbeContext): Promise<SpeechReadiness> {
  const env = context.pythonEnv();
  const [preflightResult, modelsResult] = await Promise.allSettled([
    context.preflight({
      pythonPath: context.pythonPath,
      env,
    }),
    context.probeSpeechModelCache({
      pythonPath: context.pythonPath,
      mediaHfDir: context.mediaHfDir,
      env,
    }),
  ]);
  const report = preflightResult.status === 'fulfilled'
    ? preflightResult.value
    : {
        ok: false,
        checks: [{
          name: 'диагностика media runtime',
          ok: false,
          fix: preflightResult.reason?.message || 'повторить проверку',
        }],
        venvPython: context.pythonPath,
      };

  const models = modelsResult.status === 'fulfilled' ? modelsResult.value : fallbackModels();
  const modelCacheCheck = modelsResult.status === 'rejected'
    ? Object.freeze({
        name: 'диагностика кэша моделей',
        ok: false,
        fix: modelsResult.reason?.message || 'повторить проверку',
      })
    : null;

  return Object.freeze({
    environmentReady: Boolean(report.ok) && !modelCacheCheck,
    environmentChecks: Object.freeze([
      ...(report.checks || []),
      ...(modelCacheCheck ? [modelCacheCheck] : []),
    ]),
    models: Object.freeze(models),
    venvPython: report.venvPython ?? context.pythonPath,
  });
}

/**
 * Все особенности окружения faster-whisper, включая повтор на CPU, остаются
 * на стороне драйвера. Транспорт видео знает только требуемый формат звука.
 */
async function whisperFile(speech: FileSpeech, context: FileContext): Promise<FileDriver> {
  if ('driverId' in speech) {
    throw new TypeError('Неверные параметры Whisper.');
  }

  const { mediaHfDir, pythonPath, transcribePath, progressFile, baseEnv, runner, signal } = context;

  return {
    format: 'wav',
    device: speech.device,
    /**
     * Проверяем путь до извлечения дорожки, чтобы человек сразу получил
     * указание на отсутствующее окружение, даже при длинной записи встречи.
     */
    async check() {
      if (!pythonPath || !existsSync(pythonPath)) {
        const reason = pythonPath ? 'python не найден по GRIGDESK_MEDIA_PYTHON (' + pythonPath + ')'
          : 'не задан GRIGDESK_MEDIA_PYTHON (путь к python из venv с faster-whisper)';

        throw speechUnavailable(
          'Распознавание речи не настроено: ' + reason + '. См. GET /api/media/doctor.',
        );
      }
    },
    /**
     * Отсутствие скачанной модели отличается от отсутствия пакета Python.
     * Клиент получает разные причины и может предложить нужное действие.
     */
    async decode(file) {
      const { buildTranscribeArgv, decodeSpeechTranscript } = await import('./transport.ts');
      const argv = buildTranscribeArgv({
        scriptPath: transcribePath,
        audioPath: file,
        options: speech,
        progressFile,
      });
      const env = pythonEnv({
        mediaHfDir,
        pythonPath,
        baseEnv,
      });

      try {
        const { out } = await runner(pythonPath, argv, {
          env,
          signal,
        });

        return decodeSpeechTranscript(JSON.parse(out), {
          wordTimestampsRequested: speech.wordTimestamps || Boolean(speech.initialPrompt),
        });
      } catch (error) {
        const failure = error as ProcessFailure;
        const details = [failure?.stderr, failure?.message].join('\n');

        if (/LocalEntryNotFoundError|appropriate cached snapshot|local_files_only.+(?:true|set)/i
          .test(details)) {
          throw speechModelMissing('Локальная модель ' + speech.model + ' не найдена в кэше', error);
        }

        if (/No module named ['"]faster_whisper|ModuleNotFoundError.+faster_whisper/i.test(details)) {
          throw speechUnavailable('В media-venv не установлен faster-whisper', error);
        }

        throw error;
      }
    },
  };
}

/**
 * Повтор на CPU сохраняет ключевые параметры исходной записи. Само задание
 * продолжает содержать выбор человека, факт повтора отмечается в результате.
 */
async function whisperFallback(speech: FileSpeech, error: unknown) {
  if ('driverId' in speech || speech.device !== 'auto' || !isCudaRuntimeFailure(error)) {
    return null;
  }

  return {
    speech: Object.freeze({
      ...speech,
      device: 'cpu',
      computeType: 'int8',
    }),
    execution: {
      engine: 'whisper',
      mode: 'detached',
      device: 'cpu',
      fallback: 'cuda_failed',
    },
  };
}

export const whisperDriver: SpeechDriver = {
  description: whisperDescription,
  resolve: (settings, scenario) => resolveSpeechOptions(scenarioSettings(settings, scenario), scenario),
  normalize: normalizeSpeechOptions,
  probe: probeWhisper,
  open: whisperFile,
  retry: whisperFallback,
  /**
   * Старые задания Whisper сохраняют исходные пути Python и те же переменные.
   * Остальным драйверам настройки venv и кэша Hugging Face не требуются.
   */
  worker({ mediaHfDir, pythonPath, transcribePath }, baseEnv) {
    const env = pythonEnv({
      mediaHfDir,
      pythonPath,
      baseEnv,
    });

    if (pythonPath) {
      env.GRIGDESK_MEDIA_PYTHON = pythonPath;
    }

    env.GRIGDESK_TRANSCRIBE_PY = transcribePath;

    return {
      runtime: {
        mediaHfDir,
        pythonPath,
        transcribePath,
      },
      env,
    };
  },
};
