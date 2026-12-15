<template>
  <span v-if="status" class="project-status-dot" :class="{ inline }" :data-activity="status" aria-hidden="true" />
</template>

<script setup lang="ts">
import { computed } from 'vue';

import type { ChatProjectActivity } from '../../shared/chatContracts.ts';

const props = defineProps<{
  activity?: ChatProjectActivity;
  inline?: boolean;
}>();

const status = computed(() => props.activity?.waiting ? 'waiting' : props.activity?.unread ? 'unread' : '');
</script>

<style scoped>
.project-status-dot {
  position: absolute;
  right: 2px;
  bottom: 2px;
  width: 8px;
  height: 8px;
  border-radius: var(--radius-round);
  color: var(--accent);
  background: currentColor;
  box-shadow: 0 0 0 1.5px var(--surface);
  pointer-events: none;
}

.project-status-dot.inline {
  position: relative;
  inset: auto;
  box-shadow: none;
}

.project-status-dot[data-activity='waiting'] {
  color: var(--warn);
}

@media (prefers-reduced-motion: no-preference) {
  .project-status-dot[data-activity='waiting']::after {
    position: absolute;
    inset: -1px;
    border: 1px solid currentColor;
    border-radius: inherit;
    content: '';
    animation: project-status-pulse 1.4s ease-out infinite;
  }
}

@keyframes project-status-pulse {
  from { opacity: .9; transform: scale(1); }
  to { opacity: 0; transform: scale(1.9); }
}
</style>
