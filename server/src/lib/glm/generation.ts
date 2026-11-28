import { resolveDeepSeekRuntime, resolveDeepSeekRuntimeAsync } from '../deepseek/runtimeProcess.ts';
import type { DeepSeekRuntimeConfig, DeepSeekRuntimeDescriptor } from '../deepseek/runtimeProcess.ts';
import { glmAccessError } from './env.ts';
import type { GlmCompatibilityRuntime, GlmAccessMode } from './contract.ts';
import {
  GLM_ALLOWED_MODES,
  GLM_POLICY_REVISION,
  GLM_PROFILE_REVISION,
  glmCompatibilityIdentity,
} from './contract.ts';
import type { DeepSeekRuntimeInfo } from '../../../../shared/chat/deepSeekBinary.ts';

export interface GlmGeneration {
  buildId: string;
  runtimeVersion: string;
  runtime: GlmCompatibilityRuntime;
  packageId?: string;
  release?: DeepSeekRuntimeInfo['glm'];
}

/**
 * Новая поставка использует выбранный binary descriptor без подмены режима доставки.
 * Сервер и CLI получают одни и те же входы допуска GLM.
 */
export function glmRuntimeConfig(config: DeepSeekRuntimeConfig): DeepSeekRuntimeConfig {
  return config;
}

/**
 * Допуск сверяется с metadata актуального выпуска, а не с прежним результатом probe.
 * Совпадение identity не позволяет обойти серверную политику режимов и ревизий.
 */
export function assertGlmGenerationAdmission(
  generation: GlmGeneration,
  mode: GlmAccessMode,
  override?: readonly { mode: GlmAccessMode; compatibility: string }[],
): string {
  const release = generation.release;

  if (release) {
    if (!GLM_ALLOWED_MODES.includes(mode)) {
      throw glmAccessError('glm_mode_not_admitted', 'Режим GLM не разрешён политикой сервера');
    }
    if (release.profileRevision !== GLM_PROFILE_REVISION || release.policyRevision !== GLM_POLICY_REVISION) {
      throw glmAccessError('glm_runtime_incompatible', 'Профиль или политика GLM несовместимы с сервером');
    }
  }

  const identity = glmCompatibilityIdentity(generation.runtime, mode);
  const admission = override ?? release?.admission ?? [];

  if (!admission.some((entry) => entry.mode === mode && entry.compatibility === identity)) {
    throw glmAccessError('glm_runtime_not_admitted', 'Эта сборка DSH не прошла допуск GLM');
  }

  return identity;
}

/**
 * Выбранная встроенная generation DSH глазами GLM: buildId, версия и входы допуска.
 * Внешний DeepSeek, отсутствие поколения и поколение без плагина — разные отказы.
 */
export function describeGlmGeneration(config: DeepSeekRuntimeConfig): GlmGeneration {
  return generationFromBinary(resolveDeepSeekRuntime(config));
}

/**
 * Сервер получает те же входы допуска через async descriptor и проверенный артефакт.
 * Формула compatibility и прежний запрет внешнего runtime остаются без изменений.
 */
export async function describeGlmGenerationAsync(
  config: DeepSeekRuntimeConfig,
  prepared?: DeepSeekRuntimeDescriptor,
): Promise<GlmGeneration> {
  return generationFromBinary(prepared ?? await resolveDeepSeekRuntimeAsync(config));
}

/**
 * GLM берёт входы допуска только из выбранного совместимого ELF.
 * Никакие paths или файлы прежней generation не участвуют в discovery.
 */
function generationFromBinary(runtime: DeepSeekRuntimeDescriptor): GlmGeneration {
  const metadata = runtime.metadata;

  if (runtime.kind !== 'binary' || !metadata) {
    throw glmAccessError('glm_runtime_missing', 'Описание бинарной поставки DSH недоступно');
  }

  const { llmPiAi } = metadata.glm.inputs;

  if (!llmPiAi) {
    throw Object.assign(glmAccessError('glm_plugin_missing', 'В сборке DSH нет модельного плагина GLM'), {
      buildId: metadata.buildId,
      runtimeVersion: metadata.runtimeVersion,
    });
  }

  return {
    packageId: metadata.packageId,
    buildId: metadata.buildId,
    runtimeVersion: metadata.runtimeVersion,
    runtime: { ...metadata.glm.inputs, llmPiAi },
    release: metadata.glm,
  };
}
