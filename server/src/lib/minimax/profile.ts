// Контракт исполнителя MiniMax Code: mcode 0.8.8, транспорт ACP over stdio.
// Факты сняты с настоящего CLI без входа (initialize, коды ошибок) и статическим
// разбором пакета @minimax-ai/code@0.8.8: имена configId, варианты разрешений и
// формы session/update. Живой ход с моделью владельцем пока не проверялся.

import { RETRY_CONTRACT } from '../chat/retryContract.ts';
import { externalPackages } from '../providerInstall/externalPackages.ts';

export const MINIMAX_PACKAGE_ID = externalPackages.minimax.packageId;
export const MINIMAX_AGENT_NAME = 'minimax-code';
export const MINIMAX_TESTED_VERSION = '0.8.8';
// В этих сборках проверены ещё и изолированный профиль инструментов, вызовы рабочего MCP и выход ACP.
export const MINIMAX_FACTORY_VERSIONS = Object.freeze([MINIMAX_TESTED_VERSION, '0.9.2', '0.9.3']);
// Управляемый вход (подписка M Plan / Token Plan) — источник моделей по умолчанию.
export const MINIMAX_PROVIDER_ID = 'minimax_oauth';
export const MINIMAX_AUTH_PROFILE_ID = 'minimax-code-oauth';
// Host-режим без песочницы: id закрепляет привязку сессий за этим контрактом.
export const MINIMAX_HOST_SECURITY_PROFILE = 'minimax-host-acp-v1';

// configId сервера mcode (сверено с пакетом 0.8.8).
export const MINIMAX_CONFIG_PERMISSION = 'permissionMode';
export const MINIMAX_CONFIG_MODEL = 'model';
export const MINIMAX_CONFIG_EFFORT = 'thinkingEffort';
export const MINIMAX_PERMISSION_ASK = 'default';
export const MINIMAX_PERMISSION_FULL = 'bypassPermissions';
export const MINIMAX_SESSION_MODE_DEFAULT = 'default';
export const MINIMAX_SESSION_MODE_PLAN = 'plan';
export const MINIMAX_STEER_METHOD = 'mcode/session/steer';
export const MINIMAX_CONTEXT_METRIC = 'minimax-acp-usage-update';

// Повтор безопасен только до prompt: после него агент мог начать работу.
export const MINIMAX_RETRY_CONTRACT = RETRY_CONTRACT.PRE_PROMPT_ONLY;

interface MinimaxModel {
  id: string;
  name: string;
  context: number;
  maxOutput: number;
  tier: number;
  efforts: readonly string[];
}

// Каталог закреплён за 0.8.8: окно, вывод и усилия взяты из каталога самого пакета.
// Доступность модели зависит от тарифа; фактическую после выбора называет сессия.
export const MINIMAX_MODELS: readonly MinimaxModel[] = Object.freeze([
  Object.freeze({
    id: 'MiniMax-M4',
    name: 'M4',
    context: 400_000,
    maxOutput: 128_000,
    tier: 100,
    efforts: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']),
  }),
  Object.freeze({
    id: 'MiniMax-M3.1-Flash',
    name: 'M3.1-Flash',
    context: 512_000,
    maxOutput: 128_000,
    tier: 90,
    efforts: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']),
  }),
  Object.freeze({
    id: 'MiniMax-M3',
    name: 'M3',
    context: 512_000,
    maxOutput: 128_000,
    tier: 80,
    // Рассуждение у M3 переключается вариантом модели, ступеней усилия нет.
    efforts: Object.freeze([]),
  }),
]);

export const MINIMAX_EFFORT_HINTS = Object.freeze({
  low: 'Короткое рассуждение для простых задач; быстрее и экономнее.',
  medium: 'Умеренное рассуждение для обычных правок и проверки.',
  high: 'Глубокое рассуждение для сложного кода, отладки и анализа.',
  xhigh: 'Очень глубокое рассуждение: дольше, для трудных случаев.',
  max: 'Максимальное усилие рассуждения; дольше всех и дороже.',
});

// Локальные команды ACP-сервера mcode: исполняются без вызова модели.
export const MINIMAX_COMMANDS = Object.freeze([
  Object.freeze({
    cmd: '/status',
    desc: 'Состояние аккаунта и модели',
    run: 'prompt',
  }),
  Object.freeze({
    cmd: '/usage',
    desc: 'Расход контекста и токенов сессии',
    run: 'prompt',
  }),
  Object.freeze({
    cmd: '/context',
    desc: 'Снимок контекста сессии',
    run: 'prompt',
  }),
  Object.freeze({
    cmd: '/doctor',
    desc: 'Проверка локального конфигурационного файла',
    run: 'prompt',
  }),
  Object.freeze({
    cmd: '/mcp',
    desc: 'Состояние MCP-серверов сессии',
    run: 'prompt',
  }),
]);

/**
 * Стартовый каталог для models.json: закреплённые модели без живого опроса.
 * Список сессии может отличаться по тарифу; расхождение видит сам человек по модели хода.
 */
export function minimaxSeedModels() {
  return MINIMAX_MODELS.map((model) => ({
    id: model.id,
    family: model.id,
    name: model.name,
    context: model.context,
    maxOutput: model.maxOutput,
    tier: model.tier,
    efforts: [...model.efforts],
  }));
}

/**
 * Окно закреплённой модели или 0, если модели в каталоге нет: ход обязан отказаться
 * до запуска процесса, а не отправлять сессии неизвестный идентификатор.
 */
export function minimaxModelContext(model: unknown): number {
  return MINIMAX_MODELS.find((entry) => entry.id === model)?.context || 0;
}

/**
 * Усилие допустимо только для модели, у которой есть ступени, и только из её списка:
 * сессия отвечает отказом на неизвестный уровень, и ход не должен до него доходить.
 */
export function minimaxSupportsEffort(model: unknown, effort: unknown): boolean {
  const entry = MINIMAX_MODELS.find((candidate) => candidate.id === model);
  const level = String(effort || '');

  return Boolean(entry && level && entry.efforts.includes(level));
}

/**
 * Вариант модели для configId `model`: сессия сама называет доступные варианты вида
 * `provider/model[#variant]`. Точное совпадение важнее варианта; при пустом списке
 * остаётся базовое имя — сессия ответит отказом, если модель недоступна тарифу.
 */
export function resolveMinimaxModelOption(available: unknown, model: unknown): string {
  const wanted = `${MINIMAX_PROVIDER_ID}/${String(model || '')}`;
  const ids = (Array.isArray(available) ? available : [])
    .map((entry) => String((entry as { modelId?: unknown } | null)?.modelId || ''))
    .filter((id) => id === wanted || id.startsWith(`${wanted}#`));

  if (!ids.length) {
    return wanted;
  }

  return ids.includes(wanted)
    ? wanted
    : ids.find((id) => id.endsWith('#thinking')) || ids[0] || wanted;
}
