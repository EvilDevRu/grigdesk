<template>
  <span class="route-dialog-title">
    <span class="route-dialog-title__icon">
      <RouteDialogIcon :name="icon" />
    </span>
    <span><slot /></span>
  </span>
</template>

<script setup lang="ts">
import RouteDialogIcon from './RouteDialogIcon.vue';

defineProps<{
  icon: 'stage' | 'publish' | 'compare' | 'transfer';
}>();
</script>

<style scoped>
.route-dialog-title {
  display: flex;
  align-items: center;
  gap: 10px;
}

.route-dialog-title__icon {
  display: grid;
  flex: none;
  place-items: center;
  inline-size: 30px;
  block-size: 30px;
  border-radius: var(--control-radius);
  background: color-mix(in srgb, var(--accent) 13%, transparent);
  color: var(--accent);
  font-size: 17px;
}
</style>
