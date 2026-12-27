// Provider-neutral хук короткого названия чата. GrigDesk добавляет инструкцию только
// в первый ход безымянного чата, а затем вырезает служебный маркер из ответа и ленты.
import type { ChatStep } from './streamSteps.ts';

// Итог хода в том минимуме, который трогает хук названия.
export interface TitledTurnResult {
  reply?: unknown;
  steps?: ChatStep[];
  title?: string;
}

const TITLE_MARKER_RE = /\[\[GRIGDESK_CHAT_TITLE\s*[|:]\s*([\s\S]*?)\]\]/giu;
const TITLE_WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}+#@._/-]*/gu;

const TITLE_HOOK = `[Служебный хук GrigDesk: название чата]
Это первый ход нового безымянного чата. По смыслу пользовательской просьбы придумай краткое название разговора.
Название должно отражать именно просьбу пользователя, а не служебные блоки контекста GrigDesk.
В самом конце финального ответа на отдельной строке добавь ровно один маркер:
[[GRIGDESK_CHAT_TITLE|Тема разговора]]
Внутри маркера должно быть два или три слова без кавычек и конечной точки, на языке пользователя.
Маркер служебный: не объясняй и не упоминай его в обычном ответе. Добавь его только в этом ходе.
[/Служебный хук GrigDesk]`;

/** Добавить служебную инструкцию в тот же модельный ход — отдельного вызова модели нет. */
export function withChatTitleHook(message: string, enabled: unknown): string {
  if (!enabled) return message;
  // Ставим хук после UI-контекста, вложений и самой просьбы: на длинном запросе
  // модель не должна забыть вернуть метаданные к моменту финального ответа.
  return `${message}\n\n${TITLE_HOOK}`;
}

/**
 * Принимаем короткую тему на языке запроса, сохраняя обозначения технологий.
 * Некорректный маркер не меняет временную подпись чата.
 */
export function normalizeChatTitle(value: unknown): string {
  const words = (String(value || '').match(TITLE_WORD_RE) || [])
    .map((word) => word.replace(/[./_-]+$/u, ''))
    .filter(Boolean);

  if (words.length < 2 || words.length > 3) {
    return '';
  }

  const title = words.join(' ');

  if (title.length > 96) {
    return '';
  }

  return title.replace(/^\p{Ll}/u, (letter) => letter.toLocaleUpperCase('ru-RU'));
}

/**
 * Извлечь название и убрать все варианты служебного маркера. Даже некорректный
 * маркер не должен попасть пользователю в ответ.
 */
export function readChatTitle(
  reply: unknown,
  enabled: unknown,
): { reply: string; title: string } {
  const original = String(reply || '');
  if (!enabled) return { reply: original, title: '' };
  let title = '';
  const clean = original.replace(TITLE_MARKER_RE, (_marker, candidate) => {
    // По протоколу настоящий маркер стоит в конце: если модель сначала процитировала
    // пример из инструкции, последнее валидное значение должно победить.
    title = normalizeChatTitle(candidate) || title;
    return '';
  }).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { reply: clean, title };
}

/** Скрыть маркер из живого text-шага Claude до отправки по SSE. */
export function visibleChatTitleStep(
  step: ChatStep | null | undefined,
  enabled: unknown,
): ChatStep | null {
  if (!enabled || step?.k !== 'text' || typeof step.text !== 'string') return step ?? null;
  const { reply: text } = readChatTitle(step.text, true);
  return text ? { ...step, text } : null;
}

/** Финальная обработка provider-neutral результата и сохранённой ленты хода. */
export function finishChatTitleHook<Result extends TitledTurnResult>(
  result: Result | null | undefined,
  enabled: unknown,
): Result | null | undefined {
  if (!enabled || !result) return result;
  const parsed = readChatTitle(result.reply, true);
  const steps = (result.steps || [])
    .map((step) => visibleChatTitleStep(step, true))
    .filter((step): step is ChatStep => Boolean(step));
  return {
    ...result,
    reply: parsed.reply,
    steps,
    ...(parsed.title ? { title: parsed.title } : {}),
  };
}
