<template>
  <div class="limits">
    <div class="budget">
      <div>
        <span>{{ t('core.storeFree') }}</span>
        <strong>{{ size(settings.disk?.freeBytes ?? null) }}</strong>
      </div>
      <div>
        <span>{{ t('core.storeHeld') }}</span>
        <strong>{{ size(settings.reservedBytes) }}</strong>
      </div>
      <div>
        <span>{{ t('core.storeRemaining') }}</span>
        <strong class="balance">{{ size(remaining) }}</strong>
      </div>
    </div>

    <div class="limit-fields">
      <label v-for="field in fields" :key="field.key">
        <b>{{ field.label }}</b>
        <UiNumberInput v-model="draft[field.key]" :min="0" :max="MAX_STORAGE_GIB" :disabled="disabled"
                       :aria-label="field.label" :data-limit="field.key" />
        <small>{{ field.hint }}</small>
      </label>
    </div>
    <UiInlineMessage v-if="!valid" tone="danger">{{ t('core.storeInvalidLimits') }}</UiInlineMessage>
    <UiInlineMessage v-else-if="incompatible" tone="danger">
      {{ t('core.storeRunExceedsProject') }}
    </UiInlineMessage>
    <UiInlineMessage v-else-if="remaining === null" tone="warning">
      {{ t('core.storeNoCapacity') }}
    </UiInlineMessage>
    <UiInlineMessage v-else-if="deficit" tone="warning">
      {{ t('core.storeDeficit', { size: size(deficit) }) }}
    </UiInlineMessage>
    <UiInlineMessage v-else-if="draft.projectGiB && projectBytes === undefined" tone="neutral">
      {{ t('core.storeMeasureQuota') }}
    </UiInlineMessage>
    <UiInlineMessage v-else-if="draft.runGiB" tone="success">
      {{ t('core.storeFits', { size: size(Number(draft.runGiB) * STORAGE_GIB) }) }}
    </UiInlineMessage>
    <div class="limits-note">
      <p>{{ t('core.storeLimitsHint') }}</p>
      <p>{{ t('core.storeMonitorHint') }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive } from 'vue';

import {
  MAX_STORAGE_GIB, STORAGE_GIB, storageHeadroom, type StorageLimits, type StorageProjectSettings,
} from '../../../../shared/runtime/storageCleanup.ts';
import { t, UiInlineMessage, UiNumberInput } from '../../ui.ts';
import { size } from './storageLabels.ts';

type Key = Exclude<keyof StorageLimits, 'revision'>;

const props = defineProps<{
  settings: StorageProjectSettings;
  projectBytes?: number;
  disabled: boolean;
}>();

const draft = reactive<Record<Key, number | '' | null>>({
  reserveGiB: props.settings.limits.reserveGiB,
  projectGiB: props.settings.limits.projectGiB,
  runGiB: props.settings.limits.runGiB,
});
const fields = computed(() => [
  {
    key: 'reserveGiB',
    label: t('core.storeReserve'),
    hint: t('core.storeReserveHint'),
  },
  {
    key: 'projectGiB',
    label: t('core.storeQuota'),
    hint: t('core.storeQuotaHint'),
  },
  {
    key: 'runGiB',
    label: t('core.storeRunQuota'),
    hint: t('core.storeRunHint'),
  },
] as const);
const valid = computed(() => Object.values(draft).every((value) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_STORAGE_GIB));
const limits = computed<StorageLimits>(() => ({
  revision: props.settings.limits.revision,
  reserveGiB: Number(draft.reserveGiB),
  projectGiB: Number(draft.projectGiB),
  runGiB: Number(draft.runGiB),
}));
const incompatible = computed(() => limits.value.projectGiB > 0
  && limits.value.runGiB > limits.value.projectGiB);
const dirty = computed(() => fields.value.some(({ key }) => draft[key] !== props.settings.limits[key]));
const canSave = computed(() => valid.value && !incompatible.value && dirty.value);
const budget = computed(() =>
  storageHeadroom({ ...props.settings, limits: limits.value }, props.projectBytes));
const remaining = computed(() =>
  budget.value.available === null ? null : Math.max(0, budget.value.available));
const deficit = computed(() => Math.max(0, budget.value.required - (budget.value.available ?? 0)));

defineExpose({
  canSave,
  limits,
  dirty,
});
</script>

<style scoped>
.limits {
  display: grid;
  gap: 20px;
}

.budget, .limit-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(176px, 100%), 1fr));
  gap: 16px;
}

.budget {
  padding: 18px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
}

.budget div, .limit-fields label, .limits-note {
  display: grid;
  gap: 8px;
  grid-template-rows: auto auto 1fr;
  min-width: 0;
}

.budget span, .limits-note, .limit-fields small {
  color: var(--ink-mid);
  font-size: var(--font-md);
}

.budget strong {
  font-size: var(--font-3xl);
  font-variant-numeric: tabular-nums;
}

.balance {
  color: var(--accent);
}

.limits-note p {
  margin: 0;
}

.limits-note {
  line-height: 1.5;
}
</style>
