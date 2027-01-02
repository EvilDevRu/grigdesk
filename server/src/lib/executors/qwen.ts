import type { ExecutorAdapter, ExecutorProbe } from './index.ts';
import { directSshSetting } from './_directSshPolicy.ts';
import { additionalWorkspaceWrite, additionalWorkspaceWriteSetting } from '../chat/workspaceWrite.ts';
import { ExecutorRuntimeError } from './errors.ts';
import { runPreparedDistribution } from '../providerInstall/distributionPlan.ts';
import { canManageDeepSeekBinary, selectedDeepSeekBinary } from '../deepseek/distribution.ts';
import {
  availableDeepSeekRelease, deepSeekDeliveryGroup, deepSeekDistributionActions,
  prepareDeepSeekDistribution, refreshDeepSeekDelivery,
} from '../deepseek/delivery.ts';
import { prepareDeepSeekChatRuntime, preparedDeepSeekRuntime } from '../deepseek/preparedRuntime.ts';
import { probeDeepSeekRuntime, resolveDeepSeekRuntimeAsync } from '../deepseek/runtimeProcess.ts';
import { readHarnessSkillCommands } from '../deepseek/skillCommands.ts';
import { projectQwenModels, qwenCatalog } from '../qwen/catalog.ts';
import { qwenDiscoveryStatus } from '../qwen/discovery.ts';
import { requireQwenHarnessRuntime, runQwenHarness } from '../qwen/harness.ts';
import { requireQwenSandbox } from '../qwen/harnessSandbox.ts';
import { mediaRoute } from '../dshMedia/catalog.ts';
import { selectedQwenService } from '../qwen/services.ts';
import { qwenConfig, readQwenSnapshot, qwenCredentials } from '../qwen/settings.ts';
import { QWEN_TURN_FAILURE_RULES } from '../qwen/turnFailureRules.ts';
import { qwenUsage } from '../qwen/usage.ts';
import { qwenCloudConnection } from '../qwen/cloudConnection.ts';
import { resolveQwenWorkspace } from '../qwen/workspace.ts';
import { QWEN_UNTRUSTED_INPUT, runQwenUntrusted } from '../qwen/modelOnly.ts';

const adapter: ExecutorAdapter = {
  id: 'qwen',
  name: 'Qwen',
  vendor: 'Alibaba Cloud',
  type: 'universal',
  color: '#6153d9',
  order: 6,
  effortHints: {
    none: 'Отключает рассуждение.',
    low: 'Низкая глубина рассуждения.',
    medium: 'Средняя глубина рассуждения.',
    high: 'Высокая глубина рассуждения. Уровень по умолчанию у qwen4-max.',
    xhigh: 'Максимальная глубина рассуждения.',
    max: 'Самая высокая глубина, доступная модели; дольше и дороже.',
  },
  bin: (config) => selectedDeepSeekBinary(qwenConfig(config)),
  distributionInstallGroup: deepSeekDeliveryGroup,
  async prepareDistribution(config, request, environment) {
    await requireQwenSandbox();

    return prepareDeepSeekDistribution(qwenConfig(config), request, environment);
  },
  distributionActions: (config) => deepSeekDistributionActions(qwenConfig(config)),
  refreshDistribution: process.platform === 'android' ? undefined
    : (config, signal, force) => refreshDeepSeekDelivery(qwenConfig(config), signal, force),
  installDistribution: runPreparedDistribution,
  /**
   * Общий Harness и готовность Qwen отражаются отдельно, чтобы ошибка Qwen
   * не скрывала версию и действия уже установленной программы.
   */
  distribution(config, probe) {
    const settings = qwenConfig(config);
    const managed = canManageDeepSeekBinary(settings);

    return {
      managed: true,
      kind: 'binary',
      label: 'DeepSeek Harness',
      // Проверка обновлений общая с DeepSeek. Версия оттуда не означает,
      // что этот сервер может установить или запустить Qwen.
      canInstall: !probe?.requirement,
      external: !managed,
      ...(probe?.binaryVersion ? { installedVersion: probe.binaryVersion } : {}),
      ...(probe && !probe.requirement ? availableDeepSeekRelease(settings, probe.binaryVersion) : {}),
      ...(probe?.ok ? { runtimeVersion: probe.runtimeVersion || probe.version || undefined } : {}),
      ...(probe && !probe.ok ? { problem: {
        message: probe.error || 'Не удалось проверить DeepSeek Harness для Qwen.',
      } } : {}),
    };
  },
  /**
   * Доступность проверяется по тому же ELF и правам, которые потребляет ход.
   * Каталог моделей сам по себе не подтверждает готовность исполнителя.
   */
  async probe(config) {
    const settings = qwenConfig(config);
    let result: ExecutorProbe = { ok: false, version: null };

    try {
      await requireQwenSandbox();

      const runtime = await resolveDeepSeekRuntimeAsync(settings);

      result = await probeDeepSeekRuntime(settings, runtime);
      requireQwenHarnessRuntime(runtime);

      return result;
    } catch (error) {
      const code = (error as { code?: string })?.code;
      const message = error instanceof ExecutorRuntimeError ? error.message
        : code === 'deepseek_binary_missing' ? 'Бинарник DeepSeek Harness отсутствует.' : undefined;

      return {
        ...result,
        ok: false,
        version: null,
        code,
        ...(code === 'platform_capability_unsupported' || code === 'qwen_sandbox_unavailable'
          ? { requirement: 'linux-bwrap' as const } : {}),
        error: message,
      };
    }
  },
  /**
   * Допуск сессии закрепляет проверенную сборку до удаления или смены её памяти.
   * Этот же handle используется при последующем запуске процесса.
   */
  async prepareRuntime(config, options) {
    await requireQwenSandbox();

    const settings = qwenConfig(config);
    const prepared = await prepareDeepSeekChatRuntime(settings, options);
    const runtime = await preparedDeepSeekRuntime(settings, prepared);

    requireQwenHarnessRuntime(runtime);

    return prepared;
  },
  /**
   * Наличие ключа не отменяет отказ API каталога этого подключения.
   * Ошибка discovery уже очищена от значений ключа и ответа провайдера.
   */
  auth(config) {
    let available = Boolean(process.env.DASHSCOPE_API_KEY);

    try {
      available = readQwenSnapshot(config).envKeys.some((key) => Boolean(process.env[key]));
    } catch { /* Каталог покажет ошибку конфигурации отдельно. */ }

    const discovery = available ? qwenDiscoveryStatus(config) : undefined;

    return {
      mode: 'api-key',
      label: discovery?.message || (available ? 'Ключ API настроен.' : 'Настройте API-ключ.'),
      available: available && (discovery?.ready ?? true),
    };
  },
  credentials: qwenCredentials,
  browserCredentials: qwenCloudConnection(),
  usageRequiresRuntime: false,
  usagePresentation: { freshness: true, spentLabel: true },
  usage: qwenUsage,
  catalogLive: true,
  catalog: qwenCatalog,
  catalogCacheKey: (config) => `${readQwenSnapshot(config).fingerprint}:qwen-harness`,
  catalogAccessScope: (config) => {
    try {
      return readQwenSnapshot(config).fingerprint;
    } catch {
      return 'invalid';
    }
  },
  /**
   * Подсказки при загрузке карточки берутся из ручных маршрутов.
   * Живой каталог загружается отдельным запросом после подключения.
   */
  seedModels() {
    try {
      return projectQwenModels(readQwenSnapshot({}));
    } catch {
      return [];
    }
  },
  inTurnInput: {
    protocol: 1,
    text: true,
    images: true,
    confirmation: 'forwarded',
  },
  untrustedInput: QWEN_UNTRUSTED_INPUT,
  runUntrusted: (input: Parameters<typeof runQwenUntrusted>[0]) => runQwenUntrusted(input),
  workToolsTransport: 'mcp',
  /**
   * Только автоматический каталог выбранного сервиса. Ручные маршруты
   * и чужие ключи из settings.json не дают права на генерацию.
   */
  mediaAccess(config) {
    try {
      const key = process.env.DASHSCOPE_API_KEY;
      const route = key && readQwenSnapshot(config).automatic
        ? mediaRoute('qwen', selectedQwenService().baseUrl) : undefined;

      return route && key ? { route, key } : undefined;
    } catch {
      return undefined;
    }
  },
  mcpStatus: () => ({ servers: [], note: 'MCP выдаётся сервером для каждого хода.' }),
  commands: () => readHarnessSkillCommands(),
  workdir: { switch: 'reseed', roots: 'multi' },
  writeAdditionalFolders: (settings) => additionalWorkspaceWrite(settings, true),
  /**
   * Путь и дополнительные корни проверяются до переключения памяти.
   * Та же проверка повторяется перед передачей корней процессу.
   */
  async validateWorkdir({ cwd, extraDirs }) {
    return { extraDirs: (await resolveQwenWorkspace(cwd, extraDirs)).extraDirs };
  },
  directSshPolicy: { enforcement: 'command-hook', note: 'Проверка перед исполнением инструмента.' },
  settings: [directSshSetting(), additionalWorkspaceWriteSetting(true)],
  modes: () => [
    {
      id: 'default',
      label: 'Спрашивать',
      order: 1,
    },
    {
      id: 'auto',
      label: 'Авто',
      order: 2,
    },
    {
      id: 'plan',
      label: 'План',
      order: 3,
    },
    {
      id: 'yolo',
      label: 'Без подтверждений',
      order: 4,
    },
  ],
  sessionBinding: {
    authProfileId: (config) => readQwenSnapshot(config).fingerprint,
    securityProfile: (_config, settings) => `qwen-harness-v1:ssh=${settings?.blockDirectSsh !== false}`,
  },
  turnFailureRules: QWEN_TURN_FAILURE_RULES,
  compaction: { kind: 'summary' },
  run: runQwenHarness,
};

export default adapter;
