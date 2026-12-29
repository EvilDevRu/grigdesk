import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';

import { isRecord } from '../../../../shared/lib/objects.ts';
import { MAX_STORAGE_SELECTION } from '../../../../shared/runtime/storageCleanup.ts';
import type {
  StorageLimits, StorageOperation, StorageOperationPage, StoragePageView, StorageProjectChoice,
  StorageEstimate, StorageProjectSettings, StorageProjectUsage, StorageRow, StorageRunAction, StorageSummary,
} from '../../../../shared/runtime/storageCleanup.ts';
import { t } from '../../ui.ts';
import { api, ApiError } from '../apiClient.ts';
import { reasonText } from './storageLabels.ts';

const base = '/api/system/storage';

/**
 * Состояние ограничено одной машиной, одним проектом и сроком жизни диалога.
 * Закрытие окна отменяет только запросы статуса, операция остаётся на сервере.
 */
export function useProjectStorage(projectId: string, changed: () => void) {
  const root = base + '/projects/' + encodeURIComponent(projectId);
  const controller = new AbortController();
  const options = {
    signal: controller.signal,
    timeoutMs: 15_000,
    retry: false,
  };
  const settings = shallowRef<StorageProjectSettings | null>(null);
  const usage = shallowRef<StorageProjectUsage | null>(null);
  const measuredAt = ref<number>();
  const machine = ref('');
  const operation = shallowRef<StorageOperation | null>(null);
  const rows = shallowRef<StorageRow[]>([]);
  const next = ref<number | null>(null);
  const view = ref<StoragePageView>('all');
  const pending = ref(false);
  const failure = ref('');
  const approving = ref('');
  const mode = ref<StorageProjectChoice['mode']>('safe');
  const action = ref<StorageRunAction>('remove');
  const estimate = shallowRef<StorageEstimate | null>(null);
  const picked = ref(new Map<number, StorageRow>());
  const acceptLoss = ref(false);
  const working = computed(() => operation.value?.status === 'working');
  const preview = computed(() => operation.value?.kind === 'preview' && !working.value
    && !!operation.value.expiresAt && !!operation.value.project ? operation.value : null);
  const confirming = computed(() => !!preview.value && approving.value === preview.value.id);
  const selected = computed(() => {
    const current = preview.value;
    const project = current?.project;

    if (!current || !project) {
      return {
        count: 0,
        bytes: 0,
        missing: 0,
      };
    }

    if (mode.value === 'safe') {
      return {
        count: project.copiedFiles,
        bytes: project.copiedBytes,
        missing: 0,
      };
    }

    if (mode.value === 'full') {
      return {
        count: current.candidates,
        bytes: current.bytes,
        missing: current.candidates - project.copiedFiles,
      };
    }

    const marked = [...picked.value.values()];

    if (mode.value === 'runs') {
      return {
        count: marked.length,
        bytes: estimate.value?.reclaimable ?? 0,
        missing: 0,
      };
    }

    return {
      count: marked.length,
      bytes: marked.reduce((sum, row) => sum + (row.bytes ?? 0), 0),
      missing: marked.filter((row) => !row.file?.copy).length,
    };
  });
  const risky = computed(() => mode.value === 'runs' ? action.value !== 'pin'
    : mode.value === 'full' || selected.value.missing > 0);
  const canDelete = computed(() => !pending.value && !failure.value && confirming.value
    && selected.value.count > 0 && (!risky.value || acceptLoss.value));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let interrupted = false;

  /**
   * Отдельный экран подтверждения показывает итог всех страниц. Вернувшись
   * к списку, пользователь заново подтверждает риск даже при прежнем выборе.
   */
  function reviewSelection(show: boolean) {
    const id = preview.value?.id;

    estimate.value = null;
    approving.value = '';
    acceptLoss.value = false;

    if (!show || !id) {
      return;
    }

    if (mode.value !== 'runs') {
      approving.value = id;

      return;
    }

    return request(async () => {
      estimate.value = await api.post(root + '/estimate', {
        previewId: id,
        mode: 'runs',
        runIds: [...picked.value.keys()],
        action: action.value,
      }, options) as StorageEstimate;
      approving.value = id;
    });
  }

  /**
   * Нельзя подтверждать единственные экземпляры согласием, выданным для
   * другого списка. Переключение страницы сохраняет выбор по серверным ID.
   */
  function toggle(row: StorageRow, checked: boolean) {
    const id = mode.value === 'selective' ? row.file?.id
      : mode.value === 'runs' && row.run?.actions.includes(action.value) ? row.run.id : null;

    if (!id || pending.value || checked && picked.value.size >= MAX_STORAGE_SELECTION) {
      return;
    }

    if (checked) {
      picked.value.set(id, row);
    } else {
      picked.value.delete(id);
    }

    reviewSelection(false);
  }

  function choose(value: StorageProjectChoice['mode']) {
    mode.value = value;
    reviewSelection(false);
  }

  /**
   * Для другой операции нужен новый список. Выбор временных файлов
   * не может стать согласием на удаление целого запуска или снятие защиты.
   */
  function chooseAction(value: StorageRunAction) {
    if (value !== action.value && !pending.value) {
      picked.value.clear();
      action.value = value;
      reviewSelection(false);
    }
  }

  /**
   * Приложение переводит машинный код отказа. Недоверенная строка из
   * тела ошибки не превращается в разметку и не подменяет название файла.
   */
  function fail(error: unknown) {
    if (controller.signal.aborted) {
      return;
    }

    const data = error instanceof ApiError ? error.data : null;

    failure.value = isRecord(data) && typeof data.error === 'string'
      ? reasonText(data.error) : t('core.storageRequestFailed');
  }

  /**
   * Короткие изменения формы и переходы по списку сериализованы. Долгий
   * обход не удерживает запрос и отслеживается отдельно от отправки команды.
   */
  async function request(action: () => Promise<void>) {
    if (pending.value || controller.signal.aborted) {
      return;
    }

    pending.value = true;
    failure.value = '';

    try {
      await action();
    } catch (error) {
      fail(error);
    } finally {
      pending.value = false;
    }
  }

  /**
   * Просмотр фильтрует весь серверный снимок, а не только уже загруженные
   * строки. Выбор в одной группе остаётся действительным при открытии другой.
   */
  async function page(id: string, filter: StoragePageView, offset: number) {
    const query = '?offset=' + offset + '&view=' + filter;
    const data = await api.get(base + '/operations/' + id + query, options) as StorageOperationPage;

    if (controller.signal.aborted) {
      return;
    }

    const { operation: current } = data;

    if (current.id !== id || !!current.interrupted !== interrupted
      || current.project && current.project.id !== projectId
      || current.status !== 'working' && !current.project && current.status !== 'error') {
      throw new ApiError(t('core.storeUnknownProject'), 404, null);
    }

    view.value = filter;
    operation.value = data.operation;
    next.value = data.next;
    rows.value = offset ? [...rows.value, ...data.rows] : data.rows;

    if (data.operation.kind === 'preview' && data.operation.project) {
      usage.value = data.operation.project;
      measuredAt.value = data.operation.freeBefore?.measuredAt;

      if (data.operation.project.grouped && mode.value !== 'runs') {
        action.value = 'remove';
        choose('runs');
      } else if (data.operation.project.compared === false && mode.value === 'safe') {
        choose('selective');
      }
    }
  }

  /**
   * Удаление никогда не повторяется при сетевом сбое. Продолжаем наблюдать
   * только уже выданный идентификатор, в том числе после восстановления окна.
   */
  async function track(id: string) {
    try {
      await page(id, 'all', 0);

      if (controller.signal.aborted) {
        return;
      }

      failure.value = '';

      if (!working.value) {
        if (operation.value?.kind === 'cleanup') {
          const completedAt = operation.value.freeAfter?.measuredAt;

          if (!measuredAt.value || !completedAt || completedAt >= measuredAt.value) {
            usage.value = operation.value.remaining ?? null;
            measuredAt.value = completedAt;
          }

          changed();
        }

        try {
          settings.value = await api.get(root, options) as StorageProjectSettings;
        } catch (error) {
          fail(error);
        }

        return;
      }
    } catch (error) {
      fail(error);

      if (error instanceof ApiError && error.status === 404) {
        failure.value = t('core.storageReason_stale-preview');
        operation.value = null;
        rows.value = [];

        return;
      }
    }

    if (!controller.signal.aborted) {
      timer = setTimeout(() => void track(id), 1000);
    }
  }

  /**
   * Возвращаемся к последнему результату только этого проекта. Готовый
   * предпросмотр доступен лишь в той сессии, которая его запросила.
   */
  function open() {
    return request(async () => {
      clearTimeout(timer);
      picked.value.clear();
      choose('safe');
      operation.value = null;
      rows.value = [];
      next.value = null;

      const [config, summary] = await Promise.all([
        api.get(root, options) as Promise<StorageProjectSettings>,
        api.get(base, options) as Promise<StorageSummary>,
      ]);

      settings.value = config;
      machine.value = summary.machine;
      usage.value = summary.inventory?.stale ? null
        : summary.inventory?.projects?.find((item) => item.id === projectId) ?? null;
      measuredAt.value = usage.value ? summary.inventory?.measuredAt : undefined;

      const current = [summary.active, summary.projectPreview, summary.latestCleanup]
        .find((item) => item?.project?.id === projectId);

      if (current) {
        interrupted = !!current.interrupted;
        await track(current.id);
      }
    });
  }

  /**
   * Новый снимок всегда начинается с безопасного режима. Серверный номер
   * предыдущего выбора не переносится даже при совпадении имён и размеров.
   */
  function start(action: 'previews' | 'cleanups', body: object) {
    return request(async () => {
      clearTimeout(timer);

      const result = await api.post(root + '/' + action, body, options) as { operationId: string };

      interrupted = action === 'previews' ? 'interrupted' in body && body.interrupted === true
        : !!preview.value?.interrupted;
      operation.value = null;
      rows.value = [];
      next.value = null;
      picked.value.clear();
      choose('safe');
      await track(result.operationId);
    });
  }

  /**
   * В запросе нет путей. Всю область задают ID проекта и предпросмотра,
   * номера строк передаются только для выбранных файлов или папок одного снимка.
   */
  function confirm() {
    if (!canDelete.value) {
      return;
    }

    return start('cleanups', {
      previewId: preview.value!.id,
      mode: mode.value,
      ...(mode.value === 'runs' ? { runIds: [...picked.value.keys()], action: action.value } : {}),
      ...(mode.value === 'selective' ? { fileIds: [...picked.value.keys()] } : {}),
      ...(risky.value ? { acceptLoss: true } : {}),
    });
  }

  const save = (limits: StorageLimits) => request(async () => {
    settings.value = await api.post(root + '/limits', limits, options) as StorageProjectSettings;
  });
  const load = (filter: StoragePageView, offset = 0) => request(() =>
    page(operation.value!.id, filter, offset));

  onMounted(open);
  onBeforeUnmount(() => {
    controller.abort();
    clearTimeout(timer);
  });

  return {
    settings,
    machine,
    usage,
    measuredAt,
    operation,
    rows,
    next,
    view,
    pending,
    failure,
    preview,
    working,
    mode,
    action,
    estimate,
    chooseAction,
    picked,
    selected,
    risky,
    confirming,
    reviewSelection,
    acceptLoss,
    canDelete,
    toggle,
    choose,
    open,
    load,
    scan: () => start('previews', {}),
    quickScan: () => start('previews', { compare: false }),
    runScan: () => start('previews', { grouped: true }),
    interruptedScan: () => start('previews', { grouped: true, interrupted: true }),
    confirm,
    save,
  };
}
