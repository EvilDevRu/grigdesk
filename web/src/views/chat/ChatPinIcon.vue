<template>
  <svg
    class="chat-pin-icon"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="m9 2 5 5-2 1-2 2v2L4 6h2l2-2 1-2ZM7 9l-5 5" />
  </svg>
</template>

<script setup lang="ts">
defineOptions({ name: 'ChatPinIcon' });
</script>

<style scoped>
.chat-pin-icon {
  display: block;
  width: 12px;
  height: 12px;
}
</style>
