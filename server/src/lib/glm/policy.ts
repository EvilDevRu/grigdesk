import { createHash } from 'node:crypto';

import { evaluateDirectCommand } from '../executors/_directSshPolicy.ts';
import {
  GLM_GOAL_ROUND_LIMIT,
  GLM_MCP_HASH_LENGTH,
  GLM_MCP_NAME_LIMIT,
  GLM_NATIVE_TOOLS,
  canonicalGlmJson,
} from './contract.ts';

export interface GlmToolPolicy {
  workTools: readonly string[];
  ssh: boolean;
  db: boolean;
  strictDb: boolean;
  delegation?: 'foreground-v1' | 'native-v2';
  goal?: true;
  search?: boolean;
  image?: boolean;
  presentation?: true;
  planning?: true;
  workflow?: true;
  ralph?: true;
  schedule?: true;
  askBeforeChanges?: true;
  projectMcp?: string;
}

export type GlmToolKind = 'read' | 'search' | 'edit' | 'execute' | 'question' | 'plan' | 'mcp' | 'other';

export interface GlmToolDecision {
  allow: boolean;
  kind: GlmToolKind;
  reason: string;
}

export const GLM_WORK_SERVER_NAME = 'grigdesk-work';

// Точное имя сервера отделяется от имени инструмента по границе `__`.
const SERVER_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]|_(?!_))*[A-Za-z0-9]$/u;

/**
 * Короткое имя без двойного подчёркивания сохраняет границу MCP-сервера.
 * Она остаётся читаемой и в нормализованном имени инструмента с хэшем.
 */
export function glmMcpServerNameAllowed(name: string): boolean {
  return typeof name === 'string' && name.length <= 32 && SERVER_NAME.test(name);
}

/**
 * Префикс GrigDesk зарезервирован для служебных серверов.
 * Проектная регистрация не может получить разрешения под служебным именем.
 */
export function glmProjectMcpNameAllowed(name: string): boolean {
  return glmMcpServerNameAllowed(name) && !/^grigdesk-/iu.test(name);
}

const KINDS: Readonly<Record<string, GlmToolKind>> = Object.freeze({
  read: 'read',
  // Просмотр изображения — чтение: other требовал бы лишнего ручного подтверждения.
  // Поддержку image input выбранной модели проверяет инструмент Harness.
  read_image: 'read',
  glob: 'search',
  grep: 'search',
  web_search: 'search',
  web_fetch: 'read',
  write: 'edit',
  edit: 'edit',
  bash: 'execute',
  // Загрузчик навыка читает инструкции в контекст сессии: тип read, а не other,
  // чтобы вызов не требовал обязательного ручного подтверждения человека.
  skill: 'read',
  // Фоновые задачи процесса: чтение состояния и вывода, остановка своей задачи.
  job_list: 'read',
  job_output: 'read',
  job_kill: 'execute',
  ask_user_question: 'question',
  todo_write: 'plan',
  get_goal: 'read',
  create_goal: 'plan',
  update_goal: 'plan',
  exit_plan_mode: 'plan',
  present: 'read',
  list_subagent_models: 'read',
  list_agents: 'read',
  wait_agent: 'read',
  send_message: 'execute',
  interrupt_agent: 'execute',
  workflow: 'execute',
  ralph: 'execute',
  structured_output: 'other',
  schedule_create: 'execute',
  schedule_edit: 'execute',
  schedule_list: 'read',
  schedule_view: 'read',
});

const SCHEDULE_TOOLS = ['schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view'];
const GOAL_TOOLS = ['get_goal', 'create_goal', 'update_goal'];
const DELEGATION_TOOLS = ['subagent', 'subagent_fork'];
const DELEGATION_CONTROL = ['list_subagent_models', 'list_agents', 'wait_agent', 'send_message', 'interrupt_agent'];

/**
 * Одна таблица определяет выдачу схемы и допуск вызова до разбора аргументов.
 * MCP проходит отдельную проверку точного inventory или выданного сервера.
 */
export function glmVisibleTools(policy: GlmToolPolicy): string[] {
  return [
    ...GLM_NATIVE_TOOLS.filter((name) => (name !== 'web_search' || policy.search !== false)
      && (name !== 'read_image' || policy.image !== false)),
    ...(policy.delegation ? [...DELEGATION_TOOLS, 'get_goal'] : []),
    ...(policy.delegation === 'native-v2' ? DELEGATION_CONTROL : []),
    ...(policy.goal ? ['create_goal', 'update_goal'] : []),
    ...(policy.planning ? ['exit_plan_mode'] : []),
    ...(policy.schedule ? SCHEDULE_TOOLS : []),
    ...(policy.presentation ? ['present'] : []),
    ...(policy.workflow ? ['workflow'] : []),
    ...(policy.ralph ? ['ralph'] : []),
    ...(policy.workflow || policy.ralph ? ['structured_output'] : []),
  ];
}

/**
 * Имя MCP-инструмента по формуле dsh-mcp-client: `mcp__<сервер>__<инструмент>`;
 * при любой нормализации или длине больше 64 — префикс и хвост sha256 «сервер\0инструмент».
 */
export function glmMcpToolName(server: string, tool: string): string {
  const joined = `mcp__${server}__${tool}`;
  const normalized = joined.replace(/[^A-Za-z0-9_-]/gu, '_');

  if (normalized === joined && normalized.length <= GLM_MCP_NAME_LIMIT) {
    return normalized;
  }

  const hash = createHash('sha256').update(`${server}\0${tool}`).digest('hex').slice(0, GLM_MCP_HASH_LENGTH);

  return `${normalized.slice(0, GLM_MCP_NAME_LIMIT - GLM_MCP_HASH_LENGTH - 1)}_${hash}`;
}

/**
 * Тип действия — только по точному имени инструмента, без догадок по заголовку.
 * MCP-имена получают тип mcp, всё прочее — other.
 */
export function glmToolKind(name: string): GlmToolKind {
  if (Object.hasOwn(KINDS, name)) {
    return KINDS[name]!;
  }

  return name.startsWith('mcp__') ? 'mcp' : 'other';
}

/**
 * Хэш аргументов вызова: sha256 канонического JSON (ключи отсортированы рекурсивно).
 * Одни и те же аргументы дают один хэш при любом порядке ключей.
 */
export function glmArgumentsHash(input: unknown): string {
  return createHash('sha256').update(canonicalGlmJson(input)).digest('hex');
}

/**
 * Политика запуска принимается только целиком; иначе hook падает и отказывает (exit 2).
 * Неверная форма — исключение, а не молча пустой инвентарь.
 */
export function parseGlmToolPolicy(value: unknown): GlmToolPolicy {
  const policy = value as Partial<GlmToolPolicy> | null;

  if (!policy || typeof policy !== 'object' || !Array.isArray(policy.workTools)
    || policy.workTools.some((name) => typeof name !== 'string' || !name)
    || typeof policy.ssh !== 'boolean' || typeof policy.db !== 'boolean'
    || typeof policy.strictDb !== 'boolean'
    || policy.goal !== undefined && policy.goal !== true
    || policy.search !== undefined && typeof policy.search !== 'boolean'
    || policy.image !== undefined && typeof policy.image !== 'boolean'
    || policy.presentation !== undefined && policy.presentation !== true
    || policy.planning !== undefined && policy.planning !== true
    || policy.workflow !== undefined && policy.workflow !== true
    || policy.ralph !== undefined && policy.ralph !== true
    || policy.schedule !== undefined && policy.schedule !== true
    || policy.askBeforeChanges !== undefined && policy.askBeforeChanges !== true
    || policy.projectMcp !== undefined && !glmProjectMcpNameAllowed(policy.projectMcp)
    || policy.delegation !== undefined && !['foreground-v1', 'native-v2'].includes(policy.delegation)) {
    throw new TypeError('Политика инструментов GLM повреждена');
  }

  return {
    workTools: [...policy.workTools],
    ssh: policy.ssh,
    db: policy.db,
    strictDb: policy.strictDb,
    ...(policy.delegation ? { delegation: policy.delegation } : {}),
    ...(policy.goal ? { goal: policy.goal } : {}),
    ...(policy.search !== undefined ? { search: policy.search } : {}),
    ...(policy.image !== undefined ? { image: policy.image } : {}),
    ...(policy.presentation ? { presentation: true } : {}),
    ...(policy.planning ? { planning: true } : {}),
    ...(policy.workflow ? { workflow: true } : {}),
    ...(policy.ralph ? { ralph: true } : {}),
    ...(policy.schedule ? { schedule: true } : {}),
    ...(policy.askBeforeChanges ? { askBeforeChanges: true } : {}),
    ...(policy.projectMcp ? { projectMcp: policy.projectMcp } : {}),
  };
}

/**
 * Цель может запускать новые раунды, поэтому мутации доступны только по запросу человека.
 * Предел проверяется до изменения состояния, включая редактирование существующей цели.
 */
function decideGoal(name: string, input: unknown, policy: GlmToolPolicy): GlmToolDecision {
  const max = (input as { max_goal_rounds?: unknown } | null)?.max_goal_rounds;
  const valid = max === undefined || typeof max === 'number'
    && Number.isSafeInteger(max) && max >= 1 && max <= GLM_GOAL_ROUND_LIMIT;
  const allow = valid && (policy.goal === true || name === 'get_goal');
  const reason = valid ? 'Для изменения цели используйте /goal' : `Лимит цели — ${GLM_GOAL_ROUND_LIMIT}`;

  return {
    allow,
    kind: glmToolKind(name),
    reason: allow ? '' : reason,
  };
}

/**
 * Решение hook по точному имени и аргументам до эффекта: свои инструменты профиля,
 * shell через общую SSH/БД-политику, grigdesk-work — только инструменты инвентаря запуска.
 */
export function decideGlmTool(name: string, input: unknown, policy: GlmToolPolicy): GlmToolDecision {
  const kind = glmToolKind(name);

  if ((policy.delegation || policy.goal) && GOAL_TOOLS.includes(name)) {
    return decideGoal(name, input, policy);
  }

  if (name === 'web_search' && policy.search === false) {
    return { allow: false, kind, reason: 'Веб-поиск GLM не настроен' };
  }

  if (name === 'read_image' && policy.image === false) {
    return { allow: false, kind, reason: 'Выбранная модель GLM не поддерживает изображения' };
  }

  if (name.startsWith('mcp__')) {
    const allowed = policy.workTools.some((tool) => glmMcpToolName(GLM_WORK_SERVER_NAME, tool) === name)
      || Boolean(policy.delegation && policy.projectMcp
        && name.startsWith(`mcp__${policy.projectMcp}__`));

    return {
      allow: allowed,
      kind,
      reason: allowed ? '' : 'MCP-инструмент не входит в инвентарь этого запуска',
    };
  }

  if (policy.delegation && DELEGATION_TOOLS.includes(name)) {
    const args = input as Record<string, unknown> | null;
    const legacy = policy.delegation === 'foreground-v1';
    const selection = !legacy && name === 'subagent';
    const routeFields = ['provider', 'model', 'reasoning_effort'];
    const invalid = !args || typeof args !== 'object' || Array.isArray(args)
      || args.run_in_background !== undefined && (typeof args.run_in_background !== 'boolean'
        || legacy && args.run_in_background === true)
      || (!selection && routeFields.some((key) => Object.hasOwn(args, key)))
      || (selection && routeFields.some((key) => Object.hasOwn(args, key))
        && (args.provider !== 'zai' || typeof args.model !== 'string' || !args.model.trim()));

    return {
      allow: !invalid,
      kind,
      reason: invalid ? 'Параметры делегирования выходят за профиль или каталог GLM' : '',
    };
  }

  if (!glmVisibleTools(policy).includes(name)) {
    return {
      allow: false,
      kind,
      reason: `инструмент «${name}» GLM не разрешён`,
    };
  }

  if (name === 'schedule_create' || name === 'schedule_edit') {
    const target = (input as { target?: unknown } | null)?.target;
    const allow = target === 'this_session' || (name === 'schedule_edit' && target === undefined);

    return { allow, kind, reason: allow ? '' : 'Расписание принадлежит текущей основной сессии' };
  }

  if (name === 'bash') {
    const command = (input as { command?: unknown } | null)?.command;
    const verdict = evaluateDirectCommand(command, {
      blockDirectSsh: policy.ssh,
      blockDirectDb: policy.db,
      strictUnknownDbClient: policy.strictDb,
    });

    if (verdict.verdict === 'deny') {
      return {
        allow: false,
        kind,
        reason: verdict.kind === 'ssh'
          ? 'прямой SSH запрещён настройкой'
          : 'прямой клиент БД запрещён настройкой',
      };
    }
  }

  return {
    allow: true,
    kind,
    reason: '',
  };
}

/**
 * Factory использует фиксированный базовый набор даже при чатовых additions.
 * Параметры consumer не проходят через расширяемую политику чата.
 */
export function decideGlmBaseTool(name: string, input: unknown, policy: GlmToolPolicy): GlmToolDecision {
  return decideGlmTool(name, input, {
    workTools: policy.workTools,
    ssh: policy.ssh,
    db: policy.db,
    strictDb: policy.strictDb,
  });
}
