<template>
  <section class="route-chat" :aria-label="t('core.routeAgentChat')">
    <UiPaneHeader><template #title><h2>{{ t('core.routeAgentChat') }}</h2></template></UiPaneHeader>
    <UiInlineMessage v-if="error" tone="danger" role="alert">{{ error }}</UiInlineMessage>
    <UiLoadingState v-else-if="!session" :label="t('core.routeZagruzhayu')" />
    <div ref="feed" class="route-chat__feed" role="log">
      <p v-if="session && !session.messages.length" class="muted">{{ t('core.routeAgentEmpty') }}</p>
      <article v-for="(message, index) in session?.messages" :key="`${message.role}:${message.pid || index}`"
               class="route-chat__message" :data-role="message.role">
        <ChatMarkdown :text="message.text || ''" :chat-id="id" />
      </article>
      <p v-if="running" role="status">{{ t('core.routeAgentWorking') }}</p>
      <RouteProblems v-if="issues.length" :issues="issues" :stale="false" @focus="$emit('focus', $event)" />
    </div>
    <template v-if="session">
      <ChatQuestion v-if="question" :req="question"
                    @answer="chat.answerQuestion(question.pid, $event)"
                    @skip="chat.answerQuestion(question.pid, [])" />
      <ChatPermission v-if="permission" :req="permission"
                      @answer="answerPermission" />
      <form class="route-chat__composer" @submit.prevent="send">
        <div class="route-chat__controls">
          <ProviderModelSelect compact :providers="providers.providers" value-format="id"
                               :model-value="current.id" :aria-label="t('core.chatModelPicker')"
                               :disabled="running" @change="selectModel">
            <option v-if="!current.id" value="" disabled>{{ t('core.chatModelPicker') }}</option>
            <optgroup v-for="provider in groups" :key="provider.id" :label="provider.name">
              <option v-for="model in provider.models" :key="model.id" :value="model.id"
                      :disabled="model.nonChat">{{ model.name || model.id }}</option>
            </optgroup>
          </ProviderModelSelect>
          <ChatEffortSlider v-if="current.model?.efforts?.length" :model-value="session.effort || ''"
                            :levels="current.model.efforts" :hints="effortHints"
                            :disabled="running" @update:model-value="chat.setEffort(id, $event)" />
        </div>
        <UiTextarea v-model="message" :aria-label="t('core.routeAgentMessage')"
                    :placeholder="t('core.routeAgentMessage')" @keydown.ctrl.enter.prevent="send" />
        <UiButton type="submit" tone="accent" variant="solid"
                  :disabled="!message.trim() || !current.model || sending">{{ t('core.routeAgentSend') }}</UiButton>
      </form>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';

import type { RouteEditorIssue } from '../../../../shared/pipeline/routesEditorContracts.ts';
import { localizeProviderEffortHints } from '../../features/providers/providerLocale.ts';
import { failureText } from '../../shared/apiClient.ts';
import { isSelectableModelProvider } from '../../shared/providerModelSelect.ts';
import { useChatStore } from '../../stores/chat.ts';
import { useProvidersStore } from '../../stores/providers.ts';
import {
  UiButton, UiInlineMessage, UiLoadingState, UiPaneHeader, UiTextarea, t, uiLocale,
} from '../../ui';
import ProviderModelSelect from '../../shared/ProviderModelSelect.vue';
import ChatEffortSlider from '../chat/EffortSlider.vue';
import ChatMarkdown from '../chat/ChatMarkdown.vue';
import ChatPermission from '../chat/ChatPermission.vue';
import ChatQuestion from '../chat/ChatQuestion.vue';
import RouteProblems from './RouteProblems.vue';

const props = defineProps<{
  profile: string;
  issues: RouteEditorIssue[];
  visible: boolean;
}>();

defineEmits<{ focus: [issue: RouteEditorIssue] }>();

const chat = useChatStore();
const providers = useProvidersStore();
const id = ref('');
const message = ref('');
const error = ref('');
const sending = ref(false);
const feed = ref<HTMLElement | null>(null);
const session = computed(() => chat.session(id.value));
const current = computed(() => providers.modelOf(session.value?.modelRef || session.value?.model));
const effortHints = computed(() =>
  localizeProviderEffortHints(current.value.provider?.id, current.value.model, uiLocale),
);
const groups = computed(() => providers.providers.filter(isSelectableModelProvider)
  .map((provider) => ({ ...provider, models: providers.visibleModels(provider, current.value.id) }))
  .filter((provider) => provider.models.length));
const running = computed(() => Boolean(session.value?.sending || chat.runtimeFor(id.value)?.active));
const permission = computed(() => chat.permFor(id.value));
const question = computed(() => chat.questionFor(id.value));
const visibility = chat.registerSurface(Symbol('routes'));

watch([id, () => props.visible], ([value, visible]) => visibility.update({
  chatId: value,
  visible: Boolean(value) && visible,
}));
onBeforeUnmount(visibility.dispose);

watch(() => props.profile, async (profile, _previous, cleanup) => {
  let stale = false;

  cleanup(() => {
    stale = true;
  });

  id.value = '';
  error.value = '';
  message.value = '';
  sending.value = false;

  try {
    const [chatId] = await Promise.all([chat.ensureRouteChat(profile), providers.load()]);

    if (!stale) {
      id.value = chatId;
    }
  } catch (failure) {
    if (!stale) {
      error.value = failureText(failure);
    }
  }
}, { immediate: true });

watch(() => session.value?.messages.length, () => {
  if (feed.value) {
    feed.value.scrollTop = feed.value.scrollHeight;
  }
}, { flush: 'post' });

function selectModel(event: Event): void {
  chat.setModel(id.value, (event.target as HTMLSelectElement).value);
}

function answerPermission(allow: boolean, remember: boolean, comment?: string, choice?: string): void {
  if (permission.value) {
    void chat.answerPerm(permission.value.pid, allow, remember, comment, choice);
  }
}

/**
 * Передаёт текст общему стору, который ведёт очередь, доставку и восстановление хода.
 * Ответ прошлого профиля не сбрасывает новый ввод после переключения.
 */
async function send(): Promise<void> {
  const chatId = id.value;
  const text = message.value.trim();

  if (!chatId || !text || !current.value.model || sending.value) {
    return;
  }

  sending.value = true;
  message.value = '';

  try {
    const added = await chat.send(chatId, text);

    if (added === false && id.value === chatId && !message.value) {
      message.value = text;
    }
  } finally {
    if (id.value === chatId) {
      sending.value = false;
    }
  }
}
</script>

<style scoped>
.route-chat { display: flex; flex-direction: column; min-height: 0; min-width: 0; }
.route-chat__feed { flex: 1; min-height: 10rem; overflow: auto; padding: 12px; }
.route-chat__message { overflow-wrap: anywhere; padding: 6px 0; }
.route-chat__message[data-role='user'] { background: var(--surface-2); padding: 8px; }
.route-chat__composer { display: grid; gap: 8px; padding: 12px; border-top: 1px solid var(--line); }
.route-chat__controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.route-chat__composer > :last-child { justify-self: end; }
</style>
