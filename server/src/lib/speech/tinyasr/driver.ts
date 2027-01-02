import pack from '../../../../../shared/media/tinyasr.json' with { type: 'json' };
import { isRecord } from '../../../../../shared/lib/objects.ts';

import {
  scenarioSettings,
  type DriverDescription,
  type DriverOptions,
  type FileContext,
  type FileDriver,
  type FileSpeech,
  type SpeechDriver,
  type SpeechScenario,
} from '../driverContract.ts';
import { speechModelMissing } from '../errors.ts';

export const tinyDescription: DriverDescription = Object.freeze({
  api: 1,
  id: 'tinyasr',
  label: 'Telegram TinyASR',
  scenarios: ['dictation', 'video'] as const,
  models: [pack.modelId],
  defaultModel: pack.modelId,
  languages: [...pack.languages, 'auto'],
  options: ['dictionary'],
  streaming: false,
  wordTimestamps: true,
});

/**
 * Браузерные разрешения, параметры CUDA и выбор модели Whisper не попадают
 * в задание TinyASR. Декодер работает ровно с одним закреплённым пакетом.
 */
function resolveTinyOptions(source: unknown, scenario: SpeechScenario): DriverOptions {
  const settings = scenarioSettings(source, scenario);
  const language = settings.language ?? 'ru';
  const dictionary = settings.dictionary ?? '';

  if (typeof language !== 'string' || !tinyDescription.languages.includes(language)) {
    throw new TypeError('Этот язык не поддерживается TinyASR.');
  }

  if (typeof dictionary !== 'string' || [...dictionary].length > 800 || dictionary.includes('\0')) {
    throw new TypeError('Некорректный словарь распознавания.');
  }

  return Object.freeze({
    driverId: tinyDescription.id,
    scenario,
    model: pack.modelId,
    language,
    dictionary: dictionary.trim(),
  });
}

/**
 * Нужный язык, словарь и модель взяты из снимка задания, а не из текущих настроек.
 * Загрузка моделей во время распознавания никогда не обращается к сети.
 */
async function tinyFile(speech: FileSpeech, context: FileContext): Promise<FileDriver> {
  if (!('driverId' in speech) || speech.driverId !== tinyDescription.id) {
    throw new TypeError('Неверные параметры TinyASR.');
  }

  const { tinyAssets } = await import('./assets.ts');
  const { runTiny } = await import('./run.ts');
  const assets = tinyAssets(context.mediaHfDir);

  return {
    format: 's16le',
    device: 'cpu',
    async check() {
      if (!await assets.ready()) {
        throw speechModelMissing('Установите Telegram TinyASR в настройках речи.');
      }
    },
    decode: (file, offset) => runTiny({
      directory: assets.directory,
      source: {
        file,
        offset,
        language: speech.language,
        dictionary: speech.dictionary,
        progressFile: context.progressFile,
      },
    }, context.signal),
  };
}

export const tinyDriver: SpeechDriver = {
  description: tinyDescription,
  resolve: resolveTinyOptions,
  normalize(value, scenario) {
    if (!isRecord(value) || value.model !== pack.modelId || value.scenario !== scenario) {
      throw new TypeError('Неизвестный сценарий или пакет задания TinyASR.');
    }

    return resolveTinyOptions(value, scenario);
  },
  probe: async ({ mediaHfDir }) => (await import('./assets.ts')).probeTiny(mediaHfDir),
  open: tinyFile,
  installer: async (root, request) => new (await import('./assets.ts')).TinyAssets(root, request),
};
