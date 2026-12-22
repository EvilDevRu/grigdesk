import { isolatedFetch } from '../isolatedFetch.ts';
import { openAiModelTokenLimits } from '../modelTokenLimits.ts';
import { isRecord } from '../../../../shared/lib/objects.ts';
import { readQwenSnapshot, type QwenSnapshot } from './settings.ts';
import { selectedQwenService } from './services.ts';

interface DiscoveryEntry {
  checkedAt: number;
  confirmed?: { at: number; snapshot: QwenSnapshot };
  error?: string;
}

const discovered = new Map<string, DiscoveryEntry>();
const MAX_ENTRIES = 16;
const CACHE_MS = 60_000;
const CONFIRMED_GRACE_MS = 300_000;
const NETWORK_CODES = new Set([
  'EAI_AGAIN', 'ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET',
]);

class CatalogError extends Error {
  readonly temporary: boolean;

  constructor(message: string, temporary = false) {
    super(message);
    this.temporary = temporary;
  }
}

function catalogKey(fingerprint: string, baseUrl: string) {
  return JSON.stringify([fingerprint, baseUrl]);
}

/**
 * Пока грузились списки сервиса и справочника, пользователь мог переключить
 * регион или ключ. Старый снимок нельзя связывать с новыми реквизитами.
 */
export function requireCurrentQwenSnapshot(previous: QwenSnapshot, current: QwenSnapshot) {
  if (previous.fingerprint !== current.fingerprint) {
    throw new CatalogError('Qwen: настройки доступа изменились; повторите обновление каталога');
  }
}

/**
 * Срок считается от последнего ответа с моделями.
 * Повторные сетевые отказы его не продлевают.
 */
function confirmedCatalog(entry?: DiscoveryEntry) {
  const confirmed = entry?.confirmed;

  return confirmed && Date.now() - confirmed.at < CONFIRMED_GRACE_MS ? confirmed : undefined;
}

/**
 * Unix-время сервиса становится ISO-датой каталога; мусор и переполнение даты
 * не получают выдуманной свежести.
 */
function serviceCreatedAt(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 8_640_000_000_000) {
    return '';
  }

  return new Date(value * 1000).toISOString();
}

/**
 * Ответ сервиса ограничивается декларациями моделей, без копирования его настроек.
 * Явно нетекстовый вывод помечается признаком нечат-модели, а не выбрасывается:
 * запись остаётся видимой под «Показывать все модели» с причиной. Отсутствие
 * metadata не выдумывает capabilities.
 */
function automaticModels(body: unknown, baseUrl: string): Record<string, unknown>[] {
  if (!isRecord(body) || !Array.isArray(body.data) || body.data.length > 10_000) {
    throw new CatalogError('Qwen: сервис вернул неверный каталог моделей');
  }

  const ids = new Set<string>();
  const models: Record<string, unknown>[] = [];

  for (const entry of body.data) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id
      || entry.id.length > 256 || /[\s\x00-\x1f\x7f]/u.test(entry.id) || ids.has(entry.id)) {
      continue;
    }

    const model: Record<string, unknown> = {
      id: entry.id,
      name: typeof entry.name === 'string' ? entry.name.slice(0, 256) : entry.id,
      baseUrl,
      envKey: 'DASHSCOPE_API_KEY',
    };
    const created = serviceCreatedAt(entry.created);
    const limits = openAiModelTokenLimits(entry);

    if (created) {
      model.createdAt = created;
    }
    if (limits.context || limits.maxOutput) {
      model.tokenLimits = limits;
    }

    const capabilities = isRecord(entry.capabilities) ? entry.capabilities : {};

    if (isRecord(capabilities.reasoning)) {
      model.capabilities = { reasoning: capabilities.reasoning };
    }

    const architecture = isRecord(entry.architecture) ? entry.architecture : {};
    const outputs = architecture.output_modalities;
    const inputs = architecture.input_modalities;

    // Сервис различает три состояния: явный image, явные модальности без него и
    // молчание. Только для молчания каталог не ставит признак и оставляет решение
    // публичному справочнику models.dev.
    if (Array.isArray(inputs)) {
      model.generationConfig = { modalities: { image: inputs.includes('image') } };
    }

    if (Array.isArray(outputs) && !outputs.includes('text')) {
      model.nonChat = true;
      model.nonChatReason = 'Сервис объявил нетекстовый вывод модели';
    }

    ids.add(entry.id);
    models.push(model);
  }

  if (!models.length) {
    throw new CatalogError('Qwen: сервис не вернул доступные модели чата');
  }

  return models;
}

/**
 * Запоминает только собственную классификацию транспорта и известные коды.
 * Текст исключения и ответа сервиса может содержать секреты.
 */
function transportError(error: unknown): CatalogError {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return new CatalogError('Qwen: истекло время ожидания каталога моделей', true);
  }

  const code = isRecord(error) && isRecord(error.cause) ? error.cause.code : undefined;
  const detail = typeof code === 'string' && NETWORK_CODES.has(code) ? ` (${code})` : '';

  return new CatalogError(
    `Qwen: не удалось получить каталог${detail}; проверьте сервис, регион и соединение`, true,
  );
}

/**
 * GET закреплён за сервисом ключа. Временные HTTP-отказы различаются
 * с ответами, которые требуют заново подтвердить доступ или сам каталог.
 */
async function fetchCatalog(
  fetcher: typeof fetch,
  service: { label: string; baseUrl: string },
  key: string,
  signal?: AbortSignal,
) {
  const response = await fetcher(`${service.baseUrl}/models`, {
    headers: { Authorization: `Bearer ${key}` },
    redirect: 'error',
    signal,
  }).catch((error: unknown) => {
    throw transportError(error);
  });

  if (!response.ok) {
    const status = response.status;

    throw new CatalogError(`Qwen: каталог ${service.label} недоступен (HTTP ${status})`,
      status === 408 || status === 429 || status >= 500);
  }

  const body: unknown = await response.json().catch((error: unknown) => {
    if (error instanceof SyntaxError) {
      throw new CatalogError('Qwen: сервис вернул неверный каталог моделей');
    }

    throw transportError(error);
  });

  return automaticModels(body, service.baseUrl);
}

/**
 * Первый каталог собирается без пользовательского settings.json и без prompt модели.
 * Ключ уходит только выбранному сервису; redirect и подбор другого адреса запрещены.
 */
export async function resolveQwenSnapshot(value: unknown, {
  refresh = false,
  signal,
  fetch: fetcher = isolatedFetch,
  service: selectedService,
}: {
  refresh?: boolean;
  signal?: AbortSignal;
  fetch?: typeof fetch;
  service?: { label: string; baseUrl: string };
} = {}): Promise<QwenSnapshot> {
  signal?.throwIfAborted();

  const source = readQwenSnapshot(value);
  const key = process.env.DASHSCOPE_API_KEY;

  if (!source.automatic || !key) {
    return source;
  }

  const service = selectedService || selectedQwenService();
  const identity = catalogKey(source.fingerprint, service.baseUrl);
  const previous = discovered.get(identity);
  const cached = confirmedCatalog(previous);

  if (!refresh && cached && previous && Date.now() - previous.checkedAt < CACHE_MS) {
    return cached.snapshot;
  }

  try {
    const models = await fetchCatalog(fetcher, service, key, signal);

    signal?.throwIfAborted();

    const snapshot = readQwenSnapshot(value, models);

    requireCurrentQwenSnapshot(source, snapshot);

    const now = Date.now();

    discovered.set(identity, { checkedAt: now, confirmed: { at: now, snapshot } });

    return snapshot;
  } catch (error) {
    signal?.throwIfAborted();

    const failure = error instanceof CatalogError ? error
      : new CatalogError('Qwen: не удалось прочитать настройки каталога моделей');
    const last = discovered.get(identity);
    const retained = failure.temporary ? confirmedCatalog(last) : undefined;
    const confirmed = retained && readQwenSnapshot(value).fingerprint === source.fingerprint
      ? retained : undefined;
    const now = Date.now();

    discovered.set(identity, {
      checkedAt: now,
      confirmed,
      error: failure.message,
    });

    if (last?.error !== failure.message || Boolean(last?.confirmed) !== Boolean(confirmed)) {
      process.stderr.write(JSON.stringify({
        level: 40,
        time: now,
        event: 'qwen.catalog.failed',
        msg: failure.message,
        catalogRetained: Boolean(confirmed),
      }) + '\n');
    }
    if (confirmed) {
      return confirmed.snapshot;
    }

    throw failure;
  } finally {
    while (discovered.size > MAX_ENTRIES) {
      discovered.delete(discovered.keys().next().value!);
    }
  }
}

/**
 * Карточка сохраняет причину последней проверки и сообщает об использовании копии.
 * Смена сервиса или ключа меняет fingerprint и отзывает прежнее подтверждение.
 */
export function qwenDiscoveryStatus(value: unknown): { message: string; ready: boolean } | undefined {
  try {
    const { fingerprint } = readQwenSnapshot(value);
    const entry = discovered.get(catalogKey(fingerprint, selectedQwenService().baseUrl));

    if (entry?.error) {
      const ready = Boolean(confirmedCatalog(entry));
      const message = ready ? `${entry.error}. Используется последний подтверждённый каталог.` : entry.error;

      return { message, ready };
    }
  } catch {
    return undefined;
  }
}
