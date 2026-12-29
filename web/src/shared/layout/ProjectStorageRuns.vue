<template>
  <div class="runs" data-runs-list>
    <h3 v-if="interrupted">{{ t('core.storeInterruptedRuns') }}</h3>
    <div v-else class="toolbar">
      <UiButton v-for="key in actions" :key="key" size="compact" :pressed="action === key"
                :tone="action === key ? 'accent' : 'neutral'" :disabled="disabled"
                :data-action="key" @click="emit('action', key)">
        {{ actionLabels[key] }}
      </UiButton>
    </div>
    <p>{{ interrupted ? t('core.storeInterruptedHint') : actionHints[action] }}</p>
    <div class="toolbar">
      <UiButton v-if="available.length" size="compact" variant="text"
                :disabled="disabled" data-all-shown @click="mark(available)">
        {{ marked(available) ? t('core.storeUnmarkShown') : t('core.storeMarkShown') }}
      </UiButton>
      <span v-else>{{ t('core.storeNoRuns') }}</span>
      <span class="subtle">{{ t('core.storeLinkHint') }}</span>
    </div>
    <UiInlineMessage v-if="picked.size >= MAX_STORAGE_SELECTION" tone="warning">
      {{ t('core.storeRunLimit') }}
    </UiInlineMessage>
    <section v-for="group in groups" :key="group.id" class="chat" :data-chat="group.id">
      <div class="chat-head">
        <UiButton variant="text" size="compact" wrap :aria-expanded="!collapsed.has(group.id)"
                  @click="expand(group.id)">
          <strong class="chat-title">
            <span aria-hidden="true">{{ collapsed.has(group.id) ? '▸' : '▾' }}</span>
            <bdi>{{ group.title }}</bdi>
          </strong>
        </UiButton>
        <span class="subtle">{{ t('core.storeRunCount', { count: number(group.count) }) }}</span>
        <strong>{{ size(group.bytes) }}</strong>
        <UiButton v-if="group.active.length > 1" size="compact" variant="ghost"
                  :disabled="disabled" :data-mark-group="group.id" @click="mark(group.active)">
          {{ marked(group.active) ? t('core.storeUnmarkGroup') : t('core.storeMarkGroup') }}
        </UiButton>
      </div>
      <ul v-if="!collapsed.has(group.id)">
        <li v-for="row in group.rows" :key="row.run.id" :class="{ marked: picked.has(row.run.id) }">
          <div class="run">
            <UiCheckbox :checked="picked.has(row.run.id)" :disabled="disabled || !eligible(row)
                          || picked.size >= MAX_STORAGE_SELECTION && !picked.has(row.run.id)"
                        :aria-label="row.path" :data-run="row.run.id"
                        @update:checked="emit('toggle', row, $event)" />
            <div class="info">
              <div class="toolbar">
                <strong>{{ runTime(row.run) }}</strong>
                <span v-if="row.run.pinned" class="pin">{{ t('core.storageRowPinned') }}</span>
                <code class="subtle" v-tooltip="row.path">{{ shortName(row.path) }}</code>
              </div>
              <div class="toolbar subtle">
                <span>{{ t('core.storeRunFiles', { count: number(row.run.files) }) }}</span>
                <template v-if="row.run.managed">
                  <span v-for="part in categories(row.run)" :key="part.key">
                    {{ part.title }} · {{ size(part.bytes) }}
                  </span>
                </template>
                <span v-else-if="!row.run.sharedCache">{{ t('core.storeLegacy') }}</span>
              </div>
            </div>
            <div class="numbers">
              <strong>{{ t('core.storeOccupied', { size: size(row.run.occupied) }) }}</strong>
              <span v-if="eligible(row) && deleting" class="subtle">
                {{ t('core.storeReclaim', { size: size(reclaimable(row.run)) }) }}
              </span>
            </div>
            <UiButton variant="ghost" size="compact" :pressed="expanded === row.run.id"
                      :data-browse="row.run.id"
                      @click="expanded = expanded === row.run.id ? null : row.run.id">
              {{ expanded === row.run.id ? t('core.storeCollapse') : t('core.storeOpenFolder') }}
            </UiButton>
          </div>
          <StorageRunBrowser v-if="expanded === row.run.id" :project-id="projectId"
                             :preview-id="previewId" :run-id="row.run.id" />
        </li>
      </ul>
    </section>
    <div v-if="skipped.length">
      <UiButton variant="text" size="compact" :aria-expanded="showSkipped"
                @click="showSkipped = !showSkipped">
        {{ t('core.storeSkipped') }} · {{ number(skipped.length) }}
      </UiButton>
      <ul v-if="showSkipped">
        <li v-for="row in skipped" :key="row.path">
          <bdi>{{ row.path }}</bdi>
          <span class="subtle">{{ reasonText(row.reason ?? '') }}</span>
        </li>
      </ul>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';

import {
  MAX_STORAGE_SELECTION, STORAGE_RUN_ACTIONS as actions,
  type StorageRow, type StorageRun, type StorageRunAction, type StorageRunPart,
} from '../../../../shared/runtime/storageCleanup.ts';
import { t, UiButton, UiCheckbox, UiInlineMessage, vTooltip } from '../../ui.ts';
import StorageRunBrowser from './StorageRunBrowser.vue';
import { actionHints, actionLabels, number, reasonText, runTime, size } from './storageLabels.ts';

type RunRow = StorageRow & { run: StorageRun };

const props = defineProps<{
  projectId: string;
  previewId: string;
  interrupted?: boolean;
  rows: StorageRow[];
  picked: Map<number, StorageRow>;
  action: StorageRunAction;
  disabled: boolean;
}>();
const emit = defineEmits<{
  action: [value: StorageRunAction];
  toggle: [row: StorageRow, checked: boolean];
}>();

const expanded = ref<number | null>(null);
const collapsed = ref(new Set<number>());
const showSkipped = ref(false);
const deleting = computed(() => props.action !== 'pin' && props.action !== 'unpin');
const eligible = (row: RunRow) => row.run.actions.includes(props.action);
const runs = computed(() => props.rows.filter((row): row is RunRow => !!row.run));
const skipped = computed(() => props.rows.filter((row) => !row.run));
const available = computed(() => runs.value.filter(eligible));
const marked = (rows: RunRow[]) => rows.every((row) => props.picked.has(row.run.id));
const shortName = (path: string) => path.split('/').pop()?.slice(0, 14);
const groups = computed(() => {
  const chats = new Map<number, RunRow[]>();

  for (const row of runs.value) {
    const group = chats.get(row.run.chat) ?? [];

    group.push(row);
    chats.set(row.run.chat, group);
  }

  return [...chats].map(([id, rows]) => {
    const first = rows[0]!.run;
    const named = rows.filter((row) => row.run.title)
      .sort((a, b) => (b.run.finishedAt ?? 0) - (a.run.finishedAt ?? 0))[0];

    return {
      id,
      rows,
      active: rows.filter(eligible),
      bytes: first.chatBytes ?? first.occupied,
      count: first.chatRuns ?? rows.length,
      title: first.sharedCache ? t('core.storeSharedCache')
        : named?.run.title ?? t('core.storeChat', { number: number(id) }),
    };
  });
});

const labels = computed(() => ({
  results: t('core.storeResults'),
  temporary: t('core.storeTemporary'),
  cache: t('core.storeCache'),
  other: t('core.storeOther'),
}));

/**
 * Блоки корневой директории входят в общий итог. Если там нет отдельных
 * файлов, несколько служебных килобайт не требуют четвёртой подписи в строке.
 */
function categories(run: StorageRun) {
  return (Object.keys(labels.value) as StorageRunPart[])
    .filter((key) => key === 'other' ? run.parts[key].files > 0 : run.parts[key].occupied > 0)
    .map((key) => ({
      key,
      title: labels.value[key],
      bytes: run.parts[key].occupied,
    }));
}

function reclaimable(run: StorageRun) {
  return props.action === 'temporary' || props.action === 'cache'
    ? run.parts[props.action].reclaimable : run.reclaimable;
}

function expand(id: number) {
  if (collapsed.value.has(id)) {
    collapsed.value.delete(id);
  } else {
    collapsed.value.add(id);
  }
}

/**
 * Групповое действие касается только загруженных строк, прошедших проверку
 * для выбранной операции. Следующая страница никогда не отмечается сама.
 */
function mark(rows: RunRow[]) {
  const checked = !marked(rows);

  for (const row of rows) {
    emit('toggle', row, checked);
  }
}
</script>

<style scoped>
.runs, .info, .numbers, li {
  display: grid;
  min-width: 0;
  gap: 6px;
}

.runs {
  gap: 12px;
}

ul, p, h3 {
  margin: 0;
  padding: 0;
}

.toolbar, .chat-head, .run {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.chat-head {
  padding: 10px 12px;
  background: var(--surface-2);
  border-radius: var(--radius-md);
}

.chat-head strong {
  margin-inline-start: auto;
}

.chat-title {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--ink);
}

.chat-title bdi {
  min-width: 0;
  overflow-wrap: anywhere;
}

li {
  padding: 12px;
  border-bottom: 1px solid var(--line);
}

.marked {
  background: color-mix(in srgb, var(--accent) 7%, transparent);
}

.info {
  flex: 1 1 245px;
}

.numbers {
  flex: 0 0 auto;
  max-width: 100%;
  text-align: end;
}

.subtle, .pin, p {
  font-size: var(--font-md);
  line-height: 1.5;
  color: var(--ink-mid);
}

.pin {
  color: var(--accent);
}

@media (max-width: 640px) {
  .info {
    flex-basis: calc(100% - 44px);
  }

  .numbers {
    flex: 1 1 155px;
    text-align: start;
  }

  li, .chat-head {
    padding: 10px 6px;
  }
}
</style>
