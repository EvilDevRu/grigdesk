<template>
  <UiIconButton v-bind="$attrs" data-context="workspace-toolbar" role="embedded"
                :label="label" :aria-expanded="expanded" v-tooltip="label">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
         stroke-linecap="round" aria-hidden="true" focusable="false">
      <path d="M5 12h14" />
      <path v-if="!expanded" d="M12 5v14" />
    </svg>
  </UiIconButton>
</template>

<script setup lang="ts">
import UiIconButton from './UiIconButton.vue';
import { vTooltip } from '../../services/tooltipDirective.ts';

defineOptions({ inheritAttrs: false });

withDefaults(defineProps<{
  label: string;
  expanded?: boolean;
}>(), {
  expanded: undefined,
});
</script>
