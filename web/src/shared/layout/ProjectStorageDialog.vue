<template>
  <UiDialog :open="true" :size="workspace ? 'workspace' : 'content'"
            :close-label="t('core.close')" :body-inset="false"
            :data-ui-workspace="workspace || undefined" data-role="project-storage-dialog" fade-only
            :title="t('core.storeTitle', { project: settings?.title || projectId })"
            @close="emit('close')">
    <div ref="body" class="project-storage" tabindex="-1">
      <div v-if="!confirming" class="storage-nav">
        <div class="storage-options">
          <UiButton :pressed="!limitsOpen" size="compact" :tone="!limitsOpen ? 'accent' : 'neutral'"
                    data-review @click="limitsOpen = false">
            {{ t('core.storeReview') }}
          </UiButton>
          <UiButton :pressed="limitsOpen" size="compact" :disabled="!settings || busy" data-protection
                    :tone="limitsOpen ? 'accent' : 'neutral'" @click="limitsOpen = true">
            {{ t('core.storeProtection') }}
          </UiButton>
        </div>
        <span v-if="settings" class="storage-meta">
          <template v-if="machine">{{ machine }} · </template>
          {{ t('core.storageArtifactsFree', { size: size(settings.disk?.freeBytes ?? null) }) }}
        </span>
      </div>
      <UiInlineMessage v-if="failure" tone="danger">
        {{ failure }}
        <UiButton size="compact" :disabled="pending" @click="open">{{ t('core.storageRetry') }}</UiButton>
      </UiInlineMessage>
      <UiInlineMessage v-if="stale" tone="warning">{{ t('core.noFreshDataTheServerDidNot') }}</UiInlineMessage>
      <UiLoadingState v-if="pending && !settings" :label="t('core.loading')" variant="rows" />
      <ProjectStorageLimits v-if="settings" v-show="limitsOpen" :key="settings.limits.revision" ref="form"
                            :settings="settings" :project-bytes="usage?.bytes" :disabled="disabled" />
      <div v-if="settings && confirming" class="storage-block" data-confirmation>
        <h3 v-if="byRun">{{ actionLabels[action] }} · {{ settings.title }}</h3>
        <h3 v-else>{{ t('core.storeConfirmTitle', { project: settings.title }) }}</h3>
        <p>{{ mode === 'selective' ? t('core.storeSelectionScope') : modeHint }}</p>
        <div v-if="byRun && estimate" class="storage-info storage-intro" data-run-estimate>
          <strong>{{ t('core.storeOccupied', { size: size(estimate.occupied) }) }}</strong>
          <strong v-if="!marker">{{ t('core.storeReclaim', { size: size(estimate.reclaimable) }) }}</strong>
          <span>{{ t('core.storeRunFiles', { count: number(estimate.files) }) }}</span>
        </div>
        <div v-else class="storage-info storage-intro">
          <strong>{{ t('core.storeSelectedCopies', { count: number(selected.count - selected.missing) }) }}</strong>
          <strong>{{ t('core.storeSelectedMissing', { count: number(selected.missing) }) }}</strong>
        </div>
        <ul v-if="mode === 'selective' || byRun" class="storage-files">
          <li v-for="row in selectionRows" :key="row.file?.id ?? row.path">
            <div class="storage-file">
              <strong v-if="row.run">{{ row.run.title || runTime(row.run) }}</strong>
              <strong v-else>{{ row.file?.name || t('core.storeEmptyRun') }}</strong>
              <span v-if="row.run?.title && row.run.outcomeAt" class="storage-meta">
                {{ runTime(row.run) }}
              </span>
              <span class="storage-meta">{{ selectedPath(row) }}</span>
            </div>
            <b v-if="!byRun" class="storage-size">{{ size(row.bytes) }}</b>
          </li>
          <li v-if="picked.size > selectionRows.length">
            {{ t('core.storeOthersSelected', { count: number(picked.size - selectionRows.length) }) }}
          </li>
        </ul>
        <p v-if="!marker">{{ t('core.storeProtected') }}</p>
        <UiInlineMessage v-if="!marker" tone="warning">{{ t('core.storeWarning') }}</UiInlineMessage>
        <UiCheckbox v-if="risky" v-model="acceptLoss" :disabled="disabled" data-accept-loss>
          {{ marker ? t('core.storeUnpinAck')
            : mode === 'full' ? t('core.storeFullAck', { project: settings.title })
            : t('core.storeConfirmLoss') }}
        </UiCheckbox>
      </div>
      <template v-else-if="settings && !limitsOpen">
        <ProjectStorageUsage v-if="usage" :usage="usage" :measured-at="measuredAt" />

        <div v-if="working" role="status" aria-live="polite" class="storage-block">
          <UiLoadingState :label="operation?.kind === 'cleanup' ? t('core.storageOperation_cleanup')
                          : t('core.storeScanning')" variant="rows" />
          <span>{{ t('core.storageProgress', { count: number(operation?.processed ?? 0) }) }}</span>
          <span v-if="operation?.scannedFiles" class="storage-meta">
            {{ t('core.storeExamined', { count: number(operation.scannedFiles) }) }}
          </span>
          <span v-if="operation?.kind === 'preview' && operation.project?.compared" class="storage-meta">
            {{ t('core.storeReviewProgress', {
              count: number(operation.project.indexedFiles),
              checked: number(operation.project.checkedRoots),
              total: number(operation.project.totalRoots),
            }) }}
          </span>
          <code v-if="operation?.current">{{ operation.current }}</code>
          <p>{{ t('core.storeBackground') }}</p>
        </div>

        <ProjectStorageRuns v-else-if="preview && byRun" :key="preview.id"
                            :project-id="projectId" :preview-id="preview.id" :rows="rows"
                            :picked="picked" :action="action" :disabled="disabled"
                            :interrupted="preview.interrupted"
                            @action="chooseAction" @toggle="toggle" />
        <template v-else-if="preview && preview.project">
          <div class="storage-info">
            <span>{{ quick ? t('core.storeQuickSummary') : copySummary }}</span>
            <span>{{ scopeSummary }}</span>
          </div>
          <UiInlineMessage v-if="preview.project.partial" tone="warning">
            {{ t('core.storePartial') }}
          </UiInlineMessage>
          <div class="storage-block">
            <div class="storage-options">
              <UiButton v-for="item in modes" :key="item.id" :pressed="mode === item.id"
                        :tone="mode === item.id ? 'accent' : 'neutral'"
                        :data-mode="item.id" :disabled="disabled || quick && item.id === 'safe'"
                        @click="choose(item.id)">
                {{ item.title }}
              </UiButton>
            </div>
            <p>{{ modeHint }}</p>
            <p v-if="!preview.candidates">{{ t('core.storageEmpty') }}</p>
            <UiInlineMessage v-else-if="mode === 'safe' && !preview.project.copiedFiles" tone="neutral">
              {{ t('core.storeNoMatches') }}
            </UiInlineMessage>
            <UiInlineMessage v-else-if="selected.missing" tone="warning">
              {{ t('core.storeSelectedMissing', { count: number(selected.missing) }) }}
            </UiInlineMessage>
          </div>

          <div v-if="preview.processed" class="storage-info">
            <strong>{{ t('core.storeSizeOrder') }}</strong>
            <div class="storage-options">
              <UiButton v-for="item in filters" :key="item.id" :pressed="view === item.id"
                        :disabled="pending" size="compact" variant="ghost" :data-view="item.id"
                        :tone="view === item.id ? 'accent' : 'neutral'"
                        @click="load(item.id)">
                {{ item.title }}
              </UiButton>
            </div>
          </div>
          <p v-if="view !== 'all' && !rows.length" class="storage-meta">{{ t('core.storeNoRows') }}</p>
        </template>

        <template v-else>
          <UiInlineMessage v-if="operation?.kind === 'cleanup'" :tone="resultTone">
            <strong>{{ resultLabel }}</strong>
            {{ storageResult(operation) }}
            {{ t('core.storageIssues', { skipped: number(operation.skipped), errors: number(operation.errors) }) }}
          </UiInlineMessage>
          <UiInlineMessage v-if="operation?.status === 'error'" tone="danger">
            {{ reasonText(rows[0]?.reason ?? '') }}
          </UiInlineMessage>
          <div v-if="operation?.kind !== 'cleanup'" class="storage-block storage-intro">
            <h3>{{ t('core.storeScope', { project: settings.title }) }}</h3>
            <p v-if="settings.limits.policy">{{ t('core.storeRunsHint') }}</p>
            <p>{{ t('core.storePreviewHint') }}</p>
            <p>{{ t('core.storeProtected') }}</p>
          </div>
        </template>

        <ul v-if="!working && !byRun && rows.length" class="storage-files">
          <li v-for="row in rows" :key="row.file?.id ?? row.path"
              :class="{ 'storage-selected': included(row) }">
            <UiCheckbox v-if="preview && mode === 'selective' && row.file"
                        :checked="picked.has(row.file.id)" :disabled="disabled || capped(row)"
                        :aria-label="row.file.name || row.path" :data-file="row.file.id"
                        @update:checked="toggle(row, $event)" />
            <div class="storage-file">
              <strong>{{ row.file ? row.file.name || t('core.storeEmptyRun') : row.path }}</strong>
              <span v-if="row.file" class="storage-meta">
                {{ time(row.file.finishedAt) }} · <span v-tooltip="row.path">{{ row.path.slice(0, 12) }}</span>
              </span>
              <span v-if="row.file?.copy" class="storage-copy">
                {{ t('core.storeCopy', { repo: row.file.copy.repo, name: row.file.copy.name }) }}
              </span>
              <span v-else-if="row.file" class="storage-meta">{{ t('core.storeNotVerified') }}</span>
              <span v-else-if="row.reason" class="storage-meta">{{ reasonText(row.reason) }}</span>
              <span v-else>{{ storageRowResult(row, operation) }}</span>
            </div>
            <div class="storage-size">
              <b>{{ size(row.bytes) }}</b>
              <span v-if="included(row)">{{ t('core.storeMarked') }}</span>
            </div>
          </li>
        </ul>
        <UiButton v-if="!working && next !== null" :disabled="pending" @click="load(view, next)">
          {{ t('core.storageMore') }}
        </UiButton>
      </template>
    </div>

    <template #footer-status>
      <div v-if="!limitsOpen && preview" class="storage-total" role="status">
        <strong>{{ selectionText }}</strong>
        <span v-if="budgetText">{{ budgetText }}</span>
      </div>
      <span v-else-if="limitsOpen && saved && !form?.dirty">
        {{ settings?.limits.policy ? t('core.storeSavedPolicy') : t('core.storeSaved') }}
      </span>
    </template>
    <template #footer>
      <UiButton v-if="confirming" :disabled="pending" data-back @click="reviewSelection(false)">
        {{ t('core.storageBack') }}
      </UiButton>
      <UiButton v-else @click="emit('close')">{{ t('core.close') }}</UiButton>
      <UiButton v-if="confirming" :tone="marker ? 'accent' : 'danger'" variant="solid"
                :disabled="disabled || !canDelete"
                data-delete @click="confirm">
        {{ marker ? actionLabels[action] : t('core.storeDelete', { size: size(selected.bytes) }) }}
      </UiButton>
      <UiButton v-else-if="limitsOpen" variant="solid" tone="accent" :disabled="disabled || !form?.canSave"
                data-save-limits @click="applyLimits">
        {{ settings?.limits.policy ? t('core.storeSavePolicy') : t('core.storeSave') }}
      </UiButton>
      <template v-else-if="!working && settings">
        <UiButton v-if="!preview || byRun" data-quick :disabled="disabled" @click="quickScan">
          {{ t('core.storeQuick') }}
        </UiButton>
        <UiButton :variant="preview || settings.limits.policy ? 'outline' : 'solid'"
                  :tone="preview || settings.limits.policy ? 'neutral' : 'accent'"
                  :disabled="disabled" data-scan @click="scan">
          {{ preview && !quick ? t('core.storageRecalculate') : t('core.storeCompare') }}
        </UiButton>
        <UiButton v-if="settings.interruptedRuns" :disabled="disabled" data-interrupted
                  :pressed="!!preview?.interrupted" @click="interruptedScan">
          {{ preview?.interrupted ? t('core.storageRecalculate') : t('core.storeInterruptedRuns') }}
        </UiButton>
        <UiButton v-if="settings.limits.policy" :disabled="disabled" data-runs @click="runScan"
                  :variant="preview ? 'outline' : 'solid'" :tone="preview ? 'neutral' : 'accent'">
          {{ byRun && !preview?.interrupted ? t('core.storageRecalculate') : t('core.storeByRun') }}
        </UiButton>
        <UiButton v-if="preview?.candidates" tone="accent" variant="solid"
                  :disabled="disabled || !selected.count || !!failure" data-next @click="reviewSelection(true)">
          {{ t('core.storeReviewChoice') }}
        </UiButton>
      </template>
    </template>
  </UiDialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import {
  MAX_STORAGE_SELECTION, storageHeadroom, type StorageRow,
} from '../../../../shared/runtime/storageCleanup.ts';
import { t, UiButton, UiCheckbox, UiDialog, UiInlineMessage, UiLoadingState, vTooltip } from '../../ui.ts';
import ProjectStorageLimits from './ProjectStorageLimits.vue';
import ProjectStorageRuns from './ProjectStorageRuns.vue';
import ProjectStorageUsage from './ProjectStorageUsage.vue';
import {
  actionHints, actionLabels, number, reasonText, runTime, size, storageResult, storageRowResult, time,
} from './storageLabels.ts';
import { useProjectStorage } from './useProjectStorage.ts';

const props = defineProps<{
  projectId: string;
  stale: boolean;
}>();
const emit = defineEmits<{
  close: [];
  changed: [];
}>();

const {
  settings, machine, usage, measuredAt, operation, rows, next, view, pending, failure, preview,
  working, mode, picked, action, estimate, chooseAction,
  selected, risky, confirming, reviewSelection, acceptLoss, canDelete, toggle, choose, open, load,
  scan, quickScan, runScan, interruptedScan, confirm, save,
} = useProjectStorage(props.projectId, () => emit('changed'));
const body = ref<HTMLElement | null>(null);
const limitsOpen = ref(false);
const form = ref<InstanceType<typeof ProjectStorageLimits> | null>(null);
const saved = ref(false);
const busy = computed(() => pending.value || working.value);
const disabled = computed(() => props.stale || busy.value);
const workspace = computed(() => !limitsOpen.value && !confirming.value && !working.value
  && (!!preview.value || rows.value.length > 0));
const selectionRows = computed(() => [...picked.value.values()].slice(0, 10));
const quick = computed(() => preview.value?.project?.compared === false);
const byRun = computed(() => mode.value === 'runs');
const marker = computed(() => byRun.value && (action.value === 'pin' || action.value === 'unpin'));

watch([limitsOpen, confirming, working], () => {
  if (body.value) {
    body.value.scrollTop = 0;
  }
}, { flush: 'post' });

const modes = computed(() => [
  { id: 'safe', title: t('core.storeSafe') },
  { id: 'selective', title: t('core.storeSelective') },
  { id: 'full', title: t('core.storeFull') },
] as const);
const modeHint = computed(() => ({
  runs: preview.value?.interrupted ? t('core.storeInterruptedHint') : actionHints.value[action.value],
  safe: t('core.storeSafeHint'),
  selective: t('core.storeSelectiveHint'),
  full: t('core.storeFullHint'),
})[mode.value]);
const filters = computed(() => ([
  { id: 'all', title: t('core.storeAll') },
  { id: 'copies', title: t('core.storeCopies') },
  { id: 'other', title: t('core.storeUnverified') },
  { id: 'issues', title: t('core.storeSkipped') },
] as const).filter(({ id }) => !quick.value || id === 'all' || id === 'issues'));
const copySummary = computed(() => {
  const review = preview.value?.project;

  return review && t('core.storeMatches', {
    count: number(review.copiedFiles),
    size: size(review.copiedBytes),
    checked: number(review.checkedRoots),
    total: number(review.totalRoots),
  });
});
const scopeSummary = computed(() => t('core.storageIssues', {
  skipped: number(operation.value?.skipped ?? 0),
  errors: number(operation.value?.errors ?? 0),
}));
const selectionText = computed(() => byRun.value && (!estimate.value || marker.value)
  ? t('core.storeMarkedRuns', { count: number(selected.value.count) }) : t('core.storeSelection', {
  count: number(selected.value.count),
  size: size(selected.value.bytes),
}));
const resultLabel = computed(() => ({
  working: '',
  done: t('core.storageStatus_done'),
  partial: t('core.storageStatus_partial'),
  interrupted: t('core.storageStatus_interrupted'),
  error: t('core.storageStatus_error'),
})[operation.value?.status ?? 'working']);
const resultTone = computed(() => operation.value?.status === 'done' ? 'success' : 'warning');
const budgetText = computed(() => {
  const config = settings.value;
  const bytes = usage.value?.bytes;

  if (!config || bytes === undefined || marker.value || byRun.value && !estimate.value) {
    return '';
  }

  const { runGiB, reserveGiB, projectGiB } = config.limits;

  if (!runGiB && !reserveGiB && !projectGiB) {
    return '';
  }

  const { available, required } = storageHeadroom(config, bytes);

  if (available === null) {
    return '';
  }

  const lack = required - available - selected.value.bytes;

  return lack > 0 ? t('core.storeStillNeeded', { size: size(lack) }) : t('core.storeEnough');
});
const capped = (row: StorageRow) =>
  picked.value.size >= MAX_STORAGE_SELECTION && !picked.value.has(row.file!.id);

/**
 * На подтверждении указываем именно ту папку, которая уйдёт с диска.
 * Общий кэш расположен рядом с запусками, поэтому его путь уже полный.
 */
function selectedPath(row: StorageRow) {
  if (!row.run?.managed) {
    return row.path;
  }

  return row.path + (action.value === 'temporary' ? '/tmp' : action.value === 'cache' ? '/cache' : '');
}

/**
 * Выделение отражает план всего снимка, включая невидимые страницы.
 * Строки пропусков остаются вне выбора даже в полном режиме.
 */
function included(row: StorageRow) {
  if (!preview.value || !row.file) {
    return false;
  }

  return mode.value === 'selective' ? picked.value.has(row.file.id)
    : mode.value === 'full' || !!row.file.copy;
}

/**
 * Сервер возвращает новую ревизию после сохранения. При конфликте изменения
 * остаются в форме до явного обновления данных владельцем окна.
 */
async function applyLimits() {
  if (!form.value?.canSave || disabled.value) {
    return;
  }

  saved.value = false;
  await save(form.value.limits);
  saved.value = !failure.value;
}
</script>

<style scoped>
.project-storage {
  flex: 1;
  min-height: 0;
  display: grid;
  align-content: start;
  gap: 16px;
  padding: 18px 24px;
  overflow: auto;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}

.storage-nav, .storage-options, .storage-info {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.storage-nav, .storage-info {
  justify-content: space-between;
}

.storage-block, .storage-file, .storage-total, .storage-size {
  min-width: 0;
  display: grid;
  align-content: start;
  gap: 6px;
}

.storage-block {
  gap: 10px;
}

.storage-block h3, .storage-block p, .storage-files {
  margin: 0;
}

.storage-block p, .storage-meta, .storage-total span {
  color: var(--ink-mid);
  line-height: 1.5;
}

.storage-intro {
  padding: 16px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--line);
}

.storage-meta, .storage-total span, .storage-copy, .storage-size span {
  font-size: var(--font-md);
}

.storage-files {
  padding: 0;
  list-style: none;
  min-width: 0;
}

.storage-files li {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px;
  border-bottom: 1px solid var(--line);
}

.storage-selected {
  background: color-mix(in srgb, var(--accent) 7%, transparent);
}

.storage-file {
  flex: 1;
}

.storage-file strong, .storage-copy {
  white-space: pre-wrap;
  unicode-bidi: plaintext;
}

.storage-copy {
  color: var(--good);
}

.storage-size {
  flex: none;
  text-align: end;
}

.storage-size span {
  color: var(--accent);
}

@media (max-width: 600px) {
  .project-storage {
    padding: 12px;
    gap: 12px;
  }

  .storage-files li {
    padding: 10px 0;
    gap: 8px;
  }
}
</style>
