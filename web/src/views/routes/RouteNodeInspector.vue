<template>
  <section ref="inspector" tabindex="-1" class="route-node-inspector ui-workspace-section"
           :aria-label="t('core.routeSvoystvaEtapa')">
    <UiPaneHeader>
      <template #title><h3>{{ t('core.routeSvoystvaEtapa') }}</h3></template>
    </UiPaneHeader>
    <div class="route-node-inspector__form ui-workspace-section__body">
      <p v-if="node?.executor === 'status'" data-test="stage-service-status">
        {{ t('core.routeStageServiceStatus', { stage: owner?.label || owner?.id || node.owner || '' }) }}
      </p>
      <template v-else-if="node && executor">
        <UiField :label="t('core.routeStageName')">
          <UiInput data-test="node-label" v-model="label" maxlength="500"
                   @blur="saveLabel" @keydown.ctrl.enter.prevent.stop="saveLabel" />
        </UiField>
        <div class="route-node-inspector__work">
          <UiField :label="t('core.routeTipEtapa')">
            <UiSelect data-test="executor-type" :model-value="pendingType || executor"
                      @update:model-value="chooseType(String($event ?? ''))">
              <option v-for="(key, id) in stageExecutorKeys" :key="id" :value="id">{{ t(key) }}</option>
            </UiSelect>
          </UiField>
          <RouteStageWorkField v-if="!pendingType" :executor="executor" :value="work" :commands="commands"
                               @update="changeWork" @commit="saveWork" />
          <UiButton v-if="!pendingType && executor === 'agent'" data-test="route-open-full-prompt"
                    class="route-node-inspector__open-prompt" variant="ghost"
                    data-context="workspace-form" @click="emit('show-prompt')">
            {{ t('core.routeStageOpenFullPrompt') }}
          </UiButton>
          <div v-if="pendingType" data-test="type-change-preview" class="route-node-inspector__work">
            <strong>{{ t('core.routePeredSmenoyTipa') }}</strong>
            <p v-for="(issue, index) in typeIssues" :key="index">{{ issue.message }}</p>
            <RouteStageWorkField v-if="canChangeType" executor="command" :value="pendingCommand"
                                 :commands="commands" @update="pendingCommand = $event" />
            <div class="route-node-inspector__actions">
              <UiButton variant="ghost" data-test="cancel-type-change" @click="pendingType = null">
                {{ t('core.cancel') }}
              </UiButton>
              <UiButton v-if="canChangeType" data-test="apply-type-change" :disabled="!pendingCommand"
                        @click="saveCommand(pendingCommand, true)">
                {{ t('core.stageSettingsApply') }}
              </UiButton>
            </div>
          </div>
        </div>
        <UiField v-if="executor !== 'gate'" :label="t('core.routeStageRights')">
          <UiSelect :model-value="rights?.preset ?? ''" data-test="stage-rights"
                    @update:model-value="changeRights(String($event ?? '') as RightsPreset)">
            <option v-if="!rights" value="" disabled>{{ t('core.routeStageManualJson') }}</option>
            <option v-for="(key, id) in rightsKeys" :key="id" :value="id" :disabled="!canUseRights(id)">
              {{ t(key) }}
            </option>
          </UiSelect>
        </UiField>
        <div v-if="executor === 'agent' && rights" class="route-node-inspector__parallel">
          <UiCheckbox data-test="stage-parallel" :checked="rights.executors > 1" :disabled="!parallelAllowed"
                      @update:checked="changeCount($event ? 2 : 1)">
            {{ t('core.routeStageParallel') }}
          </UiCheckbox>
          <UiField v-if="rights.executors > 1" :label="t('core.routeStageExecutorCount')">
            <UiNumberInput data-test="stage-executor-count" :model-value="rights.executors" :min="2" :max="16"
                           @change="changeExecutorCount" />
          </UiField>
        </div>
        <p v-if="executor === 'agent' && node.policy?.filesystem !== 'state-only'" class="muted">
          {{ t('core.routeStageParallelWarning') }}
        </p>
        <p v-if="loopStage" data-test="stage-loop-failure" class="muted">
          {{ t('core.routeStageLoopFailure') }}
        </p>
        <UiField v-else :label="t('core.routeStageFailure')">
          <UiSelect data-test="stage-failure" :model-value="failure?.preset ?? ''"
                    @update:model-value="changeFailure(String($event ?? '') as FailurePreset)">
            <option v-if="!failure" value="" disabled>{{ t('core.routeStageManualJson') }}</option>
            <option value="ask">{{ t('core.routeStageFailureAsk') }}</option>
            <option value="return" :disabled="!returnTargets.length">
              {{ t('core.routeStageFailureReturn') }}
            </option>
            <option v-if="executor === 'agent'" value="self-fix" :disabled="!selfFixAllowed">
              {{ t('core.routeStageFailureSelfFix') }}
            </option>
            <option value="stop">{{ t('core.routeOstanovit') }}</option>
          </UiSelect>
        </UiField>
        <UiField v-if="!loopStage && failure?.preset === 'return'" :label="t('core.routeStageReturnTarget')">
          <UiSelect data-test="stage-failure-target" :model-value="failure.targetId"
                    @update:model-value="changeFailure('return', String($event ?? ''))">
            <option v-for="target in returnTargets" :key="target.id" :value="target.id">
              {{ target.label || target.id }}
            </option>
          </UiSelect>
        </UiField>
        <p v-if="issue" role="alert" class="bad">{{ issue }}</p>
        <UiDisclosureButton v-model:open="detailsOpen" :controls="detailsId" data-test="stage-details">
          {{ t('core.routeStageDetails') }}
        </UiDisclosureButton>
        <div v-if="detailsOpen" :id="detailsId" class="route-node-inspector__work">
          <RouteTransitionInspector :document="document" :scope="scope" :node-id="nodeId"
                                    @change="emit('change', $event)" />
          <template v-if="executor === 'agent'">
            <strong>{{ t('core.routeStageExecutorModel') }}</strong>
            <p v-if="rights && rights.executors > 1">
              {{ t('core.routeStageExecutorCountInfo', { count: rights.executors }) }}
            </p>
            <UiLoadingState v-if="policyLoading" :label="t('core.routeChitayuPolitikuZapuska')"
                            variant="document">
              <UiSkeletonLayout layout="text" :header="false" />
            </UiLoadingState>
            <p v-else-if="!effectivePolicy" class="muted">{{ t('core.routePolitikaZapuskaNedostupna') }}</p>
            <template v-else>
              <p>
                {{ t('core.routeStagePrimary', { executor: effectivePolicy.primary || t('core.routeNeUkazan') }) }}
              </p>
              <p v-if="effectivePolicy.failover.length">
                {{ t('core.routeStageFailover', { executors: effectivePolicy.failover.join(', ') }) }}
              </p>
              <p v-for="(model, provider) in effectivePolicy.models" :key="provider">
                {{ t('core.routeStageModelInfo', { provider,
                  model: model?.exact || model?.family || t('core.routeModelNedostupna'),
                  effort: model?.effort || t('core.unavailable') }) }}
              </p>
            </template>
          </template>
        </div>
      </template>
      <p v-else>{{ t('core.routeEtapNeNayden') }}</p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, useId, watch } from 'vue';

import type {
  RouteDraft, RouteEditorInfo, RouteEffectivePolicy, RouteEditorIssue,
} from '../../../../shared/pipeline/routesEditorContracts.ts';
import { routesApi } from '../../shared/routesApi.ts';
import {
  UiButton, UiCheckbox, UiDisclosureButton, UiField, UiInput, UiLoadingState,
  UiNumberInput, UiPaneHeader, UiSelect, UiSkeletonLayout, t,
} from '../../ui';
import { plainRouteValue } from './routeCanvasGeometry.ts';
import {
  changeNodeExecutor, routeStageOrder, setNodeDescription, setNodeLabel, setStageCommand,
  setStageFailure, setStageInstruction, setStageRights, stageInstruction, stageReturnTargets,
} from './routeCommands.ts';
import type { RouteCommandResult, RouteCommandScope } from './routeCommands.ts';
import { stageExecutorKeys } from './routeLabels.ts';
import type { StageExecutor } from './routeLabels.ts';
import { stageFailureManagedByLoop, stageFailurePreset, stageRightsFields, stageRightsPreset }
  from './routeNodePresets.ts';
import type { FailurePreset, RightsPreset } from './routeNodePresets.ts';
import RouteStageWorkField from './RouteStageWorkField.vue';
import RouteTransitionInspector from './RouteTransitionInspector.vue';

const props = defineProps<{
  document: RouteDraft;
  scope: RouteCommandScope;
  nodeId: string;
  capabilities: RouteEditorInfo['capabilities'] | null;
  focusedIssue?: RouteEditorIssue | null;
}>();
const emit = defineEmits<{
  change: [document: RouteDraft];
  'show-prompt': [];
}>();

const rightsKeys = {
  read: 'core.routeStageRightsOnlyRead',
  write: 'core.routeStageRightsCanWrite',
  stand: 'core.routeStageRightsStand',
} as const;

const detailsId = useId();
const inspector = ref<HTMLElement | null>(null);
const detailsOpen = ref(false);
const label = ref<string | null>('');
const work = ref('');
const pendingType = ref<StageExecutor | null>(null);
const pendingCommand = ref('');
const issue = ref('');
const effectivePolicy = ref<RouteEffectivePolicy | null>(null);
const policyLoading = ref(false);
let policyRequest = 0;

const machine = computed(() => props.scope.kind === 'bootstrap'
  ? props.document.bootstrap : props.document.routes[props.scope.routeId]?.route);
const node = computed(() => machine.value?.nodes.find((item) => item.id === props.nodeId));
const owner = computed(() => machine.value?.nodes.find((item) => item.id === node.value?.owner));
const executor = computed(() => node.value && Object.hasOwn(stageExecutorKeys, node.value.executor)
  ? node.value.executor as StageExecutor : null);
const commands = computed(() =>
  props.capabilities?.commands.filter((command) => command.filesystem.length) ?? []);
const rights = computed(() => stageRightsPreset(node.value?.policy, node.value?.fanout));
const loopStage = computed(() => stageFailureManagedByLoop(machine.value?.loop, props.nodeId));
const failure = computed(() => node.value && machine.value
  ? stageFailurePreset(node.value, routeStageOrder(machine.value)) : null);
const returnTargets = computed(() => machine.value && (!machine.value.loop || executor.value === 'gate')
  ? stageReturnTargets(machine.value, props.nodeId) : []);
const parallelAllowed = computed(() => node.value?.policy?.filesystem === 'state-only');
const selfFixAllowed = computed(() => !machine.value?.loop && executor.value === 'agent'
  && node.value?.policy?.filesystem === 'workspace-write' && Boolean(node.value.retry));
const currentLabel = computed(() => node.value?.label ?? '');
const currentWork = computed(() => {
  if (executor.value === 'command') {
    return node.value?.commandId ?? '';
  }
  if (executor.value === 'gate') {
    return node.value?.description ?? '';
  }

  return stageInstruction(props.document, props.scope, props.nodeId);
});
const typeIssues = computed(() => pendingType.value
  ? changeNodeExecutor(plainRouteValue(props.document), props.scope, props.nodeId, pendingType.value).issues
  : []);
const canChangeType = computed(() => pendingType.value === 'command'
  && !typeIssues.value.some((item) =>
    item.code === 'executor_change_unavailable' || item.code === 'node_missing'));

watch([() => props.document.id, () => props.scope.kind,
  () => props.scope.kind === 'route' ? props.scope.routeId : '', () => props.nodeId], () => {
  label.value = currentLabel.value;
  work.value = currentWork.value;
  pendingType.value = null;
  detailsOpen.value = false;
  issue.value = '';
}, { immediate: true });
watch(currentLabel, (value) => {
  label.value = value;
});
watch(currentWork, (value) => {
  work.value = value;
});

/**
 * Передаёт полный снимок в общую историю черновика.
 * Ошибка команды остаётся рядом с редактируемым полем.
 */
function apply(result: RouteCommandResult, input: RouteDraft): boolean {
  issue.value = result.issues[0]?.message ?? '';

  if (result.draft === input) {
    return false;
  }

  emit('change', result.draft);

  return true;
}

function saveLabel(): void {
  const name = label.value ?? '';

  if (name !== currentLabel.value) {
    const input = plainRouteValue(props.document);

    apply(setNodeLabel(input, props.scope, props.nodeId, name), input);
  }
}

function chooseType(value: string): void {
  pendingCommand.value = '';
  pendingType.value = value !== executor.value && Object.hasOwn(stageExecutorKeys, value)
    ? value as StageExecutor : null;
}

/**
 * Команда выбирается только из актуальных возможностей профиля.
 * При подтверждении смены типа выбор и последствия дают один шаг истории.
 */
function saveCommand(id: string, changeType = false): void {
  const command = commands.value.find((item) => item.id === id);

  if (!command || (!changeType && id === currentWork.value)) {
    return;
  }

  const input = plainRouteValue(props.document);

  if (apply(setStageCommand(input, props.scope, props.nodeId, command, changeType), input)) {
    pendingType.value = null;
  }
}

function changeWork(value: string): void {
  if (executor.value === 'command') {
    saveCommand(value);
  } else {
    work.value = value;
  }
}

/**
 * Применяет текст при выходе из поля или с клавиатуры.
 * Команды сохраняются сразу и не используют локальный текстовый буфер.
 */
function saveWork(): void {
  if (work.value === currentWork.value || pendingType.value || executor.value === 'command') {
    return;
  }

  const input = plainRouteValue(props.document);
  const result = executor.value === 'gate'
    ? setNodeDescription(input, props.scope, props.nodeId, work.value)
    : setStageInstruction(input, props.scope, props.nodeId, work.value);

  apply(result, input);
}

/**
 * Согласует права с наличием файловой политики и выбранной команды.
 * Режим стенда использует браузер и доступен только агенту.
 */
function canUseRights(preset: RightsPreset): boolean {
  const { policy } = stageRightsFields(preset);

  if (executor.value === 'command') {
    const command = commands.value.find((item) => item.id === node.value?.commandId);

    return preset !== 'stand' && Boolean(command?.filesystem.includes(policy.filesystem));
  }

  return !props.capabilities || (props.capabilities.filesystem.includes(policy.filesystem)
    && (preset !== 'stand' || props.capabilities.timeoutClasses.includes('browser')));
}

function changeRights(preset: RightsPreset, executors = rights.value?.executors ?? 1): void {
  if (!canUseRights(preset) || (rights.value?.preset === preset && rights.value.executors === executors)) {
    return;
  }

  const input = plainRouteValue(props.document);

  apply(setStageRights(input, props.scope, props.nodeId, { preset, executors }), input);
}

function changeCount(count: number): void {
  if (rights.value && parallelAllowed.value) {
    changeRights(rights.value.preset, count);
  }
}

function changeExecutorCount(event: Event): void {
  const value = Number((event.target as HTMLInputElement).value);

  if (value >= 2 && value <= 16) {
    changeCount(value);
  }
}

/**
 * Сразу задаёт ближайшую цель при выборе возврата.
 * Конкретную более раннюю цель можно выбрать в соседнем поле.
 */
function changeFailure(preset: FailurePreset, targetId = returnTargets.value[0]?.id): void {
  const input = plainRouteValue(props.document);

  apply(setStageFailure(input, props.scope, props.nodeId, { preset, targetId }), input);
}

/**
 * Сопоставляет путь отчёта проверки с видимым контролом текущего этапа.
 * Переход по исходу раскрывает подробности перед переводом фокуса.
 */
async function focusIssue(issue?: RouteEditorIssue | null): Promise<void> {
  if (issue?.nodeId !== props.nodeId || issue.scope !== props.scope.kind
    || (props.scope.kind === 'route' && issue.routeId !== props.scope.routeId)) {
    return;
  }

  const parts = issue.path.split('/');
  const fieldIndex = parts.indexOf('nodes') + 2;
  const field = parts[fieldIndex] ?? '';
  const outcome = parts[fieldIndex + 1];
  const fields = new Map([
    ['label', 'node-label'],
    ['description', 'stage-work-text'],
    ['commandId', 'stage-work-command'],
    ['executor', 'executor-type'],
    ['policy', 'stage-rights'],
    ['fanout', 'stage-rights'],
    ['retry', 'stage-failure'],
    ['onFailure', 'stage-failure'],
  ]);
  const transition = (field === 'on' || field === 'onFailure') && outcome;
  const controlId = transition ? `action-${field}-${outcome}` : fields.get(field);

  if (transition) {
    detailsOpen.value = true;
  }

  await nextTick();

  if (props.focusedIssue !== issue || props.nodeId !== issue.nodeId || !inspector.value) {
    return;
  }

  const controls = inspector.value.querySelectorAll<HTMLElement>('[data-test]:not([hidden])');
  const control = [...controls].find((element) => element.dataset.test === controlId);

  (control ?? inspector.value).focus();
}

watch([() => props.focusedIssue, () => props.nodeId], ([issue]) => void focusIssue(issue), {
  immediate: true,
});

/**
 * Читает эффективную модель только при раскрытии подробностей.
 * Старый ответ не попадёт в карточку другого этапа.
 */
async function loadPolicy(profile: string, runKey?: string): Promise<void> {
  const request = ++policyRequest;

  effectivePolicy.value = null;
  policyLoading.value = Boolean(runKey);

  if (!runKey) {
    return;
  }

  try {
    const result = await routesApi.effectivePolicy(profile, runKey);

    if (request === policyRequest && result?.runKey === runKey) {
      effectivePolicy.value = result;
    }
  } catch {
    // Недоступность политики оставляет форму этапа доступной.
  } finally {
    if (request === policyRequest) {
      policyLoading.value = false;
    }
  }
}

watch([() => props.document.profile, () => detailsOpen.value ? node.value?.runKey : undefined],
  ([profile, runKey]) => void loadPolicy(profile, runKey));
onUnmounted(() => {
  policyRequest += 1;
});
</script>

<style scoped>
.route-node-inspector__form,
.route-node-inspector__work,
.route-node-inspector__parallel {
  display: grid;
  gap: 12px;
}

.route-node-inspector__form > p,
.route-node-inspector__work > p {
  margin: 0;
}

.route-node-inspector__open-prompt {
  justify-self: start;
}

.route-node-inspector__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
