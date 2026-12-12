import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { recordOrEmpty } from '../../../../shared/lib/objects.ts';
import { buildHarnessChildEnv } from '../deepseek/env.ts';
import type { DeepSeekRuntimeDescriptor } from '../deepseek/runtimeProcess.ts';
import { startDeepSeekServer } from '../deepseek/serverRuntime.ts';
import { glmReasoningFor } from './contract.ts';
import { glmAccessError } from './env.ts';
import { assertGlmGenerationAdmission, describeGlmGenerationAsync } from './generation.ts';
import { buildGlmLaunchFiles } from './profile.ts';

const versionedGlm = /^glm-\d+(?:\.\d+)*$/u;
const modelVersionOrder = new Intl.Collator('en', { numeric: true });

/**
 * Переносит нативные id и уровни маршрута zai без ещё одного списка моделей.
 * Стабильные версии идут первыми, начиная с новейшей; варианты сохраняют порядок Harness.
 */
function factoryModels(value: unknown) {
  const { groups } = recordOrEmpty(value);
  const route = Array.isArray(groups) ? groups.map(recordOrEmpty).find((item) => item.id === 'zai') : null;
  const models = (Array.isArray(route?.models) ? route.models : []).map((raw: unknown) => {
    const { id, reasoning } = recordOrEmpty(raw);
    const { efforts } = recordOrEmpty(reasoning);
    const levels = Array.isArray(efforts) ? efforts.map((effort) => recordOrEmpty(effort).id) : [];

    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:+/-]*$/u.test(id)
      || levels.some((level) => typeof level !== 'string' || !level)) {
      throw glmAccessError('glm_catalog_unavailable', 'Некорректная модель или уровень в каталоге GLM');
    }

    const capability = glmReasoningFor(id, levels as string[]);

    return {
      id: JSON.stringify(['zai', id]),
      name: id,
      efforts: capability.efforts,
      ...('reasoningOff' in capability ? { reasoningOff: capability.reasoningOff } : {}),
      ...('reasoningAlways' in capability ? { reasoningAlways: capability.reasoningAlways } : {}),
    };
  });
  const supported = models.filter((model) => model.efforts.length > 0);
  const standard = supported.filter((model) => versionedGlm.test(model.name));
  const variants = supported.filter((model) => !versionedGlm.test(model.name));

  return [...standard.sort((a, b) => modelVersionOrder.compare(b.name, a.name)), ...variants];
}

/**
 * Этап читает metadata закреплённого ELF по локальному RPC без создания сессии.
 * Маршрут без credential-ref публикует metadata, ключи пользователя процессу не передаются.
 */
export async function readGlmFactoryCatalog(runtime: DeepSeekRuntimeDescriptor) {
  const mode = process.env.GRIGDESK_GLM_API_MODE;

  if (mode !== 'api' && mode !== 'coding-plan') {
    throw glmAccessError('glm_factory_mode_unsupported', 'Этапу GLM нужен режим доступа api или coding-plan');
  }

  assertGlmGenerationAdmission(await describeGlmGenerationAsync({}, runtime), mode);

  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'factory-glm-models-'));
  const project = path.join(home, 'project');
  const settingsDocument = path.join(home, 'settings.yaml');

  try {
    await fs.mkdir(project, { mode: 0o700 });
    await fs.writeFile(settingsDocument, '{}\n', { mode: 0o600 });

    const launch = await buildGlmLaunchFiles({
      launchDir: path.join(home, 'launch'),
      cwd: project,
      workspaceRoot: project,
      projectRoot: project,
      accessMode: mode,
      model: '',
      transport: 'web',
      settingsDocument,
      hooks: {
        ssh: true,
        db: false,
        strictDb: false,
      },
    });
    const server = await startDeepSeekServer({
      bin: runtime.command,
      runtime,
      overlayPath: launch.overlayPath,
      cwd: project,
      inheritProcessGroup: true,
      env: buildHarnessChildEnv({
        source: {
          ...process.env,
          HOME: home,
          GRIGDESK_HOME: home,
        },
        dshHome: home,
      }),
    });

    try {
      const models = factoryModels(await server.client.rpc('session/modelCatalog', {}, 5_000));

      if (!models.length) {
        throw glmAccessError('glm_catalog_unavailable', 'Каталог моделей GLM недоступен');
      }

      return models;
    } finally {
      await server.stop();
    }
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
}
