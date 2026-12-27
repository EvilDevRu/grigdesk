import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { glmGateHash } from '../../../../shared/node/glmGateProtocol.ts';
import type { NativeGateIdentity } from './nativeGuard.ts';

import { DEEPSEEK_PIN } from '../deepseek/contract.ts';
import { buildLaunchFiles } from '../deepseek/profile.ts';
import type { DeepSeekLaunchFiles, YamlValue } from '../deepseek/profile.ts';
import {
  GLM_FACTORY_PROFILE_REVISION, GLM_GOAL_ROUND_LIMIT, GLM_PROFILE_REVISION,
  buildGlmRoute, glmImageInput,
} from './contract.ts';
import type { GlmAccessMode } from './contract.ts';
import { GLM_SEARCH_KEY_ENV } from './env.ts';
import { glmFactoryPolicy, glmFactoryToolPolicy } from './factoryPolicy.ts';
import type { GlmFactoryFilesystem } from './factoryPolicy.ts';
import { GLM_WORK_SERVER_NAME, glmMcpToolName, glmVisibleTools } from './policy.ts';
import { helperCommand, runtimeKind } from '../runtimePaths.ts';
import { shellQuote as quoteShellArgument } from '../../../../shared/lib/shellQuote.ts';

export interface GlmLaunchFilesOptions {
  launchDir: string;
  cwd: string;
  workspaceRoot: string;
  projectRoot: string;
  accessMode: GlmAccessMode;
  model: string;
  transport: 'web' | 'acp';
  settingsDocument: string;
  hooks: {
    ssh: boolean;
    db: boolean;
    strictDb: boolean;
  };
  // Сырые имена инструментов grigdesk-work этого запуска: hook пропускает только их.
  workTools?: readonly string[];
  goalRequested?: boolean;
  workflow?: boolean;
  ralph?: boolean;
  schedule?: boolean;
  askBeforeChanges?: boolean;
  writableRoots?: readonly string[];
  webSearch?: boolean;
  projectMcp?: string;
  mcpServers?: readonly {
    name: string;
    command: string;
    args: readonly string[];
    env: readonly { name: string; value: string }[];
  }[];
  // Только тестовая подмена (DI): адрес фейковой модели и плагин запрета внешнего fetch.
  modelEndpoint?: string;
  egressGuard?: string;
  // Отвязанный этап фабрики: без него профиль чата остаётся прежним байт в байт.
  factory?: GlmFactoryProfileContext;
}

export interface GlmFactoryProfileContext {
  filesystem: GlmFactoryFilesystem;
  browser?: true;
  native?: true;
  nativeWork?: true;
  interaction?: true;
  directSsh?: true;
  directDb?: true;
}

export const GLM_POLICY_HOOK_PATH = fileURLToPath(
  new URL('../../../scripts/glmToolPolicyHook.mts', import.meta.url),
);

// Предел stderr hook в событии hook/result: дескриптор вызова должен влезать целиком.
const HOOK_STDERR_LIMIT = 4000;

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

/**
 * Отпечаток запуска GLM: версия DSH, ревизия профиля, overlay и hooks.
 * Смена ревизии профиля даёт новый отпечаток даже при тех же файлах.
 */
export function glmLaunchFingerprint({
  revision,
  overlay,
  hooks,
}: {
  revision: string;
  overlay: string;
  hooks: string;
}): string {
  return createHash('sha256')
    .update(`${DEEPSEEK_PIN.version}\0${revision}`)
    .update('\0')
    .update(overlay)
    .update('\0')
    .update(hooks)
    .digest('hex');
}

/**
 * Overlay и hooks процесса GLM поверх штатного профиля DSH (Р5): DeepSeek-провайдер и
 * заголовки выключены, модель по умолчанию — zai, маршрут llm-pi-ai вставлен overlay.
 * Web chat использует native gate; Factory и ACP сохраняют свой hook-контракт.
 */
export async function buildGlmLaunchFiles(
  options: GlmLaunchFilesOptions,
): Promise<DeepSeekLaunchFiles & { nativeGate?: NativeGateIdentity }> {
  // Режим и approval этапа выбирает только проверенная функция политики, до записи файлов.
  const factory = options.factory ? glmFactoryPolicy(options.factory.filesystem) : null;
  const catalogOnly = options.model === '';
  const nativeGate = !catalogOnly && options.transport === 'web'
    && (!factory || options.factory?.native === true);
  const approvals = nativeGate && !factory && options.askBeforeChanges
    ? { askBeforeChanges: true as const } : {};
  const chatPolicy = {
    workTools: [...options.workTools ?? []],
    ...options.hooks,
    ...approvals,
    ...(nativeGate ? {
      search: options.webSearch === true,
      image: glmImageInput(options.model),
      presentation: true as const,
      planning: true as const,
      ...(options.workflow ? { workflow: true as const } : {}),
      ...(options.ralph ? { ralph: true as const } : {}),
      ...(options.schedule ? { schedule: true as const } : {}),
      ...(options.goalRequested ? { goal: true as const } : {}),
      ...(options.projectMcp ? { projectMcp: options.projectMcp } : {}),
      delegation: 'native-v2' as const,
    } : {}),
  };
  const factoryNative = options.factory?.native ? {
    workTools: [],
    ssh: options.factory.directSsh !== true,
    db: options.factory.directDb !== true,
    strictDb: options.factory.directDb !== true,
    search: options.webSearch === true,
    image: glmImageInput(options.model),
    presentation: true as const,
    ...(options.factory.interaction ? { planning: true as const } : {}),
    ...(options.schedule ? { schedule: true as const } : {}),
    ...(options.factory.nativeWork ? {
      delegation: 'native-v2' as const,
      workflow: true as const,
      ralph: true as const,
      goal: true as const,
    } : {}),
  } : undefined;
  const policy = options.factory
    ? glmFactoryToolPolicy(options.factory.filesystem, options.workspaceRoot,
      options.factory.browser === true, factoryNative, options.factory.interaction === true,
      options.projectMcp) : chatPolicy;
  const visibleTools = factoryNative
    ? glmVisibleTools(factoryNative).filter((name) => name !== 'ask_user_question' || options.factory?.interaction)
    : glmVisibleTools(chatPolicy);
  const launchId = randomUUID();
  const route = {
    ...buildGlmRoute(options.accessMode),
    ...(options.modelEndpoint ? { baseURL: options.modelEndpoint } : {}),
  } as { [key: string]: YamlValue };

  if (catalogOnly) {
    delete route.apiKeyEnv;
  }

  const defaultModel = { provider: 'zai', model: options.model };
  const policyFile = path.join(path.resolve(options.launchDir), 'glm-policy.json');
  const policyHelper = helperCommand('glm-tool-policy-hook', ['--policy', policyFile]);
  // Source-сериализация сохраняет обычный chat profile и его fingerprint байт в байт.
  // В payload команда берётся из каталога, пути и аргументы экранируются общим serializer.
  const policyCommand = runtimeKind() === 'packaged'
    ? [policyHelper.command, ...policyHelper.args].map(quoteShellArgument).join(' ') : [
      shellQuote(process.execPath),
      shellQuote(GLM_POLICY_HOOK_PATH),
      '--policy',
      shellQuote(policyFile),
    ].join(' ');
  const files = await buildLaunchFiles({
    launchDir: options.launchDir,
    cwd: options.cwd,
    workspaceRoot: options.workspaceRoot,
    writableRoots: options.writableRoots,
    mode: catalogOnly ? 'read-only' : factory?.mode ?? 'workspace-write',
    // Согласие на точный MCP идёт в callback этапа. Запросы расширения ФС он отклоняет.
    approval: catalogOnly ? 'never' : options.projectMcp ? 'ask' : factory?.approval ?? 'ask',
    transport: options.transport,
    mcpServers: options.mcpServers,
    nativeSettingsDocument: options.settingsDocument,
    hooks: {
      bashToolName: 'bash',
      ssh: options.hooks.ssh,
      db: options.hooks.db,
      strictDb: options.hooks.strictDb,
      instructions: { projectRoot: options.projectRoot },
    },
  }, {
    pin: `${DEEPSEEK_PIN.version}\0${factory ? GLM_FACTORY_PROFILE_REVISION : GLM_PROFILE_REVISION}`,
    rows: [
      ...(nativeGate ? [{
        id: 'agent-presets', config: {
          default: 'grigdesk-glm', includeUserRoot: false,
        }
      }, {
        id: 'goal', config: { defaultMaxGoalRounds: GLM_GOAL_ROUND_LIMIT },
      }, {
        id: 'goal-round-driver', disabled: !options.goalRequested && !options.factory?.nativeWork,
      }, {
        id: 'web-search-deepseek', config: { apiKeyEnv: GLM_SEARCH_KEY_ENV },
      }, {
        id: 'web', config: { searchProvider: 'deepseek-official', fetchProvider: 'http' },
      }] : []),
      ...(options.transport === 'web' ? [
        nativeGate && options.schedule
          ? { id: 'schedule', config: { grigdeskManaged: true } }
          : { id: 'schedule', disabled: true },
      ] : []),
      { id: 'llm-deepseek', disabled: true },
      { id: 'session-title-llm', disabled: true },
      ...(options.model ? [{
        id: options.transport === 'web' ? 'agent-default-model' : 'acp',
        config: defaultModel,
      }] : []),
    ],
    insert: [
      ...(nativeGate ? [{
        id: 'grigdesk-glm-gate',
        name: 'grigdesk:glm-gate',
        config: {
          command: `${policyCommand} --native-gate`,
          policyFile,
          launchId,
          visibleTools,
          workToolNames: 'rawTools' in policy ? policy.rawTools
            : (options.workTools ?? []).map((name) => glmMcpToolName(GLM_WORK_SERVER_NAME, name)),
        },
      }] : []),
      {
        id: 'llm-pi-ai',
        name: '@deepseek-ai/dsh-llm-pi-ai',
        config: { providers: { zai: route } },
      },
      ...(options.egressGuard
        ? [{ id: 'grigdesk-glm-egress-guard', name: pathToFileURL(options.egressGuard).href }]
        : []),
    ],
    preToolUse: {
      matcher: '*',
      command: policyCommand,
      timeout: 30,
    },
    // Тот же hook на каждый prompt пишет маркер hooks-alive: регистрация проверяется ходом.
    userPromptSubmit: [{ command: policyCommand, timeout: 30 }],
    hooksConfig: { stderrSummaryMaxChars: HOOK_STDERR_LIMIT },
    // Готовность grigdesk-work обязательна до prompt, а потеря после неё останавливает ход:
    // без автоматического перезапуска сервера потерю видно как ошибку вызова.
    mcpConfig: {
      failOnStartupError: true,
      reconnect: { enabled: false },
      ...(nativeGate ? { singleStdioLaunch: true } : {}),
    },
  });

  await fs.writeFile(policyFile, `${JSON.stringify(policy)}\n`, { mode: 0o600 });
  await fs.chmod(policyFile, 0o600);

  if (nativeGate) {
    const hooks = JSON.parse(await fs.readFile(files.hooksPath, 'utf8'));

    delete hooks.hooks.PreToolUse;
    hooks.hooks.UserPromptSubmit[0].hooks = hooks.hooks.UserPromptSubmit[0].hooks.slice(0, 1);
    await fs.writeFile(files.hooksPath, `${JSON.stringify(hooks, null, 2)}\n`, { mode: 0o600 });

    const overlay = await fs.readFile(files.overlayPath, 'utf8');

    files.fingerprint = glmLaunchFingerprint({
      revision: GLM_PROFILE_REVISION,
      overlay,
      hooks: JSON.stringify(hooks, null, 2) + '\n',
    });
  }

  return {
    ...files,
    ...(nativeGate ? {
      nativeGate: {
        launchId,
        policyHash: glmGateHash(policy),
        ...approvals,
      },
    } : {}),
  };
}
