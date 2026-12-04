<template>
  <span class="board-timers-topbar">
    <UiTopbarPanel :title="t('core.taskTimers')">
      <template #trigger>
        <UiButton
          data-context="board-timers-topbar"
          variant="ghost"
          :aria-label="timerLabel"
        >
          <svg class="board-timers-topbar-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 7.5v4.5l3 2 M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z" />
          </svg>
          <span class="board-timers-topbar-count mono">{{ countKnown ? activeCount : '—' }}</span>
          <span class="topbar-status-label">{{ t('core.taskTimers') }}</span>
        </UiButton>
      </template>

      <template #meta>
        <span v-if="countKnown" class="board-timers-popover-summary">
          {{ t('core.active') }}
          <span class="board-timers-popover-active mono">{{ activeCount }}</span>
          <span aria-hidden="true">·</span>
          {{ t('core.today') }}
          <span class="board-timers-popover-today mono">{{ workedToday }}</span>
        </span>
      </template>
      <template #default="{ close }">
        <section class="board-timers-popover" :aria-label="t('core.taskTimers')">
          <ul v-if="tasks.length" class="board-timers-popover-list">
            <li
              v-for="task in tasks"
              :key="taskReferenceKey(task)"
              :class="{ paused: !task.timerRunning }"
            >
              <span class="board-timers-popover-row">
                <UiButton
                  data-context="topbar-timer-task"
                  variant="ghost"
                  v-tooltip="task.title"
                  @click="openTask(task, close)"
                >
                  <span class="board-timers-popover-copy">
                    <span class="board-timers-popover-title">{{ task.title }}</span>
                    <span class="board-timers-popover-meta">
                      <span class="mono">#{{ task.id }}</span>
                      <span v-if="task.group" class="board-timers-popover-project">
                        {{ task.group }}
                      </span>
                    </span>
                  </span>
                  <span class="board-timers-popover-time mono">
                    {{ elapsed(task) }}
                  </span>
                </UiButton>
                <UiIconButton
                  data-context="topbar-timer-toggle"
                  role="embedded"
                  :tone="task.timerRunning ? 'warning' : 'success'"
                  :label="timerActionLabel(task)"
                  v-tooltip="timerActionLabel(task)"
                  :loading="isTimerBusy(task)"
                  :disabled="isTimerBusy(task)"
                  @click="emit('toggleTimer', task)"
                >
                  <svg
                    v-if="task.timerRunning"
                    class="board-timers-popover-action-icon"
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                  >
                    <path d="M9 7v10M15 7v10" />
                  </svg>
                  <svg
                    v-else
                    class="board-timers-popover-action-icon play"
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                  >
                    <path d="m9 7 8 5-8 5V7z" />
                  </svg>
                </UiIconButton>
              </span>
            </li>
          </ul>

          <UiInlineMessage v-if="staleNotice" tone="warning" class="board-timers-popover-stale">
            {{ staleNotice }}
          </UiInlineMessage>


          <UiInlineMessage v-if="error" tone="danger">
            {{ error }}
          </UiInlineMessage>
          <UiButton
            v-if="staleNotice || error"
            data-context="topbar-timers-retry"
            variant="text"
            :loading="refreshing"
            :disabled="refreshing"
            @click="emit('retry')"
          >
            {{ t('core.boardRetry') }}
          </UiButton>
        </section>
      </template>
      <template #footer="{ close }">
        <span class="board-timers-popover-footer">
          <UiButton
            block
            data-context="topbar-popover-footer"
            variant="outline"
            @click="openBoard(close)"
          >
            {{ t('core.openBoard') }}
          </UiButton>
        </span>
      </template>
    </UiTopbarPanel>
  </span>
</template>

<script setup lang="ts">
import { taskReferenceKey } from '../../../../shared/tasks/taskReference.ts';
import { t } from '../../ui.ts';

import type { PropType } from 'vue';
import type { BoardTask } from '../../shared/boardContracts.ts';
import { computed, ref, watch } from 'vue';

import { hoursToHM, liveTimerSec, secToHMS } from '../../shared/format.ts';
import { UiButton, UiIconButton, UiInlineMessage, UiTopbarPanel, vTooltip } from '../../ui';

const props = defineProps({
  tasks: {
    type: Array as PropType<BoardTask[]>,
    default: () => [],
  },
  hasSnapshot: Boolean,
  busyTaskId: {
    type: [String, Number],
    default: null,
  },
  error: {
    type: String,
    default: '',
  },
  refreshing: {
    type: Boolean,
    default: false,
  },
  staleNotice: {
    type: String,
    default: '',
  },
  workedTodayHours: {
    type: [Number, String],
    default: 0,
  },
});

const emit = defineEmits(['openTask', 'openBoard', 'toggleTimer', 'retry']);
const now = ref(Date.now());
const activeCount = computed(() => props.tasks.filter((task) => task.timerRunning).length);
const workedToday = computed(() => hoursToHM(props.workedTodayHours));
const countKnown = computed(() => props.tasks.length > 0
  || (props.hasSnapshot && !props.staleNotice && !props.error));
const timerLabel = computed(() => countKnown.value
  ? t('core.taskTimersActiveWorkedToday', { activeCount: activeCount.value, workedToday: workedToday.value })
  : props.staleNotice || props.error || t('core.taskTimers'));

// Постоянному индикатору секундное обновление нужно только при работающем таймере.
// После паузы строки продолжают показывать сохранённое время без опроса часов.
watch(() => activeCount.value > 0, (running, _previous, onCleanup) => {
  if (!running) {
    return;
  }

  now.value = Date.now();

  const ticker = setInterval(() => {
    now.value = Date.now();
  }, 1000);

  (ticker as typeof ticker & { unref?: () => void }).unref?.();
  onCleanup(() => clearInterval(ticker));
}, { immediate: true });

const elapsed = (task: BoardTask) => secToHMS(liveTimerSec(task, now.value));
const isTimerBusy = (task: BoardTask) => (task.source
  ? props.busyTaskId === taskReferenceKey(task) : String(props.busyTaskId) === String(task.id));
const timerActionLabel = (task: BoardTask) => (
  task.timerRunning
    ? t('core.pauseTaskTimer', { taskId: task.id })
    : t('core.startTaskTimer', { taskId: task.id })
);

function openTask(task: BoardTask, close: (reason: 'action') => void) {
  close('action');
  emit('openTask', task.source ? { id: task.id, source: task.source } : task.id);
}

function openBoard(close: (reason: 'action') => void) {
  close('action');
  emit('openBoard');
}
</script>

<style scoped>
.board-timers-topbar {
  display: inline-flex;
  align-items: center;
  line-height: normal;
}
.board-timers-topbar-icon {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: var(--good);
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.board-timers-topbar-count {
  color: var(--ink);
  font-size: var(--font-sm);
  font-weight: 750;
}
.board-timers-popover {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
  min-width: 0;
}
.board-timers-popover-summary {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
  color: var(--ink-mid);
  font-size: var(--font-xs);
  white-space: nowrap;
}
.board-timers-popover-active {
  color: var(--good);
  font-weight: 750;
}
.board-timers-popover-today {
  color: var(--accent);
  font-weight: 650;
}
.board-timers-popover-list {
  max-height: min(48vh, 360px);
  overflow-y: auto;
  list-style: none;
  margin: 0;
  padding: 2px 0;
  border-top: 1px solid var(--line);
}
.board-timers-popover-list li + li {
  border-top: 1px solid color-mix(in srgb, var(--line) 62%, transparent);
}
.board-timers-popover-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.board-timers-popover-copy {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.board-timers-popover-title {
  overflow: hidden;
  color: var(--ink);
  font-size: var(--font-md);
  font-weight: 600;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.board-timers-popover-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--ink-mid);
  font-size: var(--font-sm);
}
.board-timers-popover-project {
  overflow: hidden;
  padding-left: 6px;
  border-left: 1px solid var(--line-2);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.board-timers-popover-time {
  flex: none;
  color: var(--accent);
  font-size: var(--font-md);
  font-weight: 650;
  white-space: nowrap;
}
.board-timers-popover-list li.paused .board-timers-popover-time {
  color: var(--ink-mid);
}
.board-timers-popover-action-icon {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.board-timers-popover-action-icon.play {
  fill: currentColor;
  stroke: none;
}
.board-timers-popover-footer {
  display: flex;
}
</style>
