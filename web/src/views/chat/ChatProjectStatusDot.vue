<template>
  <UiActivityBadge
    class="project-status"
    :class="{ inline }"
    :data-activity="status"
    :dot="!!status"
    :tone="activity?.waiting ? 'warning' : 'accent'"
    :pulse="activity?.waiting"
    :spinning="activity?.working"
    :outlined="!inline"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue';

import type { ChatProjectActivity } from '../../shared/chatContracts.ts';
import { UiActivityBadge } from '../../ui.ts';

const props = defineProps<{
  activity?: ChatProjectActivity;
  inline?: boolean;
}>();

const status = computed(() => props.activity?.waiting ? 'waiting'
  : props.activity?.unread ? 'unread' : undefined);
</script>

<style scoped>
/* Центр отметки остаётся на месте при появлении и исчезновении кольца. */
.project-status:not(.inline) {
  position: absolute;
  right: 6.5px;
  bottom: 6.5px;
  translate: 50% 50%;
  pointer-events: none;
}
</style>
