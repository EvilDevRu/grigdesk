<template>
  <span
    v-if="spinning || dot || text"
    class="ui-activity-badge"
    :data-tone="normalizeActionTone(tone)"
    :data-spinning="spinning || undefined"
    :data-pulse="pulse && (dot || !!text) || undefined"
    :data-outlined="outlined || undefined"
    :style="{ '--ui-badge-scale': factor }"
    :role="label ? 'status' : undefined"
    :aria-label="label || undefined"
    :aria-hidden="label ? undefined : 'true'"
  >
    <UiSpinner v-if="spinning" decorative />
    <span v-if="text" class="ui-activity-badge__count">{{ text }}</span>
    <span v-else-if="dot" class="ui-activity-badge__dot" />
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue';

import UiSpinner from '../primitives/UiSpinner.vue';
import { normalizeActionTone, type UiActionTone } from '../../types/uiActions';

const props = withDefaults(defineProps<{
  dot?: boolean;
  count?: number;
  max?: number;
  spinning?: boolean;
  pulse?: boolean;
  outlined?: boolean;
  tone?: UiActionTone;
  scale?: number;
  label?: string;
}>(), {
  count: 0,
  max: 99,
  tone: 'accent',
  scale: 1,
});

const factor = computed(() => Number.isFinite(props.scale) && props.scale > 0 ? props.scale : 1);
const text = computed(() => {
  if (!Number.isSafeInteger(props.count) || props.count <= 0) {
    return '';
  }

  const max = Number.isSafeInteger(props.max) && props.max > 0 ? props.max : 99;

  return props.count > max ? `${max}+` : String(props.count);
});
</script>
