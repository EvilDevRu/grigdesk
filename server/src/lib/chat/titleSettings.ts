import { isChatSpeed, type ChatSpeed } from '../../../../shared/chat/chatSpeed.ts';
import { isPlainRecord } from '../../../../shared/lib/objects.ts';
import { normalizeModelRef, sameModelRef, type ModelRef } from './modelRef.ts';

export interface ChatTitleSettings {
  enabled: boolean;
  modelRef: ModelRef | null;
  effort: string;
  speed: ChatSpeed | '';
}

export const TITLE_DEFAULTS: ChatTitleSettings = Object.freeze({
  enabled: true,
  modelRef: null,
  effort: '',
  speed: '',
});

export class TitleSettingsError extends Error {
  constructor() {
    super('Проверьте модель, усилие и скорость для названий чатов.');
  }
}

/**
 * Только явный null разрешает отправить вопрос модели самого чата.
 * Ошибочную или неполную пару нельзя трактовать как такой выбор.
 */
function checkedModel(value: unknown): ModelRef | null {
  if (value === null) {
    return null;
  }

  const ref = normalizeModelRef(value);

  if (!ref || !isPlainRecord(value) || Object.keys(value).length !== 2
    || !/^[a-zA-Z0-9._-]{1,128}$/u.test(ref.provider)
    || ref.model.length > 256 || /\p{Cc}/u.test(ref.model)) {
    throw new TitleSettingsError();
  }

  return ref;
}

/**
 * Настройка машины хранит пару исполнителя и модели целиком. Вложенный patch
 * переключателя не трогает выбор, а смена модели снимает прежние параметры.
 */
export function updateTitleSettings(current: ChatTitleSettings, patch: unknown): ChatTitleSettings {
  if (!isPlainRecord(patch) || Object.keys(patch).some((key) => !Object.hasOwn(TITLE_DEFAULTS, key))) {
    throw new TitleSettingsError();
  }

  const enabled = 'enabled' in patch ? patch.enabled : current.enabled;
  const modelRef = 'modelRef' in patch ? checkedModel(patch.modelRef) : current.modelRef;
  const same = modelRef && sameModelRef(modelRef, current.modelRef);
  const effort = 'effort' in patch ? patch.effort : same ? current.effort : '';
  const speed = 'speed' in patch ? patch.speed : same ? current.speed : '';

  if (typeof enabled !== 'boolean' || typeof effort !== 'string'
    || !/^[a-zA-Z0-9_-]{0,32}$/u.test(effort)
    || typeof speed !== 'string' || (speed !== '' && !isChatSpeed(speed))
    || (!modelRef && (effort || speed))) {
    throw new TitleSettingsError();
  }

  return {
    enabled,
    modelRef,
    effort,
    speed,
  };
}

/**
 * Отсутствие настройки у прежней установки включает модель самого чата.
 * Повреждённый выбор не даёт разрешения отправлять текст другой модели.
 */
export function readTitleSettings(value: unknown): ChatTitleSettings {
  try {
    return updateTitleSettings(TITLE_DEFAULTS, value === undefined ? {} : value);
  } catch {
    return { ...TITLE_DEFAULTS, enabled: false };
  }
}
