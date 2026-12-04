<template>
  <div class="routes-page ui-workspace" data-ui-workspace :data-pane="pane"
       :data-perf-pending="loading ? '' : undefined">
    <UiTabs v-model="pane" class="routes-page__tabs" size="compact" :label="t('core.routeOblastMarshruta')">
      <UiTab value="catalog" controls="routes-catalog">{{ t('settings.marketplaceCatalog') }}</UiTab>
      <UiTab value="work" controls="routes-work">{{ t('core.routeMarshrut') }}</UiTab>
      <UiTab value="chat" controls="routes-chat">{{ t('core.routeAgentChat') }}</UiTab>
    </UiTabs>
    <aside id="routes-catalog" class="routes-page__catalog">
      <UiPaneHeader><template #title><h1>{{ t('core.routes') }}</h1></template></UiPaneHeader>
      <div class="routes-page__list">
        <ProjectSelect :model-value="profile" :projects="projects" :aria-label="t('core.taskEditProject')"
                       @update:model-value="selectProfile" />
        <UiButton v-if="draft" data-test="route-unpublished" variant="ghost" :pressed="showDraft"
                  @click="toggleDraft">{{ t('core.routeUnpublishedChanges') }}</UiButton>
        <UiButton v-if="document" data-test="catalog-bootstrap" variant="ghost" :pressed="bootstrap"
                  @click="selectRoute('')">{{ t('core.routeNachalnayaRazvedka') }}</UiButton>
        <UiSelectableRow v-for="(bundle, id) in document?.routes" :key="id"
                         :selected="id === routeId && !bootstrap" data-context="workspace-catalog"
                         @select="selectRoute(id)">
          {{ bundle.route.title || id }}
        </UiSelectableRow>
      </div>
    </aside>
    <main id="routes-work" class="routes-page__work">
      <UiPaneHeader inset="content">
        <template #title><h2>{{ title }}</h2></template>
        <template #meta>
          <span v-if="hash" class="mono" v-tooltip="hash">{{ hash.slice(0, 12) }}</span>
        </template>
        <template #actions>
          <UiButton v-if="operationId" data-test="route-check-publication" :disabled="saving"
                    @click="checkPublication">{{ t('core.routeProveritRezultat') }}</UiButton>
          <UiButton v-else data-test="route-save" tone="accent" variant="solid" :disabled="!canSave || archivedProfile"
                    @click="publish">{{ t('core.routeSavePublication') }}</UiButton>
        </template>
      </UiPaneHeader>
      <div class="routes-page__scroll">
        <UiLoadingState v-if="loading && !document" :label="t('core.routeZagruzhayu')" />
        <UiInlineMessage v-if="error" tone="danger">{{ error }}</UiInlineMessage>
        <UiInlineMessage v-else-if="unknownRoute" tone="warning">
          {{ t('core.routeMarshrutNeNayden') }}
        </UiInlineMessage>
        <UiInlineMessage v-if="notice" :tone="noticeError ? 'danger' : 'neutral'">{{ notice }}</UiInlineMessage>
        <div v-if="summary" class="routes-page__summary">
          <h3>{{ t('core.routeUnpublishedChanges') }}</h3>
          <RouteChangeSummary :changes="summary.changes" />
        </div>
        <p v-if="!document && !loading && !error">{{ t('core.routeKatalogNeOpublikovan') }}</p>
        <RouteReadWorkspace :document="document" :published-graph="graph" :route-id="routeId" :node-id="nodeId"
                            :bootstrap="bootstrap" :focused-path="focusedPath" :tab="tab"
                            @node="selectNode" @tab="setTab" />
      </div>
    </main>
    <RouteChat v-if="profile && !archivedProfile" id="routes-chat" :profile="profile" :issues="issues"
               :visible="!narrow || pane === 'chat'" @focus="focusProblem" />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import type { FactoryGraphData } from '../../../shared/pipeline/factoryGraphContracts.ts';
import type { RouteDraft, RouteDraftContent, RouteEditorIssue }
  from '../../../shared/pipeline/routesEditorContracts.ts';
import type { ProjectSummary } from '../../../shared/runtime/projectsContracts.ts';
import { sseSubscribe } from '../composables/useSse.ts';
import { useUiContextSource } from '../composables/useUiContextSource.ts';
import { failureText } from '../shared/apiClient.ts';
import { projectsApi } from '../shared/projectsApi.ts';
import { routesApi } from '../shared/routesApi.ts';
import { useRoutesStore } from '../stores/routes.ts';
import {
  UiButton, UiInlineMessage, UiLoadingState, UiPaneHeader, UiSelectableRow, UiTab, UiTabs, t, vTooltip,
} from '../ui';
import ProjectSelect from './projects/ProjectSelect.vue';
import RouteChangeSummary from './routes/RouteChangeSummary.vue';
import RouteChat from './routes/RouteChat.vue';
import RouteReadWorkspace from './routes/RouteReadWorkspace.vue';
import { useRoutePublication } from './routes/useRoutePublication.ts';

const PROJECT_KEY = 'grigdesk-project';
const route = useRoute();
const router = useRouter();
const store = useRoutesStore();
const projects = ref<ProjectSummary[]>([]);
const profile = ref('');
const archivedProfile = ref(false);
const hash = ref<string | null>(null);
const published = ref<RouteDraftContent | null>(null);
const draft = ref<RouteDraft | null>(null);
const showDraft = ref(false);
const loading = ref(true);
const error = ref('');
const graph = ref<FactoryGraphData | null>(null);
const focusedPath = ref('');
const pane = ref('work');
const narrowMedia = window.matchMedia('(max-width: 1200px)');
const narrow = ref(narrowMedia.matches);
const updateNarrow = (event: MediaQueryListEvent) => {
  narrow.value = event.matches;
};

let generation = 0;
let projectRequest = 0;
const context = useUiContextSource('routes', { layer: 'page', active: false });
const visibleHash = computed(() => typeof route.query.catalog === 'string'
  ? route.query.catalog : hash.value);
const explicitDraft = computed(() => typeof route.query.draft === 'string' ? route.query.draft : undefined);
const bootstrap = computed(() => route.query.scope === 'bootstrap');
const routeId = computed(() => {
  const routes = document.value?.routes ?? {};
  const id = String(route.query.route ?? '');

  return id ? (Object.hasOwn(routes, id) ? id : '') : Object.keys(routes)[0] ?? '';
});
const unknownRoute = computed(() => !bootstrap.value
  && Boolean(document.value && route.query.route && !routeId.value));
const nodeId = computed(() => String(route.query.node ?? ''));
const tab = computed(() => String(route.query.tab ?? 'graph'));
const document = computed<RouteDraft | null>(() => {
  if (showDraft.value && draft.value) {
    return draft.value;
  }

  const snapshot = published.value;

  return snapshot ? {
    ...snapshot,
    schema: 1,
    id: visibleHash.value ?? '',
    profile: profile.value,
    title: '',
    revision: 1,
    baseCatalogHash: visibleHash.value,
    baseSourceRevision: 0,
    state: 'published',
    createdAt: '',
    updatedAt: '',
    publication: null,
  } : null;
});
const title = computed(() => bootstrap.value ? t('core.routeNachalnayaRazvedka')
  : document.value?.routes[routeId.value]?.route.title || routeId.value || t('core.routes'));
const {
  summary, issues, canSave, notice, noticeError, operationId, saving,
  checkPublication, publish, inspectDraft,
} = useRoutePublication(profile, draft, hash, showPublished);

/**
 * Читает каталог и серверный черновик одного проекта. Публикация оставляет прежние ревизии адресуемыми.
 * Поколение запроса защищает выбранный профиль от позднего ответа после переключения.
 */
async function load(): Promise<void> {
  const request = ++generation;
  const id = profile.value;

  if (!id) {
    loading.value = false;

    return;
  }

  loading.value = true;
  error.value = '';

  try {
    const [catalog, drafts] = await Promise.all([routesApi.revisions(id), routesApi.drafts(id)]);
    const top = drafts[0];
    const selected = explicitDraft.value ?? (top?.state === 'editing' ? top.id : undefined);
    const nextHash = typeof route.query.catalog === 'string'
      ? route.query.catalog : catalog.currentCatalogHash;
    const [content, candidate] = await Promise.all([
      nextHash ? routesApi.catalog(id, nextHash) : null,
      selected ? routesApi.draft(id, selected) : null,
    ]);

    if (request !== generation) {
      return;
    }

    hash.value = catalog.currentCatalogHash;
    published.value = content;
    draft.value = !archivedProfile.value && (candidate?.state === 'editing' || explicitDraft.value)
      ? candidate : null;
    showDraft.value = Boolean(draft.value && (explicitDraft.value || !content));
    void inspectDraft();
  } catch (failure) {
    if (request === generation) {
      error.value = failureText(failure);
    }
  } finally {
    if (request === generation) {
      loading.value = false;
    }
  }
}

/**
 * Разрешает проект по адресу и списку активных проектов страницы.
 * Старт и изменения реестра используют один и тот же путь чтения.
 */
async function loadProjects(): Promise<void> {
  const request = ++projectRequest;
  const explicit = typeof route.query.profile === 'string' ? route.query.profile : '';
  const preferred = explicit || localStorage.getItem(PROJECT_KEY) || '';

  try {
    const available = await projectsApi.list();
    const found = available.find((item) => item.id === preferred);
    const other = explicit && !found ? await projectsApi.findDetail(explicit) : null;

    if (request !== projectRequest) {
      return;
    }

    projects.value = available;
    archivedProfile.value = Boolean(other);
    profile.value = found?.id ?? other?.id ?? (explicit ? '' : available[0]?.id ?? '');

    if (!profile.value) {
      loading.value = false;
      error.value = explicit ? t('core.routeProektProfileNeNayden', { profile: explicit }) : '';
    }
  } catch (failure) {
    if (request === projectRequest) {
      error.value = failureText(failure);
      loading.value = false;
    }
  }
}

watch(() => route.query.profile, () => void loadProjects());
watch(profile, () => {
  hash.value = null;
  published.value = null;
  draft.value = null;
  focusedPath.value = '';
  void load();
});
watch([explicitDraft, () => route.query.catalog], () => void load());
watch([profile, routeId], ([project, selected], previous) => {
  if (!project) {
    context.blur();

    return;
  }

  const value = { details: { project, route: selected || null } };

  if (project !== previous?.[0]) {
    context.focus(value);
  } else {
    context.update(value);
  }
});
watch(document, (snapshot) => {
  store.opened = snapshot ? {
    profile: snapshot.profile,
    readOnly: true,
    ...(showDraft.value ? { draftId: snapshot.id } : { catalogHash: snapshot.id }),
  } : null;
  store.serverSnapshot = snapshot;
  store.promptPreview = null;
  store.simulation = null;
  store.simulationError = '';
  store.promptPreviewBusy = false;
  store.promptPreviewError = '';
});
watch([profile, visibleHash, routeId, bootstrap, showDraft], async ([id, catalog, selected, scout, editing],
  _previous, cleanup) => {
  let stale = false;

  cleanup(() => {
    stale = true;
  });

  graph.value = null;

  if (!id || !catalog || !selected || scout || editing) {
    return;
  }

  const result = await routesApi.catalogGraph(id, catalog, selected).catch(() => null);

  if (!stale) {
    graph.value = result;
  }
});

const unsubscribe = sseSubscribe((name, data) => {
  if (name === 'projects-changed') {
    void loadProjects();
  }
  if (name === 'hello' || (['routes-catalog-changed', 'routes-draft-changed'].includes(name)
    && (data as { profile?: string } | null)?.profile === profile.value)) {
    void load();
  }
});

narrowMedia.addEventListener('change', updateNarrow);
void loadProjects();
onBeforeUnmount(() => {
  generation += 1;
  projectRequest += 1;
  unsubscribe();
  narrowMedia.removeEventListener('change', updateNarrow);
});

/**
 * После квитанции показывает новый current и убирает адрес закрытого черновика.
 * Если адрес уже указывает на каталог, связь перечитывается сразу.
 */
function showPublished(): void {
  if (!route.query.draft && !route.query.catalog) {
    void load();

    return;
  }

  void router.replace({ query: {
    ...route.query,
    draft: undefined,
    catalog: undefined,
  } });
}

function selectProfile(id: string): void {
  localStorage.setItem(PROJECT_KEY, id);
  void router.push({ path: '/routes', query: { profile: id } });
}

function selectRoute(id: string): void {
  pane.value = 'work';
  focusedPath.value = '';
  void router.replace({ query: {
    ...route.query,
    route: id || undefined,
    scope: id ? undefined : 'bootstrap',
    node: undefined,
    tab: 'graph',
  } });
}

function selectNode(id: string): void {
  focusedPath.value = '';
  void router.replace({ query: { ...route.query, node: id } });
}

function setTab(value: string): void {
  void router.replace({ query: { ...route.query, tab: value } });
}

function toggleDraft(): void {
  pane.value = 'work';
  void router.replace({ query: {
    ...route.query,
    catalog: undefined,
    draft: showDraft.value ? undefined : draft.value?.id,
  } });
}

/**
 * Открывает узел или полный JSON при выборе проблемы из чата.
 * Путь остаётся видимым для поиска поля в авторском снимке.
 */
function focusProblem(issue: RouteEditorIssue): void {
  pane.value = 'work';
  focusedPath.value = issue.path;
  void router.replace({ query: {
    profile: profile.value,
    draft: draft.value?.id,
    route: issue.routeId ?? undefined,
    scope: issue.scope === 'bootstrap' ? 'bootstrap' : undefined,
    node: issue.nodeId ?? undefined,
    tab: issue.nodeId ? 'graph' : 'json',
  } });
}
</script>

<style scoped>
.routes-page { display: grid; grid-template-columns: 200px minmax(0, 1fr) minmax(320px, 27%);
  height: 100%; min-height: 0; background: var(--surface); }
.routes-page__catalog { overflow: auto; border-right: 1px solid var(--line); background: var(--sidebar); }
.routes-page__list { display: grid; gap: 5px; padding: 8px; }
.routes-page__work { display: flex; flex-direction: column; overflow: hidden; container: route-work / inline-size; }
.routes-page__scroll { flex: 1; overflow: auto; }
.routes-page__summary, .routes-page__scroll > p { padding: 8px 12px; }
.routes-page__summary h3 { margin: 4px 0; font-size: inherit; }
.routes-page > :last-child { border-left: 1px solid var(--line); }
.routes-page__tabs { display: none; }
@media (max-width: 1200px) {
  .routes-page { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
  .routes-page__tabs { display: flex; }
  .routes-page:not([data-pane='catalog']) #routes-catalog,
  .routes-page:not([data-pane='work']) #routes-work,
  .routes-page:not([data-pane='chat']) #routes-chat { display: none; }
}
</style>
