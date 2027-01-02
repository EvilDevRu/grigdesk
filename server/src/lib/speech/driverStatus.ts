import type { SpeechModelStatus, probeSpeechModelCache } from './capabilities.ts';
import type { preflightAsync } from '../media/preflight.ts';
import type { SpeechDriver, SpeechScenario } from './driverContract.ts';

export interface ProbeContext {
  mediaHfDir: string;
  pythonPath: string;
  pythonEnv: () => NodeJS.ProcessEnv;
  preflight: typeof preflightAsync;
  probeSpeechModelCache: typeof probeSpeechModelCache;
}

interface SpeechCheck {
  name: string;
  ok: boolean;
  fix?: string;
}

// Готовность окружения: проверки media runtime и состояние кэша моделей.
export interface SpeechReadiness {
  environmentReady: boolean;
  environmentChecks: readonly SpeechCheck[];
  models: readonly SpeechModelStatus[];
  venvPython: string;
}

// Что показывает раздел «Речь»: готовность локального пути и его проверки.
export interface LocalCapability {
  ready: boolean;
  reason: string | null;
  checks: readonly SpeechCheck[];
}

/**
 * Готовность считается для заданной модели, поэтому состояния ручной диктовки
 * и встречи могут различаться даже при использовании одинакового драйвера.
 */
export function localCapability(
  { environmentReady, environmentChecks, models }: SpeechReadiness,
  modelId: string,
): LocalCapability {
  const selectedModel = models.find((model) => model.modelId === modelId);
  const modelReady = Boolean(selectedModel?.cached);
  const failed = environmentChecks.find((check) => !check.ok);
  const modelCheck = Object.freeze({
    name: `модель ${modelId} в локальном кэше`,
    ok: modelReady,
    fix: `скачать модель ${modelId} в настройках речи`,
  });

  return Object.freeze({
    ready: Boolean(environmentReady) && modelReady,
    reason: failed ? failed.name : (modelReady ? null : modelCheck.name),
    checks: Object.freeze([...environmentChecks, modelCheck]),
  });
}

/**
 * Модели обоих сценариев вычисляет сервер из текущих пресетов. Клиенту
 * достаточно их идентификаторов и списка проверенных моделей этого драйвера.
 */
export function driverStatus(
  driver: SpeechDriver,
  readiness: SpeechReadiness | undefined,
  settings: unknown,
  windows: boolean,
) {
  const descriptor = driver.description;
  const scenarios: readonly SpeechScenario[] = windows ? ['dictation'] : descriptor.scenarios;
  const readyModels = readiness?.environmentReady
    ? readiness.models.filter((model) => model.cached).map((model) => model.modelId)
    : [];
  const selected = Object.fromEntries(scenarios.map((scenario) => [
    scenario,
    driver.resolve(settings, scenario).model,
  ]));

  return {
    ...descriptor,
    scenarios,
    selected,
    readyModels,
    streaming: !windows && descriptor.streaming,
    wordTimestamps: !windows && descriptor.wordTimestamps,
    options: windows ? ['model', 'quality', 'dictionary'] : descriptor.options,
  };
}
