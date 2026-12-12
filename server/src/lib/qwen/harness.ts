import os from 'node:os';
import { realpath } from 'node:fs/promises';
import path from 'node:path';

import { BROWSER_DESCRIPTOR } from '../../../../shared/browser/browserTool.ts';
import { isRecord, recordOrEmpty } from '../../../../shared/lib/objects.ts';

import { additionalWorkspaceWrite, withinWorkspace } from '../chat/workspaceWrite.ts';
import { preparedDeepSeekRuntime, requireDeepSeekToolPermissions } from '../deepseek/preparedRuntime.ts';
import type { DeepSeekRuntimeDescriptor } from '../deepseek/runtimeProcess.ts';
import { DSH_TRANSIENT_RETRY_POLICY } from '../deepseek/turnFailureRules.ts';
import { runDeepSeekWebTurn } from '../deepseek/webRuntime.ts';
import { ExecutorRuntimeError } from '../executors/errors.ts';
import type { ExecutorRunInput } from '../executors/index.ts';
import { qwenTurnAttachments } from './attachments.ts';
import {
  declaredQwenImageInput, projectQwenModels, qwenReasoning, qwenTokenLimits, resolveQwenImageInput,
} from './catalog.ts';
import { resolveQwenSnapshot } from './discovery.ts';
import { startQwenHarness } from './harnessSandbox.ts';
import { readQwenMarketplace } from './marketplace.ts';
import { openQwenModelGateway, type QwenGatewayLog } from './modelGateway.ts';
import { qwenModelProvider } from './modelProvider.ts';
import { qwenConfig } from './settings.ts';
import { resolveQwenWorkspace } from './workspace.ts';

const KEY_NAME = 'GRIGDESK_QWEN_ROUTE_KEY';
// Запасной бюджет одного обращения и отдельный потолок стоимости фабрики.
const DEFAULT_MAX_OUTPUT_TOKENS = 8192;
const APIS = new Map([
  ['openai', 'openai-completions'],
  ['anthropic', 'anthropic-messages'],
  ['gemini', 'google-generative-ai'],
]);
const FACTORY_STATUS_TOOLS = new Set([
  'mcp__factory-status__stage_progress',
  'mcp__factory-status__stage_result',
]);
const FACTORY_BROWSER_TOOL = `mcp__factory-status__${BROWSER_DESCRIPTOR.name}`;
// Alpha.2, собранная до перехода native gate на agent/created, блокирует все ходы.
const EARLY_ALPHA_COMPOSITION =
  'grigdesk-host-web-acp-v5:32fc82885b7724b2fc8714b421f225b8e62ef511fc5f31fc18c563413867b43a';

/**
 * Запись модели в маршрут llm-pi-ai. Входы совпадают с карточкой каталога:
 * overlay хода и vision-выбор не расходятся в поддержке изображений, а бюджет
 * вывода остаётся ограничен окном модели.
 */
export function qwenHarnessModel(input: {
  id: string;
  name: string;
  imagesEnabled: boolean;
  context: number;
  maxTokens: number;
  reasoning?: { efforts: Readonly<Record<string, string>> };
}) {
  return {
    id: input.id,
    name: input.name,
    input: input.imagesEnabled ? ['text', 'image'] : ['text'],
    contextWindow: input.context,
    maxTokens: Math.min(input.context, input.maxTokens),
    ...(input.reasoning ? { reasoningEfforts: input.reasoning.efforts } : {}),
  };
}

/**
 * Каталог можно прочитать отдельно, но рабочий запуск требует встроенного
 * маршрутизатора и рабочего native gate этой поставки Harness.
 */
export function requireQwenHarnessRuntime(runtime: DeepSeekRuntimeDescriptor) {
  const inputs = runtime.metadata?.glm?.inputs;

  if (!inputs?.llmPiAi) {
    throw new ExecutorRuntimeError(
      'qwen_harness_plugin_missing', 'В установленном DeepSeek Harness отсутствует плагин llm-pi-ai.',
    );
  }

  if (inputs.inputIdentity.composition === EARLY_ALPHA_COMPOSITION) {
    throw new ExecutorRuntimeError(
      'qwen_harness_outdated',
      'Ранняя сборка DeepSeek Harness блокирует ходы Qwen. Обновите DeepSeek Harness.',
    );
  }

  requireDeepSeekToolPermissions(runtime);
}

/**
 * Один безопасный маршрут связывает сохранённый id GrigDesk, URL сервиса и
 * ключ. Выбор делается до запуска процесса и не зависит от настроек Harness.
 */
export async function runQwenHarness(input: ExecutorRunInput & {
  log?: QwenGatewayLog;
  factoryBrowser?: boolean;
}) {
  const config = qwenConfig(input.config);
  const runtime = await preparedDeepSeekRuntime(config, input.preparedRuntime);

  requireQwenHarnessRuntime(runtime);

  if (!input.cwd || !config.deepseekBin
    || !config.qwenRuntimeHome || !path.isAbsolute(config.qwenRuntimeHome)) {
    throw new Error('Qwen: не заданы рабочая папка или приватный каталог Harness.');
  }

  const workspace = await resolveQwenWorkspace(input.cwd, input.extraDirs);
  const snapshot = await resolveQwenSnapshot(config, { signal: input.signal });
  // Справочник нужен и для уровней усилия, и для зрения моделей с «голым» листингом.
  // Его недоступность не блокирует ход: readQwenMarketplace возвращает пустую карту.
  const marketplace = input.effort || snapshot.models.some((entry) =>
    declaredQwenImageInput(entry.entry) === undefined)
    ? await readQwenMarketplace(snapshot) : undefined;

  input.signal?.throwIfAborted();

  const models = projectQwenModels(snapshot, marketplace).filter((entry) => !entry.nonChat);
  const selected = models.find((entry) => entry.id === (input.model || models[0]?.id));
  const model = selected && snapshot.models.find((entry) => entry.id === selected.id);
  const provider = model && qwenModelProvider(model);
  const api = provider && APIS.get(provider.protocol);

  if (!model || !provider || !api || !process.env[provider.envKey]) {
    throw new Error('Qwen: выбранная модель или ключ отсутствует в каталоге подключения.');
  }

  const mode = input.permissionMode || 'default';
  const factory = input.factory === true;
  const qwenWorkflow = !factory && runtime.capabilities.qwenWorkflow === true;
  const id = String(model.entry.id);
  const published = marketplace?.get(id);
  const capability = qwenReasoning(model.entry, provider.protocol, provider.baseUrl, published);
  const effort = selected.efforts.includes(input.effort || '') ? input.effort : undefined;

  if (input.effort && !effort) {
    throw new ExecutorRuntimeError('effort_unavailable', 'Qwen: выбранное усилие недоступно для модели.');
  }

  // При пустом выборе сохраняем прежний запрос без параметра: даже native `off`
  // в карте уровней может отправить `none`, если уровень явно не выбран.
  const reasoning = effort ? capability : undefined;
  const harnessEffort = reasoning && Object.keys(reasoning.efforts).find((level) =>
    reasoning.efforts[level] === effort);
  const stateOnly = input.factoryFilesystem === 'state-only';
  const readOnly = mode === 'plan' || mode === 'read-only';

  if (!['default', 'auto', 'plan', 'read-only', 'yolo', 'workspace-write'].includes(mode)) {
    throw new Error('Qwen: выбранный режим недоступен в DeepSeek Harness.');
  }

  const imagesEnabled = resolveQwenImageInput(model.entry, {
    automatic: snapshot.automatic,
    published,
  });
  const attachmentsDir = typeof input.attachmentsDir === 'string' ? input.attachmentsDir : undefined;
  const attachmentRoot = attachmentsDir && await realpath(attachmentsDir).catch(() => undefined);
  const extraDirs = workspace.extraDirs.filter((directory) => directory !== attachmentRoot);
  const roots = [workspace.cwd, ...extraDirs];
  const writeExtraDirs = !readOnly && !stateOnly
    && (factory || additionalWorkspaceWrite(recordOrEmpty(input.providerSettings), true));
  const readOnlyExtraDirs = extraDirs.filter((directory) => !withinWorkspace(workspace.cwd, directory));
  const { promptImages, readSteerImages } = await qwenTurnAttachments({
    imagesEnabled,
    paths: Array.isArray(input.attachmentPaths) ? input.attachmentPaths : [],
    root: attachmentsDir,
    signal: input.signal,
  });
  const context = 'context' in selected ? selected.context : 32768;
  const limits = qwenTokenLimits(id, provider.protocol, provider.baseUrl);
  let maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS;

  // Паспортный бюджет применяется в чате с полным окном.
  // При уменьшенном вручную окне резервный потолок оставляет место для входа.
  if (!factory && limits && context >= limits.context) {
    maxOutputTokens = (effort === 'none' ? limits.maxOutputTokensWithoutThinking : undefined)
      ?? limits.maxOutputTokens;
  }

  const mcpServers = (Array.isArray(input.mcpServers) ? input.mcpServers : []).filter(isRecord)
    .map((server) => ({
      name: String(server.name),
      command: String(server.command),
      args: Array.isArray(server.args) ? server.args.map(String) : [],
      env: Array.isArray(server.env) ? server.env : [],
    }));
  const readonly = (input.pluginDocsDirs || [])
    .filter((value): value is string => typeof value === 'string' && path.isAbsolute(value));
  const agentsHome = factory ? undefined : path.join(os.homedir(), '.agents');
  const broker = await openQwenModelGateway({ ...snapshot, models: [model] },
    mcpServers.some((server) => server.name === 'grigdesk-work'), input.log, qwenWorkflow);

  try {
    const result = await runDeepSeekWebTurn({
      ...input,
      config: {
        ...config,
        deepseekBin: config.deepseekBin,
        deepseekRuntimeHome: path.join(config.qwenRuntimeHome, 'harness'),
      },
      factory,
      projectRoot: workspace.cwd,
      cwd: workspace.cwd,
      extraDirs,
      mcpServers,
      chatKey: String(input.chatKey || ''),
      effort: harnessEffort,
      permissionMode: mode === 'plan' ? 'read-only'
        : mode === 'yolo' || mode === 'workspace-write' ? 'auto' : mode,
      model: JSON.stringify([provider.id, id]),
      onPermission: async (request) => {
        if (factory) {
          const tool = String(request.tool);

          return { allow: FACTORY_STATUS_TOOLS.has(tool) || input.factoryBrowser === true
            && tool === FACTORY_BROWSER_TOOL };
        }

        if (mode === 'yolo' && !request.isQuestion
          && recordOrEmpty(request.input).sandbox_permissions !== 'danger-full-access') {
          return { allow: true };
        }

        const approve = input.onPermission as Parameters<typeof runDeepSeekWebTurn>[0]['onPermission'];

        return approve ? approve(request) : { allow: false };
      },
      onRunMetadata: (metadata) => input.onRunMetadata?.({ ...metadata, actualModelId: model.id }),
      startServer: (options) => startQwenHarness(options, {
        writable: readOnly ? [] : writeExtraDirs ? roots : [workspace.cwd],
        readonlyWorkspace: !readOnly && !stateOnly && !writeExtraDirs ? readOnlyExtraDirs : [],
        readonly: [
          ...readonly,
          ...readOnly ? roots : [],
        ],
        masked: [...roots, ...stateOnly && config.rootDir ? [config.rootDir] : []],
        dataHome: config.dataHome,
        sourceRoot: stateOnly ? config.rootDir : undefined,
        skillDir: agentsHome && path.join(agentsHome, 'skills'),
        mcpServers: readOnly && !factory
          ? mcpServers.filter((server) => server.name === 'grigdesk-work') : mcpServers,
      }),
    }, {
      journalProvider: 'qwen',
      ...(qwenWorkflow ? { qwenWorkflow: { additionalRoots: extraDirs } } : {}),
      credential: { name: KEY_NAME, value: broker.token },
      promptImages,
      readSteerImages,
      modelRoute: {
        provider: provider.id,
        model: id,
        agentsHome,
        writableRoots: writeExtraDirs ? extraDirs : [],
        config: {
          api,
          baseURL: `${broker.origin}/${provider.id}`,
          apiKeyEnv: KEY_NAME,
          ...(api === 'openai-completions' ? { compat: {
            maxTokensField: 'max_tokens',
            supportsStore: false,
            supportsDeveloperRole: false,
            ...(reasoning ? { supportsReasoningEffort: true, thinkingFormat: reasoning.format } : {}),
          } } : {}),
          retryPolicy: DSH_TRANSIENT_RETRY_POLICY,
          models: [qwenHarnessModel({
            id,
            name: String(model.entry.name || id),
            imagesEnabled,
            context,
            maxTokens: maxOutputTokens,
            reasoning,
          })],
        },
      },
    });

    return { ...result, ...(result.actualModel ? { actualModel: model.id } : {}) };
  } finally {
    await broker.close();
  }
}
