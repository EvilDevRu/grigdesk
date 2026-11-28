import { describeGlmGenerationAsync } from '../../server/src/lib/glm/generation.ts';
import { glmCompatibilityIdentity } from '../../server/src/lib/glm/contract.ts';
import { testDeepSeekBinarySelection } from './deepseekBinary.mts';

let selection: ReturnType<typeof prepareGlmTestRuntime> | undefined;

/**
 * Сценарии GLM используют внешний бинарник и его проверенный payload.
 * Один процесс тестов переиспользует выбранное поколение.
 */
export function ensureGlmTestRuntime() {
  selection ??= prepareGlmTestRuntime();

  return selection;
}

/**
 * Входы compatibility читаются из metadata выбранной поставки.
 * Путь generation используется фикстурами для чтения файлов payload.
 */
async function prepareGlmTestRuntime() {
  const { generation: artifact, config } = await testDeepSeekBinarySelection();
  const generation = await describeGlmGenerationAsync(config);

  return {
    config: Object.freeze(config),
    artifact,
    identity: glmCompatibilityIdentity(generation.runtime, 'api'),
    runtimeVersion: generation.runtimeVersion,
  };
}
