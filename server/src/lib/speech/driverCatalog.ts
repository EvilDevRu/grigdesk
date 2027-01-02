import { isRecord } from '../../../../shared/lib/objects.ts';

import type { FileSpeech, SpeechDriver, SpeechScenario } from './driverContract.ts';
import { scenarioSettings } from './driverContract.ts';
import { whisperDescription, whisperDriver } from './whisperDriver.ts';
import { tinyDriver } from './tinyasr/driver.ts';

export { whisperDescription };
export type {
  DriverInstaller,
  DriverOptions,
  FileDriver,
  FileSpeech,
  SpeechDriver,
  SpeechScenario,
} from './driverContract.ts';

/**
 * До появления драйверов engine=browser описывал возможность старого клиента.
 * Уже присланные на сервер записи в этом режиме всегда обрабатывал Whisper.
 */
export function selectedDriver(source: unknown, scenario: SpeechScenario): string {
  const settings = scenarioSettings(source, scenario);
  const id = scenario === 'video' ? settings.videoEngine : settings.engine;

  if (id == null || scenario === 'dictation' && id === 'browser') {
    return whisperDescription.id;
  }

  if (typeof id !== 'string' || !id) {
    throw new TypeError('Не указан движок речи.');
  }

  return id;
}

/**
 * Оба процесса используют одну регистрацию. Описание отдаём клиенту отдельно,
 * без функций реализации и закрытых параметров запуска декодера.
 */
export class SpeechDriverRegistry {
  private readonly drivers = new Map<string, SpeechDriver>();

  constructor(drivers: readonly SpeechDriver[]) {
    for (const driver of drivers) {
      const { id, api, scenarios, languages, models, defaultModel } = driver.description;

      if (api !== 1 || !/^[a-z][a-z0-9-]{0,47}$/.test(id) || id === 'browser'
        || this.drivers.has(id) || !scenarios.length || !languages.length
        || scenarios.some((value) => value !== 'video' && value !== 'dictation')
        || !models.includes(defaultModel)
        || models.some((value) => !/^[A-Za-z0-9][\w.-]{0,95}$/.test(value))) {
        throw new TypeError('Неверный или повторный драйвер речи.');
      }

      this.drivers.set(id, driver);
    }
  }

  list(): SpeechDriver[] {
    return [...this.drivers.values()];
  }

  /**
   * Выбор по внешнему идентификатору ограничен зарегистрированными реализациями.
   * При запуске записи дополнительно проверяем заявленный драйвером сценарий.
   */
  get(id: unknown, scenario?: SpeechScenario): SpeechDriver {
    const driver = typeof id === 'string' ? this.drivers.get(id) : null;

    if (!driver || scenario && !driver.description.scenarios.includes(scenario)) {
      throw new TypeError('Движок не поддерживает выбранный сценарий речи.');
    }

    return driver;
  }

  selected(settings: unknown, scenario: SpeechScenario): SpeechDriver {
    return this.get(selectedDriver(settings, scenario), scenario);
  }

  /**
   * Для ранее созданных заданий сохраняем их исходный декодер. Настройки,
   * которые действуют в момент запуска воркера, здесь не участвуют.
   */
  forJob(speech: FileSpeech): SpeechDriver {
    const id = 'driverId' in speech ? speech.driverId : whisperDescription.id;

    return this.get(id, speech.scenario === 'video' ? 'video' : 'dictation');
  }
}

export const speechRegistry = new SpeechDriverRegistry([whisperDriver, tinyDriver]);
export const speechDrivers = speechRegistry.list().map((driver) => driver.description);

/**
 * В старых заданиях v1 и v2 нет driverId. Явно названный другой драйвер
 * должен подтвердить свою схему до запуска, в том числе после перезапуска.
 */
export function normalizeFileSpeech(value: unknown, scenario: SpeechScenario): FileSpeech {
  const id = isRecord(value) && Object.hasOwn(value, 'driverId') ? value.driverId : whisperDescription.id;

  return speechRegistry.get(id, scenario).normalize(value, scenario);
}
