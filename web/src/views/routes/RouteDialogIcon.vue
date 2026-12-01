<template>
  <svg class="route-dialog-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
       stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"
       aria-hidden="true" focusable="false">
    <path :d="paths[name]" />
  </svg>
</template>

<script setup lang="ts">
const paths = {
  agent: 'M12 5V2m-1 0h2M5 9V8a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V9Z'
    + 'M5 12H2m20 0h-3m-9-1v2m4-2v2m-4 3h4',
  command: 'M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z'
    + 'm3 4 3 3-3 3m6 0h4',
  gate: 'M15 6a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM3 20v-1a5 5 0 0 1 5-5h5m3 3 2 2 4-4',
  stage: 'M4 6h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Zm4 6h8m-4-4v8',
  sample: 'M8 3h8l4 4v14H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm8 0v5h4m-10 4h6m-6 4h6',
  publish: 'M12 15V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5',
  compare: 'M5 3h5v18H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm9 0h5a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-5V3Z',
  transfer: 'M4 8h16m-4-4 4 4-4 4m4 4H4m4-4-4 4 4 4',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
  added: 'M5 12h14m-7-7v14',
  removed: 'M5 12h14',
  changed: 'm14 6 4 4M4 20l4-.8L20 7.2 16.8 4 4.8 16 4 20Z',
} as const;

defineProps<{ name: keyof typeof paths }>();
</script>

<style scoped>
.route-dialog-icon {
  display: inline-block;
  flex: none;
  width: 1em;
  height: 1em;
}
</style>
