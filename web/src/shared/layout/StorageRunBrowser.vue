<template>
  <div class="folder" data-run-browser>
    <div class="folder-head">
      <UiButton v-if="relative" size="compact" :disabled="loading" data-up @click="up">
        {{ t('core.storeParent') }}
      </UiButton>
      <code class="folder-name">{{ page?.path }}</code>
      <UiButton v-if="page" variant="text" size="compact" @click="copy">
        {{ copied || t('core.storeCopyPath') }}
      </UiButton>
    </div>
    <UiInlineMessage v-if="failed" tone="warning">
      {{ t('core.storeFolderFailed') }}
      <UiButton size="compact" data-folder-retry @click="load(failed.target, failed.start)">
        {{ t('core.storageRetry') }}
      </UiButton>
    </UiInlineMessage>
    <UiLoadingState v-if="loading" :label="t('core.loading')" variant="rows" />
    <template v-else-if="page">
      <ul v-if="page.entries.length" class="entries">
        <li v-for="entry in page.entries" :key="entry.name">
          <UiButton v-if="entry.directory" size="compact" variant="text" wrap :data-folder="entry.name"
                    @click="load(relative ? relative + '/' + entry.name : entry.name)">
            <bdi>{{ entry.name }}/</bdi>
          </UiButton>
          <template v-else>
            <bdi>{{ entry.name }}</bdi>
            <span>{{ size(entry.bytes) }}</span>
          </template>
        </li>
      </ul>
      <span v-else>{{ t('core.storeEmptyFolder') }}</span>
      <div v-if="offset || page.next !== null" class="folder-head">
        <UiButton v-if="offset" size="compact" @click="load(relative, Math.max(0, offset - 100))">
          {{ t('core.storageBack') }}
        </UiButton>
        <UiButton v-if="page.next !== null" size="compact" @click="load(relative, page.next)">
          {{ t('core.storageMore') }}
        </UiButton>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';

import type { StorageFolderPage } from '../../../../shared/runtime/storageCleanup.ts';
import { t, UiButton, UiInlineMessage, UiLoadingState } from '../../ui.ts';
import { api } from '../apiClient.ts';
import { writeClipboardText } from '../clipboard.ts';
import { size } from './storageLabels.ts';

const props = defineProps<{
  projectId: string;
  previewId: string;
  runId: number;
}>();

const controller = new AbortController();
const page = shallowRef<StorageFolderPage>();
const relative = ref('');
const offset = ref(0);
const loading = ref(false);
const failed = ref<{ target: string; start: number }>();
const copied = ref('');
let requestId = 0;

/**
 * Переход ограничен одним запуском из предпросмотра. Даже в большой папке
 * браузер получает одну страницу имён, без чтения содержимого файлов.
 * Поздний ответ прежнего перехода не подменяет страницу и адрес нового.
 */
async function load(target: string, start = 0) {
  const ticket = ++requestId;
  const query = new URLSearchParams({
    previewId: props.previewId,
    run: String(props.runId),
    relative: target,
    offset: String(start),
  });
  const url = '/api/system/storage/projects/' + encodeURIComponent(props.projectId) + '/folder?' + query;

  loading.value = true;
  failed.value = undefined;
  copied.value = '';

  try {
    const result = await api.get(url, {
      signal: controller.signal,
      timeoutMs: 15_000,
      retry: false,
    }) as StorageFolderPage;

    if (ticket !== requestId) {
      return;
    }

    page.value = result;
    relative.value = target;
    offset.value = start;
  } catch {
    if (!controller.signal.aborted && ticket === requestId) {
      failed.value = { target, start };
    }
  } finally {
    if (ticket === requestId) {
      loading.value = false;
    }
  }
}

function up() {
  void load(relative.value.split('/').slice(0, -1).join('/'));
}

async function copy() {
  copied.value = await writeClipboardText(page.value?.path)
    ? t('core.storeCopied') : t('core.storeCopyFailed');
}

onMounted(() => load(''));
onBeforeUnmount(() => controller.abort());
</script>

<style scoped>
.folder {
  display: grid;
  min-width: 0;
  gap: 8px;
  padding: 12px;
  background: var(--surface-2);
  border-radius: var(--radius-md);
}

.folder-head, .entries li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.folder-name, .entries bdi {
  flex: 1 1 210px;
  min-width: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  unicode-bidi: plaintext;
}

.folder-name {
  font-size: var(--font-md);
}

.entries {
  max-height: 240px;
  margin: 0;
  padding: 0;
  overflow: auto;
  list-style: none;
}

.entries li {
  padding: 5px 0;
  border-bottom: 1px solid var(--line);
}

.entries span {
  color: var(--ink-mid);
}
</style>
