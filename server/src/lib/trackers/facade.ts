import { trackerAccountScope } from './accountScope.ts';
import { normalizeTrackerError, TrackerError } from './contract.ts';
import type { TaskData, TaskTracker, TrackerIdentity, TrackerReadOptions } from './contract.ts';
import type { ChecklistItemInput, ChecklistItemUpdate } from './contract.ts';
import { NO_TRACKER_CAPABILITIES } from '../../../../shared/trackers/contracts.ts';
import type { TrackerRegistry } from './registry.ts';
import type { TrackerSettingsStore } from './settingsStore.ts';
import type { TrackerCapabilities } from '../../../../shared/trackers/contracts.ts';
import { TrackerDashboardReads } from './dashboardReads.ts';

export interface TrackerContext {
  trackerId: string | null;
  revision: number;
  dataRevision?: number;
}

export class TrackerFacade {
  private readonly registry: TrackerRegistry;
  private readonly selection: TrackerSettingsStore;
  private readonly driverId?: string;
  private readonly onChanged?: () => void | Promise<void>;
  private readonly dashboardReads: TrackerDashboardReads;

  constructor(options: {
    registry: TrackerRegistry;
    selection: TrackerSettingsStore;
    driverId?: string;
    onChanged?: () => void | Promise<void>;
    dashboardReads?: TrackerDashboardReads;
  }) {
    this.registry = options.registry;
    this.selection = options.selection;
    this.driverId = options.driverId;
    this.onChanged = options.onChanged;
    this.dashboardReads = options.dashboardReads ?? new TrackerDashboardReads();
  }

  forDriver(id: string): TrackerFacade {
    return new TrackerFacade({
      registry: this.registry,
      selection: this.selection,
      driverId: id,
      onChanged: this.onChanged,
      dashboardReads: this.dashboardReads,
    });
  }

  /**
   * Адресный фасад никогда не заменяет неизвестную или отключённую цель дефолтом.
   * Причина отказа указывает человеку именно запрошенный драйвер.
   */
  private targetId(): string | null {
    const selected = this.selection.read();
    const id = this.driverId ?? selected.default;

    if (this.driverId) {
      const entry = this.registry.descriptors().find((entry) => entry.id === id);

      if (!entry) {
        throw new TrackerError('tracker_not_found', `Неизвестный драйвер ${id}`, 404);
      }

      if (!selected.drivers.includes(this.driverId)) {
        throw new TrackerError('tracker_disabled', `Драйвер ${entry.name} (${id}) отключён`, 409);
      }
    }

    return id;
  }

  /**
   * Адресное поколение принадлежит драйверу, прежнее — общему выбору.
   * Изменение дефолта не инвалидирует уже подготовленную адресную операцию.
   */
  captureContext(): TrackerContext {
    const trackerId = this.targetId();
    const context = trackerId ? this.registry.context(trackerId) : undefined;

    return {
      trackerId,
      revision: this.driverId ? context!.generation : this.selection.read().revision,
      ...(this.driverId ? { dataRevision: context!.dataRevision } : {}),
    };
  }

  /**
   * Прямой вход карточки подтверждает полный источник без загрузки общей доски.
   * Проверка после identity не принимает ответ прежнего владельца.
   */
  async context() {
    const context = this.captureContext();
    const identity = await this.accountIdentity();

    this.assertContext(context);

    return {
      source: `${context.trackerId}@${trackerAccountScope(identity)}`,
      generation: context.revision,
      capabilities: this.capabilities(),
    };
  }

  /**
   * Проверяет поколение непосредственно перед допуском эффекта.
   * Старые клиенты без заголовка используют текущий выбор, как прежний HTTP и CLI.
   */
  assertContext(context: TrackerContext | number): void {
    const current = this.captureContext();
    const valid = typeof context === 'number' ? context === current.revision
      : context.revision === current.revision && context.trackerId === current.trackerId;

    if (!valid) {
      throw new TrackerError('tracker_context_changed', 'Подключение трекера изменилось', 409);
    }
  }

  capabilities(): TrackerCapabilities | undefined {
    const id = this.targetId();

    return this.registry.descriptors().find((entry) => entry.id === id)?.capabilities;
  }

  isConfigured(): boolean {
    const id = this.targetId();

    return !!id && this.registry.activeIds.includes(id)
      && !!this.registry.descriptors().find((entry) => entry.id === id)?.configured;
  }

  hasSelection(): boolean {
    return this.selection.read().drivers.length > 0;
  }

  invalidate(): void {
    this.selection.write(this.selection.read());
  }

  /**
   * Выбор фиксируется до ожидания, а реестр фиксирует экземпляр при допуске.
   * Неподдерживаемый метод отклоняется до вызова драйвера и сетевых эффектов.
   * Внешний пакет имеет свой класс ошибки, поэтому она нормализуется по форме
   * контракта 1: код и HTTP-статус пакета сохраняются для всех маршрутов ядра.
   */
  private invoke<T>(
    operation: (tracker: TaskTracker) => Promise<T>,
    capability?: keyof TrackerCapabilities,
    method?: keyof TaskTracker,
    externalId = this.targetId(),
  ): Promise<T> {
    if (!externalId) {
      return Promise.reject(new TrackerError('tracker_unavailable', 'Внешний трекер не настроен'));
    }

    return this.registry.call(externalId, async (tracker) => {
      if (capability && !tracker.capabilities[capability]) {
        const code = capability === 'delete' ? 'unsupported' : `${capability}_unsupported`;

        throw new TrackerError(code, 'Действие не поддерживается трекером');
      }

      if (method && typeof tracker[method] !== 'function') {
        throw new TrackerError(`${capability}_unsupported`, 'Драйвер не поддерживает это действие');
      }

      try {
        return await operation(tracker);
      } catch (error) {
        throw normalizeTrackerError(error);
      }
    });
  }

  /**
   * Проверяет вложения до разрешения имён кадров и загрузки файлов.
   * Отсутствие media-плагина не превращает неподдерживаемое вложение в успешную потерю данных.
   */
  assertAttachments(input: TaskData): void {
    if (this.capabilities()?.attachments) {
      return;
    }

    if (['images', 'frames', 'clips'].some((key) => Array.isArray(input[key]) && input[key].length)) {
      throw new TrackerError('attachments_unsupported', 'Вложения не поддерживаются трекером');
    }
  }

  /**
   * Идентичность внешнего пакета нормализуется до строкового пользовательского id.
   * Пакеты прежней версии с числовым id сохраняют тот же личный scope.
   */
  accountIdentity(options: TrackerReadOptions = {}): Promise<TrackerIdentity | null> {
    return this.invoke(async (tracker) => {
      const identity = await tracker.accountIdentity(options);

      return identity ? { ...identity, userId: String(identity.userId) } : null;
    });
  }

  testAuth() {
    return this.invoke((tracker) => tracker.testAuth());
  }

  /**
   * Старые поля разворачиваются аддитивно, widgets и возможности принадлежат драйверу.
   * Legacy API остаётся адресом внешнего трекера, собственная группа читается отдельно.
   */
  async getDashboard(
    options: TrackerReadOptions & { background?: boolean } = {},
  ): Promise<Record<string, unknown>> {
    const context = this.captureContext();
    const id = context.trackerId;
    const generation = id ? this.registry.context(id).generation : null;

    try {
      const read = (signal?: AbortSignal) => this.invoke(async (tracker) => {
        signal?.throwIfAborted();

        const snapshot = await tracker.getDashboard({ signal });
        let source: string | undefined;

        try {
          const identity = await tracker.accountIdentity({ signal });

          source = `${tracker.id}@${trackerAccountScope(identity)}`;
        } catch {
          // Снимок доступен без identity, но источник для адресных операций неизвестен.
        }

        const roles = Object.fromEntries(['tasks', 'toReview', 'created', 'accomplice', 'auditor']
          .filter((key) => Array.isArray(snapshot[key]))
          .map((key) => [key, (snapshot[key] as TaskData[]).map(({ source: _source, ...task }) => ({
            ...task,
            ...(source ? { source } : {}),
          }))]));

        return {
          ...snapshot.compatibility,
          ...snapshot,
          ...roles,
          source,
          trackerId: tracker.id,
          capabilities: { ...NO_TRACKER_CAPABILITIES, ...tracker.capabilities },
          widgets: snapshot.widgets,
        };
      }, undefined, undefined, id);

      const result = id && options.background
        ? await this.dashboardReads.read(`${id}:${generation}`, options.signal, read)
        : await read(options.signal);

      options.signal?.throwIfAborted();
      this.assertContext(context);

      if (id && generation !== this.registry.context(id).generation) {
        throw new TrackerError('tracker_context_changed', 'Подключение трекера изменилось', 409);
      }

      if (id && this.registry.reportHealth(id)) {
        await this.onChanged?.();
      }

      return { ...result, generation: context.revision };
    } catch (error) {
      const stale = error instanceof TrackerError && error.code === 'tracker_context_changed';

      if (!stale && !options.signal?.aborted && id && generation === this.registry.context(id).generation
        && this.registry.reportHealth(id, 'Драйвер временно недоступен')) {
        await this.onChanged?.();
      }

      throw error;
    }
  }

  taskDetail(id: unknown, options: TrackerReadOptions = {}): Promise<unknown> {
    return this.invoke((tracker) => tracker.taskDetail(String(id), options));
  }

  taskPageData(id: unknown, options: TrackerReadOptions = {}): Promise<unknown> {
    return this.invoke((tracker) => tracker.taskPageData
      ? tracker.taskPageData(String(id), options) : Promise.resolve({ comments: [], attachments: [] }));
  }

  createTask(input: TaskData): Promise<unknown> {
    this.assertAttachments({ ...input });

    return this.invoke((tracker) => tracker.createTask!({ ...input }), 'create');
  }

  updateTask(id: unknown, input: unknown): Promise<unknown> {
    return this.invoke((tracker) => tracker.updateTask!(String(id), input), 'editing');
  }

  addComment(id: unknown, text: unknown): Promise<unknown> {
    return this.invoke((tracker) => tracker.addComment!(String(id), text), 'comments');
  }

  timer(action: unknown, id: unknown): Promise<unknown> {
    return this.invoke((tracker) => tracker.timer!(String(action), String(id)), 'timer');
  }

  completeTask(id: unknown): Promise<unknown> {
    return this.invoke((tracker) => tracker.completeTask!(String(id)), 'complete');
  }

  deleteTask(id: string): Promise<{ ok: boolean }> {
    return this.invoke((tracker) => tracker.deleteTask!(id), 'delete');
  }

  renewTask(id: unknown): Promise<unknown> {
    return this.invoke((tracker) => tracker.renewTask!(String(id)), 'renew', 'renewTask');
  }

  addChecklistItem(id: string, input: ChecklistItemInput): Promise<unknown> {
    return this.invoke((tracker) => tracker.addChecklistItem!(id, input), 'checklist', 'addChecklistItem');
  }

  updateChecklistItem(id: string, itemId: string, input: ChecklistItemUpdate): Promise<unknown> {
    return this.invoke((tracker) => tracker.updateChecklistItem!(id, itemId, input),
      'checklist', 'updateChecklistItem');
  }

  deleteChecklistItem(id: string, itemId: string): Promise<unknown> {
    return this.invoke((tracker) => tracker.deleteChecklistItem!(id, itemId),
      'checklist', 'deleteChecklistItem');
  }

  updateTaskTags(id: string, tags: string[]): Promise<unknown> {
    return this.invoke((tracker) => tracker.updateTaskTags!(id, tags), 'tags', 'updateTaskTags');
  }

  approveTask(id: string): Promise<unknown> {
    return this.invoke((tracker) => tracker.approveTask!(id), 'review', 'approveTask');
  }

  disapproveTask(id: string): Promise<unknown> {
    return this.invoke((tracker) => tracker.disapproveTask!(id), 'review', 'disapproveTask');
  }

  findUsers(query: unknown, options: TrackerReadOptions = {}): Promise<unknown> {
    return this.invoke((tracker) => tracker.findUsers!(String(query), options), 'users');
  }

  listGroups(options: TrackerReadOptions = {}): Promise<unknown> {
    return this.invoke((tracker) => tracker.listGroups!(options), 'projects');
  }

  sourceUrl(id: string): Promise<string> {
    return this.invoke(async (tracker) => tracker.sourceUrl(id));
  }

  /**
   * Недоступный выбранный драйвер не доказывает отсутствие внешнего номера.
   * Own получает unknown и сохраняет прежний отказ безопасной выдачи номера.
   */
  async probeTaskNumber(id: string) {
    const ids = this.driverId ? [this.driverId] : this.selection.read().drivers;
    const results = await Promise.all(ids.map(async (driverId) => {
      try {
        return await this.forDriver(driverId).invoke((tracker) => tracker.probeTaskNumber(id));
      } catch {
        return 'unknown' as const;
      }
    }));

    return results.includes('exists') ? 'exists' : results.includes('unknown') ? 'unknown' : 'absent';
  }
}
