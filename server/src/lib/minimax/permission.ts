import { recordOrNull } from '../../../../shared/lib/objects.ts';
import { firstString } from '../chat/acpSteps.ts';
import { evaluateDirectCommand } from '../executors/_directSshPolicy.ts';

export interface MinimaxPermissionOption {
  optionId?: string;
  name?: string;
  kind?: string;
}

export interface MinimaxPermissionParams {
  sessionId?: unknown;
  options?: unknown;
  toolCall?: {
    toolCallId?: string;
    title?: string;
    name?: string;
    kind?: string;
    status?: string;
    rawInput?: unknown;
    content?: unknown;
  };
}

// Что GrigDesk запомнил о вызове из уведомления того же toolCallId: запрос
// разрешения может нести только заголовок, а команда — прийти уведомлением раньше.
export interface MinimaxToolCallContext {
  kind?: unknown;
  title?: unknown;
  name?: unknown;
  rawInput?: unknown;
}

export interface MinimaxPermissionAnswer {
  allow?: boolean;
  remember?: boolean;
  selected?: unknown[];
  outcome?: {
    outcome?: string;
    optionId?: string;
  };
}

export interface MinimaxCommandPolicy {
  blockDirectSsh?: boolean;
  blockDirectDb?: boolean;
  strictUnknownDbClient?: boolean;
}

export interface MinimaxActionPresentation {
  isQuestion: false;
  acceptsComment: boolean;
  canRemember?: boolean;
  tool: string;
  input: {
    kind: string;
    description: string;
    details?: string;
    command?: string;
    file_path?: string;
    diff?: {
      old: string;
      new: string;
    };
  };
}

export interface MinimaxQuestionPresentation {
  isQuestion: true;
  acceptsText: false;
  questions: Array<{
    header: string;
    question: string;
    multiSelect: false;
    allowFreeText: false;
    hint: string;
    options: Array<{ label: string; description: string }>;
  }>;
}

export type MinimaxPermissionPresentation =
  MinimaxActionPresentation | MinimaxQuestionPresentation;

const QUESTIONNAIRE_PREFIX = 'questionnaire:';
const ALLOW_ONCE = 'allow_once';
const REJECT_ONCE = 'reject_once';
const WORK_SERVER = 'grigdesk-work';
const WORK_TOOL_NAME = new RegExp(`^(?:mcp__)?${WORK_SERVER}(?:__|[.:/])([a-z0-9_]+)$`, 'u');
// Ключевые слова, по которым сам mcode относит инструмент к kind `execute`.
const SHELL_TOOL_NAME = /shell|bash|terminal|exec|command/iu;

function optionsOf(params: MinimaxPermissionParams | null | undefined): MinimaxPermissionOption[] {
  return (Array.isArray(params?.options) ? params.options : []) as MinimaxPermissionOption[];
}

function textOfContent(value: unknown): string {
  const content = value as { type?: unknown; text?: unknown } | null;

  if (content?.type === 'text') {
    return String(content.text || '');
  }

  return '';
}

/**
 * Читает предпросмотр из content, если агент прислал его вместе с запросом.
 * У обычной правки mcode 0.8.8 обе стороны замены приходят только в rawInput.
 */
function permissionContent(toolCall: MinimaxPermissionParams['toolCall']) {
  const list = (Array.isArray(toolCall?.content) ? toolCall.content : []) as Array<{
    type?: unknown;
    path?: unknown;
    oldText?: unknown;
    newText?: unknown;
    content?: unknown;
  } | null>;
  const texts: string[] = [];
  let diff: {
    path: string;
    old: string;
    new: string;
  } | null = null;

  for (const entry of list) {
    if (entry?.type === 'diff') {
      diff = {
        path: String(entry.path || ''),
        old: String(entry.oldText ?? ''),
        new: String(entry.newText ?? ''),
      };
      continue;
    }

    const text = textOfContent(entry?.content);

    if (text.trim()) {
      texts.push(text);
    }
  }

  return { texts, diff };
}

// Пустая сторона означает вставку или удаление. Сохраняем пробелы и переводы строк
// и показываем замену только при наличии обеих строк из одной пары.
function rawEdit(raw: Record<string, unknown>) {
  if (typeof raw.old_string === 'string' && typeof raw.new_string === 'string') {
    return { old: raw.old_string, new: raw.new_string };
  }
  if (typeof raw.oldText === 'string' && typeof raw.newText === 'string') {
    return { old: raw.oldText, new: raw.newText };
  }

  return null;
}

// Сливает данные запроса с контекстом уведомления того же вызова: запрос важнее,
// недостающее берётся из того, что агент уже показал в ленте.
function mergedCall(
  params: MinimaxPermissionParams | null | undefined,
  context: MinimaxToolCallContext,
) {
  const toolCall = params?.toolCall || {};

  return {
    kind: String(toolCall.kind ?? context.kind ?? ''),
    name: String(toolCall.name ?? context.name ?? ''),
    rawInput: toolCall.rawInput ?? context.rawInput,
    title: String(toolCall.title ?? context.title ?? ''),
  };
}

/**
 * Вопрос агента приходит тем же session/request_permission, что и разрешение
 * инструмента: у его вариантов id с префиксом `questionnaire:`.
 */
export function isMinimaxQuestion(params: MinimaxPermissionParams | null | undefined): boolean {
  return optionsOf(params).some((option) => option.optionId?.startsWith(QUESTIONNAIRE_PREFIX));
}

/**
 * Команда оболочки из запроса разрешения и контекста вызова или пустая строка,
 * если вызов не про команду: запрет прямого SSH и БД проверяется только здесь.
 */
export function minimaxShellCommand(
  params: MinimaxPermissionParams | null | undefined,
  context: MinimaxToolCallContext = {},
): string {
  const call = mergedCall(params, context);
  const shell = call.kind === 'execute' || (!call.kind && SHELL_TOOL_NAME.test(call.name));

  if (!shell) {
    return '';
  }

  const raw = recordOrNull(call.rawInput) ?? {};

  return firstString(raw.command, raw.cmd, raw.script);
}

/**
 * Вердикт общей политики команды: `ssh` или `db`, когда прямое подключение запрещено
 * настройками; null — запрос идёт обычным путём к человеку.
 */
export function minimaxPolicyDenial(
  params: MinimaxPermissionParams | null | undefined,
  policy: MinimaxCommandPolicy,
  context: MinimaxToolCallContext = {},
): 'ssh' | 'db' | null {
  const command = minimaxShellCommand(params, context);

  if (!command) {
    return null;
  }

  const verdict = evaluateDirectCommand(command, policy);

  if (verdict.verdict !== 'deny' || verdict.kind === 'other') {
    return null;
  }

  return verdict.kind;
}

/**
 * Fail-closed для неразобранной формы: запрет активен, инструмент командный, а команду
 * извлечь не удалось. Такая команда закрывается, а не уходит человеку или классификатору.
 */
export function minimaxUnparsedCommand(
  params: MinimaxPermissionParams | null | undefined,
  policy: MinimaxCommandPolicy,
  context: MinimaxToolCallContext = {},
): boolean {
  const bansActive = policy.blockDirectSsh === true || policy.blockDirectDb === true;

  if (!bansActive) {
    return false;
  }

  const call = mergedCall(params, context);
  const shell = call.kind === 'execute' || (!call.kind && SHELL_TOOL_NAME.test(call.name));

  return shell && !minimaxShellCommand(params, context);
}

/**
 * ACP-запрос разрешения → нейтральное представление всплывашки. Последний текстовый
 * блок — само действие, всё перед ним — человекочитаемая шапка (план, описание правки).
 * MiniMax поддерживает глобальное сохранение разрешений, поэтому флажок
 * сохранения до конца сессии в карточке не показываем.
 */
export function minimaxPermissionPresentation(
  params: MinimaxPermissionParams | null | undefined,
  context: MinimaxToolCallContext = {},
): MinimaxPermissionPresentation {
  const toolCall = params?.toolCall || {};
  const optionsList = optionsOf(params);
  const { texts, diff: preview } = permissionContent(toolCall);

  if (optionsList.some((option) => option.optionId?.startsWith(QUESTIONNAIRE_PREFIX))) {
    const choices = optionsList.filter((option) => option.kind === ALLOW_ONCE);

    return {
      isQuestion: true,
      acceptsText: false,
      questions: [{
        header: 'MiniMax',
        question: texts.join('\n\n') || toolCall.title || 'Выберите ответ',
        multiSelect: false,
        allowFreeText: false,
        hint: 'Мост MiniMax передаёт ровно один вариант: несколько отметок и свой текст не принимает',
        options: choices.map((option) => ({ label: String(option.name || ''), description: '' })),
      }],
    };
  }

  const call = mergedCall(params, context);
  const raw = recordOrNull(call.rawInput) ?? {};
  const action = texts.length ? texts[texts.length - 1] || '' : '';
  const headline = texts.slice(0, -1).join('\n\n');
  const command = firstString(raw.command, raw.cmd, raw.script);
  const filePath = firstString(preview?.path, raw.path, raw.file_path, raw.filePath);
  const diff = preview ?? rawEdit(raw);

  return {
    isQuestion: false,
    // ACP-outcome текста не несёт: пояснение отказа GrigDesk отправит отдельным сообщением.
    acceptsComment: false,
    canRemember: false,
    tool: firstString(toolCall.title, toolCall.name, call.name, context.title) || 'Действие MiniMax',
    input: {
      kind: call.kind,
      description: action,
      ...(headline ? { details: headline } : {}),
      ...(command ? { command } : {}),
      ...(filePath ? { file_path: filePath } : {}),
      ...(diff ? { diff: { old: diff.old, new: diff.new } } : {}),
    },
  };
}

/**
 * Обычное разрешение действует один раз. Если агент не предложил такой вариант,
 * запрос отменяется. Протокольную отмену из ядра передаём без изменений.
 */
export function selectMinimaxPermissionOutcome(
  params: MinimaxPermissionParams | null | undefined,
  answer: MinimaxPermissionAnswer | null | undefined,
) {
  if (answer?.outcome?.outcome === 'cancelled') {
    return answer;
  }

  const optionList = optionsOf(params);
  const byKind = (kind: string) => optionList.find((option) => option.kind === kind);
  const pick = (option: MinimaxPermissionOption | undefined) => (option
    ? { outcome: { outcome: 'selected', optionId: option.optionId } }
    : { outcome: { outcome: 'cancelled' } });

  if (isMinimaxQuestion(params)) {
    const selected = String(answer?.selected?.[0] || '');
    const choice = optionList.find((option) => option.kind === ALLOW_ONCE
      && option.name === selected);

    return pick(choice || byKind(REJECT_ONCE));
  }

  return pick(byKind(answer?.allow ? ALLOW_ONCE : REJECT_ONCE));
}

/**
 * Рабочие инструменты GrigDesk приходят из MCP-сервера `grigdesk-work`: доступ к ним
 * уже решает сам сервер инструментов, поэтому повторный спрос человека не нужен.
 * Имя берётся только из `toolCall.name` — прямо или с префиксом имени сервера.
 * Заголовок (`title`) пишет модель, поэтому инструментом он ничего не называет:
 * запрос без имени (mcode 0.8.8 таких не присылает) уходит человеку.
 */
export function isMinimaxWorkToolRequest(
  params: MinimaxPermissionParams | null | undefined,
  workNames: ReadonlySet<string>,
): boolean {
  if (!workNames.size) {
    return false;
  }

  const name = String(params?.toolCall?.name || '');

  if (workNames.has(name)) {
    return true;
  }

  const match = WORK_TOOL_NAME.exec(name);

  return Boolean(match?.[1] && workNames.has(match[1]));
}
