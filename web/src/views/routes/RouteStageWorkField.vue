<template>
  <UiField :label="t('core.routeStageWork')" :help="help">
    <UiSelect v-if="executor === 'command'" :model-value="value" data-test="stage-work-command"
              @update:model-value="emit('update', String($event ?? ''))">
      <option value="">{{ t('core.routeVyberiteKomandu') }}</option>
      <option v-if="value && !commands.some((command) => command.id === value)" :value="value" disabled>
        {{ value }} {{ t('core.routeNedostupna') }}
      </option>
      <option v-for="command in commands" :key="command.id" :value="command.id">{{ command.label }}</option>
    </UiSelect>
    <UiTextarea v-else :model-value="value" rows="4" :maxlength="executor === 'gate' ? 500 : undefined"
                data-test="stage-work-text" @update:model-value="emit('update', $event ?? '')"
                @blur="emit('commit')" @keydown.ctrl.enter.prevent.stop="emit('commit')" />
  </UiField>
</template>

<script setup lang="ts">
import { computed } from 'vue';

import type { RouteEditorInfo } from '../../../../shared/pipeline/routesEditorContracts.ts';
import { UiField, UiSelect, UiTextarea, t } from '../../ui';
import type { StageExecutor } from './routeLabels.ts';

const props = defineProps<{
  executor: StageExecutor;
  value: string;
  commands: RouteEditorInfo['capabilities']['commands'];
}>();
const emit = defineEmits<{
  update: [value: string];
  commit: [];
}>();

const help = computed(() => {
  if (props.executor === 'gate') {
    return t('core.routeStageWorkQuestion');
  }

  return props.executor === 'agent' ? t('core.routeStageWorkInstruction') : undefined;
});
</script>
