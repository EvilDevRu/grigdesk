import { chatSpeedModes, isChatSpeed } from '../../../../shared/chat/chatSpeed.ts';
import type { ExecutorAdapter } from '../executors/index.ts';

type SpeedExecutor = Pick<ExecutorAdapter, 'chatSpeed'>;
type SpeedModel = { chatSpeedModes?: readonly string[] } | null | undefined;
type Settings = Record<string, unknown>;

/**
 * Проверяем доступность режима до допуска к запуску. Одноразовые вызовы
 * могут получить параметры исполнителя позже, непосредственно перед запросом.
 */
export function prepareChatSpeed(
  executor: SpeedExecutor,
  model: SpeedModel,
  speed: unknown,
): (settings: Settings) => Settings {
  if (!isChatSpeed(speed)) {
    throw Object.assign(new Error('Некорректная скорость чата.'), { code: 'bad_chat_speed' });
  }

  const capability = executor.chatSpeed;

  if (speed == null || (!capability && speed === 'standard')) {
    return (settings) => ({ ...settings });
  }
  if (!capability) {
    throw Object.assign(new Error('Исполнитель не поддерживает ускорение.'),
      { code: 'unsupported_speed' });
  }
  if (!chatSpeedModes(capability, model).includes(speed)) {
    throw Object.assign(new Error('Модель не подтвердила поддержку ускорения. Выберите обычную скорость.'),
      { code: 'unsupported_speed' });
  }

  return (settings) => capability.apply({ ...settings }, speed);
}

/**
 * Настройка действует только для нового снимка запуска. Нативные файлы
 * и параметры уже работающего агента остаются без изменений.
 */
export function applyChatSpeed(
  executor: SpeedExecutor,
  model: SpeedModel,
  speed: unknown,
  settings: Settings,
): Settings {
  return prepareChatSpeed(executor, model, speed)(settings);
}
