<template>
  <section class="route-revision-history revs">
    <table>
      <thead>
        <tr>
          <th scope="col">{{ t('core.routeVersionDate') }}</th>
          <th scope="col">{{ t('core.routeVersionAuthor') }}</th>
          <th scope="col">{{ t('core.routeVersionComment') }}</th>
          <th scope="col"><span class="ui-visually-hidden">{{ t('core.routeVersionActions') }}</span></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="revision in revisions" :key="revision.catalogHash">
          <td>
            <time :datetime="revision.createdAt" v-tooltip="revision.catalogHash" tabindex="0">
              {{ formatDate(revision.createdAt) }}
            </time>
            <small v-if="revision.isCurrent" class="muted">{{ t('core.routeVersionCurrent') }}</small>
            <small v-if="revision.integrity !== 'ok'" class="bad">
              {{ t('core.routeVersionDamaged', { reason: revision.integrity }) }}
            </small>
          </td>
          <td v-tooltip="t('core.routeVersionAuthorUnknown')">—</td>
          <td class="route-revision-history__comment">{{ comments[revision.catalogHash] || '—' }}</td>
          <td>
            <div class="route-revision-history__actions">
              <UiButton v-if="!revision.isCurrent" :data-test="`rollback-${revision.catalogHash}`"
                        data-context="workspace-form" variant="solid" tone="accent"
                        :disabled="busy || revision.integrity !== 'ok'" @click="emit('rollback', revision)">
                {{ t('core.routeVersionRestore') }}
              </UiButton>
              <UiButton data-context="workspace-form" variant="ghost"
                        :data-test="`view-${revision.catalogHash}`"
                        :disabled="busy || revision.integrity !== 'ok'"
                        @click="emit('view', revision.catalogHash)">
                {{ t('core.routeVersionView') }}
              </UiButton>
              <UiButton data-context="workspace-form" variant="ghost"
                        :data-test="`compare-${revision.catalogHash}`"
                        :disabled="busy || revision.integrity !== 'ok' || healthy.length < 2"
                        @click="openCompare(revision)">
                {{ t('core.routeVersionCompare') }}
              </UiButton>
              <UiButton data-context="workspace-form" variant="ghost"
                        :data-test="`create-${revision.catalogHash}`"
                        :disabled="busy || revision.integrity !== 'ok'"
                        @click="emit('create', revision.catalogHash)">
                {{ t('core.routeVersionCreateDraft') }}
              </UiButton>
            </div>
          </td>
        </tr>
      </tbody>
    </table>
    <UiDialog v-if="fromRevision" open :title="t('core.routeSravnitRevizii')"
              :close-label="t('core.close')" @close="fromHash = ''">
      <template #title>
        <RouteDialogTitle icon="compare">{{ t('core.routeSravnitRevizii') }}</RouteDialogTitle>
      </template>
      <div class="route-revision-history__pair">
        <dl>
          <dt>{{ t('core.routeVersionCompareFrom') }}</dt>
          <dd><time :datetime="fromRevision.createdAt">{{ formatDate(fromRevision.createdAt) }}</time></dd>
        </dl>
        <UiField :label="t('core.routeVersionCompareWith')">
          <UiSelect data-test="revision-to" :model-value="toHash"
                    @update:model-value="toHash = String($event ?? '')">
            <option v-for="revision in otherRevisions" :key="revision.catalogHash"
                    :value="revision.catalogHash">
              {{ formatDate(revision.createdAt) }}
            </option>
          </UiSelect>
        </UiField>
      </div>
      <template #footer>
        <UiButton @click="fromHash = ''">{{ t('core.cancel') }}</UiButton>
        <UiButton data-test="compare-revisions" variant="solid" tone="accent"
                  :disabled="busy || !otherRevisions.some((revision) => revision.catalogHash === toHash)"
                  @click="confirmCompare">
          {{ t('core.routeVersionCompare') }}
        </UiButton>
      </template>
    </UiDialog>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';

import type { RouteRevision } from '../../../../shared/pipeline/routesContracts.ts';
import { UiButton, UiDialog, UiField, UiSelect, t, uiLocale, vTooltip } from '../../ui';
import RouteDialogTitle from './RouteDialogTitle.vue';

const props = withDefaults(defineProps<{
  revisions: RouteRevision[];
  busy: boolean;
  comments?: Record<string, string>;
}>(), { comments: () => ({}) });
const emit = defineEmits<{
  view: [catalogHash: string];
  create: [catalogHash: string];
  compare: [fromCatalogHash: string, toCatalogHash: string];
  rollback: [revision: RouteRevision];
}>();

const fromHash = ref('');
const toHash = ref('');
const healthy = computed(() => props.revisions.filter((revision) => revision.integrity === 'ok'));
const fromRevision = computed(() =>
  healthy.value.find((revision) => revision.catalogHash === fromHash.value));
const otherRevisions = computed(() =>
  healthy.value.filter((revision) => revision.catalogHash !== fromHash.value));

function formatDate(value: string): string {
  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString(uiLocale.value);
}

function openCompare(revision: RouteRevision): void {
  fromHash.value = revision.catalogHash;
  toHash.value = otherRevisions.value.find((item) => item.isCurrent)?.catalogHash
    ?? otherRevisions.value[0]?.catalogHash ?? '';
}

/**
 * Передаёт выбранную пару в штатное сравнение каталога.
 * Цель должна по-прежнему присутствовать в списке целых версий.
 */
function confirmCompare(): void {
  if (fromRevision.value && otherRevisions.value.some((revision) => revision.catalogHash === toHash.value)) {
    emit('compare', fromHash.value, toHash.value);
    fromHash.value = '';
  }
}
</script>

<style scoped>
.route-revision-history table {
  width: 100%;
  border-collapse: collapse;
}

.route-revision-history td,
.route-revision-history th {
  padding: 8px 6px;
  border-bottom: 1px solid var(--line);
  text-align: start;
  vertical-align: top;
}

.route-revision-history time,
.route-revision-history small {
  display: block;
}

.route-revision-history__comment {
  width: 40%;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.route-revision-history__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: end;
  gap: 4px;
}

.route-revision-history__pair {
  display: grid;
  gap: 14px;
}

.route-revision-history__pair dl {
  display: grid;
  gap: 5px;
  padding: 10px 12px;
  margin: 0;
  border: 1px solid var(--line);
  border-radius: var(--control-radius);
}

.route-revision-history__pair dt {
  color: var(--ink-mid);
  font-size: 12px;
}

.route-revision-history__pair dd {
  margin: 0;
}
</style>
