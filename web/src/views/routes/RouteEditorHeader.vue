<template>
  <UiPaneHeader class="route-editor-header" inset="content">
    <template #title><h2>{{ heading }}</h2></template>
    <template #meta>
      <span role="status">{{ t('core.routeDraftState', { state: draftState }) }}</span>
    </template>
    <template v-if="!readOnly" #actions>
      <UiButton data-context="workspace-toolbar" variant="outline" tone="accent"
                :loading="saving" :disabled="saving || saved" @click="$emit('save')">
        {{ t('core.save') }}
      </UiButton>
      <UiButton data-context="workspace-toolbar" variant="solid" tone="accent" data-test="request-publish"
                :loading="preparingPublish" :disabled="publishDisabled" v-tooltip="publishHint"
                @click="$emit('publish')">{{ t('core.routeOpublikovat') }}</UiButton>
    </template>
  </UiPaneHeader>
</template>

<script setup lang="ts">
import { computed } from 'vue';

import { UiButton, UiPaneHeader, vTooltip, t } from '../../ui';

const props = defineProps<{
  heading: string;
  readOnly: boolean;
  saved: boolean;
  saving: boolean;
  preparingPublish?: boolean;
  publishDisabled?: boolean;
  publishHint?: string;
}>();

defineEmits<{ save: []; publish: [] }>();

const draftState = computed(() => {
  if (props.readOnly) {
    return t('core.stageReadOnly');
  }
  if (props.saving) {
    return t('core.routeSohranyayu');
  }

  return props.saved ? t('core.routeSohraneno') : t('core.routeEstPravki');
});
</script>
