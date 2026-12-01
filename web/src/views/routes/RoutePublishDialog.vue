<template>
  <UiDialog open data-ui-workspace :busy="busy" :dismissible="!busy" :title="t('core.routePublishTitle')"
            :close-label="t('core.close')" initial-focus="#route-publication-comment"
            data-test="route-publish-dialog" @close="emit('cancel')">
    <template #title>
      <RouteDialogTitle icon="publish">{{ t('core.routePublishTitle') }}</RouteDialogTitle>
    </template>
    <div class="route-publish-dialog">
      <p class="muted">{{ t('core.routeNovyePopytkiPoydutPo') }}</p>
      <RouteChangeSummary :changes="report.changes" />
      <div class="route-publish-dialog__details">
        <UiDisclosureButton v-model:open="detailsOpen" :controls="detailsId" data-test="publish-details"
                            density="compact" v-tooltip="publicationInfo">
          {{ t('core.routePublishShowDetails') }}
        </UiDisclosureButton>
        <RouteCompare v-if="detailsOpen" :id="detailsId" :report="report" />
      </div>
      <UiField id="route-publication-comment" :label="t('core.routePublishComment')"
               :help="t('core.routePublishCommentHelp')">
        <UiTextarea v-model="comment" rows="3" :disabled="busy"
                    data-test="publication-comment" maxlength="2000" />
      </UiField>
      <UiInlineMessage v-if="!canPublish" tone="warning">
        {{ t('core.routeSnimokUstarelIliSoderzhit') }}
      </UiInlineMessage>
    </div>
    <template #footer>
      <UiButton :disabled="busy" @click="emit('cancel')">{{ t('core.cancel') }}</UiButton>
      <UiButton data-test="confirm-publish" variant="solid" tone="accent"
                :disabled="!canPublish || busy" :loading="busy"
                @click="emit('confirm', comment ?? '')">{{ t('core.routeOpublikovat') }}</UiButton>
    </template>
  </UiDialog>
</template>

<script setup lang="ts">
import { computed, ref, useId } from 'vue';

import type { RouteCompareReport } from '../../../../shared/pipeline/routesEditorContracts.ts';
import { UiButton, UiDialog, UiDisclosureButton, UiField, UiInlineMessage, UiTextarea, t, vTooltip }
  from '../../ui';
import RouteChangeSummary from './RouteChangeSummary.vue';
import RouteCompare from './RouteCompare.vue';
import RouteDialogTitle from './RouteDialogTitle.vue';

const props = defineProps<{
  report: RouteCompareReport;
  canPublish: boolean;
  busy?: boolean;
}>();
const emit = defineEmits<{ confirm: [comment: string]; cancel: [] }>();

const comment = ref('');
const detailsOpen = ref(false);
const detailsId = useId();
const publicationInfo = computed(() => t('core.routePublishVersionInfo', {
  hash: props.report.currentCatalogHash ?? t('core.routeNet'),
  revision: props.report.sourceRevision,
}));
</script>

<style scoped>
.route-publish-dialog {
  display: grid;
  gap: 12px;
}

.route-publish-dialog p {
  margin: 0;
}

.route-publish-dialog__details {
  display: grid;
  justify-items: start;
  gap: 8px;
}

.route-publish-dialog__details > :deep(.route-compare) {
  width: 100%;
}
</style>
