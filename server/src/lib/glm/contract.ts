import { canonicalJson as canonicalGlmJson } from '../../../../shared/lib/canonicalJson.ts';
import {
  glmCompatibilityHash,
  type GlmCompatibilityRuntime,
} from '../../../../shared/node/glmCompatibility.ts';
import { DSH_TRANSIENT_RETRY_POLICY } from '../deepseek/turnFailureRules.ts';

export { canonicalGlmJson };

export type GlmAccessMode = 'api' | 'coding-plan';

export type { GlmCompatibilityRuntime };

export const GLM_PROFILE_REVISION = 'grigdesk-glm-profile-v4';
export const GLM_POLICY_REVISION = 'grigdesk-glm-policy-v6';
export const GLM_GOAL_ROUND_LIMIT = 16;

/**
 * Модели GLM с изображениями по публичному справочнику models.dev (провайдеры
 * zai, zhipuai и zai-coding-plan, проверено 06.12.2026): glm-5.4, glm-5.3-flash,
 * glm-5.3-flashx, glm-5.3-flashx-legal и glm-5v-turbo. Список закреплён рядом с
 * каталогом: политика и отпечаток запуска собираются синхронно и не зависят от сети.
 */
const GLM_IMAGE_MODELS = new Set([
  'glm-5.4',
  'glm-5.3-flash',
  'glm-5.3-flashx',
  'glm-5.3-flashx-legal',
  'glm-5v-turbo',
]);

/**
 * Каталог чата передаёт пару провайдер/модель, overlay — имя модели маршрута.
 * Возможность изображения соответствует публичному справочнику models.dev и
 * закреплённому каталогу Z.ai.
 */
export function glmImageInput(model: string): boolean {
  const name = /^\["zai","([^"]+)"\]$/u.exec(model)?.[1] ?? model;

  return GLM_IMAGE_MODELS.has(name);
}

const GLM_DEPTH_ONLY = /^glm-5\.(?:3|4)(?:-|$)/u;

/**
 * Уровни ACP и отдельный признак выключения. У 5.3/5.3-Flash/5.4 в Coding Plan
 * `none` может означать низкую глубину, а не выключение, поэтому такие модели
 * сохраняют только ступени и не получают тумблер. GLM-5.2 выключается уровнем off.
 */
export function glmReasoningFor(name: string, levels: readonly string[]) {
  const depthOnly = GLM_DEPTH_ONLY.test(name);
  const normalized = levels.filter((level) => level !== 'none' || !depthOnly);

  if (depthOnly) {
    return {
      efforts: normalized.filter((level) => level !== 'off'),
      reasoningAlways: true as const,
    };
  }

  const off = normalized.includes('off') ? 'off'
    : normalized.includes('none') ? 'none' : undefined;

  return {
    efforts: normalized,
    ...(off ? { reasoningOff: off } : {}),
  };
}
// Ревизии отвязанного этапа фабрики отдельны от чата: смена Factory профиля или политики
// не меняет отпечаток, допуск и память обычного чата GLM.
export const GLM_FACTORY_PROFILE_REVISION = 'grigdesk-glm-factory-profile-v3';
// policy-v2 (29.10.2026, решение владельца): этапу разрешены оба режима доступа службы —
// api и coding-plan; ключ активного режима доезжает до этапов файлом route-secrets.env.
// До этого этап был объявлен только для Обычного API, чтобы марафоны конвейера не выжигали
// окна Coding Plan, на которых живут чаты; ограничение владелец принял на себя.
// policy-v3: state-only разрешает файловые артефакты только в STATE_DIR;
// read-only рабочих деревьев обеспечивается границей workspace песочницы DSH.
// policy-v4: общий базовый набор разрешает web_search и web_fetch.
// policy-v5: native inventory и отдельное право этапа на решение человека.
export const GLM_FACTORY_POLICY_REVISION = 'grigdesk-glm-factory-policy-v5';
export const GLM_DEFAULT_EFFORT = 'high';
export const GLM_ALLOWED_MODES: readonly GlmAccessMode[] = Object.freeze(['api', 'coding-plan']);

// Факты G2 на настоящей generation. Инструменты профиля, которые hook разрешает по точному
// имени: без делегирующих, субагентных, workflow, goal и plan-инструментов.
// skill — нативный загрузчик инструкций навыка из каталога пользователя: чтение без
// файловых и сетевых эффектов. job_* — фоновые задачи самого процесса: запуск идёт через
// bash, job_list/job_output читают состояние и вывод, job_kill останавливает своё.
// read_image — просмотр изображений, тип read. Поддержку image input модели проверяет
// сам инструмент DSH; политика GrigDesk не принимает это решение за модель.
// web_search и web_fetch — поиск и чтение страниц; доступность провайдера и сетевые
// ограничения проверяет Harness, разрешение инструмента их не подменяет.
// Всё перечисленное действует и в чате, и на этапах Factory.
export const GLM_NATIVE_TOOLS: readonly string[] = Object.freeze([
  'read',
  'read_image',
  'write',
  'edit',
  'glob',
  'grep',
  'web_search',
  'web_fetch',
  'bash',
  'skill',
  'job_list',
  'job_output',
  'job_kill',
  'todo_write',
  'ask_user_question',
]);

// Ошибка модели приходит в turn/end как reason.error.code; HTTP-статуса нет.
// Бизнес-коды квоты из тела Z.ai уточняются в modelErrors даже при RATE_LIMIT.
// Остальные переходные причины — сбой доставки хода.
export const GLM_MODEL_ERROR_CODES: Readonly<Record<string, string>> = Object.freeze({
  AUTH: 'glm_auth_failed',
  QUOTA: 'glm_quota_exhausted',
});

// Неподдерживаемый выбор модели или effort в DSH приходит с этим кодом.
export const GLM_MODEL_UNAVAILABLE = 'session/model-unavailable';

// ACP: модель и уровни читаются из configOptions; пустое значение effort — «Provider default».
export const GLM_ACP_MODEL_CONFIG = 'model';
export const GLM_ACP_EFFORT_CONFIG = 'reasoning_effort';

/**
 * Возвращает имя модели из составного id маршрута zai, как его публикует Harness.
 * Некорректный id или чужой маршрут отвергается до запуска модели.
 */
export function glmZaiModelName(value: unknown): string | null {
  try {
    const pair = JSON.parse(String(value ?? ''));

    return Array.isArray(pair) && pair.length === 2 && pair[0] === 'zai'
      && typeof pair[1] === 'string' && pair[1] ? pair[1] : null;
  } catch {
    return null;
  }
}

// Имя MCP-инструмента в DSH: длина и хвост хэша по формуле dsh-mcp-client.
export const GLM_MCP_NAME_LIMIT = 64;
export const GLM_MCP_HASH_LENGTH = 12;

/**
 * Режим доступа задаёт человек в окружении службы.
 * Неизвестное значение не превращается в неявный выбор режима.
 */
export function parseGlmAccessMode(value: unknown): GlmAccessMode | null {
  return value === 'api' || value === 'coding-plan' ? value : null;
}

/**
 * Один маршрут zai обслуживает оба режима доступа.
 * Адрес Coding Plan остаётся встроенным адресом библиотеки pi-ai.
 */
export function buildGlmRoute(mode: GlmAccessMode): Record<string, unknown> {
  return {
    ...(mode === 'api' ? { baseURL: 'https://api.z.ai/api/paas/v4' } : {}),
    apiKeyEnv: 'GRIGDESK_GLM_ROUTE_KEY',
    // Harness помечает кодом RATE_LIMIT и частоту, и окончательные отказы Z.ai по HTTP 429.
    // Передаём их чату сразу, чтобы он прочитал бизнес-код и сам решил, нужен ли повтор.
    retryPolicy: DSH_TRANSIENT_RETRY_POLICY,
    // У glm-4.7 и glm-5-turbo нет reasoning_effort на wire: все уровни дают одно и то же
    // thinking enabled, поэтому выбор уровня не предлагается — только high.
    modelOverrides: {
      'glm-4.7': { reasoningEfforts: { high: 'high' } },
      'glm-5-turbo': { reasoningEfforts: { high: 'high' } },
      // Установленный каталог pi-ai синтезирует glm-5.4 из glm-5.3 и наследует
      // текстовые входы. models.dev объявляет изображения, поэтому маршрут задаёт их явно.
      'glm-5.4': { input: ['text', 'image'] },
    },
  };
}

/**
 * Допуск относится к входам runtime и политике GLM.
 * Платформа, путь и buildId не являются входами этого отпечатка.
 */
export function glmCompatibilityIdentity(
  runtime: GlmCompatibilityRuntime,
  mode: GlmAccessMode,
  revisions = { profile: GLM_PROFILE_REVISION, policy: GLM_POLICY_REVISION },
): string {
  return glmCompatibilityHash(runtime, mode, revisions);
}

/**
 * Ключ режима выбирается только из его собственной переменной службы.
 * Другие модельные ключи никогда не становятся запасным источником.
 */
export function selectGlmServiceKey(
  mode: GlmAccessMode,
  env: Record<string, string | undefined>,
): string | null {
  const name = mode === 'api' ? 'ZAI_API_KEY' : 'ZAI_CODING_API_KEY';

  return env[name] || null;
}
