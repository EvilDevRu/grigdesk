<template>
  <div :class="compact ? 'project-compact' : 'project-rail'"
    :data-chat-project-picker="compact ? 'compact' : 'rail'"
    :data-icon-only="iconOnly || undefined">
    <template v-if="compact">
      <UiSelect ref="selectField" :model-value="modelValue" :aria-label="selectLabel" :icon-only="iconOnly"
        :disabled="disabled" searchable @update:model-value="emit('select', String($event ?? ''))">
        <option v-for="item in choices" :key="item.id" :value="item.id" :data-description="item.description">
          {{ item.title }}
        </option>
        <template v-if="iconOnly || selectedProject?.activity" #value-leading>
          <span class="project-value">
            <template v-if="iconOnly">
              <ProjectIcon v-if="modelValue === ''" name="chatList" class="project-mode-icon" />
              <ProjectIcon v-else-if="modelValue === '@none'" name="folder" class="project-mode-icon" />
              <ProjectAvatar v-else :id="modelValue" :title="selectedProject?.title ?? modelValue"
                :icon="selectedProject?.icon" compact />
            </template>
            <ChatProjectStatusDot :activity="selectedProject?.activity" :inline="!iconOnly" />
          </span>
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
      <UiCreateButton v-if="!iconOnly" data-chat-project-create :label="t('core.projectNovyyProekt')"
        :disabled="disabled" @click="emit('create')" />
    </template>
    <template v-else>
      <UiIconButton v-for="item in modes" :key="item.id" data-context="chat-project-rail-item"
        :data-chat-project="item.id" :label="item.label" :pressed="modelValue === item.id"
        :disabled="disabled" v-tooltip="item.label" @click="emit('select', item.id)">
        <ProjectIcon v-if="item.id === ''" name="chatList" />
        <span v-else aria-hidden="true">—</span>
        <ChatProjectStatusDot :activity="item.activity" />
      </UiIconButton>
      <div class="project-rail-scroll" data-ui-rail-scroll>
        <UiIconButton v-for="item in projects" :key="item.id" data-context="chat-project-rail-item"
          :data-chat-project="item.id" :label="item.label" :pressed="modelValue === item.id"
          :disabled="disabled" v-tooltip="item.label" @click="emit('select', item.id)">
          <ProjectAvatar :id="item.id" :title="item.title" :icon="item.icon" />
          <ChatProjectStatusDot :activity="item.activity" />
        </UiIconButton>
      </div>
      <UiCreateButton data-chat-project-create :label="t('core.projectNovyyProekt')"
        :disabled="disabled" @click="emit('create')" />
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { UiButton, UiCreateButton, UiIconButton, UiSelect, vTooltip, t } from '../../ui.ts';
import type { UiFieldHandle } from '../../ui.ts';
import type { ChatProjectActivity } from '../../shared/chatContracts.ts';
import ChatProjectStatusDot from './ChatProjectStatusDot.vue';
import ProjectAvatar from '../projects/ProjectAvatar.vue';
import ProjectIcon from '../projects/ProjectIcon.vue';
import type { ProjectSummary } from '../../../../shared/runtime/projectsContracts.ts';

const props = defineProps<{
  modelValue: string;
  items: ProjectSummary[];
  activity: ReadonlyMap<string, ChatProjectActivity>;
  compact?: boolean;
  disabled?: boolean;
}>();

const emit = defineEmits<{ select: [value: string]; create: [] }>();

const selectField = ref<UiFieldHandle<HTMLSelectElement> | null>(null);
const phone = props.compact && document.documentElement.hasAttribute('data-ui-android')
  ? window.matchMedia('(max-width: 600px)')
  : undefined;
const iconOnly = ref(phone?.matches ?? false);

/**
 * В списке и поиске оставляем название проекта. Подсказка и доступное имя
 * перечисляют все состояния, даже если на значке видна только одна точка.
 */
function projectChoice({ id, title, icon }: Pick<ProjectSummary, 'id' | 'title' | 'icon'>) {
  const activity = props.activity?.get(id);
  const description = [
    activity?.waiting && t('core.chatFilterWaiting'),
    activity?.unread && t('core.chatFilterUnread'),
    activity?.working && t('core.chatFilterWorking'),
  ].filter(Boolean).join(' · ');

  return {
    id,
    title,
    icon,
    activity,
    description,
    label: description ? `${title} · ${description}` : title,
  };
}

const modes = computed(() => [
  projectChoice({ id: '', title: t('core.chatProjectAll') }),
  projectChoice({ id: '@none', title: t('core.chatProjectNone') }),
]);
const projects = computed(() => props.items.map(projectChoice));
const choices = computed(() => [...modes.value, ...projects.value]);
const projectById = computed(() => new Map(choices.value.map((item) => [item.id, item])));
const selectedProject = computed(() => projectById.value.get(props.modelValue));
const selectLabel = computed(() => iconOnly.value || selectedProject.value?.activity
  ? `${t('core.chatProjectChoose')}: ${selectedProject.value?.label ?? props.modelValue}`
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
.project-value { position: relative; display: inline-flex; }
.project-compact[data-icon-only] .project-value { padding: 7px; }
.project-mode-icon { width: 20px; height: 20px; }

@media (max-width: 899px), (max-width: 1024px) and (max-height: 600px) {
  .project-rail { display: none; }
  .project-compact { display: flex; align-items: center; gap: 6px; }
  .project-compact > .ui-select-wrap { flex: 1; min-width: 0; }
}
</style>
