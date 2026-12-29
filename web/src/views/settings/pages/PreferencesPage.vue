<template>
  <div class="settings-preferences"
    :data-perf-pending="performanceLoading && !loaded ? '' : undefined"
    :data-perf-error="!loaded && error && !performanceLoading ? '' : undefined">
    <p v-if="error" role="alert">{{ error }}</p>
    <UiLoadingState v-if="!loaded && !error" :label="t('settings.loadingParameters')" variant="document" >
      <UiSkeletonLayout layout="form" :header="false" />
    </UiLoadingState>
    <p v-else-if="loaded && titles && typeof value('chatTitleEnabled') !== 'boolean'">
      {{ t('settings.prefChatTitlesUnavailable') }}
    </p>
    <template v-else-if="loaded">
      <SettingsScope />
      <SettingsField
        v-for="field in fields"
        :key="field.key"
        :address="field.address"
      >
        <UiSwitch
          v-if="field.control === 'switch'"
          :aria-label="field.label"
          :model-value="value(field.key) === true"
          @update:model-value="edit(field.key, $event)"
        />
        <UiNumberInput
          v-else-if="field.control === 'number'"
          :aria-label="field.label"
          :model-value="numberValue(field.key)"
          :min="0"
          :step="field.key === 'runSilenceWindow' ? 'any' : 1"
          @update:model-value="edit(field.key, $event)"
        />
        <ProviderModelSelect
          v-else-if="field.key === modelField"
          :providers="providers.providers"
          :disabled="disabled"
          :aria-label="field.label"
          :model-value="modelValue"
          :fallback-label="modelLabel"
          @update:model-value="selectModel"
        >
          <option value="">{{ titles ? t('settings.prefTitleCurrent') : t('settings.notSelected2') }}</option>
          <option v-if="modelLost || modelUnavailable" :value="modelValue" :hidden="modelUnavailable" disabled>
            {{ modelLabel }} {{ modelLost ? t('settings.missingFromRegistry2') : '' }}
          </option>
          <optgroup
            v-for="provider in providerOptions"
            :key="provider.id"
            :label="provider.name"
          >
            <option
              v-for="model in provider.models || []"
              :key="model.id"
              :value="modelKey(provider.id, model.id)"
              :disabled="model.nonChat"
              :title="model.nonChat ? model.nonChatReason : undefined"
            >
              {{ model.name || model.id }}
            </option>
          </optgroup>
        </ProviderModelSelect>
        <UiSelect
          v-else
          :aria-label="field.label"
          :model-value="String(value(field.key) ?? '')"
          :disabled="disabled || !modelValue"
          @update:model-value="edit(field.key, String($event))"
        >
          <option value="">{{ titles ? t('settings.chatTitleAuto') : t('settings.default') }}</option>
          <option v-if="lostChoice(field.key)" :value="lostChoice(field.key)" disabled>
            {{ lostChoice(field.key) }} {{ t('settings.unavailableForThisModel') }}
          </option>
          <option v-for="choice in choices(field.key)" :key="choice.id" :value="choice.id">
            {{ choice.label }}
          </option>
        </UiSelect>
      </SettingsField>
    </template>
  </div>
</template>

<script setup lang="ts">
import { UiSkeletonLayout } from '../../../ui';

import { t, uiLocale } from '../../../ui.ts';

import { computed, ref, watch } from 'vue';
import { chatSpeedModes } from '../../../../../shared/chat/chatSpeed.ts';
import type { ProviderEntry } from '../../../../../shared/chat/providersContracts.ts';
import { chatSpeedLabels } from '../../../shared/chatSpeedLabels.ts';
import {
  UiSwitch,
  UiNumberInput,
  UiSelect,
  UiLoadingState,
} from '../../../ui.ts';
import { failureText } from '../../../shared/apiClient.ts';
import { getSettingsFields } from '../../../features/settings/catalog.ts';
import { loadPreferences } from '../../../features/settings/loadPreferences.ts';
import type { JsonValue } from '../../../features/settings/contracts.ts';
import { useSettingsStore } from '../../../stores/settings.ts';
import { useProvidersStore } from '../../../stores/providers.ts';
import SettingsField from '../SettingsField.vue';
import SettingsScope from '../SettingsScope.vue';
import ProviderModelSelect from '../../../shared/ProviderModelSelect.vue';
import {
  isSelectableModelProvider, modelSelectValue as modelKey,
} from '../../../shared/providerModelSelect.ts';

const props = defineProps<{ active: boolean }>();
const settings = useSettingsStore();
const providers = useProvidersStore();
const titles = computed(() => settings.pageId === 'automation.titles');
const disabled = computed(() => titles.value && value('chatTitleEnabled') !== true);
const modelField = computed(() => titles.value ? 'chatTitleModelRef' : 'arbiterModelRef');
const reference = computed(() => value(modelField.value) as { provider: string; model: string } | null);
const selected = computed(() => reference.value ? providers.modelOf(reference.value) : null);

/**
 * Задание названия требует отдельного текстового запуска без инструментов.
 * Фильтр списка не меняет сохранённую пару при временной недоступности.
 */
function selectable(provider: Pick<ProviderEntry, 'available' | 'chatEnabled' | 'capabilities'>) {
  return isSelectableModelProvider(provider)
    && (!titles.value || provider.capabilities?.untrustedText === true);
}

const providerOptions = computed(() => providers.providers
  .filter(selectable)
  .map((provider) => ({
    ...provider,
    models: providers.visibleModels(provider, selected.value?.id ?? ''),
  }))
  .filter((provider) => provider.models.length));
const error = ref('');
const performanceLoading = ref(false);
const fields = computed(() => getSettingsFields(uiLocale.value).filter((field) =>
  field.resourceId === 'prefs' && field.address.pageId === settings.pageId && visible(field.key)));
const loaded = computed(() => settings.snapshot.resources.some((item) => item.id === 'prefs' && item.loaded));
const modelValue = computed(() => reference.value ? JSON.stringify(reference.value) : '');
const modelLost = computed(() => reference.value && !selected.value?.model);
const modelUnavailable = computed(() => {
  const provider = selected.value?.provider;

  return Boolean(provider && !selectable(provider));
});
const modelLabel = computed(() => reference.value
  ? `${reference.value.provider}:${reference.value.model}` : '');
const efforts = computed(() => selected.value?.model?.efforts ?? []);
const speeds = computed(() => chatSpeedModes(selected.value?.provider?.chatSpeed, selected.value?.model));

/**
 * При исчезновении ступени оставляем поле доступным для сброса.
 * В режиме модели чата допустимые параметры определятся только при отправке.
 */
function visible(key: string) {
  if (key === 'chatTitleSpeed') {
    return !!value(key) || speeds.value.some((mode) => mode !== 'standard');
  }

  return key !== 'chatTitleEffort' || !!value(key) || efforts.value.length > 0;
}

function choices(key: string) {
  return key === 'chatTitleSpeed'
    ? speeds.value.map((id) => ({ id, label: chatSpeedLabels[id] }))
    : efforts.value.map((id) => ({ id, label: id }));
}

function lostChoice(key: string) {
  const current = String(value(key) ?? '');

  return current && !choices(key).some((choice) => choice.id === current) ? current : '';
}

function value(key: string): JsonValue | undefined {
  settings.snapshot;

  return settings.getValue('prefs', key);
}

function numberValue(key: string): number | '' {
  const current = value(key);

  return typeof current === 'number' ? current : '';
}

function edit(key: string, next: JsonValue): void {
  settings.setField('prefs', key, next);
}

/**
 * Новая модель названий начинает с автоматических параметров.
 * У арбитра сохраняем поддерживаемую моделью ступень усилия.
 */
function selectModel(encoded: unknown): void {
  const reference = JSON.parse(String(encoded || 'null')) as JsonValue;

  edit(modelField.value, reference);

  if (titles.value) {
    edit('chatTitleEffort', '');
    edit('chatTitleSpeed', '');
  } else if (!efforts.value.includes(String(value('arbiterEffort') ?? ''))) {
    edit('arbiterEffort', '');
  }
}

/**
 * Регистрируется весь ресурс prefs, хотя текущая страница показывает его часть.
 * Сессия загружает его один раз и сохраняет адаптер после размонтирования формы.
 */
async function load(): Promise<void> {
  if (!props.active) {
    return;
  }

  performanceLoading.value = true;

  try {
    try {
      await loadPreferences();
    } catch (cause) {
      error.value = failureText(cause);
    }
  } finally {
    performanceLoading.value = false;
  }
}

watch(() => props.active, load, { immediate: true });
watch([() => props.active, () => settings.pageId], () => {
  if (props.active && (titles.value || settings.pageId === 'automation.arbiter') && !providers.loaded) {
    void providers.load();
  }
}, { immediate: true });
</script>

<style scoped>
.settings-preferences {
  display: grid;
  gap: 0;
  align-content: start;
  min-width: 0;
}
</style>
