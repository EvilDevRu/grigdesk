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
    <section v-if="settings.limits.policy" class="policy" data-policy>
      <strong>{{ t('core.storePolicy') }}</strong>
      <UiCheckbox v-model="policy.enabled" :disabled="disabled" data-automatic>
        {{ t('core.storeAutomatic') }}
      </UiCheckbox>
      <div class="limits-note">
        <p>{{ t('core.storeRetentionHint') }}</p>
        <p>{{ t('core.storePressureHint') }}</p>
      </div>
      <div class="limit-fields">
        <label v-for="field in policyFields" :key="field.key">
          <b>{{ field.label }}</b>
          <UiNumberInput v-model="policy[field.key]" :min="0" :max="field.max"
                         :disabled="disabled || !policy.enabled && validPolicy && field.key !== 'warnGiB'"
                         :aria-label="field.label" :data-limit="field.key" />
        </label>
      </div>
      <span class="limits-note">{{ t('core.storeSoftHint') }}</span>
      <UiInlineMessage v-if="!validPolicy" tone="danger">
        {{ t('core.storeInvalidPolicy') }}
      </UiInlineMessage>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive } from 'vue';

import {
  DEFAULT_STORAGE_POLICY, MAX_STORAGE_GIB, STORAGE_GIB, storageHeadroom, validStoragePolicy,
  type StorageLimits, type StoragePolicy, type StorageProjectSettings,
} from '../../../../shared/runtime/storageCleanup.ts';
import { t, UiCheckbox, UiInlineMessage, UiNumberInput } from '../../ui.ts';
import { size } from './storageLabels.ts';

type Key = Exclude<keyof StorageLimits, 'revision' | 'policy'>;
type PolicyFields = Record<Exclude<keyof StoragePolicy, 'enabled'>, number | '' | null>;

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
const policy = reactive<PolicyFields & { enabled: boolean }>({
  ...props.settings.limits.policy ?? DEFAULT_STORAGE_POLICY,
});
const policyFields = computed(() => [
  {
    key: 'temporaryHours',
    label: t('core.storeTempHours'),
    max: 3650 * 24,
  },
  {
    key: 'resultDays',
    label: t('core.storeResultDays'),
    max: 3650,
  },
  {
    key: 'warnGiB',
    label: t('core.storeWarnGiB'),
    max: MAX_STORAGE_GIB,
  },
  {
    key: 'highGiB',
    label: t('core.storeHighGiB'),
    max: MAX_STORAGE_GIB,
  },
  {
    key: 'lowGiB',
    label: t('core.storeLowGiB'),
    max: MAX_STORAGE_GIB,
  },
  {
    key: 'freeGiB',
    label: t('core.storeFreeGiB'),
    max: MAX_STORAGE_GIB,
  },
] as const);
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
const validPolicy = computed(() => !props.settings.limits.policy || validStoragePolicy(policy));
const limits = computed<StorageLimits>(() => ({
  ...props.settings.limits.policy && validStoragePolicy(policy) ? { policy: { ...policy } } : {},
  revision: props.settings.limits.revision,
  reserveGiB: Number(draft.reserveGiB),
  projectGiB: Number(draft.projectGiB),
  runGiB: Number(draft.runGiB),
}));
const incompatible = computed(() => limits.value.projectGiB > 0
  && limits.value.runGiB > limits.value.projectGiB);
const dirty = computed(() => {
  const source = props.settings.limits;

  return fields.value.some(({ key }) => draft[key] !== source[key])
    || !!source.policy && (policy.enabled !== source.policy.enabled
      || policyFields.value.some(({ key }) => policy[key] !== source.policy![key]));
});
const canSave = computed(() => valid.value && validPolicy.value && !incompatible.value && dirty.value);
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

.policy {
  display: grid;
  gap: 12px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}

.policy .limit-fields {
  grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr));
  align-items: end;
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
