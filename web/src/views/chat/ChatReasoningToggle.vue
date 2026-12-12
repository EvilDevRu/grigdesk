<template>
  <div class="reasoning" :class="{ off: disabled, 'reasoning--expanded': expanded }"
       data-context="chat-reasoning" v-tooltip="expanded ? '' : hint">
    <span class="lbl">{{ t('core.chatReasoning') }}</span>
    <UiSwitch
      data-role="chat-reasoning-toggle"
      :model-value="modelValue"
      :disabled="disabled"
      :aria-label="label"
      :aria-description="hint"
      @update:model-value="emit('update:modelValue', $event)"
    />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { t, UiSwitch, vTooltip } from '../../ui';

// Тумблер отдельной возможности соединения: выключает рассуждение на следующий
// ход, не выдавая служебный уровень за ещё одну ступень глубины. Показывается
// только по подтверждённой записи каталога, решение принимает шапка.
const props = defineProps({
  modelValue: { type: Boolean, default: true },
  disabled: { type: Boolean, default: false },
  hint: { type: String, default: '' },
  expanded: { type: Boolean, default: false },
});
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>();

const label = computed(() => `${t('core.chatReasoning')}: ${
  props.modelValue ? t('core.chatReasoningOn') : t('core.chatReasoningOff')}`);
</script>

<style scoped>
.reasoning { display: inline-flex; align-items: center; gap: 8px; height: 28px; flex: none; }
.lbl { font-size: var(--font-xs); text-transform: uppercase; letter-spacing: .05em;
  color: var(--ink-mid); opacity: .75; flex: none; }
.reasoning.off { opacity: .55; }
.reasoning--expanded { width: 100%; justify-content: space-between; height: auto; }
</style>
