<template>
  <svg
    class="ssh-agent-access-icon"
    data-ssh-agent-access-icon
    role="img"
    :aria-label="label"
    v-tooltip="label"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    focusable="false"
  >
    <path :d="NAV_ICONS.agents" />
  </svg>
</template>

<script setup lang="ts">
import { NAV_ICONS } from '../../shared/navIcons.ts';
import { vTooltip } from '../../ui.ts';

defineProps<{ label: string }>();
</script>

<style scoped>
.ssh-agent-access-icon {
  flex: none;
  width: 16px;
  height: 16px;
  color: var(--accent);
}
</style>
