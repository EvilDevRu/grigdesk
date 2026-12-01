<template>
  <div class="project-switcher">
    <UiControlGroup :label="t('core.taskEditProject')" data-context="workspace-project">
      <ProjectSelect v-model="model" :projects="projects" data-context="workspace-project" />
      <UiCreateButton :label="t('core.projectNovyyProekt')" @click="emit('create')" />
    </UiControlGroup>
    <UiButton v-if="model" variant="ghost" data-context="workspace-toolbar"
      @click="emit('manage', model)"> {{ t('core.projectUpravlenieProektom') }} </UiButton>
  </div>
</template>

<script setup lang="ts">
import type { ProjectSummary } from '../../../../shared/runtime/projectsContracts.ts';
import { UiButton, UiControlGroup, UiCreateButton, t } from '../../ui';
import ProjectSelect from '../../views/projects/ProjectSelect.vue';

defineProps<{ projects: readonly ProjectSummary[] }>();

const emit = defineEmits<{ create: []; manage: [id: string] }>();

const model = defineModel<string>({ required: true });
</script>

<style scoped>
.project-switcher {
  padding: 0 4px 10px;
}
</style>
