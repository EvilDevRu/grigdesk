<template>
  <UiIconButton
    role="rail"
    tone="warning"
    :variant="variant"
    :pressed="active"
    :loading="pending"
    :label="label"
    v-tooltip="label"
    @click="emit('toggle')"
  >
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      :fill="active ? 'currentColor' : 'none'"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      focusable="false"
      aria-hidden="true"
    >
      <path d="m12 2.75 2.85 5.78 6.38.93-4.62 4.5 1.09 6.36-5.7-3-5.7 3 1.09-6.36-4.62-4.5 6.38-.93z" />
    </svg>
  </UiIconButton>
</template>

<script setup lang="ts">
import { computed, type PropType } from 'vue';
import { UiIconButton, vTooltip, t, type UiActionVariant } from '../../ui';

/*
 * Вариант оформления общий с UiIconButton: шапки задачи просят «link» — значок без
 * коробки кнопки. По умолчанию остаётся прежний «ghost», чтобы доска не менялась.
 */
const props = defineProps({
  active: { type: Boolean, default: false },
  pending: { type: Boolean, default: false },
  taskTitle: { type: String, default: '' },
  variant: { type: String as PropType<UiActionVariant>, default: 'ghost' },
});

const emit = defineEmits<{ toggle: [] }>();

const subject =
  computed(() => props.taskTitle
        ? t('core.taskZadachuTasktitle', { taskTitle: props.taskTitle })
        : t('core.taskEtuZadachu'));
const label = computed(() => (
  props.active
    ? t('core.taskUbratSubjectIzIzbrannogo', { subject: subject.value })
    : t('core.taskDobavitSubjectVIzbrannoe', { subject: subject.value })
));
</script>

<style scoped>
svg {
  display: block;
  width: 18px;
  height: 18px;
  flex: none;
  overflow: visible;
}
</style>
