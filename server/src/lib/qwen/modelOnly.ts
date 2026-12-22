import { isRecord } from '../../../../shared/lib/objects.ts';
import { declaredQwenImageInput, resolveQwenImageInput } from './catalog.ts';
import { resolveQwenSnapshot } from './discovery.ts';
import { readQwenMarketplace } from './marketplace.ts';
import { qwenModelProvider } from './modelProvider.ts';
import type { QwenModel, QwenSnapshot } from './settings.ts';

// Одноразовый вызов Qwen идёт прямо в выбранный сервис тем же ключом, что и чат.
// Шлюз modelGateway остаётся для обычного хода: здесь нет tools, cwd, сессии и MCP,
// поэтому отдельный запрос не получает полномочий исполнителя.
const QWEN_UNTRUSTED_MEDIA_TYPES = Object.freeze([
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
]);
const QWEN_UNTRUSTED_MAX_IMAGES = 20;
const QWEN_UNTRUSTED_TIMEOUT_MS = 60_000;
const QWEN_RESPONSE_MAX_BYTES = 2 * 1024 * 1024;

export interface QwenUntrustedImage {
  mediaType: string;
  data: string;
}

export interface QwenUntrustedOptions {
  config?: unknown;
  message?: unknown;
  model?: unknown;
  effort?: unknown;
  images?: unknown;
  providerSettings?: Record<string, unknown>;
  signal?: AbortSignal;
  timeoutMs?: unknown;
  log?: unknown;
}

interface QwenUntrustedDeps {
  fetchImpl?: typeof fetch;
  snapshot?: QwenSnapshot;
  // Тестовая подмена загрузчика каталога: тот же resolveQwenSnapshot, но с локальным
  // HTTP и выбранным сервисом. В рабочем вызове поле отсутствует.
  discovery?: NonNullable<Parameters<typeof resolveQwenSnapshot>[1]>;
  // Тестовая подмена справочника models.dev для моделей с «голым» листингом.
  marketplaceFetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

function qwenError(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

/**
 * Внутренний id GrigDesk содержит маршрут `(authType)` и остаётся в чатах и реестре.
 * Сервис получает исходный id записи каталога без этого суффикса.
 */
function qwenWireModelId(model: QwenModel): string {
  const id = model.entry.id;

  if (typeof id !== 'string' || !id) {
    throw qwenError('no_vision_model', 'У модели Qwen нет идентификатора сервиса.');
  }

  return id;
}

/**
 * Перед сетью проверяются модель, сервис и формат картинок. Каталог разрешается
 * тем же загрузчиком, что обычный ход: автоматический сервис тоже отдаёт модели.
 * Неизвестная модель не переключает на первый доступный сервис: ключ и адрес
 * принадлежат каталогу.
 */
async function resolveQwenTarget(
  options: QwenUntrustedOptions,
  deps: QwenUntrustedDeps,
  signal: AbortSignal,
) {
  const modelId = typeof options.model === 'string' ? options.model : '';
  const images = normalizeQwenImages(options.images);

  if (!modelId) {
    throw qwenError('no_vision_model', 'Модель Qwen отсутствует в каталоге подключения.');
  }

  const snapshot = deps.snapshot ?? await resolveQwenSnapshot(options.config, {
    signal,
    ...deps.discovery,
  });
  const model = snapshot.models.find((entry) => entry.id === modelId);
  const provider = model && qwenModelProvider(model);
  const env = deps.env ?? process.env;
  const key = provider && env[provider.envKey];

  if (!model || !provider) {
    throw qwenError('no_vision_model', 'Модель Qwen отсутствует в каталоге подключения.');
  }

  if (!key) {
    throw qwenError('qwen_key_missing', 'Для выбранного сервиса Qwen не задан ключ API.');
  }

  // Молчание живого листинга подтверждает только справочник; явный ответ сервиса
  // или ручной записи проверяется без сети. Сбой справочника оставляет отказ.
  if (images.length) {
    const marketplace = declaredQwenImageInput(model.entry) === undefined && snapshot.automatic
      ? await readQwenMarketplace(snapshot, deps.marketplaceFetch, 'vision') : undefined;
    const accepted = resolveQwenImageInput(model.entry, {
      automatic: snapshot.automatic,
      published: marketplace?.get(String(model.entry.id)),
    });

    if (!accepted) {
      throw qwenError('unsupported_media', 'Выбранная модель Qwen не принимает изображения.');
    }
  }

  if (typeof options.message !== 'string' || !options.message.trim()) {
    throw qwenError('vision_failed', 'Qwen не получил текст запроса.');
  }

  return {
    model,
    provider,
    key,
    images,
    wireId: qwenWireModelId(model),
  };
}

/**
 * Изображения остаются байтами и проверяются до сетевого вызова.
 * Ссылка на файл или путь в запрос не попадает.
 */
function normalizeQwenImages(value: unknown): QwenUntrustedImage[] {
  if (value === undefined) {
    return [];
  }

  if (!Array.isArray(value) || value.length > QWEN_UNTRUSTED_MAX_IMAGES) {
    throw qwenError('unsupported_media', 'Qwen не принимает столько изображений.');
  }

  return value.map((image) => {
    const candidate = isRecord(image) ? image : {};
    const mediaType = candidate.mediaType;
    const data = candidate.data;

    if (typeof mediaType !== 'string' || !QWEN_UNTRUSTED_MEDIA_TYPES.includes(mediaType)
      || typeof data !== 'string' || !data || !/^[A-Za-z0-9+/]+={0,2}$/u.test(data)) {
      throw qwenError('unsupported_media', 'Qwen не поддерживает формат изображения.');
    }

    return { mediaType, data };
  });
}

/**
 * Адрес дополняется только известным хвостом протокола; сохранённый в настройках
 * адрес без схемы или с credentials отвергается до передачи ключа.
 */
function providerUrl(baseUrl: string, suffix: string) {
  const url = new URL(baseUrl.replace(/\/$/u, '') + suffix);

  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw qwenError('vision_failed', 'Некорректный адрес сервиса Qwen.');
  }

  return url;
}

/**
 * Заголовок ключа зависит от протокола сервиса. Значение не логируется и не
 * попадает в текст ошибки.
 */
function authHeaders(authType: string, key: string): Record<string, string> {
  if (authType === 'api-key') {
    return { 'x-api-key': key };
  }

  if (authType === 'google-api-key') {
    return { 'x-goog-api-key': key };
  }

  return { authorization: `Bearer ${key}` };
}

/**
 * OpenAI-совместимый сервис получает картинки как data URL и необязательное усилие.
 * Уровни off/none/minimal не отправляются: у многих совместимых сервисов их нет.
 */
function openAiBody(wireId: string, message: string, images: QwenUntrustedImage[],
  effort: string | undefined) {
  const supportedEffort = effort && !['off', 'none', 'minimal'].includes(effort) ? effort : undefined;

  return {
    model: wireId,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: message },
        ...images.map((image) => ({
          type: 'image_url',
          image_url: { url: `data:${image.mediaType};base64,${image.data}` },
        })),
      ],
    }],
    stream: false,
    ...(supportedEffort ? { reasoning_effort: supportedEffort } : {}),
  };
}

function anthropicBody(wireId: string, message: string, images: QwenUntrustedImage[]) {
  return {
    model: wireId,
    max_tokens: 4096,
    messages: [{
      role: 'user',
      content: [
        ...images.map((image) => ({
          type: 'image',
          source: {
            type: 'base64',
            media_type: image.mediaType,
            data: image.data,
          },
        })),
        { type: 'text', text: message },
      ],
    }],
  };
}

function geminiBody(message: string, images: QwenUntrustedImage[]) {
  return {
    contents: [{
      role: 'user',
      parts: [
        ...images.map((image) => ({
          inline_data: { mime_type: image.mediaType, data: image.data },
        })),
        { text: message },
      ],
    }],
  };
}

/**
 * Тело ответа читается потоково: байты сверх лимита останавливают чтение и
 * превращаются в ошибку, не попадая целиком в память и в JSON.parse.
 */
async function readQwenResponse(response: Response) {
  if (!response.body) {
    throw qwenError('vision_failed', 'Сервис Qwen вернул пустой ответ.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();

      if (done) {
        break;
      }

      bytes += value.byteLength;

      if (bytes > QWEN_RESPONSE_MAX_BYTES) {
        throw qwenError('vision_failed', 'Ответ сервиса Qwen слишком большой.');
      }

      text += decoder.decode(value, { stream: true });
    }

    return text + decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/**
 * Запрос собирается по протоколу сервиса. Редирект запрещён: ключ и байты картинки
 * не должны уйти на другой адрес. Ошибка вендора не попадает в текст исключения.
 */
async function callQwen(provider: NonNullable<ReturnType<typeof qwenModelProvider>>,
  wireId: string, key: string, options: QwenUntrustedOptions,
  images: QwenUntrustedImage[], fetchImpl: typeof fetch, signal: AbortSignal) {
  const effort = typeof options.effort === 'string' ? options.effort : undefined;
  let url: URL;
  let body: unknown;

  if (provider.protocol === 'anthropic') {
    const base = provider.baseUrl.replace(/\/$/u, '');

    url = providerUrl(base, /\/v1$/u.test(base) ? '/messages' : '/v1/messages');
    body = anthropicBody(wireId, String(options.message), images);
  } else if (provider.protocol === 'gemini') {
    const base = provider.baseUrl.replace(/\/$/u, '');
    const prefix = /\/v1beta$/u.test(base) ? base : `${base}/v1beta`;

    url = providerUrl(prefix, `/models/${encodeURIComponent(wireId)}:generateContent`);
    body = geminiBody(String(options.message), images);
  } else {
    url = providerUrl(provider.baseUrl, '/chat/completions');
    body = openAiBody(wireId, String(options.message), images, effort);
  }

  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...authHeaders(provider.authType, key),
    },
    body: JSON.stringify(body),
    redirect: 'error',
    signal,
  });

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});

    throw qwenError('vision_failed', `Сервис Qwen отклонил запрос (HTTP ${response.status}).`);
  }

  const text = await readQwenResponse(response);
  let payload: unknown;

  try {
    payload = JSON.parse(text);
  } catch {
    throw qwenError('vision_failed', 'Сервис Qwen вернул некорректный ответ.');
  }

  return provider.protocol === 'anthropic' ? anthropicReply(payload)
    : provider.protocol === 'gemini' ? geminiReply(payload) : openAiReply(payload);
}

/**
 * Текстовые части ответа склеиваются без служебных полей. Массив может быть
 * как строкой, так и списком блоков — оба формата встречаются у совместимых API.
 */
function contentText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (!Array.isArray(value)) {
    return '';
  }

  return value.map((part) => (
    isRecord(part) && typeof part.text === 'string' ? part.text : ''
  )).join('');
}

// Ответ OpenAI-совместимого сервиса: choices[0].message.content.
// Строка и массив текстовых частей поддерживаются одинаково.
function openAiReply(payload: unknown) {
  const choices = isRecord(payload) && Array.isArray(payload.choices) ? payload.choices : [];
  const message = isRecord(choices[0]) && isRecord(choices[0].message) ? choices[0].message : {};

  return contentText(message.content);
}

function anthropicReply(payload: unknown) {
  return isRecord(payload) ? contentText(payload.content) : '';
}

// Ответ Gemini: candidates[0].content.parts с текстовыми частями.
// Пустой список частей считается пустым ответом, а не успехом.
function geminiReply(payload: unknown) {
  const candidates = isRecord(payload) && Array.isArray(payload.candidates) ? payload.candidates : [];
  const content = isRecord(candidates[0]) && isRecord(candidates[0].content)
    ? candidates[0].content : {};
  const parts = Array.isArray(content.parts) ? content.parts : [];

  return parts.map((part) => isRecord(part) && typeof part.text === 'string' ? part.text : '').join('');
}

/**
 * Отдельный вход Qwen: тот же каталог и ключ сервиса, но без модели-агента,
 * инструментов и рабочей папки. Обычный run не вызывается и fallback не даёт.
 * Срок по умолчанию ограничивает зависший сервис; внешний signal отменяет ожидание
 * вместе с ним, а отказ не раскрывает адрес и ключ.
 */
export async function runQwenUntrusted(
  options: QwenUntrustedOptions,
  deps: QwenUntrustedDeps = {},
) {
  const controller = new AbortController();
  const timeoutMs = Number.isSafeInteger(options.timeoutMs) && Number(options.timeoutMs) > 0
    ? Number(options.timeoutMs) : QWEN_UNTRUSTED_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const signal = options.signal
    ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;

  try {
    const { model, provider, key, images, wireId } = await resolveQwenTarget(options, deps, signal);
    const reply = (await callQwen(provider, wireId, key, options, images,
      deps.fetchImpl ?? fetch, signal)).trim();

    if (!reply) {
      throw qwenError('vision_failed', 'Qwen вернул пустой ответ.');
    }

    return {
      reply,
      sessionId: null,
      actualModel: model.id,
      cost: null,
    };
  } catch (error) {
    if (controller.signal.aborted) {
      throw qwenError('model_timeout', 'Сервис Qwen не ответил за отведённое время.');
    }

    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export const QWEN_UNTRUSTED_INPUT = Object.freeze({
  text: true,
  images: true,
  maxImages: QWEN_UNTRUSTED_MAX_IMAGES,
  mediaTypes: QWEN_UNTRUSTED_MEDIA_TYPES,
});
