<template>
  <UiDialog open size="content" :title="t('core.routeDobavitEtap')"
            :close-label="t('core.close')" data-test="route-add-dialog" @close="emit('close')">
    <template #title>
      <RouteDialogTitle icon="stage">{{ t('core.routeDobavitEtap') }}</RouteDialogTitle>
    </template>
    <div class="route-add-dialog__form">
      <div class="route-add-dialog__choice">
        <span class="route-add-dialog__caption">{{ t('core.routeTipEtapa') }}</span>
        <UiControlGroup class="route-add-dialog__types" :label="t('core.routeTipEtapa')">
          <UiButton v-for="(key, id) in stageExecutorKeys" :key="id" block wrap
                    :tone="executor === id ? 'accent' : 'neutral'" :pressed="executor === id"
                    :data-test="`add-stage-type-${id}`" @click="executor = id">
            <template #leading><RouteDialogIcon :name="id" /></template>
            {{ t(key) }}
          </UiButton>
        </UiControlGroup>
      </div>
      <RouteStageWorkField :executor="executor" :value="work[executor]" :commands="commands"
                           @update="work[executor] = $event" />
      <div class="route-add-dialog__summary">
        <small aria-live="polite" data-test="add-stage-summary">{{ summary }}</small>
        <UiButton v-if="executor === 'agent'" variant="link" size="compact" data-test="add-samples"
                  :aria-expanded="samplesOpen" @click="samplesOpen = !samplesOpen">
          <template #leading><RouteDialogIcon name="sample" /></template>
          {{ t('core.routeStageStartSample') }}
        </UiButton>
      </div>
      <div v-if="executor === 'agent' && samplesOpen">
        <small v-if="loading" role="status">{{ t('core.routeZagruzhaemKatalogRoley') }}</small>
        <div v-else class="route-add-dialog__samples">
          <UiButton v-for="sample in samples" :key="sample.id" size="compact"
                    :data-test="`add-sample-${sample.id}`" @click="work.agent = sample.text">
            {{ t(sampleKeys[sample.id]) }}
          </UiButton>
          <UiButton v-if="error" size="compact" @click="emit('retry')">
            {{ t('core.routePovtoritZagruzku') }}
          </UiButton>
          <UiButton size="compact" data-test="add-sample-custom" @click="work.agent = ''">
            {{ t('core.routeStageSampleCustom') }}
          </UiButton>
        </div>
      </div>
      <div class="route-add-dialog__return">
        <UiSwitch v-model="returning" data-test="add-stage-return" :disabled="!availableTargets.length">
          {{ t('core.routeStageNeedsReturn') }}
        </UiSwitch>
      </div>
      <UiField v-if="returning" :label="t('core.routeStageReturnTarget')">
        <UiSelect :model-value="returnTarget?.id ?? ''" data-test="add-stage-return-target"
                  @update:model-value="returnTargetId = String($event ?? '')">
          <option v-for="target in availableTargets" :key="target.id" :value="target.id">
            {{ target.label || target.id }}
          </option>
        </UiSelect>
      </UiField>
      <p v-if="executor === 'command' && !commands.length" role="status">
        {{ t('core.routeStageNoCommands') }}
      </p>
      <UiInlineMessage v-if="commandError" tone="danger" data-test="add-command-error">
        {{ commandError }}
      </UiInlineMessage>
    </div>
    <template #footer>
      <UiButton data-test="add-close" @click="emit('close')">{{ t('core.cancel') }}</UiButton>
      <UiButton variant="solid" tone="accent" data-test="add-stage-confirm"
                :disabled="!ready" @click="submit">
        {{ t('core.routeDobavitEtap') }}
      </UiButton>
    </template>
  </UiDialog>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';

import type { DraftNode } from '../../../../shared/pipeline/routeDefinition.ts';
import type { RouteEditorInfo } from '../../../../shared/pipeline/routesEditorContracts.ts';
import type { StageRoleTemplate } from '../../../../shared/pipeline/routeStageWizardContracts.ts';
import { UiButton, UiControlGroup, UiDialog, UiField, UiInlineMessage, UiSelect, UiSwitch, t }
  from '../../ui';
import RouteDialogIcon from './RouteDialogIcon.vue';
import RouteDialogTitle from './RouteDialogTitle.vue';
import RouteStageWorkField from './RouteStageWorkField.vue';
import { stageExecutorKeys } from './routeLabels.ts';
import type { StageExecutor } from './routeLabels.ts';

const props = defineProps<{
  roles: StageRoleTemplate[];
  commands: RouteEditorInfo['capabilities']['commands'];
  targets: DraftNode[];
  loop: boolean;
  loading: boolean;
  error: boolean;
  commandError: string;
}>();
const emit = defineEmits<{
  close: [];
  retry: [];
  choose: [executor: StageExecutor, work: string, returnTargetId: string];
}>();

const executor = ref<StageExecutor>('agent');
const work = reactive({
  agent: '',
  command: '',
  gate: '',
});
const returning = ref(false);
const returnTargetId = ref('');
const samplesOpen = ref(false);

const sampleKeys = {
  review: 'core.stageWizardRole_review',
  tests: 'core.routeStageSampleTests',
  browser: 'core.routeStageSampleBrowser',
} as const;

type SampleId = keyof typeof sampleKeys;

const samples = computed(() => Object.keys(sampleKeys).flatMap((key) => {
  const id = key as SampleId;
  const role = props.roles.find((item) => item.id === id && !item.companion);
  const text = role?.node?.prompt?.blocks.map((block) => role.prompts[block.file]).join('\n\n');

  return text?.trim() ? [{ id, text }] : [];
}));
const commands = computed(() => props.commands.filter((command) => command.filesystem.length));
const selectedCommand = computed(() => commands.value.find((command) => command.id === work.command));
const availableTargets = computed(() => props.loop && executor.value !== 'gate' ? [] : props.targets);
const returnTarget = computed(() => availableTargets.value.find((node) => node.id === returnTargetId.value)
  ?? availableTargets.value[0]);
const ready = computed(() => {
  const workFilled = executor.value === 'command' ? !!selectedCommand.value : !!work[executor.value].trim();

  return workFilled && (!returning.value || !!returnTarget.value);
});
const summary = computed(() => {
  const target = returning.value ? returnTarget.value : undefined;
  const failure = target
    ? t('core.routeStageWillReturn', { target: target.label || target.id })
    : t('core.routeStageWillAsk');

  if (executor.value === 'gate') {
    return t('core.routeStageWillDo', { detail: failure });
  }

  const rights = selectedCommand.value && !selectedCommand.value.filesystem.includes('state-only')
    ? t('core.routeStageRightsWrite') : t('core.routeStageRightsRead');

  return t('core.routeStageWillDo', { detail: `${rights} · ${failure}` });
});

watch(availableTargets, (targets) => {
  if (!targets.length) {
    returning.value = false;
  }
});

/**
 * Передаёт только ответы видимого типа этапа.
 * Неполная форма остаётся открытой и сохраняет введённый текст.
 */
function submit(): void {
  if (!ready.value) {
    return;
  }

  const targetId = returning.value ? returnTarget.value?.id ?? '' : '';

  emit('choose', executor.value, work[executor.value], targetId);
}
</script>

<style scoped>
.route-add-dialog__form {
  display: grid;
  gap: 14px;
  container: route-add-form / inline-size;
}

.route-add-dialog__choice,
.route-add-dialog__types {
  display: grid;
  gap: 8px;
}

.route-add-dialog__types {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.route-add-dialog__caption {
  color: var(--ink-mid);
  font-size: 12px;
  font-weight: 600;
}

.route-add-dialog__return {
  padding-block-start: 12px;
  border-block-start: 1px solid var(--line);
}

.route-add-dialog__summary,
.route-add-dialog__samples {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.route-add-dialog__summary {
  justify-content: space-between;
}

@container route-add-form (width < 410px) {
  .route-add-dialog__types {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
