<template>
  <UiTabs v-model="value" label="Разделы" :activation="activation">
    <UiTab v-for="tab in tabs" :key="tab.value" :value="tab.value" :disabled="tab.disabled">
      {{ tab.label }}
    </UiTab>
  </UiTabs>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { UiTab, UiTabs, type UiTabsActivation } from '../../../../../web/src/ui';

const props = withDefaults(defineProps<{
  activation?: UiTabsActivation;
  initialValue?: string;
  reversed?: boolean;
}>(), {
  activation: 'automatic',
  initialValue: 'first',
});
const value = ref<string | number>(props.initialValue);
const available = [
  {
    value: 'first',
    label: 'Первый',
    disabled: false,
  },
  {
    value: 'second',
    label: 'Второй',
    disabled: false,
  },
];
const tabs = computed(() => [
  ...(props.reversed ? available.toReversed() : available),
  {
    value: 'off',
    label: 'Недоступный',
    disabled: true,
  },
]);
</script>
