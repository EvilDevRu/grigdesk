// Автоматический разбор типизированных остановок конвейера.
//
// Кнопка снимает курьерскую работу, но не снимает главную цену. Замер по журналам всех
// попыток: медиана ожидания человека после типизированной остановки — 15 минут, а сумма
// 59.7 часа, и 53 часа из них дают ПЯТЬ ночных стоянок по 8–14 часов. Кнопку в это время
// никто не нажимает: человек спит, а стенд и слот заняты.
//
// Читающий разбор, применение его результата и решения на плановых воротах имеют
// отдельные разрешения. Здесь отбираются кандидаты, а право на действие и точный
// визит проверяются ещё раз сервисом арбитра под блокировкой задачи.
import { normalizeArbiterSettings } from './factoryArbiter.ts';
import type { ArbiterSettings } from './factoryArbiter.ts';
import { ArbiterCooldown, isArbiterSetupRefusal } from './arbiterCooldown.ts';
import type { AutomaticReview } from '../../../shared/pipeline/arbiterConversation.ts';
import type { FactoryStateAdapter, FactoryStateAdapterOptions } from '../adapters/factoryState.ts';

// `state-change` приходит пачками (движок пишет реестр часто), поэтому короткая пауза
// нужна: обход не должен запускаться на каждый чих файловой системы.
//
// Но минуты ожидания здесь были ошибкой. Остановка — это КОНЕЧНОЕ состояние: после неё
// движок больше ничего не пишет, ждать «тишины» не от чего, а конвейер всё это время
// стоит. Восемь секунд гасят пачку событий и не превращаются в ожидание.
//
// Платой за короткую паузу был бы дорогой обход на каждом чихе живого прогона (та же
// грабля, что убила карточку «Слоты запуска»), поэтому перед ним идёт дешёвый фильтр:
// пока ни один реестр не отмечен остановкой, полный список задач не читается вовсе.
const SETTLE_MS = 8 * 1000;

// Страховка на случай, если остановка случилась без записи в state (или событие потерялось
// в момент рестарта). Редкая: обычный путь — это шина.
const SWEEP_MS = 15 * 60 * 1000;

// Задача в списке обхода ровно в тех полях, по которым вотчер решает, брать ли её.
// Полную форму задачи знает сам поставщик списка.
interface WatchedTask {
  task?: unknown;
  readOnly?: unknown;
  daemonAlive?: unknown;
  arbiterHead?: string;
  arbiterGate?: { started?: boolean };
  manualStop?: unknown;
  held?: unknown;
  holdPending?: unknown;
  cleanupAction?: unknown;
  stall?: {
    arbitrable?: unknown;
    node?: unknown;
    stop?: unknown;
    arbiter?: { verdict?: unknown; node?: unknown; stop?: unknown } | null;
    conversation?: { started?: boolean; nextAutoReview?: AutomaticReview } | null;
    conversationHistory?: boolean;
  } | null;
}

/**
 * До обхода журналов читаем только реестры. Учитываем передачу хода после решения
 * и проверяем живость процесса, чтобы оставшийся после сбоя PID не скрыл остановку.
 */
export async function hasArbiterWork(
  state: Pick<FactoryStateAdapter, 'listTaskIds' | 'readRegistry' | 'isRunLive'>,
) {
  const tasks = await state.listTaskIds();

  for (const task of tasks) {
    const data = await state.readRegistry(task).catch(() => null);

    if (data?.registry.STALLED_HUMAN === '1' && !state.isRunLive(data.registry.ORCH_PID, task)) {
      return true;
    }
  }

  return false;
}

/**
 * Обычная остановка и плановые ворота выбираются разными переключателями.
 * Старую карточку с вопросом человеку также считаем законченным разбором этого узла.
 */
export function automaticCandidate(
  task: WatchedTask,
  settings: Pick<ArbiterSettings, 'auto' | 'autoGates' | 'autoApply'>,
  started = false,
) {
  if (task.readOnly || task.daemonAlive || task.manualStop || task.held
    || task.holdPending || task.cleanupAction) {
    return false;
  }

  if (task.arbiterGate) {
    return settings.autoGates && (started || !task.arbiterGate.started);
  }

  const stall = task.stall;

  if (!settings.auto || !stall?.arbitrable) {
    return false;
  }

  if (!started && stall.conversation?.started
    && !(settings.autoApply && stall.conversation.nextAutoReview)) {
    return false;
  }

  const decided = stall.arbiter;
  const otherNode = decided?.node && stall.node && decided.node !== stall.node;

  return Boolean(stall.conversationHistory || decided?.verdict !== 'human'
    || decided.stop !== stall.stop || otherNode);
}

// Заглушка ответа: общий `runArbitration` писался под HTTP, и вотчер подставляет
// ему тот же контракт, а не вторую ветку того же пути.
interface ArbitrationReply {
  code: () => ArbitrationReply;
  send: (body: unknown) => ArbitrationReply;
}

// Журнал сервера в том минимуме, который использует вотчер.
interface WatchLog {
  info?: (fields: Record<string, unknown>, message: string) => void;
  warn?: (fields: Record<string, unknown>, message: string) => void;
}

export interface FactoryArbiterWatchDeps {
  cooldown?: ArbiterCooldown;
  sse: { subscribe: (fn: (name: string, data?: unknown) => void) => () => void };
  prefs: { read: () => unknown };
  listTasks: () => Promise<readonly WatchedTask[] | null | undefined>;
  arbitrate: (taskId: string, reply: ArbitrationReply, head?: string) => Promise<{
    resolved?: unknown;
    node?: unknown;
    conversationId?: string;
    completion?: Promise<void>;
  } | null>;
  hasStopped?: (() => Promise<unknown>) | null;
  log?: WatchLog;
}

/**
 * Наблюдатель и карточка проверяют одни и те же разрешения на авторазбор.
 * Недоступные настройки запрещают запуск, сохраняя возможность читать остановку.
 */
export function readArbiterSettings(source: FactoryArbiterWatchDeps['prefs']) {
  try {
    const prefs = source.read() as { arbiter?: unknown } | null;

    return normalizeArbiterSettings(prefs?.arbiter);
  } catch {
    return null;
  }
}

/**
 * Показываем срок и быстрый повтор только для разрешённого сейчас вида разбора.
 * На воротах достаточно собственного разрешения, оба переключателя сбоев могут быть выключены.
 */
export function arbiterRetryReader(
  prefs: FactoryArbiterWatchDeps['prefs'],
  cooldown: ArbiterCooldown,
): NonNullable<FactoryStateAdapterOptions['arbiterRetry']> {
  return (task, head, mode) => {
    const settings = readArbiterSettings(prefs);

    if (!settings) {
      return null;
    }

    const enabled = mode === 'gate' ? settings.autoGates
      : settings.auto && (mode === 'analysis' || settings.autoApply);

    return enabled ? cooldown.retry(task, head, settings.modelRef?.provider) : null;
  };
}

export class FactoryArbiterWatch {
  private readonly sse: FactoryArbiterWatchDeps['sse'];

  private readonly prefs: FactoryArbiterWatchDeps['prefs'];

  private readonly listTasks: FactoryArbiterWatchDeps['listTasks'];

  // Дешёвая предпроверка: есть ли вообще остановленная задача. Полный список задач
  // читает журналы попыток и вердикты каждой — платить этим за каждое событие шины
  // живого прогона нельзя.
  private readonly hasStopped: (() => Promise<unknown>) | null;

  private readonly arbitrate: FactoryArbiterWatchDeps['arbitrate'];

  private readonly log: WatchLog;

  private unsubscribe: (() => void) | null = null;

  private settleTimer: ReturnType<typeof setTimeout> | null = null;

  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  private running = false;

  private readonly requested = new Set<string>();

  private readonly cooldown: ArbiterCooldown;

  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  private retryAt = 0;

  constructor({
    sse, prefs, listTasks, arbitrate, hasStopped = null, log = console, cooldown = new ArbiterCooldown(),
  }: FactoryArbiterWatchDeps) {
    this.cooldown = cooldown;
    this.sse = sse;
    this.prefs = prefs;
    this.listTasks = listTasks;
    this.hasStopped = hasStopped;
    this.arbitrate = arbitrate;
    this.log = log;
  }

  /**
   * После смены настроек снова проверяем остановившиеся задачи, включая
   * оставшиеся без модели. При перезапуске выполняется один стартовый обход.
   */
  start() {
    if (this.unsubscribe) {
      return;
    }

    this.unsubscribe = this.sse.subscribe((name, data) => {
      const task = (data as { retryTask?: unknown } | null)?.retryTask;

      if (name === 'arbiter-settings') {
        this.cancelRetry();
        this.requested.clear();
        this.cooldown.clear();
        this.schedule();
      } else if (name === 'arbiter-live' && typeof task === 'string' && task) {
        this.requested.add(task);

        if (!this.running) {
          this.schedule(true);
        }
      } else if (name === 'state-change' || name === 'arbiter-live') {
        // Диагностика, запрошенная до включения применения, может закончиться
        // уже после первого обхода. Сам читающий ход не меняет реестр движка.
        this.schedule();
      }
    });
    this.sweepTimer = setInterval(() => this.schedule(), SWEEP_MS);
    this.sweepTimer.unref?.();

    // Задача, вставшая ДО подъёма сервера, шину не разбудит: остановка — конечное
    // состояние, после неё движок не пишет ни строки, а `fs.watch` заводится только
    // сейчас. Без стартового обхода такая задача ждала бы первого срабатывания редкой
    // страховки, то есть до пятнадцати минут поверх уже накопленного простоя — и ровно
    // в том случае, ради которого автоматический путь и заведён: ночная стоянка,
    // утренний рестарт машины, включённый арбитр и стоящий конвейер.
    this.schedule();
  }

  /**
   * После закрытия сервера ни отложенный повтор, ни очередной обход
   * не должны инициировать новый вызов исполнителя.
   */
  stop() {
    this.cancelRetry();
    this.requested.clear();
    this.unsubscribe?.();
    this.unsubscribe = null;

    if (this.settleTimer) {
      clearTimeout(this.settleTimer);
    }

    this.settleTimer = null;

    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
    }

    this.sweepTimer = null;
  }

  private cancelRetry() {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
    }

    this.retryTimer = null;
    this.retryAt = 0;
  }

  /**
   * Будим обход по ближайшей отсрочке. Обычные события шины продолжают
   * действовать сразу, поэтому новая остановка не ждёт этого таймера.
   */
  private scheduleRetry(until: number) {
    if (!this.unsubscribe || (this.retryTimer && this.retryAt <= until)) {
      return;
    }

    this.cancelRetry();
    this.retryAt = until;
    this.retryTimer = setTimeout(() => {
      this.cancelRetry();
      this.runScheduled();
    }, Math.max(0, until - Date.now()));
    this.retryTimer.unref?.();
  }

  /**
   * Объединяем пачку событий в один обход. Непрерывная запись журналов
   * соседней задачи не отодвигает уже назначенное время проверки.
   */
  schedule(immediate = false) {
    const settings = readArbiterSettings(this.prefs);

    if ((!settings?.auto && !settings?.autoGates) || (this.settleTimer && !immediate)) {
      return;
    }

    if (this.settleTimer) {
      clearTimeout(this.settleTimer);
    }

    this.settleTimer = setTimeout(() => this.runScheduled(), immediate ? 0 : SETTLE_MS);
    this.settleTimer.unref?.();
  }

  /**
   * Таймер повтора уже выдержал паузу. Один обход по наступившему сроку
   * захватит и события шины, которые ещё ждали объединения.
   */
  private runScheduled() {
    if (this.settleTimer) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }

    this.tick().catch((err: unknown) => this.log?.warn?.({ err }, 'арбитр: обход не состоялся'));
  }

  /**
   * Один обход остановленных задач.
   *
   * Арбитраж последовательный и по одной задаче за обход: он занимает минуты живого
   * агента, и две параллельных попытки на одной машине спорят за исполнителя.
   */
  async tick() {
    const settings = readArbiterSettings(this.prefs);

    if (this.running || (!settings?.auto && !settings?.autoGates)) {
      return;
    }

    this.running = true;

    const priority = this.requested.values().next().value;

    if (priority) {
      this.requested.delete(priority);
    }

    try {
      if (this.hasStopped && !await this.hasStopped()) {
        return;
      }

      const tasks = await this.listTasks() || [];
      const first = priority && tasks.find((task) => String(task.task) === priority);
      const ordered = first ? [first, ...tasks.filter((task) => task !== first)] : tasks;

      this.cooldown.prune();

      for (const task of ordered) {
        const id = String(task?.task || '');

        if (!id || !automaticCandidate(task, settings)) {
          continue;
        }

        // Защита от устаревшей сводки не должна задерживать новый ход. Отказы
        // подготовки и ограничение провайдера продолжают действовать.
        const nextReview = Boolean(task.stall?.conversation?.nextAutoReview);
        const cooldown = this.cooldown.active(id, task.arbiterHead, settings.modelRef?.provider, nextReview);

        if (cooldown) {
          if (cooldown.reason) {
            this.scheduleRetry(cooldown.until);
          }

          continue;
        }

        const outcome = await this.attempt(id, task.arbiterHead);
        const retry = this.cooldown.active(id, task.arbiterHead, settings.modelRef?.provider);

        if (retry?.reason) {
          this.scheduleRetry(retry.until);
        }

        if (outcome !== 'cheap-skip') {
          // Пока шла модель, могла остановиться другая задача или закончиться следующий
          // этап этой же. В отсутствие новых записей в реестре повторяем один обход сами.
          if (this.unsubscribe) {
            this.schedule();
          }

          break;
        }
      }
    } finally {
      this.running = false;

      // Запрос во время работы модели ждёт только её завершения. Второй
      // автоматический ход параллельно с первым не запускаем.
      if (this.unsubscribe && this.requested.size) {
        this.schedule(true);
      }
    }
  }

  /**
   * Один арбитраж. Ответ собирается в заглушку reply: общий `runArbitration` писался под
   * HTTP, и подсовывать ему другой контракт значило бы держать две ветки одного пути.
   */
  async attempt(id: string, head?: string) {
    // Взятие задачи в разбор обязано быть видно. Раньше вотчер писал строку только по
    // ИСХОДУ, поэтому вопрос «он вообще просыпался?» упирался в пустой журнал: молчание
    // одинаково означало и «кандидатов не было», и «разбор идёт прямо сейчас», и
    // «арбитр отдал решение человеку». Арбитраж занимает минуты живого агента — такой
    // ход не имеет права быть невидимым.
    this.log?.info?.({ task: id }, 'арбитр: беру остановку в разбор');
    let refusal: { error?: unknown } | null = null;
    const reply: ArbitrationReply = {
      code() { return this; },
      send(body: unknown) { refusal = body as { error?: unknown } | null; return this; },
    };
    let result: Awaited<ReturnType<FactoryArbiterWatchDeps['arbitrate']>> = null;

    try {
      result = await this.arbitrate(id, reply, head);

      if (result?.completion) {
        await result.completion;
      }
    } catch (err) {
      this.log?.warn?.({ err, task: id }, 'арбитр: разбор упал');
      this.cooldown.hold(id, head, 'failed');

      return 'failed';
    }

    if (result === null) {
      const code = String((refusal as { error?: unknown } | null)?.error || 'unknown');

      this.cooldown.hold(id, head, code);
      this.log?.info?.({ task: id, code }, 'арбитр: разбор не состоялся');

      return isArbiterSetupRefusal(code) ? 'cheap-skip' : 'failed';
    }

    if (result.conversationId) {
      this.cooldown.hold(id, head);
      this.log?.info?.({ task: id }, 'арбитр: результат и состояние разбора сохранены в диалоге');

      return 'saved';
    }
    if (!result.resolved) {
      this.cooldown.hold(id, head);
      // Решение о границе задачи. Оно принадлежит человеку, и повторять его нечем.
      // Карточку разбора сохранил сам `runArbitration` (`ArbiterCardsStore`), поэтому она
      // видна в остановке задачи; до 28.08.2026 здесь она просто отбрасывалась, и
      // автоматический разбор пропадал вместе с потраченным ходом живого агента.
      this.log?.info?.({ task: id }, 'арбитр: решение о границе задачи отдано человеку');
      return 'human';
    }
    this.cooldown.delete(id);
    this.log?.info?.({ task: id, node: result.node }, 'арбитр: тупик снят, маршрут продолжен');
    return 'resolved';
  }
}
