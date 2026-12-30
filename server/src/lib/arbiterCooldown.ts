// Время до следующего автоматического обхода для ошибки одной остановки
// и для недоступного исполнителя учитываем независимо. Ручной разбор не задерживаем.
const SAVED_RESULT_DELAY_MS = 60 * 60 * 1000;
const SETUP_DELAY_MS = 30 * 1000;
const MAX_RETRY_MS = 5 * 60 * 1000;
const PROVIDER_DELAY_MS = 5 * 60 * 1000;

const PRE_MODEL_REFUSALS = new Set([
  'not_found',
  'legacy_task_read_only',
  'attempt_integrity_failed',
  'attempt_terminal',
  'ledger_unreadable',
  'not_arbitrable',
  'arc_unknown',
  'arbiter_budget_spent',
  'no_model',
  'registry_failed',
  'executor_unavailable',
  'arbiter_plan_unavailable',
  'unknown_model',
  'arbiter_workspace_unavailable',
  'unsafe_model_provider',
  'unsupported_speed',
  'arbiter_auto_unavailable',
  'arbiter_task_unavailable',
  'automation_disabled',
  'gate_basis_unavailable',
  'runtime_unsupported',
  'stale_stop',
  'conversation_busy',
]);

/**
 * До обращения к модели можно сразу проверить следующую задачу. Для этой
 * остановки повторяем подготовку с короткой, постепенно растущей паузой.
 */
export function isArbiterSetupRefusal(code: string) {
  return PRE_MODEL_REFUSALS.has(code);
}

type RetryReason = 'runtime' | 'model' | 'workspace' | 'busy' | 'failed' | 'provider';

export interface ArbiterRetry {
  reason: RetryReason;
  until: number;
  canRetryNow?: true;
}

interface StopDelay {
  head?: string;
  until: number;
  reason?: RetryReason;
  setupDelay?: number;
}

/**
 * В карточку передаём только категорию отказа. Текст исключения может
 * содержать пути, ответ провайдера и содержимое задания.
 */
function failureReason(code: string): RetryReason {
  switch (code) {
    case 'no_model':
    case 'registry_failed':
    case 'unknown_model':
    case 'executor_unavailable':
    case 'unsafe_model_provider':
    case 'unsupported_speed':
      return 'model';
    case 'arbiter_workspace_unavailable':
    case 'attempt_integrity_failed':
    case 'ledger_unreadable':
      return 'workspace';
    case 'runtime_unsupported':
      return 'runtime';
    case 'conversation_busy':
      return 'busy';
    default:
      return 'failed';
  }
}

export class ArbiterCooldown {
  private readonly stops = new Map<string, StopDelay>();

  private readonly providers = new Map<string, number>();

  private readonly onChange: (retryTask?: string) => void;

  constructor(onChange: (retryTask?: string) => void = () => {}) {
    this.onChange = onChange;
  }

  /**
   * После успешного запуска защита от устаревшей сводки действует только
   * для этого события. Сохранённое решение не обещает пользователю повтор.
   */
  hold(task: string, head?: string, error?: string) {
    const reason = error ? failureReason(error) : undefined;
    const now = Date.now();
    const previous = this.stops.get(task);
    let setupDelay: number | undefined;

    if (error && isArbiterSetupRefusal(error)) {
      const lastDelay = previous && previous.head === head && previous.reason === reason
        && previous.until + MAX_RETRY_MS > now ? previous.setupDelay : undefined;

      setupDelay = lastDelay ? Math.min(lastDelay * 2, MAX_RETRY_MS) : SETUP_DELAY_MS;
    }

    const delay = reason ? setupDelay ?? MAX_RETRY_MS : SAVED_RESULT_DELAY_MS;

    this.stops.set(task, {
      head,
      until: now + delay,
      reason,
      setupDelay,
    });

    if (reason) {
      this.onChange();
    }
  }

  /**
   * В расчёт берётся только провайдер выбранной модели. Если действуют обе
   * паузы, раньше окончания более длинной из них запуск всё равно невозможен.
   */
  active(task: string, head?: string, provider?: string, nextReview = false): StopDelay | null {
    const now = Date.now();
    const entry = this.stops.get(task);
    const stop = entry && entry.head === head && entry.until > now
      && (!nextReview || entry.reason) ? entry : null;
    const until = provider ? this.providers.get(provider) || 0 : 0;

    if (until > now && (!stop || until > stop.until)) {
      return { reason: 'provider', until };
    }

    return stop;
  }

  /**
   * Досрочный повтор доступен только при отказе до вызова модели. Даже если
   * пауза провайдера короче, снять её кнопкой одной остановки нельзя.
   */
  retry(task: string, head: string, provider?: string): ArbiterRetry | null {
    const active = this.active(task, head, provider, true);

    if (!active?.reason) {
      return null;
    }

    const providerUntil = provider ? this.providers.get(provider) || 0 : 0;

    return {
      reason: active.reason,
      until: active.until,
      ...(active.setupDelay && providerUntil <= Date.now() ? { canRetryNow: true } : {}),
    };
  }

  /**
   * Один клик может снять только показанную отсрочку конкретного визита.
   * Повтор старого запроса после нового отказа оставляет новую паузу в силе.
   */
  retrySetup(task: string, head: string, until: number, provider?: string) {
    const current = this.retry(task, head, provider);

    if (!current?.canRetryNow || current.until !== until) {
      return false;
    }

    this.stops.delete(task);
    this.onChange(task);

    return true;
  }

  /**
   * Только исключение самого вызова исполнителя приостанавливает следующие
   * автоматические обращения. Отмену и проверку текста ответа сюда не относим.
   */
  async invoke<T>(provider: string, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (!signal.aborted) {
        this.providers.set(provider, Date.now() + PROVIDER_DELAY_MS);
        this.onChange();
      }

      throw error;
    }
  }

  /**
   * После явной перепривязки прежний отказ движка устарел. Будим проверку
   * и при отсутствии записи, например после перезапуска самого сервера.
   */
  runtimeRebound(task: string, head: string) {
    const entry = this.stops.get(task);

    if (entry?.head === head && entry.reason === 'runtime') {
      this.stops.delete(task);
    }

    this.onChange(task);
  }

  /** Смена настроек снимает паузу после отказа при подборе исполнителя. */
  clear() {
    this.stops.clear();
    this.providers.clear();
    this.onChange();
  }

  /**
   * После истечения срока active уже пропускает запуск. Короткое время
   * храним предыдущую паузу подготовки, чтобы увеличить её при том же отказе.
   */
  prune() {
    const now = Date.now();

    for (const [id, entry] of this.stops) {
      if (entry.until + (entry.setupDelay ? MAX_RETRY_MS : 0) <= now) {
        this.stops.delete(id);
      }
    }

    for (const [provider, until] of this.providers) {
      if (until <= now) {
        this.providers.delete(provider);
      }
    }
  }

  delete(task: string) {
    this.stops.delete(task);
  }
}
