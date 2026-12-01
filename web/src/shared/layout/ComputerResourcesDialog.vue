<template>
  <UiDialog v-model:open="open" :title="storage ? t('core.storageTitle') : t('core.computerResources')" size="workspace"
            data-role="system-resources" data-ui-workspace :body-inset="false" fade-only
            initial-focus=".computer-resources"
            :close-label="t('core.close')">
    <StorageCleanupPanel v-if="open && storage" ref="storagePanel" />
    <ComputerResourcesPanel v-else-if="metrics" :metrics="metrics" :stale="stale" :snapshot-time="snapshotTime"
                            @open-storage="showStorage" />
    <div v-else class="computer-resources-loading">
      <UiLoadingState :label="t('core.loading')" variant="rows" />
    </div>
    <template v-if="storage" #footer>
      <UiButton @click="goBack">{{ t('core.storageBack') }}</UiButton>
      <UiButton v-if="storagePanel?.showConfirm" variant="solid"
                :tone="storagePanel.isPinOnlyPreview ? 'neutral' : 'danger'"
                :disabled="!storagePanel.canConfirm || stale" @click="storagePanel.confirm()">
        {{ storagePanel.isPinOnlyPreview ? t('core.storagePin') : t('core.storageDelete') }}
      </UiButton>
      <UiButton v-else variant="solid" :disabled="!storagePanel?.canPreview || stale"
                @click="storagePanel?.preview()">
        {{ t('core.storagePreview') }}
      </UiButton>
    </template>
  </UiDialog>
</template>

<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';

import type { SystemMetrics } from '../../../../shared/runtime/systemMetrics.ts';
import { t, UiButton, UiDialog, UiLoadingState } from '../../ui.ts';
import ComputerResourcesPanel from './ComputerResourcesPanel.vue';
import StorageCleanupPanel from './StorageCleanupPanel.vue';

const props = defineProps<{
  metrics: SystemMetrics | null;
  stale: boolean;
  snapshotTime: string;
  machineId?: string;
}>();

const open = defineModel<boolean>('open', { default: false });
const storage = ref(false);
const storagePanel = ref<InstanceType<typeof StorageCleanupPanel> | null>(null);

watch([open, () => props.machineId], ([opened, machine], [, previousMachine]) => {
  if (!opened || machine !== previousMachine) {
    storage.value = false;
  }
});

/**
 * Вторая страница остаётся в прежнем диалоге. После замены содержимого фокус
 * переходит в неё, чтобы клавиатура продолжала работать внутри окна.
 */
async function showStorage() {
  storage.value = true;
  await nextTick();
  document.querySelector<HTMLElement>('[data-role="system-resources"] [data-storage-panel]')?.focus();
}

/**
 * «Назад» сначала возвращает к фильтрам предпросмотра, затем к дискам.
 * Восстановленный элемент ищется после отрисовки, так как исходный уже снят.
 */
async function goBack() {
  if (storagePanel.value?.showConfirm && !storagePanel.value.isWorking) {
    storagePanel.value.clearPreview();

    return;
  }

  storage.value = false;
  await nextTick();

  document.querySelector<HTMLElement>('[data-role="system-resources"] [data-storage-entry]')?.focus();
}
</script>
