<template>
  <div :class="compact ? 'project-compact' : 'project-rail'"
    :data-chat-project-picker="compact ? 'compact' : 'rail'"
    :data-icon-only="iconOnly || undefined">
    <template v-if="compact">
      <UiSelect ref="selectField" :model-value="modelValue" :aria-label="selectLabel" :icon-only="iconOnly"
        :disabled="disabled" searchable @update:model-value="emit('select', String($event ?? ''))">
        <option value="">{{ t('core.chatProjectAll') }}</option>
        <option value="@none">{{ t('core.chatProjectNone') }}</option>
        <option v-for="item in items" :key="item.id" :value="item.id">
          {{ item.title }}
        </option>
        <template v-if="iconOnly" #value-leading>
          <ProjectIcon v-if="modelValue === ''" name="chatList" class="project-mode-icon" />
          <ProjectIcon v-else-if="modelValue === '@none'" name="folder" class="project-mode-icon" />
          <ProjectAvatar v-else :id="modelValue" :title="projectLabel" :icon="selectedProject?.icon" compact />
        </template>
        <template v-if="iconOnly" #option-leading="{ option }">
          <ProjectIcon v-if="option.value === ''" name="chatList" class="project-mode-icon" />
          <ProjectIcon v-else-if="option.value === '@none'" name="folder" class="project-mode-icon" />
          <ProjectAvatar v-else :id="option.value" :title="option.label"
            :icon="projectById.get(option.value)?.icon" compact />
        </template>
        <template v-if="iconOnly" #footer="{ close }">
          <UiButton data-chat-project-create variant="ghost" @click="createFromList(close)">
            <template #leading><ProjectIcon name="plus" /></template>
            {{ t('core.projectNovyyProekt') }}
          </UiButton>
        </template>
      </UiSelect>
      <UiIconButton v-if="!iconOnly" data-chat-project-create :label="t('core.projectNovyyProekt')"
        :disabled="disabled" v-tooltip="t('core.projectNovyyProekt')" @click="emit('create')">
        <ProjectIcon name="plus" />
      </UiIconButton>
    </template>
    <template v-else>
      <UiIconButton data-context="chat-project-rail-item" data-chat-project=""
        :label="t('core.chatProjectAll')" :pressed="modelValue === ''" :disabled="disabled"
        v-tooltip="t('core.chatProjectAll')" @click="emit('select', '')">
        <ProjectIcon name="chatList" />
      </UiIconButton>
      <UiIconButton data-context="chat-project-rail-item" data-chat-project="@none"
        :label="t('core.chatProjectNone')" :pressed="modelValue === '@none'" :disabled="disabled"
        v-tooltip="t('core.chatProjectNone')" @click="emit('select', '@none')">
        <span aria-hidden="true">—</span>
      </UiIconButton>
      <div class="project-rail-scroll" data-ui-rail-scroll>
        <UiIconButton v-for="item in items" :key="item.id" data-context="chat-project-rail-item"
          :data-chat-project="item.id" :label="item.title" :pressed="modelValue === item.id"
          :disabled="disabled" v-tooltip="item.title" @click="emit('select', item.id)">
          <ProjectAvatar :id="item.id" :title="item.title" :icon="item.icon" />
        </UiIconButton>
      </div>
      <UiIconButton data-chat-project-create :label="t('core.projectNovyyProekt')"
        :disabled="disabled" v-tooltip="t('core.projectNovyyProekt')" @click="emit('create')">
        <ProjectIcon name="plus" />
      </UiIconButton>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { UiButton, UiIconButton, UiSelect, vTooltip, t, type UiFieldHandle } from '../../ui.ts';
import ProjectAvatar from '../projects/ProjectAvatar.vue';
import ProjectIcon from '../projects/ProjectIcon.vue';
import type { ProjectSummary } from '../../../../shared/runtime/projectsContracts.ts';

const props = defineProps<{
  modelValue: string;
  items: ProjectSummary[];
  compact?: boolean;
  disabled?: boolean;
}>();

const emit = defineEmits<{ select: [value: string]; create: [] }>();

const selectField = ref<UiFieldHandle<HTMLSelectElement> | null>(null);
const phone = props.compact && document.documentElement.hasAttribute('data-ui-android')
  ? window.matchMedia('(max-width: 600px)')
  : undefined;
const iconOnly = ref(phone?.matches ?? false);

const projectById = computed(() => new Map(props.items.map((item) => [item.id, item])));
const selectedProject = computed(() => projectById.value.get(props.modelValue));
const projectLabel = computed(() => {
  if (props.modelValue === '') {
    return t('core.chatProjectAll');
  }

  if (props.modelValue === '@none') {
    return t('core.chatProjectNone');
  }

  return selectedProject.value?.title ?? props.modelValue;
});
const selectLabel = computed(() => iconOnly.value
  ? `${t('core.chatProjectChoose')}: ${projectLabel.value}`
  : t('core.chatProjectChoose'));

function updatePhoneLayout(event: MediaQueryListEvent): void {
  iconOnly.value = event.matches;
}

/**
 * Закрываем меню перед открытием диалога и возвращаем фокус на селект,
 * чтобы после отмены диалога фокус вернулся в строку поиска и выбора проекта.
 */
function createFromList(close: () => void): void {
  close();
  selectField.value?.focus({ preventScroll: true });
  emit('create');
}

onMounted(() => phone?.addEventListener('change', updatePhoneLayout));
onUnmounted(() => phone?.removeEventListener('change', updatePhoneLayout));
</script>

<style scoped>
.project-rail {
  display: flex;
  flex-direction: column;
  align-items: center;
  box-sizing: border-box;
  width: 44px;
  flex: none;
  min-height: 0;
  padding-block: 6px;
  border-right: 1px solid var(--line);
}
.project-rail-scroll {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  min-height: 0;
  flex: 1;
  overflow: hidden auto;
  scrollbar-width: none;
  overscroll-behavior-y: contain;
}

@supports selector(::-webkit-scrollbar) {
  :root:not([data-ui-android]) .project-rail-scroll {
    scrollbar-width: auto;
    scrollbar-color: auto;
    scrollbar-gutter: stable both-edges;
  }

  .project-rail-scroll::-webkit-scrollbar {
    width: 2px;
  }

  .project-rail-scroll::-webkit-scrollbar-thumb {
    border: 0;
    background: var(--line-2);
  }

  .project-rail-scroll::-webkit-scrollbar-thumb:hover {
    background: var(--ink-mid);
  }
}

.project-compact {
  display: none;
  flex: 0 0 100%;
  min-width: 0;
}

.project-compact[data-icon-only] { flex: none; }
.project-mode-icon { width: 20px; height: 20px; }

@media (max-width: 899px), (max-width: 1024px) and (max-height: 600px) {
  .project-rail { display: none; }
  .project-compact { display: flex; align-items: center; gap: 6px; }
  .project-compact > .ui-select-wrap { flex: 1; min-width: 0; }
}
</style>
