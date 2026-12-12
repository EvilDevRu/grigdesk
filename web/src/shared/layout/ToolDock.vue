<template>
  <section ref="surface" class="tool-surface"
           :class="[`is-${mode}`, { 'is-expanded': expanded, 'is-resizing': resizing, 'is-workspace': workspace }]"
           :style="style"
           :data-ui-tool-dock="mode === 'dock' ? '' : undefined"
           :role="mode === 'dock' ? 'complementary' : undefined"
           :aria-label="mode === 'dock' ? label : undefined">
    <div v-if="mode === 'dock' && !expanded" class="dock-resizer" role="separator" tabindex="0"
         aria-orientation="vertical" :aria-valuemin="Math.round(minWidth)"
         :aria-valuemax="Math.round(maxWidth)" :aria-valuenow="Math.round(width)"
         @pointerdown.prevent="start" @pointermove.prevent="move"
         @pointerup.prevent="finish" @pointercancel.prevent="cancel" @keydown="onKey">
      <span aria-hidden="true"></span>
    </div>
    <div v-if="mode === 'dock'" class="dock-actions" role="group" :aria-label="t('core.panelControls')">
      <UiIconButton v-if="detachable" role="embedded" data-context="tool-dock-detach"
                    :label="t('core.detachTool')" v-tooltip.bottom="t('core.detachTool')"
                    :disabled="transferring" @click="emit('detach')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
             stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M6 18 18 6 M9 6h9v9" />
        </svg>
      </UiIconButton>
      <UiIconButton ref="expandButton" class="expand-action" role="embedded"
                    data-context="tool-dock-expand"
                    :label="expanded ? t('core.restorePanelWidth') : t('core.fullScreen')"
                    v-tooltip.bottom="expanded ? t('core.restorePanelWidth') : t('core.fullScreen')"
                    :pressed="expanded" @click="emit('toggle-expanded')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
             stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path v-if="!expanded" d="M8 3H3v5 M16 3h5v5 M8 21H3v-5 M16 21h5v-5" />
          <path v-else d="M9 3v6H3 M15 3v6h6 M9 21v-6H3 M15 21v-6h6" />
        </svg>
      </UiIconButton>
      <UiIconButton class="hide-action" role="embedded" data-context="tool-dock-hide"
                    :label="t('core.hidePanel')" v-tooltip.bottom="t('core.hidePanel')" @click="emit('hide')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
             stroke-linecap="round" aria-hidden="true">
          <path d="M6 6l12 12 M18 6 6 18" />
        </svg>
      </UiIconButton>
    </div>
    <div class="tool-body"><slot /></div>
  </section>
</template>

<script setup lang="ts">
import { t } from '../../ui.ts';

import { computed, ref } from 'vue';
import { UiIconButton, vTooltip } from '../../ui';

const props = defineProps({
  detachable: { type: Boolean, default: false },
  transferring: { type: Boolean, default: false },
  mode: { type: String, default: 'hidden' },
  workspace: { type: Boolean, default: false },
  label: { type: String, required: true },
  width: { type: Number, required: true },
  minWidth: { type: Number, required: true },
  maxWidth: { type: Number, required: true },
  expanded: { type: Boolean, default: false },
  expandedWidth: { type: Number, default: 0 },
});
const emit = defineEmits(['detach', 'hide', 'toggle-expanded', 'resize', 'resize-end']);
const surface = ref<HTMLElement | null>(null);
const expandButton = ref<{ focus?: () => void } | null>(null);
const resizing = ref(false);
let pointer: number | null = null;

const style = computed(() => {
  if (props.mode !== 'dock') {
    return undefined;
  }

  const width = props.expanded && props.expandedWidth > 0 ? props.expandedWidth : props.width;

  return {
    width: `${width}px`,
    '--tool-dock-action-count': props.detachable ? 3 : 2,
  };
});

// Край поверхности уже учитывает рейку, плотность и текущий viewport.
const nextWidth = (clientX: number) => (surface.value?.getBoundingClientRect().right ?? clientX) - clientX;

/**
 * Захватывает только основной указатель и сразу применяет его начальную ширину.
 * Последующие события принадлежат этой же операции изменения размера.
 */
function start(event: PointerEvent) {
  if (event.button !== undefined && event.button !== 0) {
    return;
  }

  pointer = event.pointerId;
  resizing.value = true;

  if (event.currentTarget instanceof Element) {
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  emit('resize', nextWidth(event.clientX));
}

function move(event: PointerEvent) {
  if (pointer === event.pointerId) {
    emit('resize', nextWidth(event.clientX));
  }
}

/**
 * Фиксирует последнюю координату только захваченного указателя.
 * Освобождение захвата завершает прежний цикл resize без новой панели.
 */
function finish(event: PointerEvent) {
  if (pointer !== event.pointerId) {
    return;
  }

  pointer = null;
  resizing.value = false;

  if (event.currentTarget instanceof Element) {
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }

  emit('resize-end', nextWidth(event.clientX));
}

/**
 * Отмена сохраняет последнюю применённую ширину, а не координату pointercancel.
 * У отменённого события положение указателя может уже не иметь смысла.
 */
function cancel(event: PointerEvent) {
  if (pointer !== event.pointerId) {
    return;
  }

  pointer = null;
  resizing.value = false;

  if (event.currentTarget instanceof Element) {
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }

  // pointercancel не гарантирует осмысленный clientX; сохраняем последнюю уже
  // применённую ширину, а не прыгаем к краю viewport.
  emit('resize-end', props.width);
}
/**
 * Клавиатура меняет ту же ширину с прежними шагами и границами панели.
 * Неизвестная клавиша сохраняет обычное действие браузера.
 */
function onKey(event: KeyboardEvent) {
  const step = event.shiftKey ? 64 : 16;
  let value = props.width;

  if (event.key === 'ArrowLeft') {
    value += step;
  } else if (event.key === 'ArrowRight') {
    value -= step;
  } else if (event.key === 'Home') {
    value = props.minWidth;
  } else if (event.key === 'End') {
    value = props.maxWidth;
  } else {
    return;
  }

  event.preventDefault();
  emit('resize-end', value);
}

defineExpose({ focusHeader: () => expandButton.value?.focus?.() });
</script>

<style scoped>
.tool-surface { min-width: 0; min-height: 0; background: var(--ground); overflow: hidden; }
.tool-surface.is-hidden { display: none; }
.tool-surface.is-page { grid-row: 2; grid-column: 2; z-index: var(--z-tool-page); padding: var(--page-gutter); }
.tool-surface.is-dock {
  position: fixed; z-index: var(--z-dock); top: var(--app-topbar-h); right: var(--app-rail-w); bottom: 0;
  --tool-dock-action-end: 7px;
  --tool-dock-action-gap: 4px;
  --tool-dock-header-control-size: max(var(--toolbar-control-h), var(--tool-dock-action-size));
  --tool-dock-action-top: calc(var(--panel-header-inset-top)
    + (var(--tool-dock-header-control-size) - var(--tool-dock-action-size)) / 2);
  --tool-dock-actions-space: calc(var(--tool-dock-action-end)
    + var(--tool-dock-action-count) * (var(--tool-dock-action-size) + var(--tool-dock-action-gap)));
  display: grid; grid-template-rows: minmax(0, 1fr);
  border-left: 1px solid var(--line-2); box-shadow: -18px 0 42px #0009;
  transition: width .18s ease-out, box-shadow .18s ease-out;
}
/* На Android док делит вторую строку с содержимым и рейками. Сама сетка
   уже учитывает системные отступы и высоту, оставшуюся над клавиатурой. */
:root[data-ui-android] .tool-surface.is-dock {
  position: relative;
  inset: auto;
  grid-row: 2;
  grid-column: 2;
  justify-self: end;
}
.tool-surface.is-dock.is-expanded { box-shadow: 0 18px 52px #000b; }
.tool-surface.is-dock.is-resizing { transition: none; }
.tool-body { height: 100%; min-width: 0; min-height: 0; overflow: hidden; }
.dock-actions {
  position: absolute; z-index: 4; top: var(--tool-dock-action-top); right: var(--tool-dock-action-end);
  display: flex; gap: var(--tool-dock-action-gap);
}
.dock-resizer { position: absolute; z-index: 2; left: -5px; top: 0; bottom: 0; width: 10px;
  display: grid; place-items: center; cursor: col-resize; touch-action: none; outline: none; }
.dock-resizer span { width: 2px; height: 46px; border-radius: var(--radius-pill); background: var(--line-2); }
.dock-resizer:hover span, .dock-resizer:focus-visible span { background: var(--accent); }

/* Синхронный каркас Code живёт в базовом chunk и занимает финальную геометрию,
   пока lazy chunk с Monaco ещё не готов. Без анимации: сам каркас не должен мерцать. */
:deep(.code-panel-loading) {
  height: 100%; min-width: 0; min-height: 0; display: flex; flex-direction: column;
  container: code-loading / inline-size;
}
:deep(.code-loading-head) {
  min-width: 0;
  min-height: calc(var(--tool-dock-header-control-size, var(--tool-dock-action-size))
    + var(--panel-header-inset-top) + var(--panel-header-inset-bottom) + 1px);
  display: flex; align-items: center; gap: 10px;
  padding: var(--panel-header-inset-top) var(--tool-dock-actions-space, var(--page-gutter))
    var(--panel-header-inset-bottom) var(--page-gutter);
  border-bottom: 1px solid var(--line); background: var(--topbar); color: var(--ink);
}
:deep(.code-loading-head strong) { flex: none; font-size: var(--font-base); font-weight: 650; }
:deep(.code-loading-grow) { flex: 1; }
:deep(.code-loading-navigator) {
  width: var(--tool-dock-action-size); height: var(--tool-dock-action-size);
  display: inline-flex; align-items: center; justify-content: center; line-height: 1;
  color: var(--ink-mid);
}
:deep(.code-loading-navigator svg) { width: 16px; height: 16px; }
:deep(.code-panel-loading.compact .code-loading-head strong) { font-size: var(--font-md); letter-spacing: .01em; }
:deep(.code-loading-layout) {
  flex: 1; min-width: 0; min-height: 0; display: grid;
  grid-template-columns: 44px minmax(0, min(var(--code-loading-nav-width, 320px), 42%)) 8px minmax(0, 1fr);
  overflow: hidden;
  border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface); user-select: none;
}
:deep(.code-loading-layout.compact) {
  grid-template-rows: minmax(0, 1fr); border: 0; border-radius: 0;
}
:deep(.code-loading-rail) {
  grid-column: 1; grid-row: 1; display: flex; flex-direction: column; gap: 2px; align-items: center;
  padding: 8px 0; background: var(--sidebar); border-right: 1px solid var(--line);
}
:deep(.code-loading-rail span) { width: 34px; height: 34px; border-radius: var(--radius-lg); background: var(--surface-2); }
:deep(.code-loading-panel) { min-width: 0; min-height: 0; background: var(--sidebar); border-right: 1px solid var(--line); }
:deep(.code-loading-tree) { display: flex; flex-direction: column; gap: 11px; padding: 15px 17px; }
:deep(.code-loading-tree span) { height: 8px; border-radius: var(--radius-pill); background: var(--line); opacity: .78; }
:deep(.code-loading-split) {
  grid-column: 3; grid-row: 1; display: grid; place-items: center;
  background: var(--sidebar); border-right: 1px solid var(--line);
}
:deep(.code-loading-split span) { width: 2px; height: 34px; border-radius: var(--radius-pill); background: var(--line-2); }
:deep(.code-loading-editor) { min-width: 0; min-height: 0; display: flex; flex-direction: column; }
:deep(.code-loading-editor-head) {
  min-height: 37px; display: flex; align-items: center; padding: 7px 12px;
  border-bottom: 1px solid var(--line); background: var(--topbar);
}
:deep(.code-loading-editor-head span) { width: min(42%, 260px); height: 8px; border-radius: var(--radius-pill); background: var(--line); }
:deep(.code-loading-editor-body) {
  flex: 1; min-height: 0; display: grid; place-items: center; background: #0a0c10;
  color: var(--ink-mid); font-size: var(--font-md);
}
:deep(.code-loading-panel) { grid-column: 2; grid-row: 1; }
:deep(.code-loading-layout.compact .code-loading-panel) { border-right: 0; }
:deep(.code-loading-editor) { grid-column: 4; grid-row: 1; }
@container code-loading (max-width: 759px) {
  :deep(.code-loading-navigator) { display: none; }
  :deep(.code-loading-layout) { grid-template-columns: 44px minmax(0, 1fr); }
  :deep(.code-loading-split), :deep(.code-loading-editor) { display: none; }
}
@media (prefers-reduced-motion: reduce) { .tool-surface.is-dock { transition: none; } }
.tool-surface.is-page.is-workspace { padding: 0; }
</style>
