<template>
  <span class="project-identity">
    <ProjectAvatar v-bind="project.avatar" compact />
    <span class="project-identity__title">{{ project.label }}</span>
  </span>
</template>

<script setup lang="ts">
import ProjectAvatar from './ProjectAvatar.vue';
import type { ConnectionProjectIdentity } from '../../composables/useConnectionProjects.ts';

defineProps<{ project: ConnectionProjectIdentity }>();
</script>

<style scoped>
.project-identity {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.project-identity__title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
