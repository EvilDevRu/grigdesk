<template>
  <section data-test="route-change-summary" :aria-label="t('core.routePublishChanges')">
    <p v-if="!summary.length">{{ t('core.routeIspolnyaemyyKatalogNeIzmenilsya') }}</p>
    <ul v-else class="route-change-summary" role="list">
      <li v-for="(item, index) in summary" :key="index">
        <div class="route-change-summary__heading">
          <RouteDialogIcon :name="item.kind" :data-change="item.kind" />
          <strong>{{ item.heading }}</strong>
        </div>
        <ul v-if="item.details.length" role="list">
          <li v-for="(detail, line) in item.details" :key="line" class="route-change-summary__line">
            <RouteDialogIcon :name="detail.kind" :data-change="detail.kind" />
            <span>{{ detail.text }}</span>
          </li>
        </ul>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue';

import { canonicalJson } from '../../../../shared/lib/canonicalJson.ts';
import { isRecord, recordOrEmpty } from '../../../../shared/lib/objects.ts';
import type { RouteCompareChange } from '../../../../shared/pipeline/routesEditorContracts.ts';
import { t } from '../../ui';
import RouteDialogIcon from './RouteDialogIcon.vue';
import { stageExecutorKeys } from './routeLabels.ts';

const props = defineProps<{ changes: RouteCompareChange[] }>();

const routeKeys = {
  added: 'core.routePublishRouteAdded',
  removed: 'core.routePublishRouteRemoved',
  changed: 'core.routePublishRouteChanged',
} as const;
const bootstrapKeys = {
  added: 'core.routePublishBootstrapAdded',
  removed: 'core.routePublishBootstrapRemoved',
  changed: 'core.routePublishBootstrapChanged',
} as const;
const groupKeys = {
  instruction: 'core.routePublishFieldInstruction',
  rights: 'core.routePublishFieldRights',
  transitions: 'core.routePublishFieldTransitions',
  name: 'core.routePublishFieldName',
  description: 'core.routePublishFieldDescription',
  order: 'core.routePublishFieldOrder',
} as const;

type FieldGroup = keyof typeof groupKeys;
type ChangeLine = { kind: RouteCompareChange['kind']; text: string };

const changedNodeKeys = {
  commandId: 'core.routePublishStageCommandChanged',
  executor: 'core.routePublishStageTypeChanged',
} as const;
const executorKeys: Record<string, Parameters<typeof t>[0] | undefined> = {
  ...stageExecutorKeys,
  status: 'core.codeReviewFilterStatus',
};

const nodeGroups = new Map<string, FieldGroup>([
  ['prompt', 'instruction'],
  ['policy', 'rights'],
  ['fanout', 'rights'],
  ['retry', 'rights'],
  ['label', 'name'],
  ['description', 'description'],
]);

const summary = computed(() => props.changes.map(summarize));

function machineAt(change: RouteCompareChange, snapshot: unknown): Record<string, unknown> {
  return recordOrEmpty(recordOrEmpty(snapshot)[change.scope === 'route' ? 'route' : 'bootstrap']);
}

function nodesAt(machine: Record<string, unknown>): Map<string, Record<string, unknown>> {
  const nodes = Array.isArray(machine.nodes) ? machine.nodes.filter(isRecord) : [];

  return new Map(nodes.flatMap((node) => typeof node.id === 'string' ? [[node.id, node]] : []));
}

/**
 * Подписывает значения смены команды и типа этапа.
 * Известные типы переводятся, а идентификаторы команд показываются как в профиле.
 */
function changeValue(field: keyof typeof changedNodeKeys, value: unknown): string {
  if (typeof value !== 'string' || !value) {
    return t('core.routeNeUkazan');
  }

  const key = field === 'executor' && Object.hasOwn(executorKeys, value) ? executorKeys[value] : undefined;

  return key ? t(key) : value;
}

/**
 * Относит серверные JSON Pointer и пути с индексами узлов к понятным группам.
 * Индекс нужен только для пути, идентичность этапа берётся из двух снимков.
 */
function groupAt(path: string): FieldGroup | undefined {
  const parts = path.startsWith('/') ? path.split('/').filter(Boolean)
    : path.replace(/\[(\d+)\]/g, '.$1').split('.');
  const nodeIndex = parts.indexOf('nodes');

  if (nodeIndex >= 0) {
    return nodeGroups.get(parts[nodeIndex + 2] ?? '');
  }
  if (parts.includes('prompts')) {
    return 'instruction';
  }
  if (parts.includes('sequence') || parts.includes('entry')) {
    return 'order';
  }
  if (parts.includes('escalation')) {
    return 'transitions';
  }
  if (parts.includes('title')) {
    return 'name';
  }
}

/**
 * Считает переходы по паре типа исхода и его имени, сохраняя идентичность этапа.
 * Сводка показывает числа добавленных, удалённых и изменённых переходов.
 */
function transitionDetails(name: string, before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined): ChangeLine[] {
  const counts = {
    added: 0,
    removed: 0,
    changed: 0,
  };

  for (const field of ['on', 'onFailure']) {
    const oldEdges = recordOrEmpty(before?.[field]);
    const newEdges = recordOrEmpty(after?.[field]);

    for (const key of new Set([...Object.keys(oldEdges), ...Object.keys(newEdges)])) {
      const oldEdge = oldEdges[key] ?? null;
      const newEdge = newEdges[key] ?? null;

      if (canonicalJson(oldEdge) !== canonicalJson(newEdge)) {
        counts[oldEdge === null ? 'added' : newEdge === null ? 'removed' : 'changed'] += 1;
      }
    }
  }

  const details: ChangeLine[] = [];

  if (counts.added) {
    details.push({
      kind: 'added',
      text: t('core.routeTransitionsAdded', { stage: name, count: counts.added }),
    });
  }
  if (counts.removed) {
    details.push({
      kind: 'removed',
      text: t('core.routeTransitionsRemoved', { stage: name, count: counts.removed }),
    });
  }
  if (counts.changed) {
    details.push({
      kind: 'changed',
      text: t('core.routeTransitionsChanged', { stage: name, count: counts.changed }),
    });
  }

  return details;
}

/**
 * Сравнивает этапы по ID, потому что серверный diff массивов сравнивает позиции.
 * Вставка между двумя этапами не превращает сместившиеся позиции в лишние изменения.
 */
function stageDetails(before: Map<string, Record<string, unknown>>,
  after: Map<string, Record<string, unknown>>): ChangeLine[] {
  const details: ChangeLine[] = [];

  for (const [id, stage] of after) {
    const name = typeof stage.label === 'string' && stage.label || id;
    const previous = before.get(id);

    if (!previous) {
      details.push({ kind: 'added', text: t('core.routePublishStageAdded', { stage: name }) });
      details.push(...transitionDetails(name, undefined, stage));

      continue;
    }

    details.push(...transitionDetails(name, previous, stage));

    const groups = new Set<FieldGroup>();

    for (const [field, group] of nodeGroups) {
      if (canonicalJson(previous[field] ?? null) !== canonicalJson(stage[field] ?? null)) {
        groups.add(group);
      }
    }

    if (groups.size) {
      details.push({
        kind: 'changed',
        text: t('core.routePublishStageFields', {
          stage: name,
          fields: [...groups].map((group) => t(groupKeys[group])).join(', '),
        }),
      });
    }

    for (const field of ['commandId', 'executor'] as const) {
      if ((previous[field] ?? null) !== (stage[field] ?? null)) {
        details.push({
          kind: 'changed',
          text: t(changedNodeKeys[field], {
            stage: name,
            before: changeValue(field, previous[field]),
            after: changeValue(field, stage[field]),
          }),
        });
      }
    }
  }

  for (const [id, stage] of before) {
    if (!after.has(id)) {
      const name = typeof stage.label === 'string' && stage.label || id;

      details.push({ kind: 'removed', text: t('core.routePublishStageRemoved', { stage: name }) });
      details.push(...transitionDetails(name, stage, undefined));
    }
  }

  return details;
}

/**
 * Собирает заголовок и короткие пункты каталога без служебных полей.
 * Отдельные изменения текстовых файлов попадают в общую группу инструкций маршрута.
 */
function summarize(change: RouteCompareChange) {
  const before = machineAt(change, change.before);
  const after = machineAt(change, change.after);
  const oldNodes = nodesAt(before);
  const newNodes = nodesAt(after);
  const title = after.title ?? before.title ?? change.routeId;
  const heading = change.scope === 'route'
    ? t(routeKeys[change.kind], { title: typeof title === 'string' ? title : '' })
    : t(bootstrapKeys[change.kind]);
  const details = stageDetails(oldNodes, newNodes);
  const groups = new Set<FieldGroup>();

  for (const field of change.fields ?? []) {
    const group = groupAt(field.path);
    const fromNode = /(?:^|[/.])nodes(?:[/.]|\[)/.test(field.path);

    if (group && (!fromNode || (!oldNodes.size && !newNodes.size))) {
      groups.add(group);
    }
  }

  if (groups.size) {
    details.push({
      kind: 'changed',
      text: t('core.routePublishRouteFields', {
        fields: [...groups].map((group) => t(groupKeys[group])).join(', '),
      }),
    });
  }

  return {
    kind: change.kind,
    heading,
    details,
  };
}
</script>

<style scoped>
.route-change-summary,
.route-change-summary ul {
  display: grid;
  gap: 6px;
  list-style: none;
  padding: 0;
  margin: 0;
}

.route-change-summary > li {
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
}

.route-change-summary ul {
  margin-block-start: 8px;
  padding-inline-start: 8px;
}

.route-change-summary__heading,
.route-change-summary__line {
  display: flex;
  align-items: baseline;
  gap: 8px;
  overflow-wrap: anywhere;
}

.route-change-summary__heading svg,
.route-change-summary__line svg {
  align-self: flex-start;
  margin-block-start: 2px;
  font-size: var(--font-xl);
}

.route-change-summary [data-change='added'] {
  color: var(--good);
}

.route-change-summary [data-change='removed'] {
  color: var(--bad);
}

.route-change-summary [data-change='changed'] {
  color: var(--accent);
}
</style>
