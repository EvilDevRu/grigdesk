import { createHash } from 'node:crypto';
import { deepSeekAccess } from '../accessProfiles/drivers/api.ts';
import { accessEnvironment } from '../accessProfiles/runtime.ts';
import path from 'node:path';

import {
  probeDeepSeekRuntime,
} from '../deepseek/runtimeProcess.ts';
import { prepareDeepSeekChatRuntime, preparedDeepSeekRuntime } from '../deepseek/preparedRuntime.ts';
import { normalizeDeepSeekPermissionMode } from '../deepseek/toolPermissionPolicy.ts';
import type { PreparedExecutorRuntime } from '../executorSettings/types.ts';
import type { DeepSeekRuntimeConfig } from '../deepseek/runtimeProcess.ts';
import {
  availableDeepSeekRelease, deepSeekDeliveryGroup, deepSeekDistributionActions,
  prepareDeepSeekDistribution, refreshDeepSeekDelivery,
} from '../deepseek/delivery.ts';
import { runPreparedDistribution } from '../providerInstall/distributionPlan.ts';
import { canManageDeepSeekBinary, selectedDeepSeekBinary } from '../deepseek/distribution.ts';
import type { ExecutorAdapter, ExecutorDistributionProbe } from './index.ts';
import {
  deepSeekAuth,
  deepSeekCatalogCacheKey,
  deepSeekSeedModels,
  readDeepSeekCatalog,
} from '../deepseek/catalog.ts';
import { runDeepSeekWebTurn } from '../deepseek/webRuntime.ts';
import { mergeMcpServers, readProjectMcpServers } from '../deepseek/projectMcp.ts';
import { readDeepSeekMcpStatus } from '../deepseek/mcpStatus.ts';
import { deepSeekUsage } from '../deepseek/balance.ts';
import { readHarnessSkillCommands } from '../deepseek/skillCommands.ts';
import { DEEPSEEK_PROFILE_REVISION } from '../deepseek/profile.ts';
import { RETRY_CONTRACT } from '../chat/retryContract.ts';
import { DSH_TURN_FAILURE_RULES } from '../deepseek/turnFailureRules.ts';
import { directSshSetting } from './_directSshPolicy.ts';
import { additionalWorkspaceWrite, additionalWorkspaceWriteSetting } from '../chat/workspaceWrite.ts';
import { deepSeekNativeSettings } from '../executorSettings/deepseek.ts';
import { runScopedDsh } from './scopedDsh.ts';
import { runDeepSeekModelOnly } from '../deepseek/modelOnly.ts';
import { buildDeepSeekChildEnv } from '../deepseek/env.ts';
import type { WorkToolsPort } from './workIpc.ts';

type DeepSeekConfig = DeepSeekRuntimeConfig & {
  rootDir?: string;
  deepseekBin: string;
  deepseekRuntimeHome: string;
};

const DEEPSEEK_EFFORTS = Object.freeze(['off', 'low', 'high', 'max']);
// Одноразовый вход DeepSeek принимает байты изображений тем же model-only транспортом.
// Зрение конкретной модели проверяет каталог, а не capability транспорта.
const DEEPSEEK_UNTRUSTED_MEDIA_TYPES = Object.freeze([
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
]);
const DEEPSEEK_UNTRUSTED_MAX_IMAGES = 20;

/**
 * Недоступная поставка исправляется явной установкой отдельного ELF.
 * Карточка не предлагает пересборку сервера или восстановление legacy current.
 */
function deepSeekDistributionProblem(): { message: string; command: string } {
  return {
    message: 'Автономная поставка DeepSeek недоступна или не прошла проверку.',
    command: 'grigdesk-ctl deepseek install --tag latest',
  };
}

export function deepSeekAuthProfileId(env: NodeJS.ProcessEnv = process.env): string {
  const key = String(env.DEEPSEEK_API_KEY || '');
  const fingerprint = key ? createHash('sha256').update(key).digest('hex').slice(0, 16) : 'missing';
  return `deepseek-env-key:${fingerprint}`;
}

/**
 * У бинарной поставки профиль содержит права и ревизию политики без версии runtime.
 * Обновление ELF сохраняет прежние настройки и формулу привязки чата.
 */
export function deepSeekSecurityProfile(
  settings: Record<string, unknown> = {},
): string {
  const fingerprint = createHash('sha256').update(JSON.stringify({
    profile: DEEPSEEK_PROFILE_REVISION,
    ssh: settings.blockDirectSsh !== false,
    db: settings.blockDirectDb === true,
    strictDb: settings.strictUnknownDbClient === true,
  })).digest('hex');
  return `${DEEPSEEK_PROFILE_REVISION}:${fingerprint}`;
}

const deepSeekAdapter = {
  id: 'deepseek',
  usageRequiresRuntime: false,
  accessProfiles: {
    ...deepSeekAccess,
    scopeConfig: (config: import('../accessProfiles/types.ts').AccessConfig, scope: string) => ({
      ...config,
      deepseekRuntimeHome: path.join(String(config.deepseekRuntimeHome), 'access', scope),
    }),
    bind: (env: NodeJS.ProcessEnv, value: unknown, source: ExecutorAdapter): Partial<ExecutorAdapter> => {
      const config = value as DeepSeekConfig;

      return {
      ...(source.auth === deepSeekAdapter.auth ? { auth: () => deepSeekAuth(env) } : {}),
      ...(source.catalog === deepSeekAdapter.catalog ? {
        catalog: () => env.DEEPSEEK_API_KEY
          ? readDeepSeekCatalog({ config, env }).then((result) => result.models) : null,
      } : {}),
      ...(source.catalogCacheKey === deepSeekAdapter.catalogCacheKey ? {
        catalogCacheKey: () => deepSeekCatalogCacheKey(config, env),
      } : {}),
      ...(source.usage === deepSeekAdapter.usage ? {
        usage: () => deepSeekUsage({ config, env }),
      } : {}),
      };
    },
  },
  untrustedInput: Object.freeze({
    text: true,
    images: true,
    maxImages: DEEPSEEK_UNTRUSTED_MAX_IMAGES,
    mediaTypes: DEEPSEEK_UNTRUSTED_MEDIA_TYPES,
  }),
  runUntrusted: runDeepSeekModelOnly,
  effortHints: {
    off: 'Рассуждение выключено: быстрые ответы без этапа обдумывания.',
    low: 'Короткое рассуждение для простых задач; быстрее и экономнее.',
    high: 'Глубокое рассуждение для сложного кода и анализа.',
    max: 'Максимальное усилие рассуждения для самых трудных задач.',
  },
  nativeSettings: deepSeekNativeSettings,
  prepareRuntime: prepareDeepSeekChatRuntime,
  normalizePermissionMode: normalizeDeepSeekPermissionMode,
  name: 'DeepSeek',
  commands: () => readHarnessSkillCommands(),
  vendor: 'DeepSeek',
  color: '#4D6BFE',
  order: 4,
  workToolsTransport: 'mcp',
  async scopedWorkspace(config: DeepSeekConfig) {
    const runtime = await preparedDeepSeekRuntime(config);

    return process.platform === 'linux' && runtime.metadata?.capabilities.toolPermissions === true;
  },
  workdir: { switch: 'reseed', roots: 'multi' },
  writeAdditionalFolders: additionalWorkspaceWrite,
  sessionBinding: {
    authProfileId: () => deepSeekAuthProfileId(process.env),
    securityProfile: async (
      config: DeepSeekConfig,
      settings: Record<string, unknown> = {},
      preparedRuntime?: PreparedExecutorRuntime,
    ) => {
      await preparedDeepSeekRuntime(config, preparedRuntime);

      return deepSeekSecurityProfile(settings);
    },
  },
  distributionInstallGroup: deepSeekDeliveryGroup,
  prepareDistribution: prepareDeepSeekDistribution,
  distributionActions: deepSeekDistributionActions,
  refreshDistribution: refreshDeepSeekDelivery,
  installDistribution: runPreparedDistribution,
  /**
   * Доставка объявляется адаптером; общий UI не перечисляет провайдеров.
   * Доступность отдельного ELF приходит только из готового async probe.
   */
  distribution(config: DeepSeekConfig, probe?: ExecutorDistributionProbe) {
    const managed = canManageDeepSeekBinary(config);
    const base = {
      kind: 'binary' as const,
      managed: true,
      canInstall: true,
      external: !managed,
      label: 'Отдельная поставка DeepSeek',
      authHint: 'Задайте ключ кнопкой «Ключи доступа» ниже или DEEPSEEK_API_KEY в .env папки данных.',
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
        problem: deepSeekDistributionProblem(),
      } : {}),
    };
  },
  // Страница не в формате Statuspage: при сбое счёта остаётся ссылкой, а не разобранным
  // состоянием, — контракт допускает и это.
  statusPage: 'https://status.deepseek.com',
  catalogLive: true,
  retryContract: RETRY_CONTRACT.PRE_PROMPT_ONLY,
  // Виды сбоя хода объявляет сам адаптер: ядро не знает имён вендора. Общие признаки
  // (статусы, слова) добавляет реестр — здесь только коды DSH из turn/end.reason.error.
  turnFailureRules: DSH_TURN_FAILURE_RULES,
  inTurnInput: { protocol: 1, text: true, confirmation: 'forwarded' },
  compaction: { kind: 'summary' },
  directSshPolicy: {
    enforcement: 'command-hook',
    note: 'Команды SSH/БД проверяет server-owned PreToolUse hook; файловая граница — sandbox DSH.',
  },
  settings: [
    directSshSetting({
      note: 'Запрет обеспечивает server-owned PreToolUse hook внутри штатного профиля DSH.',
    }),
    additionalWorkspaceWriteSetting(),
  ],
  // Ключ задаётся окном «Ключи доступа»: сервер пишет его в .env папки данных и в process.env.
  credentials: [{
    env: 'DEEPSEEK_API_KEY',
    kind: 'secret',
    label: 'API-ключ DeepSeek',
    hint: 'Ключ из личного кабинета platform.deepseek.com.',
  }],

  bin(config: DeepSeekConfig) {
    return selectedDeepSeekBinary(config);
  },
  probe(config: DeepSeekConfig) {
    return probeDeepSeekRuntime(config);
  },
  auth() {
    return deepSeekAuth(accessEnvironment());
  },
  // Лимитов подписки у DeepSeek нет — есть предоплаченный счёт. Вместо «CLI не отдаёт
  // лимиты» всплывашка получает остаток по валютам и темп его расхода. Окружение
  // берётся из access-снимка, поэтому профильный ключ виден без отдельного bind.
  usage(config: DeepSeekConfig) {
    return deepSeekUsage({ config, env: accessEnvironment() });
  },

  mcpStatus(config: DeepSeekConfig) {
    return readDeepSeekMcpStatus(config);
  },

  async modes() {
    return [
      {
        id: 'default',
        order: 1,
        label: 'Спрашивать',
        hint: 'Чтение свободно; правки, команды и внешние инструменты требуют разрешения.',
        labelKey: 'core.agentModeAsk',
        hintKey: 'core.agentModeAskHint',
      },
      {
        id: 'auto',
        order: 2,
        label: 'Авто',
        hint: 'Работает в песочнице рабочей папки; расширение доступа подтверждает человек.',
        labelKey: 'core.agentModeAuto',
        hintKey: 'core.agentModeAutoHint',
      },
      {
        id: 'read-only',
        order: 3,
        label: 'Только чтение',
        hint: 'Читает и отвечает; изменения исходников, команды и расширение прав запрещены.',
        labelKey: 'core.agentModeReadOnly',
        hintKey: 'core.agentModeReadOnlyHint',
      },
    ];
  },

  efforts() { return [...DEEPSEEK_EFFORTS]; },
  modelEfforts(model: { efforts?: unknown } | null, ladder: readonly string[] | null) {
    const allowed = Array.isArray(model?.efforts) ? model.efforts as string[] : DEEPSEEK_EFFORTS;
    return Array.isArray(ladder) ? ladder.filter((value) => allowed.includes(value)) : [...allowed];
  },
  seedModels() { return deepSeekSeedModels(); },
  catalog(config: DeepSeekConfig) {
    if (!process.env.DEEPSEEK_API_KEY) return null;
    return readDeepSeekCatalog({ config, env: process.env }).then((result) => result.models);
  },
  catalogCacheKey(config: DeepSeekConfig) {
    return deepSeekCatalogCacheKey(config, process.env);
  },

  // Проектные и служебные MCP входят в одноразовый overlay web-профиля до старта хода.
  /**
   * Подготавливает серверный набор инструментов перед запуском хода.
   * Режим чтения исключает проектные MCP ещё до запуска их процессов.
   */
  async run(options: Parameters<typeof runDeepSeekWebTurn>[0]) {
    if (options.workspaceAccess) {
      const runtime = await preparedDeepSeekRuntime(options.config, options.preparedRuntime);

      if (!options.cwd) {
        throw new Error('Триаж DeepSeek требует каталог результата.');
      }

      return runScopedDsh({
        ...options,
        cwd: options.cwd,
        message: String(options.message ?? ''),
        workspaceAccess: options.workspaceAccess,
        workTools: options.workTools as WorkToolsPort | undefined,
      }, {
        runtime,
        childEnv: (home) => buildDeepSeekChildEnv({ source: options.env ?? process.env, dshHome: home }),
        ...(options.startServer ? { startServer: options.startServer } : {}),
      });
    }

    const project = options.cwd && (options.factory || options.permissionMode !== 'read-only')
      ? await readProjectMcpServers(options.cwd) : { file: null, servers: [], warnings: [] };
    for (const warning of project.warnings) {
      options.log?.warn?.({ file: project.file, warning }, 'DeepSeek: запись .mcp.json пропущена');
    }
    const mcpServers = mergeMcpServers(options.mcpServers || [], project.servers);
    const result = await runDeepSeekWebTurn({ ...options, mcpServers });
    if (result.stopReason === 'cancelled') {
      const error = Object.assign(new Error('Ход DeepSeek остановлен.'), {
        stopped: true,
        sessionId: result.sessionId,
        steps: result.steps,
        contextTokens: result.contextTokens,
        contextWindow: result.contextWindow,
        contextMetric: result.contextMetric,
        contextCache: result.contextCache,
      });
      throw error;
    }
    return result;
  },
};

// Состояние счёта по умолчанию читает изолированный процесс: он не наследует
// подмены fetch этого процесса. Тестам профилей доступа нужен фиксированный
// HTTP-получатель, поэтому фабрика подменяет только транспорт usage, оставляя
// остальные поля адаптера общими.
export function createDeepSeekAdapter(deps: { usageFetch?: typeof fetch } = {}) {
  return {
    ...deepSeekAdapter,
    ...(deps.usageFetch ? {
      usage: (config: DeepSeekConfig) => deepSeekUsage({
        config,
        env: accessEnvironment(),
        fetchImpl: deps.usageFetch,
      }),
    } : {}),
  };
}

export default deepSeekAdapter;
