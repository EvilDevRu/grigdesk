// Единый контракт состояния лимитов исполнителя. Пустой массив больше не означает
// одновременно «лимитов нет», «не авторизован» и «сервер не ответил».
const STATES = new Set([
  'ok',
  'unavailable',
  'auth_required',
  'blocked',
  'rate_limited',
  'unsupported',
]);
const RESOURCE_TONES = new Set(['ok', 'muted', 'warn', 'bad']);
const CONTROL_KINDS = new Set(['toggle', 'number', 'button', 'link']);
const ACTION_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

// Ручка ресурса: тумблер, число, кнопка или ссылка. Смысл объявляет адаптер.
export interface UsageControl {
  id: string;
  kind: string;
  label: string;
  href?: string;
  action?: string;
  field?: string;
  value?: unknown;
  unit?: string;
  minExclusive?: number;
  payload?: Record<string, unknown>;
  confirm?: Record<string, unknown>;
  disabled?: boolean;
}

// Ведро лимитов аккаунта: подпись, доля и связанные с ним ручки.
export interface UsageResource {
  key: string;
  label: string;
  summary: string;
  note: string;
  tone: string;
  kind?: 'balance';
  balance?: { amount: number; currency: string };
  percent?: number;
  controls: UsageControl[];
}

// Полоса окна аккаунта: ключ задаёт идентичность, подписи принадлежат опросу.
export interface UsageBar {
  key: string;
  pct: number;
  label?: string;
  group?: string;
  resetsAt?: string | null;
  windowMinutes?: number | null;
  [field: string]: unknown;
}

// Живое сообщение процесса дополняет последний опрос, не меняя его свежесть.
export interface ProviderUsagePatch {
  bars: UsageBar[];
}

// Состояние лимитов исполнителя целиком.
export interface ProviderUsage {
  lastTurnTokens?: import('../../../shared/chat/providersContracts.ts').ProviderTurnTokens;
  state: string;
  bars: unknown[];
  resources: UsageResource[];
  availableResets?: number;
  message: string;
  action: Record<string, unknown> | null;
  checkedAt: number;
  dataCheckedAt: number;
  stale: boolean;
  retryAt?: number;
  lastSuccessfulAt?: number | null;
  runtimeGeneration?: string;
  usageSchema?: string;
  pollIntervalMs?: number;
}

/**
 * Сохраняет сотые процента расхода без шума арифметики с плавающей точкой.
 * Отсутствующий или некорректный замер не означает свободную квоту.
 */
export function usagePercentOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }

  return Math.min(100, Math.round(value * 100) / 100);
}

export function safeHttpsUrl(value: unknown): string | null {
  try {
    const url = new URL(String(value));
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

function normalizeControl(raw: unknown): UsageControl | null {
  const value = raw as Record<string, unknown> | null;
  if (!value || typeof value !== 'object' || !CONTROL_KINDS.has(String(value.kind))) return null;
  const id = String(value.id || '');
  const label = String(value.label || '');
  if (!ACTION_ID.test(id) || !label) return null;

  if (value.kind === 'link') {
    const href = safeHttpsUrl(value.href);
    return href ? { id, kind: 'link', label, href } : null;
  }

  const action = String(value.action || '');
  if (!ACTION_ID.test(action)) return null;
  if ((value.kind === 'toggle' || value.kind === 'number') && !ACTION_ID.test(String(value.field || ''))) {
    return null;
  }

  return {
    id,
    kind: String(value.kind),
    label,
    action,
    ...(Boolean(value.field) && { field: String(value.field) }),
    ...(value.value !== undefined && { value: value.value }),
    ...(typeof value.unit === 'string' && value.unit && { unit: value.unit }),
    ...(Number.isFinite(value.minExclusive) && { minExclusive: Number(value.minExclusive) }),
    ...(Boolean(value.payload) && typeof value.payload === 'object'
      && !Array.isArray(value.payload)
      && { payload: { ...value.payload as Record<string, unknown> } }),
    ...(Boolean(value.confirm) && typeof value.confirm === 'object'
      && { confirm: value.confirm as Record<string, unknown> }),
    ...(value.disabled === true && { disabled: true }),
  };
}

/**
 * Сохраняет совместимые текстовые ресурсы и принимает только конечный числовой баланс.
 * Название ресурса и локализованная строка не доказывают его денежную природу.
 */
export function normalizeUsageResources(resources: unknown): UsageResource[] {
  if (!Array.isArray(resources)) return [];
  return resources.flatMap((raw): UsageResource[] => {
    const value = raw as Record<string, unknown> | null;
    if (!value || typeof value !== 'object') return [];
    const key = String(value.key || '');
    const label = String(value.label || '');
    if (!ACTION_ID.test(key) || !label) return [];
    const percent = typeof value.percent === 'number' ? value.percent : Number.NaN;
    const balance = value.balance as { amount?: unknown; currency?: unknown } | null;
    const validBalance = value.kind === 'balance' && typeof balance?.amount === 'number'
      && Number.isFinite(balance.amount) && typeof balance.currency === 'string'
      && /^[A-Z]{3}$/.test(balance.currency);

    return [{
      key,
      label,
      summary: typeof value.summary === 'string' ? value.summary : '',
      note: typeof value.note === 'string' ? value.note : '',
      tone: RESOURCE_TONES.has(String(value.tone)) ? String(value.tone) : 'muted',
      ...(validBalance ? {
        kind: 'balance' as const,
        balance: { amount: balance!.amount as number, currency: balance!.currency as string },
      } : {}),
      ...(Number.isFinite(percent) && { percent: Math.max(0, Math.min(100, Math.round(percent))) }),
      controls: Array.isArray(value.controls)
        ? value.controls.map(normalizeControl).filter((c): c is UsageControl => Boolean(c))
        : [],
    }];
  });
}

/**
 * Приводим ответы исполнителей к общей форме независимо от источника замера.
 * Неизвестный запас сбросов пропускаем, чтобы клиент отличал его от нуля.
 */
function base({
  state,
  bars = [],
  resources = [],
  availableResets,
  message = '',
  action = null,
  checkedAt,
  dataCheckedAt,
  stale = false,
  retryAt = null,
}: {
  state: string;
  bars?: unknown;
  resources?: unknown;
  availableResets?: unknown;
  message?: unknown;
  action?: unknown;
  checkedAt: number;
  dataCheckedAt?: number;
  stale?: unknown;
  retryAt?: number | null;
}): ProviderUsage {
  return {
    state,
    bars: Array.isArray(bars) ? bars : [],
    resources: normalizeUsageResources(resources),
    ...(typeof availableResets === 'number' && Number.isSafeInteger(availableResets)
      && availableResets >= 0 && { availableResets }),
    message: typeof message === 'string' ? message : '',
    action: action && typeof action === 'object' ? action as Record<string, unknown> : null,
    checkedAt,
    dataCheckedAt: dataCheckedAt ?? checkedAt,
    stale: !!stale,
    ...(retryAt != null && { retryAt }),
  };
}

export function normalizeProviderUsage(
  value: unknown,
  { providerName = 'Исполнитель', checkedAt = Date.now() } = {},
): ProviderUsage {
  if (Array.isArray(value)) {
    return base({ state: 'ok', bars: value, checkedAt, dataCheckedAt: checkedAt });
  }
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const state = STATES.has(String(source.state))
      ? String(source.state)
      : (Array.isArray(source.bars) ? 'ok' : 'unavailable');
    return base({
      ...source,
      state,
      checkedAt: Number.isFinite(source.checkedAt) ? Number(source.checkedAt) : checkedAt,
      dataCheckedAt: Number.isFinite(source.dataCheckedAt)
        ? Number(source.dataCheckedAt)
        : undefined,
    });
  }
  return base({
    state: 'unavailable',
    message: `Не удалось получить данные о лимитах ${providerName}.`,
    checkedAt,
  });
}

export function mergeProviderUsage(
  previous: ProviderUsage | null | undefined,
  current: ProviderUsage | null | undefined,
): ProviderUsage | null | undefined {
  if (!current) return previous;
  const needsBars = !current.bars?.length && previous?.bars?.length;
  const needsResources = !current.resources?.length && previous?.resources?.length;
  if (
    current.state !== 'ok'
    && (needsBars || needsResources)
  ) {
    return {
      ...current,
      bars: needsBars ? previous?.bars ?? [] : current.bars,
      resources: needsResources ? previous?.resources ?? [] : current.resources,
      ...(needsResources && previous?.availableResets !== undefined && {
        availableResets: previous.availableResets,
      }),
      stale: true,
      dataCheckedAt: previous?.dataCheckedAt ?? previous?.checkedAt ?? current.checkedAt,
    };
  }
  return current;
}

export function unsupportedProviderUsage(
  providerName: string,
  checkedAt = Date.now(),
): ProviderUsage {
  return base({
    state: 'unsupported',
    message: `${providerName} CLI не отдаёт данные о лимитах подписки.`,
    checkedAt,
  });
}

/**
 * Кэш долгого read-only сбора usage. Одновременные вкладки получают один и тот
 * же in-flight результат, а TTL отсчитывается от ЗАВЕРШЕНИЯ загрузки: медленный
 * исполнитель не должен сделать кэш устаревшим ещё до прихода ответа.
 *
 * Два входа с разной свежестью: `read` отдаёт снимок не старше TTL и ходит к вендору
 * только по его истечении, `refresh` перечитывает по требованию — им живёт фоновый
 * тик, который держит кэш тёплым для всех окон. Прошлый снимок при `refresh` тоже
 * остаётся previous: слияние при сбое держит старые полосы, только если ему есть что.
 */
export function createUsageReadCache<Value>(
  load: (previous: Value | null, context: { isCurrent: () => boolean }) => Promise<Value> | Value,
  { maxAgeMs = 60_000, now = Date.now } = {},
) {
  let cache: { at: number; value: Value } | null = null;
  let inFlight: Promise<Value> | null = null;
  let generation = 0;
  let notifiedSnapshot: { at: number; value: Value } | null = null;
  const invalidationWaiters = new Set<() => void>();

  /**
   * Меняет поколение и отпускает старых читателей без отмены чужой read-only операции.
   * При замене проекции возраст замера сохраняется: доставка не продлевает TTL данных.
   */
  function invalidate(replacement: { value: Value; at?: number } | null) {
    generation += 1;
    cache = replacement ? { at: replacement.at ?? cache?.at ?? now(), value: replacement.value } : null;
    inFlight = null;

    for (const notify of invalidationWaiters) {
      notify();
    }

    invalidationWaiters.clear();
  }

  /**
   * Делит загрузку актуального поколения между всеми читателями.
   * Запоздавший результат после clear присоединяется к новому чтению, включая отказ.
   */
  async function read(): Promise<Value> {
    if (cache && now() - cache.at < maxAgeMs) {
      return cache.value;
    }

    return inFlight ?? start();
  }

  /**
   * Проверяет поколение перед записью и перед возвращением снимка читателю.
   * Контекст позволяет loader защитить собственные побочные эффекты тем же барьером.
   */
  function start(): Promise<Value> {
    const startedGeneration = generation;
    const previous = cache?.value ?? null;
    const isCurrent = () => generation === startedGeneration;
    let invalidate: () => void = () => {};
    const invalidated = new Promise<{ current: false }>((resolve) => {
      invalidate = () => resolve({ current: false });
      invalidationWaiters.add(invalidate);
    });
    const loading = Promise.resolve().then(async () => {
      if (!isCurrent()) {
        return { current: false as const };
      }

      const value = await load(previous, { isCurrent });

      return { current: true as const, value };
    });
    const pending = Promise.race([loading, invalidated])
      .then((result) => {
        if (!result.current || !isCurrent()) {
          return read();
        }

        cache = { at: now(), value: result.value };

        return result.value;
      }, (error: unknown) => {
        if (!isCurrent()) {
          return read();
        }

        throw error;
      })
      .finally(() => {
        invalidationWaiters.delete(invalidate);

        if (inFlight === pending) {
          inFlight = null;
        }
      });

    inFlight = pending;
    return pending;
  }

  return {
    read,

    /**
     * Отдаёт прежний успешный снимок, пока единственная общая загрузка обновляет его.
     * Без снимка ограничивает ожидание; поздний успех уведомляет уже отпущенных читателей.
     */
    async readStale(waitMs: number, fallback: Value, onReady: () => void): Promise<Value> {
      const version = generation;
      const snapshot = cache;
      let deferred = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const loading = read().then((value) => {
        if (deferred && generation === version && cache !== notifiedSnapshot) {
          notifiedSnapshot = cache;
          onReady();
        }

        return value;
      }).catch((error: unknown) => {
        if (snapshot || deferred) {
          return snapshot?.value ?? fallback;
        }

        throw error;
      });

      if (snapshot) {
        deferred = now() - snapshot.at >= maxAgeMs;

        return snapshot.value;
      }

      const timeout = new Promise<Value>((resolve) => {
        timer = setTimeout(() => {
          deferred = true;
          resolve(fallback);
        }, waitMs);
      });

      try {
        return await Promise.race([loading, timeout]);
      } finally {
        clearTimeout(timer);
      }
    },

    async refresh() {
      if (inFlight) return inFlight;

      return start();
    },

    // Возраст снимка: по нему фоновый тик решает, не перечитывать ли то, что только
    // что принёс запрос окна. Без снимка — бесконечность: читать надо.
    ageMs() {
      return cache ? now() - cache.at : Number.POSITIVE_INFINITY;
    },

    version() {
      return generation;
    },

    /**
     * Сбрасывает снимок и немедленно переводит ожидающих читателей на новое поколение.
     * Начатый read-only запрос может завершиться, но его результат уже никому не отдаётся.
     */
    clear() {
      invalidate(null);
    },

    /**
     * Начинает новое поколение сбора, сохраняя последний снимок для фоновых читателей.
     * Прежний сбор не публикуется; строгие читатели ждут актуальные данные.
     */
    expire() {
      invalidate(cache ? { value: cache.value, at: Number.NEGATIVE_INFINITY } : null);
    },

    replace(value: Value) {
      invalidate({ value });
    },
  };
}

/**
 * Provider-owned action dispatcher. Core validates only the stable action id and
 * delegates semantics to the executor adapter. Adding Kimi or another provider
 * therefore does not add a vendor branch to the providers module.
 */
export async function executeProviderUsageAction(executor: {
  usageActions?: Record<string, ((input: Record<string, unknown>) => Promise<unknown>) | undefined>;
} | null | undefined, {
  actionId,
  payload = {},
  requestId = '',
  config,
  deps,
}: {
  actionId?: unknown;
  payload?: unknown;
  requestId?: unknown;
  config?: unknown;
  deps?: unknown;
} = {}): Promise<unknown> {
  const id = String(actionId || '');
  const handler = ACTION_ID.test(id) ? executor?.usageActions?.[id] : null;
  if (typeof handler !== 'function') return { ok: false, error: 'unknown_usage_action' };
  try {
    return await handler({
      payload: payload && typeof payload === 'object' && !Array.isArray(payload)
        ? payload as Record<string, unknown>
        : {},
      requestId: String(requestId || ''),
      config,
      deps,
    });
  } catch (error) {
    return {
      ok: false,
      error: (error as { message?: unknown } | null)?.message || 'usage_action_failed',
    };
  }
}
