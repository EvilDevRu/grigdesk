<template>
  <div
    ref="tabList"
    class="ui-tabs"
    :data-size="normalizedSize"
    role="tablist"
    :aria-label="label"
    :aria-orientation="orientation"
    @keydown="onKeydown"
  >
    <slot />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, shallowRef, triggerRef } from 'vue';

import { normalizeActionSize, type UiActionSize } from '../../types/uiActions';
import {
  provideUiTabsContext,
  type UiTabRegistration,
} from '../../composables/useUiTabsContext';
import type { UiTabsActivation } from '../../types/uiSelection';

const props = withDefaults(
  defineProps<{
    label?: string;
    activation?: UiTabsActivation;
    orientation?: 'horizontal' | 'vertical';
    size?: UiActionSize;
  }>(),
  {
    label: undefined,
    activation: 'automatic',
    orientation: 'horizontal',
    size: 'default',
  },
);

defineSlots<{ default(): unknown }>();

const model = defineModel<string | number>({ required: true });
const normalizedSize = computed(() => normalizeActionSize(props.size));
const tabList = shallowRef<HTMLElement | null>(null);
const registrations = reactive(new Map<symbol, UiTabRegistration>());
let orderObserver: MutationObserver | undefined;

const enabledTabs = computed(() => {
  const byElement = new Map(
    [...registrations].filter(([, tab]) => !tab.disabled && tab.element)
      .map((entry) => [entry[1].element, entry] as const),
  );
  const elements = tabList.value?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [];

  return Array.from(elements).flatMap((element) => {
    const entry = byElement.get(element);

    return entry ? [entry] : [];
  });
});
const entryTab = computed(() => {
  const selected = enabledTabs.value.find(([, tab]) => Object.is(tab.value, model.value));

  return (selected ?? enabledTabs.value[0])?.[0];
});

provideUiTabsContext({
  modelValue: () => model.value,
  entryTab: () => entryTab.value,
  activation: () => props.activation,
  select: (value) => {
    model.value = value;
  },
  register: (token, tab) => registrations.set(token, tab),
  update: (token, tab) => registrations.set(token, tab),
  unregister: (token) => registrations.delete(token),
});

/**
 * Стрелки двигают roving focus по доступным вкладкам с циклическим переходом.
 * В automatic-режиме фокус одновременно меняет модель, в manual — только фокус.
 */
function onKeydown(event: KeyboardEvent): void {
  const horizontal = props.orientation === 'horizontal';
  const previousKey = horizontal ? 'ArrowLeft' : 'ArrowUp';
  const nextKey = horizontal ? 'ArrowRight' : 'ArrowDown';

  if (![previousKey, nextKey, 'Home', 'End'].includes(event.key)) {
    return;
  }

  const tabs = enabledTabs.value.map(([, tab]) => tab);
  const origin = event.target === event.currentTarget ? document.activeElement : event.target;
  const current = tabs.findIndex((tab) => tab.element === origin);

  if (event.defaultPrevented || current < 0) {
    return;
  }

  let index: number;

  if (event.key === 'Home') {
    index = 0;
  } else if (event.key === 'End') {
    index = tabs.length - 1;
  } else if (event.key === nextKey) {
    index = (current + 1) % tabs.length;
  } else {
    index = (current - 1 + tabs.length) % tabs.length;
  }

  event.preventDefault();
  tabs[index]?.element?.focus();

  const next = tabs[index];

  if (props.activation === 'automatic' && next) {
    model.value = next.value;
  }
}

onMounted(() => {
  const element = tabList.value;
  const Observer = element?.ownerDocument.defaultView?.MutationObserver;

  if (!element || !Observer) {
    return;
  }

  // Vue переносит вкладки с ключами без повторной регистрации. Наблюдатель
  // обновляет порядок после таких переносов, включая вкладки в обёртках браузера.
  orderObserver = new Observer(() => triggerRef(tabList));
  orderObserver.observe(element, { childList: true, subtree: true });
});

onBeforeUnmount(() => orderObserver?.disconnect());
</script>
