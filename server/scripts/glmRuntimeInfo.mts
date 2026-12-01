// Предполётная проба GLM читает только metadata выбранного ELF и допуск режима.

import { config } from '../src/config.ts';
import { resolveDeepSeekRuntimeAsync } from '../src/lib/deepseek/runtimeProcess.ts';
import { GLM_FACTORY_POLICY_REVISION, GLM_FACTORY_PROFILE_REVISION } from '../src/lib/glm/contract.ts';
import { glmAccessError } from '../src/lib/glm/env.ts';
import { assertGlmGenerationAdmission, describeGlmGenerationAsync } from '../src/lib/glm/generation.ts';

try {
  const args = process.argv.slice(2);
  let binary: string | undefined;
  let cacheDir: string | undefined;
  let probe = false;

  while (args.length) {
    const arg = args.shift();

    if (arg === '--binary' && !binary) {
      binary = args.shift();

      if (!binary?.startsWith('/')) {
        throw new Error('--binary требует абсолютный путь');
      }
    } else if (arg === '--cache-dir' && !cacheDir) {
      cacheDir = args.shift();

      if (!cacheDir?.startsWith('/')) {
        throw new Error('--cache-dir требует абсолютный путь');
      }
    } else if (arg === '--probe' && !probe) {
      probe = true;
    } else {
      throw new Error('Неизвестный или повторённый аргумент runtime info GLM');
    }
  }

  if (!probe) {
    throw new Error('Требуется --probe');
  }

  // GLM берёт DSH только из бинарной поставки: embedded generation и stock CLI не выбираются.
  const runtimeConfig = {
    ...config,
    deepseekRuntimeMode: 'binary' as const,
    ...(binary ? {
      deepseekBin: binary,
      deepseekBinOverride: binary,
      deepseekManagedBin: undefined,
    } : {}),
    deepseekCacheDir: cacheDir || process.env.GRIGDESK_DEEPSEEK_CACHE_DIR || config.deepseekCacheDir,
  };
  const runtime = await resolveDeepSeekRuntimeAsync(runtimeConfig);
  const generation = await describeGlmGenerationAsync(runtimeConfig, runtime);
  const mode = process.env.GRIGDESK_GLM_API_MODE;

  if (mode !== 'api' && mode !== 'coding-plan') {
    throw glmAccessError('glm_factory_mode_unsupported', 'Этапу GLM нужен режим доступа api или coding-plan');
  }

  assertGlmGenerationAdmission(generation, mode);

  // Дефис оставляет grigdesk-суффикс в prerelease части версии движка.
  const version = runtime.runtimeVersion.replace('.grigdesk.', '-grigdesk.');
  const runnerVersion = `${version}.p${runtime.metadata!.packageId}`
    + `.${GLM_FACTORY_PROFILE_REVISION}.${GLM_FACTORY_POLICY_REVISION}`;

  console.log(runnerVersion);
} catch (error) {
  console.error(JSON.stringify({ code: (error as { code?: string }).code, error: (error as Error).message }));
  process.exitCode = 1;
}
