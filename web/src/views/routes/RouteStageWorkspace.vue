<template>
  <div class="route-editor-workspace__main">
    <RouteCanvas :document="document" :scope="scope" :selected-node-id="selectedNodeId"
                 :focused-issue="focusedIssue" :highlight-selected-edges="highlighted === selectedNodeId"
                 @add-at="openAdd" @select-node="emit('select-node', $event)" @change="emit('change', $event)" />
    <div class="route-editor-workspace__stages">
      <RouteStageList :document="document" :scope="scope" :selected-node-id="selectedNodeId"
                      @select-node="emit('select-node', $event)" @change="emit('change', $event)" />
    </div>
    <RouteAddNodeDialog v-if="addPoint" :roles="roleCatalog" :commands="editorCapabilities.commands"
                        :targets="returnTargets" :loop="Boolean(machine?.loop)" :loading="rolesLoading"
                        :error="rolesError" :command-error="addIssue" @close="closeAdd"
                        @retry="loadRoles" @choose="applyAdd" />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';

import type { RouteDraft, RouteEditorInfo, RouteEditorIssue }
  from '../../../../shared/pipeline/routesEditorContracts.ts';
import type { StageRoleTemplate } from '../../../../shared/pipeline/routeStageWizardContracts.ts';
import { routesApi } from '../../shared/routesApi.ts';
import RouteAddNodeDialog from './RouteAddNodeDialog.vue';
import RouteCanvas from './RouteCanvas.vue';
import RouteStageList from './RouteStageList.vue';
import { leftCanvasNeighbour, plainRouteValue } from './routeCanvasGeometry.ts';
import { addNodeAtPoint, canvasGraph, stageReturnTargets } from './routeCommands.ts';
import type { NodeCanvasPoint, RouteCommandScope } from './routeCommands.ts';
import type { StageExecutor } from './routeLabels.ts';

const props = defineProps<{
  profile: string;
  document: RouteDraft;
  scope: RouteCommandScope;
  selectedNodeId?: string;
  focusedIssue?: RouteEditorIssue | null;
  capabilities: RouteEditorInfo['capabilities'] | null;
}>();
const emit = defineEmits<{
  change: [document: RouteDraft];
  'select-node': [value: { scope: RouteCommandScope; nodeId: string }];
}>();

const fallbackCapabilities: RouteEditorInfo['capabilities'] = {
  schema: 1,
  commands: [],
  contextSections: [],
  filesystem: ['state-only'],
  timeoutClasses: [],
  retryStrategies: [],
};
const highlighted = ref('');
const addPoint = ref<NodeCanvasPoint | null>(null);
const selectedAnchor = ref('');
const roleCatalog = ref<StageRoleTemplate[]>([]);
const rolesLoading = ref(false);
const rolesError = ref(false);
const addIssue = ref('');
let roleRequest = 0;

const machine = computed(() => props.scope.kind === 'route'
  ? props.document.routes[props.scope.routeId]?.route : null);
const editorCapabilities = computed(() => props.capabilities ?? fallbackCapabilities);
const anchor = computed(() => {
  if (selectedAnchor.value && machine.value?.nodes.some((node) =>
    node.id === selectedAnchor.value && node.executor !== 'status')) {
    return selectedAnchor.value;
  }

  const graph = addPoint.value && canvasGraph(props.document, props.scope);

  return graph && addPoint.value ? leftCanvasNeighbour(graph, addPoint.value) : null;
});
const returnTargets = computed(() => machine.value && anchor.value
  ? stageReturnTargets(machine.value, anchor.value, true) : []);

/**
 * Закрытие отменяет право позднего ответа менять диалог следующего открытия.
 * Данные черновика и применённая история этим действием не затрагиваются.
 */
function closeAdd(): void {
  roleRequest += 1;
  addPoint.value = null;
  selectedAnchor.value = '';
  rolesLoading.value = false;
  rolesError.value = false;
  addIssue.value = '';
}

/**
 * Запрос образцов не блокирует свою инструкцию, команду или решение человека.
 * Поколение отсекает ответ после закрытия диалога или смены адресата.
 */
async function loadRoles(): Promise<void> {
  const request = ++roleRequest;

  roleCatalog.value = [];
  rolesLoading.value = true;
  rolesError.value = false;

  try {
    const catalog = await routesApi.stageRoles(props.profile);

    if (request === roleRequest) {
      roleCatalog.value = catalog.roles;
    }
  } catch {
    if (request === roleRequest) {
      rolesError.value = true;
    }
  } finally {
    if (request === roleRequest) {
      rolesLoading.value = false;
    }
  }
}

/**
 * Фиксирует место вставки и отдельно загружает текстовые образцы.
 * Кнопка задаёт опору выбранным этапом, фон схемы задаёт её геометрией.
 */
function openAdd(point: NodeCanvasPoint, nodeId?: string): void {
  if (props.scope.kind !== 'route') {
    return;
  }

  addPoint.value = point;
  selectedAnchor.value = nodeId ?? '';
  void loadRoles();
}

/**
 * Вставляет один узел через штатную команду вместе с его переходами и текстом.
 * Проблема возвращается в открытый диалог, успех формирует один шаг истории.
 */
function applyAdd(executor: StageExecutor, work: string, returnTargetId: string): void {
  if (!addPoint.value) {
    return;
  }

  const stage = {
    executor,
    work,
    returnTargetId,
  };
  const input = plainRouteValue(props.document);
  const result = addNodeAtPoint(input, props.scope, addPoint.value, stage,
    editorCapabilities.value, anchor.value ?? undefined);
  const issue = result.issues[0];

  if (issue) {
    addIssue.value = issue.message;

    return;
  }

  const created = result.createdNodeIds[0];

  if (result.draft !== input && created) {
    closeAdd();
    highlighted.value = created;
    emit('change', result.draft);
    emit('select-node', { scope: props.scope, nodeId: created });
  }
}

watch(() => props.selectedNodeId, (nodeId, previous) => {
  if (previous === highlighted.value && nodeId !== highlighted.value) {
    highlighted.value = '';
  }
});
// Автосохранение заменяет снимок и перерисовывает область прежнего маршрута.
// Сравниваем адрес по значениям, чтобы открытая форма сохраняла ввод.
watch([
  () => props.profile,
  () => props.document.id,
  () => props.document.state,
  () => props.scope.kind === 'route' ? props.scope.routeId : null,
], closeAdd);
onBeforeUnmount(closeAdd);
</script>

<style scoped>
.route-editor-workspace__stages {
  min-width: 0;
  min-height: 0;
  overflow: auto;
}
</style>
