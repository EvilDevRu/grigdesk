<template>
  <section class="project-usage">
    <div class="usage-title">
      <strong>{{ size(usage.bytes) }}</strong>
      <span>{{ t('core.storeChatFolders', { count: number(usage.folders) }) }}</span>
      <small v-if="measuredAt">{{ t('core.storageMeasured', { time: time(measuredAt) }) }}</small>
    </div>
    <div class="usage-strip" aria-hidden="true">
      <span v-for="group in groups" :key="group.id" :data-kind="group.id"
            :style="{ flexGrow: group.bytes }" />
    </div>
    <dl class="usage-legend">
      <div v-for="group in groups" :key="group.id">
        <dt><i :data-kind="group.id" />{{ group.title }}</dt>
        <dd>{{ size(group.bytes) }}</dd>
      </div>
    </dl>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue';

import type { StorageProjectUsage } from '../../../../shared/runtime/storageCleanup.ts';
import { t } from '../../ui.ts';
import { number, size, time } from './storageLabels.ts';

const props = defineProps<{ usage: StorageProjectUsage; measuredAt?: number }>();
const groups = computed(() => {
  const values = props.usage.types;

  const labels = {
    models: t('core.storeModels'),
    images: t('core.storeImages'),
    video: t('core.storeVideo'),
    archives: t('core.storeArchives'),
    other: t('core.storeOther'),
  };

  return (Object.keys(labels) as Array<keyof typeof labels>).map((id) => ({
    id,
    bytes: values[id],
    title: labels[id],
  })).filter((item) => item.bytes > 0);
});
</script>

<style scoped>
.project-usage {
  display: grid;
  gap: 12px;
  padding: 16px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  font-variant-numeric: tabular-nums;
}

.usage-title, .usage-legend, .usage-legend dt {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
  color: var(--ink-mid);
}

.usage-title strong {
  font-size: calc(1.6 * var(--font-base));
  color: var(--ink);
}

.usage-title small {
  margin-inline-start: auto;
  font-size: var(--font-md);
}

.usage-strip {
  display: flex;
  gap: 2px;
  overflow: hidden;
  height: 12px;
  border-radius: var(--radius-sm);
  background: var(--line);
}

.usage-legend {
  margin: 0;
  gap: 10px 24px;
}

.usage-legend dt {
  gap: 6px;
  font-size: var(--font-md);
}

.usage-legend dd {
  margin: 3px 0 0 14px;
  font-weight: 600;
  color: var(--ink);
}

.usage-legend i {
  width: 8px;
  height: 8px;
  border-radius: 2px;
}

[data-kind="models"] { background: var(--accent); }
[data-kind="images"] { background: var(--node-code); }
[data-kind="video"] { background: var(--good); }
[data-kind="archives"] { background: var(--warn); }
[data-kind="other"] { background: var(--ink-mid); }
</style>
