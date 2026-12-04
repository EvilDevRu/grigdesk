<template>
  <div class="rows">
    <header class="repo-heading">
      <h3>
        {{ t('core.projectRepozitorii') }}
        <span v-if="draft.repos.length" class="repo-count">{{ draft.repos.length }}</span>
      </h3>
      <UiButton
        data-role="project-repo-add"
        :aria-label="t('core.projectDobavitRepozitoriy')"
        variant="ghost"
        tone="accent"
        data-context="workspace-toolbar"
        :disabled="readonly"
        @click="add"
      >
        <template #leading>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </template> {{ t('core.add') }} </UiButton>
    </header>
    <div v-if="draft.repos.length" class="repo-columns" aria-hidden="true">
      <span>{{ t('core.projectPutKRabocheyKopii') }}</span>
      <span>{{ t('core.projectMetka') }}</span>
    </div>
    <div
      v-for="({ repo, git, problem }, index) in rows"
      :key="index"
      class="row"
      data-role="project-repo-row"
      :data-repo-key="repo.key"
    >
      <UiField
        class="dir"
        :label="t('core.projectPutKRabocheyKopii')"
        data-context="workspace-repo"
        :data-label-repeat="index > 0"
        :error="errorOf(`repos.${index}.dir`)"
      >
        <UiInput
          :ref="(element) => setDirRef(index, element)"
          :model-value="repo.dir"
          data-role="project-repo-dir"
          data-context="workspace-path"
          :aria-describedby="git ? `${gitStatusId}-${index}` : undefined"
          :disabled="rowLocked(index)"
          v-tooltip="repo.dir"
          placeholder="/srv/project/service"
          @update:model-value="draft = setRepoDir(draft, index, String($event ?? ''))"
        >
          <template #trailing>
            <span
              v-if="git"
              :id="`${gitStatusId}-${index}`"
              v-tooltip="git"
              class="git-status"
              data-role="project-repo-git"
            >
              <ProjectIcon name="git" />
              <span class="ui-visually-hidden">{{ git }}</span>
            </span>
          </template>
        </UiInput>
      </UiField>

      <UiField
        class="key"
        :label="t('core.projectMetka')"
        data-context="workspace-repo"
        :data-label-repeat="index > 0"
        :error="errorOf(`repos.${index}.key`)"
      >
        <UiInput
          :ref="(element) => setKeyRef(index, element)"
          :model-value="repo.key"
          data-role="project-repo-key"
          :disabled="rowLocked(index)"
          :placeholder="t('core.projectRepoKeyAutomatic')"
          v-tooltip="repo.key"
          @update:model-value="draft = renameRepoKey(draft, index, String($event ?? ''))"
        />
      </UiField>

      <div class="repo-meta">
        <UiRadio
          :model-value="draft.defaultRepoKey"
          :value="repo.key"
          :name="defaultGroup"
          :disabled="readonly || !repo.key"
          data-role="project-repo-default"
          :data-repo-key="repo.key"
          @update:model-value="setDefault(index)"
        > {{ t('core.projectOsnovnoy') }} </UiRadio>
      </div>
      <span v-if="problem" class="path-problem" role="status">
        {{ problem }}
      </span>

      <span class="acts">
        <UiButton
          data-role="project-repo-up"
          data-context="project-repo-action"
          variant="ghost"
          :aria-label="t('core.projectPeremestitKeyVyshe', { key: repo.key || t('core.repositoryWord') })"
          v-tooltip="t('core.projectPeremestitVyshe')"
          :disabled="rowLocked(index) || index === 0 || rowLocked(index - 1)"
          @click="move(index, -1)"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <path d="m6 14 6-6 6 6" />
          </svg>
        </UiButton>
        <UiButton
          data-role="project-repo-down"
          data-context="project-repo-action"
          variant="ghost"
          :aria-label="t('core.projectPeremestitKeyNizhe', { key: repo.key || t('core.repositoryWord') })"
          v-tooltip="t('core.projectPeremestitNizhe')"
          :disabled="rowLocked(index) || index === draft.repos.length - 1 || rowLocked(index + 1)"
          @click="move(index, 1)"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <path d="m6 10 6 6 6-6" />
          </svg>
        </UiButton>
        <UiButton
          data-role="project-repo-remove"
          data-context="project-repo-action"
          variant="ghost"
          :aria-label="t('core.projectUbratKey', { key: repo.key || t('core.repositoryWord') })"
          :disabled="rowLocked(index)"
          v-tooltip="t('core.projectUbratStroku')"
          @click="remove(index)"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
            <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7M14 10v7" />
          </svg>
        </UiButton>
      </span>
    </div>

    <p v-if="!draft.repos.length" class="empty">{{ t('core.projectDobavteRabochuyuKopiyuChtoby') }}</p>


  </div>
</template>

<script setup lang="ts">
// Строки репозиториев: метка, путь, состояние проверки, выбор по умолчанию и порядок.
//
// Правки идут через чистые функции черновика, а не через мутацию строк: так выбор
// по умолчанию едет вместе с переименованной строкой, а форма не держит вторую
// копию этих правил. Состояние пути приходит снаружи: проверяет его сервер.
import { computed, nextTick, ref, useId, watch } from 'vue';

import { UiButton, UiField, UiInput, UiRadio, vTooltip, t } from '../../ui';
import ProjectIcon from './ProjectIcon.vue';
import { moveRepo, removeRepo, renameRepoKey, setRepoDir } from './projectDraft';
import type { ProjectDraft } from './projectDraft';

const draft = defineModel<ProjectDraft>({ required: true });

const props = defineProps<{
  errors: Array<{ path: string; message: string }>;
  checks: Record<string, { state: string; message: string }>;
  readonly?: boolean;
  lockedPrefix?: number;
}>();

const emit = defineEmits<{
  check: [dirs: string[]];
  // Явный выбор человека: форма сообщает о нём наружу, а не только пишет в черновик.
  selectRepo: [key: string];
}>();

const keyInputs = ref<Array<InstanceType<typeof UiInput> | null>>([]);
const dirInputs = ref<Array<InstanceType<typeof UiInput> | null>>([]);
const defaultGroup = computed(() => `project-default-${draft.value.id || 'new'}`);
const gitStatusId = useId();
const rows = computed(() => draft.value.repos.map((repo) => {
  const check = props.checks[repo.dir.trim()];
  const git = gitLabel(check?.state);

  return {
    repo,
    git,
    problem: check && !git && check.state !== 'dir' ? check.message : '',
  };
}));
const checkPaths = computed(() => [...new Set(draft.value.repos
  .map(({ dir }) => dir.trim())
  .filter((dir) => dir.startsWith('/') && !dir.includes('\u0000')))]);

// Проверяем и заблокированные строки при открытии. Передаём все подходящие пути
// одним списком, чтобы правка поля не вытеснила проверку остальных строк.
watch([() => draft.value.id, checkPaths], ([id, dirs], [previousId, previousDirs]) => {
  const pathsChanged = dirs.length !== previousDirs?.length
    || dirs.some((dir, index) => dir !== previousDirs?.[index]);

  if (dirs.length && (id !== previousId || pathsChanged)) {
    emit('check', dirs);
  }
}, { immediate: true });

function rowLocked(index: number): boolean {
  return Boolean(props.readonly || index < (props.lockedPrefix ?? 0));
}

function errorOf(path: string): string {
  return props.errors.find((error) => error.path === path)?.message ?? '';
}

/**
 * Оба вида рабочей копии используют значок Git, но получают разные подписи.
 * Каталог без Git и ошибки проверки значка не получают.
 */
function gitLabel(state: string | undefined): string {
  if (state === 'git') {
    return t('core.projectRepositoryGit');
  }

  return state === 'worktree' ? t('core.projectRepositoryWorktree') : '';
}

function setKeyRef(index: number, element: unknown): void {
  keyInputs.value[index] = element as InstanceType<typeof UiInput> | null;
}

function setDirRef(index: number, element: unknown): void {
  dirInputs.value[index] = element as InstanceType<typeof UiInput> | null;
}

/**
 * Выбор репозитория по умолчанию: он же снимает требование выбора, поставленное
 * удалением прежнего. О выборе сообщаем наружу — он уходит в UI-контекст.
 */
function setDefault(index: number): void {
  const repo = draft.value.repos[index];

  if (!repo) {
    return;
  }

  draft.value = {
    ...draft.value,
    defaultRepoKey: repo.key,
    defaultRepoRequired: false,
  };
  emit('selectRepo', repo.key);
}

function move(index: number, delta: number): void {
  draft.value = moveRepo(draft.value, index, delta);
}

function remove(index: number): void {
  draft.value = removeRepo(draft.value, index);
}

/**
 * Добавляет строку с автоматической меткой. Фокус сразу на пути,
 * по которому заполнится метка, если человек не задал её сам.
 */
async function add(): Promise<void> {
  const index = draft.value.repos.length;

  const repo = {
    key: '',
    dir: '',
    automaticKey: true,
  };

  draft.value = { ...draft.value, repos: [...draft.value.repos, repo] };
  await nextTick();
  dirInputs.value[index]?.focus();
}

/**
 * Фокус на поле строки по пути ошибки: форма ведёт человека к первой неправде.
 * Путь приходит из проверки ввода (`repos.1.dir`) и разбирается здесь же.
 */
function focus(path: string): boolean {
  const match = /^repos\.(\d+)\.(key|dir)$/u.exec(path);

  if (!match) {
    return false;
  }

  const index = Number(match[1]);
  const target = (match[2] === 'key' ? keyInputs : dirInputs).value[index];

  target?.focus();

  return Boolean(target);
}

defineExpose({ focus });
</script>

<style scoped>
.rows {
  display: flex;
  flex-direction: column;
}

.repo-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  min-height: 32px;
  margin-bottom: 8px;
  border-bottom: 1px solid var(--line);
}

.repo-heading h3 {
  margin: 0;
  font-size: var(--font-base);
  font-weight: 600;
}

.repo-count {
  margin-left: 6px;
  color: var(--ink-mid);
  font-size: var(--font-md);
  font-weight: 400;
}

.row, .repo-columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr) var(--workspace-label-column)
    var(--workspace-selection-column) var(--workspace-actions-column);
  gap: var(--workspace-column-gap);
  align-items: start;
}

.repo-columns {
  margin-bottom: 4px;
  font-size: var(--font-md);
  line-height: 18px;
  color: var(--workspace-label-color);
}

.row {
  padding-block: 4px;
}

.row + .row {
  border-top: 1px solid var(--line);
}

.key, .dir {
  min-width: 0;
}

.repo-meta {
  display: flex;
  align-items: center;
  grid-column: 3;
  grid-row: 1;
  min-width: 0;
}

.acts {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  grid-column: 4;
  grid-row: 1;
  min-height: var(--control-height);
}

.git-status {
  display: flex;
  color: var(--good);
}

.git-status svg {
  width: 16px;
  height: 16px;
}

.path-problem {
  grid-column: 1 / -1;
  grid-row: 2;
  min-width: 0;
  color: var(--warn);
  font-size: var(--font-md);
  overflow-wrap: anywhere;
}

.empty {
  margin: 0;
  padding: 8px 0;
  color: var(--ink-mid);
  font-size: var(--font-base);
}

@container project-detail (max-width: 660px) {
  .repo-columns {
    display: none;
  }

  .row {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 8px 12px;
    padding-block: 10px;
  }

  .dir {
    grid-column: 1 / -1;
    grid-row: 1;
  }

  .key {
    grid-column: 1 / -1;
    grid-row: 2;
  }

  .repo-meta {
    grid-column: 1;
    grid-row: 3;
  }

  .acts {
    grid-column: 2;
    grid-row: 3;
  }

  .path-problem {
    grid-column: 1 / -1;
    grid-row: 4;
  }

}
</style>
