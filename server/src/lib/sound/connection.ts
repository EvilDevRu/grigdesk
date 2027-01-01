import { selectedQwenService } from '../qwen/services.ts';
import { readQwenSnapshot, type QwenConfig } from '../qwen/settings.ts';
import type { PackageEngineOptions } from '../showcase/voice/packageEngine.ts';

type VoiceProfile = Parameters<PackageEngineOptions['cloudEnv']>[0];

/**
 * Общий ключ исполнителя годится только для того же сервиса и региона.
 * У Coding Plan и Token Plan совпадает префикс, ручной каталог задаёт свой адрес.
 */
function chatProfile(config: QwenConfig): VoiceProfile | null {
  try {
    if (readQwenSnapshot(config).automatic) {
      switch (selectedQwenService().value) {
        case 'qwencloud-token':
          return 'qwencloud-token';
        case 'dashscope-intl':
          return 'model-studio';
      }
    }
  } catch {
    // Собственный ключ voice остаётся доступен и без исправной карточки чата.
  }

  return null;
}

/**
 * Ключи перечитываются при каждом вызове пакета. В процесс передаём ровно один
 * источник для явно выбранного сервиса. Отказ не переключает тариф или регион.
 */
export function voiceConnection(config: QwenConfig) {
  /**
   * Выделенная подписка имеет приоритет над тарифом чата. При отсутствии
   * облачного доступа позволяем каталогу предложить установленный локальный голос.
   */
  function preferred() {
    const env = process.env;
    const profile = env.GRIGDESK_VOICE_QWEN_SERVICE;

    if (profile === 'model-studio' || profile === 'qwencloud-token') {
      return profile === 'model-studio' ? 'qwen-studio' : 'qwen-token';
    }

    if (env.TOKEN_PLAN_API_KEY) {
      return 'qwen-token';
    }

    const selected = chatProfile(config);

    if (selected && (env.DASHSCOPE_API_KEY || env.GRIGDESK_QWEN_SERVICE)) {
      return selected === 'qwencloud-token' ? 'qwen-token' : 'qwen-studio';
    }

    return env.GRIGDESK_VOICE_QWEN_API_KEY ? 'qwen-studio' : '';
  }

  /**
   * Явный профиль привязывает выделенный ключ voice к своему сервису.
   * Именованный ключ подписки служит запасным для явного Token Plan,
   * а без привязки имеет приоритет, поскольку ключ voice может быть от Model Studio.
   */
  function cloudEnv(service: VoiceProfile): Record<string, string> {
    const env = process.env;
    const profile = env.GRIGDESK_VOICE_QWEN_SERVICE;
    const dedicated = (!profile || profile === service) && env.GRIGDESK_VOICE_QWEN_API_KEY;
    const subscription = service === 'qwencloud-token' && (!profile || profile === service)
      && env.TOKEN_PLAN_API_KEY;

    if (subscription && (!profile || !dedicated)) {
      return { TOKEN_PLAN_API_KEY: subscription };
    }

    if (dedicated) {
      return { GRIGDESK_VOICE_QWEN_API_KEY: dedicated };
    }

    if (env.DASHSCOPE_API_KEY && chatProfile(config) === service) {
      return { DASHSCOPE_API_KEY: env.DASHSCOPE_API_KEY };
    }

    return {};
  }

  return {
    preferred,
    cloudEnv,
  };
}
