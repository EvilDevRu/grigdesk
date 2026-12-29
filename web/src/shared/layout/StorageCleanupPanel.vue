<template>
  <section class="storage-panel" tabindex="-1" data-storage-panel>
    <UiLoadingState v-if="loading && !summary" :label="t('core.loading')" variant="rows" />
    <UiInlineMessage v-if="failure" tone="danger">{{ failure }}</UiInlineMessage>
    <UiButton v-if="failure && !summary" @click="open">{{ t('core.storageRetry') }}</UiButton>

    <template v-if="summary">
      <div class="storage-location">
        <strong>{{ summary.machine }}</strong>
        <div>{{ t('core.storageDataPath') }} <code>{{ summary.dataHome }}</code></div>
        <div>{{ t('core.storageArtifactPath') }} <code>{{ summary.artifacts }}</code></div>
        <div v-if="summary.maintenance" class="storage-muted" data-maintenance>
          {{ t('core.storeMaintenance', {
            time: time(summary.maintenance.at),
            count: number(summary.maintenance.cleaned),
            size: size(summary.maintenance.removedBytes),
          }) }}
          {{ t('core.storageIssues', {
            skipped: number(summary.maintenance.skipped),
            errors: number(summary.maintenance.errors),
          }) }}
          <div v-if="summary.maintenance.pressure">
            {{ t('core.storePressure', {
              before: size(summary.maintenance.eligibleBytes),
              after: size(summary.maintenance.remainingBytes),
            }) }}
          </div>
          <UiInlineMessage v-if="summary.maintenance.shortfall" tone="warning">
            {{ t('core.storeShortfall') }}
          </UiInlineMessage>
        </div>
        <div v-if="summary.inventory?.dataDisk && !summary.inventory.stale" class="storage-muted">
          {{ t('core.storageDataFree', { size: size(summary.inventory.dataDisk.freeBytes) }) }}
        </div>
        <div v-if="summary.inventory?.separateArtifactsDisk && summary.inventory.artifactsDisk
                   && !summary.inventory.stale" class="storage-muted">
          {{ t('core.storageArtifactsFree', { size: size(summary.inventory.artifactsDisk.freeBytes) }) }}
        </div>
      </div>

      <div v-if="!showConfirm" class="storage-usage">
        <div class="storage-line">
          <h3>{{ t('core.storageUsage') }}</h3>
          <UiButton size="compact" :disabled="pending || isWorking" @click="inventory">
            {{ t('core.storageRecalculate') }}
          </UiButton>
        </div>
        <p v-if="summary.inventory" class="storage-muted">
          {{ t('core.storageMeasured', { time: time(summary.inventory.measuredAt) }) }}
          <span v-if="summary.inventory.stale"> · {{ t('core.storageStale') }}</span>
        </p>
        <dl v-if="summary.inventory" class="storage-areas">
          <div v-for="area in summary.inventory.areas" :key="area.kind">
            <dt>{{ areaLabels[area.kind] }}</dt>
            <dd>{{ size(area.bytes) }} <small v-if="area.partial">{{ t('core.storageIncomplete') }}</small></dd>
          </div>
        </dl>
        <template v-if="summary.inventory?.projects?.length && openStorage">
          <h3>{{ t('core.storeProjectUsage') }}</h3>
          <div class="storage-projects">
            <div v-for="project in visibleProjects" :key="project.id" class="storage-project">
              <span v-if="project.unregistered" class="storage-muted">
                {{ t('core.storeRemovedProject', { id: project.id }) }}
              </span>
              <UiButton v-else variant="text" size="compact" :disabled="pending || isWorking" wrap
                        @click="openStorage(project.id, open)">
                {{ project.title || project.id }}
              </UiButton>
              <span class="storage-scale" aria-hidden="true">
                <span :style="{ width: proportion(project.bytes) }" />
              </span>
              <strong>{{ size(project.bytes) }}</strong>
            </div>
          </div>
          <UiButton v-if="summary.inventory.projects.length > 5" size="compact" variant="ghost"
                    :pressed="allProjects" @click="allProjects = !allProjects">
            {{ allProjects ? t('core.storeCollapse') : t('core.storeAllProjects') }}
          </UiButton>
        </template>
      </div>

      <div v-if="operation && (operation.kind !== 'inventory' || isWorking || operation.status === 'error')"
           class="storage-operation" role="status" aria-live="polite">
        <h3>{{ operationLabels[operation.kind] }}</h3>
        <p v-if="isWorking">
          {{ t('core.storageProgress', { count: number(operation.processed) }) }}
          <code v-if="operation.current">{{ operation.current }}</code>
        </p>
        <template v-else-if="operation.project && operation.kind === 'preview'">
          <UiButton v-if="openStorage" @click="openStorage(operation.project.id, open)">
            {{ t('core.storeOpenReview', { project: operation.project.title }) }}
          </UiButton>
        </template>
        <template v-else-if="operation.kind !== 'inventory'">
          <p v-if="showConfirm && operation.candidates">
            {{ isPinOnlyPreview
              ? t('core.storagePinEstimate', { count: number(operation.candidates) })
              : t('core.storageEstimate', { count: number(operation.candidates), size: size(operation.bytes) }) }}
          </p>
          <p v-else-if="showConfirm">{{ t('core.storageEmpty') }}</p>
          <p v-else>
            {{ statusLabels[operation.status] }}
            {{ storageResult(operation) }}
          </p>
          <p v-if="operation.images">
            {{ t('core.storageImages', { count: number(operation.images) }) }}
          </p>
          <p v-if="operation.skipped || operation.errors">
            {{ t('core.storageIssues', { skipped: number(operation.skipped), errors: number(operation.errors) }) }}
          </p>
          <p v-if="operation.freeAfter">
            {{ t('core.storageArtifactsFree', { size: size(operation.freeAfter.freeBytes) }) }}
            <small>{{ time(operation.freeAfter.measuredAt) }}</small>
          </p>
          <p v-else-if="operation.kind === 'cleanup'">{{ t('core.storageFreeUnavailable') }}</p>
          <UiInlineMessage v-if="showConfirm && operation.candidates && !isPinOnlyPreview" tone="warning">
            {{ t('core.storageWarning') }}
          </UiInlineMessage>
        </template>
        <p v-else-if="operation.status === 'error'">{{ t('core.storageStatus_error') }}</p>
      </div>

      <template v-if="operation && !isWorking && operation.kind !== 'inventory'
                      && !(operation.project && operation.kind === 'preview')">
        <ul v-if="visibleRows.length" class="storage-rows">
          <li v-for="(row, index) in visibleRows" :key="`${row.path}/${index}`">
            <code>{{ row.path || '—' }}</code>
            <span>{{ rowText(row) }}</span>
            <span>{{ size(row.bytes) }}</span>
          </li>
        </ul>
        <UiButton v-if="otherRows.length" size="compact" variant="ghost" :pressed="showSkipped"
                  @click="showSkipped = !showSkipped">
          {{ showSkipped ? t('core.storageHideSkipped') : t('core.storageShowSkipped') }}
        </UiButton>
        <UiButton v-if="next !== null" size="compact" :disabled="pending" @click="more">
          {{ t('core.storageMore') }}
        </UiButton>
      </template>

      <div v-if="!showConfirm && !isWorking" class="storage-options">
        <div>
          <UiCheckbox v-model="runs">{{ t('core.storageRuns') }}</UiCheckbox>
          <div v-if="runs" class="storage-filter">
            <label v-if="!allRuns">
              {{ t('core.storageDays') }}
              <UiNumberInput v-model="runDays" :min="1" :max="3650" />
            </label>
            <UiCheckbox v-model="allRuns">{{ t('core.storageAllRuns') }}</UiCheckbox>
          </div>
        </div>
        <div>
          <UiCheckbox v-model="caches">{{ t('core.storageCaches') }}</UiCheckbox>
          <div v-if="caches" class="storage-filter">
            <label>
              {{ t('core.storageDays') }}
              <UiNumberInput v-model="cacheDays" :min="1" :max="3650" />
            </label>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';

import { number, reasonText, size, storageResult, storageRowResult, time } from './storageLabels.ts';
import { projectStorageAction } from './projectStorageAction.ts';
import type {
  StorageOperation, StorageOperationPage, StorageRow, StorageSelection, StorageSummary,
} from '../../../../shared/runtime/storageCleanup.ts';
import { isRecord } from '../../../../shared/lib/objects.ts';
import {
  t, UiButton, UiCheckbox, UiInlineMessage, UiLoadingState, UiNumberInput,
} from '../../ui.ts';
import { api, ApiError } from '../apiClient.ts';

const apiRoot = '/api/system/storage';
const request = new AbortController();
const requestOptions = {
  signal: request.signal,
  timeoutMs: 8000,
  retry: false,
};
const summary = shallowRef<StorageSummary | null>(null);
const openStorage = inject(projectStorageAction, null);
const allProjects = ref(false);
const visibleProjects = computed(() => {
  const projects = summary.value?.inventory?.projects ?? [];

  return allProjects.value ? projects : projects.slice(0, 5);
});
const proportion = (bytes: number) => 100 * bytes / Math.max(visibleProjects.value[0]?.bytes ?? 0, 1) + '%';
const operation = shallowRef<StorageOperation | null>(null);
const rows = shallowRef<StorageRow[]>([]);
const next = ref<number | null>(null);
const showSkipped = ref(false);
const loading = ref(false);
const pending = ref(false);
const failure = ref('');
const runs = ref(false);
const caches = ref(false);
const allRuns = ref(false);
const runDays = ref<number | null | ''>(14);
const cacheDays = ref<number | null | ''>(7);
let timer: ReturnType<typeof setTimeout> | undefined;

const isWorking = computed(() => operation.value?.status === 'working');
const showConfirm = computed(() => operation.value?.kind === 'preview' && !operation.value.project);
const isPinOnlyPreview = computed(() => showConfirm.value && !!operation.value?.pins
  && operation.value.pins === operation.value.candidates);
const otherRows = computed(() => rows.value.filter((row) =>
  row.status === 'error' || row.status === 'skipped'));
const visibleRows = computed(() => showSkipped.value ? rows.value : rows.value.filter((row) =>
  row.status === 'candidate' || row.status === 'deleted' || row.status === 'pinned'
  || row.status === 'unpinned'));
const canPreview = computed(() => !!summary.value && !isWorking.value && !pending.value
  && (runs.value || caches.value) && (!runs.value || allRuns.value || validDays(runDays.value))
  && (!caches.value || validDays(cacheDays.value)));
const canConfirm = computed(() => showConfirm.value && !pending.value && !isWorking.value
  && !!operation.value?.expiresAt && !!operation.value.candidates);
const areaLabels = computed(() => ({
  artifacts: t('core.storageArea_artifacts'),
  factory: t('core.storageArea_factory'),
  runtimes: t('core.storageArea_runtimes'),
  speech: t('core.storageArea_speech'),
}));
const operationLabels = computed(() => ({
  inventory: t('core.storageOperation_inventory'),
  preview: t('core.storageOperation_preview'),
  cleanup: t('core.storageOperation_cleanup'),
}));
const statusLabels = computed(() => ({
  working: '',
  done: t('core.storageStatus_done'),
  partial: t('core.storageStatus_partial'),
  error: t('core.storageStatus_error'),
  interrupted: t('core.storageStatus_interrupted'),
}));
/**
 * Поле допускает только целые сутки в границах серверной схемы. Пустое поле
 * сохраняется при редактировании и временно закрывает запуск предпросмотра.
 */
function validDays(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 3650;
}

/**
 * Действие и причина отображаются из фиксированных кодов. Путь приходит
 * отдельной строкой и выводится как текст.
 */
function rowText(row: StorageRow) {
  if (row.reason) {
    return reasonText(row.reason);
  }

  if (row.status !== 'candidate') {
    return storageRowResult(row, operation.value);
  }

  if (row.pinOnly) {
    return t('core.storageRowPin');
  }

  return row.retain ? t('core.storageRowRetain') : t('core.storageRowRemove');
}

/**
 * Действия на старой машине завершаются вместе с её страницей. Поздний отказ
 * оборванного запроса не заменяет содержимое следующего открытия.
 */
function failed(error: unknown) {
  if (request.signal.aborted) {
    return;
  }

  const data = error instanceof ApiError ? error.data : null;
  const code = isRecord(data) && typeof data.error === 'string' ? data.error : '';

  failure.value = ['busy', 'stale-preview', 'changed', 'unsafe-root'].includes(code)
    ? reasonText(code) : t('core.storageRequestFailed');
}

/**
 * Страница запускает первый замер или присоединяется к текущей операции.
 * После переподключения отображает сохранённый на сервере результат.
 */
async function open() {
  loading.value = true;
  failure.value = '';

  try {
    summary.value = await api.get(apiRoot, requestOptions) as StorageSummary;

    if (summary.value.active) {
      await track(summary.value.active.id);
    } else if (summary.value.latestCleanup) {
      await track(summary.value.latestCleanup.id);
    } else if (!summary.value.inventory) {
      await inventory();
    }
  } catch (error) {
    failed(error);
  } finally {
    loading.value = false;
  }
}

/**
 * Следующий запрос ставится после ответа текущего. Опрос восстанавливается
 * после сетевого обрыва, пока экран открыт и пользователь видит операцию.
 */
async function track(id: string) {
  try {
    const result = await getPage(id, 0);

    if (request.signal.aborted) {
      return;
    }

    operation.value = result.operation;
    rows.value = result.rows;
    next.value = result.next;
    failure.value = '';

    if (result.operation.kind !== 'preview' && result.operation.status !== 'working') {
      summary.value = await api.get(apiRoot, requestOptions) as StorageSummary;
    }
  } catch (error) {
    failed(error);

    if (error instanceof ApiError && error.status === 404) {
      operation.value = null;

      return;
    }
  }

  if (!request.signal.aborted && (isWorking.value || !!failure.value)) {
    timer = setTimeout(() => void track(id), 1000);
  }
}

const getPage = (id: string, offset: number) =>
  api.get(`${apiRoot}/operations/${id}?offset=${offset}`, requestOptions) as Promise<StorageOperationPage>;

/**
 * Дополнительные строки загружаются порциями после готовности отчёта. Первые
 * строки остаются видимыми при добавлении следующей порции.
 */
async function more() {
  if (!operation.value || next.value === null || pending.value) {
    return;
  }

  pending.value = true;

  try {
    const result = await getPage(operation.value.id, next.value);

    rows.value = [...rows.value, ...result.rows];
    next.value = result.next;
  } catch (error) {
    failed(error);
  } finally {
    pending.value = false;
  }
}

/**
 * Все серверные действия используют один локальный допуск от двойного клика.
 * После приёма запроса статус читается по выданному сервером идентификатору.
 */
async function start(stage: string, body: object) {
  if (pending.value || isWorking.value) {
    return;
  }

  pending.value = true;
  failure.value = '';
  showSkipped.value = false;

  try {
    const response = await api.post(`${apiRoot}/${stage}`, body, requestOptions) as { operationId: string };

    await track(response.operationId);
  } catch (error) {
    failed(error);
  } finally {
    pending.value = false;
  }
}

const inventory = () => start('inventory', {});

/**
 * Выбор режимов кодируется параметрами возраста. null относится только
 * к завершённым запускам и означает снятие возрастного порога.
 */
function preview() {
  const selection: StorageSelection = {};

  if (runs.value) {
    selection.runDays = allRuns.value ? null : Number(runDays.value);
  }

  if (caches.value) {
    selection.cacheDays = Number(cacheDays.value);
  }

  return start('previews', selection);
}

const confirm = () => canConfirm.value && start('cleanups', { previewId: operation.value?.id });

/**
 * Смена фильтров снимает показанный предпросмотр и его локальную возможность
 * подтверждения. Следующий показ запрашивается отдельным действием.
 */
function clearPreview() {
  operation.value = null;
  rows.value = [];
  failure.value = '';
  next.value = null;
}

onMounted(() => void open());
onBeforeUnmount(() => {
  request.abort();
  clearTimeout(timer);
});

defineExpose({
  canPreview,
  canConfirm,
  showConfirm,
  isPinOnlyPreview,
  isWorking,
  preview,
  confirm,
  clearPreview,
});
</script>

<style scoped>
.storage-panel {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  padding: 20px 24px;
  display: grid;
  align-content: start;
  gap: 16px;
  text-align: start;
}

.storage-panel h3, .storage-panel p, .storage-panel dl, .storage-areas dd {
  margin: 0;
}

.storage-location, .storage-usage, .storage-options, .storage-operation {
  display: grid;
  gap: 8px;
}

.storage-panel code {
  overflow-wrap: anywhere;
}

.storage-muted, .storage-panel small {
  color: var(--ink-mid);
}

.storage-line, .storage-areas > div, .storage-filter {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.storage-areas {
  padding: 8px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
}

.storage-areas > div {
  padding: 4px 0;
}

.storage-projects {
  display: grid;
  gap: 6px;
}

.storage-project {
  display: grid;
  grid-template-columns: minmax(0, 32%) minmax(0, 1fr) auto;
  gap: 12px;
  align-items: center;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.storage-scale, .storage-scale > span {
  display: block;
  height: 7px;
  border-radius: var(--radius-pill);
  background: var(--surface-2);
}

.storage-scale > span {
  background: var(--accent);
}

.storage-filter {
  justify-content: flex-start;
  padding: 6px 0 6px 22px;
}

.storage-filter input {
  width: 6em;
}

.storage-rows {
  list-style: none;
  margin: 0;
  padding: 0;
}

.storage-rows li {
  display: grid;
  grid-template-columns: minmax(10ch, 1fr) minmax(8ch, 0.6fr) auto;
  align-items: baseline;
  gap: 8px;
  padding: 8px 0;
  border-bottom: 1px solid var(--line);
}

@media (max-width: 600px) {
  .storage-panel {
    padding: 12px;
  }

  .storage-rows li {
    grid-template-columns: 1fr auto;
  }

  .storage-rows code {
    grid-column: span 2;
  }
}
</style>
