<template>
  <UiSelect
    :model-value="modelValue"
    :aria-label="t('core.taskEditProject')"
    searchable
    v-bind="$attrs"
    @update:model-value="emit('update:modelValue', String($event ?? ''))"
  >
    <option v-if="allowNoProject" value="">{{ t('core.chatProjectNone') }}</option>
    <option v-if="modelValue && !selectedProject" :value="modelValue" hidden disabled>
      {{ modelValue }}
    </option>
    <option v-for="project in projects" :key="project.id" :value="project.id">
      {{ project.title || project.id }}
    </option>

    <template v-if="modelValue || allowNoProject" #value-leading>
      <ProjectAvatar compact :id="modelValue" :title="selectedProject?.title || modelValue"
                     :icon="selectedProject?.icon" />
    </template>
    <template #option-leading="{ option }">
      <ProjectAvatar compact :id="option.value" :title="option.value ? option.label : ''"
                     :icon="projectsById.get(option.value)?.icon" />
    </template>
  </UiSelect>
</template>

<script setup lang="ts">
import { computed } from 'vue';

import { UiSelect, t } from '../../ui';
import ProjectAvatar from './ProjectAvatar.vue';

interface ProjectOption {
  id: string;
  title?: string | null;
  icon?: string | null;
}

defineOptions({ inheritAttrs: false });

const props = defineProps<{
  modelValue: string;
  projects: readonly ProjectOption[];
  allowNoProject?: boolean;
}>();

const emit = defineEmits<{ 'update:modelValue': [id: string] }>();

const projectsById = computed(() => new Map(props.projects.map((project) => [project.id, project])));
const selectedProject = computed(() => projectsById.value.get(props.modelValue));
</script>
