import { isRecord, recordOrEmpty } from '../../../../shared/lib/objects.ts';

import { waitForDshOperation } from '../deepseek/abortableOperation.ts';
import { requireCurrentQwenSnapshot, resolveQwenSnapshot } from './discovery.ts';
import { readQwenMarketplace, type MarketModel, type MarketModels } from './marketplace.ts';
import { classifyQwenModel } from './modelClassification.ts';
import { qwenModelProvider } from './modelProvider.ts';
import { QWEN_SERVICES } from './services.ts';
import { readQwenSnapshot, type QwenSnapshot } from './settings.ts';
import { qwenCatalogLimits, resolveQwenTokenLimits } from './tokenLimits.ts';

const OFFICIAL_QWEN_URLS = new Set<string>(QWEN_SERVICES
  .filter((service) => service.value === 'qwencloud-token'
    || ('group' in service && ['qwencloud-api', 'model-studio'].includes(service.group)))
  .map((service) => service.baseUrl));

const MODEL_STUDIO_WORKSPACE_HOST = /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.([a-z\d-]+)\.maas\.aliyuncs\.com$/u;
const MODEL_STUDIO_WORKSPACE_REGIONS = new Set([
  'ap-southeast-1', 'cn-beijing', 'cn-hongkong', 'eu-central-1', 'ap-northeast-1', 'us-east-1',
]);

interface QwenReasoning {
  efforts: Readonly<Record<string, string>>;
  format: 'openai' | 'qwen';
  // Сервисное умолчание глубины. Пустое поле оставляет выбор за API.
  defaultEffort?: string;
}

export type QwenCatalogOptions = NonNullable<Parameters<typeof resolveQwenSnapshot>[1]> & {
  marketplaceFetch?: typeof fetch;
};

const EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const QWEN3_MAX_SNAPSHOT = /^qwen3\.8-max-(?:\d{4}(?:-\d{2}-\d{2})?|latest)$/u;
const QWEN4_MAX_REASONING_EFFORTS = {
  off: 'none',
  low: 'low',
  high: 'high',
  xhigh: 'xhigh',
};
const QWEN3_REASONING_EFFORTS = {
  off: 'none',
  low: 'low',
  medium: 'medium',
  xhigh: 'xhigh',
};

const QWEN3_REASONING: QwenReasoning = {
  efforts: QWEN3_REASONING_EFFORTS,
  format: 'qwen',
  defaultEffort: 'xhigh',
};
const qwen4 = ['qwen4-max', 'qwen4-35b-a3b'];
const QWEN_REASONING_MODELS = new Map<string, QwenReasoning>([
  ...qwen4.map((id) => [id, {
    efforts: QWEN4_MAX_REASONING_EFFORTS,
    format: 'openai',
    defaultEffort: 'high',
  }] as const),
  ...['qwen3.8-max', 'qwen3.8-flash', 'qwen3.8-omni-flash', 'qwen3.8-2.4t-a95b',
    'qwen3.8-27b', 'qwen3.6-flash'].map((id) => [id, QWEN3_REASONING] as const),
]);

/**
 * Подтверждает API для локальных сведений о моделях OpenAI Chat Completions.
 * Рабочая область Model Studio должна использовать официальный региональный адрес.
 */
function isOfficialQwenApi(protocol: string, baseUrl: string): boolean {
  if (protocol !== 'openai') {
    return false;
  }

  const url = URL.parse(baseUrl);

  if (!url || url.protocol !== 'https:' || url.username || url.password
    || url.port || url.search || url.hash) {
    return false;
  }

  const pathname = url.pathname.replace(/\/$/u, '');

  if (OFFICIAL_QWEN_URLS.has(`${url.origin}${pathname}`)) {
    return true;
  }

  const region = MODEL_STUDIO_WORKSPACE_HOST.exec(url.hostname)?.[1];

  return pathname === '/compatible-mode/v1' && region !== undefined
    && MODEL_STUDIO_WORKSPACE_REGIONS.has(region);
}

/**
 * Привязывает объявленные уровни к допустимым значениям Harness.
 * Явное выключение передаётся через внутренний уровень off.
 */
function reasoningOptions(
  levels: unknown, format: QwenReasoning['format'] | undefined, canDisable: boolean,
): QwenReasoning | undefined {
  if (!format || !Array.isArray(levels) || levels.length === 0 || levels.length > EFFORT_LEVELS.length
    || !levels.every((level) => EFFORT_LEVELS.includes(level)) || new Set(levels).size !== levels.length) {
    return undefined;
  }

  return {
    format,
    efforts: {
      ...(canDisable ? { off: 'none' } : {}),
      ...Object.fromEntries(levels.map((level) => [level, level])),
    },
  };
}

/**
 * Читает плоские форматы capabilities.reasoning из контракта Qwen Code.
 * Явная декларация модели может уточнить ступени или формат общего каталога.
 */
function declaredReasoning(raw: unknown, fallback?: QwenReasoning): QwenReasoning | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }

  const { profile, disableField, canDisable, toggleOnly, efforts } = raw;
  const supportedProfile = profile === 'openai-effort' || profile === 'dashscope-effort';
  const supportedDisableField = disableField === 'reasoning_effort' || disableField === 'enable_thinking';

  if (toggleOnly === true || (profile !== undefined && !supportedProfile)
    || (disableField !== undefined && !supportedDisableField)) {
    return undefined;
  }

  const format = disableField === 'enable_thinking' ? 'qwen'
    : disableField === 'reasoning_effort' || profile ? 'openai' : fallback?.format;
  const levels = efforts === undefined
    ? Object.keys(fallback?.efforts || {}).filter((id) => id !== 'off') : efforts;
  const off = canDisable === undefined ? !fallback || 'off' in fallback.efforts : canDisable !== false;

  return reasoningOptions(levels, format, off);
}

/**
 * Разрешает возможности в порядке декларация, публичный справочник и паспорт модели.
 * Для Qwen переключатель в справочнике использует enable_thinking, иначе действует плоский effort.
 */
export function qwenReasoning(
  entry: Record<string, unknown>, protocol: string, baseUrl: string, published?: MarketModel,
) {
  if (protocol !== 'openai' || entry.wireApi === 'responses') {
    return undefined;
  }

  const id = String(entry.id);
  const preset = QWEN_REASONING_MODELS.get(id) ?? (QWEN3_MAX_SNAPSHOT.test(id) ? QWEN3_REASONING : undefined);
  const advertised = published?.reasoning;
  const none = advertised?.effort.includes('none') === true;
  const toggled = !none && advertised?.toggle === true;
  const levels = advertised && reasoningOptions(
    advertised.effort.filter((level) => level !== 'none'), toggled ? 'qwen' : 'openai', none || toggled,
  );
  const fallback = levels ?? (isOfficialQwenApi(protocol, baseUrl) ? preset : undefined);
  const declaration = recordOrEmpty(entry.capabilities).reasoning;
  const resolved = declaration === undefined ? fallback : declaredReasoning(declaration, fallback);

  if (!resolved) {
    return undefined;
  }

  // Справочник объявляет сервисное умолчание отдельным полем. Оно допустимо,
  // только когда такая ступень действительно осталась в списке модели.
  const publishedDefault = advertised?.default;
  const defaultEffort = publishedDefault && resolved.efforts[publishedDefault] === publishedDefault
    ? publishedDefault : resolved.defaultEffort;

  return { ...resolved, ...(defaultEffort ? { defaultEffort } : {}) };
}

/**
 * Объявленный вход изображений записи каталога: true и false — явный ответ ручных
 * modelProviders или сервиса, undefined — молчание, при котором решает справочник.
 */
export function declaredQwenImageInput(entry: Record<string, unknown>): boolean | undefined {
  const image = recordOrEmpty(recordOrEmpty(entry.generationConfig).modalities).image;

  return typeof image === 'boolean' ? image : undefined;
}

/**
 * Единое разрешение зрения Qwen для каталога, чата и одноразового вызова.
 * Явная запись generationConfig приоритетнее справочника; при молчании
 * автоматического листинга используем models.dev или паспорт Qwen4 на прямом
 * API. Ручной каталог без объявления остаётся текстовым.
 */
export function resolveQwenImageInput(entry: Record<string, unknown>, {
  automatic, published,
}: {
  automatic: boolean;
  published?: MarketModel;
}): boolean {
  const declared = declaredQwenImageInput(entry);

  if (declared !== undefined) {
    return declared;
  }

  const official = isOfficialQwenApi('openai', String(entry.baseUrl || ''));

  return automatic && (published?.image ?? (official && qwen4.includes(String(entry.id))));
}

/**
 * Карточка и маршрут Harness строятся из одной записи. Провайдер, переменная
 * ключа и исходная конфигурация остаются у исполнителя и не входят в карточку.
 */
function resolveQwenModels(snapshot: QwenSnapshot, marketplace?: MarketModels) {
  return snapshot.models.flatMap((model) => {
    const provider = qwenModelProvider(model);

    if (!provider) {
      return [];
    }

    const classification = classifyQwenModel(model.entry.id);
    const nonChat = model.nonChat === true || classification !== null;
    const published = snapshot.automatic && provider.protocol === 'openai'
      && provider.baseUrl === snapshot.models[0]?.entry.baseUrl
      ? marketplace?.get(String(model.entry.id)) : undefined;
    const reasoning = nonChat ? undefined
      : qwenReasoning(model.entry, provider.protocol, provider.baseUrl, published);
    const reasoningOff = reasoning?.efforts.off;
    const defaultEffort = reasoning?.defaultEffort;
    const imageInput = resolveQwenImageInput(model.entry, {
      automatic: snapshot.automatic,
      published,
    });
    const limits = nonChat ? {} : resolveQwenTokenLimits(model.entry, {
      automatic: snapshot.automatic,
      official: isOfficialQwenApi(provider.protocol, provider.baseUrl),
      published: published?.limits,
    });

    const card = {
      id: model.id,
      name: String(model.entry.name || model.entry.id),
      // Бюджет запроса Harness рассчитывает из limits при запуске хода.
      ...qwenCatalogLimits(limits),
      efforts: reasoning ? Object.values(reasoning.efforts) : [],
      // Явное выключение и сервисное умолчание едут рядом со ступенями: шапка
      // показывает тумблер отдельно от глубины, не угадывая смысл none/off.
      ...(reasoningOff ? { reasoningOff } : {}),
      ...(defaultEffort ? { defaultEffort } : {}),
      // imageInput — прежний признак карточки; inputModalities — общий выбор vision-модели.
      ...(imageInput
        ? { imageInput: true, inputModalities: ['text', 'image'] }
        : { inputModalities: ['text'] }),
      ...(model.createdAt ? { createdAt: model.createdAt } : {}),
      ...(nonChat ? {
        nonChat: true,
        nonChatReason: model.nonChatReason || classification || '',
      } : {}),
    };

    return [{
      card,
      model,
      provider,
      reasoning,
      imageInput,
      limits,
    }];
  });
}

/**
 * Синхронная проекция снимка нужна в том числе для ручного каталога на старте.
 * Снаружи видны только поля карточки, независимо от источника записи.
 */
export function projectQwenModels(snapshot: QwenSnapshot, marketplace?: MarketModels) {
  return resolveQwenModels(snapshot, marketplace).map(({ card }) => card);
}

/**
 * Чат и обновление каталога дополняют один и тот же снимок подключения.
 * Отмена ожидания одного клиента не прерывает общий запрос справочника.
 */
export async function loadQwenCatalog(config: unknown, discovery: QwenCatalogOptions = {}) {
  const { marketplaceFetch, ...options } = discovery;
  const snapshot = await resolveQwenSnapshot(config, options);
  const marketplace = options.fetch && !marketplaceFetch ? undefined
    : await waitForDshOperation(readQwenMarketplace(snapshot, marketplaceFetch), options.signal);

  options.signal?.throwIfAborted();

  if (snapshot.automatic && marketplace) {
    requireCurrentQwenSnapshot(snapshot, readQwenSnapshot(config));
  }

  return { snapshot, models: resolveQwenModels(snapshot, marketplace) };
}

/**
 * Явное обновление запрашивает свежий список моделей без запуска Harness.
 * Служебные сведения маршрута не передаются в реестр.
 */
export async function qwenCatalog(config: unknown, discovery: QwenCatalogOptions = {}) {
  const { models } = await loadQwenCatalog(config, { ...discovery, refresh: true });

  return models.map(({ card }) => card);
}

/**
 * Оба metadata-режима конвейера используют те же уровни, что чат и запуск.
 * Пустая строка явно оставляет значение сервиса по умолчанию.
 */
export function qwenFactoryOptions(entries: Awaited<ReturnType<typeof qwenCatalog>>) {
  return entries.filter((entry) => !entry.nonChat).map((entry) => ({
    id: entry.id,
    label: entry.name,
    efforts: ['', ...entry.efforts],
    aliases: [],
  }));
}
