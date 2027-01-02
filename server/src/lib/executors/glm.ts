import { createHash } from 'node:crypto';
import { glmAccess } from '../accessProfiles/drivers/api.ts';
import path from 'node:path';

import { RETRY_CONTRACT } from '../chat/retryContract.ts';
import { probeDeepSeekRuntime, resolveDeepSeekRuntimeAsync } from '../deepseek/runtimeProcess.ts';
import type { DeepSeekRuntimeConfig } from '../deepseek/runtimeProcess.ts';
import {
  availableDeepSeekRelease, deepSeekDeliveryGroup, deepSeekDistributionActions,
  prepareDeepSeekDistribution, refreshDeepSeekDelivery,
} from '../deepseek/delivery.ts';
import { runPreparedDistribution } from '../providerInstall/distributionPlan.ts';
import { androidHarness } from '../providerInstall/androidDistribution.ts';
import { canManageDeepSeekBinary, selectedDeepSeekBinary } from '../deepseek/distribution.ts';
import type { ExecutorDistributionProbe, ExecutorProbe } from './index.ts';
import {
  GLM_ALLOWED_MODES,
  GLM_GOAL_ROUND_LIMIT,
  GLM_POLICY_REVISION,
  GLM_PROFILE_REVISION,
  buildGlmRoute,
  glmCompatibilityIdentity,
  glmImageInput,
  selectGlmServiceKey,
} from '../glm/contract.ts';
import type { GlmAccessMode } from '../glm/contract.ts';
import {
  GLM_SEARCH_KEY_ENV, assertGlmRuntimeHome, glmAccessError, glmAuthProfileId, resolveGlmAccess,
} from '../glm/env.ts';
import { assertGlmGenerationAdmission, describeGlmGenerationAsync } from '../glm/generation.ts';
import { readGlmCatalog } from '../glm/catalog.ts';
import { glmMcpStatus, listGlmProjectMcpNames } from '../glm/mcp.ts';
import { runGlmTurn } from '../glm/runtime.ts';
import { runGlmModelOnly } from '../glm/modelOnly.ts';
import { glmUsage } from '../glm/usage.ts';
import { prepareGlmRuntime, preparedGlmRuntime } from '../glm/preparedRuntime.ts';
import type { PreparedExecutorRuntime } from '../executorSettings/types.ts';
import type { GlmRuntimeDeps, GlmTurnOptions } from '../glm/runtime.ts';
import { directSshSetting } from './_directSshPolicy.ts';
import { additionalWorkspaceWrite, additionalWorkspaceWriteSetting } from '../chat/workspaceWrite.ts';
import { glmDirectDbBlocked } from '../glm/permissions.ts';
import { DSH_TURN_FAILURE_RULES } from '../deepseek/turnFailureRules.ts';
import { readHarnessSkillCommands } from '../deepseek/skillCommands.ts';
import { mediaRoute } from '../dshMedia/catalog.ts';
import { harnessWriteModes } from '../deepseek/toolPermissionPolicy.ts';

type GlmConfig = DeepSeekRuntimeConfig & {
  rootDir?: string;
  glmRuntimeHome?: string;
};

// usageFetch и usageNow подменяют сеть и часы состояния счёта в тестах.
export type GlmAdapterDeps = GlmRuntimeDeps & {
  usageFetch?: typeof fetch;
  usageNow?: () => number;
};

type Problem = { message: string; command?: string };

// Одноразовый вход GLM принимает изображения байтами через model-only транспорт DSH.
// Каталог модели проверяется отдельно: capability транспорта не добавляет зрение текстовой модели.
const GLM_UNTRUSTED_MEDIA_TYPES = Object.freeze([
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
]);
const GLM_UNTRUSTED_MAX_IMAGES = 20;

const AUTH_LABELS: Readonly<Record<string, (mode: GlmAccessMode | null) => string>> = Object.freeze({
  glm_access_mode_missing: () => 'нужен GRIGDESK_GLM_API_MODE (api или coding-plan) в окружении службы',
  glm_access_mode_invalid: () => 'GRIGDESK_GLM_API_MODE: допустимо api или coding-plan',
  glm_key_missing: (mode) => `нужен ${keyName(mode)} в окружении службы`,
  glm_mode_not_admitted: (mode) => `режим ${mode} ещё не допущен: нужны проверка сборки и живой запуск`,
  glm_runtime_home_invalid: () => 'GRIGDESK_GLM_RUNTIME_HOME должен быть абсолютным путём',
});


function keyName(mode: GlmAccessMode | null): string {
  return mode === 'api' ? 'ZAI_API_KEY' : 'ZAI_CODING_API_KEY';
}

/**
 * Правила запуска согласуются с текущим runtime независимо от сохранённой памяти.
 * Предыдущая ревизия узнаётся только при тех же endpoint и флагах прав.
 */
function glmChatSecurityProfile(
  mode: GlmAccessMode, endpoint: unknown, settings: Record<string, unknown>, policy: string,
  profile = GLM_PROFILE_REVISION,
) {
  const fingerprint = createHash('sha256').update(JSON.stringify({
    profile,
    policy,
    mode,
    endpoint,
    ssh: settings.blockDirectSsh !== false,
    db: policy === GLM_POLICY_REVISION ? glmDirectDbBlocked(settings) : settings.blockDirectDb === true,
    strictDb: settings.strictUnknownDbClient === true,
  })).digest('hex');

  return `${profile}:${fingerprint}`;
}

/**
 * Карточка направляет к установке совместимого бинарного выпуска.
 * Плагин и допуск проверяются по его metadata без файлов legacy generation.
 */
function problemFor(code: string): Problem {
  return {
    message: code === 'glm_plugin_missing'
      ? 'В поставке нет модельного плагина GLM (llm-pi-ai); установите совместимый бинарник.'
      : 'Поставка DeepSeek для GLM не прошла проверку.',
    command: 'grigdesk-ctl deepseek install --tag latest',
  };
}

function keyFingerprint(key: string | null): string {
  return key ? createHash('sha256').update(key).digest('hex').slice(0, 16) : 'missing';
}

/**
 * Карточка GLM (Z.ai): выбранная поставка DSH, режим доступа и ключ из окружения службы.
 * Зависимости передаются явно, поэтому тесты проверяют допуск без правки process.env.
 */
export function createGlmAdapter(deps: GlmAdapterDeps) {
  /**
   * Причина недоступности хода: режим, ключ и допуск, затем корень private homes.
   * Ключ здесь только проверяется на наличие и наружу не выходит.
   */
  const access = (config: GlmConfig) => {
    const resolved = resolveGlmAccess({ env: deps.env, admission: deps.admission });

    if (resolved.reason) {
      return resolved;
    }

    try {
      assertGlmRuntimeHome(String(config.glmRuntimeHome ?? ''));
    } catch {
      return { mode: resolved.mode, reason: 'glm_runtime_home_invalid' as const };
    }

    return resolved;
  };

  // run есть только у допущенного режима из окружения (Р9): иначе карточка setup-only.
  const mode = resolveGlmAccess({ env: deps.env, admission: [] }).mode;

  const admitted = mode !== null && (deps.admission
    ? deps.admission.some((entry) => entry.mode === mode) : GLM_ALLOWED_MODES.includes(mode));

  return {
    // Ввод в активный ход — как у DeepSeek на той же сборке DSH: steer встаёт в следующий шаг
    // того же хода, а хук приёма запроса снова отмечает этот ход, и политика его не обрывает.
    ...(admitted ? {
      untrustedInput: Object.freeze({
        text: true,
        images: true,
        maxImages: GLM_UNTRUSTED_MAX_IMAGES,
        mediaTypes: GLM_UNTRUSTED_MEDIA_TYPES,
      }),
      runUntrusted: (input: Parameters<typeof runGlmModelOnly>[0]) => runGlmModelOnly(input, deps),
      run: (input: GlmTurnOptions) => runGlmTurn(input, deps),
      async scopedWorkspace(config: GlmConfig) {
        const runtime = await preparedGlmRuntime(config);

        return process.platform === 'linux' && runtime.metadata?.capabilities.toolPermissions === true;
      },
      inTurnInput: {
        protocol: 1,
        text: true,
        confirmation: 'forwarded',
      } as const,
    } : {}),
    id: 'glm',
    scheduledTurnsEnabled: (settings: Record<string, unknown>) => settings.allowSchedule === true,
    usageRequiresRuntime: false,
    accessProfiles: {
      ...glmAccess,
      scopeConfig: (config: import('../accessProfiles/types.ts').AccessConfig, scope: string) => ({
        ...config,
        glmRuntimeHome: path.join(String(config.glmRuntimeHome), 'access', scope),
      }),
      bind: (env: NodeJS.ProcessEnv) => createGlmAdapter({ ...deps, env }),
    },
    prepareRuntime: prepareGlmRuntime,
    name: 'GLM (Z.ai)',
    // Эти префиксы разбирает сам адаптер по исходному сообщению. Для них
    // нужны аргументы и обычный ход, включая контекст проекта и вложения.
    async commands() {
      const inputs = [
        { cmd: '/plan', desc: 'Составить план задачи' },
        { cmd: '/goal', desc: 'Поставить цель или продолжить её выполнение' },
        { cmd: '/mcp', desc: 'Выбрать проектный MCP для запроса' },
        { cmd: '/ralph', desc: 'Запустить Ralph для задачи' },
      ];
      const skills = await readHarnessSkillCommands();

      return [
        ...inputs.map((item) => ({
          ...item,
          run: 'prompt',
          args: true,
          userMessage: true,
        })),
        ...skills.filter((skill) => !inputs.some((input) => input.cmd === skill.cmd)),
      ];
    },
    vendor: 'Z.ai',
    // Белый, как знак на логотипе Z.ai: тёмный цвет читался как «недоступен».
    color: '#FFFFFF',
    order: 5,
    workToolsTransport: 'mcp',
    /**
     * Режим выбирается так же, как для чата. Наличие второго ключа в окружении
     * не даёт разрешения списывать деньги API из Coding Plan.
     */
    mediaAccess(config: unknown) {
      const resolved = access(config as GlmConfig);

      if (resolved.reason || resolved.mode !== 'api') {
        return undefined;
      }

      const key = selectGlmServiceKey(resolved.mode, deps.env);
      const route = mediaRoute('glm', resolved.mode);

      return key && route ? { route, key } : undefined;
    },
    workdir: { switch: 'reseed', roots: 'multi' },
    writeAdditionalFolders: additionalWorkspaceWrite,
    async chatAccess({ cwd, model, settings = {} }: {
      cwd: string;
      model: string;
      settings?: Record<string, unknown>;
    }) {
      return {
        imageInput: glmImageInput(model),
        webSearch: Boolean(deps.env[GLM_SEARCH_KEY_ENV]?.trim()),
        goalRoundLimit: GLM_GOAL_ROUND_LIMIT,
        projectMcpNames: await listGlmProjectMcpNames(cwd),
        writeAdditionalFolders: additionalWorkspaceWrite(settings),
        directSsh: settings.blockDirectSsh === false,
        directDb: !glmDirectDbBlocked(settings),
        workflow: settings.allowWorkflow === true,
        schedule: settings.allowSchedule === true,
      };
    },
    sessionBinding: {
      /**
       * Сохраняем память из v4 и поддержанную прежнюю формулу на базе compatibility.
       * Допуск новой сборки проверяется до CAS и запуска с новыми правами.
       */
      legacySecurityProfiles: async (
        config: GlmConfig,
        settings: Record<string, unknown> = {},
        preparedRuntime?: PreparedExecutorRuntime,
      ) => {
        const { mode } = resolveGlmAccess({ env: deps.env, admission: deps.admission });

        if (!mode) {
          throw glmAccessError('glm_access_mode_missing', 'Режим доступа GLM не задан.');
        }

        const runtime = await preparedGlmRuntime(config, preparedRuntime);
        const generation = await describeGlmGenerationAsync(config, runtime);
        const identity = assertGlmGenerationAdmission(generation, mode, deps.admission);
        const fingerprint = createHash('sha256').update(JSON.stringify({
          profile: GLM_PROFILE_REVISION,
          identity,
          mode,
          ssh: settings.blockDirectSsh !== false,
          db: settings.blockDirectDb === true,
          strictDb: settings.strictUnknownDbClient === true,
        })).digest('hex');

        const endpoint = deps.modelEndpoint ?? buildGlmRoute(mode).baseURL ?? 'zai:built-in-coding-plan';

        return [
          `${GLM_PROFILE_REVISION}:${fingerprint}`,
          glmChatSecurityProfile(mode, endpoint, settings, 'grigdesk-glm-policy-v5', 'grigdesk-glm-profile-v3'),
          glmChatSecurityProfile(mode, endpoint, settings, 'grigdesk-glm-policy-v4', 'grigdesk-glm-profile-v3'),
        ];
      },
      /**
       * Учётная запись привязки — режим и отпечаток ключа; ключ наружу не выходит.
       * Смена ключа или режима начинает новую сессию.
       */
      authProfileId: () => {
        const { mode } = resolveGlmAccess({ env: deps.env, admission: deps.admission });
        const key = mode ? selectGlmServiceKey(mode, deps.env) : null;

        return mode && key ? glmAuthProfileId(mode, key) : 'glm-env-key:missing';
      },
      /**
       * Профиль безопасности — ревизии, режим, endpoint и права без identity сборки.
       * Runtime проверяется для допуска до CAS, но его версия не ротирует память.
       */
      securityProfile: async (
        config: GlmConfig,
        settings: Record<string, unknown> = {},
        preparedRuntime?: PreparedExecutorRuntime,
      ) => {
        const { mode } = resolveGlmAccess({ env: deps.env, admission: deps.admission });

        if (!mode) {
          throw glmAccessError('glm_access_mode_missing', 'Режим доступа GLM не задан.');
        }

        const runtime = await preparedGlmRuntime(config, preparedRuntime);
        const generation = await describeGlmGenerationAsync(config, runtime);

        if (generation.release) {
          assertGlmGenerationAdmission(generation, mode, deps.admission);
        }

        const endpoint = deps.modelEndpoint ?? buildGlmRoute(mode).baseURL ?? 'zai:built-in-coding-plan';

        return glmChatSecurityProfile(mode, endpoint, settings, GLM_POLICY_REVISION);
      },
    },
    /**
     * Состояние счёта или подписки по выбранному режиму: баланс Обычного API или окна
     * Coding Plan. Режим и ключ читаются из живого окружения: окно ключей меняет их без рестарта.
     */
    usage: (config: GlmConfig) => glmUsage({
      env: deps.env,
      runtimeHome: assertGlmRuntimeHome(String(config.glmRuntimeHome ?? '')),
      ...(deps.usageFetch ? { fetchImpl: deps.usageFetch } : {}),
      ...(deps.usageNow ? { now: deps.usageNow } : {}),
    }),
    catalogLive: false,
    effortHints: {
      off: 'Рассуждение выключено: быстрые ответы без этапа обдумывания.',
      low: 'Короткое рассуждение для простых задач; быстрее и экономнее.',
      high: 'Глубокое рассуждение для сложного кода и анализа.',
      max: 'Максимальное усилие рассуждения для самых трудных задач.',
    },
    retryContract: RETRY_CONTRACT.NEVER,
    // Тот же DSH под другим вендором: коды причин общие, автопродолжение — тоже.
    turnFailureRules: DSH_TURN_FAILURE_RULES,
    compaction: { kind: 'summary' },
    directSshPolicy: {
      enforcement: 'command-hook',
      note: 'Команды SSH/БД проверяет server-owned PreToolUse hook; файловая граница — sandbox DSH.',
    },
    settings: [
      directSshSetting({ note: 'Команду перед исполнением проверяет политика GLM.' }),
      additionalWorkspaceWriteSetting(),
      {
        id: 'allowDirectDb',
        kind: 'toggle',
        value: false,
        label: 'Разрешить прямые клиенты БД',
        hint: 'Без этого разрешения подключайтесь к БД через выданные инструменты GrigDesk.',
        confirm: {
          on: {
            text: 'Прямые клиенты БД используют доступ среды. Подтверждение и журнал GrigDesk для БД не применяются.',
            danger: true,
          },
        },
      },
      {
        id: 'allowSchedule',
        kind: 'toggle',
        value: false,
        label: 'Разрешить расписание GLM',
        hint: 'GrigDesk выполняет запланированные поручения, даже когда окно закрыто.',
      },
      {
        id: 'allowWorkflow',
        kind: 'toggle',
        value: false,
        label: 'Разрешить workflow',
        hint: 'Harness выполняет сценарии в своём изолированном процессе и запускает дочерних агентов.',
      },
    ],
    // Режим и ключи задаются окном «Ключи доступа»: окно и карточка показывают только ключ
    // выбранного режима, ключ другого режима не подставляется.
    credentials: [
      {
        env: 'GRIGDESK_GLM_API_MODE',
        kind: 'choice',
        label: 'Режим доступа Z.ai',
        options: [
          {
            value: 'api',
            label: 'Обычный API',
            hint: 'Оплата по расходу с баланса Z.ai; карточка показывает остаток счёта.',
          },
          {
            value: 'coding-plan',
            label: 'Coding Plan',
            hint: 'Подписка Z.ai с окнами лимитов на 5 часов и неделю.',
          },
        ],
      },
      {
        env: 'ZAI_API_KEY',
        kind: 'secret',
        label: 'API-ключ',
        hint: 'Кабинет z.ai → API Keys. Ключ целиком, вида «id.secret», около 49 символов.',
        when: { env: 'GRIGDESK_GLM_API_MODE', value: 'api' },
      },
      {
        env: 'ZAI_CODING_API_KEY',
        kind: 'secret',
        label: 'API-ключ Coding Plan',
        hint: 'Ключ аккаунта с подпиской Coding Plan: кабинет z.ai → API Keys.',
        when: { env: 'GRIGDESK_GLM_API_MODE', value: 'coding-plan' },
      },
    ],

    distributionInstallGroup: deepSeekDeliveryGroup,
    prepareDistribution: prepareDeepSeekDistribution,
    distributionActions: deepSeekDistributionActions,
    refreshDistribution: refreshDeepSeekDelivery,
    installDistribution: runPreparedDistribution,
    /**
     * Способ доставки определяется конфигурацией, состояние приходит из готового probe.
     * Карточка без probe не проверяет файлы и не объявляет сборку работоспособной.
     */
    distribution(config: GlmConfig, probe?: ExecutorDistributionProbe) {
      const managed = canManageDeepSeekBinary(config);
      const base = {
        kind: 'binary' as const,
        managed: true,
        canInstall: true,
        external: !managed,
        label: 'Отдельная поставка DeepSeek',
        authHint: 'Задайте режим и ключ кнопкой «Ключи доступа» ниже или GRIGDESK_GLM_API_MODE '
          + 'и ZAI_API_KEY / ZAI_CODING_API_KEY в .env папки данных.',
      };

      if (!probe) {
        return base;
      }

      return {
        ...base,
        ...(probe.binaryVersion ? { installedVersion: probe.binaryVersion } : {}),
        ...availableDeepSeekRelease(config, probe.binaryVersion),
        ...(probe.buildId ? { buildId: probe.buildId } : {}),
        ...(probe.runtimeVersion ? { runtimeVersion: probe.runtimeVersion } : {}),
        ...(probe.packageId ? { packageId: probe.packageId, binaryVersion: probe.binaryVersion } : {}),
        ...(!probe.ok ? {
          error: probe.code,
          problem: problemFor(String(probe.code || '')),
        } : {}),
      };
    },

    ...androidHarness,

    /**
     * Путь поставки возвращается из config без проверки executable или generation.
     * Карточка получает доступность только из отдельного async probe.
     */
    bin(config: GlmConfig) {
      return selectedDeepSeekBinary(config);
    },

    /**
     * Probe использует metadata одного закреплённого descriptor и допуск выпуска.
     * Отказ не подменяется проверкой legacy generation или установленного stock CLI.
     */
    async probe(config: GlmConfig) {
      let result: ExecutorProbe = { ok: false, version: null };

      try {
        const runtime = await resolveDeepSeekRuntimeAsync(config);

        result = await probeDeepSeekRuntime(config, runtime);

        const generation = await describeGlmGenerationAsync(config, runtime);
        const { mode } = resolveGlmAccess({ env: deps.env, admission: deps.admission });

        assertGlmGenerationAdmission(generation, mode ?? 'api', deps.admission);

        return result;
      } catch (error) {
        const failure = error as { code?: string; message?: string };

        return {
          ...result,
          ok: false,
          code: failure.code ?? 'glm_runtime_missing',
          error: failure.message ?? 'Поставка DSH для GLM недоступна',
        };
      }
    },

    auth(config: GlmConfig) {
      const { mode, reason } = access(config);

      return {
        mode: 'env',
        label: reason ? AUTH_LABELS[reason]!(mode) : `ключ режима ${mode} в окружении службы`,
        available: reason === null,
        reason,
      };
    },

    mcpStatus(config: GlmConfig) {
      return glmMcpStatus(config);
    },

    async modes() {
      return harnessWriteModes();
    },

    seedModels() {
      return [];
    },

    /**
     * Каталог закрыт без допущенного режима, ключа и совпавшей identity: процесс не запускается.
     * Допущенный режим читает каталог настоящим ACP-процессом; кэш и TTL — у реестра ядра.
     */
    async catalog(config: GlmConfig) {
      const { mode, reason } = access(config);

      if (reason || !mode) {
        return null;
      }

      if (deps.catalog) {
        return deps.catalog;
      }

      let identity: string;

      try {
        identity = assertGlmGenerationAdmission(
          await describeGlmGenerationAsync(config), mode, deps.admission,
        );
      } catch {
        return null;
      }

      return readGlmCatalog({
        config,
        env: deps.env,
        identity,
        accessMode: mode,
        spawnProcess: deps.spawn,
        modelEndpoint: deps.modelEndpoint,
        egressGuard: deps.egressGuard,
      });
    },

    /**
     * Ключ кэша каталога: packageId, compatibility, режим и отпечаток ключа без самого ключа.
     * Недоступная сборка даёт свой стабильный код вместо identity.
     */
    async catalogCacheKey(config: GlmConfig) {
      const { mode } = resolveGlmAccess({ env: deps.env, admission: deps.admission });
      let identity: string;
      let packageId: string | undefined;

      try {
        const generation = await describeGlmGenerationAsync(config);

        packageId = generation.packageId;
        identity = mode
          ? glmCompatibilityIdentity(generation.runtime, mode)
          : 'mode-missing';
      } catch (error) {
        identity = String((error as { code?: string }).code || 'glm_runtime_missing');
      }

      const fingerprint = keyFingerprint(mode ? selectGlmServiceKey(mode, deps.env) : null);

      return ['glm', ...(packageId ? [packageId] : []), identity, mode || 'none', fingerprint].join(':');
    },
  };
}

export default createGlmAdapter({ env: process.env });
