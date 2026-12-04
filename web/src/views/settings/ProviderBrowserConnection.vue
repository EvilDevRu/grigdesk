<template>
  <UiDialog
    :open="true"
    :title="t('settings.browserCredentialsTitle', { provider: capability.name })"
    size="compact"
    :busy="saving"
    :dismissible="!saving"
    :footer-status="copyStatus === 'copied' && url ? t('settings.browserCredentialsLinkCopied') : undefined"
    @close="close"
  >
    <form v-if="ready" :id="formId" class="browser-connection" @submit.prevent="save">
      <div class="browser-connection__intro">
        <h3>{{ t('settings.browserCredentialsModelStep') }}</h3>
        <p>{{ t('settings.browserCredentialsAccountKey') }}</p>
      </div>
      <UiField v-if="!usingNewKey" :label="t('settings.browserCredentialsModelKey')" :error="error">
        <UiSelect v-model="keyId" :disabled="saving" @update:model-value="error = ''">
          <option v-for="item in keys" :key="item.id" :value="item.id">
            {{ item.current ? t('settings.browserCredentialsCurrentKey', { key: item.preview }) : item.preview }}
          </option>
        </UiSelect>
      </UiField>
      <UiField v-else :label="t('settings.browserCredentialsKeyInput')" :error="error">
        <UiPasswordInput
          v-model="newKey"
          autocomplete="new-password"
          :disabled="saving"
          @update:model-value="error = ''"
        />
      </UiField>
      <UiButton v-if="keys.length" class="browser-connection__key-option" :disabled="saving" @click="toggleKeyInput">
        {{ usingNewKey ? t('settings.browserCredentialsSavedKey') : t('settings.browserCredentialsNewKey') }}
      </UiButton>
    </form>
    <div v-else class="browser-connection">
      <div class="browser-connection__intro">
        <h3>{{ t('settings.browserCredentialsSignInStep') }}</h3>
        <p v-if="url">{{ t('settings.browserCredentialsWaiting', { provider: capability.name }) }}</p>
        <p v-else-if="!error" role="status">{{ t('settings.browserCredentialsStarting') }}</p>
      </div>
      <UiInlineMessage v-if="error" tone="danger">{{ error }}</UiInlineMessage>
      <template v-else-if="copyStatus === 'failed'">
        <UiInlineMessage tone="warning">{{ t('settings.browserCredentialsCopyFailed') }}</UiInlineMessage>
        <UiField :label="t('settings.browserCredentialsLink')">
          <UiInput ref="linkInput" :model-value="url" readonly />
        </UiField>
      </template>
    </div>
    <template #footer>
      <UiButton :disabled="saving" @click="close">{{ t('settings.accessProfilesCancel') }}</UiButton>
      <template v-if="url && !ready">
        <UiButton @click="copyLink">{{ t('settings.browserCredentialsCopyLink') }}</UiButton>
        <UiActionLink :href="url" target="_blank" rel="noopener noreferrer" variant="solid" tone="accent">
          {{ t('settings.browserCredentialsOpen') }}
        </UiActionLink>
      </template>
      <UiButton
        v-if="ready"
        type="submit"
        :form="formId"
        variant="solid"
        tone="accent"
        :disabled="!canSave"
      >
        {{ t('settings.browserCredentialsConnect') }}
      </UiButton>
      <UiButton v-else-if="error" variant="solid" tone="accent" @click="start">
        {{ t('settings.accessProfilesRetry') }}
      </UiButton>
    </template>
  </UiDialog>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, useTemplateRef } from 'vue';

import {
  decodeBrowserCredentialResult, type BrowserCredentialInput, type BrowserCredentialKey,
} from '../../../../shared/chat/browserCredentialContracts.ts';
import type { ProviderEntry } from '../../../../shared/chat/providersContracts.ts';
import { ApiError, api } from '../../shared/apiClient.ts';
import { writeClipboardText } from '../../shared/clipboard.ts';
import {
  UiActionLink, UiButton, UiDialog, UiField, UiInlineMessage, UiInput, UiPasswordInput, UiSelect, t,
} from '../../ui.ts';

const props = defineProps<{
  providerId: string;
  capability: NonNullable<ProviderEntry['browserCredentials']>;
}>();
const emit = defineEmits<{ close: []; saved: [] }>();
const formId = `browser-connection-${useId()}`;
const ready = ref(false);
const saving = ref(false);
const url = ref('');
const error = ref('');
const keys = ref<BrowserCredentialKey[]>([]);
const keyId = ref('');
const newKey = ref('');
const addingKey = ref(false);
const usingNewKey = computed(() => addingKey.value || !keyId.value);
const canSave = computed(() => !saving.value && (!usingNewKey.value || Boolean(newKey.value.trim())));
const copyStatus = ref<'' | 'copied' | 'failed'>('');
const linkInput = useTemplateRef('linkInput');

let attemptId = '';
let timer: ReturnType<typeof setTimeout> | undefined;
let stopped = false;

const route = `/api/providers/${encodeURIComponent(props.providerId)}/browser-credentials`;
const post = (input: BrowserCredentialInput) => api.post(route, input).then(decodeBrowserCredentialResult);

/**
 * Ошибка внешнего входа передаётся в интерфейс только как локализованный код.
 * Ответы провайдера и содержимое HTTP-запроса в мастере не выводятся.
 */
function errorText(cause: unknown): string {
  const code = cause instanceof ApiError ? (cause.data as { error?: string } | null)?.error : undefined;

  switch (code) {
    case 'expired_token': return t('settings.browserCredentialsExpired');
    case 'access_denied': return t('settings.browserCredentialsDenied');
    case 'invalid_key': return t('settings.browserCredentialsInvalidKey');
    case 'key_account_conflict': return t('settings.browserCredentialsKeyAccountConflict');
    case 'conflict': return t('settings.browserCredentialsConflict');
    default: return t('settings.browserCredentialsUnavailable');
  }
}

const cancelAttempt = () => {
  clearTimeout(timer);

  if (attemptId) {
    void post({ action: 'cancel', attemptId }).catch(() => undefined);
    attemptId = '';
  }
};

/**
 * Планируем следующий опрос по интервалу сервера и не продолжаем после
 * закрытия окна. При успехе человеку доступны только проекции ключей.
 */
function pollAfter(retryMs: number): void {
  if (stopped) {
    return;
  }

  timer = setTimeout(async () => {
    try {
      const result = await post({ action: 'poll', attemptId });

      if (stopped) {
        return;
      }

      if (result.state === 'waiting') {
        pollAfter(result.retryMs);
      } else if (result.state === 'ready') {
        keys.value = result.keys;
        keyId.value = result.keys.find((key) => key.current)?.id ?? result.keys[0]?.id ?? '';
        ready.value = true;
        url.value = '';
      }
    } catch (cause) {
      if (!stopped) {
        url.value = '';
        error.value = errorText(cause);
        cancelAttempt();
      }
    }
  }, retryMs);
}

/**
 * Запускаем опрос после получения ссылки. Открытие страницы и копирование
 * остаются отдельными действиями пользователя.
 */
async function start(): Promise<void> {
  cancelAttempt();
  error.value = '';
  url.value = '';
  copyStatus.value = '';
  newKey.value = '';
  addingKey.value = false;

  try {
    const result = await post({ action: 'start' });

    if (result.state !== 'open') {
      throw new Error('browser_credentials_response');
    }

    attemptId = result.attemptId;

    if (stopped) {
      cancelAttempt();

      return;
    }

    const target = new URL(result.url);

    if (target.protocol !== 'https:' || target.origin !== props.capability.origin
      || target.username || target.password) {
      throw new Error('browser_credentials_url');
    }

    url.value = target.href;
    pollAfter(result.retryMs);
  } catch (cause) {
    if (!stopped) {
      error.value = errorText(cause);
      cancelAttempt();
    }
  }
}

/**
 * Копируем подтверждённую ссылку. Поздний результат Clipboard API
 * не должен менять статус уже закрытого или повторно запущенного мастера.
 */
async function copyLink(): Promise<void> {
  const target = url.value;
  const copied = await writeClipboardText(target);

  if (stopped || url.value !== target) {
    return;
  }

  copyStatus.value = copied ? 'copied' : 'failed';

  if (!copied) {
    await nextTick();
    linkInput.value?.focus();
    linkInput.value?.select();
  }
}

function toggleKeyInput(): void {
  addingKey.value = !addingKey.value;
  error.value = '';
}

/**
 * Ключ отправляется только при сохранении. После успешной публикации
 * родитель перечитывает обновлённый доступ и запрашивает квоту.
 */
async function save(): Promise<void> {
  if (!canSave.value) {
    return;
  }

  saving.value = true;
  error.value = '';

  try {
    const result = await post({
      action: 'save',
      attemptId,
      ...(usingNewKey.value ? { key: newKey.value } : { keyId: keyId.value }),
    });

    if (result.state !== 'saved') {
      throw new Error('browser_credentials_response');
    }

    attemptId = '';
    newKey.value = '';
    emit('saved');
  } catch (cause) {
    error.value = errorText(cause);

    const code = cause instanceof ApiError ? (cause.data as { error?: string } | null)?.error : undefined;

    if (code === 'conflict' || code === 'expired_token') {
      ready.value = false;
      cancelAttempt();
    }
  } finally {
    saving.value = false;
  }
}

function close(): void {
  emit('close');
}

onMounted(() => void start());
onBeforeUnmount(() => {
  stopped = true;
  newKey.value = '';
  cancelAttempt();
});
</script>

<style scoped>
.browser-connection {
  display: grid;
  gap: 16px;
}

.browser-connection__intro {
  display: grid;
  gap: 4px;
}

.browser-connection__intro h3,
.browser-connection__intro p {
  margin: 0;
}

.browser-connection__intro h3 {
  font-size: var(--font-lg);
  font-weight: 600;
}

.browser-connection__intro p {
  color: var(--ink-low);
  line-height: 1.5;
}

.browser-connection__key-option {
  justify-self: start;
}
</style>
