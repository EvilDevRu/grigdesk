<template>
  <UiDialog open size="compact" data-role="inbox-task-board" :title="t('core.newTaskChooseBoard')"
    :description="itemTitle" :close-label="t('core.close')" @update:open="emit('cancel')">
    <div class="inbox-destination">
      <UiChoiceList v-model="boardId" :label="t('core.newTaskBoard')" :options="options"
        selection-indicator />
      <UiField v-if="board?.projects" id="inbox-task-project" :label="t('core.taskProject')"
        :hint="failed ? t('core.inboxProjectsUnavailable') : ''">
        <UiSelect v-model="groupId" :disabled="loading || !groups.length">
          <option value="">{{ board.primary ? t('core.inboxRuleProject') : t('core.boardNoProject') }}</option>
          <option v-for="group in groups" :key="group.id" :value="String(group.id)">
            {{ group.name }}
          </option>
        </UiSelect>
      </UiField>
      <UiInlineMessage v-if="hasFiles && board && !board.attachments" tone="warning">
        {{ t('core.inboxWithoutFiles') }}
      </UiInlineMessage>
    </div>
    <template #footer>
      <UiButton @click="emit('cancel')">{{ t('core.taskFormCancel') }}</UiButton>
      <UiButton variant="solid" tone="accent" :disabled="!board || loading" @click="submit">
        {{ t('core.inboxSozdatZadachu') }}
      </UiButton>
    </template>
  </UiDialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import type { InboxTaskBoard } from '../../../shared/inbox/inboxContracts.ts';
import { inboxApi } from '../shared/inboxApi.ts';
import { t, UiButton, UiChoiceList, UiDialog, UiField, UiInlineMessage, UiSelect } from '../ui';

const props = defineProps<{
  boards: InboxTaskBoard[];
  itemTitle: string;
  hasFiles: boolean;
}>();
const emit = defineEmits<{
  cancel: [];
  submit: [board: InboxTaskBoard, groupId?: number];
}>();

const boardId = ref(props.boards.length === 1 ? props.boards[0]!.id : '');
const groupId = ref('');
const groups = ref<Awaited<ReturnType<typeof inboxApi.groups>>>([]);
const loading = ref(false);
const failed = ref(false);
const options = computed(() => props.boards.map((entry) => ({
  label: entry.name,
  value: entry.id,
  description: entry.primary ? t('core.inboxPrimaryBoard') : '',
})));
const board = computed(() => props.boards.find((entry) => entry.id === boardId.value));

// Даже если два проекта имеют одинаковый номер, смена доски отменяет выбор.
// После закрытия окна запоздалый ответ справочника больше не используется.
watch(board, async (current, _, onCleanup) => {
  const controller = new AbortController();

  onCleanup(() => controller.abort());
  groups.value = [];
  groupId.value = '';
  failed.value = false;
  loading.value = !!current?.projects;

  if (!current?.projects) {
    return;
  }

  try {
    const result = await inboxApi.groups(current, controller.signal);

    if (!controller.signal.aborted) {
      groups.value = result;
    }
  } catch {
    if (!controller.signal.aborted) {
      failed.value = true;
    }
  } finally {
    if (!controller.signal.aborted) {
      loading.value = false;
    }
  }
}, { immediate: true, flush: 'sync' });

// Не отправляем форму, пока загружаются проекты выбранной доски.
// Пустое значение сохраняет назначение по правилу основной доски.
function submit(): void {
  if (board.value && !loading.value) {
    emit('submit', board.value, groupId.value ? Number(groupId.value) : undefined);
  }
}
</script>

<style scoped>
.inbox-destination {
  display: grid;
  gap: 12px;
}
</style>
