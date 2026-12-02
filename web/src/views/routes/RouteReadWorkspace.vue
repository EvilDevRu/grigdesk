<template>
  <section v-if="document" class="route-reader">
    <div class="route-reader__tools">
      <UiTabs :model-value="tab" :label="t('core.routeOblastMarshruta')" size="compact"
              @update:model-value="$emit('tab', String($event))">
        <UiTab value="graph" controls="route-read-graph">{{ t('core.routeShema2') }}</UiTab>
        <UiTab value="json" controls="route-read-json">JSON</UiTab>
        <UiTab value="simulation" controls="route-read-simulation">{{ t('core.routeProbnyyStsenariy') }}</UiTab>
      </UiTabs>
    </div>
    <section v-if="tab === 'json'" id="route-read-json" class="route-reader__json">
      <UiButton data-test="route-copy-json" @click="copyJson">{{ t('core.routeCopyJson') }}</UiButton>
      <span v-if="copyState" role="status">{{ copyState }}</span>
      <div v-if="focusedPath" ref="focusTarget" class="route-reader__field mono" tabindex="-1">
        {{ focusedPath }}<pre v-if="focusedValue !== undefined">{{ format(focusedValue) }}</pre>
      </div>
      <pre tabindex="0" data-test="route-readonly-json">{{ json }}</pre>
    </section>
    <section v-else-if="tab === 'simulation'" id="route-read-simulation" class="route-reader__section">
      <UiInlineMessage v-if="store.simulationError" tone="danger">{{ store.simulationError }}</UiInlineMessage>
      <RouteSimulation :document="document" :simulation="store.simulation" @start="startRouteSimulation"
                       @step="stepRouteSimulation" @approve="approveRouteSimulation" />
    </section>
    <section v-else id="route-read-graph" class="route-reader__split">
      <div v-if="machine" class="route-reader__stages">
        <form class="route-reader__search" @submit.prevent="searchNode">
          <UiSearchInput v-model="search" :label="t('core.routeNaytiEtap')"
                         :placeholder="t('core.routeNaytiEtap')" size="compact" />
        </form>
        <div class="route-reader__zoom" :aria-label="t('core.routeMasshtabShemy')">
          <UiButton compact :aria-label="t('core.routeUmenshitMasshtab')" :disabled="scale <= 0.5"
                    @click="scale = Math.max(0.5, scale / 1.25)">−</UiButton>
          <UiButton compact :aria-label="t('core.routeMasshtab100')" @click="scale = 1">100%</UiButton>
          <UiButton compact :aria-label="t('core.routeUvelichitMasshtab')" :disabled="scale >= 2"
                    @click="scale = Math.min(2, scale * 1.25)">+</UiButton>
          <UiButton compact @click="fitGraph">{{ t('core.routePokazatVse') }}</UiButton>
        </div>
        <div ref="viewport" class="route-reader__canvas">
          <FactoryGraph v-if="graph" :graph="graph" reference interactive keep-positions
                        :selected-node="nodeId || null" :scale="scale" @node="selectGraphNode" />
        </div>
        <h3>{{ t('core.routeEtapy') }}</h3>
        <ol class="route-reader__stage-list" :aria-label="t('core.routeSpisokEtapovMarshruta')">
          <li v-for="stage in stages" :key="stage.id">
            <UiSelectableRow :selected="stage.id === nodeId" :data-test="`stage-select-${stage.id}`"
                             @select="$emit('node', stage.id)">
              <span>{{ stage.label || stage.id }}</span>
              <small>{{ executorName(stage.executor) }} · {{ stage.id }}</small>
            </UiSelectableRow>
          </li>
        </ol>
      </div>
      <section class="route-reader__inspector" data-test="route-readonly-inspector">
        <h3>{{ t('core.routeSvoystvaEtapa') }}</h3>
        <template v-if="node">
          <p><strong>{{ node.label || node.id }}</strong> · {{ executorName(node.executor) }}</p>
          <p v-if="node.description">{{ node.description }}</p>
          <p v-if="node.runKey" class="mono">{{ node.runKey }}</p>
          <div v-if="focusedPath" ref="focusTarget" class="route-reader__field mono" tabindex="-1">
            {{ focusedPath }}<pre v-if="focusedValue !== undefined">{{ format(focusedValue) }}</pre>
          </div>
          <dl v-if="node.commandId || node.owner || node.policy">
            <template v-if="node.commandId">
              <dt>{{ t('core.routeKomandaProekta') }}</dt><dd>{{ node.commandId }}</dd>
            </template>
            <template v-if="node.owner">
              <dt>{{ t('core.routeStageOwner') }}</dt><dd>{{ node.owner }}</dd>
            </template>
            <template v-if="node.policy">
              <dt>{{ t('core.routeStagePolicy') }}</dt><dd><pre>{{ format(node.policy) }}</pre></dd>
            </template>
          </dl>
          <details v-if="node.on || node.onFailure" class="ui-workspace-disclosure">
            <summary>{{ t('core.routePublishFieldTransitions') }}</summary>
            <pre>{{ format(node.on) }}</pre>
            <pre v-if="node.onFailure">{{ format(node.onFailure) }}</pre>
          </details>
          <details v-if="policy" class="ui-workspace-disclosure">
            <summary>{{ t('core.chatOptionModel') }}</summary>
            <pre>{{ format(policy) }}</pre>
          </details>
          <details v-if="blocks.length" class="ui-workspace-disclosure">
            <summary>{{ t('core.routeStageInstructions') }}</summary>
            <section v-for="block in blocks" :key="block.file">
              <h4>{{ block.file }}</h4>
              <ChatMarkdown :text="prompts[block.file] ?? ''" />
            </section>
          </details>
          <RoutePromptPreview v-if="node.executor === 'agent'" :result="store.promptPreview?.nodeId === nodeId ? store.promptPreview.result : null"
                              :stale="false" :busy="store.promptPreviewBusy" @request="preview" />
          <UiInlineMessage v-if="store.promptPreviewError" tone="danger">
            {{ store.promptPreviewError }}
          </UiInlineMessage>
        </template>
        <p v-else>{{ t('core.routeVyberiteEtapNaSheme') }}</p>
      </section>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';

import { isRecord } from '../../../../shared/lib/objects.ts';
import { buildRouteGraph } from '../../../../shared/pipeline/routeGraphView.ts';
import type { FactoryGraphData } from '../../../../shared/pipeline/factoryGraphContracts.ts';
import type { RouteDraft, RouteEffectivePolicy } from '../../../../shared/pipeline/routesEditorContracts.ts';
import { previewRoutePrompt } from '../../actions/routes/preview.ts';
import { approveRouteSimulation, startRouteSimulation, stepRouteSimulation }
  from '../../actions/routes/simulation.ts';
import { writeClipboardText } from '../../shared/clipboard.ts';
import { routesApi } from '../../shared/routesApi.ts';
import { useRoutesStore } from '../../stores/routes.ts';
import {
  UiButton, UiInlineMessage, UiSearchInput, UiSelectableRow, UiTab, UiTabs, t,
} from '../../ui';
import ChatMarkdown from '../chat/ChatMarkdown.vue';
import FactoryGraph from '../pipeline/FactoryGraph.vue';
import { stageExecutorKeys } from './routeLabels.ts';
import RoutePromptPreview from './RoutePromptPreview.vue';
import RouteSimulation from './RouteSimulation.vue';

const props = defineProps<{
  document: RouteDraft | null;
  publishedGraph: FactoryGraphData | null;
  routeId: string;
  nodeId: string;
  bootstrap: boolean;
  tab: string;
  focusedPath: string;
}>();
const emit = defineEmits<{ node: [id: string]; tab: [tab: string] }>();
const store = useRoutesStore();
const scale = ref(1);
const search = ref('');
const viewport = ref<HTMLElement | null>(null);
const copyState = ref('');
const focusTarget = ref<HTMLElement | null>(null);
const policy = ref<RouteEffectivePolicy | null>(null);
const bundle = computed(() => props.document?.routes[props.routeId]);
const machine = computed(() => props.bootstrap ? props.document?.bootstrap : bundle.value?.route);
const prompts = computed(() => (props.bootstrap
  ? props.document?.bootstrapPrompts : bundle.value?.prompts) ?? {});
const stages = computed(() => {
  const source = machine.value;

  if (!source) {
    return [];
  }

  const sequence = [...(source.sequence.bootstrap ?? []), ...(source.sequence.main ?? []),
    ...(source.sequence.tail ?? [])];
  const nodes = new Map(source.nodes.map((entry) => [entry.id, entry]));

  return [...new Set([...sequence, ...nodes.keys()])].flatMap((id) => nodes.get(id) ?? []);
});
const node = computed(() => stages.value.find((stage) => stage.id === props.nodeId));
const blocks = computed(() => node.value?.prompt?.blocks ?? []);
const json = computed(() => format(props.document));
const graph = computed(() => {
  const source = machine.value;

  if (!source) {
    return null;
  }
  if (props.publishedGraph && !props.bootstrap) {
    return props.publishedGraph;
  }

  return buildRouteGraph({
    ...source,
    entry: source.entry ?? undefined,
    sequence: {
      main: (props.bootstrap ? source.sequence.bootstrap : source.sequence.main) ?? [],
      tail: props.bootstrap ? [] : source.sequence.tail ?? [],
    },
  }, props.bootstrap ? 'bootstrap' : props.routeId, {
    workspaceMode: 'shared',
    outcomeLabels: 'all',
    routeChoices: props.bootstrap,
    nodeIds: true,
    positions: readPositions(),
  });
});

const focusedValue = computed(() => props.focusedPath.split('/').slice(1)
  .reduce<unknown>((value, part) => {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
    const record = value as Record<string, unknown> | null;

    return record && typeof record === 'object' && Object.hasOwn(record, key) ? record[key] : undefined;
  }, props.document));

/**
 * Учитывает существующие координаты старых черновиков в пределах открытой области.
 * Отсутствующие или повреждённые координаты оставляют автоматическую раскладку.
 */
function readPositions(): Record<string, [number, number]> {
  const positions: Record<string, [number, number]> = {};
  const prefix = props.bootstrap ? 'b:' : `r:${props.routeId}:`;

  for (const stage of stages.value) {
    const raw = props.document?.presentation[`${prefix}${stage.id}`];

    if (stage.executor !== 'status' && isRecord(raw) && typeof raw.x === 'number'
      && typeof raw.y === 'number' && Number.isFinite(raw.x) && Number.isFinite(raw.y)) {
      positions[stage.id] = [raw.x, raw.y];
    }
  }

  return positions;
}

const format = (value: unknown) => JSON.stringify(value ?? {}, null, 2);
const executorName = (executor: string) => Object.hasOwn(stageExecutorKeys, executor)
  ? t(stageExecutorKeys[executor as keyof typeof stageExecutorKeys]) : executor;

watch([() => props.focusedPath, () => props.tab, () => props.nodeId], async () => {
  await nextTick();
  focusTarget.value?.focus();
});
watch([() => props.document?.profile, () => node.value?.runKey], async ([profile, runKey], _old, cleanup) => {
  let stale = false;

  cleanup(() => {
    stale = true;
  });

  policy.value = null;
  store.promptPreview = null;

  if (profile && runKey) {
    const result = await routesApi.effectivePolicy(profile, runKey).catch(() => null);

    if (!stale) {
      policy.value = result;
    }
  }
});

/**
 * Подгоняет общую схему под ширину панели в пределах читаемого масштаба.
 * Натуральный размер берётся из уже рассчитанного viewBox.
 */
function fitGraph(): void {
  const svg = viewport.value?.querySelector('svg.graph');
  const width = Number(svg?.getAttribute('viewBox')?.split(' ')[2]);
  const available = (viewport.value?.clientWidth ?? 0) - 24;

  if (width && available > 0) {
    scale.value = Math.max(0.5, Math.min(1, available / width));
  }
}

/**
 * Выбирает первый подходящий этап по названию, ID или ключу запуска.
 * Список и схема используют одну точку выбора инспектора.
 */
function searchNode(): void {
  const term = search.value.trim().toLocaleLowerCase();
  const match = term && stages.value.find((stage) => [stage.id, stage.label, stage.runKey]
    .some((value) => value?.toLocaleLowerCase().includes(term)));

  if (match) {
    emit('node', match.id);
  }
}

function selectGraphNode(stage: { id?: string; originId?: string | null }): void {
  const id = stage.originId || stage.id;

  if (id && stages.value.some((entry) => entry.id === id)) {
    emit('node', id);
  }
}

async function copyJson(): Promise<void> {
  copyState.value = await writeClipboardText(json.value)
    ? t('core.routeJsonCopied') : t('core.routeJsonCopyFailed');
}

/**
 * Передаёт в предпросмотр выбранный этап точной показанной ревизии.
 * Подстановка контекста выполняется штатным движком без запуска этапа.
 */
function preview(context: Record<string, unknown>): void {
  void previewRoutePrompt({
    scope: props.bootstrap ? 'bootstrap' : 'route',
    routeId: props.bootstrap ? null : props.routeId,
    nodeId: props.nodeId,
    context,
  });
}
</script>

<style scoped>
.route-reader { min-width: 0; }
.route-reader__tools { border-bottom: 1px solid var(--line); }
.route-reader__section, .route-reader__json { padding: 12px; }
.route-reader__split { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(230px, 1fr); }
.route-reader__stages, .route-reader__inspector { padding: 12px; min-width: 0; }
.route-reader__inspector { border-left: 1px solid var(--line); overflow-wrap: anywhere; }
.route-reader__canvas { overflow: auto; min-height: 7rem; max-height: 40vh; }
.route-reader__zoom { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 4px; }
.route-reader__stage-list { margin: 0; padding: 0; list-style: none; }
.route-reader__stage-list small { margin-left: auto; color: var(--ink-mid); }
.route-reader__field, pre { white-space: pre-wrap; overflow-wrap: anywhere; }
.route-reader__inspector dd { margin: 0 0 8px; }
.route-reader__inspector pre { margin: 6px 0; }
@container route-work (max-width: 660px) {
  .route-reader__split { grid-template-columns: minmax(0, 1fr); }
  .route-reader__inspector { border-left: 0; border-top: 1px solid var(--line); }
}
</style>
