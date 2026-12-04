<template>
  <div class="code-panel" :class="{ compact, narrow: codePanelNarrow }"
       :aria-busy="loading ? 'true' : undefined" @keydown="onCodeKeydown">
    <div ref="panelHeader" class="code-head" tabindex="-1">
      <UiPaneHeader class="code-pane-heading" :data-ui-host-actions="compact ? '' : undefined">
        <template #title><h2>{{ t('core.code') }}</h2></template>
        <template #actions>
          <UiIconButton v-if="tab === 'files' && !fileHistoryActive" role="embedded"
                        data-context="tool-dock-quick-open" data-action="quick-open-launch"
                        :disabled="!canQuickOpen" :label="t('core.codeBystroeOtkrytie')"
                        v-tooltip.bottom="t('core.codeBystroeOtkrytie')" @click="setQuickOpen(true)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
                 stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M14 20H5V4h9l5 5v3 M14 4v5h5 M20 20l2 2" />
              <circle cx="17.5" cy="17.5" r="3.5" />
            </svg>
          </UiIconButton>
          <UiIconButton v-if="!codePanelNarrow" class="navigator-toggle" role="embedded"
                        data-context="tool-dock-navigator"
                        :pressed="!navigatorCollapsed" :aria-expanded="!navigatorCollapsed"
                        :label="navigatorToggleLabel" v-tooltip.bottom="navigatorToggleLabel"
                        @click="navigatorCollapsed = !navigatorCollapsed">
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5"
                 stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="2.5" y="3" width="15" height="14" rx="2" />
              <path d="M7 3v14" />
            </svg>
          </UiIconButton>
        </template>
      </UiPaneHeader>
      <!-- Выбор рабочей копии живёт в шапке, а не отдельным блоком панели: там он
           виден и при свёрнутом дереве, а панели остаётся один смысл — содержимое. -->
      <div class="head-ctx">
        <div v-if="showsProjectPicker" class="head-pick project" v-tooltip="t('core.taskEditProject')">
          <label for="code-project">{{ t('core.codeProekt') }}</label>
          <ProjectSelect id="code-project" compact data-context="code-head-select"
                         :projects="projects" :model-value="project" @update:model-value="selectProject" />
        </div>
        <div v-if="showsContextPicker" class="head-pick tree"
             v-tooltip="context?.treePath || t('core.diffDesignWorkingCopy')">
          <label for="code-context">{{ t('core.codeRabochayaKopiya') }}</label>
          <UiSelect id="code-context" compact data-context="code-head-select"
                    option-layout="inline"
                    :model-value="contextId" @change="selectContext">
            <template #value>{{ headContext }}</template>
            <optgroup v-for="group in contextGroups" :key="group.repoKey" :label="group.repoKey">
              <option v-for="item in group.items" :key="item.id" :value="item.id"
                      :title="item.treePath" :data-description="item.description">
                {{ item.label }}
              </option>
            </optgroup>
          </UiSelect>
        </div>
        <span v-else-if="headContext" class="tlabel mono"
              v-tooltip="context?.treePath">{{ headContext }}</span>
        <CodeBranchControl v-if="context?.main" :key="context.id"
                           :context="{ project, repoKey, treePath }"
                           :branch="git?.branch || context.branch"
                           :disabled="contextLoading || gitActionBusy"
                           @changed="activate({ preserve: true })" />
      </div>
    </div>

    <!-- Холодный запуск сразу занимает финальную сетку. Без этого сначала был
         короткий пустой экран «Загрузка…», а затем вся рабочая область прыгала. -->
    <UiDialog :open="quickOpenActive" size="compact" :title="t('core.codeBystroeOtkrytie')"
              data-testid="quick-open-dialog" initial-focus='[data-action="quick-open-query"]'
              :mobile-fullscreen="false" @update:open="setQuickOpen">
      <UiInput v-model="quickQuery" data-action="quick-open-query"
               :aria-label="t('core.codeBystroeOtkrytie')"
               :placeholder="t('core.codeVvediteChastImeniFayla')" @keydown="onQuickKeydown" />
      <UiLoadingState v-if="quickLoading" variant="inline" data-action="quick-open-loading"
                      :label="t('core.codeQuickOpenLoading')" />
      <UiInlineMessage v-else-if="quickError" tone="danger" data-action="quick-open-error">
        {{ quickError }}
        <UiButton variant="ghost" data-action="quick-open-retry" @click="scheduleQuickOpen">
          {{ t('core.codeQuickOpenRetry') }}
        </UiButton>
      </UiInlineMessage>
      <UiInlineMessage v-else-if="quickQuery.trim() && !quickFiles.length" tone="neutral"
                       data-action="quick-open-empty">
        {{ t('core.codeQuickOpenNichegoNaydeno') }}
      </UiInlineMessage>
      <div ref="quickResultsHost" class="quick-results" role="group"
           :aria-label="t('core.codeQuickOpenResults')">
        <UiButton v-for="(rel, index) in quickFiles" :key="rel" block variant="ghost"
                  data-action="quick-open-item" :data-file="rel" :pressed="index === quickIndex"
                  @click="pickQuickFile(index)" @focus="quickIndex = index">
          <span class="quick-path mono">{{ rel }}</span>
        </UiButton>
      </div>
      <template #footer>
        <UiButton @click="setQuickOpen(false)">
          {{ t('core.codeQuickOpenClose') }}
        </UiButton>
      </template>
    </UiDialog>

    <div v-if="loading" ref="layHost" class="lay code-loading"
         :class="layoutClasses"
         :style="compactStyle">
      <aside class="rail" aria-hidden="true">
        <span v-for="index in 3" :key="index" class="loading-rail-item"></span>
      </aside>
      <aside class="panel loading-panel" aria-hidden="true">
        <div class="code-search">
          <UiSkeleton shape="block" height="30px" />
        </div>
        <div class="search-flags">
          <UiSkeleton width="min(130px, 100%)" height="18px" />
          <UiSkeleton width="min(105px, 100%)" height="18px" />
        </div>
        <div class="scroll tree">
          <CodeRowSkeletons kind="files" />
        </div>
      </aside>
      <div v-if="!navigatorCollapsed" class="code-split loading-split" aria-hidden="true">
        <span></span>
      </div>
      <section class="editorwrap loading-editor" aria-hidden="true">
        <div class="ehead"><span class="loading-path"></span></div>
        <div class="ebody"><span class="loading-status">{{ t('core.codeZagruzkaKoda') }}</span></div>
      </section>
    </div>
    <div v-else-if="!project && !projects.length" class="empty">
      {{ t('core.codeNoActiveProjects') }}
      <router-link to="/projects">{{ t('core.codeProekty') }}</router-link>.
    </div>

    <div v-else ref="layHost" class="lay" :class="layoutClasses"
         :style="compactStyle">
      <!-- Рейка разделов слева, как activity bar в VS Code: три небольшие кнопки вместо
           вкладок в шапке. Шапка остаётся контексту, а переключатель стоит на одном месте
           при любой ширине — в узкой раскладке он же возвращает навигатор поверх редактора. -->
      <aside class="rail" :aria-label="t('core.codeRazdelyKoda')">
        <UiIconButton class="rail-item" role="rail" data-context="code-rail-item" data-tab="files"
                      aria-controls="code-navigator" :pressed="mainTab === 'files'"
                      :label="t('core.diffDesignFiles')" v-tooltip="t('core.codeFaylyDerevoIPoisk')"
                      @click="setMainTab('files')">
          <svg class="ic" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
               stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M6 3h8l4 4v14H6z M14 3v4h4" />
          </svg>
        </UiIconButton>
        <UiIconButton class="rail-item" role="rail" data-context="code-rail-item" data-tab="changes"
                      aria-controls="code-navigator" :pressed="mainTab === 'changes'"
                      :label="changesRailLabel" v-tooltip="changesRailLabel"
                      @click="setMainTab('changes')">
          <svg class="ic" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
               stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M6 3v12 M15 6a3 3 0 1 0 6 0 3 3 0 1 0-6 0 M3 18a3 3 0 1 0 6 0 3 3 0 1 0-6 0 M18 9a9 9 0 0 1-9 9" />
          </svg>
          <span v-if="changePathCount" class="rail-badge mono" aria-hidden="true">{{ changePathCount }}</span>
        </UiIconButton>
        <UiIconButton class="rail-item" role="rail" data-context="code-rail-item" data-tab="commits"
                      aria-controls="code-navigator" :pressed="mainTab === 'commits'"
                      :label="t('settings.commits')" v-tooltip="t('core.codeKommityZhurnalIOtrezki')"
                      @click="setMainTab('commits')">
          <svg class="ic" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
               stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 1 0 0-7 M2.5 12h6 M15.5 12h6" />
          </svg>
        </UiIconButton>
      </aside>

      <!-- Панель — только содержимое: дерево файлов либо изменения. Проект и рабочая
           копия выбираются в шапке раздела. -->
      <aside id="code-navigator" class="panel">
        <div v-if="error" class="perr">{{ error }}</div>
        <div v-if="!projectHasRepos" class="pnote"> {{ t('core.codePutiRepozitorievNeZadany') }} <router-link to="/projects">{{ t('core.codeProekty') }}</router-link>.
        </div>
        <div v-if="unavailableRepos.length" class="pnote context-warning">
          <span>{{ t('core.codeNedostupnyeRepozitorii') }}</span>
          <span v-for="item in unavailableRepos" :key="item.repoKey" class="unavailable-repo mono">
            {{ item.repoKey }} — {{ item.repoDir }}
          </span> {{ t('core.codeProverPutiVRazdele') }} <router-link to="/projects">{{ t('core.codeProekty') }}</router-link>.
        </div>

        <div v-if="!fileHistoryActive && tab === 'files'" class="code-search">
          <UiSearchInput
            v-model="searchQuery"
            data-action="code-search"
            :placeholder="t('core.codePoiskPoKodu')"
            :aria-label="t('core.codePoiskPoKodu')"
            @keydown.enter.prevent="openFirstSearchResult"
          />
        </div>

          <div v-if="tab === 'files' && !fileHistoryActive" class="search-flags">
            <UiSwitch :model-value="!searchFlags.case" data-action="search-case"
                      @change="toggleSearchFlag('case')">
              {{ t('core.codePoiskBezUchetaRegistra') }}
            </UiSwitch>
            <UiSwitch :model-value="searchFlags.word" data-action="search-word"
                      @change="toggleSearchFlag('word')">
              {{ t('core.codeSlovoTselikom') }}
            </UiSwitch>
          </div>

        <!-- Композер относится к изменениям, но живёт внизу панели: дерево получает
             высоту первым, а пустой индекс больше не отнимает четверть экрана. -->
        <div v-if="!fileHistoryActive && tab === 'git' && gitPane === 'changes' && git"
             class="git-footer">
          <div class="git-compose" :class="{ open: commitComposerOpen, amend: amendCommit }">
            <div class="git-compose-head">
              <UiPressable class="commit-disclosure" data-context="code-commit-disclosure"
                           data-action="commit-disclosure" :aria-expanded="commitComposerOpen"
                           @click="toggleCommitComposer">
                <span class="git-compose-title">{{ commitComposerTitle }}</span>
                <span class="git-index-state" :class="{ empty: !git.staged.length }">
                  {{ commitIndexLabel }}
                </span>
                <span class="commit-chevron" aria-hidden="true">
                  {{ commitComposerOpen ? '▾' : '▸' }}
                </span>
              </UiPressable>
              <UiPopover v-if="commitComposerOpen" has-popup="dialog" placement="top-end"
                         :style="{ width: 'min(300px, calc(100vw - 20px))' }">
                <template #trigger>
                  <UiIconButton role="embedded" data-context="code-commit"
                                data-action="commit-more" :label="t('core.codeDopolnitelnyeDeystviyaKommita')"
                                v-tooltip="t('core.codeDopolnitelnyeDeystviyaKommita')">
                    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                      <circle cx="3" cy="8" r="1.15" />
                      <circle cx="8" cy="8" r="1.15" />
                      <circle cx="13" cy="8" r="1.15" />
                    </svg>
                  </UiIconButton>
                </template>
                <template #default="{ close }">
                  <div class="code-popover-panel commit-more-panel">
                    <strong class="code-popover-title">{{ t('core.codeDeystviyaKommita') }}</strong>
                    <UiSwitch v-model="amendCommit" class="amend-toggle"
                              data-context="code-commit-amend" data-action="amend"
                              :disabled="gitActionBusy || !amendAvailable"
                              v-tooltip="amendTitle"
                              :aria-description="amendTitle"
                              @change="changeAmend"> {{ t('core.codeDopolnitPosledniyKommit') }} </UiSwitch>
                    <UiButton block variant="ghost" data-context="code-popover-action"
                              data-action="undo-commit" :loading="gitBusy === 'undo'"
                              :disabled="gitActionBusy || !undoAvailable" v-tooltip="undoTitle"
                              @click="undoGitCommit(); close('action')"> {{ t('core.codeOtmenitPosledniyKommit') }} </UiButton>
                  </div>
                </template>
              </UiPopover>
            </div>
            <p v-if="!commitComposerOpen" class="commit-empty-hint">
              {{ commitComposerHint }}
            </p>
            <div v-else class="git-compose-body">
              <div v-if="amendCommit" class="amend-active-row">
                <span>{{ t('core.codePosledniyLokalnyyKommitBudet') }}</span>
                <UiButton variant="ghost" data-context="code-commit"
                          data-action="leave-amend" @click="leaveAmend"> {{ t('core.codeVyytiIzAmend') }} </UiButton>
              </div>
              <!-- `rows="1"` оставляет поле компактным, но сохраняет многострочное сообщение. -->
              <UiTextarea
                v-model="commitMessage"
                class="commit-message"
                data-context="code-commit"
                rows="1"
                maxlength="5000"
                :placeholder="t('core.codeSoobschenieKommita')"
                :aria-label="t('core.codeSoobschenieKommita')"
                :disabled="gitActionBusy"
                @keydown.enter="commitOnShortcut"
              />
              <div class="git-compose-actions">
                <UiIconButton
                  class="generate-commit"
                  role="embedded"
                  data-context="code-commit"
                  :label="t('core.codeSostavitSoobscheniePoStaged')"
                  v-tooltip="t('core.codeSostavitSoobscheniePoStaged')"
                  :loading="gitBusy === 'generate'"
                  :disabled="gitActionBusy || !git.staged.length"
                  @click="generateCommitMessage"
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35"
                       stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="m8 1.5 1.1 3.4L12.5 6 9.1 7.1 8 10.5 6.9 7.1 3.5 6l3.4-1.1z" />
                    <path d="m13 10 .55 1.45L15 12l-1.45.55L13 14l-.55-1.45L11 12l1.45-.55z" />
                  </svg>
                </UiIconButton>
                <UiButton
                  class="commit-action"
                  data-context="code-commit"
                  variant="solid"
                  tone="accent"
                  :loading="gitBusy === 'commit'"
                  :disabled="gitActionBusy || (!amendCommit && !git.staged.length)
                    || !commitMessage.trim()"
                  @click="commitGitChanges"
                >{{ amendCommit ? t('core.codeDopolnitKommit') : t('core.codeSozdatKommit') }}</UiButton>
              </div>
            </div>
          </div>
          <div class="git-sync-row">
            <p v-if="trackingNote" class="git-notice git-tracking-note"
               :class="trackingNote.type"
               v-tooltip="trackingNote.hint">
              {{ trackingNote.text }}
            </p>
            <span v-else class="grow"></span>
            <div class="git-remote-actions" role="group" :aria-label="t('core.codeSinhronizatsiyaSRemote')">
              <UiIconButton
                class="fetch-action"
                role="embedded"
                data-context="code-commit"
                data-action="fetch"
                :label="t('core.codeGitFetchLabel')"
                v-tooltip="t('core.codeGitFetchHint')"
                :loading="gitBusy === 'fetch'"
                :disabled="gitActionBusy || !fetchRemoteLabel"
                @click="fetchGitRemote"
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"
                     stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M13 6a5 5 0 0 0-8.5-2L2 6m0-3v3h3M3 10a5 5 0 0 0 8.5 2l2.5-2m0 3v-3h-3" />
                </svg>
              </UiIconButton>
              <UiIconButton
                class="pull-action"
                role="embedded"
                data-context="code-commit"
                data-action="pull"
                :label="t('core.codeGitPullLabel')"
                v-tooltip="t('core.codeGitPullHint')"
                :loading="gitBusy === 'pull'"
                :disabled="gitActionBusy || !git.tracking?.upstream || git.tracking?.detached"
                @click="pullGitChanges"
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"
                     stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M8 2v8M4.8 7.4 8 10.6l3.2-3.2M3 13.5h10" />
                </svg>
              </UiIconButton>
              <UiIconButton
                class="push-action"
                role="embedded"
                data-context="code-commit"
                :label="pushLabel"
                :loading="gitBusy === 'push'"
                :disabled="gitActionBusy || git.tracking?.detached"
                v-tooltip="pushTitle"
                @click="pushGitChanges"
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"
                     stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M8 11V3M4.8 6.2 8 3l3.2 3.2M3 13.5h10" />
                </svg>
              </UiIconButton>
            </div>
          </div>
        </div>

        <div v-if="fileHistoryActive" class="scroll tree file-history">
          <div class="subhead file-history-head">
            <UiIconButton role="embedded" data-context="code-group-action"
                          data-action="close-file-history" :label="t('core.codeVernutsya')"
                          v-tooltip="t('core.codeVernutsyaKDerevu')" @click="closeFileHistory()">←</UiIconButton>
            <span class="subtitle">{{ t('core.codeIstoriya') }}</span>
            <span class="grow"></span>
            <span class="cnt mono">{{ fileHistoryEntries.length }}</span>
          </div>
          <div class="history-path mono" v-tooltip="fileHistoryPath">{{ fileHistoryPath }}</div>
          <UiLoadingState v-if="fileHistoryLoading" :label="t('core.codeChitayuIstoriyu')" >
            <UiSkeletonLayout layout="list" :header="false" />
          </UiLoadingState>
          <div v-else-if="fileHistoryError" class="perr">{{ fileHistoryError }}</div>
          <div v-else-if="!fileHistoryEntries.length" class="pnote">{{ t('core.codeIstoriyaFaylaPusta') }}</div>
          <UiPressable v-for="entry in fileHistoryEntries" :key="entry.hash"
                       class="commit file-history-entry" data-context="code-commit-row"
                       :data-hash="entry.hash" :class="{ sel: fileHistorySelected === entry.hash }"
                       :pressed="fileHistorySelected === entry.hash" v-tooltip="entry.when"
                       @click="openFileHistoryEntry(entry)">
            <span class="hash mono">{{ entry.hash.slice(0, 7) }}</span>
            <span class="subj">{{ entry.subject }}</span>
            <span v-if="entry.path !== fileHistoryPath" class="history-old-path mono">
              {{ entry.path }}
            </span>
          </UiPressable>
        </div>

        <div v-else-if="tab === 'files' && searchActive"
             class="scroll tree code-search-results">
          <UiLoadingState v-if="searchLoading" :label="t('core.codeIschu')" variant="inline" />
          <div v-else-if="searchError" class="perr">{{ searchError }}</div>
          <template v-else>
            <template v-if="searchResult?.files.length">
              <div class="subhead search-result-head">
                <span class="subtitle">{{ t('core.diffDesignFiles') }}</span>
                <span class="cnt mono">{{ searchResult.files.length }}</span>
              </div>
              <UiPressable v-for="file in searchResult.files" :key="`file:${file.path}`"
                           class="trow search-result" data-search-kind="file"
                           :data-search-path="file.path" v-tooltip="file.path"
                           @click="openSearchResult(file.path, 1)">
                <span class="tree-glyph codicon" :class="fileGlyph(file.path)" aria-hidden="true"></span>
                <span class="search-file mono">{{ file.path }}</span>
              </UiPressable>
            </template>
            <template v-if="searchResult?.matches.length">
              <div class="subhead search-result-head">
                <span class="subtitle">{{ t('core.codeSovpadeniya') }}</span>
                <span class="cnt mono">{{ searchResult.matches.length }}</span>
              </div>
              <UiPressable
                v-for="(match, index) in searchResult.matches"
                :key="`match:${match.path}:${match.line}:${index}`"
                class="trow search-result search-match"
                data-search-kind="match"
                :data-search-path="match.path"
                :data-search-line="match.line"
                v-tooltip="t('core.codePathLine', { path: match.path, line: match.line })"
                @click="openSearchResult(match.path, match.line)"
              >
                <span class="tree-glyph codicon" :class="fileGlyph(match.path)" aria-hidden="true"></span>
                <span class="search-location mono">{{ match.path }}:{{ match.line }}</span>
                <span class="search-text mono">{{ match.text }}</span>
              </UiPressable>
            </template>
            <div v-if="searchResult && !searchResult.files.length && !searchResult.matches.length"
                 class="pnote">{{ t('core.codeNichegoNeNaydeno') }}</div>
            <div v-if="searchResult?.truncated" class="pnote search-truncated"> {{ t('core.codePokazanyPervye500Sovpadeniy') }} </div>
          </template>
        </div>

        <!-- Дерево файлов. Место под шеврон занято и у файла (пустой .chev): без него
             имя файла уезжало влево на ширину стрелки и вставало вровень с каталогом
             уровнем выше — лесенка читалась рваной. Каталог на тысячи файлов рисуется
             окном VirtualRows: целиком он замораживал панель. -->
        <div v-else-if="tab === 'files'" ref="fileTreeHost" class="scroll tree file-tree">
          <UiLoadingState v-if="contextLoading && !dirs.has('') && !error"
                          data-code-loading="files" :label="t('core.codeZagruzhayuRabochuyuKopiyu')">
            <CodeRowSkeletons kind="files" />
          </UiLoadingState>
          <p v-else-if="!rows.length && !error" class="pnote">
            {{ context ? t('core.codeVEtoyRabocheyKopii') : t('core.codeVyberiteRabochuyuKopiyuRepozitoriya') }}
          </p>
          <VirtualRows v-slot="{ item: row }" :items="rows" :item-key="fileRowKey" :ref="setFilesRows">
            <UiPressable v-if="row.dir" class="trow dir" data-context="code-tree-row"
                         :data-dir-path="row.rel" :data-depth="row.depth"
                         v-tooltip="fileTreeDecorations.directories.has(row.rel)
                           ? t('core.codeVKatalogeEstIzmeneniya') : undefined"
                         :aria-expanded="openDirs.has(row.rel)" :style="rowDepth(row.depth)"
                         @click="toggleDir(row.rel)">
              <span class="chev">{{ openDirs.has(row.rel) ? '▾' : '▸' }}</span>
              <span class="dname">{{ row.name }}</span>
              <span v-if="fileTreeDecorations.directories.has(row.rel)"
                    class="git-dir-dot" aria-hidden="true">•</span>
              <span v-if="fileTreeDecorations.directories.has(row.rel)" class="ui-visually-hidden"> {{ t('core.codeVnutriEstIzmeneniya') }} </span>
            </UiPressable>
            <UiPressable v-else class="trow frow" data-context="code-tree-row"
                         :class="{ sel: fileSel === row.rel }"
                         :pressed="fileSel === row.rel" :data-file-path="row.rel" :data-depth="row.depth"
                         :data-status="fileTreeDecorations.files.get(row.rel)"
                         v-tooltip="fileTreeDecorations.files.get(row.rel) === 'U'
                           ? CONFLICT_HINT : undefined"
                         :style="rowDepth(row.depth)" @click="openFile(row.rel)">
              <span class="chev" aria-hidden="true"></span>
              <span class="tree-glyph codicon" :class="fileGlyph(row.rel)" aria-hidden="true"></span>

              <span v-if="fileTreeDecorations.files.get(row.rel)" class="st"
                    :class="fileTreeDecorations.files.get(row.rel)">
                {{ STLABEL[fileTreeDecorations.files.get(row.rel) || '']
                  || fileTreeDecorations.files.get(row.rel) }}
              </span>
              <span class="nm" :class="fileTreeDecorations.files.get(row.rel)">{{ row.name }}</span>
            </UiPressable>
          </VirtualRows>
        </div>

        <UiLoadingState v-else-if="tab === 'git' && !git && (contextLoading || gitLoading) && !error"
                        class="git-navigator-loading" :data-code-loading="gitPane"
                        :label="contextLoading ? t('core.codeZagruzhayuRabochuyuKopiyu') : t('core.codeChitayuGit')">
          <div v-if="gitPane === 'changes'" class="git-panel navigator-placeholder">
            <div class="git-panel-toolbar">
              <UiSkeleton width="96px" />
              <span class="grow"></span>
              <UiSkeleton shape="block" width="48px" height="24px" />
            </div>
            <div class="git-filter-bar">
              <UiSkeleton class="grow" shape="block" width="auto" height="28px" />
              <UiSkeleton v-for="index in 2" :key="index" shape="block" width="24px" height="24px" />
            </div>
            <div class="scroll tree git-tree">
              <div class="git-group">
                <div class="subhead">
                  <UiSkeleton width="min(116px, 55%)" />
                  <UiSkeleton shape="block" width="48px" height="22px" />
                </div>
                <CodeRowSkeletons kind="changes" />
              </div>
            </div>
            <div class="git-footer">
              <div class="git-compose">
                <UiSkeleton width="min(150px, 100%)" height="26px" />
                <UiSkeleton width="min(200px, 100%)" height="16px" />
              </div>
              <div class="git-sync-row">
                <span class="grow"></span>
                <UiSkeleton v-for="index in 3" :key="index" shape="block" width="24px" height="24px" />
              </div>
            </div>
          </div>
          <div v-else class="git-panel navigator-placeholder">
            <div class="scroll tree git-tree commit-tree">
              <section class="commit-log-section">
                <div class="subhead commits-head">
                  <UiSkeleton width="min(105px, 45%)" />
                  <span class="grow"></span>
                  <UiSkeleton shape="block" width="74px" height="26px" />
                </div>
                <div class="commit-search">
                  <UiSkeleton shape="block" height="30px" />
                </div>
                <div class="commit-log">
                  <CodeRowSkeletons kind="commits" />
                </div>
              </section>
            </div>
          </div>
        </UiLoadingState>

        <!-- Git разделён на две вкладки: рабочие группы больше не выталкивают журнал
             коммитов за нижнюю границу навигатора. -->
        <div v-else-if="tab === 'git'" class="git-panel" :class="`${gitPane}-pane`">
          <div v-if="git && gitPane === 'changes'" class="git-panel-toolbar">
            <span class="git-panel-label">{{ t('core.codeFaylyIzmeneniy') }}</span>
            <span class="grow"></span>
            <div class="git-view-toggle" role="group" :aria-label="t('core.codeVidIzmeneniy')">
              <UiIconButton class="git-view-action" role="embedded"
                            data-context="code-group-action" data-view="tree"
                            v-tooltip="t('core.codePokazatDerevom')" :label="t('core.codePokazatDerevom')"
                            :pressed="gitView === 'tree'" @click="setGitView('tree')">
                <svg aria-hidden="true" viewBox="0 0 16 16">
                  <path d="M2 2.5h4v3H2zM6 4h3v1H6zM8 4h1v7H8zM8 7h2v1H8zM8 10h2v1H8zM10 6.5h4v3h-4zM10 9.5h4v3h-4z" />
                </svg>
              </UiIconButton>
              <UiIconButton class="git-view-action" role="embedded"
                            data-context="code-group-action" data-view="list"
                            v-tooltip="t('core.codePokazatSpiskom')" :label="t('core.codePokazatSpiskom')"
                            :pressed="gitView === 'list'" @click="setGitView('list')">
                <svg aria-hidden="true" viewBox="0 0 16 16">
                  <path d="M2 3h2v2H2zM5 3h9v2H5zM2 7h2v2H2zM5 7h9v2H5zM2 11h2v2H2zM5 11h9v2H5z" />
                </svg>
              </UiIconButton>
            </div>
          </div>
          <div v-if="git && (gitPane === 'changes' || commitGroup)" class="git-controls">
            <div class="git-filter-bar">
              <UiSearchInput v-model="gitFilterPath" data-action="git-filter-path"
                             size="compact" :placeholder="t('core.codeReviewFilterPath')"
                             :aria-label="t('core.codeReviewFilterPath')" />
              <UiIconButton role="embedded" data-context="code-editor-action"
                            data-action="git-filter-toggle" :pressed="gitFiltersOpen || !!gitFilterStatus"
                            :aria-expanded="gitFiltersOpen" aria-controls="code-status-filter"
                            :label="t('core.codeReviewFilterStatus')" v-tooltip="t('core.codeReviewFilterStatus')"
                            @click="gitFiltersOpen = !gitFiltersOpen">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"
                     stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M2 3h12L9.5 8v4.5l-3 1V8z" />
                </svg>
              </UiIconButton>
              <UiPopover has-popup="dialog" placement="bottom-end"
                         :style="{ width: 'min(260px, calc(100vw - 20px))' }">
                <template #trigger>
                  <UiIconButton role="embedded" data-context="code-editor-action"
                                data-action="git-tree-tools" :label="t('core.codeReviewTreeTools')"
                                v-tooltip="t('core.codeReviewTreeTools')">
                    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                      <circle cx="3" cy="8" r="1.15" />
                      <circle cx="8" cy="8" r="1.15" />
                      <circle cx="13" cy="8" r="1.15" />
                    </svg>
                  </UiIconButton>
                </template>
                <div class="code-popover-panel">
                  <strong class="code-popover-title">{{ t('core.codeReviewTreeTools') }}</strong>
                  <UiButton block variant="ghost" data-context="code-popover-action"
                            data-action="git-collapse-all" @click="setAllGitDirs(false)">
                    {{ t('core.codeReviewCollapseAll') }}
                  </UiButton>
                  <UiButton block variant="ghost" data-context="code-popover-action"
                            data-action="git-expand-all" @click="setAllGitDirs(true)">
                    {{ t('core.codeReviewExpandAll') }}
                  </UiButton>
                  <UiButton block variant="ghost" data-context="code-popover-action"
                            data-action="git-reveal-current" @click="revealCurrentGitPath">
                    {{ t('core.codeReviewReveal') }}
                  </UiButton>
                </div>
              </UiPopover>
            </div>
            <div v-show="gitFiltersOpen || gitFilterStatus" id="code-status-filter" class="git-status-filter">
              <UiSelect v-model="gitFilterStatus" compact data-action="git-filter-status"
                        :aria-label="t('core.codeReviewFilterStatus')">
                <option value="">{{ t('core.codeReviewAllStatuses') }}</option>
                <option v-for="status in ['A', 'M', 'D', 'U'] as const" :key="status" :value="status">
                  {{ t(`core.codeReviewStatus${status}`) }}
                </option>
              </UiSelect>
            </div>
            <div v-show="gitFilterPath || gitFilterStatus" class="git-filter-summary">
              <span data-action="git-filter-count">{{ gitFilterFound }} / {{ gitFilterTotal }}</span>
              <UiButton size="compact" variant="ghost" data-action="git-filter-clear" @click="clearGitFilter">
                {{ t('core.codeReviewClearFilter') }}
              </UiButton>
            </div>
            <div v-show="gitSelection.size" class="git-selection-tools code-review-controls">
              <span data-action="git-selection-count" class="selection-caption">
                {{ t('core.codeReviewSelectedCount', { count: gitSelection.size }) }}
              </span>
              <UiIconButton role="embedded" data-context="code-group-action"
                            data-action="git-selection-clear" :label="t('core.codeReviewClearSelection')"
                            v-tooltip="t('core.codeReviewClearSelection')" @click="gitSelection = new Set()">×</UiIconButton>
              <UiSwitch v-if="hiddenSelectionCount" v-model="includeHiddenSelection"
                        :label="t('core.codeReviewIncludeHidden', { count: hiddenSelectionCount })" />
              <UiButton v-for="action in selectionActions" :key="action" variant="ghost" size="compact"
                        :tone="action === 'discard' || action === 'clean-new' ? 'danger' : 'neutral'"
                        :data-action="`selection-${action}`" :disabled="gitActionBusy || !canSelectionAction(action)"
                        @click="executeGitSelection(action)">{{ t(`core.codeReviewAction${action}`) }}</UiButton>
              <UiButton size="compact" variant="ghost" :disabled="!gitSelection.size" @click="askGitSelection">
                {{ t('core.codeReviewAskSelection') }}
              </UiButton>
            </div>
            <UiInlineMessage v-if="gitActionResult" data-action="git-action-result" tone="neutral">
              {{ gitActionResult }}
            </UiInlineMessage>
            <p v-if="gitFilterTotal && !gitFilterFound" class="pnote" role="status">
              {{ t('core.codeReviewNoFiles') }}
            </p>
          </div>
          <div class="scroll tree git-tree" :class="{ 'commit-tree': gitPane === 'commits' }">
            <template v-if="git">
              <div v-if="gitPane === 'changes' && !changeGroups.length"
                   class="git-clean" role="status">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"
                     stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="m3.2 8.2 3 3L12.9 4.5" />
                </svg>
                <span>{{ t('core.codeRabochayaKopiyaChistaya') }}</span>
              </div>
              <section v-if="gitPane === 'commits'" class="commit-log-section">
                <div class="subhead commits-head">
                  <span class="subtitle">{{ t('core.codeIstoriyaVetki') }}</span>
                  <span v-if="commitSel.size" class="cnt mono">{{ commitSel.size }}</span>
                  <span class="grow"></span>
                  <!-- Подпись режима совпадает с хвостом заголовка отрезка «… + текущие»:
                       одно слово в двух местах, а не два разных. Сброс отрезка живёт в его
                       сводке ниже, в шапке журнала третьей кнопки нет. -->
                  <UiButton variant="ghost" data-context="code-group-action"
                            data-action="commits-with-work"
                            v-tooltip="commitsWorkTitle" :pressed="commitsWorkActive"
                            :aria-disabled="!commitsWorkAvailable"
                            @click="toggleCommitsWork">{{ t('core.codeTekuschie') }}</UiButton>
                  <UiIconButton role="embedded" data-context="code-group-action"
                                data-action="branch-diff" :label="t('core.codePokazatVsyuVetku')"
                                v-tooltip="branchDiffAvailability.title"
                                :pressed="branchMode" :loading="commitsLoading && branchMode"
                                :disabled="!branchDiffAvailability.enabled"
                                @click="toggleBranchDiff">
                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35"
                         stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <circle cx="4" cy="3" r="1.5" />
                      <circle cx="4" cy="13" r="1.5" />
                      <circle cx="12" cy="5" r="1.5" />
                      <path d="M4 4.5v7M5.5 10.5C9 10.2 10.5 8.4 10.5 6.4" />
                    </svg>
                  </UiIconButton>
                </div>
                <UiLoadingState v-if="commitsLoading" :label="t('core.codeChitayuKommity')" >
                  <UiSkeletonLayout layout="list" :header="false" />
                </UiLoadingState>
                <div v-else-if="commitsError" class="perr commits-state">{{ commitsError }}</div>
                <div class="commit-search">
                  <UiSearchInput v-model="commitQuery" data-action="commit-search"
                                 :placeholder="t('core.codePoiskPoZhurnaluKommitov')"
                                 :aria-label="t('core.codePoiskPoZhurnaluKommitov')" />
                  <UiLoadingState v-if="commitSearchLoading" variant="inline"
                                  data-action="commit-search-loading"
                                  :label="t('core.codeIschuKommity')" />
                  <UiInlineMessage v-else-if="commitSearchError" tone="danger">
                    {{ commitSearchError }}
                  </UiInlineMessage>
                  <div v-else-if="commitSearch && !commitSearch.log.length"
                       class="pnote" data-action="commit-search-empty">
                    {{ t('core.codeCommitSearchNichegoNaydeno') }}
                  </div>
                  <UiButton v-if="commitQuery" variant="ghost" data-action="commit-search-reset"
                            @click="resetCommitSearch">{{ t('core.codePokazatVesZhurnal') }}</UiButton>
                  <UiInlineMessage v-if="commitSelectionNotice" tone="neutral"
                                   data-action="commit-selection-changed">
                    {{ commitSelectionNotice }}
                  </UiInlineMessage>
                </div>

                <div class="commit-log">
                  <UiPressable v-for="c in commitLogShown" :key="c.hash" class="commit"
                               data-context="code-commit-row" :data-hash="c.hash"
                               :class="{ sel: commitSel.has(c.hash) }"
                               :pressed="commitSel.has(c.hash)" v-tooltip="c.when"
                               @click="pickCommit(c, $event)">
                    <span class="hash mono">{{ c.hash }}</span>
                    <span class="subj">{{ c.subject }}</span>
                  </UiPressable>
                </div>
              </section>
              <section v-for="group in visibleGitGroups" :key="group.id" class="git-group"
                       :data-group-section="group.id">
              <!-- Сводка отрезка — заголовок группы его файлов в две строки: сам отрезок с
                   действиями и итог во всю ширину. Она липнет к верху списка, так что сброс не
                   прячется за длинным деревом, а журнал над ней остаётся местом выбора. -->
              <div v-if="group.id === 'commits'" class="subhead commit-range-summary"
                   :data-group="group.id">
                <span class="subtitle" v-tooltip="group.hint">{{ group.title }}</span>
                <UiIconButton
                  class="git-group-action"
                  role="embedded"
                  data-context="code-group-action"
                  data-action="patch-review"
                  :data-group="group.id"
                  :label="t('core.codeObzorGruppyTitle', { title: group.title })"
                  v-tooltip="t('core.codePokazatVseIzmeneniyaOdnoy')"
                  :pressed="patchReviewActive && patchReviewGroupId === group.id"
                  :loading="patchLoading && patchReviewGroupId === group.id"
                  :disabled="!group.files.length"
                  @click="openPatchReview(group)"
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"
                       stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M2.5 2.5h11v11h-11zM5 5h6M5 8h6M5 11h4" />
                  </svg>
                </UiIconButton>
                <UiIconButton
                  class="git-group-action"
                  role="embedded"
                  data-context="code-group-action"
                  data-action="clear-commits"
                  :label="t('core.codeSnyatVyborKommitov')"
                  v-tooltip="t('core.codeSbrositOtrezokIVernutsya')"
                  @click="clearCommitSelection"
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"
                       stroke-linecap="round" aria-hidden="true">
                    <path d="m4 4 8 8M12 4l-8 8" />
                  </svg>
                </UiIconButton>
                <span class="commit-range-meta">
                  <span class="cnt mono">{{ fileCountLabel(group.files.length) }}</span>
                  <span v-if="group.stat.total" class="diffstat mono"
                        v-tooltip="gitStatTitle(group.stat)">
                    <i v-if="group.stat.add" class="a">+{{ group.stat.add }}</i>
                    <i v-if="group.stat.del" class="d">−{{ group.stat.del }}</i>
                  </span>
                  <span v-if="group.note" class="group-note" v-tooltip="group.note">
                    {{ group.note }}
                  </span>
                </span>
              </div>
              <div v-else class="subhead" :data-group="group.id">
                <!-- Заголовок сворачивает дерево группы: до списка коммитов не нужно прокручивать
                     все правки. Счётчик и итог остаются — свёрнуто не значит пусто. -->
                <UiPressable class="group-toggle" data-context="code-group-toggle"
                             data-action="toggle-group"
                             :aria-expanded="!collapsedGroups.has(group.id)"
                             v-tooltip="group.hint" @click="toggleGroupCollapsed(group.id)">
                  <span class="subtitle">{{ group.title }}</span>
                </UiPressable>
                <span v-if="group.files.length" class="cnt mono">{{ group.files.length }}</span>
                <!-- Итог группы, как сводка pull request на GitHub: сумма строк по всем файлам
                     и полоска из пяти квадратиков. Без строк (бинарные файлы, чистое дерево)
                     итога нет, чтобы не рисовать «+0». -->
                <span v-if="group.stat.total" class="diffstat mono" v-tooltip="gitStatTitle(group.stat)">
                  <i v-if="group.stat.add" class="a">+{{ group.stat.add }}</i>
                  <i v-if="group.stat.del" class="d">−{{ group.stat.del }}</i>
                  <span class="bar" aria-hidden="true">
                    <i v-for="(block, index) in group.stat.blocks" :key="index" :class="block"></i>
                  </span>
                </span>
                <span class="grow"></span>
                <UiIconButton
                  class="git-group-action"
                  role="embedded"
                  data-context="code-group-action"
                  data-action="patch-review"
                  :data-group="group.id"
                  :label="t('core.codeObzorGruppyTitle', { title: group.title })"
                  v-tooltip="t('core.codePokazatVseIzmeneniyaOdnoy')"
                  :pressed="patchReviewActive && patchReviewGroupId === group.id"
                  :loading="patchLoading && patchReviewGroupId === group.id"
                  :disabled="!group.files.length"
                  @click="openPatchReview(group)"
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"
                       stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M2.5 2.5h11v11h-11zM5 5h6M5 8h6M5 11h4" />
                  </svg>
                </UiIconButton>
                <UiPopover v-if="group.id === 'work' && discardableGitCount(group)"
                           has-popup="menu" placement="bottom-end"
                           :style="{ width: 'min(250px, calc(100vw - 20px))' }">
                  <template #trigger>
                    <UiIconButton class="git-group-action" role="embedded"
                                  data-context="code-group-action" data-action="group-more"
                                  :label="t('core.codeDeystviyaGruppy')" v-tooltip="t('core.codeDeystviyaGruppy')">
                      <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                        <circle cx="3" cy="8" r="1.15" />
                        <circle cx="8" cy="8" r="1.15" />
                        <circle cx="13" cy="8" r="1.15" />
                      </svg>
                    </UiIconButton>
                  </template>
                  <template #default="{ close }">
                    <UiButton block variant="ghost" tone="danger" role="menuitem"
                              data-context="code-popover-action" data-action="discard-all"
                              :loading="gitBusy === 'discard:all'" :disabled="gitActionBusy"
                              @click="discardGitGroup(group); close('action')"> {{ t('core.codeOtkatitVseTrackedPravki') }} </UiButton>
                  </template>
                </UiPopover>
                <UiIconButton
                  v-if="group.mutable && group.files.length"
                  class="git-group-action"
                  role="embedded"
                  data-context="code-group-action"
                  :data-action="group.id === 'staged' ? 'unstage-all' : 'stage-all'"
                  :label="gitGroupActionLabel(group.id)"
                  v-tooltip="gitGroupActionLabel(group.id)"
                  :loading="gitBusy === gitGroupActionKey(group.id)"
                  :disabled="gitActionBusy"
                  @click="changeGitGroup(group)"
                >{{ group.id === 'staged' ? '−' : '+' }}</UiIconButton>
                <UiIconButton v-if="group.mutable && group.files.length"
                              role="embedded" data-context="code-group-action"
                              data-action="diff-summary" :data-group="group.id"
                              :label="t('core.codeAiSvodkaIzmeneniy')"
                              v-tooltip="t('core.codeAiSvodkaIzmeneniy')"
                              :loading="diffSummaryBusy === group.id"
                              :disabled="!!diffSummaryBusy || gitActionBusy"
                              @click="runDiffSummary(group.id)">
                  <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                    <path d="M8 1.5l1.6 3.2 3.4.5-2.5 2.4.6 3.4L8 9.4l-3.1 1.6.6-3.4L3 5.2l3.4-.5z" />
                  </svg>
                </UiIconButton>
              </div>
                            <UiInlineMessage v-if="diffSummaries[group.id]"
                               :tone="diffSummaries[group.id]?.error ? 'danger' : 'neutral'"
                               data-action="diff-summary-result" :data-group="group.id">
                {{ diffSummaries[group.id]?.text }}
                <UiIconButton role="embedded" data-action="diff-summary-close"
                              :data-group="group.id" :label="t('core.codeZakrytSvodku')"
                              @click="closeDiffSummary(group.id)">×</UiIconButton>
              </UiInlineMessage>

              <div v-if="!group.files.length" class="pnote">
                {{ group.id === 'commits' ? t('core.codeVVybrannyhKommitahNet') : t('core.codeNesohranennyhIzmeneniyNet') }}
              </div>
              <template v-else-if="gitPane === 'changes' && collapsedGroups.has(group.id)"></template>
              <!-- Группа бывает на тысячи файлов (новый репозиторий целиком в индексе):
                   и дерево, и список рисуются окном VirtualRows, а не всеми строками. -->
              <template v-else-if="gitView === 'tree'">
                <VirtualRows v-slot="{ item: row }" :ref="(instance) => setGitRows(group.id, instance)"
                             :items="group.rows" :item-key="gitRowKey">
                  <!-- Каталог: та же обойма, что у файла — в индекс уходят все файлы группы
                       под ним. Граница по «/», чтобы src не захватил src-other. -->
                  <div v-if="row.kind === 'dir'" class="git-file-line git-dir-line"
                       data-ui-row="code-change" :data-dir="row.path" :data-group="group.id">
                    <UiPressable class="trow dir git-row git-dir"
                                 data-context="code-tree-row"
                                 :data-path="row.path" :data-group="group.id" :data-depth="row.depth"
                                 :aria-expanded="gitOpenDirs.has(row.ref)"
                                 :style="rowDepth(row.depth)" :aria-selected="directorySelected(group, row.path)"
                                 @click="clickGitDirectory(group, row.path, row.ref, $event)"
                                 @contextmenu.prevent="openGitMenu(row.ref, $event)"
                                 @keydown="gitRowKeydown(row.ref, $event)">
                      <span class="chev">{{ gitOpenDirs.has(row.ref) ? '▾' : '▸' }}</span>
                      <span class="dname" v-tooltip="row.path">{{ row.name }}</span>
                      <span data-action="directory-count">{{ directoryCount(group, row.path) }}</span>
                    </UiPressable>
                    <span class="git-row-actions">
                      <UiIconButton role="embedded" :label="t('core.codeReviewSelectPath')"
                                    :pressed="directorySelected(group, row.path)"
                                    @click="selectGitPaths(group, groupDirectoryFiles(group.files, row.path), $event)">
                        ✓
                      </UiIconButton>
                      <CodeGitMenu :group="group.id" :path="row.path" directory
                                   :files="group.files" :open="menuKey === row.ref"
                                   @update:open="setGitMenu(row.ref, $event)"
                                   @action="gitMenuAction(group, row.path, true, $event)" />
                      <UiIconButton role="embedded" data-action="folder-review" :data-dir="row.path"
                                    :label="t('core.codeReviewFolder')"
                                    @click="openScopedReview(group, { directory: row.path })">≡</UiIconButton>
                      <UiIconButton
                        class="git-file-action"
                        role="embedded"
                        data-context="code-row-action"
                        v-if="group.mutable"
                        :data-action="group.id === 'staged' ? 'unstage-dir' : 'stage-dir'"
                        :data-dir="row.path"
                        :label="gitDirActionLabel(group, row.path)"
                        v-tooltip="gitDirActionLabel(group, row.path)"
                        :loading="gitBusy === gitDirActionKey(group.id, row.path)"
                        :disabled="gitActionBusy"
                        @click="changeGitDir(group, row.path)"
                      >{{ group.id === 'staged' ? '−' : '+' }}</UiIconButton>
                    </span>
                  </div>
                  <div v-else class="git-file-line" data-ui-row="code-change">
                    <UiPressable class="trow frow git-row git-file"
                                 data-context="code-tree-row"
                                 :class="{ sel: gitSel === row.ref, selected: gitSelection.has(row.ref) }"
                                 :pressed="gitSel === row.ref" :aria-selected="gitSelection.has(row.ref)"
                                 :data-viewed="isViewed(comparisonFor(group, row.path)) ? 'true' : undefined"
                                 :data-path="row.path" :data-group="group.id" :data-depth="row.depth"
                                 v-tooltip="gitFileHint(row.file)"
                                 :style="rowDepth(row.depth)" @click="clickGitFile(group, row.path, $event)"
                                 @contextmenu.prevent="openGitMenu(row.ref, $event)"
                                 @keydown="gitRowKeydown(row.ref, $event)">
                      <span class="chev" aria-hidden="true"></span>
                      <span class="st" :class="row.file.status">
                        {{ STLABEL[row.file.status] || row.file.status }}
                      </span>
                      <span class="nm mono" v-tooltip="row.path">{{ row.name }}</span>
                      <span class="cnt mono">
                        <i v-if="row.file.add" class="a">+{{ row.file.add }}</i>
                        <i v-if="row.file.del" class="d">−{{ row.file.del }}</i>
                      </span>
                    </UiPressable>
                    <!-- Обойма действий строки: к правому краю прижата она одна, а не каждая кнопка —
                         иначе «Откатить» и «+» ложились в одну точку. -->
                    <span class="git-row-actions">
                      <UiIconButton role="embedded" :label="t('core.codeReviewSelectPath')"
                                    :pressed="gitSelection.has(row.ref)"
                                    @click="selectGitPaths(group, [row.path], $event)">✓</UiIconButton>
                      <CodeGitMenu :group="group.id" :path="row.path" :status="row.file.status"
                                   :open="menuKey === gitRef(group.id, row.path)"
                                   @update:open="setGitMenu(gitRef(group.id, row.path), $event)"
                                   @action="gitMenuAction(group, row.path, false, $event)" />
                      <UiIconButton
                        v-if="group.mutable"
                        class="git-file-action"
                        role="embedded"
                        data-context="code-row-action"
                        :data-action="group.id === 'staged' ? 'unstage' : 'stage'"
                        :data-file="row.path"
                        :label="gitFileActionLabel(group.id, row.file)"
                        v-tooltip="gitFileActionLabel(group.id, row.file)"
                        :loading="gitBusy === gitFileActionKey(group.id, row.path)"
                        :disabled="gitActionBusy"
                        @click="changeGitFile(group, row.file)"
                      >{{ group.id === 'staged' ? '−' : '+' }}</UiIconButton>
                    </span>
                  </div>
                </VirtualRows>
              </template>
              <!-- Плоский список: сначала имя файла, каталог — приглушённым хвостом.
                   Целый путь обрезался с конца, то есть съедал именно имя. -->
              <template v-else>
                <VirtualRows v-slot="{ item: entry }" :ref="(instance) => setGitRows(group.id, instance)"
                             :items="group.list" :item-key="gitListKey">
                  <div class="git-file-line" data-ui-row="code-change">
                    <UiPressable class="trow frow git-row git-file"
                                 data-context="code-tree-row"
                                 :class="{ sel: gitSel === gitRef(group.id, entry.file.path) }"
                                 :pressed="gitSel === gitRef(group.id, entry.file.path)"
                                 :aria-selected="gitSelection.has(gitRef(group.id, entry.file.path))"
                                 :data-viewed="isViewed(comparisonFor(group, entry.file.path)) ? 'true' : undefined"
                                 :data-path="entry.file.path" :data-group="group.id"
                                 v-tooltip="gitFileHint(entry.file)"
                                 @click="clickGitFile(group, entry.file.path, $event)"
                                 @contextmenu.prevent="openGitMenu(gitRef(group.id, entry.file.path), $event)"
                                 @keydown="gitRowKeydown(gitRef(group.id, entry.file.path), $event)">
                      <span class="st" :class="entry.file.status">
                        {{ STLABEL[entry.file.status] || entry.file.status }}
                      </span>
                      <span class="nm split mono" v-tooltip="entry.file.path">
                        <b class="nm-base">{{ entry.name }}</b>
                        <i v-if="entry.dir" class="nm-dir">{{ entry.dir }}</i>
                      </span>
                      <span class="cnt mono">
                        <i v-if="entry.file.add" class="a">+{{ entry.file.add }}</i>
                        <i v-if="entry.file.del" class="d">−{{ entry.file.del }}</i>
                      </span>
                    </UiPressable>
                    <!-- Обойма действий строки: к правому краю прижата она одна, а не каждая кнопка —
                         иначе «Откатить» и «+» ложились в одну точку. -->
                    <span class="git-row-actions">
                      <UiIconButton role="embedded" :label="t('core.codeReviewSelectPath')"
                                    :pressed="gitSelection.has(gitRef(group.id, entry.file.path))"
                                    @click="selectGitPaths(group, [entry.file.path], $event)">✓</UiIconButton>
                      <CodeGitMenu :group="group.id" :path="entry.file.path" :status="entry.file.status"
                                   :open="menuKey === gitRef(group.id, entry.file.path)"
                                   @update:open="setGitMenu(gitRef(group.id, entry.file.path), $event)"
                                   @action="gitMenuAction(group, entry.file.path, false, $event)" />
                      <UiIconButton
                        v-if="group.mutable"
                        class="git-file-action"
                        role="embedded"
                        data-context="code-row-action"
                        :data-action="group.id === 'staged' ? 'unstage' : 'stage'"
                        :data-file="entry.file.path"
                        :label="gitFileActionLabel(group.id, entry.file)"
                        v-tooltip="gitFileActionLabel(group.id, entry.file)"
                        :loading="gitBusy === gitFileActionKey(group.id, entry.file.path)"
                        :disabled="gitActionBusy"
                        @click="changeGitFile(group, entry.file)"
                      >{{ group.id === 'staged' ? '−' : '+' }}</UiIconButton>
                    </span>
                  </div>
                </VirtualRows>
              </template>
            </section>
            </template>
          </div>
        </div>
      </aside>

      <div v-if="!navigatorCollapsed" class="code-split" role="separator"
           aria-orientation="vertical" tabindex="0"
           :aria-valuemin="NAVIGATOR_MIN_WIDTH" :aria-valuemax="Math.round(navigatorMaxWidth)"
           :aria-valuenow="Math.round(navigatorWidth)"
           @pointerdown.prevent="startNavigatorResize" @pointermove.prevent="moveNavigatorResize"
           @pointerup.prevent="finishNavigatorResize" @pointercancel.prevent="finishNavigatorResize"
           @keydown="navigatorResizeKey">
        <span aria-hidden="true"></span>
      </div>

      <!-- Просмотр: файл или диф -->
      <section ref="editorHost" class="editorwrap">
        <header class="editor-header">
          <div v-if="tab === 'files' && !fileHistoryActive && openTabs.length" class="file-tabs"
               role="group" :aria-label="t('core.codeOtkrytyeFayly')">
            <div v-for="rel in openTabs" :key="rel" class="file-tab-pair">
              <UiButton variant="ghost" data-action="file-tab" :data-file="rel"
                        :pressed="fileSel === rel" v-tooltip="rel" @click="openFile(rel)">
                <span class="tree-glyph codicon" :class="fileGlyph(rel)" aria-hidden="true"></span>
                <span class="file-tab-name mono">{{ rel.split('/').pop() }}</span>
              </UiButton>
              <UiIconButton role="embedded" data-action="close-tab" :data-file="rel"
                            :label="t('core.codeZakrytVkladkuFayla', { path: rel })"
                            @click="closeTab(rel)">
                <span aria-hidden="true">×</span>
              </UiIconButton>
            </div>
          </div>

        <div class="ehead file-head-row">
          <UiIconButton v-if="codePanelNarrow && narrowPane === 'editor'" role="embedded"
                        data-context="code-editor-action" data-action="back-to-navigator"
                        :label="narrowBackLabel" v-tooltip="narrowBackLabel"
                        @click="showNarrowNavigator">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"
                 stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m9.5 3-5 5 5 5" />
            </svg>
          </UiIconButton>
          <div class="editor-identity">
            <template v-if="fileHistoryActive">
              <span v-if="fileHistoryDiff" class="st" :class="fileHistoryDiff.status">
                {{ STLABEL[fileHistoryDiff.status] || fileHistoryDiff.status }}
              </span>
              <span class="epath mono" v-tooltip="fileHistoryDiff?.path || fileHistoryPath">
                <i v-if="headPath(fileHistoryDiff?.path || fileHistoryPath).dir" class="epath-dir">
                  {{ headPath(fileHistoryDiff?.path || fileHistoryPath).dir }}/
                </i><!-- -->
                <b class="epath-name">{{ headPath(fileHistoryDiff?.path || fileHistoryPath).name }}</b>
              </span>
              <span v-if="fileHistoryDiffLoading" class="note">{{ t('core.codeChitayuDiff') }}</span>
              <span v-else-if="fileHistoryDiffError" class="note diff-error">
                {{ fileHistoryDiffError }}
              </span>
            </template>
            <template v-else-if="tab === 'files' && fileSel">
              <span class="epath mono" v-tooltip="fileSel">
                <i v-if="headPath(fileSel).dir" class="epath-dir">{{ headPath(fileSel).dir }}/</i><!-- -->
                <b class="epath-name">{{ headPath(fileSel).name }}</b>
              </span>
              <span v-if="showsImage" class="note img-note">{{ t('core.codeIzobrazhenie') }}</span>
              <span v-else-if="fileData?.binary" class="note">{{ t('core.codeBinarnyy') }}</span>
              <span v-else-if="fileData?.tooBig" class="note"> {{ t('core.codeSlishkomBolshoyPrevyuOtklyucheno') }} </span>
              <span v-if="fileLoading" class="note">{{ t('core.codeChitayu') }}</span>
              <span v-else-if="blameLoading" class="note">{{ t('core.codeSchitayuBlame') }}</span>
              <span v-else-if="blameError" class="note diff-error">{{ blameError }}</span>
            </template>
            <template v-else-if="tab === 'git' && patchReviewActive">
              <span class="epath review-title" v-tooltip="patchReviewGroup?.title"> {{ t('core.codeObzor') }} {{ patchReviewGroup?.title }}
              </span>
              <span v-if="patchReviewGroup" class="note mono range-summary">
                {{ fileCountLabel(patchReviewGroup.files.length) }},
                +{{ patchReviewGroup.stat.add }} −{{ patchReviewGroup.stat.del }}
              </span>
              <span v-if="patchLoading" class="note">{{ t('core.codeChitayuPatch') }}</span>
              <span v-else-if="patchError" class="note diff-error">{{ patchError }}</span>
            </template>
            <template v-else-if="tab === 'git' && gitFile">
              <span class="st" :class="gitFile.status">
                {{ STLABEL[gitFile.status] || gitFile.status }}
              </span>
              <span class="epath mono" v-tooltip="gitFile.path">
                <i v-if="headPath(gitFile.path).dir" class="epath-dir">
                  {{ headPath(gitFile.path).dir }}/
                </i><!-- -->
                <b class="epath-name">{{ headPath(gitFile.path).name }}</b>
              </span>
              <span v-if="gitFile.binary" class="note">{{ t('core.codeBinarnyy') }}</span>
              <span v-else-if="gitFile.tooBig" class="note"> {{ t('core.codeSlishkomBolshoyPrevyuOtklyucheno') }} </span>
            </template>
          </div>
          <span v-if="tab === 'files' && fileSel && !fileHistoryActive"
                class="file-view-state">{{ t('core.codeProsmotr') }}</span>
          <span class="grow"></span>
          <div class="file-head-actions" role="group" :aria-label="t('core.codeDeystviyaFayla')">
              <UiPopover v-if="tab === 'files' && fileSel && !fileHistoryActive && !showsImage"
                         has-popup="dialog" placement="bottom-end">
                <template #trigger>
                  <UiIconButton role="embedded" data-context="code-editor-action"
                                data-action="file-view" :label="t('core.codeVidFayla')"
                                v-tooltip="t('core.codeVidFayla')">
                    <span class="codicon codicon-settings-gear" aria-hidden="true"></span>
                  </UiIconButton>
                </template>
                <template #default>
                  <div class="code-popover-panel">
                    <strong class="code-popover-title">{{ t('core.codeVidFayla') }}</strong>
                    <UiSwitch :model-value="fileMinimap" data-action="toggle-minimap"
                              @change="toggleFileMinimap">{{ t('core.codeMinimap') }}</UiSwitch>
                    <UiSwitch :model-value="fileSticky" data-action="toggle-sticky"
                              @change="toggleFileSticky">{{ t('core.codeStickyScroll') }}</UiSwitch>
                  </div>
                </template>
              </UiPopover>

              <UiButton v-if="tab === 'git' && patchReviewActive" variant="ghost"
                        data-context="code-editor-action" data-action="close-patch-review"
                        v-tooltip="t('core.codeVernutsyaKFaylu')" @click="closePatchReview">
                <svg class="glyph" aria-hidden="true" viewBox="0 0 16 16" fill="none"
                     stroke="currentColor" stroke-width="1.45" stroke-linecap="round"
                     stroke-linejoin="round">
                  <path d="m7 3-5 5 5 5M2 8h12" />
                </svg>
                <span class="label">{{ t('core.codeKFaylu') }}</span>
              </UiButton>
              <UiButton v-if="canShowFileHistory && !editorNarrowActions" variant="ghost"
                        data-context="code-editor-action" data-action="file-history"
                        v-tooltip="t('core.codePokazatIstoriyuFayla')" @click="openFileHistory">
                <svg class="glyph" aria-hidden="true" viewBox="0 0 16 16">
                  <path d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zm0 1.3a5.2 5.2 0 1 1 0 10.4 5.2 5.2 0 0 1 0-10.4zM7.4 4h1.2v4.2l2.9 1.7-.6 1-3.5-2.1z" />
                </svg>
                <span class="label">{{ t('core.codeIstoriya') }}</span>
              </UiButton>
              <UiButton v-if="canAskAgent && !editorNarrowActions" variant="ghost"
                        data-context="code-editor-action"
                        data-action="ask-agent" :loading="askAgentBusy" :disabled="askAgentBusy"
                        v-tooltip="t('core.codeSozdatChatSChernovikom')" @click="askAgentAboutCode">
                <svg class="glyph" aria-hidden="true" viewBox="0 0 16 16">
                  <path d="M2 2.5h12v8.5H6.2L3 13.6V11H2z" />
                </svg>
                <span class="label">{{ t('core.codeReviewMenuask-agent') }}</span>
              </UiButton>
              <UiPopover v-if="canShowFileMenu" has-popup="dialog" placement="bottom-end"
                         :style="{ width: 'min(300px, calc(100vw - 20px))' }">
                <template #trigger>
                  <UiIconButton role="embedded" data-context="code-editor-action"
                                data-action="file-actions" :label="t('core.codeDeystviyaFayla')"
                                v-tooltip="t('core.codeDeystviyaFayla')">
                    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                      <circle cx="3" cy="8" r="1.15" />
                      <circle cx="8" cy="8" r="1.15" />
                      <circle cx="13" cy="8" r="1.15" />
                    </svg>
                  </UiIconButton>
                </template>
                <template #default="{ close }">
                  <div class="code-popover-panel">
                    <strong class="code-popover-title">{{ t('core.codeDeystviyaFayla') }}</strong>
                    <UiButton v-if="editorNarrowActions && canShowFileHistory" block variant="ghost"
                              data-context="code-popover-action" data-action="file-history"
                              @click="openFileHistory(); close('action')"> {{ t('core.codeReviewMenufile-history') }} </UiButton>
                    <UiButton v-if="editorNarrowActions && canAskAgent" block variant="ghost"
                              data-context="code-popover-action" data-action="ask-agent"
                              :loading="askAgentBusy" :disabled="askAgentBusy"
                              @click="askAgentAboutCode(); close('action')"> {{ t('core.codeReviewMenuask-agent') }} </UiButton>
                    <UiButton v-if="tab === 'files' && fileSel && !fileHistoryActive"
                              block variant="ghost" data-context="code-popover-action"
                              data-action="blame" :pressed="blameEnabled" :disabled="!canUseBlame"
                              v-tooltip="blameTitle" @click="toggleBlame"> {{ t('core.codeAvtorstvoStrok') }} </UiButton>
                    <UiButton v-if="tab === 'files' && fileSel && !fileHistoryActive"
                              block variant="ghost" data-context="code-popover-action"
                              data-action="blame-accuracy" :pressed="blameAccuracy"
                              :disabled="!canUseBlame" @click="toggleBlameAccuracy">
                      {{ t('core.codeTochnoeAvtorstvo') }}
                    </UiButton>

                    <UiButton v-if="canCopyCodeLink" block variant="ghost"
                              data-context="code-popover-action" data-action="copy-code-link"
                              @click="copyCodeLink(); close('action')">
                      {{ codeLinkCopied ? t('core.codeSsylkaSkopirovana') : t('core.codeSkopirovatSsylku') }}
                    </UiButton>
                    <UiButton block variant="ghost" data-context="code-popover-action"
                              data-action="refresh-file" :loading="gitLoading || fileLoading"
                              @click="requestRefresh(); close('action')"> {{ t('core.trackerUpdate') }} </UiButton>
                  </div>
                </template>
              </UiPopover>
          </div>
        </div>
        <div v-if="showsComparisonRow" class="diffhead">
          <div class="diff-primary">
            <div class="comparison-identity">
              <span v-if="comparisonBadge" class="comparison-sides mono"
                    v-tooltip="comparisonBadge.hint">
                {{ comparisonBadge.label }}
              </span>
              <span v-if="rangeSummary" class="note mono range-summary">{{ rangeSummary }}</span>
              <span v-if="diffLoading" class="note">{{ t('core.codeChitayu') }}</span>
              <span v-else-if="diffError" class="note diff-error">{{ diffError }}</span>
            </div>
            <UiButton v-if="tab === 'git' && gitPane === 'changes' && (commitSel.size || branchMode)"
                      variant="ghost" data-context="code-editor-action"
                      data-action="clear-commits" v-tooltip="t('core.codeSbrositVybrannyyDiapazon')"
                      @click="clearCommitSelection"> {{ t('core.codeSbrositDiapazon') }} </UiButton>
            <div v-if="tab === 'git' && !fileHistoryActive" class="hunk-navigation" role="group"
                 :aria-label="t('core.codeDiffHunkNavigation')">
              <UiIconButton role="embedded" data-context="code-editor-action" data-action="hunk-previous"
                            :disabled="!diffHunks.length" :label="t('core.codeDiffPreviousHunk')"
                            v-tooltip="t('core.codeDiffPreviousHunk')" @click="navigateHunk(-1)">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"
                     stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M8 13V3M4 7l4-4 4 4" />
                </svg>
              </UiIconButton>
              <span data-action="hunk-position" class="mono" aria-live="polite">
                {{ diffHunks.length ? hunkIndex + 1 : 0 }} / {{ diffHunks.length }}
              </span>
              <UiIconButton role="embedded" data-context="code-editor-action" data-action="hunk-next"
                            :disabled="!diffHunks.length" :label="t('core.codeDiffNextHunk')"
                            v-tooltip="t('core.codeDiffNextHunk')" @click="navigateHunk(1)">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"
                     stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M8 3v10M4 9l4 4 4-4" />
                </svg>
              </UiIconButton>
            </div>
          </div>
          <div class="diff-secondary">
            <UiSelect v-if="tab === 'git' && shownEntry && !fileHistoryActive
                        && (navigatorCollapsed || codePanelNarrow)"
                      compact data-action="diff-file-list"
                      :aria-label="t('core.codeDiffFiles')"
                      :model-value="gitRef(shownEntry.group.id, shownEntry.file.path)"
                      @change="selectQuickDiff">
              <option v-for="file in shownEntry.group.files" :key="file.path"
                      :value="gitRef(shownEntry.group.id, file.path)">{{ file.path }}</option>
            </UiSelect>
            <UiButton class="diff-layout-switch" variant="ghost" data-action="diff-layout-switch"
                      data-context="code-editor-action"
                      :disabled="oneSidedDiff || editorForcesInlineDiff"
                      @click="setDiffLayout(!side)">
              {{ renderSideBySide ? t('core.codeDiffSideBySide') : t('core.codeDiffUnified') }}
            </UiButton>
            <div v-if="gitFileNavigation" class="file-navigation" role="group"
                 :aria-label="t('core.codeNavigatsiyaPoFaylamIzmeneniy', { index1: gitFileNavigation.index + 1, total: gitFileNavigation.total })">
              <UiIconButton role="embedded" data-context="code-editor-action"
                            :label="t('core.codePredyduschiyFayl')" v-tooltip="t('core.codePredyduschiyFayl')"
                            :disabled="!gitFileNavigation.previous"
                            @click="navigateGitFile(-1)">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"
                     stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="m10 3-5 5 5 5" />
                </svg>
              </UiIconButton>
              <span class="file-position mono" aria-live="polite">
                <span class="file-position-label">{{ t('core.interventionFile') }}{{ ' ' }}</span>{{ gitFileNavigation.index + 1 }} /
                {{ gitFileNavigation.total }}
              </span>
              <UiIconButton role="embedded" data-context="code-editor-action"
                            :label="t('core.codeSleduyuschiyFayl')" v-tooltip="t('core.codeSleduyuschiyFayl')"
                            :disabled="!gitFileNavigation.next"
                            @click="navigateGitFile(1)">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"
                     stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="m6 3 5 5-5 5" />
                </svg>
              </UiIconButton>
            </div>
            <UiPopover has-popup="dialog" placement="bottom-end"
                       :style="{ width: 'min(320px, calc(100vw - 20px))' }">
              <template #trigger>
                <UiIconButton class="diff-view-trigger" role="embedded"
                          data-context="code-editor-action" data-action="diff-view"
                          :label="t('core.codeReviewDiffSettings')"
                          v-tooltip="t('core.codeVidSravneniyaDifflayoutlabel', { diffLayoutLabel })">
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor"
                       stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"
                       aria-hidden="true">
                    <path d="M3 2v12M8 2v12M13 2v12M1.5 5h3M6.5 11h3M11.5 6h3" />
                  </svg>
                </UiIconButton>
              </template>
              <div class="code-popover-panel diff-view-panel">
                <strong class="code-popover-title">{{ t('core.codeReviewDiffSettings') }}</strong>
                <span class="code-popover-label">{{ t('core.codeRaspolozhenie') }}</span>
                <div class="diff-layout-options" role="group" :aria-label="t('core.codeRaspolozhenieSravneniya')">
                  <UiButton variant="ghost" data-context="code-popover-choice"
                            :pressed="renderSideBySide"
                            :disabled="oneSidedDiff || editorForcesInlineDiff"
                            @click="setDiffLayout(true)"> {{ t('core.codeDiffSideBySide') }} </UiButton>
                  <UiButton variant="ghost" data-context="code-popover-choice"
                            :pressed="!renderSideBySide" @click="setDiffLayout(false)"> {{ t('core.codeDiffUnified') }} </UiButton>
                </div>
                <p v-if="oneSidedDiff" class="code-popover-note"> {{ t('core.codeNovyyIliUdalennyyFayl') }} </p>
                <p v-else-if="editorForcesInlineDiff" class="code-popover-note"> {{ t('core.codeNaEtoyShirineSravnenie') }} </p>
                <UiSwitch :model-value="diffWrap" data-action="diff-wrap"
                          @change="toggleDiffWrap"> {{ t('core.codePerenositDlinnyeStroki') }} </UiSwitch>
                <UiSwitch :model-value="ignoreTrimWhitespace" data-action="diff-whitespace"
                          @change="toggleDiffWhitespace"> {{ t('core.codeIgnorirovatProbelyPoKrayam') }} </UiSwitch>
                <UiSwitch :model-value="diffPreferences.collapse" data-action="diff-collapse"
                          @change="setDiffBoolean('collapse', $event)">
                  {{ t('core.codeDiffCollapse') }}
                </UiSwitch>
                <label>{{ t('core.codeDiffContext') }}
                  <UiSelect :model-value="diffPreferences.context" data-action="diff-context"
                            @change="setDiffChoice('context', $event)">
                    <option value="3">3</option>
                    <option value="10">10</option>
                    <option value="all">{{ t('core.codeDiffAllLines') }}</option>
                  </UiSelect>
                </label>
                <label>{{ t('core.codeDiffDetail') }}
                  <UiSelect :model-value="diffPreferences.detail" data-action="diff-detail"
                            @change="setDiffChoice('detail', $event)">
                    <option value="line">{{ t('core.codeDiffLines') }}</option>
                    <option value="word">{{ t('core.codeDiffWords') }}</option>
                    <option value="char">{{ t('core.codeDiffCharacters') }}</option>
                  </UiSelect>
                </label>
                <label>{{ t('core.codeDiffWhitespace') }}
                  <UiSelect :model-value="diffPreferences.whitespace" data-action="diff-whitespace-mode"
                            @change="setDiffChoice('whitespace', $event)">
                    <option value="all">{{ t('core.codeDiffAllDifferences') }}</option>
                    <option value="trim">{{ t('core.codeDiffTrim') }}</option>
                    <option value="ignore-all">{{ t('core.codeDiffIgnoreWhitespace') }}</option>
                  </UiSelect>
                </label>
                <UiSwitch :model-value="diffPreferences.renderWhitespace" data-action="diff-render-whitespace"
                          @change="setDiffBoolean('renderWhitespace', $event)">
                  {{ t('core.codeDiffWhitespaceGlyphs') }}
                </UiSwitch>
                <UiSwitch :model-value="diffPreferences.sync" data-action="diff-sync-scroll"
                          :disabled="!renderSideBySide" @change="setDiffBoolean('sync', $event)">
                  {{ t('core.codeDiffSyncScroll') }}
                </UiSwitch>
                <UiSwitch :model-value="diffPreferences.align" data-action="diff-align"
                          :disabled="!renderSideBySide" @change="setDiffBoolean('align', $event)">
                  {{ t('core.codeDiffAlign') }}
                </UiSwitch>
                <p v-if="!renderSideBySide" class="code-popover-note">{{ t('core.codeDiffPairOnly') }}</p>
              </div>
            </UiPopover>
          </div>
        </div>
        </header>
        <div v-if="tab === 'git' && shownEntry && !fileHistoryActive" class="review-toolbar">
          <div class="review-status">
            <UiButton data-action="mark-viewed" data-context="code-editor-action" variant="ghost"
                      :disabled="diffLoading || !currentDiffContent()"
                      :pressed="isViewed(currentComparison())" @click="markViewed">
              <span class="review-button-content">
                <svg class="review-glyph" viewBox="0 0 16 16" fill="none" stroke="currentColor"
                     stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="m3 8 3 3 7-7" />
                </svg>
                {{ t('core.codeReviewViewed') }}
              </span>
            </UiButton>
            <span data-action="review-progress" class="review-progress mono"
                  v-tooltip="t('core.codeReviewComparisons')">{{ viewedCount }} / {{ reviewComparisonCount }}</span>
            <UiIconButton data-action="next-unreviewed" role="embedded" data-context="code-editor-action"
                          :label="t('core.codeReviewNextUnreviewed')"
                          v-tooltip="t('core.codeReviewNextUnreviewed')" @click="nextUnreviewed">
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"
                   stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 3v9h9M8 8l4 4-4 3" />
              </svg>
            </UiIconButton>
          </div>
          <div class="review-actions">
            <UiButton data-action="review-notes-preview" data-context="code-editor-action"
                      variant="ghost" :disabled="!reviewNotes.length" :aria-label="t('core.codeReviewNotes')"
                      v-tooltip="t('core.codeReviewNotes')" @click="previewReviewNotes">
              <span class="review-button-content">
                <svg class="review-glyph" viewBox="0 0 16 16" fill="none" stroke="currentColor"
                     stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M2.5 2.5h11v8h-7l-3 3v-3h-1zM5 5h6M5 8h4" />
                </svg>
                <span class="review-action-label">{{ t('core.codeReviewNotes') }}</span>
                <span class="toolbar-count mono">{{ reviewNotes.length }}</span>
              </span>
            </UiButton>
            <UiPopover has-popup="dialog" placement="bottom-end"
                       :style="{ width: 'min(300px, calc(100vw - 20px))' }">
              <template #trigger>
                <UiButton variant="ghost" data-context="code-editor-action" data-action="review-tools"
                          :aria-label="t('core.codeReviewTools')" v-tooltip="t('core.codeReviewTools')">
                  <span class="review-button-content">
                    <svg class="review-glyph" viewBox="0 0 16 16" fill="none" stroke="currentColor"
                         stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="m5 4-4 4 4 4M11 4l4 4-4 4M9 2 7 14" />
                    </svg>
                    <span class="review-action-label">{{ t('core.codeReviewTools') }}</span>
                    <span class="review-action-chevron" aria-hidden="true">⌄</span>
                  </span>
                </UiButton>
              </template>
              <template #default="{ close }">
                <div class="code-popover-panel">
                  <strong class="code-popover-title">{{ t('core.codeReviewSelectionTools') }}</strong>
                  <UiButton data-action="select-diff-hunk" block variant="ghost"
                            data-context="code-popover-action" :disabled="!diffHunks.length"
                            @click="selectCurrentHunk(); close('action')">
                    {{ t('core.codeReviewSelectHunk') }}
                  </UiButton>
                  <UiButton data-action="add-review-note" block variant="ghost"
                            data-context="code-popover-action" :disabled="!diffDisplay"
                            @click="addReviewNote(false); close('action')">
                    {{ t('core.codeReviewAddNote') }}
                  </UiButton>
                  <UiButton data-action="explain-selection" block variant="ghost"
                            data-context="code-popover-action" :disabled="!diffDisplay"
                            @click="addReviewNote(true); close('action')">
                    {{ t('core.codeReviewExplain') }}
                  </UiButton>
                  <template v-if="partialAvailable">
                    <span class="code-popover-label">{{ t('core.codeReviewIndexTools') }}</span>
                    <UiButton data-action="partial-stage" block variant="ghost"
                              data-context="code-popover-action" :disabled="gitActionBusy"
                              @click="applyPartialSelection(false); close('action')">
                      {{ t(shownEntry.group.id === 'staged'
                        ? 'core.codeReviewPartialUnstage' : 'core.codeReviewPartialStage') }}
                    </UiButton>
                    <UiButton data-action="partial-stage-hunk" block variant="ghost"
                              data-context="code-popover-action" :disabled="gitActionBusy || !diffHunks.length"
                              @click="applyPartialSelection(true); close('action')">
                      {{ t(shownEntry.group.id === 'staged'
                        ? 'core.codeReviewPartialUnstageHunk' : 'core.codeReviewPartialStageHunk') }}
                    </UiButton>
                  </template>
                </div>
              </template>
            </UiPopover>
          </div>
        </div>
        <div v-if="noteEditing" class="code-review-controls">
          <UiTextarea v-model="noteText" data-action="review-note-text" :aria-label="t('core.codeReviewAddNote')" />
          <UiButton data-action="save-review-note" @click="saveReviewNote">{{ t('core.codeReviewSave') }}</UiButton>
          <UiButton variant="ghost" @click="noteEditing = false">{{ t('core.codeReviewCancel') }}</UiButton>
        </div>
        <div v-if="draftEditing" class="code-review-draft">
          <div v-for="(note, index) in reviewNotes" :key="note.id" class="code-review-controls">
            <span>{{ note.comparison.path }}: {{ note.from }}–{{ note.to }} {{ note.stale ? '⚠' : '' }}</span>
            <UiButton variant="ghost" @click="editReviewNote(index)">{{ t('core.codeReviewEdit') }}</UiButton>
            <UiButton variant="ghost" @click="removeReviewNote(index)">{{ t('core.codeReviewRemove') }}</UiButton>
          </div>
          <UiTextarea v-model="draftText" data-action="review-draft" :aria-label="t('core.codeReviewNotes')" />
          <UiButton data-action="review-create-draft" @click="sendReviewNotes">
            {{ t('core.codeReviewCreateDraft') }}
          </UiButton>
          <UiButton variant="ghost" @click="draftEditing = false">{{ t('core.codeReviewCancel') }}</UiButton>
        </div>
        <UiInlineMessage v-if="reviewError" tone="danger">{{ reviewError }}</UiInlineMessage>
        <div v-if="shownEntry?.file.status === 'U' && tab === 'git'" class="code-review-controls">
          <UiButton v-for="name in ['base', 'ours', 'theirs'] as const" :key="name" variant="ghost"
                    :data-action="`conflict-${name}`" @click="showConflictPair(name)">
            {{ t(`core.codeReviewConflict${name}`) }}
            {{ conflictData && !conflictData[name].presence ? t('core.codeReviewAbsent') : '' }}
          </UiButton>
          <UiButton variant="ghost" @click="showConflictPair('work')">{{ t('core.codeReviewConflictwork') }}</UiButton>
          <UiButton data-action="conflict-previous" variant="ghost" @click="navigateConflict(-1)">↑</UiButton>
          <span data-action="conflict-position">{{ conflictLines.length ? conflictIndex + 1 : 0 }} /
            {{ conflictLines.length }}</span>
          <UiButton data-action="conflict-next" variant="ghost" @click="navigateConflict(1)">↓</UiButton>
          <UiButton data-action="ask-conflict" variant="ghost" @click="askConflict">
            {{ t('core.codeReviewAskConflict') }}
          </UiButton>
          <span v-if="conflictError">{{ conflictError }}</span>
        </div>
        <div class="ebody" data-escape-owner="monaco">
          <div v-show="tab === 'files' && !imageSrc && !fileHistoryActive"
               ref="fileHost" class="editor"></div>
          <CodeDiffView v-show="(tab === 'git' && !patchReviewActive) || fileHistoryActive"
                        ref="diffView" class="editor" :comparison="diffDisplay"
                        :side-by-side="renderSideBySide" :wrap="diffWrap" :preferences="diffPreferences"
                        @computed="acceptDiffHunks" @position="updateHunkPosition" />
          <PatchReview v-if="patchReviewActive && patchReviewData"
                       :scope-label="patchScopeLabel" :patch="patchReviewData.patch" :truncated="patchReviewData.truncated"
                       :files="patchScopeFiles" @open="openPatchReviewFile" />
          <div v-else-if="patchReviewActive && patchLoading" class="overlay">{{ t('core.codeSobirayuObzor') }}</div>
          <div v-else-if="patchReviewActive && patchError" class="overlay">{{ patchError }}</div>
          <!-- Картинка вместо пустого редактора: сырые байты отдаёт raw-роут «Кода». -->
          <div v-if="tab === 'files' && imageSrc && !fileHistoryActive" class="imgwrap">
            <img v-if="!imageError" :src="imageSrc" :alt="fileSel" @error="imageError = t('core.codeNeUdalosZagruzitIzobrazhenie')" />
            <div v-else class="imgerr">
              {{ imageError }}<br />
              <span class="muted">{{ t('core.codeVozmozhnoFaylBolshe10') }}</span>
            </div>
          </div>
          <div v-if="fileHistoryActive && !fileHistoryDiff && !fileHistoryDiffLoading"
               class="overlay">
            <div class="editor-empty">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"
                   stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M4 5h16M4 12h16M4 19h10" />
              </svg>
              <strong>{{ t('core.codeVyberiKommit') }}</strong>
              <span>{{ t('core.codeIstoriyaFaylaNahoditsyaV') }}</span>
            </div>
          </div>
          <div v-else-if="tab === 'files' && !fileSel" class="overlay">
            <div class="editor-empty">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"
                   stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M6 3h8l4 4v14H6zM14 3v4h4" />
              </svg>
              <strong>{{ t('core.codeVyberiFayl') }}</strong>
              <span>{{ t('core.codeOtkroyEgoVDereve') }}</span>
            </div>
          </div>
          <div v-else-if="tab === 'git' && !patchReviewActive
                         && commitSel.size && commitsDiff && !commitsDiff.files.length"
               class="overlay">
            <div class="editor-empty">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"
                   stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M5 7h14M7 12h10M9 17h6" />
              </svg>
              <strong>{{ t('core.codeVDiapazoneNetIzmeneniy') }}</strong>
              <span>{{ t('core.codeVyberiDrugoyKommitIli') }}</span>
            </div>
          </div>
          <!-- Пусто = нет изменений НИ В ОДНОЙ группе: при чистом рабочем дереве, но
               непустом индексе, диф выбранного файла существует и закрывать его нечем. -->
          <div v-else-if="tab === 'git' && !patchReviewActive && git && !gitEntries.size"
               class="overlay">
            <div class="editor-empty positive">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"
                   stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="m8 12 2.6 2.6L16.5 9" />
              </svg>
              <strong>{{ t('core.codeRabochayaKopiyaChistaya') }}</strong>
              <span>{{ t('core.codeNesohranennyhIzmeneniyNet') }}</span>
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { UiSkeleton, UiSkeletonLayout, t, messageRef } from '../../ui';
import CodeRowSkeletons from './CodeRowSkeletons.vue';

import { toolWindowText } from '../../shared/tools/toolWindowMessages.ts';
import { sendCodeWindowAction } from '../../shared/tools/toolWindowActions.ts';
import { parseToolWindowState } from '../../shared/tools/toolWindowState.ts';
import type { ToolWindowState } from '../../shared/tools/toolWindowState.ts';
// Плагин «Код» — просмотр кода и управление Git проектов, как в VS Code:
// слева рейка режимов (код | гит), дальше панель (дерево файлов или изменения),
// справа Monaco. Смотреть можно ЛЮБОЕ дерево репозитория — основное или worktree
// (их создаёт фабрика): репозиторий и worktree выбираются одним полем «Рабочая копия».
// Пути репозиториев проекта задаются в разделе «Проекты».
import { ref, computed, watch, onBeforeUnmount, onMounted, nextTick } from 'vue';
import { codeApi, codeErrorMessage } from '../../shared/codeApi';
import { parseCodeCommitSelectionHistory } from '../../../../shared/plugins/code/codeContracts';
import { projectsApi } from '../../shared/projectsApi.ts';
import { useSse } from '../../composables/useSse';
import { useChatStore } from '../../stores/chat.ts';
import { router } from '../../router.ts';
import type {
  CodeActionOptions,
  CodeComparison,
  CodeBlameLine,
  CodeDirectoryEntry,
  CodeCommitsDiffResponse,
  CodeFileDiffResponse,
  CodeFileLogEntry,
  CodeFileResponse,
  CodeGitEntry,
  CodeGitFile,
  CodeGitResponse,
  CodeGitLogEntry,
  CodeCommitSearchEntry,
  CodeCommitSearchResponse,
  CodePatchResponse,
  CodeProject,
  CodeRepo,
  CodeRequestContext,
  CodeSearchResponse,
  CodeTarget,
} from '../../../../shared/plugins/code/codeContracts';
import PatchReview from './PatchReview.vue';
import CodeDiffView from './CodeDiffView.vue';
import CodeGitMenu from './CodeGitMenu.vue';
import CodeBranchControl from './CodeBranchControl.vue';
import { useCodeReviewState } from '../../features/code/codeReviewState';
import { readDiffPreferences, storeDiffPreferences } from '../../features/code/codeDiffPreferences';
import type { DiffHunk, DiffPreferences, DiffSide } from '../../features/code/codeDiffModel';
import VirtualRows from '../../shared/VirtualRows.vue';
import { monaco, langOf, READONLY_OPTS } from '../../shared/monaco';
import { codeLinkHref } from '../../features/code/links';
import { pickCodeProject } from './projectChoice';
import ProjectSelect from '../projects/ProjectSelect.vue';
import {
  askAgentDraft,
  buildCodeContextChoices,
  buildCodeContexts,
  buildGitGroups,
  buildGitTree,
  flattenGitTree,
  chunkList,
  groupDirectoryFiles,
  splitGitPath,
  commitRangeBounds,
  encodeStoredCodeContext,
  extendCommitSelection,
  fileDiffKey,
  gitGroupDirectoryPaths,
  gitRef,
  normalizeGitView,
  pickCodeContext,
  pruneCommitSelection,
  reconcileGitOpenDirs,
  treeDecorations,
  toggleCommitSelection,
} from '../../shared/codeTree';
import type {
  CodeContext,
  CodeContextChoice,
  GitGroup,
  GitGroupId,
  GitGroupStat,
} from '../../shared/codeTree';
import {
  UiButton, UiIconButton, UiPaneHeader, UiInlineMessage, UiPopover, UiPressable, UiSearchInput,
  UiDialog, UiInput, UiSelect, UiSwitch, UiTextarea, confirmDialog, promptDialog, vTooltip, UiLoadingState,
  showToast,
} from '../../ui';

type CodeTab = 'files' | 'git';
type CodeMainTab = 'files' | 'changes' | 'commits';
type GitPane = 'changes' | 'commits';
type NarrowPane = 'navigator' | 'editor';
type CodeProjectTarget = Pick<CodeProject, 'id' | 'repos'>;
type ContextSnapshot = CodeRequestContext & { generation: number };
type ActivationOptions = { activation?: number | null };
type RefreshOptions = ActivationOptions & { silent?: boolean; contentOnly?: boolean };
type PreviousContext = {
  generation: number;
  project: string;
  contextId: string;
  tab: CodeTab;
  gitPane: GitPane;
  file: string;
  gitFile: string;
};
type CodePanelContext = {
  id: 'code';
  presentation: string;
  project?: string;
  context?: string;
  tab: CodeTab;
  file?: string;
};
type OpenFileIntent = {
  type: 'open-file';
  project?: string;
  repo: string;
  root: string;
  path: string;
  line?: number;
};
type CodeIntent = OpenFileIntent | { type: 'project'; project: string };
type IntentEnvelope = { id: number; payload: CodeIntent | null };
type FileTreeRow = CodeDirectoryEntry & { rel: string; depth: number };
interface FileHistoryOrigin {
  tab: CodeTab;
  gitPane: GitPane;
  file: string;
  gitRef: string;
}
interface CommitSelectionSnapshot {
  from: string;
  to: string;
  selected: number;
}
type TrackingNote = {
  type: 'err' | 'mid';
  text: string;
  hint?: string
};
type GitActionOptions<Result> = {
  execute: (snapshot: ContextSnapshot) => Promise<Result>;
  key: string;
  refreshGit?: boolean;
  onSuccess?: (result: Result) => void;
  successMessage?: (result: Result) => string;
};

const props = withDefaults(defineProps<{
  active?: boolean;
  compact?: boolean;
  presentation?: string;
  intents?: unknown[];
}>(), {
  active: true,
  compact: false,
  presentation: 'page',
  intents: () => [],
});
const emit = defineEmits<{
  'consume-intent': [id: number];
  context: [value: CodePanelContext | null];
}>();
const chatStore = useChatStore();

const loading = ref(true);
const contextLoading = ref(false);
const error = ref('');
const projects = ref<CodeProject[]>([]);   // сводка /api/projects: [{id, repos, …}]
const project = ref('');
const openedProject = ref<CodeProjectTarget | null>(null);
const repos = ref<CodeRepo[]>([]);      // /api/code/:project/repos: [{key, dir, trees}]
const repoKey = ref('');
const treePath = ref('');
const contextId = ref('');
const tab = ref<CodeTab>('files');   // 'files' | 'git'
const gitPane = ref<GitPane>('changes');

const contextModel = computed(() => buildCodeContexts(repos.value));
const contexts = computed(() => contextModel.value.contexts);
const unavailableRepos = computed(() => contextModel.value.unavailable);
const contextById = computed(() => new Map(contexts.value.map((item) => [item.id, item])));
const context = computed(() => contextById.value.get(contextId.value) || null);
const contextChoices = computed(() => buildCodeContextChoices(contexts.value));
const contextGroups = computed(() => {
  const groups: { repoKey: string; items: CodeContextChoice[] }[] = [];
  const byRepo = new Map<string, { repoKey: string; items: CodeContextChoice[] }>();

  for (const item of contextChoices.value) {
    let group = byRepo.get(item.repoKey);

    if (!group) {
      group = { repoKey: item.repoKey, items: [] };
      byRepo.set(item.repoKey, group);
      groups.push(group);
    }

    group.items.push(item);
  }

  return groups;
});
const projectHasRepos = computed(() => (
  Boolean(openedProject.value?.repos.length)
));
// Оба переключателя видны всегда, как только есть что показать: даже единственный
// вариант обязан выглядеть переключателем — иначе непонятно, где вообще менять проект
// и рабочую копию. Скрывается только пустой селект, которому нечего предложить.
const showsProjectPicker = computed(() => projects.value.length > 0);
const showsContextPicker = computed(() => contexts.value.length > 0);
/**
 * Шапка показывает короткое имя выбранной копии и отличающуюся ветку.
 * Репозиторий добавляется только тогда, когда его ещё не назвал соседний селект проекта.
 */
const headContext = computed(() => {
  const choice = contextChoices.value.find((item) => item.id === contextId.value);

  if (!choice) {
    return '';
  }

  const label = [choice.label, choice.description].filter(Boolean).join(' · ');
  const repoLabel = `${choice.repoKey} · ${label}`;

  if (showsProjectPicker.value) {
    return choice.repoKey === project.value ? label : repoLabel;
  }

  return choice.repoKey === project.value
    ? repoLabel
    : t('core.codeProjectRepolabel', { project: project.value, repoLabel });
});

// ── Дерево файлов (ленивое: каталог читается при раскрытии) ──
const dirs = ref(new Map<string, CodeDirectoryEntry[]>());     // rel ('' = корень) → entries [{name, dir}]
const openDirs = ref(new Set<string>());
const fileSel = ref('');
const fileData = ref<CodeFileResponse | null>(null);      // { content, binary, tooBig, size }
const fileLoading = ref(false);
const searchQuery = ref('');
const searchFlags = ref(readSearchFlags());

/**
 * Повреждённое или недоступное хранилище не мешает обычному поиску.
 * Каждое поле принимается только как boolean, иначе действует прежний стандарт.
 */
function readSearchFlags(): { case: boolean; word: boolean } {
  try {
    const raw = JSON.parse(localStorage.getItem('grigdesk-code-search-flags') || 'null');

    return {
      case: typeof raw?.case === 'boolean' ? raw.case : true,
      word: typeof raw?.word === 'boolean' ? raw.word : false,
    };
  } catch {
    return { case: true, word: false };
  }
}

/**
 * Изменение флага заново проходит штатный debounce и инвалидирует старый запрос.
 * При отказе storage выбор продолжает работать до закрытия панели.
 */
function toggleSearchFlag(key: 'case' | 'word') {
  searchFlags.value = { ...searchFlags.value, [key]: !searchFlags.value[key] };

  try {
    localStorage.setItem('grigdesk-code-search-flags', JSON.stringify(searchFlags.value));
  } catch {
    // Сетевой поиск не зависит от доступности локального хранилища.
  }

  scheduleSearch(searchQuery.value);
}

const searchResult = ref<CodeSearchResponse | null>(null);
const searchLoading = ref(false);
const searchError = ref('');
const searchActive = computed(() => searchQuery.value.length >= 2);
const SEARCH_DELAY_MS = 300;

// ── Гит ──
const git = ref<CodeGitResponse | null>(null);           // { branch, files, staged, log }
const changePathCount = computed(() => new Set([
  ...(git.value?.staged || []).map((file) => file.path),
  ...(git.value?.files || []).map((file) => file.path),
]).size);
const mainTab = computed<CodeMainTab>(() => (tab.value === 'files' ? 'files' : gitPane.value));
// Счётчик входит в доступное имя кнопки рейки: значок-бейдж читатель экрана не видит.
const changesRailLabel = computed(() => (
  changePathCount.value
    ? t('core.codeIzmeneniyaChangepathcount', { changePathCount: changePathCount.value })
    : t('core.trackerChanges')
));
const fileTreeDecorations = computed(() => treeDecorations(git.value));
const gitLoading = ref(false);
const diffContent = ref(new Map<string, CodeFileDiffResponse>());
const diffLoading = ref(false);
const diffError = ref('');
const patchContent = ref(new Map<string, CodePatchResponse>());
const patchReviewKey = ref('');
const patchScope = ref<{ directory?: string; paths?: string[] }>({});
const patchReviewGroupId = ref<GitGroupId | null>(null);
const patchLoading = ref(false);
const patchError = ref('');
const commitsDiff = ref<CodeCommitsDiffResponse | null>(null);
const commitsLoading = ref(false);
const commitsError = ref('');
const branchMode = ref(false);
const commitSel = ref(new Set<string>());
const commitAnchor = ref('');
const commitsLoadedSelection = ref<CommitSelectionSnapshot | null>(null);
// «С текущими изменениями» — настройка устройства, по умолчанию включена: диф отрезка до
// HEAD показывает и несохранённые правки. Для более старого конца режим молча не действует.
const commitsWithWork = ref(localStorage.getItem('grigdesk-code-commits-work') !== '0');
const commitMessage = ref('');
const amendCommit = ref(false);
const amendHeadMessage = ref('');
const commitComposerOpen = ref(false);
const commitComposerTouched = ref(false);
const gitBusy = ref('');
const gitActionBusy = computed(() => !!gitBusy.value);
const commitComposerTitle = computed(() => {
  if (!commitComposerOpen.value) {
    return t('settings.commit');
  }

  return amendCommit.value ? t('core.codeIzmeneniePoslednegoKommita') : t('core.codeNovyyKommit');
});
const commitIndexLabel = computed(() => (
  git.value?.staged.length
    ? t('core.codeLengthVIndekse', { length: fileCountLabel(git.value.staged.length) })
    : t('core.codeIndeksPust')
));
const commitComposerHint = computed(() => (
  git.value?.staged.length
    ? t('core.codeRaskroyteFormuChtobyNapisat')
    : t('core.codePodgotovteFaylyKnopkoy')
));
const amendAvailable = computed(() => {
  const current = git.value;

  return Boolean(current?.log.length)
    && !current?.tracking?.detached
    && (!current?.tracking?.upstream || Number(current.tracking.ahead) > 0);
});
const amendTitle = computed(() => {
  if (!git.value?.log.length) {
    return t('core.codeVRepozitoriiEscheNet');
  }
  if (git.value.tracking?.detached) {
    return t('core.codeDetachedHeadNelzyaPerepisyvat');
  }
  if (git.value.tracking?.upstream && Number(git.value.tracking.ahead) === 0) {
    return t('core.codeKommitUzheOtpravlenPush');
  }

  return t('core.codeDobavitIndeksVPosledniy');
});
const undoAvailable = computed(() => amendAvailable.value && (git.value?.log.length || 0) > 1);
const undoTitle = computed(() => {
  if (git.value?.tracking?.detached) {
    return t('core.codeDetachedHeadNelzyaPerepisyvat');
  }
  if (git.value?.tracking?.upstream && Number(git.value.tracking.ahead) === 0) {
    return t('core.codeKommitUzheOtpravlenPush');
  }
  if (!git.value?.log.length) {
    return t('core.codeVRepozitoriiEscheNet');
  }
  if (git.value.log.length < 2) {
    return t('core.codeUPoslednegoKommitaNet');
  }

  return t('core.codeOtmenitPosledniyKommitI');
});

watch(() => git.value?.headMessage || '', (next, previous) => {
  if (amendCommit.value
    && (!commitMessage.value.trim()
      || commitMessage.value === previous
      || commitMessage.value === amendHeadMessage.value)) {
    commitMessage.value = next;
  }

  amendHeadMessage.value = next;
});
watch(amendAvailable, (available) => {
  if (!available) {
    amendCommit.value = false;
  }
});
watch(() => git.value?.staged.length || 0, (next, previous) => {
  if (next > 0 && previous === 0 && !commitComposerTouched.value
    && codePanelHeight.value >= 600) {
    commitComposerOpen.value = true;
  } else if (next === 0 && previous > 0 && !commitComposerTouched.value
    && !commitMessage.value.trim() && !amendCommit.value) {
    commitComposerOpen.value = false;
  }
});
watch(amendCommit, (enabled) => {
  if (enabled) {
    commitComposerOpen.value = true;
  }
});

const fetchRemoteLabel = computed(() => {
  const tracking = git.value?.tracking;

  if (tracking?.remote) {
    return tracking.remote;
  }

  return tracking?.upstream?.split('/')[0] || '';
});
const pushLabel = computed(() => {
  if (!git.value?.tracking?.upstream) {
    return t('core.routeOpublikovat');
  }

  const ahead = Number(git.value.tracking.ahead) || 0;

  return ahead > 0 ? t('core.codePushAhead', { ahead }) : t('core.codePush');
});
const pushTitle = computed(() => (git.value?.tracking?.upstream
  ? t('core.codeOtpravitTekuschuyuVetku')
  : t('core.codeOpublikovatVetkuINastroit')));

/**
 * Строка под композером говорит только то, чего НЕТ в шапке раздела: связь с remote,
 * расхождение с ним и detached HEAD. Само имя ветки шапка уже назвала, и третья его
 * копия в одной панели была шумом.
 *
 * Исключение — расхождение живой ветки с той, что отдал каталог рабочих копий:
 * `refresh` перечитывает гит, но не `/repos`, поэтому после переключения ветки мимо
 * GrigDesk шапка остаётся устаревшей, и промолчать здесь значило бы соврать.
 */
const trackingNote = computed<TrackingNote | null>(() => {
  const tracking = git.value?.tracking || null;

  if (tracking?.detached) {
    return { type: 'err', text: t('core.codeDetachedHeadKommitUydet') };
  }

  const live = String(git.value?.branch || '');

  if (live && context.value?.branch && live !== context.value.branch) {
    return {
      type: 'err',
      text: t('core.codeVetkaSmenilasNaLive', { live }),
      hint: t('core.codeOtkroyteRabochuyuKopiyuZanovo')
    };
  }

  if (!tracking?.upstream) {
    return { type: 'mid', text: t('core.codeVetkaEscheNeOpublikovana') };
  }

  const ahead = Number(tracking.ahead) || 0;
  const behind = Number(tracking.behind) || 0;

  if (!ahead && !behind) {
    return null;
  }

  return {
    type: 'mid',
    text: t('core.codeUpstreamAheadBehind', {
      upstream: tracking.upstream,
      ahead,
      behind,
    }),
    hint: t('core.codeRashozhdenieSVetkoyOtslezhivaniya'),
  };
});
// Выбор адресуется парой «группа:путь»: один и тот же файл законно лежит и в индексе,
// и в рабочем дереве, и дифы у них разные.
const gitSel = ref('');
// Для добавленного/удалённого файла одна сторона дифа заведомо пуста. В режиме
// «рядом» она съедала половину редактора (особенно заметно в развёрнутом доке),
// поэтому такие изменения всегда показываем одной колонкой.
const oneSidedDiff = computed(() => ['A', 'D'].includes(gitFile.value?.status || ''));
const editorWidth = ref(Number.POSITIVE_INFINITY);
const editorForcesInlineDiff = computed(() => editorWidth.value < 760);
const editorNarrowActions = computed(() => editorWidth.value < 760);
const codePanelWidth = ref(Number.POSITIVE_INFINITY);
const codePanelNarrow = computed(() => codePanelWidth.value < 760);
const narrowPane = ref<NarrowPane>('navigator');
const narrowBackLabel = computed(() => ({
  files: t('core.codeKFaylam'),
  changes: t('core.codeKIzmeneniyam'),
  commits: t('core.codeKKommitam'),
}[mainTab.value]));
const fullSide = ref(localStorage.getItem('grigdesk-diff-side') !== '0');
const compactSide = ref(localStorage.getItem('grigdesk-dock-diff-side') === '1');
const side = computed({
  get: () => (props.compact ? compactSide.value : fullSide.value),
  set: (value) => {
    if (props.compact) {
      compactSide.value = !!value;
      localStorage.setItem('grigdesk-dock-diff-side', value ? '1' : '0');
    } else {
      fullSide.value = !!value;
      localStorage.setItem('grigdesk-diff-side', value ? '1' : '0');
    }
  },
});
const renderSideBySide = computed(() => (
  side.value && !oneSidedDiff.value && !editorForcesInlineDiff.value
));
const diffWrap = ref(localStorage.getItem('grigdesk-diff-wrap') === '1');
const ignoreTrimWhitespace = ref(localStorage.getItem('grigdesk-diff-ws') === '1');
const diffPreferences = ref(readDiffPreferences());
const diffHunks = ref<DiffHunk[]>([]);
const hunkIndex = ref(0);
let pendingHunk: 'first' | 'last' | null = null;
const diffDisplay = ref<{
  path: string;
  oldContent: string;
  newContent: string;
} | null>(null);
const gitView = ref(normalizeGitView(localStorage.getItem('grigdesk-code-git-view')));
// Свёрнутые группы изменений — настройка устройства: свёрнутое дерево правок открывает
// список коммитов без прокрутки, а счётчик и итог группы остаются в заголовке.
const collapsedGroups = ref(readCollapsedGroups());
const gitOpenDirs = ref(new Set<string>());
const gitKnownDirs = ref(new Set<string>());
const gitDirsReady = ref(false);
// Группы изменений, как Source Control в VS Code: индекс и рабочее дерево. Пустая
// группа не рисуется, поэтому при чистом индексе панель выглядит ровно как раньше.
const commitQuery = ref('');
const commitSearch = ref<CodeCommitSearchResponse | null>(null);
const commitSearchLoading = ref(false);
const commitSearchError = ref('');
const commitSelectionNotice = ref('');
const commitKnown = ref(new Map<string, CodeCommitSearchEntry>());
const commitSearchHead = ref('');
let commitSearchRequestId = 0;
let commitSearchTimer: ReturnType<typeof setTimeout> | null = null;
let commitSearchDisposed = false;

/**
 * Возвращает порядок известных записей одного HEAD, включая найденные за первыми 50.
 * Снимок /git остаётся неизменным, а его записи имеют приоритет над поисковым кэшем.
 */
function commitOrder(snapshot: CodeGitResponse | null): CodeGitLogEntry[] {
  const entries = new Map<string, CodeGitLogEntry & { ordinal: number }>();
  const shortHead = snapshot?.log[0]?.hash || '';

  if (shortHead && commitSearchHead.value.startsWith(shortHead)) {
    for (const entry of commitKnown.value.values()) {
      entries.set(entry.hash, entry);
    }
  }

  for (const [ordinal, entry] of (snapshot?.log || []).entries()) {
    entries.set(entry.hash, { ...entry, ordinal });
  }

  return [...entries.values()].sort((left, right) => left.ordinal - right.ordinal);
}

const commitLogShown = computed(() => commitQuery.value.trim().length >= 2
  ? commitSearch.value?.log || []
  : git.value?.log || []);
const commitSelectionLog = computed(() => commitOrder(git.value));

/**
 * Преобразует только отправляемую ссылку, оставляя UI-выбор и cache key короткими.
 * Полный OID найденной записи позволяет открыть диапазон даже при core.abbrev=4.
 */
function commitRangeReference(hash: string): string {
  const shortHead = git.value?.log[0]?.hash || '';

  return shortHead && commitSearchHead.value.startsWith(shortHead)
    ? commitKnown.value.get(hash)?.oid || hash
    : hash;
}

/**
 * Инвалидирует запрос до следующего ввода или сброса, включая ожидающий debounce.
 * Кэш порядка и выбранный диапазон этим действием не изменяются.
 */
function invalidateCommitSearchRequest() {
  commitSearchRequestId += 1;

  if (commitSearchTimer !== null) {
    clearTimeout(commitSearchTimer);
    commitSearchTimer = null;
  }

  commitSearchLoading.value = false;
}

/**
 * Проверяет владельца успеха, ошибки и finally одним условием.
 * Скрытие панели и смена текста закрывают запрос до выполнения нового таймера.
 */
function commitSearchIsCurrent(own: number, snapshot: ContextSnapshot, query: string): boolean {
  return !commitSearchDisposed && props.active && own === commitSearchRequestId
    && contextIsCurrent(snapshot) && commitQuery.value.trim() === query;
}

/**
 * Принимает результат только для текущего контекста, текста и HEAD снимка /git.
 * История, успевшая смениться на сервере, требует обычного обновления панели.
 */
async function executeCommitSearch(query: string, snapshot: ContextSnapshot, own: number) {
  try {
    const result = await codeApi.commitSearch(snapshot, query);

    if (!commitSearchIsCurrent(own, snapshot, query)) {
      return;
    }

    const shortHead = git.value?.log[0]?.hash || '';
    const sameHead = shortHead ? result.head.startsWith(shortHead) : !result.head;

    if (!sameHead) {
      commitSearchError.value = t('core.codeIstoriyaIzmenilasObnovite');

      return;
    }

    const known = new Map(commitKnown.value);

    for (const entry of result.log) {
      known.set(entry.hash, entry);
    }

    commitKnown.value = known;
    commitSearchHead.value = result.head;
    commitSearch.value = result;
    commitSearchError.value = '';
  } catch (error) {
    if (commitSearchIsCurrent(own, snapshot, query)) {
      commitSearchError.value = codeErrorMessage(error);
    }
  } finally {
    if (commitSearchIsCurrent(own, snapshot, query)) {
      commitSearchLoading.value = false;
    }
  }
}

/**
 * Закрепляет query/context/id синхронно с вводом и запускает один отложенный поиск.
 * Пустая строка и неактивная панель отменяют сеть, сохраняя выбранный диапазон.
 */
function scheduleCommitSearch(value: string) {
  invalidateCommitSearchRequest();
  commitSearch.value = null;
  commitSearchError.value = '';

  const query = value.trim();

  if (query.length < 2 || !context.value || !props.active || commitSearchDisposed) {
    return;
  }

  const snapshot = captureContext();
  const own = commitSearchRequestId;

  commitSearchLoading.value = true;
  commitSearchTimer = setTimeout(() => {
    commitSearchTimer = null;

    if (commitSearchIsCurrent(own, snapshot, query)) {
      void executeCommitSearch(query, snapshot, own);
    }
  }, 300);
}

/**
 * Возвращает журнал /git без изменения кэша выбранных поисковых коммитов.
 * Повторный сброс также инвалидирует летящий ответ даже при уже пустой строке.
 */
function resetCommitSearch() {
  commitQuery.value = '';
  invalidateCommitSearchRequest();
  commitSearch.value = null;
  commitSearchError.value = '';
}

/**
 * Убирает данные прежней рабочей копии; их ordinal нельзя применять к другой истории.
 * Выбор коммитов очищает существующий resetState рядом с этим вызовом.
 */
function resetCommitSearchContext() {
  resetCommitSearch();
  commitKnown.value = new Map();
  commitSearchHead.value = '';
  commitSelectionNotice.value = '';
}

/**
 * Принятый новый HEAD отменяет старые ordinals и применяет прежнее правило pruning.
 * При том же HEAD найденные старые коммиты продолжают принадлежать диапазону.
 */
function reconcileCommitSearch(next: CodeGitResponse) {
  const previousHead = git.value?.log[0]?.hash || '';
  const nextHead = next.log[0]?.hash || '';
  const changed = previousHead !== nextHead;

  if (changed) {
    invalidateCommitSearchRequest();
    commitKnown.value = new Map();
    commitSearchHead.value = '';
    commitSearch.value = null;
    commitSearchError.value = '';
  }

  const selection = pruneCommitSelection(commitOrder(next), commitSel.value);

  if (changed && selection.size < commitSel.value.size) {
    commitSelectionNotice.value = t('core.codeVyborIstoriiObnovlen');
  }

  return { selection, restart: changed && commitQuery.value.trim().length >= 2 };
}

watch(commitQuery, scheduleCommitSearch, { flush: 'sync' });
watch(() => props.active, (active) => {
  if (active && commitQuery.value.trim().length >= 2) {
    scheduleCommitSearch(commitQuery.value);
  } else if (!active) {
    invalidateCommitSearchRequest();
  }
}, { flush: 'sync' });

/**
 * Снимок окна включает только необходимые выбранные найденные записи одного HEAD.
 * Это обычные JSON-данные; кэш не теряется при снятии прежнего экземпляра панели.
 */
function exportCommitSelectionHistory(): CodeCommitSearchResponse | null {
  const shortHead = git.value?.log[0]?.hash || '';

  if (!shortHead || !commitSearchHead.value.startsWith(shortHead)) {
    return null;
  }

  const log = [...commitKnown.value.values()]
    .filter((entry) => commitSel.value.has(entry.hash))
    .sort((left, right) => left.ordinal - right.ordinal);

  return log.length ? { head: commitSearchHead.value, log } : null;
}

/**
 * Восстановление не доверяет порядку другой рабочей копии или другого HEAD.
 * Старый снимок без истории сохраняет прежний путь, новый проходит общий декодер.
 */
function restoreCommitSelection(state: ToolWindowState, snapshot: ContextSnapshot): boolean {
  if (!contextIsCurrent(snapshot) || snapshot.project !== state.project
    || snapshot.repoKey !== state.repo || snapshot.treePath !== state.root) {
    return false;
  }

  resetCommitSearchContext();

  const selected = new Set(Array.isArray(state.commitSel) ? state.commitSel.map(String) : []);
  const history = state.commitHistory === undefined
    ? null : parseCodeCommitSelectionHistory(state.commitHistory);

  if (history) {
    const shortHead = git.value?.log[0]?.hash || '';
    const sameHead = shortHead ? history.head.startsWith(shortHead) : !history.head;

    if (sameHead) {
      commitKnown.value = new Map(history.log.map((entry) => [entry.hash, entry]));
      commitSearchHead.value = history.head;
    }

    const valid = pruneCommitSelection(commitOrder(git.value), selected);

    if (valid.size < selected.size) {
      commitSelectionNotice.value = t('core.codeVyborIstoriiObnovlen');
    }

    commitSel.value = valid;
  } else {
    commitSel.value = selected;
  }

  commitAnchor.value = '';

  return true;
}

const selectedCommitBounds = computed(() => commitRangeBounds(
  commitSelectionLog.value,
  commitSel.value,
));
const commitsWorkAvailable = computed(() => {
  if (branchMode.value) {
    return true;
  }

  const bounds = selectedCommitBounds.value;
  const head = git.value?.log[0]?.hash || '';

  return !bounds || (!!head && bounds.to === head);
});
const commitsWorkActive = computed(() => commitsWithWork.value && commitsWorkAvailable.value);
const commitsWorkTitle = computed(() => {
  if (!commitsWorkAvailable.value) {
    return t('core.codeTekuschieIzmeneniyaMozhnoDobavit');
  }

  return commitsWithWork.value
    ? t('core.codePokazyvatOtrezokVmesteS')
    : t('core.codePokazyvatOtrezokVmesteS2');
});
const branchDiffAvailability = computed(() => {
  const selected = context.value;

  if (!selected || !git.value) {
    return { enabled: false, title: t('core.codeSnachalaVyberiRabochuyuKopiyu') };
  }
  if (selected.main) {
    return git.value.tracking.upstream
      ? { enabled: true, title: t('core.codePokazatVsyuVetkuOtnositelno') }
      : { enabled: false, title: t('core.codeUOsnovnoyVetkiNet') };
  }

  const main = contexts.value.find((item) => item.repoKey === selected.repoKey && item.main);

  return main?.branch && main.branch !== '(detached)'
    ? { enabled: true, title: t('core.codePokazatVsyuVetkuOtnositelno2', { branch: main.branch }) }
    : { enabled: false, title: t('core.codeUOsnovnogoDerevaNe') };
});
const commitGroup = computed(() => {
  const diff = commitsDiff.value;
  const bounds = commitsLoadedSelection.value;

  if (!diff || (!branchMode.value && !bounds)) {
    return null;
  }

  if (branchMode.value) {
    return {
      files: diff.files,
      from: diff.range.from,
      to: diff.range.to,
      commits: diff.range.commits,
      selected: diff.range.commits,
      mode: 'branch' as const,
      work: diff.range.work,
    };
  }

  return {
    files: diff.files,
    from: bounds?.from || '',
    to: bounds?.to || '',
    commits: diff.range.commits,
    selected: commitSel.value.size,
    work: diff.range.work,
  };
});
const gitGroups = computed(() => buildGitGroups(git.value, gitOpenDirs.value, commitGroup.value));
const changeGroups = computed(() => gitGroups.value.filter((group) => group.id !== 'commits'));
const gitFilterPath = ref('');
const gitFilterStatus = ref('');
const gitFiltersOpen = ref(false);
const paneGitGroups = computed(() => (
  gitPane.value === 'changes'
    ? changeGroups.value
    : gitGroups.value.filter((group) => group.id === 'commits')
));
const visibleGitGroups = computed(() => paneGitGroups.value.map((group) => {
  const files = group.files.filter((file) => (
    file.path.toLocaleLowerCase().includes(gitFilterPath.value.toLocaleLowerCase())
    && (!gitFilterStatus.value || (file.status === 'R' ? 'M' : file.status) === gitFilterStatus.value)
  ));
  const tree = buildGitTree(files);

  return {
    ...group,
    files,
    tree,
    rows: flattenGitTree(tree, gitOpenDirs.value, group.id),
    list: files.map((file) => ({ file, ...splitGitPath(file.path) })),
  };
}));
const gitFilterFound = computed(() => (
  visibleGitGroups.value.reduce((sum, group) => sum + group.files.length, 0)
));
const gitFilterTotal = computed(() => (
  paneGitGroups.value.reduce((sum, group) => sum + group.files.length, 0)
));

// Ключи строк для VirtualRows — постоянные функции, а не стрелки в шаблоне: новая стрелка
// на каждом рендере панели была бы новым prop и будила бы окно впустую.
const FILE_GLYPH: Record<string, string> = {
  ts: 'file-code',
  tsx: 'file-code',
  js: 'file-code',
  mjs: 'file-code',
  cjs: 'file-code',
  jsx: 'file-code',
  php: 'file-code',
  vue: 'file-code',
  css: 'file-code',
  scss: 'file-code',
  html: 'file-code',
  xml: 'file-code',
  yml: 'file-code',
  yaml: 'file-code',
  sql: 'file-code',
  py: 'file-code',
  sh: 'file-code',
  bash: 'file-code',
  json: 'json',
  md: 'markdown',
  png: 'file-media',
  jpg: 'file-media',
  jpeg: 'file-media',
  gif: 'file-media',
  webp: 'file-media',
  bmp: 'file-media',
  ico: 'file-media',
  zip: 'file-zip',
  gz: 'file-zip',
  tar: 'file-zip',
};

/**
 * Расширение читается только из basename: точка в каталоге не задаёт тип файла.
 * Глиф неизвестного формата остаётся обычным файлом без догадок по содержимому.
 */
function fileGlyph(rel: string): string {
  const name = rel.split('/').pop() || '';
  const extension = name.includes('.') ? name.split('.').pop()?.toLowerCase() || '' : '';

  return `codicon-${FILE_GLYPH[extension] || 'file'}`;
}

const fileRowKey = (row: FileTreeRow) => row.rel;
const gitRowKey = (row: GitGroup['rows'][number]) => row.key;
const gitListKey = (entry: GitGroup['list'][number]) => entry.file.path;
const patchReviewGroup = computed(() => (
  gitGroups.value.find((group) => group.id === patchReviewGroupId.value) || null
));
const patchReviewData = computed(() => patchContent.value.get(patchReviewKey.value) || null);
const patchReviewActive = computed(() => Boolean(patchReviewKey.value && patchReviewGroup.value));
const gitEntries = computed(() => {
  const map = new Map<string, { file: CodeGitEntry; group: GitGroup }>();

  for (const group of gitGroups.value) {
    for (const file of group.files) {
      map.set(gitRef(group.id, file.path), { file, group });
    }
  }

  return map;
});
const gitEntry = computed(() => gitEntries.value.get(gitSel.value) || null);
const gitFileNavigation = computed(() => {
  if (tab.value !== 'git' || fileHistoryActive.value) {
    return null;
  }

  const entry = gitEntry.value;

  if (!entry || entry.group.files.length < 2 || patchReviewActive.value) {
    return null;
  }

  const index = entry.group.files.findIndex((file) => file.path === entry.file.path);

  if (index < 0) {
    return null;
  }

  const previous = entry.group.files[index - 1];
  const next = entry.group.files[index + 1];

  return {
    index,
    total: entry.group.files.length,
    previous: previous ? gitRef(entry.group.id, previous.path) : '',
    next: next ? gitRef(entry.group.id, next.path) : '',
  };
});
/**
 * Запись, чей диф показывает редактор. В режиме «+ текущие» слитый диф отрезка открывается
 * по клику на файл в ЛЮБОЙ группе: тот же путь есть в группе коммитов — показывается он,
 * а строка рабочего дерева остаётся выбранной. Новый файл только с диска в отрезок тоже
 * входит, и его слитый диф совпадает с собственным. Иначе человеку приходилось искать тот
 * же файл именно в группе коммитов.
 */
const shownEntry = computed(() => {
  const entry = gitEntry.value;

  if (!entry || entry.group.id === 'commits' || !commitsDiff.value?.range.work) {
    return entry;
  }

  return gitEntries.value.get(gitRef('commits', entry.file.path)) || entry;
});
const rangeSummary = computed(() => {
  const group = shownEntry.value?.group;

  if (group?.id !== 'commits') {
    return '';
  }

  return t('core.codeLengthAddDel', {
    length: fileCountLabel(group.files.length),
    add: group.stat.add,
    del: group.stat.del,
  });
});
const gitFile = computed<CodeGitFile | null>(() => {
  const entry = shownEntry.value;

  if (!entry) {
    return null;
  }

  const range = entry.group.id === 'commits' && commitsDiff.value
    ? rangeCacheKey(commitsDiff.value.range)
    : '';
  const content = diffContent.value.get(fileDiffKey(entry.group.id, entry.file.path, range));

  return {
    ...entry.file,
    tooBig: content?.tooBig || false,
    oldContent: content?.oldContent || '',
    newContent: content?.newContent || '',
  };
});
const canCopyCodeLink = computed(() => (
  !fileHistoryActive.value
  && (tab.value === 'files' ? !!fileSel.value : !!gitFile.value && !patchReviewActive.value)
));
const canAskAgent = computed(() => !patchReviewActive.value && !fileHistoryActive.value && (
  tab.value === 'files' ? !!fileSel.value : !!gitEntry.value
));
const canShowFileHistory = computed(() => !fileHistoryActive.value && !patchReviewActive.value && (
  tab.value === 'files' ? !!fileSel.value : !!gitFile.value
));
// Обновление относится ко всему текущему контексту, поэтому меню остаётся доступным
// и в чистом Git-состоянии, когда выбрать файл ещё невозможно.
const canShowFileMenu = computed(() => !patchReviewActive.value);
const fileMinimap = ref(readFileViewFlag('grigdesk-code-minimap'));
const fileSticky = ref(readFileViewFlag('grigdesk-code-sticky-scroll'));

/**
 * Настройки принимают только точное значение «1»; остальное сохраняет прежний вид.
 * Недоступный storage не должен мешать чтению файлов.
 */
function readFileViewFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

/**
 * Опции применяются только к обычному fileEditor, а не к редакторам сравнения.
 * Отказ сохранения не отменяет уже выбранный вид в текущем окне.
 */
function applyFileViewOptions() {
  fileEditor?.updateOptions({
    minimap: { enabled: fileMinimap.value },
    stickyScroll: { enabled: fileSticky.value },
  });

  try {
    localStorage.setItem('grigdesk-code-minimap', fileMinimap.value ? '1' : '0');
    localStorage.setItem('grigdesk-code-sticky-scroll', fileSticky.value ? '1' : '0');
  } catch {
    // В текущем редакторе настройки уже применены.
  }
}

function toggleFileMinimap() {
  fileMinimap.value = !fileMinimap.value;
  applyFileViewOptions();
}

function toggleFileSticky() {
  fileSticky.value = !fileSticky.value;
  applyFileViewOptions();
}

interface DiffSummaryState {
  text: string;
  error: boolean;
}

const diffSummaries = ref<Record<GitGroupId, DiffSummaryState | null>>({
  staged: null,
  work: null,
  commits: null,
});
const diffSummaryBusy = ref<GitGroupId | ''>('');
let diffSummaryRequestId = 0;
let diffSummaryGeneration = 0;
let diffSummaryDisposed = false;

/**
 * Новые стороны Git или новая рабочая копия лишают сводку её исходного снимка.
 * Поздние ответы прежнего поколения не имеют права ни показать текст, ни снять busy.
 */
function resetDiffSummaries() {
  diffSummaryGeneration += 1;
  diffSummaryRequestId += 1;
  diffSummaryBusy.value = '';
  diffSummaries.value = {
    staged: null,
    work: null,
    commits: null,
  };
}

/**
 * Общий допуск всех ветвей ответа учитывает контекст, снимок и владельца запроса.
 * Платный запрос может завершиться после скрытия панели, но не после замены снимка.
 */
function diffSummaryIsCurrent(own: number, generation: number, snapshot: ContextSnapshot) {
  return !diffSummaryDisposed && own === diffSummaryRequestId
    && generation === diffSummaryGeneration && contextIsCurrent(snapshot);
}

/**
 * Генерирует сводку только живой mutable-группы и проверяет владельца после каждого ожидания.
 * Вход принимает весь GitGroupId, а узкий контракт API достигается guard до вызова.
 */
async function runDiffSummary(groupId: GitGroupId) {
  if ((groupId !== 'staged' && groupId !== 'work')
    || !context.value || diffSummaryDisposed || diffSummaryBusy.value || gitActionBusy.value) {
    return;
  }

  const group = gitGroups.value.find((item) => item.id === groupId);

  if (!group?.files.length) {
    return;
  }

  const snapshot = captureContext();
  const generation = diffSummaryGeneration;
  const own = ++diffSummaryRequestId;

  diffSummaryBusy.value = groupId;
  diffSummaries.value = { ...diffSummaries.value, [groupId]: null };

  try {
    const result = await codeApi.diffSummary(snapshot, groupId);

    if (diffSummaryIsCurrent(own, generation, snapshot)) {
      diffSummaries.value = {
        ...diffSummaries.value,
        [groupId]: { text: result.summary, error: false },
      };
    }
  } catch (error) {
    if (diffSummaryIsCurrent(own, generation, snapshot)) {
      diffSummaries.value = {
        ...diffSummaries.value,
        [groupId]: { text: codeErrorMessage(error), error: true },
      };
    }
  } finally {
    if (diffSummaryIsCurrent(own, generation, snapshot)) {
      diffSummaryBusy.value = '';
    }
  }
}

/**
 * Закрывает только указанную сводку, не меняя дерево и не затрагивая другую группу.
 * Если эту группу ещё завершает запрос, закрытие также снимает право вернуть её текст.
 */
function closeDiffSummary(groupId: GitGroupId) {
  if (diffSummaryBusy.value === groupId) {
    diffSummaryRequestId += 1;
    diffSummaryBusy.value = '';
  }

  diffSummaries.value = { ...diffSummaries.value, [groupId]: null };
}

const blameAccuracy = ref(readFileViewFlag('grigdesk-code-blame-accuracy'));

/**
 * Существующий loadBlame снимает старые подписи и закрепляет новое поколение запроса.
 * Если авторство выключено, выбор сохраняется без скрытого сетевого вызова.
 */
function toggleBlameAccuracy() {
  if (!canUseBlame.value) {
    return;
  }

  blameAccuracy.value = !blameAccuracy.value;

  try {
    localStorage.setItem('grigdesk-code-blame-accuracy', blameAccuracy.value ? '1' : '0');
  } catch {
    // Текущий режим работает и без записи предпочтения на устройство.
  }

  if (blameEnabled.value && fileSel.value) {
    void loadBlame(captureContext(), fileSel.value);
  }
}

const blameEnabled = ref(localStorage.getItem('grigdesk-code-blame') === '1');
const blameLines = ref<CodeBlameLine[]>([]);
const blamePath = ref('');
const blameLoading = ref(false);
const blameError = ref('');
const canUseBlame = computed(() => Boolean(
  tab.value === 'files'
  && fileSel.value
  && fileData.value
  && !fileData.value.binary
  && !fileData.value.tooBig
  && !isImagePath(fileSel.value),
));
const blameTitle = computed(() => {
  if (fileData.value?.binary) {
    return t('core.codeBlameNedostupenDlyaBinarnogo');
  }
  if (fileData.value?.tooBig) {
    return t('core.codeBlameNedostupenDlyaSlishkom');
  }
  if (isImagePath(fileSel.value)) {
    return t('core.codeBlameNedostupenDlyaIzobrazheniya');
  }

  return blameEnabled.value ? t('core.codeSkrytAvtorstvoStrok') : t('core.codePokazatAvtorstvoStrok');
});
const codeLinkCopied = ref(false);
const askAgentBusy = ref(false);
const fileHistoryOrigin = ref<FileHistoryOrigin | null>(null);
const fileHistoryPath = ref('');
const fileHistoryEntries = ref<CodeFileLogEntry[]>([]);
const fileHistorySelected = ref('');
const fileHistoryDiff = ref<CodeGitFile | null>(null);
const fileHistoryLoading = ref(false);
const fileHistoryError = ref('');
const fileHistoryDiffLoading = ref(false);
const fileHistoryDiffError = ref('');
const fileHistoryActive = computed(() => fileHistoryOrigin.value !== null);
const STLABEL: Record<string, string> = {
  A: 'A',
  M: 'M',
  D: 'D',
  R: 'R',
  U: '!',
};
const CONFLICT_HINT = computed(() => t('core.codeKonfliktRazreshiVFayle'));
// Шаг лесенки дерева задаётся в CSS (`--tree-step`), сюда приезжает только глубина:
// иначе два числа — px в скрипте и отступ шеврона в стилях — разъезжаются при правке.
function rowDepth(depth: number) {
  return { '--depth': depth };
}

/** Подсказка итога группы: в заголовке только числа, слово «строк» живёт здесь. */
function gitStatTitle(stat: GitGroupStat) {
  return t('core.codeDobavlenoStrokAddUdaleno', { add: stat.add, del: stat.del });
}

/**
 * Путь в шапке редактора: каталог отдельно от имени файла. Каталог сжимается с многоточием,
 * имя — никогда: иначе при узкой шапке путь превращался в «docs…» и файл было не узнать.
 */
function headPath(path: string) {
  return splitGitPath(path);
}

/**
 * Склоняет счётчик файлов в короткой сводке выбранного диапазона.
 * Отдельная ветка 11…14 защищает исключение русского множественного числа.
 */
function fileCountLabel(count: number) {
  const tail = count % 100;
  const digit = count % 10;
  const word = tail >= 11 && tail <= 14
    ? t('core.codeFaylov')
    : digit === 1
                      ? t('core.codeFayl')
                      : digit >= 2 && digit <= 4 ? t('core.codeFayla') : t('core.codeFaylov');

  return `${count} ${word}`;
}

/**
 * Переключает diff на соседний файл, не меняя выбранную Git-группу.
 * На границе списка кнопка недоступна, поэтому здесь пустая цель означает no-op.
 */
function navigateGitFile(direction: -1 | 1) {
  const navigation = gitFileNavigation.value;
  const target = direction < 0 ? navigation?.previous : navigation?.next;

  if (target) {
    void selectGit(target);
  }
}

/**
 * Выбирает первый файл первой непустой группы.
 * Индекс имеет приоритет перед рабочим деревом, как и порядок групп в панели.
 */
function firstGitRef() {
  for (const group of gitGroups.value) {
    const first = group.files[0];

    if (first) {
      return gitRef(group.id, first.path);
    }
  }

  return '';
}

/** Короткая ревизия для явной подписи сторон сравнения. */
function shortRevision(value: string) {
  return value.slice(0, 7);
}

// Бейдж называет обе стороны, а не внутреннюю Git-группу: даже при одной группе
// человеку важно отличать HEAD → индекс от индекс → рабочая копия.
const gitScopeBadge = computed(() => {
  const entry = shownEntry.value;

  if (!entry) {
    return null;
  }

  if (entry.group.id === 'commits') {
    const range = commitsDiff.value?.range;

    if (!range) {
      return null;
    }

    return range.work
      ? {
        label: t('core.codeBaseRabochayaKopiya', { base: shortRevision(range.base) }),
        hint: t('core.codeSlevaDoPervogoVybrannogo'),
      }
      : {
        label: t('core.codeBaseTo', { base: shortRevision(range.base), to: shortRevision(range.to) }),
        hint: t('core.codeSlevaDoPervogoVybrannogo2'),
      };
  }

  if (entry.file.status === 'U') {
    if (conflictPair.value !== 'work') {
      return {
        label: t('core.codeCodereviewconflictbaseValue', {
      codeReviewConflictbase: t('core.codeReviewConflictbase'),
      value: t(`core.codeReviewConflict${conflictPair.value}`),
    }),
        hint: t('core.codeReviewConflictReadOnly'),
      };
    }

    return {
      label: t('core.codeNashaVersiyaRabochayaKopiya'),
      hint: t('core.codeSlevaNashaVersiyaDo'),
    };
  }

  return entry.group.id === 'staged'
    ? { label: t('core.codeHeadIndeks'), hint: t('core.codeSpravaToChtoUedet') }
    : {
      label: t('core.codeIndeksRabochayaKopiya'),
      hint: t('core.codeSpravaPravkiNaDiske'),
    };
});
const selectedFileHistoryEntry = computed(() => (
  fileHistoryEntries.value.find((entry) => entry.hash === fileHistorySelected.value) || null
));
const comparisonBadge = computed(() => {
  if (!fileHistoryActive.value) {
    return gitScopeBadge.value;
  }

  const entry = selectedFileHistoryEntry.value;

  return entry
    ? {
      label: t('core.codeBaseHash', { base: shortRevision(entry.base), hash: shortRevision(entry.hash) }),
      hint: t('core.codeVersiyaFaylaDoKommita'),
    }
    : {
      label: t('core.codeReviewMenufile-history'),
      hint: t('core.codeVyberiKommitVZhurnale'),
    };
});
const showsComparisonRow = computed(() => !patchReviewActive.value && (
  fileHistoryActive.value
    ? Boolean(fileHistoryDiff.value || fileHistoryDiffLoading.value || fileHistoryDiffError.value)
    : tab.value === 'git' && Boolean(gitFile.value)
));
const diffLayoutLabel = computed(() => (
  oneSidedDiff.value || !renderSideBySide.value ? t('core.codeOdnaKolonka') : t('core.codeDiffSideBySide')
));

// ── Monaco: оба редактора живут под v-show, но модели очищаются при смене контекста. ──
const fileHost = ref<HTMLElement | null>(null);
const diffView = ref<InstanceType<typeof CodeDiffView> | null>(null);
const editorHost = ref<HTMLElement | null>(null);
const panelHeader = ref<HTMLElement | null>(null);
const layHost = ref<HTMLElement | null>(null);
let fileEditor: monaco.editor.IStandaloneCodeEditor | null = null;
let fileModel: monaco.editor.ITextModel | null = null;
let blameDecorations: monaco.editor.IEditorDecorationsCollection | null = null;
let blameMouseDisposable: { dispose(): void } | null = null;
let codeLinkCopiedTimer: ReturnType<typeof setTimeout> | null = null;
// Строка, на которую надо встать, когда модель уже создана: intent приходит раньше
// ответа сервера, а Monaco умеет прокручивать только существующую модель.
let pendingReveal: { path: string; line: number } | null = null;

// Generation защищает весь контекст, request ID — конкурирующие запросы внутри него.
let contextGeneration = 0;
let reposRequestId = 0;
let fileRequestId = 0;
let gitRequestId = 0;
let diffRequestId = 0;
let commitsRequestId = 0;
let patchRequestId = 0;
let fileHistoryRequestId = 0;
let blameRequestId = 0;
let searchRequestId = 0;
let searchTimer: ReturnType<typeof setTimeout> | null = null;
let commitsLoadedKey = '';

// Параметры file-diff/patch по принятому отрезку: с диском второй ревизии нет, есть флаг.
function rangeQuery(range: CodeCommitsDiffResponse['range']) {
  return range.work
    ? { base: range.base, work: true }
    : { base: range.base, to: range.to };
}

function rangeCacheKey(range: CodeCommitsDiffResponse['range']) {
  return `${range.base}:${range.to}${range.work ? ':work' : ''}`;
}

const review = useCodeReviewState({
  context: () => captureContext(),
  current: () => currentComparison(),
  comparisons: () => reviewComparisons.value,
  content: () => currentDiffContent(),
  oldPath: () => shownEntry.value?.file.oldPath,
  selection: () => diffView.value?.getSelection(),
  currentContext: (snapshot) => contextIsCurrent(snapshot),
  refresh: () => loadGit(captureContext(), { silent: true }),
  createDraft: createReviewDraft,
});
const {
  viewedCount, isViewed, markViewed, reviewNotes, noteText, noteEditing,
  draftEditing, draftText, addReviewNote, saveReviewNote, previewReviewNotes,
  sendReviewNotes, removeReviewNote, editReviewNote, reviewError,
} = review;
const gitSelection = ref(new Set<string>());
const gitSelectionAnchor = ref('');
const includeHiddenSelection = ref(false);
const hiddenSelectionCount = computed(() => {
  const visible = new Set(visibleGitGroups.value.flatMap((group) => (
    group.files.map((file) => gitRef(group.id, file.path))
  )));

  return [...gitSelection.value].filter((key) => !visible.has(key)).length;
});
const gitActionResult = ref('');
const menuKey = ref('');
let menuReturnTarget: HTMLElement | null = null;
const gitRows = new Map<GitGroupId, { reveal(index: number): void }>();
const conflictData = ref<Awaited<ReturnType<typeof codeApi.conflict>> | null>(null);
const conflictError = ref('');
const conflictPair = ref<'ours' | 'theirs' | 'work'>('work');
const conflictIndex = ref(0);
const conflictLines = computed(() => (conflictData.value?.work.content || '')
  .split('\n').flatMap((line, index) => line.startsWith('<<<<<<< ') ? [index + 1] : []));

const selectionActions = ['stage', 'unstage', 'discard', 'clean-new'] as const;
const reviewComparisons = computed(() => {
  const groups = shownEntry.value?.group.id === 'commits'
    ? gitGroups.value.filter((group) => group.id === 'commits')
    : changeGroups.value;

  return groups.flatMap((group) => group.files.map((file) => comparisonFor(group, file.path)));
});
const reviewComparisonCount = computed(() => reviewComparisons.value.length);
const partialAvailable = computed(() => Boolean(
  shownEntry.value && shownEntry.value.group.id !== 'commits'
  && shownEntry.value.file.status !== 'U' && !gitFile.value?.binary && !gitFile.value?.tooBig
  && !diffLoading.value && !diffError.value && diffDisplay.value && !fileHistoryActive.value,
));
const patchScopeFiles = computed(() => (patchReviewGroup.value?.files || []).filter((file) => (
  (!patchScope.value.directory || file.path.startsWith(`${patchScope.value.directory}/`))
  && (!patchScope.value.paths || patchScope.value.paths.includes(file.path))
)));
const patchScopeLabel = computed(() => (
  patchScope.value.directory || patchScope.value.paths?.join(', ') || ''
));

/**
 * Адресует именно показанное сравнение, включая диапазон с текущими правками.
 * Дерево при этом продолжает хранить исходную группу выбранного файла.
 */
function comparisonFor(group: GitGroup, path: string): CodeComparison {
  const range = group.id === 'commits' ? commitsDiff.value?.range : null;

  return {
    group: group.id,
    path,
    ...(range ? {
      base: range.base,
      to: range.to,
      work: !!range.work,
    } : {}),
  };
}

function currentComparison(): CodeComparison | null {
  const entry = shownEntry.value;

  return entry ? comparisonFor(entry.group, entry.file.path) : null;
}

/**
 * Берёт fingerprint только из принятого lazy-ответа показанного сравнения.
 * Метаданные соседних файлов не считаются доказательством просмотра их содержимого.
 */
function currentDiffContent(): CodeFileDiffResponse | null {
  const entry = shownEntry.value;
  const range = entry?.group.id === 'commits' && commitsDiff.value
    ? rangeCacheKey(commitsDiff.value.range)
    : '';

  return entry ? diffContent.value.get(fileDiffKey(entry.group.id, entry.file.path, range)) || null : null;
}

/**
 * Переходит к следующему неподтверждённому сравнению в текущей области.
 * Смена файла не выполняет отметку просмотра автоматически.
 */
async function nextUnreviewed() {
  const entries = reviewComparisons.value;
  const current = currentComparison();
  const index = entries.findIndex((entry) => entry.group === current?.group && entry.path === current.path);
  const ordered = [...entries.slice(index + 1), ...entries.slice(0, index + 1)];
  const target = ordered.find((entry) => !isViewed(entry));

  if (target) {
    await selectGit(gitRef(target.group, target.path));
  }
}

function clearGitFilter() {
  gitFilterPath.value = '';
  gitFilterStatus.value = '';
}

function directoryCount(group: GitGroup, path: string) {
  return groupDirectoryFiles(group.files, path).length;
}

function directorySelected(group: GitGroup, path: string) {
  return groupDirectoryFiles(group.files, path).every((file) => (
    gitSelection.value.has(gitRef(group.id, file))
  ));
}

/**
 * Множественный выбор хранит leaf union по группе независимо от раскрытия дерева.
 * Shift использует видимый диапазон и никогда не добавляет пути скрытого фильтра.
 */
function selectGitPaths(group: GitGroup, paths: string[], event: MouseEvent | KeyboardEvent) {
  const next = new Set(gitSelection.value);
  const refs = paths.map((path) => gitRef(group.id, path));

  if (event.shiftKey && paths.length === 1 && gitSelectionAnchor.value.startsWith(`${group.id}:`)) {
    const visible = visibleGitGroups.value.find((item) => item.id === group.id)?.files || [];
    const anchor = visible.findIndex((file) => gitRef(group.id, file.path) === gitSelectionAnchor.value);
    const end = visible.findIndex((file) => file.path === paths[0]);

    if (anchor >= 0 && end >= 0) {
      for (const file of visible.slice(Math.min(anchor, end), Math.max(anchor, end) + 1)) {
        next.add(gitRef(group.id, file.path));
      }
    }
  } else {
    const remove = refs.every((key) => next.has(key));

    for (const key of refs) {
      if (remove) {
        next.delete(key);
      } else {
        next.add(key);
      }
    }

    gitSelectionAnchor.value = refs[0] || '';
  }

  gitSelection.value = next;
}

function clickGitFile(group: GitGroup, path: string, event: MouseEvent) {
  if (event.ctrlKey || event.metaKey || event.shiftKey) {
    selectGitPaths(group, [path], event);
  }

  void selectGit(gitRef(group.id, path));
}

function clickGitDirectory(group: GitGroup, path: string, key: string, event: MouseEvent) {
  if (event.ctrlKey || event.metaKey || event.shiftKey) {
    selectGitPaths(group, groupDirectoryFiles(group.files, path), event);
  } else {
    toggleGitDir(key);
  }
}

/**
 * Раскрытие и выбор независимы: свернуть всё не означает потерять открытый файл.
 * Изменяется только область групп, которую человек сейчас видит в навигаторе.
 */
function setAllGitDirs(open: boolean) {
  const next = new Set(gitOpenDirs.value);

  for (const group of paneGitGroups.value) {
    for (const key of gitKnownDirs.value) {
      if (key.startsWith(`${group.id}:`)) {
        if (open) {
          next.add(key);
        } else {
          next.delete(key);
        }
      }
    }
  }

  gitOpenDirs.value = next;
}

/**
 * Раскрывает только предков выбранного файла и возвращает строку в область видимости.
 * Соседние каталоги сохраняют состояние, заданное человеком.
 */
async function revealCurrentGitPath() {
  const entry = gitEntry.value;

  if (!entry) {
    return;
  }

  const next = new Set(gitOpenDirs.value);
  const parts = entry.file.path.split('/');

  for (let end = 1; end < parts.length; end += 1) {
    next.add(gitRef(entry.group.id, parts.slice(0, end).join('/')));
  }

  gitOpenDirs.value = next;
  collapsedGroups.value.delete(entry.group.id);
  await nextTick();

  const group = visibleGitGroups.value.find((item) => item.id === entry.group.id);
  const index = gitView.value === 'tree'
    ? group?.rows.findIndex((row) => row.kind === 'file' && row.path === entry.file.path)
    : group?.list.findIndex((row) => row.file.path === entry.file.path);

  if (index !== undefined && index >= 0) {
    await gitRows.get(entry.group.id)?.reveal(index);
    await nextTick();
  }

  layHost.value?.querySelector<HTMLElement>('.git-file.sel')?.scrollIntoView?.({ block: 'nearest' });
}

/**
 * Регистрирует публичную границу виртуального списка без зависимости от Vue internals.
 * Дерево и плоский список заменяют один handle своей Git-группы при переключении.
 */
function setGitRows(group: GitGroupId, instance: unknown) {
  if (instance && typeof instance === 'object' && 'reveal' in instance
    && typeof instance.reveal === 'function') {
    const reveal = instance.reveal.bind(instance);

    gitRows.set(group, { reveal });
  } else {
    gitRows.delete(group);
  }
}

function openGitMenu(key: string, event: Event) {
  event.preventDefault();
  menuReturnTarget = event.currentTarget as HTMLElement;
  menuKey.value = key;
}

/**
 * Закрывает общее меню и возвращает фокус в строку, открывшую его с клавиатуры.
 * Отложенный фокус выполняется после демонтажа поверхности popover.
 */
function setGitMenu(key: string, open: boolean) {
  if (open && !menuReturnTarget && document.activeElement instanceof HTMLElement) {
    menuReturnTarget = document.activeElement;
  }

  menuKey.value = open ? key : '';

  if (!open && menuReturnTarget) {
    const target = menuReturnTarget;

    menuReturnTarget = null;
    void nextTick(() => target.focus());
  }
}

/**
 * Контекстное меню доступно без мыши; Space изменяет только множественный выбор.
 * Enter сохраняет обычное открытие файла через UiPressable.
 */
function gitRowKeydown(key: string, event: KeyboardEvent) {
  if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
    openGitMenu(key, event);
  } else if (event.key === ' ') {
    const entry = gitEntries.value.get(key);

    event.preventDefault();
    event.stopPropagation();

    if (entry) {
      selectGitPaths(entry.group, [entry.file.path], event);
    } else {
      const group = gitGroups.value.find((item) => key.startsWith(`${item.id}:`));

      if (group) {
        const path = key.slice(group.id.length + 1);

        selectGitPaths(group, groupDirectoryFiles(group.files, path), event);
      }
    }
  }
}

function canSelectionAction(action: CodeActionOptions['action']): boolean {
  const group = action === 'unstage' ? 'staged' : 'work';

  return [...gitSelection.value].some((key) => key.startsWith(`${group}:`));
}

/**
 * Групповая операция по умолчанию берёт только видимую часть выбранного leaf union.
 * Превью всех порций готовится до единственного подтверждения и первого execute.
 */
async function executeGitSelection(action: CodeActionOptions['action']) {
  const groupId = action === 'unstage' ? 'staged' : 'work';
  const groups = includeHiddenSelection.value ? gitGroups.value : visibleGitGroups.value;
  const group = groups.find((item) => item.id === groupId);
  const paths = group?.files.filter((file) => gitSelection.value.has(gitRef(groupId, file.path)))
    .map((file) => file.path) || [];

  await runScopedAction({
    action,
    group: groupId,
    paths,
  });
}

/**
 * Серверные tokens связывают подтверждение с точным составом каждой порции.
 * При частичном результате завершённые пути снимаются с выбора, остальные остаются.
 */
async function runScopedAction(options: CodeActionOptions) {
  if (gitActionBusy.value || (!options.directory && !options.paths?.length)) {
    return;
  }

  const snapshot = captureContext();
  const batches = options.directory ? [options] : chunkList(options.paths || [], 500)
    .map((paths) => ({ ...options, paths }));
  let completed = 0;
  let failed = 0;
  let unattempted = 0;
  let mutated = false;
  const errors: string[] = [];

  gitBusy.value = 'review-action';
  gitActionResult.value = '';

  try {
    const plans = [];

    for (const batch of batches) {
      const preview = await codeApi.actionPreview(snapshot, batch);

      plans.push({ batch, preview });
    }

    const composition = plans.map(({ preview }) => [
      ...preview.eligible.map((entry) => entry.path),
      ...preview.excluded.map((entry) => `${entry.path}: ${entry.reason}`),
    ].join('\n')).join('\n');
    const counts = t('core.codeReviewPreviewCounts', {
      eligible: plans.reduce((sum, plan) => sum + plan.preview.eligible.length, 0),
      excluded: plans.reduce((sum, plan) => sum + plan.preview.excluded.length, 0),
      hidden: includeHiddenSelection.value ? 0 : hiddenSelectionCount.value,
    });
    const accepted = await confirmDialog(
      messageRef('core.codeTreepathDirectoryCountsComposition', {
        treePath: snapshot.treePath,
        directory: options.directory || '',
        counts,
        composition,
      }), {
      title: t(`core.codeReviewAction${options.action}`),
      danger: ['discard', 'clean-new', 'delete-new-dir'].includes(options.action),
    });

    if (!accepted || !contextIsCurrent(snapshot)) {
      return;
    }

    const selected = new Set(gitSelection.value);

    for (const plan of plans) {
      for (const file of plan.preview.eligible) {
        selected.add(gitRef(options.group, file.path));
      }
    }

    gitSelection.value = selected;

    for (let index = 0; index < plans.length; index += 1) {
      if (!contextIsCurrent(snapshot)) {
        return;
      }

      const plan = plans[index]!;

      errors.push(...plan.preview.excluded.map((file) => `${file.path}: ${file.reason}`));

      if (!plan.preview.eligible.length) {
        failed += plan.preview.excluded.length;

        continue;
      }

      mutated = true;

      const result = await codeApi.actionExecute(snapshot, { ...plan.batch, token: plan.preview.token });

      if (!contextIsCurrent(snapshot)) {
        return;
      }

      errors.push(...result.failed.map((file) => `${file.path}: ${file.reason}`));
      completed += result.completed.length;
      failed += result.failed.length + plan.preview.excluded.length;
      unattempted += result.unattempted.length;

      const next = new Set(gitSelection.value);

      for (const file of result.completed) {
        next.delete(gitRef(options.group, file.path));
      }

      gitSelection.value = next;

      if (!result.ok) {
        unattempted += plans.slice(index + 1).reduce((sum, item) => sum + item.preview.eligible.length, 0);

        break;
      }
    }

    gitActionResult.value = [t('core.codeReviewActionResult', {
      completed,
      failed,
      unattempted,
    }), ...errors].join('\n');
  } catch (error) {
    gitActionResult.value = `${t('core.codeReviewActionResult', {
      completed,
      failed,
      unattempted,
    })}\n`
      + codeErrorMessage(error) + (mutated ? `\n${t('core.codeReviewUnknownOutcome')}` : '');
  } finally {
    if (contextIsCurrent(snapshot)) {
      if (mutated) {
        await loadGit(snapshot, { silent: true });
      }

      gitBusy.value = '';
    }
  }
}

/**
 * Общая матрица меню адресует исходную Git-группу строки, а не historical shownEntry.
 * Чтения папки и файла имеют разные подписи и не подменяют друг друга.
 */
async function gitMenuAction(group: GitGroup, path: string, directory: boolean, action: string) {
  const file = group.files.find((item) => item.path === path);

  if (action === 'copy-path') {
    await copyGitPath(path);
  } else if (action === 'folder-review') {
    await openScopedReview(group, { directory: path });
  } else if (action === 'ask-agent') {
    await askGitScope(group, directory ? { directory: path } : { paths: [path] });
  } else if (action === 'file-history' || action === 'view-file') {
    await selectGit(gitRef(group.id, path));

    if (action === 'file-history') {
      await openFileHistory();
    }
  } else if (group.id !== 'commits' && action.startsWith('ignore-')) {
    await ignoreGitScope(action === 'ignore-shared' ? 'shared' : 'local',
      directory ? { directory: path } : { paths: [path] });
  } else if (group.id !== 'commits' && directory) {
    const mapped = action === 'discard-dir' ? 'discard' : action === 'stage-dir' ? 'stage'
      : action === 'unstage-dir' ? 'unstage' : action;

    if (['stage', 'unstage', 'discard', 'clean-new', 'delete-new-dir'].includes(mapped)) {
      await runScopedAction({
        action: mapped as CodeActionOptions['action'],
        group: group.id,
        ...(mapped === 'delete-new-dir' ? { directory: path } : {
          paths: groupDirectoryFiles(group.files, path),
        }),
      });
    }
  } else if (file && group.mutable) {
    if (['stage-file', 'unstage-file', 'mark-resolved'].includes(action)) {
      await changeGitFile(group, file);
    } else if (['discard-file', 'clean-file'].includes(action)) {
      await discardGitFile(group, file);
    }
  }
}

/**
 * Копирует буквальный Git-путь без подмены ссылкой или абсолютным именем.
 * При недоступном буфере общий prompt позволяет скопировать его вручную.
 */
async function copyGitPath(path: string) {
  try {
    await navigator.clipboard.writeText(path);
  } catch {
    await promptDialog({
      title: t('core.codeReviewMenuCopy'),
      value: path,
      multiline: false,
    });
  }
}

/**
 * Назначение ignore выбирает человек: shared и локальный exclude не взаимозаменяемы.
 * Файлы остаются на диске; сервер повторно проверяет untracked и token правил.
 */
async function ignoreGitScope(target: 'shared' | 'local', scope: { directory?: string; paths?: string[] }) {
  const snapshot = captureContext();

  try {
    const preview = await codeApi.ignorePreview(snapshot, { target, ...scope });
    const accepted = await confirmDialog(messageRef('core.codeTreepathJoinn', {
      treePath: snapshot.treePath,
      joinn: preview.rules.join('\n'),
    }), {
      title: t(target === 'shared' ? 'core.codeReviewMenuignore-shared' : 'core.codeReviewMenuignore-local'),
    });

    if (accepted && contextIsCurrent(snapshot)) {
      await performGitAction({
        key: 'ignore',
        execute: (current) => codeApi.ignore(current, {
          target,
          ...scope,
          token: preview.token,
        }),
      });
    }
  } catch (error) {
    reviewError.value = codeErrorMessage(error);
  }
}

/**
 * Выбирает весь текущий блок на существующей исходной стороне.
 * Удалённый блок адресуется old-строками, вставленный — new-строками.
 */
function selectCurrentHunk() {
  const hunk = diffHunks.value[hunkIndex.value];

  if (!hunk) {
    return;
  }

  const side = hunk.newEnd > hunk.newStart ? 'new' : 'old';
  const start = side === 'new' ? hunk.newStart : hunk.oldStart;
  const end = side === 'new' ? hunk.newEnd : hunk.oldEnd;

  diffView.value?.selectLines(side, start, Math.max(start, end - 1));
}

/**
 * Частичная индексация получает канонические raw atoms отдельно от визуального diff.
 * Скрытые пробелы не меняют ids, а stale-ответ никогда не запускает whole-file fallback.
 */
async function applyPartialSelection(wholeHunk: boolean) {
  const comparison = currentComparison();
  const selection = diffView.value?.getSelection();
  const hunk = wholeHunk ? diffHunks.value[hunkIndex.value] : null;

  if (!partialAvailable.value || !comparison || !selection || comparison.group === 'commits') {
    return;
  }

  const snapshot = captureContext();
  const group = comparison.group;

  try {
    const displayedFingerprint = currentDiffContent()?.fingerprint;
    const raw = await codeApi.partialDiff(snapshot, { group, path: comparison.path });

    if (!displayedFingerprint || raw.fingerprint !== displayedFingerprint) {
      reviewError.value = t('core.codeReviewStalePartial');
      await loadGit(snapshot, { silent: true });

      return;
    }

    const atoms = raw.hunks.flatMap((block) => block.atoms).filter((atom) => {
      if (hunk) {
        const oldInside = atom.oldLine !== null
          && atom.oldLine >= hunk.oldStart && atom.oldLine < hunk.oldEnd;
        const newInside = atom.newLine !== null
          && atom.newLine >= hunk.newStart && atom.newLine < hunk.newEnd;

        return oldInside || newInside;
      }

      const line = selection.side === 'old' ? atom.oldLine : atom.newLine;

      return line !== null && line >= selection.from && line <= selection.to;
    });

    if (!atoms.length || !contextIsCurrent(snapshot)) {
      return;
    }

    const accepted = await confirmDialog(
      messageRef('core.codePathJoinn', {
        path: comparison.path,
        joinn: atoms.map((atom) => `-${atom.oldText}\n+${atom.newText}`).join('\n'),
      }),
      { title: t('core.codeReviewPartialPreview') },
    );

    if (!accepted || !contextIsCurrent(snapshot) || gitSel.value !== gitRef(group, comparison.path)) {
      return;
    }

    await performGitAction({
      key: 'partial',
      execute: (current) => codeApi.partialIndex(current, {
        group,
        path: comparison.path,
        token: raw.token,
        atomIds: atoms.map((atom) => atom.id),
      }),
    });
  } catch (error) {
    reviewError.value = codeErrorMessage(error);
    await loadGit(snapshot, { silent: true });
  }
}

function openScopedReview(group: GitGroup, scope: { directory?: string; paths?: string[] }) {
  return openPatchReview(group, scope);
}

/**
 * Папка и selection передаются агенту тем же точным scope, что и patch-обзор.
 * Ограничения сервера и списка фрагментов явно видны в редактируемом черновике.
 */
async function askGitScope(group: GitGroup, scope: { directory?: string; paths?: string[] }) {
  const snapshot = captureContext();
  const range = group.id === 'commits' ? commitsDiff.value?.range : null;
  const paths = group.files.filter((file) => (
    (!scope.directory || file.path.startsWith(`${scope.directory}/`))
    && (!scope.paths || scope.paths.includes(file.path))
  )).map((file) => file.path);

  try {
    const response = await codeApi.patch(snapshot, {
      group: group.id,
      ...scope,
      ...(range ? rangeQuery(range) : {}),
    });

    if (!contextIsCurrent(snapshot)) {
      return;
    }

    draftText.value = `${snapshot.treePath}\n${JSON.stringify(comparisonFor(group, ''))}\n`
      + `${paths.join('\n')}\n${response.truncated ? t('core.codeReviewTruncated') : ''}\n${response.patch}`;
    draftEditing.value = true;
  } catch (error) {
    reviewError.value = codeErrorMessage(error);
  }
}

/**
 * Выбранные пути передаются с явной группой и точным scope patch.
 * Разные сравнения не превращаются в общий неадресованный фрагмент.
 */
async function askGitSelection() {
  const snapshot = captureContext();
  const fragments: string[] = [];

  try {
    for (const group of paneGitGroups.value) {
      const paths = group.files.filter((file) => gitSelection.value.has(gitRef(group.id, file.path)))
        .map((file) => file.path);

      if (!paths.length) {
        continue;
      }

      const range = group.id === 'commits' ? commitsDiff.value?.range : null;
      const response = await codeApi.patch(snapshot, {
        group: group.id,
        paths,
        ...(range ? rangeQuery(range) : {}),
      });

      fragments.push(`${JSON.stringify(comparisonFor(group, ''))}\n${paths.join('\n')}\n`
        + `${response.truncated ? t('core.codeReviewTruncated') : ''}\n${response.patch}`);
    }

    if (contextIsCurrent(snapshot) && fragments.length) {
      draftText.value = `${snapshot.treePath}\n${fragments.join('\n\n')}`;
      draftEditing.value = true;
    }
  } catch (error) {
    reviewError.value = codeErrorMessage(error);
  }
}

/**
 * Передача заметок создаёт только обычный черновик и сохраняет контекст задачи.
 * Отправку сообщения и запуск агента выполняет человек в чате.
 */
async function createReviewDraft(draft: string) {
  const selectedContext = context.value;

  if (!selectedContext) {
    return;
  }

  const taskId = selectedContext.task.replace(/\D/gu, '');
  const action = {
    ...(taskId ? { taskId } : {}),
    workdir: {
      kind: 'project' as const,
      projectId: project.value,
      repoKey: selectedContext.repoKey,
    },
    title: t('core.codeReviewNotes'),
    draft,
  };

  if (!sendCodeWindowAction(action)) {
    chatStore.newSession(action);
    await router.push('/chats');
  }
}

/**
 * Стадии конфликта загружаются только для актуального файла рабочей группы.
 * Ошибка не заменяет проверенный ours/work диф и не разрешает конфликт автоматически.
 */
async function loadConflict(snapshot: ContextSnapshot, path: string, request: number) {
  try {
    const response = await codeApi.conflict(snapshot, path);

    if (contextIsCurrent(snapshot) && request === diffRequestId && shownEntry.value?.file.path === path) {
      conflictData.value = response;
    }
  } catch (error) {
    if (contextIsCurrent(snapshot) && request === diffRequestId) {
      conflictError.value = codeErrorMessage(error);
    }
  }
}

/**
 * Все пары конфликта доступны только для чтения: base/ours, base/theirs, ours/work.
 * Отсутствующая стадия остаётся пустой стороной с явной подписью в переключателе.
 */
function showConflictPair(side: 'base' | 'ours' | 'theirs' | 'work') {
  const conflict = conflictData.value;

  if (!conflict) {
    return;
  }

  conflictPair.value = side === 'base' ? 'ours' : side;

  const left = conflictPair.value === 'work' ? conflict.ours : conflict.base;
  const right = conflict[conflictPair.value];

  diffDisplay.value = left.binary || right.binary || left.tooBig || right.tooBig ? null : {
    path: conflict.path,
    oldContent: left.content,
    newContent: right.content,
  };
}

/**
 * Переходит только между найденными маркерами рабочей копии конфликта.
 * Показ исходной версии не считается автоматическим разрешением или stage.
 */
function navigateConflict(direction: -1 | 1) {
  if (!conflictLines.value.length) {
    return;
  }

  conflictIndex.value = Math.max(0, Math.min(
    conflictLines.value.length - 1,
    conflictIndex.value + direction,
  ));
  showConflictPair('work');
  void nextTick(() => diffView.value?.reveal('new', conflictLines.value[conflictIndex.value]!));
}

async function askConflict() {
  const conflict = conflictData.value;

  if (!conflict) {
    return;
  }

  await createReviewDraft(`${treePath.value}/${conflict.path}\n${JSON.stringify(conflict, null, 2)}`);
}

let gitActionId = 0;
let fileLoadingRequestId = 0;
let gitLoadingRequestId = 0;
let initialGitLoad: Promise<void> | null = null;
const dirRequestIds = new Map<string, number>();

// Растровые картинки показываются предпросмотром вместо пустого Monaco: сырые байты
// отдаёт `/api/code/:project/raw`. Набор обязан совпадать с RAW_IMAGE_TYPES сервера
// (сторож — tests/server/code-raw.test.js); SVG исключён намеренно, как у документов.
const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|bmp|ico)$/i;
const isImagePath = (rel: string) => IMAGE_EXT.test(String(rel || ''));
const imageSrc = computed(() => (fileSel.value && isImagePath(fileSel.value) && context.value
  ? codeApi.rawUrl(captureContext(), fileSel.value)
  : ''));
const imageError = ref('');
// Бинарность у картинки — норма, а не диагноз: пометку «бинарный» показываем только
// тем файлам, которые действительно нечем показать.
const showsImage = computed(() => !!imageSrc.value && !imageError.value);

const contextStorageKey = (id: string) => `grigdesk-code-context:${id}`;
const captureContext = (): ContextSnapshot => ({
  generation: contextGeneration,
  project: project.value,
  repoKey: repoKey.value,
  treePath: treePath.value,
});
const contextIsCurrent = (snapshot: ContextSnapshot) => snapshot.generation === contextGeneration
  && snapshot.project === project.value
  && snapshot.repoKey === repoKey.value
  && snapshot.treePath === treePath.value;
const projectIsCurrent = (generation: number, id: string, requestId: number) => (
  generation === contextGeneration
  && id === project.value
  && requestId === reposRequestId
);
const activationIsCurrent = (id: number | null) => id == null || id === activationId;

const quickOpenActive = ref(false);
const quickQuery = ref('');
const quickFiles = ref<string[]>([]);
const quickIndex = ref(0);
const quickLoading = ref(false);
const quickError = ref('');
const quickResultsHost = ref<HTMLElement | null>(null);
let quickRequestId = 0;
let quickTimer: ReturnType<typeof setTimeout> | null = null;
const canQuickOpen = computed(() => props.active && tab.value === 'files'
  && !fileHistoryActive.value && !!context.value && !contextLoading.value);

/**
 * Новый ввод или закрытие немедленно отзывают право старого ответа менять диалог.
 * Таймер, результат, ошибка и индикатор всегда принадлежат одному поколению.
 */
function invalidateQuickOpen() {
  quickRequestId += 1;

  if (quickTimer !== null) {
    clearTimeout(quickTimer);
    quickTimer = null;
  }

  quickFiles.value = [];
  quickIndex.value = 0;
  quickLoading.value = false;
  quickError.value = '';

  return quickRequestId;
}

/**
 * Смена контекста и unmount используют тот же сброс, что закрытие общего диалога.
 * Строка очищается после закрытия, поэтому watcher не создаёт нового запроса.
 */
function resetQuickOpen() {
  quickOpenActive.value = false;
  invalidateQuickOpen();
  quickQuery.value = '';
}

/**
 * Управляет только состоянием палитры; фокусом и Escape владеет UiDialog.
 * Открытие запрещено, пока контекст не готов или панель скрыта.
 */
function setQuickOpen(open: boolean) {
  if (!open) {
    resetQuickOpen();

    return;
  }
  if (!canQuickOpen.value) {
    return;
  }

  resetQuickOpen();
  quickOpenActive.value = true;
}

/**
 * Одинаковая проверка владельца применяется к успеху, ошибке и finally.
 * Даже ответ между клавишей и debounce уже не относится к новой строке.
 */
function quickOwnerIsCurrent(query: string, snapshot: ContextSnapshot, own: number) {
  return quickOpenActive.value && canQuickOpen.value && own === quickRequestId
    && quickQuery.value.trim() === query && contextIsCurrent(snapshot);
}

/**
 * Выполняет один уже запланированный запрос и принимает только его актуальный ответ.
 * Ошибка остаётся отдельным состоянием с возможностью повторить тот же запрос.
 */
async function executeQuickOpen(query: string, snapshot: ContextSnapshot, own: number) {
  if (!quickOwnerIsCurrent(query, snapshot, own)) {
    return;
  }

  try {
    const result = await codeApi.quickOpen(snapshot, query);

    if (quickOwnerIsCurrent(query, snapshot, own)) {
      quickFiles.value = result.files;
      quickIndex.value = 0;
    }
  } catch (failure) {
    if (quickOwnerIsCurrent(query, snapshot, own)) {
      quickError.value = codeErrorMessage(failure);
    }
  } finally {
    if (quickOwnerIsCurrent(query, snapshot, own)) {
      quickLoading.value = false;
    }
  }
}

/**
 * Снимок строки и контекста закрепляется до таймера, после синхронной инвалидации.
 * Пустой ввод не ходит в сеть и никогда не оставляет старый доступный результат.
 */
function scheduleQuickOpen() {
  const own = invalidateQuickOpen();
  const query = quickQuery.value.trim();

  if (!quickOpenActive.value || !canQuickOpen.value || !query) {
    return;
  }

  const snapshot = captureContext();

  quickLoading.value = true;
  quickTimer = setTimeout(() => {
    quickTimer = null;
    void executeQuickOpen(query, snapshot, own);
  }, 150);
}

/**
 * Клик и Enter используют один выбранный путь из актуального списка.
 * Закрытие инвалидирует запрос до начала обычного файлового чтения.
 */
function pickQuickFile(index: number) {
  const rel = quickFiles.value[index];

  if (!rel || quickLoading.value || !quickOpenActive.value || !canQuickOpen.value) {
    return;
  }

  resetQuickOpen();
  void openFile(rel);
}

/**
 * Стрелки и Enter принадлежат списку, Escape оставлен общему стеку слоёв UiDialog.
 * Нажатие при пустом или загружаемом результате не открывает прежний путь.
 */
function onQuickKeydown(event: KeyboardEvent) {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();

    const count = quickFiles.value.length;
    const delta = event.key === 'ArrowDown' ? 1 : -1;

    quickIndex.value = count ? (quickIndex.value + delta + count) % count : 0;

    return;
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    pickQuickFile(quickIndex.value);
  }
}

/**
 * Хоткей файлов обрабатывается перед прежними клавишами diff без перехвата полей.
 * Кнопка шапки остаётся альтернативой для touch и скрытого навигатора.
 */
function onCodeKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;
  const inField = !!target?.closest(
    'input, textarea, select, [contenteditable="true"], [role="dialog"]',
  );

  if (quickOpenActive.value) {
    return;
  }
  if (canQuickOpen.value && !inField && (event.ctrlKey || event.metaKey)
    && event.key.toLowerCase() === 'p') {
    event.preventDefault();
    setQuickOpen(true);

    return;
  }

  onDiffKeydown(event);
}

watch(quickQuery, scheduleQuickOpen, { flush: 'sync' });
watch(canQuickOpen, (available) => {
  if (!available) {
    resetQuickOpen();
  }
}, { flush: 'sync' });
watch(quickIndex, async () => {
  await nextTick();

  quickResultsHost.value?.querySelectorAll<HTMLElement>('[data-action="quick-open-item"]')
    [quickIndex.value]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
});


// Ширина рейки разделов слева: одна цифра и для сетки (через CSS-переменную), и для
// перевода координаты указателя в ширину навигатора.
const RAIL_WIDTH = 44;
const NAVIGATOR_MIN_WIDTH = 220;
const NAVIGATOR_MAX_WIDTH = 420;
const NAVIGATOR_DEFAULT_WIDTH = 320;
const navigatorMaxWidth = ref(NAVIGATOR_MAX_WIDTH);
const codePanelHeight = ref(Number.POSITIVE_INFINITY);
/**
 * Ограничивает сохранённую ширину текущим размером панели.
 * Повреждённое значение storage возвращает стандартные 320 пикселей.
 */
const clampNavigatorWidth = (value: string | number | null, max = navigatorMaxWidth.value) => {
  const parsed = value === null || value === '' ? NaN : Number(value);

  return Math.min(
    Math.max(NAVIGATOR_MIN_WIDTH, max),
    Math.max(NAVIGATOR_MIN_WIDTH, Number.isFinite(parsed) ? parsed : NAVIGATOR_DEFAULT_WIDTH),
  );
};

/**
 * Читает пользовательскую ширину навигатора из локального состояния устройства.
 * Недоступный storage не имеет права сломать открытие самой панели.
 */
function readNavigatorWidth() {
  try {
    return localStorage.getItem('grigdesk-code-dock-nav-width');
  } catch {
    return null;
  }
}

/**
 * Запоминает только уже ограниченную и округлённую ширину навигатора.
 * Ошибка записи оставляет рабочей текущую раскладку до закрытия страницы.
 */
function storeNavigatorWidth() {
  try {
    localStorage.setItem('grigdesk-code-dock-nav-width', String(Math.round(navigatorWidth.value)));
  } catch {
    // Недоступный storage не должен ломать сам разделитель.
  }
}
// Храним желаемую ширину отдельно от текущего viewport-clamp. При временном
// сужении дока дерево ужимается, а после разворачивания возвращается к выбору
// человека, если он сам не двигал разделитель в узком состоянии.
const navigatorPreferredWidth = ref(clampNavigatorWidth(
  readNavigatorWidth(),
  NAVIGATOR_MAX_WIDTH,
));
const navigatorWidth = computed(() => clampNavigatorWidth(navigatorPreferredWidth.value));
const navigatorCollapsed = ref(false);
const navigatorToggleLabel = computed(() => (
  navigatorCollapsed.value ? t('core.codePokazatNavigator') : t('core.codeSkrytNavigator')
));
const compactStyle = computed(() => ({
  '--code-rail-width': `${RAIL_WIDTH}px`,
  '--code-nav-width': `${navigatorWidth.value}px`,
}));
const layoutClasses = computed(() => ({
  compact: props.compact,
  'navigator-collapsed': navigatorCollapsed.value && !codePanelNarrow.value,
  'code-narrow': codePanelNarrow.value,
  'narrow-navigator': codePanelNarrow.value && narrowPane.value === 'navigator',
  'narrow-editor': codePanelNarrow.value && narrowPane.value === 'editor',
}));
let navigatorPointer: number | null = null;
let navigatorObserver: ResizeObserver | null = null;
let editorObserver: ResizeObserver | null = null;

/**
 * Пересчитывает допустимую ширину дерева после изменения размера панели.
 * Редактор сохраняет большую часть пространства, а желаемая ширина не теряется.
 */
function measureNavigatorWidth() {
  const rect = layHost.value?.getBoundingClientRect?.();
  const width = rect?.width;

  if (rect?.height && rect.height > 0) {
    codePanelHeight.value = rect.height;
  }

  if (width === undefined || width <= 0) {
    return;
  }

  const widthChanged = codePanelWidth.value !== width;

  codePanelWidth.value = width;

  const nextMax = Math.min(
    NAVIGATOR_MAX_WIDTH,
    Math.max(NAVIGATOR_MIN_WIDTH, Math.floor(width * 0.42)),
  );

  if (nextMax !== navigatorMaxWidth.value) {
    navigatorMaxWidth.value = nextMax;
  }

  if (widthChanged) {
    nextTick(layoutEditors);
  }
}

/**
 * Переводит координату указателя в ширину дерева относительно панели.
 * Ширина рейки вычитается до ограничения размера и перераскладки редакторов.
 */
function updateNavigatorWidth(clientX: number) {
  const rect = layHost.value?.getBoundingClientRect?.();

  if (!rect?.width) {
    return;
  }

  navigatorPreferredWidth.value = clampNavigatorWidth(clientX - rect.left - RAIL_WIDTH);
  layoutEditors();
}

/**
 * Захватывает основной указатель на время перетаскивания разделителя.
 * Соседние указатели не должны завершать или менять активное движение.
 */
function startNavigatorResize(event: PointerEvent) {
  if (event.button !== undefined && event.button !== 0) {
    return;
  }

  navigatorPointer = event.pointerId;

  if (event.currentTarget instanceof Element) {
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  updateNavigatorWidth(event.clientX);
}

function moveNavigatorResize(event: PointerEvent) {
  if (navigatorPointer !== event.pointerId) {
    return;
  }

  updateNavigatorWidth(event.clientX);
}

/**
 * Завершает только активное перетаскивание и освобождает захват.
 * Предпочтение сохраняется после окончания движения, без записи на каждом кадре.
 */
function finishNavigatorResize(event: PointerEvent) {
  if (navigatorPointer !== event.pointerId) {
    return;
  }

  navigatorPointer = null;

  if (event.currentTarget instanceof Element) {
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }

  storeNavigatorWidth();
}

/**
 * Даёт разделителю те же ограничения ширины при управлении с клавиатуры.
 * Shift увеличивает шаг, а Home и End выбирают края допустимого диапазона.
 */
function navigatorResizeKey(event: KeyboardEvent) {
  const step = event.shiftKey ? 64 : 16;

  if (event.key === 'ArrowLeft') {
    navigatorPreferredWidth.value = clampNavigatorWidth(navigatorWidth.value - step);
  }
  else if (event.key === 'ArrowRight') {
    navigatorPreferredWidth.value = clampNavigatorWidth(navigatorWidth.value + step);
  }
  else if (event.key === 'Home') {
    navigatorPreferredWidth.value = NAVIGATOR_MIN_WIDTH;
  }
  else if (event.key === 'End') {
    navigatorPreferredWidth.value = navigatorMaxWidth.value;
  }
  else {
    return;
  }

  event.preventDefault();
  storeNavigatorWidth();
  nextTick(layoutEditors);
}

function layoutEditors() {
  fileEditor?.layout?.();
  diffView.value?.layout();
}

function showNarrowNavigator() {
  narrowPane.value = 'navigator';
  nextTick(layoutEditors);
}

function showNarrowEditor() {
  narrowPane.value = 'editor';
  nextTick(layoutEditors);
}

watch(layHost, (host) => {
  navigatorObserver?.disconnect?.();
  navigatorObserver = null;

  if (!host) {
    return;
  }
  if (typeof ResizeObserver !== 'undefined') {
    navigatorObserver = new ResizeObserver(measureNavigatorWidth);
    navigatorObserver.observe(host);
  }

  nextTick(measureNavigatorWidth);
}, { flush: 'post' });

watch(editorHost, (host) => {
  editorObserver?.disconnect?.();
  editorObserver = null;

  if (!host) {
    return;
  }

  const measure = () => {
    const width = host.getBoundingClientRect?.().width;

    if (width && width > 0 && editorWidth.value !== width) {
      editorWidth.value = width;
      nextTick(layoutEditors);
    }
  };

  if (typeof ResizeObserver !== 'undefined') {
    editorObserver = new ResizeObserver(measure);
    editorObserver.observe(host);
  }

  nextTick(measure);
}, { flush: 'post' });

watch(navigatorCollapsed, async () => {
  await nextTick();
  layoutEditors();
});
watch(narrowPane, async () => {
  await nextTick();
  layoutEditors();
});

function focusPanel() {
  panelHeader.value?.focus?.();
}

defineExpose({
  focus: focusPanel,
  exportState,
  importState,
});

/**
 * Экспортирует только выбор и черновик после завершения уже принятой команды.
 * Незавершённая мутация остаётся у прежнего владельца и блокирует перенос.
 */
async function exportState(): Promise<ToolWindowState> {
  if (gitBusy.value || askAgentBusy.value) {
    throw new Error(toolWindowText('toolCodeBusy'));
  }

  while (loading.value || contextLoading.value || fileLoading.value || processingIntents
    || (tab.value === 'git' && initialGitLoad)) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  const commitHistory = exportCommitSelectionHistory();

  return {
    project: project.value,
    repo: repoKey.value,
    root: treePath.value,
    tab: tab.value,
    gitPane: gitPane.value,
    file: fileSel.value,
    gitRef: gitSel.value,
    line: fileEditor?.getPosition?.()?.lineNumber || 1,
    commitSel: [...commitSel.value],
    ...(commitHistory ? { commitHistory } : {}),

    branchMode: branchMode.value,
    commitsWithWork: commitsWithWork.value,
    commitMessage: commitMessage.value,
    amendCommit: amendCommit.value,
    commitComposerOpen: commitComposerOpen.value,
    commitComposerTouched: commitComposerTouched.value,
  };
}

/**
 * Восстанавливает точную рабочую копию до файла, а черновик после сбросов выбора.
 * Скрытая панель загружает каталог до импорта, не ожидая показа после подтверждения возврата.
 * Исчезнувший путь показывает прежнюю ошибку и не открывает одноимённый файл другой копии.
 */
async function importState(value: ToolWindowState): Promise<void> {
  const state = parseToolWindowState('code', value);

  if (!state) {
    throw new Error(toolWindowText('toolCodeStateInvalid'));
  }

  if (!initialized && !props.active) {
    await activate();
  }

  while (loading.value || contextLoading.value || fileLoading.value || processingIntents) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  // После перезагрузки main снимок принятого окна может отсутствовать.
  // Пустой снимок оставляет обычный выбор панели, не адресует рабочую копию undefined.
  if (Object.keys(state).length === 0) {
    return;
  }

  if (typeof state.project === 'string' && project.value !== state.project) {
    await openNamedProject(state.project);
  }

  const target = contexts.value.find((item) => item.repoKey === state.repo && item.treePath === state.root);

  if (!target) {
    error.value = t('core.codeRabochayaKopiyaRootNedostupna', { root: String(state.root) });

    return;
  }

  if (contextId.value !== target.id) {
    await setContext(target.id);
  }

  if (state.tab === 'files' && typeof state.file === 'string' && state.file) {
    await openIntentFile({
      type: 'open-file',
      project: String(state.project),
      repo: String(state.repo),
      root: String(state.root),
      path: state.file,
      line: Number(state.line) || 1,
    });
  } else if (state.tab === 'git') {
    const snapshot = captureContext();

    await initialGitLoad;

    if (!contextIsCurrent(snapshot)) {
      return;
    }
    if (!restoreCommitSelection(state, snapshot)) {
      return;
    }

    branchMode.value = state.branchMode === true;
    commitsWithWork.value = state.commitsWithWork !== false;
    gitPane.value = ['changes', 'commits', 'branches'].includes(String(state.gitPane))
      ? state.gitPane as GitPane : 'changes';
    await setTab('git');

    if (!contextIsCurrent(snapshot)) {
      return;
    }
    if (typeof state.gitRef === 'string' && gitEntries.value.has(state.gitRef)) {
      await selectGit(state.gitRef);
    }
  }


  commitMessage.value = typeof state.commitMessage === 'string' ? state.commitMessage : '';
  amendCommit.value = state.amendCommit === true;
  commitComposerOpen.value = state.commitComposerOpen === true;
  commitComposerTouched.value = state.commitComposerTouched === true;
}

/**
 * Переключатель принимает только пункт рабочего каталога.
 * Точные ссылки открывают паспорт вне списка отдельным действием.
 */
function selectProject(id: string) {
  const target = projects.value.find((item) => item.id === id);

  if (target) {
    return setProject(target);
  }
}

function selectContext(event: Event) {
  if (event.target instanceof HTMLSelectElement) {
    return setContext(event.target.value);
  }
}

// Переходы — явными обработчиками, без каскадов watch: порядок загрузки детерминирован.
/**
 * Смена проекта начинает новое поколение запросов и сохраняет выбор человека.
 * Ответы предыдущего проекта не могут вернуть его рабочую копию или состояние.
 */
async function setProject(target: CodeProjectTarget, { activation = null }: ActivationOptions = {}) {
  if (!activationIsCurrent(activation)) {
    return;
  }

  const generation = ++contextGeneration;
  const requestId = ++reposRequestId;
  const id = target.id;

  openedProject.value = target;
  project.value = id;
  localStorage.setItem('grigdesk-project', id); // общий выбор проекта с «Маршрутами» и «Проектами»
  repos.value = [];
  repoKey.value = '';
  treePath.value = '';
  contextId.value = '';
  resetState();
  contextLoading.value = true;

  if (!projectHasRepos.value) {
    if (projectIsCurrent(generation, id, requestId)) {
      contextLoading.value = false;
    }

    return;
  }

  let loadedRepos;

  try {
    loadedRepos = await codeApi.repos(id);
  } catch (e) {
    if (activationIsCurrent(activation) && projectIsCurrent(generation, id, requestId)) {
      error.value = codeErrorMessage(e);
      contextLoading.value = false;
    }

    return;
  }

  if (!activationIsCurrent(activation) || !projectIsCurrent(generation, id, requestId)) {
    return;
  }

  repos.value = loadedRepos;

  const picked = pickCodeContext(contexts.value, localStorage.getItem(contextStorageKey(id)));

  if (!picked) {
    contextLoading.value = false;

    return;
  }

  await setContext(picked.id, { activation });
}

/**
 * Открывает рабочую копию по точному id и сбрасывает принадлежащие прежней модели.
 * Корневой каталог сразу открывает «Файлы», а Git-метки приходят отдельным ответом.
 */
async function setContext(id: string, { activation = null }: ActivationOptions = {}) {
  if (!activationIsCurrent(activation)) {
    return;
  }

  const selected = contextById.value.get(id);

  if (!selected) {
    return;
  }

  const generation = ++contextGeneration;

  contextId.value = selected.id;
  repoKey.value = selected.repoKey;
  treePath.value = selected.treePath;
  resetState();
  contextLoading.value = true;
  localStorage.setItem(contextStorageKey(project.value), encodeStoredCodeContext(selected));

  const snapshot = captureContext();

  openTabs.value = readOpenTabs(snapshot);

  const rootLoaded = await loadDir('', snapshot, { activation });

  if (!activationIsCurrent(activation) || generation !== contextGeneration || !contextIsCurrent(snapshot)) {
    return;
  }

  contextLoading.value = false;

  if (rootLoaded) {
    // Снимок относится к копии и переживает скрытие той же панели. Смена копии
    // инвалидирует запрос через contextGeneration; размонтирование — через gitRequestId.
    const pending = loadGit(snapshot);

    initialGitLoad = pending;
    void pending.finally(() => {
      if (initialGitLoad === pending) {
        initialGitLoad = null;
      }
    });

    if (tab.value === 'git') {
      await pending;
    }
  }
}

/**
 * Очищает данные и модели прежней рабочей копии вместе с индикаторами загрузки.
 * Смена идентификаторов запросов лишает поздние ответы права менять новую панель.
 */
function resetState() {
  resetDiffSummaries();
  resetCommitSearchContext();
  openTabs.value = [];
  pendingTreeReveal = null;
  runningTreeReveal = null;

  resetQuickOpen();
  gitSelection.value = new Set();
  gitSelectionAnchor.value = '';
  includeHiddenSelection.value = false;
  menuKey.value = '';
  menuReturnTarget = null;
  gitActionResult.value = '';
  draftEditing.value = false;
  reviewError.value = '';
  conflictData.value = null;
  conflictError.value = '';
  dirs.value = new Map();
  openDirs.value = new Set();
  fileSel.value = '';
  fileData.value = null;
  imageError.value = '';
  git.value = null;
  gitSel.value = '';
  diffContent.value = new Map();
  diffLoading.value = false;
  diffError.value = '';
  patchContent.value = new Map();
  patchReviewKey.value = '';
  patchReviewGroupId.value = null;
  patchLoading.value = false;
  patchError.value = '';
  commitsDiff.value = null;
  commitsLoading.value = false;
  commitsError.value = '';
  branchMode.value = false;
  commitSel.value = new Set();
  commitAnchor.value = '';
  commitsLoadedSelection.value = null;
  commitMessage.value = '';
  amendCommit.value = false;
  amendHeadMessage.value = '';
  commitComposerOpen.value = false;
  commitComposerTouched.value = false;
  gitBusy.value = '';
  gitOpenDirs.value = new Set();
  gitKnownDirs.value = new Set();
  gitDirsReady.value = false;
  fileLoading.value = false;
  gitLoading.value = false;
  initialGitLoad = null;
  fileLoadingRequestId = 0;
  gitLoadingRequestId = 0;
  fileRequestId += 1;
  gitRequestId += 1;
  diffRequestId += 1;
  commitsRequestId += 1;
  patchRequestId += 1;
  fileHistoryRequestId += 1;
  resetBlameView();
  resetSearch();
  fileHistoryOrigin.value = null;
  fileHistoryPath.value = '';
  fileHistoryEntries.value = [];
  fileHistorySelected.value = '';
  fileHistoryDiff.value = null;
  fileHistoryLoading.value = false;
  fileHistoryError.value = '';
  fileHistoryDiffLoading.value = false;
  fileHistoryDiffError.value = '';
  commitsLoadedKey = '';
  gitActionId += 1;
  dirRequestIds.clear();
  clearFileModel();
  clearDiffModels();
  error.value = '';
  narrowPane.value = 'navigator';
}

/**
 * Переключает вид без второго Git-снимка: вкладка файлов уже держит метаданные для
 * меток, а при входе в Git остаётся только подгрузить содержимое выбранного diff.
 */
async function setMainTab(next: CodeMainTab) {
  showNarrowNavigator();

  if (next === 'files') {
    await setTab('files');
  } else {
    gitPane.value = next;
    await setTab('git');
  }

  // Явный выбор вкладки всегда раскрывает её навигатор; состояние внутри не сбрасывается.
  navigatorCollapsed.value = false;
  await nextTick();
  layoutEditors();
}

/**
 * Переключает внутренний файловый/Git-режим и восстанавливает его текущую модель.
 * Публичные три вкладки обязаны приходить сюда через setMainTab.
 */
async function setTab(t: CodeTab) {
  if (fileHistoryActive.value) {
    await closeFileHistory(false);
  }

  tab.value = t;

  if (!treePath.value || contextLoading.value) {
    return;
  }
  if (initialGitLoad) {
    if (t === 'git') {
      await initialGitLoad;
    }

    return;
  }
  if (t === 'files') {
    if (!git.value) {
      await loadGit(captureContext(), { metadataOnly: true });
    }

    return;
  }
  if (!git.value) {
    await loadGit(captureContext());

    return;
  }

  await nextTick();

  if (branchMode.value) {
    await loadBranchDiff(captureContext());
  } else if (commitSel.value.size) {
    await syncCommitsDiff(captureContext());
  } else {
    await ensureDiffContent();
  }
}

/**
 * Читает свёрнутые группы из localStorage; повреждённое значение — как пустое, чтобы
 * панель не осталась без дерева из-за чужой записи.
 */
function readCollapsedGroups(): Set<GitGroupId> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem('grigdesk-code-collapsed-groups') || '[]');
    const ids = Array.isArray(parsed) ? parsed : [];

    const known = new Set<string>(['staged', 'work', 'commits']);

    return new Set(ids.filter((id): id is GitGroupId => typeof id === 'string' && known.has(id)));
  } catch {
    return new Set();
  }
}

/**
 * Сворачивает или разворачивает группу и сразу запоминает состояние на устройстве.
 * Новый Set нужен реактивности: мутация прежнего Vue не заметит.
 */
function toggleGroupCollapsed(id: GitGroupId) {
  const next = new Set(collapsedGroups.value);

  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }

  collapsedGroups.value = next;
  localStorage.setItem('grigdesk-code-collapsed-groups', JSON.stringify([...next]));
}

function setGitView(view: 'list' | 'tree') {
  gitView.value = normalizeGitView(view);
  localStorage.setItem('grigdesk-code-git-view', gitView.value);
}

/** Выбирает расположение напрямую: popover не должен зависеть от прежнего toggle-состояния. */
function setDiffLayout(value: boolean) {
  if (!oneSidedDiff.value) {
    side.value = value;
  }
}

function toggleDiffWrap() {
  diffWrap.value = !diffWrap.value;
  localStorage.setItem('grigdesk-diff-wrap', diffWrap.value ? '1' : '0');
}

/**
 * Старый переключатель остаётся совместимым с сохранёнными настройками устройства.
 * Новая модель получает тот же режим сравнения без нормализации исходных строк.
 */
function toggleDiffWhitespace() {
  ignoreTrimWhitespace.value = !ignoreTrimWhitespace.value;
  diffPreferences.value = {
    ...diffPreferences.value,
    whitespace: ignoreTrimWhitespace.value ? 'trim' : 'all',
  };
  storeDiffPreferences(diffPreferences.value);
  localStorage.setItem('grigdesk-diff-ws', ignoreTrimWhitespace.value ? '1' : '0');
}

/** Учитывает только текстовую модель, которую Monaco действительно показывает. */
function fileSupportsBlame(relPath: string, data: CodeFileResponse | null): boolean {
  return Boolean(relPath && data && !data.binary && !data.tooBig && !isImagePath(relPath));
}

/** Убирает подписи с модели, сохраняя принятый ответ для возврата из истории. */
function removeBlameDecorations() {
  blameDecorations?.clear();
}

/**
 * Инвалидирует запрос и содержимое blame. Сам пользовательский режим сохраняется:
 * в новой рабочей копии или файле он должен запуститься заново автоматически.
 */
function resetBlameView() {
  blameRequestId += 1;
  blameLines.value = [];
  blamePath.value = '';
  blameLoading.value = false;
  blameError.value = '';
  removeBlameDecorations();
}

/**
 * Собирает короткую подпись строки. Нулевой hash никогда не маскируется коммитом.
 * Пустые метаданные получают нейтральные подписи и не ломают ширину декорации.
 */
function blameLineLabel(line: CodeBlameLine): string {
  if (!line.hash) {
    return t('core.codeNotCommittedLine');
  }

  const author = line.author || t('core.codeNeizvestnyyAvtor');
  const when = line.when || t('core.codeDavno');

  return `  ${line.hash.slice(0, 7)} · ${author} · ${when}`;
}

/**
 * Применяет один принятый ответ к текущей текстовой модели Monaco.
 * Коллекция переиспользуется, чтобы редактор не накапливал владельцев декораций.
 */
function applyBlameDecorations() {
  if (!fileEditor || !blameEnabled.value || blamePath.value !== fileSel.value) {
    removeBlameDecorations();

    return;
  }

  const decorations: monaco.editor.IModelDeltaDecoration[] = blameLines.value.map((line) => ({
    range: {
      startLineNumber: line.line,
      startColumn: 1,
      endLineNumber: line.line,
      endColumn: 1,
    },
    options: {
      isWholeLine: true,
      after: {
        content: blameLineLabel(line),
        inlineClassName: 'code-blame-after',
        inlineClassNameAffectsLetterSpacing: true,
      },
      hoverMessage: { value: line.sourcePath === null
        ? t('core.codeBlameSourceUnavailable')
        : line.subject || t('core.codeBezTemy') },
    },
  }));

  if (blameDecorations) {
    blameDecorations.set(decorations);
  } else {
    blameDecorations = fileEditor.createDecorationsCollection(decorations);
  }
}

/**
 * Загружает blame только для принятого снимка и пути. Request id не даёт позднему
 * ответу прежнего файла нарисовать подписи поверх новой модели.
 */
async function loadBlame(snapshot: ContextSnapshot, relPath: string) {
  if (!blameEnabled.value || !fileSupportsBlame(relPath, fileData.value)) {
    resetBlameView();

    return;
  }

  const own = ++blameRequestId;

  blameLoading.value = true;
  blameError.value = '';
  removeBlameDecorations();

  try {
    const response = await codeApi.blame(snapshot, relPath, {
      refactorAware: blameAccuracy.value,
    });

    if (!contextIsCurrent(snapshot) || own !== blameRequestId
      || !blameEnabled.value || fileSel.value !== relPath) {
      return;
    }

    blameLines.value = response.lines;
    blamePath.value = relPath;
    applyBlameDecorations();
  } catch (blameLoadError) {
    if (contextIsCurrent(snapshot) && own === blameRequestId && fileSel.value === relPath) {
      blameLines.value = [];
      blamePath.value = '';
      blameError.value = codeErrorMessage(blameLoadError, t('core.codeNeUdalosPoschitatBlame'));
    }
  } finally {
    if (contextIsCurrent(snapshot) && own === blameRequestId) {
      blameLoading.value = false;
    }
  }
}

/**
 * Сохраняет режим между открытиями и немедленно обновляет текущую модель.
 * При выключении летящий запрос инвалидируется общим request id.
 */
function toggleBlame() {
  if (!canUseBlame.value) {
    return;
  }

  blameEnabled.value = !blameEnabled.value;
  localStorage.setItem('grigdesk-code-blame', blameEnabled.value ? '1' : '0');

  if (blameEnabled.value) {
    void loadBlame(captureContext(), fileSel.value);
  } else {
    resetBlameView();
  }
}

/**
 * Подпись ведёт сразу в diff породившего её коммита, без дополнительного file-log.
 * Для незакоммиченной строки перехода нет.
 */
async function openBlameCommit(line: CodeBlameLine) {
  const relPath = blamePath.value;

  if (!line.hash || !relPath || fileHistoryActive.value) {
    return;
  }

  if (line.sourcePath === null) {
    blameError.value = t('core.codeBlameSourceUnavailable');

    return;
  }

  const sourcePath = line.sourcePath === undefined ? relPath : line.sourcePath;

  blameError.value = '';

  const entry: CodeFileLogEntry = {
    hash: line.hash,
    base: line.base,
    subject: line.subject,
    when: line.when,
    path: sourcePath,
  };

  fileHistoryOrigin.value = {
    tab: 'files',
    gitPane: gitPane.value,
    file: fileSel.value,
    gitRef: '',
  };
  fileHistoryPath.value = relPath;
  fileHistoryEntries.value = [entry];
  fileHistorySelected.value = '';
  fileHistoryDiff.value = null;
  fileHistoryError.value = '';
  fileHistoryDiffError.value = '';
  removeBlameDecorations();
  await openFileHistoryEntry(entry);
}

/** Подключает один делегированный обработчик клика к переиспользуемому редактору. */
function installBlameClick() {
  if (!fileEditor || blameMouseDisposable) {
    return;
  }

  blameMouseDisposable = fileEditor.onMouseDown((event) => {
    const element = event.target.element as (HTMLElement & {
      closest(selector: string): Element | null;
    }) | null;

    if (!element?.closest?.('.code-blame-after')) {
      return;
    }

    const lineNumber = event.target.position?.lineNumber || 0;
    const line = blameLines.value.find((item) => item.line === lineNumber);

    if (line) {
      void openBlameCommit(line);
    }
  });
}

/**
 * Возвращает короткую метку дерева для первой строки черновика.
 * Ветка не дублируется внутри метки: она явно идёт следом отдельным полем.
 */
function draftWorktreeLabel(selected: CodeContext | null): string {
  if (!selected || selected.main) {
    return t('core.routeOsnovnaya');
  }
  if (selected.task) {
    return t('core.codeZadachaTask', { task: selected.task });
  }

  return t('core.codeWorktreeTitle', { name: selected.name || t('core.codeBezImeni') });
}

/**
 * Снимает выбранные строки из уже проверенного ответа файла, а не читает DOM Monaco.
 * Частичное выделение одной строки всё равно даёт агенту целую строку с контекстом.
 */
function selectedFileLines() {
  const selection = fileEditor?.getSelection?.();

  if (!selection || (selection.startLineNumber === selection.endLineNumber
    && selection.startColumn === selection.endColumn)) {
    return {};
  }

  const from = Math.min(selection.startLineNumber, selection.endLineNumber);
  const to = Math.max(selection.startLineNumber, selection.endLineNumber);
  const snippet = (fileData.value?.content || '').replace(/\r\n?/gu, '\n')
    .split('\n')
    .slice(from - 1, to)
    .join('\n');

  return {
    lines: { from, to },
    snippet,
  };
}

/**
 * Открывает историю текущего файла поверх левой панели, не меняя выбранный файл.
 * Поздний ответ прежнего дерева отбрасывается общим generation и request id.
 */
async function openFileHistory() {
  if (!canShowFileHistory.value) {
    return;
  }

  const relPath = tab.value === 'files' ? fileSel.value : (gitFile.value?.path || '');

  if (!relPath) {
    return;
  }

  showNarrowNavigator();

  const snapshot = captureContext();
  const own = ++fileHistoryRequestId;

  fileHistoryOrigin.value = {
    tab: tab.value,
    gitPane: gitPane.value,
    file: fileSel.value,
    gitRef: gitSel.value,
  };
  fileHistoryPath.value = relPath;
  fileHistoryEntries.value = [];
  fileHistorySelected.value = '';
  fileHistoryDiff.value = null;
  fileHistoryError.value = '';
  fileHistoryDiffError.value = '';
  fileHistoryLoading.value = true;
  removeBlameDecorations();
  // Прежний диф снимается сразу: под оверлеем «Выбери коммит слева» оставалась линейка
  // обзора старого дифа, и экран выглядел как незагрузившийся, а не пустой.
  clearDiffModels();

  try {
    const response = await codeApi.fileLog(snapshot, relPath);

    if (!contextIsCurrent(snapshot) || own !== fileHistoryRequestId
      || fileHistoryPath.value !== relPath) {
      return;
    }

    fileHistoryEntries.value = response.entries;
  } catch (historyError) {
    if (contextIsCurrent(snapshot) && own === fileHistoryRequestId) {
      fileHistoryError.value = codeErrorMessage(historyError, t('core.codeNeUdalosProchitatIstoriyu'));
    }
  } finally {
    if (contextIsCurrent(snapshot) && own === fileHistoryRequestId) {
      fileHistoryLoading.value = false;
    }
  }
}

/**
 * Читает стороны пути именно в выбранном историческом коммите.
 * `entry.path` может быть старым именем после `--follow`, его нельзя заменять текущим.
 */
async function openFileHistoryEntry(entry: CodeFileLogEntry) {
  if (!fileHistoryActive.value) {
    return;
  }

  showNarrowEditor();

  const snapshot = captureContext();
  const own = ++fileHistoryRequestId;

  fileHistorySelected.value = entry.hash;
  fileHistoryDiff.value = null;
  fileHistoryDiffError.value = '';
  fileHistoryDiffLoading.value = true;
  clearDiffModels();

  try {
    const response = await codeApi.fileDiff(snapshot, {
      group: 'commits',
      path: entry.path,
      base: entry.base,
      to: entry.hash,
    });

    if (!contextIsCurrent(snapshot) || own !== fileHistoryRequestId
      || fileHistorySelected.value !== entry.hash) {
      return;
    }

    fileHistoryDiff.value = {
      ...response,
      add: 0,
      del: 0,
      group: 'commits',
    };
    await nextTick();

    if (contextIsCurrent(snapshot) && own === fileHistoryRequestId) {
      showDiff(fileHistoryDiff.value);
    }
  } catch (historyError) {
    if (contextIsCurrent(snapshot) && own === fileHistoryRequestId) {
      fileHistoryDiffError.value = codeErrorMessage(historyError, t('core.codeNeUdalosProchitatVersiyu'));
    }
  } finally {
    if (contextIsCurrent(snapshot) && own === fileHistoryRequestId) {
      fileHistoryDiffLoading.value = false;
    }
  }
}

/**
 * Закрывает историю и восстанавливает существующую модель исходного режима.
 * При явной смене вкладки restore отключается: новый режим сам выберет свою модель.
 */
async function closeFileHistory(restore = true) {
  const origin = fileHistoryOrigin.value;

  fileHistoryRequestId += 1;
  fileHistoryOrigin.value = null;
  fileHistoryPath.value = '';
  fileHistoryEntries.value = [];
  fileHistorySelected.value = '';
  fileHistoryDiff.value = null;
  fileHistoryLoading.value = false;
  fileHistoryError.value = '';
  fileHistoryDiffLoading.value = false;
  fileHistoryDiffError.value = '';
  clearDiffModels();

  if (!restore || !origin) {
    return;
  }

  gitPane.value = origin.gitPane;
  await nextTick();

  if (origin.tab === 'files') {
    if (fileData.value && fileSel.value === origin.file) {
      showFile(origin.file, fileData.value);
    }
  } else {
    gitSel.value = origin.gitRef;
    await ensureDiffContent();
  }
}

/**
 * Создаёт новый чат только с черновиком и переводит человека к композеру.
 * Для Git-группы патч одного файла повторно проверяет сервер через точный path.
 */
async function askAgentAboutCode() {
  if (askAgentBusy.value || !canAskAgent.value || !context.value) {
    return;
  }

  const snapshot = captureContext();
  const selectedContext = context.value;
  const entry = tab.value === 'git' ? shownEntry.value : null;
  const relPath = tab.value === 'files' ? fileSel.value : (entry?.file.path || '');

  if (!relPath) {
    return;
  }

  askAgentBusy.value = true;

  try {
    const root = treePath.value.replace(/\/+$/u, '');
    const position = fileEditor?.getPosition?.();
    const line = tab.value === 'files' ? Number(position?.lineNumber) || 1 : 0;
    let patch = '';

    if (entry) {
      const range = entry.group.id === 'commits' ? commitsDiff.value?.range : null;
      const response = await codeApi.patch(snapshot, {
        group: entry.group.id,
        path: entry.file.path,
        ...(range ? rangeQuery(range) : {}),
      });

      if (!contextIsCurrent(snapshot) || gitEntry.value?.file.path !== relPath) {
        return;
      }

      patch = response.patch;
    }

    const draft = askAgentDraft({
      label: draftWorktreeLabel(selectedContext),
      branch: git.value?.branch || selectedContext.branch,
      absPath: `${root}/${relPath}`,
      line,
      ...(tab.value === 'files' ? selectedFileLines() : {}),
      ...(patch ? { patch } : {}),
    });
    const taskId = selectedContext.task.replace(/\D/gu, '');

    const action = {
      ...(taskId ? { taskId } : {}),
      workdir: {
        kind: 'project' as const,
        projectId: project.value,
        repoKey: selectedContext.repoKey
      },
      title: t('core.codeKodAt1relpath', { at1relPath: relPath.split('/').at(-1) || relPath }),
      draft,
    };

    if (!sendCodeWindowAction(action)) {
      chatStore.newSession(action);
      await router.push('/chats');
    }
  } catch (askError) {
    error.value = codeErrorMessage(askError, t('core.codeNeUdalosSozdatChernovik'));
  } finally {
    askAgentBusy.value = false;
  }
}

/**
 * Копирует адрес обычного файла с текущей строкой Monaco. Git-diff адресуется файлом
 * целиком: строка на двух сторонах неоднозначна, поэтому остаётся равной нулю.
 */
async function copyCodeLink() {
  const path = tab.value === 'files' ? fileSel.value : (gitFile.value?.path || '');

  if (!path || !project.value || !repoKey.value || !treePath.value) {
    return;
  }

  const position = tab.value === 'files' ? fileEditor?.getPosition?.() : null;
  const target: CodeTarget = {
    project: project.value,
    repo: repoKey.value,
    root: treePath.value,
    path,
    line: Number(position?.lineNumber) || 0,
  };
  const href = codeLinkHref(target, globalThis.location?.origin || '');
  let copied = false;

  try {
    const writeText = globalThis.navigator?.clipboard?.writeText;

    if (typeof writeText === 'function') {
      await writeText.call(globalThis.navigator.clipboard, href);
      copied = true;
    }
  } catch {
    // HTTP вне localhost и политика браузера штатно закрывают Clipboard API.
  }

  if (!copied) {
    await promptDialog({
      title: t('core.codeSsylkaNaFayl'),
      multiline: false,
      text: t('core.codeBuferObmenaNedostupenSkopiruy'),
      value: href,
      okText: t('core.chatSettingsDone'),
    });

    return;
  }

  codeLinkCopied.value = true;

  if (codeLinkCopiedTimer) {
    clearTimeout(codeLinkCopiedTimer);
  }

  codeLinkCopiedTimer = setTimeout(() => {
    codeLinkCopied.value = false;
    codeLinkCopiedTimer = null;
  }, 2_000);
}

function toggleGitDir(ref: string) {
  const open = new Set(gitOpenDirs.value);

  if (open.has(ref)) {
    open.delete(ref);
  }
  else {
    open.add(ref);
  }

  gitOpenDirs.value = open;
}

function gitGroupActionKey(group: GitGroupId) {
  return `${group === 'staged' ? 'unstage' : 'stage'}:all`;
}

function gitFileActionKey(group: GitGroupId, path: string) {
  return `${group === 'staged' ? 'unstage' : 'stage'}:${path}`;
}

function gitDirActionKey(group: GitGroupId, dir: string) {
  return `${group === 'staged' ? 'unstage' : 'stage'}:dir:${dir}`;
}

/**
 * Подпись действия каталога называет и каталог, и число его файлов в группе: человек
 * должен понимать, сколько строк уедет одним нажатием.
 */
function gitDirActionLabel(group: GitGroup, dir: string) {
  const count = groupDirectoryFiles(group.files, dir).length;

  return group.id === 'staged'
    ? t('core.codeVernutKatalogDirIz', { dir: dir, fileCountLabelcount: fileCountLabel(count) })
    : t('core.codeDobavitKatalogDirV', { dir: dir, fileCountLabelcount: fileCountLabel(count) });
}

function gitGroupActionLabel(group: GitGroupId) {
  return group === 'staged'
    ? t('core.codeVernutVseIzmeneniyaIz')
    : t('core.codeDobavitVseIzmeneniyaV');
}

/**
 * Называет обычное перемещение между группами и отдельно объясняет stage конфликта.
 * У конфликтной строки плюс означает признание текущего содержимого разрешённым.
 */
function gitFileActionLabel(group: GitGroupId, file: CodeGitEntry) {
  if (file.status === 'U') {
    return t('core.codePometitRazreshennymPath', { path: file.path });
  }

  return group === 'staged'
    ? t('core.codeVernutPathIzIndeksa', { path: file.path })
    : t('core.codeDobavitPathVIndeks', { path: file.path });
}

function gitFileHint(file: CodeGitEntry) {
  return file.status === 'U' ? CONFLICT_HINT.value : file.path;
}

function discardableGitCount(group: GitGroup) {
  return group.files.filter((file) => file.status !== 'A' && file.status !== 'U').length;
}

function discardGitFileKey(file: CodeGitEntry) {
  return `${file.status === 'A' ? 'clean' : 'discard'}:${file.path}`;
}

function discardGitFileLabel(file: CodeGitEntry) {
  return file.status === 'A'
    ? t('core.codeUdalitPath', { path: file.path })
    : t('core.codeOtkatitIzmeneniyaPath', { path: file.path });
}

/**
 * Разрушительное действие фиксирует контекст до диалога и повторно сверяет его после.
 * Новый файл удаляется через clean, tracked-правка возвращается к индексу через restore.
 */
async function discardGitFile(group: GitGroup, file: CodeGitEntry) {
  if (group.id !== 'work' || file.status === 'U') {
    return null;
  }

  const snapshot = captureContext();
  const clean = file.status === 'A';
  const accepted = await confirmDialog(
    messageRef('core.codeCleanPathBezVozmozhnosti', {
  clean: clean ? t('core.taskDelete') : t('core.trackerRollback'),
  path: file.path,
}),
    {
      title: clean ? t('core.codeReviewMenuclean-file') : t('core.codeReviewActiondiscard'),
      okText: clean ? t('core.taskDelete') : t('core.trackerRollback'),
      danger: true,
    },
  );

  if (!accepted || !contextIsCurrent(snapshot)) {
    return null;
  }

  const action = clean ? 'clean' : 'discard';

  return performGitAction({
    execute: (current) => codeApi[action](current, { paths: [file.path] }),
    key: discardGitFileKey(file),
  });
}

/**
 * Групповой откат считает только tracked-пути: untracked-файлы требуют отдельного
 * подтверждения удаления и никогда не исчезают вслед за общей кнопкой restore.
 */
async function discardGitGroup(group: GitGroup) {
  const changed = discardableGitCount(group);

  if (group.id !== 'work' || !changed) {
    return null;
  }

  const snapshot = captureContext();
  const accepted = await confirmDialog(
    messageRef('core.codeOtkatitTrackedFaylyChanged', { changed }),
    {
      title: t('core.codeReviewActiondiscard'),
      okText: t('core.trackerRollback'),
      danger: true,
    },
  );

  if (!accepted || !contextIsCurrent(snapshot)) {
    return null;
  }

  return performGitAction({
    execute: (current) => codeApi.discard(current, {
      paths: group.files.filter((file) => file.status !== 'A' && file.status !== 'U')
        .map((file) => file.path),
    }),
    key: 'discard:all',
  });
}

/**
 * Общий тост принадлежит окну и переживает закрытие панели. Проект в заголовке
 * называет исходную операцию, даже когда человек уже выбрал другую рабочую копию.
 */
function notifyGitResult(snapshot: ContextSnapshot, body: string, failed = false) {
  showToast({
    id: `code-git-${crypto.randomUUID()}`,
    scope: 'code-git',
    title: t(failed ? 'core.codeGitErrorTitle' : 'core.codeGitSuccessTitle', {
      project: snapshot.project,
    }),
    body,
    tone: failed ? 'danger' : 'accent',
  });
}

/**
 * Выполняет команду до конца независимо от видимости панели и сообщает исход тостом.
 * Только актуальная операция вправе обновлять модели и черновики своей рабочей копии.
 */
async function performGitAction<Result>({
  execute,
  key,
  refreshGit = true,
  onSuccess,
  successMessage,
}: GitActionOptions<Result>): Promise<Result | null> {
  if (gitActionBusy.value || !treePath.value) {
    return null;
  }

  const snapshot = captureContext();
  const own = ++gitActionId;

  gitBusy.value = key;

  try {
    const result = await execute(snapshot);

    if (successMessage) {
      notifyGitResult(snapshot, successMessage(result));
    }

    if (!contextIsCurrent(snapshot) || own !== gitActionId) {
      return null;
    }

    onSuccess?.(result);

    if (refreshGit) {
      await loadGit(snapshot, { silent: true, metadataOnly: !props.active });
    }

    return result;
  } catch (actionError) {
    notifyGitResult(snapshot, codeErrorMessage(actionError), true);

    return null;
  } finally {
    if (contextIsCurrent(snapshot) && own === gitActionId) {
      gitBusy.value = '';
    }
  }
}

/**
 * Переносит целую изменяемую группу в индекс или обратно.
 * Группа выбранных коммитов остаётся только для чтения.
 */
function changeGitGroup(group: GitGroup) {
  if (group.id === 'commits') {
    return null;
  }

  return runScopedAction({
    action: group.id === 'staged' ? 'unstage' : 'stage',
    group: group.id,
    paths: group.files.map((file) => file.path),
  });
}

// Сервер принимает не больше стольких путей за одно действие (ACTION_PATHS_MAX).
const GIT_ACTION_PATHS_MAX = 500;

/**
 * Переносит все файлы каталога в индекс или обратно. Пути берутся из свежей группы,
 * поэтому сервер сверит каждый; каталог больше потолка уходит последовательными порциями.
 */
function changeGitDir(group: GitGroup, dir: string) {
  if (group.id === 'commits') {
    return null;
  }

  return runScopedAction({
    action: group.id === 'staged' ? 'unstage' : 'stage',
    group: group.id,
    paths: groupDirectoryFiles(group.files, dir),
  });
}

/**
 * Переносит одну проверенную строку изменяемой группы в индекс или обратно.
 * Сервер повторно сверяет путь со свежим снимком перед мутацией.
 */
function changeGitFile(group: GitGroup, file: CodeGitEntry) {
  if (!group.mutable) {
    return null;
  }

  const action = group.id === 'staged' ? 'unstage' : 'stage';

  return performGitAction({
    execute: (snapshot) => codeApi[action](snapshot, { paths: [file.path] }),
    key: gitFileActionKey(group.id, file.path),
  });
}

function generateCommitMessage() {
  if (!git.value?.staged?.length) {
    return null;
  }

  return performGitAction({
    execute: (snapshot) => codeApi.commitMessage(snapshot),
    key: 'generate',
    refreshGit: false,
    onSuccess: (result) => {
      commitMessage.value = result.title;
    },
    successMessage: (result) => t('core.codeGitTitleGenerated', { model: result.model }),
  });
}

/**
 * В многострочном поле Enter принадлежит тексту: им набирают тело сообщения.
 * Коммит вешается на Ctrl/Cmd+Enter — та же пара, что в Source Control VS Code;
 * пока поле было однострочным, ту же работу делал голый Enter.
 */
function commitOnShortcut(event: KeyboardEvent) {
  if (!event.ctrlKey && !event.metaKey) {
    return;
  }

  event.preventDefault();
  commitGitChanges();
}

function toggleCommitComposer() {
  commitComposerOpen.value = !commitComposerOpen.value;
  commitComposerTouched.value = true;
}

function leaveAmend() {
  amendCommit.value = false;
}

/**
 * Подставляет полное сообщение HEAD только при включении amend.
 * Уже введённый человеком и не совпадающий с прежним HEAD текст остаётся нетронутым.
 */
function changeAmend(event: Event) {
  const enabled = (event.target as HTMLInputElement | null)?.checked === true;

  if (!enabled) {
    return;
  }

  const previous = amendHeadMessage.value;
  const next = git.value?.headMessage || '';

  if (!commitMessage.value.trim() || commitMessage.value === previous) {
    commitMessage.value = next;
  }

  amendHeadMessage.value = next;
}

/**
 * Фиксирует режим до сетевого вызова: даже если переключатель изменится во время
 * запроса, сервер получит намерение именно того нажатия, которое запустило действие.
 */
function commitGitChanges() {
  const message = commitMessage.value.trim();

  if ((!amendCommit.value && !git.value?.staged?.length) || !message) {
    return null;
  }

  const amend = amendCommit.value;

  return performGitAction({
    execute: (snapshot) => codeApi.commit(snapshot, message, { amend }),
    key: 'commit',
    onSuccess: (result) => {
      commitMessage.value = '';
      amendCommit.value = false;
    },
    successMessage: (result) => t('core.codeGitCommitted', {
      hash: result.hash,
      subject: result.subject,
    }),
  });
}

function pushGitChanges() {
  if (git.value?.tracking?.detached) {
    return null;
  }

  return performGitAction({
    execute: (snapshot) => codeApi.push(snapshot),
    key: 'push',
    refreshGit: false,
    onSuccess: (result) => {
      // Ответ push свежее снимков, прочитанных при повторном открытии панели.
      // Старый GET не должен возвращать прежний ahead после успешной отправки.
      gitRequestId += 1;

      if (git.value) {
        git.value = { ...git.value, tracking: result.tracking };
      }
    },
    successMessage: (result) => t(result.published ? 'core.codeGitPublished' : 'core.codeGitPushed', {
      branch: result.branch,
    }),
  });
}

/**
 * Получение обновляет рабочие файлы и историю, поэтому перечитывает весь Git-снимок.
 * Сервер допускает только fast-forward и возвращает понятный отказ при расхождении.
 */
function pullGitChanges() {
  if (!git.value?.tracking?.upstream || git.value.tracking.detached) {
    return null;
  }

  return performGitAction({
    execute: (snapshot) => codeApi.pull(snapshot),
    key: 'pull',
    onSuccess: (result) => {
      gitRequestId += 1;

      if (git.value) {
        git.value = { ...git.value, tracking: result.tracking };
      }
    },
    successMessage: (result) => t(result.updated ? 'core.codeGitPulled' : 'core.codeGitUpToDate', {
      branch: result.branch,
    }),
  });
}

/**
 * Fetch не меняет рабочую ветку: сервер обновляет только refs выбранного remote,
 * а клиент подменяет tracking из ответа без второго чтения тяжёлого списка diff.
 */
function fetchGitRemote() {
  if (!fetchRemoteLabel.value) {
    return null;
  }

  return performGitAction({
    execute: (snapshot) => codeApi.fetch(snapshot),
    key: 'fetch',
    refreshGit: false,
    onSuccess: (result) => {
      gitRequestId += 1;

      if (git.value) {
        git.value = { ...git.value, tracking: result.tracking };
      }
    },
    successMessage: (result) => t('core.codeGitFetched', { remote: result.remote }),
  });
}

/**
 * Отмена HEAD всегда подтверждается после фиксации контекста рабочей копии.
 * После диалога ещё раз проверяется, что человек не успел перейти в другое дерево.
 */
async function undoGitCommit() {
  if (!undoAvailable.value) {
    return null;
  }

  const snapshot = captureContext();
  const accepted = await confirmDialog(
    messageRef('core.codeOtmenitPosledniyKommitEgo'),
    {
      title: t('core.codeOtmenitPosledniyKommit'),
      okText: t('core.codeOtmenitKommit'),
      danger: true,
    },
  );

  if (!accepted || !contextIsCurrent(snapshot)) {
    return null;
  }

  return performGitAction({
    execute: (current) => codeApi.undoCommit(current),
    key: 'undo',
    onSuccess: (result) => {
      amendCommit.value = false;
      commitMessage.value = result.message;
    },
    successMessage: () => t('core.codeGitUndone'),
  });
}

/**
 * Записывает каталог только для актуальной рабочей копии и последнего запроса.
 * Отказ сохраняет прежнее дерево, чтобы тихое обновление не очищало навигацию.
 */
async function loadDir(
  rel: string,
  snapshot = captureContext(),
  { activation = null }: ActivationOptions = {},
) {
  const requestId = (dirRequestIds.get(rel) || 0) + 1;

  dirRequestIds.set(rel, requestId);

  try {
    const entries = await codeApi.list(snapshot, rel);

    if (!activationIsCurrent(activation)
      || !contextIsCurrent(snapshot) || dirRequestIds.get(rel) !== requestId) {
      return false;
    }

    const next = new Map(dirs.value);

    next.set(rel, entries || []);
    dirs.value = next;

    return true;
  } catch (e) {
    if (activationIsCurrent(activation)
      && contextIsCurrent(snapshot) && dirRequestIds.get(rel) === requestId) {
      error.value = codeErrorMessage(e);
    }

    return false;
  }
}

/**
 * Раскрывает ленивый каталог только после успешного чтения его содержимого.
 * Сворачивание уже открытого каталога обходится без сетевого запроса.
 */
async function toggleDir(rel: string) {
  const open = new Set(openDirs.value);

  if (open.has(rel)) {
    open.delete(rel);
    openDirs.value = open;

    return;
  }
  if (!dirs.value.has(rel) && !(await loadDir(rel))) {
    return;
  }

  open.add(rel);
  openDirs.value = open;
}

// Плоские строки видимой части дерева — из раскрытых каталогов.
const rows = computed(() => {
  const out: FileTreeRow[] = [];
  /**
   * Строит строки только для раскрытой части ленивого дерева.
   * Глубина передаётся стилям, чтобы шаг отступов оставался единым.
   */
  const walk = (rel: string, depth: number) => {
    for (const e of dirs.value.get(rel) || []) {
      const p = rel ? `${rel}/${e.name}` : e.name;

      out.push({
        name: e.name,
        dir: e.dir,
        rel: p,
        depth
      });

      if (e.dir && openDirs.value.has(p)) {
        walk(p, depth + 1);
      }
    }
  };

  walk('', 0);

  return out;
});

/**
 * Сбрасывает поиск вместе с debounce и инвалидирует уже отправленный запрос.
 * Смена рабочей копии поэтому не может вернуть результаты прежнего дерева.
 */
function resetSearch() {
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }

  searchRequestId += 1;
  searchQuery.value = '';
  searchResult.value = null;
  searchLoading.value = false;
  searchError.value = '';
}

/**
 * Отправляет отложенный запрос для одного снимка и принимает только последнюю строку.
 * Новый ввод сразу лишает поздний ответ прежнего запроса права менять список.
 */
async function executeSearch(query: string, snapshot: ContextSnapshot, own: number) {
  try {
    const response = await codeApi.search(snapshot, query, {
      ignoreCase: !searchFlags.value.case,
      wholeWord: searchFlags.value.word,
    });

    if (!contextIsCurrent(snapshot) || own !== searchRequestId || searchQuery.value !== query) {
      return;
    }

    searchResult.value = response;
  } catch (searchLoadError) {
    if (contextIsCurrent(snapshot) && own === searchRequestId && searchQuery.value === query) {
      searchError.value = codeErrorMessage(searchLoadError, t('core.codeNeUdalosVypolnitPoisk'));
    }
  } finally {
    if (contextIsCurrent(snapshot) && own === searchRequestId) {
      searchLoading.value = false;
    }
  }
}

/**
 * Debounce начинает поиск только со второго символа. До сетевого вызова request id
 * уже закреплён, поэтому следующая клавиша безопасно отменяет ожидающий таймер.
 */
function scheduleSearch(query: string) {
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }

  const own = ++searchRequestId;

  searchResult.value = null;
  searchError.value = '';

  if (query.length < 2 || !treePath.value) {
    searchLoading.value = false;

    return;
  }

  searchLoading.value = true;
  searchTimer = setTimeout(() => {
    searchTimer = null;
    void executeSearch(query, captureContext(), own);
  }, SEARCH_DELAY_MS);
}

/** Открывает результат штатным файловым путём и откладывает reveal до модели Monaco. */
async function openSearchResult(relPath: string, line: number) {
  pendingReveal = {
    path: relPath,
    line: Math.max(1, line),
  };

  const opened = await openFile(relPath);

  if (opened !== true && pendingReveal?.path === relPath) {
    pendingReveal = null;
  }
}

/**
 * Enter повторяет визуальный порядок: первый файл, затем первое совпадение.
 * Пустой принятый ответ оставляет редактор и выбор без изменений.
 */
function openFirstSearchResult() {
  const file = searchResult.value?.files[0];
  const match = searchResult.value?.matches[0];

  if (file) {
    void openSearchResult(file.path, 1);
  } else if (match) {
    void openSearchResult(match.path, match.line);
  }
}

watch(searchQuery, scheduleSearch);

type TreeRevealRequest = {
  rel: string;
  snapshot: ContextSnapshot;
  fileRequest: number;
};

const fileTreeHost = ref<HTMLElement | null>(null);
const filesRowsRef = ref<{ reveal(index: number): Promise<void> } | null>(null);
let pendingTreeReveal: TreeRevealRequest | null = null;
let runningTreeReveal: TreeRevealRequest | null = null;

const treeRevealVisible = computed(() => props.active && !loading.value && !contextLoading.value
  && tab.value === 'files' && !fileHistoryActive.value && !searchActive.value
  && (codePanelNarrow.value ? narrowPane.value === 'navigator' : !navigatorCollapsed.value));

/**
 * Дерево монтируется заново после поиска, поэтому instance хранится function-ref.
 * Тип содержит только публичную команду VirtualRows, без доступа к его внутреннему окну.
 */
function setFilesRows(instance: unknown) {
  filesRowsRef.value = instance as { reveal(index: number): Promise<void> } | null;
}

/**
 * Отложенный переход относится к одному открытому файлу и одному поколению контекста.
 * Проверка после каждого ожидания не позволяет старому переходу менять новое дерево.
 */
function treeRevealIsCurrent(request: TreeRevealRequest) {
  return pendingTreeReveal === request && contextIsCurrent(request.snapshot)
    && fileRequestId === request.fileRequest && fileSel.value === request.rel;
}

/**
 * Принимает последнее успешное открытие; скрытый навигатор не разворачивается сам.
 * Новый запрос заменяет прежний, даже если тот ещё ждёт чтение каталога.
 */
function requestTreeReveal(rel: string, snapshot: ContextSnapshot, fileRequest: number) {
  pendingTreeReveal = {
    rel,
    snapshot,
    fileRequest,
  };
  void flushTreeReveal();
}

/**
 * Раскрывает предков только после чтения, затем объединяет virtual и обычную прокрутку.
 * Скрытие дерева оставляет запрос ожидающим; отказ чтения завершает его без ложного раскрытия.
 */
async function flushTreeReveal() {
  const request = pendingTreeReveal;

  if (!request || !treeRevealVisible.value || runningTreeReveal === request) {
    return;
  }
  if (!treeRevealIsCurrent(request)) {
    pendingTreeReveal = null;

    return;
  }

  runningTreeReveal = request;

  try {
    const segments = request.rel.split('/');

    for (let index = 1; index < segments.length; index += 1) {
      if (!treeRevealIsCurrent(request) || !treeRevealVisible.value) {
        return;
      }

      const dir = segments.slice(0, index).join('/');

      if (!dirs.value.has(dir)) {
        const loaded = await loadDir(dir, request.snapshot, { activation: null });

        if (!treeRevealIsCurrent(request) || !treeRevealVisible.value) {
          return;
        }
        if (!loaded) {
          pendingTreeReveal = null;

          return;
        }
      }

      openDirs.value = new Set([...openDirs.value, dir]);
    }

    await nextTick();

    if (!treeRevealIsCurrent(request) || !treeRevealVisible.value || !filesRowsRef.value) {
      return;
    }

    const index = rows.value.findIndex((row) => row.rel === request.rel && !row.dir);

    if (index < 0) {
      pendingTreeReveal = null;

      return;
    }

    await filesRowsRef.value.reveal(index);

    if (!treeRevealIsCurrent(request) || !treeRevealVisible.value) {
      return;
    }

    await nextTick();

    if (!treeRevealIsCurrent(request) || !treeRevealVisible.value) {
      return;
    }

    const candidates = fileTreeHost.value?.querySelectorAll<HTMLElement>('[data-file-path]');
    const row = Array.from(candidates || [])
      .find((element) => element.dataset.filePath === request.rel);

    if (row) {
      row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      pendingTreeReveal = null;
    }
  } finally {
    if (runningTreeReveal === request) {
      runningTreeReveal = null;
    }
  }
}

watch([treeRevealVisible, fileTreeHost, filesRowsRef], () => {
  void flushTreeReveal();
}, { flush: 'post' });

const openTabs = ref<string[]>([]);

/**
 * Относительный POSIX-путь не может выходить из корня или содержать пустые сегменты.
 * Проверка storage дополняет серверную границу, но не заменяет её.
 */
function validOpenTabPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.includes('\0')
    && !value.startsWith('/') && !value.split('/').some((part) => !part || part === '.' || part === '..');
}

/**
 * Полный кортеж различает репозитории и рабочие копии внутри одного проекта.
 * Кодирование не допускает коллизий из разделителей в именах и путях.
 */
function openTabsStorageKey(snapshot: ContextSnapshot): string {
  const owner = [snapshot.project, snapshot.repoKey, snapshot.treePath];

  return `grigdesk-code-open-files:v1:${encodeURIComponent(JSON.stringify(owner))}`;
}

/**
 * Принимает только валидный массив без дубликатов; чужой старый формат игнорируется.
 * Недоступное хранилище оставляет панель рабочей с пустой полосой вкладок.
 */
function readOpenTabs(snapshot: ContextSnapshot): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(openTabsStorageKey(snapshot)) || 'null');

    if (!Array.isArray(raw) || !raw.every(validOpenTabPath) || new Set(raw).size !== raw.length) {
      return [];
    }

    return raw.slice(-12);
  } catch {
    return [];
  }
}

/**
 * Запись привязана к той же рабочей копии, из которой прочитан список.
 * Отказ localStorage не прерывает открытие или закрытие обычного файла.
 */
function storeOpenTabs() {
  if (!context.value) {
    return;
  }

  try {
    localStorage.setItem(openTabsStorageKey(captureContext()), JSON.stringify(openTabs.value));
  } catch {
    // Текущий список остаётся доступным до закрытия панели.
  }
}

/**
 * Повторное открытие сохраняет порядок вкладок; вытеснение касается только нового пути.
 * Метод вызывается пользовательским открытием файла, но не тихим обновлением снимка.
 */
function pushOpenTab(rel: string) {
  if (!context.value || !validOpenTabPath(rel) || openTabs.value.includes(rel)) {
    return;
  }

  openTabs.value = [...openTabs.value, rel].slice(-12);
  storeOpenTabs();
}

/**
 * Закрытие последней вкладки снимает модель и инвалидирует незавершённое файловое чтение.
 * Остальные вкладки выбираются штатным openFile с теми же guards контекста и запроса.
 */
function closeTab(rel: string) {
  openTabs.value = openTabs.value.filter((item) => item !== rel);
  storeOpenTabs();

  if (fileSel.value !== rel) {
    return;
  }

  const next = openTabs.value.at(-1);

  if (next) {
    void openFile(next);

    return;
  }

  fileRequestId += 1;
  fileLoadingRequestId = 0;
  fileLoading.value = false;
  fileSel.value = '';
  fileData.value = null;
  imageError.value = '';
  error.value = '';
  pendingReveal = null;
  pendingTreeReveal = null;
  resetBlameView();
  clearFileModel();
}

/**
 * Другой файл сначала снимает прежнюю модель, чтобы заголовок совпадал с содержимым.
 * Обновление того же пути сохраняет валидный снимок до проверенного ответа.
 */
async function openFile(rel: string, { silent = false, activation = null }: RefreshOptions = {}) {
  if (!activationIsCurrent(activation)) {
    return;
  }

  showNarrowEditor();

  const snapshot = captureContext();
  const requestId = ++fileRequestId;

  if (fileSel.value !== rel) {
    fileData.value = null;
    resetBlameView();
    clearFileModel();
  }

  fileSel.value = rel;

  if (!silent && tab.value === 'files' && !fileHistoryActive.value) {
    pushOpenTab(rel);
  }

  imageError.value = '';

  if (!silent) {
    fileLoadingRequestId = requestId;
    fileLoading.value = true;
  }

  try {
    const data = await codeApi.file(snapshot, rel);

    if (!activationIsCurrent(activation)
      || !contextIsCurrent(snapshot) || fileRequestId !== requestId || fileSel.value !== rel) {
      return;
    }

    fileData.value = data;
    await nextTick();

    if (activationIsCurrent(activation)
      && contextIsCurrent(snapshot) && fileRequestId === requestId && fileSel.value === rel) {
      showFile(rel, data);

      if (!silent) {
        requestTreeReveal(rel, snapshot, requestId);
      } else if (pendingTreeReveal?.rel === rel) {
        requestTreeReveal(rel, snapshot, requestId);
      }


      if (blameEnabled.value && fileSupportsBlame(rel, data)) {
        void loadBlame(snapshot, rel);
      } else {
        resetBlameView();
      }
    }

    return true;
  } catch (e) {
    const current = activationIsCurrent(activation)
      && contextIsCurrent(snapshot) && fileRequestId === requestId && fileSel.value === rel;

    if (!current) {
      return;
    }

    error.value = codeErrorMessage(e);
    // Только 404 подтверждает, что прежний файл больше нельзя показывать. При
    // сетевой/серверной ошибке последний валидный снимок остаётся на месте.
    return e !== null && typeof e === 'object' && 'status' in e && e.status === 404 ? false : null;
  } finally {
    // Владелец индикатора отделён от latest request: тихая revalidation может
    // вытеснить запрос по id, но не должна навсегда оставить «читаю…».
    if (!silent && fileLoadingRequestId === requestId) {
      fileLoadingRequestId = 0;
      fileLoading.value = false;
    }
  }
}

/**
 * Сбрасывает снимок сторон и лишает поздний file-diff права вернуть старую модель.
 * Ручной refresh может сохранить модель до принятия нового списка.
 */
function resetDiffContent({ clearModels = true } = {}) {
  resetDiffSummaries();
  diffContent.value = new Map();
  diffError.value = '';
  diffLoading.value = false;
  diffRequestId += 1;
  patchContent.value = new Map();
  patchReviewKey.value = '';
  patchReviewGroupId.value = null;
  patchLoading.value = false;
  patchError.value = '';
  patchRequestId += 1;

  if (clearModels) {
    clearDiffModels();
  }
}

/**
 * Подгружает стороны выбранной строки один раз на снимок. Ключ включает commit-range,
 * поэтому одинаковый путь из рабочего дерева и истории не делит чужое содержимое.
 */
async function ensureDiffContent(entry = shownEntry.value) {
  if (!entry) {
    clearDiffModels();

    return;
  }

  // Ответ принимается для той строки, что выбрана сейчас: в режиме «+ текущие» это может
  // быть строка рабочего дерева, а сам диф — из группы коммитов.
  const selectedRef = gitSel.value;

  const range = entry.group.id === 'commits' ? commitsDiff.value?.range : null;

  if (entry.group.id === 'commits' && !range) {
    return;
  }

  const rangeKey = range ? rangeCacheKey(range) : '';
  const key = fileDiffKey(entry.group.id, entry.file.path, rangeKey);
  const cached = diffContent.value.get(key);

  if (cached) {
    showDiff({ ...entry.file, ...cached });

    return;
  }

  const snapshot = captureContext();
  const own = ++diffRequestId;

  conflictData.value = null;
  conflictError.value = '';
  conflictPair.value = 'work';
  conflictIndex.value = 0;

  if (entry.file.status === 'U' && entry.group.id === 'work') {
    void loadConflict(snapshot, entry.file.path, own);
  }

  diffLoading.value = true;
  diffError.value = '';
  clearDiffModels();

  try {
    const content = await codeApi.fileDiff(snapshot, {
      group: entry.group.id,
      path: entry.file.path,
      ...(range ? rangeQuery(range) : {}),
    });

    if (!contextIsCurrent(snapshot) || own !== diffRequestId || gitSel.value !== selectedRef) {
      return;
    }

    const next = new Map(diffContent.value);

    next.set(key, content);
    diffContent.value = next;
    showDiff({ ...entry.file, ...content });
  } catch (diffFailure) {
    if (contextIsCurrent(snapshot) && own === diffRequestId) {
      diffError.value = codeErrorMessage(diffFailure, t('core.codeNeUdalosProchitatDif'));
    }
  } finally {
    if (contextIsCurrent(snapshot) && own === diffRequestId) {
      diffLoading.value = false;
    }
  }
}

/**
 * Ключ staged/work принадлежит текущему Git-снимку, а commits дополнительно включает
 * диапазон: одинаковая группа разных выбранных коммитов не делит патч.
 */
function patchKey(group: GitGroup): string {
  const range = group.id === 'commits' ? commitsDiff.value?.range : null;

  return range
    ? `${group.id}:${rangeCacheKey(range)}`
    : group.id;
}

/**
 * Закрывает обзор и лишает уже летящий ответ права вернуть его на экран.
 * Сам кеш очищает только смена Git-снимка в resetDiffContent.
 */
function clearPatchReview() {
  patchReviewKey.value = '';
  patchReviewGroupId.value = null;
  patchLoading.value = false;
  patchError.value = '';
  patchRequestId += 1;
}

/**
 * Загружает полный patch группы один раз на текущий Git-снимок.
 * Повторный клик по активной кнопке возвращает обычный Monaco-диф.
 */
async function openPatchReview(group: GitGroup, scope: { directory?: string; paths?: string[] } = {}) {
  if (!group.files.length) {
    return;
  }

  showNarrowEditor();

  const key = `${patchKey(group)}:${JSON.stringify(scope)}`;

  patchScope.value = scope;

  if (patchReviewKey.value === key) {
    await closePatchReview();

    return;
  }

  const range = group.id === 'commits' ? commitsDiff.value?.range : null;

  if (group.id === 'commits' && !range) {
    return;
  }

  const snapshot = captureContext();
  const own = ++patchRequestId;

  patchReviewKey.value = key;
  patchReviewGroupId.value = group.id;
  patchError.value = '';
  clearDiffModels();

  if (patchContent.value.has(key)) {
    patchLoading.value = false;

    return;
  }

  patchLoading.value = true;

  try {
    const response = await codeApi.patch(snapshot, {
      group: group.id,
      ...scope,
      ...(range ? rangeQuery(range) : {}),
    });

    if (!contextIsCurrent(snapshot) || own !== patchRequestId || patchReviewKey.value !== key) {
      return;
    }

    const next = new Map(patchContent.value);

    next.set(key, response);
    patchContent.value = next;
  } catch (reviewError) {
    if (contextIsCurrent(snapshot) && own === patchRequestId && patchReviewKey.value === key) {
      patchError.value = codeErrorMessage(reviewError, t('core.codeNeUdalosSobratObzor'));
    }
  } finally {
    if (contextIsCurrent(snapshot) && own === patchRequestId && patchReviewKey.value === key) {
      patchLoading.value = false;
    }
  }
}

async function closePatchReview() {
  clearPatchReview();
  await nextTick();
  await ensureDiffContent();
}

/**
 * Возвращает Monaco-диф выбранного файла из обзора.
 * Клик по строке дополнительно прокручивает ту сторону, чей номер был показан.
 */
async function openPatchReviewFile(path: string, line: number, side: 'old' | 'new') {
  const group = patchReviewGroup.value;

  if (!group || !group.files.some((file) => file.path === path)) {
    return;
  }

  clearPatchReview();
  await nextTick();
  await selectGit(gitRef(group.id, path));

  if (line > 0) {
    diffView.value?.reveal(side, line);
  }
}

/**
 * Синхронизирует общий diff выбранного отрезка. Неудача оставляет последнюю принятую
 * группу и Monaco-модель, а request id отбрасывает поздний ответ прежнего выбора.
 */
async function syncCommitsDiff(snapshot = captureContext()) {
  const bounds = selectedCommitBounds.value;

  if (!bounds) {
    if (patchReviewGroupId.value === 'commits') {
      clearPatchReview();
    }

    commitsRequestId += 1;
    commitsDiff.value = null;
    commitsLoadedSelection.value = null;
    commitsLoadedKey = '';
    commitsLoading.value = false;
    commitsError.value = '';

    if (gitEntry.value?.group.id === 'commits' || gitSel.value.startsWith('commits:')) {
      gitSel.value = firstGitRef();
      await nextTick();
      await ensureDiffContent();
    }

    return;
  }

  const work = commitsWorkActive.value;
  const key = `${bounds.from}:${bounds.to}${work ? ':work' : ''}`;

  if (commitsLoadedKey === key && commitsDiff.value && !commitsError.value) {
    commitsLoadedSelection.value = { ...bounds, selected: commitSel.value.size };

    return;
  }

  if (patchReviewGroupId.value === 'commits') {
    clearPatchReview();
  }

  const own = ++commitsRequestId;

  commitsLoading.value = true;
  commitsError.value = '';

  try {
    const nextDiff = await codeApi.commitsDiff(
      snapshot,
      commitRangeReference(bounds.from),
      commitRangeReference(bounds.to),
      { work },
    );
    const current = selectedCommitBounds.value;
    const currentKey = current
      ? `${current.from}:${current.to}${commitsWorkActive.value ? ':work' : ''}`
      : '';

    if (!contextIsCurrent(snapshot) || own !== commitsRequestId || currentKey !== key) {
      return;
    }

    commitsDiff.value = nextDiff;
    await review.revalidateViewed();
    commitsLoadedKey = key;
    commitsLoadedSelection.value = { ...bounds, selected: commitSel.value.size };

    const nextDirs = gitGroupDirectoryPaths(git.value, commitGroup.value);

    gitOpenDirs.value = reconcileGitOpenDirs(nextDirs, gitOpenDirs.value, gitKnownDirs.value);
    gitKnownDirs.value = nextDirs;

    await nextTick();

    const first = commitGroup.value?.files[0];

    gitSel.value = first ? gitRef('commits', first.path) : '';
    await nextTick();
    await ensureDiffContent();
  } catch (rangeFailure) {
    if (contextIsCurrent(snapshot) && own === commitsRequestId) {
      commitsError.value = codeErrorMessage(rangeFailure, t('core.codeNeUdalosProchitatVybrannye'));
    }
  } finally {
    if (contextIsCurrent(snapshot) && own === commitsRequestId) {
      commitsLoading.value = false;
    }
  }
}

/**
 * Загружает все собственные коммиты ветки тем же представлением, что и ручной
 * отрезок, и отбрасывает ответ уже покинутой рабочей копии.
 */
async function loadBranchDiff(snapshot = captureContext()) {
  if (!branchDiffAvailability.value.enabled) {
    return;
  }

  const own = ++commitsRequestId;

  if (patchReviewGroupId.value === 'commits') {
    clearPatchReview();
  }

  branchMode.value = true;
  commitSel.value = new Set();
  commitAnchor.value = '';
  commitsDiff.value = null;
  commitsLoadedSelection.value = null;
  commitsLoadedKey = '';
  commitsLoading.value = true;
  commitsError.value = '';

  try {
    const nextDiff = await codeApi.branchDiff(snapshot, { work: commitsWithWork.value });

    if (!contextIsCurrent(snapshot) || own !== commitsRequestId || !branchMode.value) {
      return;
    }

    commitsDiff.value = nextDiff;
    await review.revalidateViewed();

    const nextDirs = gitGroupDirectoryPaths(git.value, commitGroup.value);

    gitOpenDirs.value = reconcileGitOpenDirs(nextDirs, gitOpenDirs.value, gitKnownDirs.value);
    gitKnownDirs.value = nextDirs;

    await nextTick();

    const first = commitGroup.value?.files[0];

    gitSel.value = first ? gitRef('commits', first.path) : '';
    await nextTick();
    await ensureDiffContent();
  } catch (branchFailure) {
    if (contextIsCurrent(snapshot) && own === commitsRequestId) {
      commitsError.value = codeErrorMessage(branchFailure, t('core.codeNeUdalosProchitatVsyu'));
    }
  } finally {
    if (contextIsCurrent(snapshot) && own === commitsRequestId) {
      commitsLoading.value = false;
    }
  }
}

/**
 * Переключает «с текущими изменениями» и перечитывает уже показанный отрезок или ветку.
 * Настройка живёт на устройстве; при недоступном режиме клик ничего не меняет.
 */
async function toggleCommitsWork() {
  if (!commitsWorkAvailable.value) {
    return;
  }

  commitsWithWork.value = !commitsWithWork.value;
  localStorage.setItem('grigdesk-code-commits-work', commitsWithWork.value ? '1' : '0');

  if (branchMode.value) {
    return loadBranchDiff();
  }
  if (selectedCommitBounds.value) {
    commitsLoadedKey = '';

    return syncCommitsDiff();
  }
}

/**
 * Повторное нажатие закрывает режим ветки и возвращает первый рабочий diff,
 * не сохраняя веточный диапазон в кеше выбранных коммитов.
 */
async function toggleBranchDiff() {
  if (!branchMode.value) {
    return loadBranchDiff();
  }

  branchMode.value = false;
  commitsDiff.value = null;
  commitsError.value = '';
  commitsRequestId += 1;
  gitSel.value = firstGitRef();
  await nextTick();

  return ensureDiffContent();
}

/**
 * Клик без модификатора переключает строку, Shift добавляет видимый промежуток.
 * Любой выбор строки завершает режим целой ветки до запроса нового отрезка.
 */
function pickCommit(entry: CodeGitResponse['log'][number], event: MouseEvent) {
  if (branchMode.value) {
    branchMode.value = false;
    commitsDiff.value = null;
    commitsLoadedSelection.value = null;
    commitsLoadedKey = '';
  }

  commitSelectionNotice.value = '';
  commitSel.value = event.shiftKey
    ? extendCommitSelection(commitLogShown.value, commitSel.value, commitAnchor.value, entry.hash)
    : toggleCommitSelection(commitSel.value, entry.hash);
  commitAnchor.value = entry.hash;

  return syncCommitsDiff();
}

/**
 * Снимает выбор и режим ветки, затем возвращает первый файл рабочего снимка.
 * Один путь очистки не оставляет старый commit-range в Monaco.
 */
function clearCommitSelection() {
  commitSelectionNotice.value = '';
  branchMode.value = false;
  commitSel.value = new Set();
  commitAnchor.value = '';

  return syncCommitsDiff();
}

/**
 * Принимает проверенный снимок Git целиком, сохраняя раскрытие и выбор файла.
 * Поздние ответы другой рабочей копии не создают модели в текущем редакторе.
 */
async function loadGit(
  snapshot = captureContext(),
  {
    silent = false,
    activation = null,
    metadataOnly = false,
  }: RefreshOptions & { metadataOnly?: boolean } = {},
) {
  if (!activationIsCurrent(activation)) {
    return;
  }

  const requestId = ++gitRequestId;

  if (!silent) {
    gitLoadingRequestId = requestId;
    gitLoading.value = true;
  }

  try {
    const nextGit = await codeApi.git(snapshot);

    if (!activationIsCurrent(activation)
      || !contextIsCurrent(snapshot) || gitRequestId !== requestId) {
      return;
    }

    const previousSelection = commitSel.value;
    const reconciled = reconcileCommitSearch(nextGit);
    const nextSelection = reconciled.selection;

    commitSel.value = nextSelection;

    const nextDirs = gitGroupDirectoryPaths(nextGit, commitGroup.value);

    gitOpenDirs.value = reconcileGitOpenDirs(
      nextDirs,
      gitDirsReady.value ? gitOpenDirs.value : undefined,
      gitDirsReady.value ? gitKnownDirs.value : undefined,
    );
    gitKnownDirs.value = nextDirs;
    gitDirsReady.value = true;
    git.value = nextGit;
    resetDiffContent();

    if (reconciled.restart) {
      scheduleCommitSearch(commitQuery.value);
    }

    gitSelection.value = new Set([...gitSelection.value].filter((key) => gitEntries.value.has(key)));
    await review.revalidateViewed();

    if (!activationIsCurrent(activation)
      || !contextIsCurrent(snapshot) || gitRequestId !== requestId) {
      return;
    }
    if (gitSel.value && !gitEntries.value.has(gitSel.value)) {
      gitSel.value = '';
    }
    if (!gitSel.value) {
      gitSel.value = firstGitRef();
    }

    await nextTick();

    if (!activationIsCurrent(activation)
      || !contextIsCurrent(snapshot) || gitRequestId !== requestId) {
      return;
    }

    if (metadataOnly || tab.value !== 'git') {
      return;
    }

    const selectionChanged = previousSelection.size !== nextSelection.size
      || [...previousSelection].some((hash) => !nextSelection.has(hash));

    if (branchMode.value) {
      await loadBranchDiff(snapshot);
    } else if (selectionChanged || (!nextSelection.size && commitsDiff.value)) {
      await syncCommitsDiff(snapshot);
    } else if (nextSelection.size && !commitsDiff.value) {
      await syncCommitsDiff(snapshot);
    } else {
      await ensureDiffContent();
    }
  } catch (e) {
    if (activationIsCurrent(activation)
      && contextIsCurrent(snapshot) && gitRequestId === requestId) {
      error.value = codeErrorMessage(e);
    }
  } finally {
    if (!silent && gitLoadingRequestId === requestId) {
      gitLoadingRequestId = 0;
      gitLoading.value = false;
    }
  }
}

/**
 * Меняет выбранный диф после обновления DOM.
 * Проверка контекста и ключа не даёт ожиданию восстановить уже покинутый выбор.
 */
async function selectGit(ref: string) {
  const snapshot = captureContext();

  showNarrowEditor();

  if (patchReviewActive.value) {
    clearPatchReview();
  }

  if (gitSel.value !== ref) {
    clearDiffModels();
    diffError.value = '';
  }

  gitSel.value = ref;
  await nextTick();

  if (contextIsCurrent(snapshot) && gitSel.value === ref) {
    await ensureDiffContent();
  }
}

let refreshInFlight = false;
let refreshAfterFlight = false;
let refreshAfterSilent = true;

/**
 * Перечитывает активный режим поверх последнего корректного снимка.
 * Удаление выбранного файла подтверждает только 404, а не временная ошибка сети.
 */
async function refresh({
  silent = false,
  activation = null,
  contentOnly = false,
}: RefreshOptions = {}) {
  if (!treePath.value) {
    return;
  }

  const snapshot = captureContext();

  if (tab.value === 'git') {
    if (!silent) {
      resetDiffContent({ clearModels: false });
    }
    if (!silent || !gitLoading.value) {
      await loadGit(snapshot, { silent, activation });
    }

    return;
  }
  // Файлы перечитываем поверх последнего валидного снимка. Очищение до ответа
  // давало заметный белый кадр при повторном открытии панели.
  const selected = fileSel.value;

  if (contentOnly) {
    await loadGit(snapshot, {
      silent,
      activation,
      metadataOnly: true,
    });

    if (!activationIsCurrent(activation) || !contextIsCurrent(snapshot)) {
      return;
    }
    if (selected && (!silent || !fileLoading.value)) {
      await openFile(selected, { silent, activation });
    }

    return;
  }

  const open = [...openDirs.value];

  if (!(await loadDir('', snapshot, { activation }))
    || !activationIsCurrent(activation) || !contextIsCurrent(snapshot)) {
    return;
  }

  for (const rel of open) {
    await loadDir(rel, snapshot, { activation });

    if (!activationIsCurrent(activation) || !contextIsCurrent(snapshot)) {
      return;
    }
  }

  await loadGit(snapshot, {
    silent,
    activation,
    metadataOnly: true,
  });

  if (!activationIsCurrent(activation) || !contextIsCurrent(snapshot)) {
    return;
  }

  if (silent && fileLoading.value) {
    return;
  }

  const fileResult = selected && fileSel.value === selected
    ? await openFile(selected, { silent, activation })
    : undefined;

  if (fileResult === false && activationIsCurrent(activation)
    && contextIsCurrent(snapshot) && fileSel.value === selected) {
    fileSel.value = '';
    fileData.value = null;
    clearFileModel();
  }
}

/**
 * Сериализует ручные и фоновые поводы обновления. Все сигналы поверх летящего
 * запроса схлопываются в один повтор; ручной повод делает повтор видимым.
 */
async function requestRefresh({ silent = false }: Pick<RefreshOptions, 'silent'> = {}) {
  if (!props.active || !treePath.value) {
    return;
  }
  if (refreshInFlight) {
    refreshAfterFlight = true;
    refreshAfterSilent = refreshAfterSilent && silent;

    return;
  }

  refreshInFlight = true;

  let nextSilent = silent;

  try {
    do {
      refreshAfterFlight = false;
      refreshAfterSilent = true;
      await refresh({ silent: nextSilent, contentOnly: true });
      nextSilent = refreshAfterSilent;
    } while (refreshAfterFlight && props.active);
  } finally {
    refreshInFlight = false;
    refreshAfterFlight = false;
    refreshAfterSilent = true;
  }
}

/** Возврат браузерной вкладки перечитывает только активную панель. */
function refreshWhenVisible() {
  if (document.visibilityState === 'visible') {
    requestRefresh({ silent: true });
  }
}

useSse((name) => {
  if (name === 'projects-changed' || name === 'hello') {
    void activate({ preserve: true });
  }

  if (name === 'chat-done') {
    requestRefresh({ silent: true });
  }
});

/**
 * Освобождает файловую модель вместе с относящимися к ней blame-декорациями.
 * Сам принятый ответ сохраняется для возврата из исторического diff.
 */
function clearFileModel() {
  removeBlameDecorations();
  fileEditor?.setModel(null);
  fileModel?.dispose();
  fileModel = null;
}

function clearDiffModels() {
  diffDisplay.value = null;
  diffHunks.value = [];
  diffView.value?.clear();
}

/**
 * Подключает новую read-only модель до освобождения прежней.
 * Для растровых изображений модель не создаётся: предпросмотром владеет img.
 */
function showFile(rel: string, data: CodeFileResponse) {
  // Картинку показывает <img>, а не редактор: пустая модель Monaco под ней только
  // мигала бы курсором и держала ресурсы.
  if (isImagePath(rel)) {
    clearFileModel();

    return;
  }
  if (!fileHost.value || !data) {
    return;
  }
  if (!fileEditor) {
    fileEditor = monaco.editor.create(fileHost.value, {
      ...READONLY_OPTS,
      minimap: { enabled: fileMinimap.value },
      stickyScroll: { enabled: fileSticky.value },

      fontSize: 13,
      lineHeight: 20,
      padding: { top: 8, bottom: 8 },
      renderLineHighlight: 'none',
    });
    installBlameClick();
    fileEditor.onDidChangeCursorPosition?.(publishCodeContext);
  }

  const model = monaco.editor.createModel(data.binary || data.tooBig ? '' : data.content, langOf(rel));

  fileEditor.setModel(model);
  fileModel?.dispose(); // старую модель снимаем ПОСЛЕ переустановки (иначе варнинг Monaco)
  fileModel = model;

  if (blamePath.value === rel) {
    applyBlameDecorations();
  }

  if (pendingReveal && pendingReveal.path === rel) {
    revealLine(pendingReveal.line);
    pendingReveal = null;
  }

  // Новая модель уже стоит на строке 1: Monaco может не сообщить о таком же курсоре.
  // Контекст публикуется после модели и перехода, включая повторное открытие того же файла.
  publishCodeContext();
}

/** Ссылка вида `file.js:120` открывает файл на нужной строке и подсвечивает её. */
function revealLine(line: number) {
  if (!fileEditor || !(line > 0)) {
    return;
  }

  fileEditor.revealLineInCenter(line);
  fileEditor.setPosition({ lineNumber: line, column: 1 });
}

/**
 * Создаёт обе стороны read-only дифа и затем освобождает прежние модели.
 * Редактор переиспользуется между файлами и получает актуальный режим колонок.
 */
function showDiff(f: CodeGitFile | null) {
  if (!f) {
    return;
  }

  diffDisplay.value = {
    path: f.path,
    oldContent: f.tooBig || f.binary ? '' : f.oldContent || '',
    newContent: f.tooBig || f.binary ? '' : f.newContent || '',
  };
}

/**
 * Принимает только блоки уже вычисленного и показанного сравнения.
 * Отложенный межфайловый переход завершается после принятия новых координат.
 */
function acceptDiffHunks(hunks: DiffHunk[]) {
  diffHunks.value = hunks;
  hunkIndex.value = pendingHunk === 'last' ? Math.max(0, hunks.length - 1) : 0;

  if (hunks.length && pendingHunk) {
    revealCurrentHunk();
    pendingHunk = null;
  }
}

/**
 * Показывает содержательную сторону блока, включая чистое удаление.
 * Пустая сторона вставки не становится ошибочной целью перехода.
 */
function revealCurrentHunk() {
  const hunk = diffHunks.value[hunkIndex.value];

  if (hunk) {
    const side = hunk.newEnd > hunk.newStart ? 'new' : 'old';

    diffView.value?.reveal(side, side === 'new' ? hunk.newStart : hunk.oldStart);
  }
}

/**
 * Счётчик следует за исходной строкой активной стороны редактора.
 * Перед первым блоком показывается первый, после последнего — последний блок файла.
 */
function updateHunkPosition(side: DiffSide, line: number) {
  const found = diffHunks.value.findIndex((hunk) => line < (side === 'old' ? hunk.oldEnd : hunk.newEnd));

  hunkIndex.value = found >= 0 ? found : Math.max(0, diffHunks.value.length - 1);
}

/**
 * На границе блоков продолжает проверку в соседнем файле той же показанной группы.
 * Исторический descriptor и подписи сторон берутся из обычного selectGit.
 */
async function navigateHunk(direction: -1 | 1) {
  const next = hunkIndex.value + direction;

  if (next >= 0 && next < diffHunks.value.length) {
    hunkIndex.value = next;
    revealCurrentHunk();

    return;
  }

  const entry = shownEntry.value;
  const index = entry?.group.files.findIndex((file) => file.path === entry.file.path) ?? -1;
  const file = entry?.group.files[index + direction];

  if (entry && file) {
    pendingHunk = direction > 0 ? 'first' : 'last';
    await selectGit(gitRef(entry.group.id, file.path));
  }
}

/**
 * Клавиши принадлежат активной панели и не перехватывают ввод замечания или диалога.
 * Alt+N/P дублируют F7 для браузеров с собственным режимом клавиатурного курсора.
 */
function onDiffKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null;

  if (!props.active || tab.value !== 'git' || fileHistoryActive.value || patchReviewActive.value
    || (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')
      && !target.closest('.monaco-editor'))) {
    return;
  }

  const alternative = event.altKey && !event.ctrlKey && ['n', 'p'].includes(event.key.toLowerCase());

  if (event.key === 'F7' || alternative) {
    event.preventDefault();
    void navigateHunk(event.shiftKey || (alternative && event.key.toLowerCase() === 'p') ? -1 : 1);
  }
}

function selectQuickDiff(event: Event) {
  void selectGit((event.target as HTMLSelectElement).value);
}

/**
 * Контролы принимают только известные значения, а не произвольные данные DOM.
 * Сохранение не зависит от временного сужения контейнера до одной колонки.
 */
function setDiffChoice(key: 'context' | 'detail' | 'whitespace', event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  const choices = {
    context: ['3', '10', 'all'],
    detail: ['line', 'word', 'char'],
    whitespace: ['all', 'trim', 'ignore-all'],
  };

  if (choices[key].includes(value)) {
    diffPreferences.value = { ...diffPreferences.value, [key]: value } as DiffPreferences;
    ignoreTrimWhitespace.value = diffPreferences.value.whitespace === 'trim';
    storeDiffPreferences(diffPreferences.value);
  }
}

function setDiffBoolean(key: 'collapse' | 'renderWhitespace' | 'sync' | 'align', event: Event) {
  diffPreferences.value = {
    ...diffPreferences.value,
    [key]: (event.target as HTMLInputElement).checked,
  };
  storeDiffPreferences(diffPreferences.value);
}

watch([renderSideBySide, diffWrap, () => props.compact], async () => {
  await nextTick();
  layoutEditors();
});

let initialized = false;
let activationId = 0;
let processingIntents = false;
const handledIntentIds = new Set<number>();

/**
 * Legacy-очередь дока передаёт неизвестный payload. Исполняются только точные
 * команды «Кода»; повреждённая команда с корректным id потребляется один раз.
 */
function decodeIntent(value: unknown): IntentEnvelope | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || !('id' in value)
    || typeof value.id !== 'number' || !Number.isSafeInteger(value.id) || value.id <= 0) {
    return null;
  }

  const id = value.id;

  if (!('type' in value)) {
    return { id, payload: null };
  }
  if (value.type === 'project' && 'project' in value && typeof value.project === 'string') {
    return { id, payload: { type: 'project', project: value.project } };
  }
  if (value.type !== 'open-file'
    || !('repo' in value) || typeof value.repo !== 'string' || !value.repo
    || !('root' in value) || typeof value.root !== 'string' || !value.root
    || !('path' in value) || typeof value.path !== 'string' || !value.path
    || ('project' in value && value.project !== undefined && typeof value.project !== 'string')
    || ('line' in value && value.line !== undefined && (typeof value.line !== 'number'
      || !Number.isSafeInteger(value.line) || value.line < 0))) {
    return { id, payload: null };
  }

  return {
    id,
    payload: {
      type: 'open-file',
      repo: value.repo,
      root: value.root,
      path: value.path,
      ...('project' in value && typeof value.project === 'string' ? { project: value.project } : {}),
      ...('line' in value && typeof value.line === 'number' ? { line: value.line } : {}),
    },
  };
}

/**
 * Проверяет неизвестные команды и исключает уже потреблённые идентификаторы.
 * Идентификаторы удалённых из очереди команд освобождаются вместе с их памятью.
 */
function unhandledIntents(): IntentEnvelope[] {
  const decoded = props.intents.flatMap((value) => {
    const intent = decodeIntent(value);

    return intent ? [intent] : [];
  });
  const current = new Set(decoded.map((intent) => intent.id));

  for (const id of handledIntentIds) {
    if (!current.has(id)) {
      handledIntentIds.delete(id);
    }
  }

  return decoded.filter((intent) => !handledIntentIds.has(intent.id));
}

/**
 * Проверяет существование прежней рабочей копии при повторном открытии панели.
 * Если она сохранилась, обновляет содержимое без сброса Monaco и пустого кадра.
 */
async function revalidateProject(previous: PreviousContext, own: number) {
  const generation = contextGeneration;
  const id = project.value;
  const requestId = ++reposRequestId;

  error.value = '';

  // Список проектов уже перечитан и подтвердил, что у текущего проекта больше
  // нет репозиториев. Только здесь старый снимок действительно стал невалиден.
  if (!projectHasRepos.value) {
    if (own === activationId && projectIsCurrent(generation, id, requestId)) {
      contextGeneration += 1;
      repos.value = [];
      repoKey.value = '';
      treePath.value = '';
      contextId.value = '';
      resetState();
      contextLoading.value = false;
    }

    return;
  }

  let loadedRepos;

  try {
    loadedRepos = await codeApi.repos(id);
  } catch (e) {
    if (own === activationId && projectIsCurrent(generation, id, requestId)) {
      error.value = codeErrorMessage(e);
      contextLoading.value = false;
    }

    return;
  }

  if (own !== activationId || !projectIsCurrent(generation, id, requestId)) {
    return;
  }

  const nextContexts = buildCodeContexts(loadedRepos).contexts;
  const picked = nextContexts.find((item) => item.id === previous.contextId)
    || pickCodeContext(nextContexts, localStorage.getItem(contextStorageKey(id)));

  repos.value = loadedRepos;

  if (!picked) {
    contextGeneration += 1;
    repoKey.value = '';
    treePath.value = '';
    contextId.value = '';
    resetState();
    contextLoading.value = false;

    return;
  }
  if (picked.id !== previous.contextId || contextId.value !== previous.contextId) {
    await setContext(picked.id, { activation: own });

    return;
  }

  // Тот же контекст обновляется без resetState(): дерево, выбранный файл и
  // Monaco остаются на экране до атомарной подмены свежими ответами.
  await refresh({ silent: true, activation: own });

  if (own === activationId && projectIsCurrent(generation, id, requestId)) {
    contextLoading.value = false;
  }
}

/**
 * Загружает проекты при открытии и по возможности сохраняет точный контекст.
 * Новая активация или выбор человека отменяют право старого ответа менять панель.
 */
async function activate({ preserve = false } = {}) {
  const own = ++activationId;
  const previous = preserve ? {
    generation: contextGeneration,
    project: project.value,
    contextId: contextId.value,
    tab: tab.value,
    gitPane: gitPane.value,
    file: fileSel.value,
    gitFile: gitSel.value,
  } : null;

  if (!initialized) {
    loading.value = true;
  }

  try {
    const loaded = await codeApi.projects();

    if (own !== activationId) {
      return;
    }

    projects.value = loaded;

    const wanted = localStorage.getItem('grigdesk-project') || '';
    const pick = previous?.project
      ? loaded.find((item) => item.id === previous.project) ?? await projectsApi.findDetail(previous.project)
      : pickCodeProject(loaded, wanted);

    if (own !== activationId) {
      return;
    }
    // Пока фоновый запрос летел, человек мог выбрать другой проект/worktree.
    // Такой ответ больше не имеет права возвращать интерфейс к старому снимку.
    if (previous && (previous.generation !== contextGeneration
      || previous.project !== project.value || previous.contextId !== contextId.value)) {
      return;
    }

    let revalidatedInPlace = false;

    if (pick && preserve && previous?.project === pick.id && project.value === pick.id) {
      openedProject.value = pick;
      revalidatedInPlace = true;
      await revalidateProject(previous, own);
    } else if (pick) {
      await setProject(pick, { activation: own });
    } else {
      contextGeneration += 1;
      openedProject.value = null;
      project.value = '';
      repos.value = [];
      repoKey.value = '';
      treePath.value = '';
      contextId.value = '';
      resetState();
    }
    if (own !== activationId) {
      return;
    }
    // Файл/диф относится к точной рабочей копии. Если project или context исчез,
    // не переносим старый путь в случайный fallback-репозиторий.
    const sameContext = !revalidatedInPlace && previous?.project === project.value
      && previous?.contextId === contextId.value;

    if (sameContext && previous.tab === 'git') {
      gitPane.value = previous.gitPane;
      await setTab('git');

      if (previous.gitFile && gitEntries.value.has(previous.gitFile)) {
        await selectGit(previous.gitFile);
      }
    } else if (sameContext && previous?.file) {
      // Повторное открытие проверяет файл сервером. Если он исчез, старое превью
      // не остаётся висеть под новым деревом.
      if ((await openFile(previous.file, { activation: own })) === false) {
        fileSel.value = '';
        fileData.value = null;
        clearFileModel();
      }
    }

    initialized = true;
  } catch (e) {
    if (own === activationId && (!previous || previous.generation === contextGeneration)) {
      error.value = codeErrorMessage(e);
    }
  } finally {
    if (own === activationId) {
      loading.value = false;
    }
  }

  await processIntents();
  await nextTick();
  layoutEditors();
}

/**
 * Явное открытие может прочитать архивный паспорт по ID.
 * Смена рабочего контекста отменяет применение запоздалого ответа.
 */
async function openNamedProject(id: string): Promise<void> {
  const generation = contextGeneration;

  try {
    const target = projects.value.find((item) => item.id === id) ?? await projectsApi.findDetail(id);

    if (generation !== contextGeneration) {
      return;
    }
    if (!target) {
      error.value = t('core.codeProektProjectNedostupenV', { project: id });

      return;
    }

    await setProject(target);
  } catch (failure) {
    if (generation === contextGeneration) {
      error.value = codeErrorMessage(failure);
    }
  }
}

/**
 * Открывает точный файл по intent из чата или deep-link: проект → рабочая копия →
 * раскрытие каталогов пути → сам файл. Цель адресуется репозиторием и корнем дерева,
 * а не «текущим выбором»: ссылка на worktree задачи не должна открыть одноимённый
 * файл основного дерева.
 */
async function openIntentFile(intent: OpenFileIntent) {
  const wantRepo = String(intent.repo || '');
  const wantRoot = String(intent.root || '');
  const rel = String(intent.path || '');

  if (!wantRepo || !wantRoot || !rel) {
    return;
  }

  if (intent.project && project.value !== intent.project) {
    await openNamedProject(intent.project);

    if (project.value !== intent.project) {
      return;
    }
  }

  const target = contexts.value.find((item) => item.repoKey === wantRepo && item.treePath === wantRoot);

  if (!target) {
    error.value = t('core.codeRabochayaKopiyaWantrootNedostupna', { wantRoot: wantRoot });

    return;
  }
  if (contextId.value !== target.id) {
    await setContext(target.id);

    if (contextId.value !== target.id) {
      return;
    }
  }
  if (tab.value !== 'files') {
    tab.value = 'files';
  }

  // После чтения файла общий reveal раскроет дерево, когда оно станет видимо.
  // Координата строки Monaco независима от отложенной прокрутки навигатора.

  pendingReveal = intent.line ? { path: rel, line: intent.line } : null;

  if ((await openFile(rel)) === false) {
    pendingReveal = null;
    error.value = t('core.codeRelFaylNeNayden', { rel: rel });
  }
}

/**
 * Последовательно исполняет и потребляет проверенные команды одной очереди.
 * Команды, пришедшие во время ожидания, запускаются после текущей обработки.
 */
async function processIntents() {
  const pending = unhandledIntents();

  if (!props.active || !initialized || loading.value || processingIntents || !pending.length) {
    return;
  }

  processingIntents = true;

  try {
    for (const { id, payload: intent } of pending) {
      if (intent?.type === 'project' && intent.project && project.value !== intent.project) {
        await openNamedProject(intent.project);
      } else if (intent?.type === 'open-file') {
        await openIntentFile(intent);
      }

      handledIntentIds.add(id);
      emit('consume-intent', id);
    }
  } finally {
    processingIntents = false;
    // Intent мог приехать, пока выполнялся предыдущий setProject. Его watcher уже
    // сработал и увидел processing=true, поэтому явно продолжаем очередь.
    if (props.active && unhandledIntents().length) {
      queueMicrotask(processIntents);
    }
  }
}

watch(() => props.active, (active, wasActive) => {
  if (active) {
    activate({ preserve: initialized && wasActive === false });
  }
  else {
    activationId += 1;
  }
}, { immediate: true });
watch(() => props.intents, processIntents, { deep: true });
/**
 * Публикует текущую строку после движения курсора и смены выбора панели.
 * В проекцию не входят абсолютный корень, текст файла или черновик коммита.
 */
function publishCodeContext() {
  emit('context', props.active ? {
    id: 'code',
    presentation: props.presentation,
    ...(project.value ? { project: project.value } : {}),
    ...(repoKey.value ? { repository: repoKey.value } : {}),
    ...(context.value?.label ? { context: context.value.label } : {}),
    tab: tab.value,
    ...(fileSel.value ? { file: fileSel.value, line: fileEditor?.getPosition?.()?.lineNumber || 1 } : {}),
  } : null);
}

watch(
  [() => props.active, () => props.presentation, project, contextId, tab, fileSel],
  publishCodeContext,
  { immediate: true },
);
onMounted(() => {
  document.addEventListener('visibilitychange', refreshWhenVisible);
});
onBeforeUnmount(() => {
  diffSummaryDisposed = true;
  resetDiffSummaries();
  commitSearchDisposed = true;
  invalidateCommitSearchRequest();

  pendingTreeReveal = null;
  runningTreeReveal = null;

  resetQuickOpen();
  activationId += 1;
  gitRequestId += 1;
  gitActionId += 1;
  document.removeEventListener('visibilitychange', refreshWhenVisible);

  if (codeLinkCopiedTimer) {
    clearTimeout(codeLinkCopiedTimer);
  }
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }

  navigatorObserver?.disconnect?.();
  editorObserver?.disconnect?.();
  emit('context', null);
  blameRequestId += 1;
  searchRequestId += 1;
  blameMouseDisposable?.dispose();
  blameMouseDisposable = null;
  blameDecorations?.clear();
  blameDecorations = null;
  clearFileModel();
  clearDiffModels();
  fileEditor?.dispose();
});
</script>

<style scoped>
.tree-glyph { flex: none; width: 18px; font-size: var(--font-lg); text-align: center; }

.file-tabs { display: flex; gap: 4px; overflow-x: auto; flex: none; min-width: 0; }
.file-tab-pair { display: inline-flex; align-items: center; flex: none; }
.file-tab-name { max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.quick-results { max-height: min(320px, 50dvh); overflow: auto; }
.quick-path { min-width: 0; overflow-wrap: anywhere; text-align: left; }

.search-flags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 4px var(--code-gutter);
}

.git-controls { flex: none; min-width: 0; }
.git-filter-bar {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  min-height: var(--code-toolbar-height);
  box-sizing: border-box;
  padding: 3px var(--code-gutter);
  border-bottom: 1px solid var(--line);
}
.git-filter-bar :deep(.ui-search-input) { flex: 1; min-width: 0; }
.git-status-filter { display: grid; padding: 6px var(--code-gutter); }
.git-filter-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 3px var(--code-gutter);
  color: var(--ink-mid);
  font-size: var(--font-sm);
  font-variant-numeric: tabular-nums;
}
.git-selection-tools.code-review-controls {
  padding: 6px var(--code-gutter);
  border-block: 1px solid var(--line);
}
.selection-caption { flex: 1; color: var(--ink); font-size: var(--font-sm); }
.review-toolbar {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
  min-height: var(--code-toolbar-height);
  box-sizing: border-box;
  padding: 4px var(--code-gutter);
  border-bottom: 1px solid var(--line);
  background: var(--topbar);
}
.review-status, .review-actions { display: flex; align-items: center; gap: 4px; min-width: 0; }
.review-status { flex: none; }
.review-actions { justify-content: flex-end; }
.review-button-content { display: inline-flex; align-items: center; gap: 6px; }
.review-glyph { flex: none; width: 14px; height: 14px; }
.toolbar-count { min-width: 16px; text-align: center; font-size: var(--font-sm); }
.review-progress { color: var(--ink-mid); font-size: var(--font-sm); white-space: nowrap; }
.code-review-controls {
  display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 4px;
  min-width: 0; max-height: 30vh; overflow: auto; flex-shrink: 0;
}
.code-review-controls > span { min-width: 0; overflow-wrap: anywhere; }
.code-review-draft { max-height: 40%; overflow: auto; padding: 4px; }
.git-file[data-viewed="true"] .nm::after { content: ' ✓'; }

.code-panel {
  --code-toolbar-height: 40px;
  --code-gutter: 12px;
  height: 100%; min-width: 0; display: flex; flex-direction: column; min-height: 0;
}
.hunk-navigation { display: flex; flex: none; align-items: center; gap: 0; }
.hunk-navigation [data-action='hunk-position'] { min-width: 44px; text-align: center; font-size: var(--font-sm); }
.code-head {
  flex: none;
  min-width: 0;
  outline: none;
  container: code-head / inline-size;
}
.code-head:focus-visible { outline: 2px solid color-mix(in srgb, var(--accent) 45%, transparent); outline-offset: 2px; }
/* Шапка — не форма: у контролов нет своих коробок, только подпись-метка, значение
   и шеврон. Тот же приём, что в строке состояния чата. */
.head-ctx {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 4px 12px;
  border-bottom: 1px solid var(--line);
  background: var(--topbar);
}
.head-pick { display: flex; align-items: center; gap: 6px; min-width: 0; }
.head-pick label { flex: none; font-size: var(--font-xs); text-transform: uppercase; letter-spacing: .05em;
  color: var(--ink-mid); opacity: .75; }
/* Проект ужимается последним: его имя короткое и целиком помещается почти всегда,
   а метка рабочей копии длинная и у неё есть подсказка с полным путём. */
.head-pick.project { flex: none; }
.head-pick.project :deep(.ui-select) { min-width: 0; max-width: 180px; }
.head-pick.tree { flex: 0 1 auto; }
.head-pick.tree :deep(.ui-select) { min-width: 0; max-width: 280px; }
/* Разделитель между переключателями, как в строке состояния чата: без коробок
   два соседних значения иначе читаются одной фразой. */
.head-pick + .head-pick { border-left: 1px solid var(--line); padding-left: 10px; }
/* В узкой шапке дока подписи уходят: они стоили проекту его имени («rd…»), хотя
   значение и шеврон сами говорят, что это переключатель. Полные имена — в title. */
@container code-head (max-width: 620px) {
  .head-pick label { display: none; }
  .head-pick + .head-pick { padding-left: 8px; }
}
@container code-head (max-width: 479px) {
  .head-ctx { flex: 1 1 0; gap: 5px; overflow: hidden; }
  .head-pick.tree { flex: 1 1 0; overflow: hidden; }
  .head-pick.project :deep(.ui-select) { max-width: 104px; }
  .head-pick.tree :deep(.ui-select) { width: 100%; max-width: none; }
  .head-pick + .head-pick { padding-left: 6px; }
}
.tlabel { font-size: var(--font-md); color: var(--ink-mid); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* Только корневое «проектов нет»: у состояний внутри панели (`.git-index-state.empty`)
   свои классы, и общий селектор `.empty` раздувал их отступами на 40px. */
.code-panel > .empty { color: var(--ink-mid); padding: 40px 0; text-align: center; }
.code-panel > .empty a, .pnote a { color: var(--accent); }

/* Первая колонка — рейка разделов; её ширину задаёт скрипт той же цифрой, которой
   вычитает рейку из координаты разделителя. */
.lay { flex: 1; min-width: 0; min-height: 0; display: grid;
  grid-template-columns: var(--code-rail-width, 44px) minmax(0, min(var(--code-nav-width, 320px), 42%))
    8px minmax(0, 1fr);
  border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden; background: var(--surface); }

/* В доке и на route дерево остаётся слева, как на полной странице.
   Верхняя граница clamp не отдаёт навигатору больше 42% узкой рабочей области. */
.lay.compact {
  grid-template-rows: minmax(0, 1fr);
  border: 0; border-radius: 0;
}
.lay .rail { grid-column: 1; grid-row: 1; }
.lay .panel { grid-column: 2; grid-row: 1; min-width: 0; border-right: 0; }
.lay .editorwrap { grid-column: 4; grid-row: 1; }
.lay.navigator-collapsed { grid-template-columns: var(--code-rail-width, 44px) 0 0 minmax(0, 1fr); }
.lay.navigator-collapsed .panel { display: none; }
/* Ни compact, ни ширина окна не определяют мобильную геометрию: класс приходит из
   ResizeObserver самого CodePanel. Обе области остаются смонтированы, меняется только
   видимость — Monaco не теряет модель, позицию и выделение. Рейка остаётся и здесь:
   без неё в узкой раскладке не было бы, чем сменить раздел. */
.lay.code-narrow { grid-template-columns: var(--code-rail-width, 44px) minmax(0, 1fr); }
.lay.code-narrow .panel, .lay.code-narrow .editorwrap { grid-column: 2; grid-row: 1; }
.lay.code-narrow .code-split { display: none; }
.lay.code-narrow.narrow-navigator .editorwrap { display: none; }
.lay.code-narrow.narrow-editor .panel { display: none; }
.code-loading { user-select: none; }
.loading-rail-item { width: 34px; height: 34px; border-radius: var(--radius-lg); background: var(--surface-2); }
.loading-panel { gap: 0; }
.loading-editor .ehead { min-height: var(--code-toolbar-height); }
.loading-path { width: min(42%, 260px); height: 8px; border-radius: var(--radius-pill); background: var(--line); }
.loading-editor .ebody { display: grid; place-items: center; background: #0a0c10; }
.loading-status { color: var(--ink-mid); font-size: var(--font-md); }
.loading-split { pointer-events: none; }
.code-split {
  grid-column: 3; grid-row: 1; position: relative; cursor: col-resize; touch-action: none;
  display: grid; place-items: center; background: var(--sidebar); border-right: 1px solid var(--line);
}
.code-split span { width: 2px; height: 34px; border-radius: var(--radius-pill); background: var(--line-2); }
.code-split:hover span, .code-split:focus-visible span { background: var(--accent); }
.code-split:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }

/* Рейка разделов: skin кнопки — в общем actions.css по data-context, здесь только
   раскладка колонки и бейдж счётчика поверх значка «Изменений». */
.rail { display: flex; flex-direction: column; gap: 6px; padding: 3px 0; align-items: center;
  background: var(--sidebar); border-right: 1px solid var(--line); }
.rail-item { position: relative; }
.ic { width: 19px; height: 19px; }
.rail-badge {
  position: absolute; top: -2px; right: -3px; min-width: 16px; height: 16px;
  display: inline-grid; place-items: center; box-sizing: border-box; padding: 0 4px;
  border: 1px solid var(--line-2); border-radius: var(--radius-pill); background: var(--surface-2);
  color: var(--ink-mid); font-size: 9px; font-weight: 750; line-height: 1;
}

/* Панель */
.panel { display: flex; flex-direction: column; min-width: 0; min-height: 0; border-right: 1px solid var(--line); background: var(--sidebar);
  container: code-panel / inline-size; }
.perr { color: var(--bad); font-size: var(--font-md); padding: 8px 12px; }
.pnote { color: var(--ink-mid); font-size: var(--font-md); padding: 8px 12px; }
.context-warning { display: flex; flex-direction: column; gap: 3px; }
.unavailable-repo { color: var(--bad); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.git-footer { order: 20; flex: none; min-width: 0; border-top: 1px solid var(--line);
  background: color-mix(in srgb, var(--surface) 72%, var(--sidebar)); }
.git-compose { display: flex; flex-direction: column; gap: 6px; padding: 8px var(--code-gutter); }
.git-compose-head { display: flex; align-items: center; gap: 4px; min-width: 0; }
.commit-disclosure { display: flex; flex: 1; align-items: center; gap: 6px; min-width: 0;
  text-align: left; }
.git-compose-title { color: var(--ink); font-size: var(--font-sm); font-weight: 650; }
.git-index-state { min-width: 0; overflow: hidden; color: var(--accent); font-size: var(--font-xs);
  text-overflow: ellipsis; white-space: nowrap; }
.git-index-state::before { content: '·'; margin-right: 5px; color: var(--ink-low); }
.git-index-state.empty { color: var(--ink-low); }
.commit-chevron { margin-left: auto; color: var(--ink-mid); font-size: var(--font-xs); }
.commit-empty-hint { margin: -1px 0 1px; color: var(--ink-mid); font-size: var(--font-xs); line-height: 16px; }
.git-compose-body { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.git-compose .commit-message { width: 100%; }
.amend-active-row { display: flex; align-items: center; gap: 5px; min-width: 0;
  color: var(--warn); font-size: var(--font-xs); }
.amend-active-row span { flex: 1; min-width: 0; }
.git-compose-actions { display: flex; align-items: center; gap: 5px; min-width: 0; }
.git-compose-actions .commit-action { flex: 1; min-width: 0; }
.git-compose-actions .generate-commit { flex: none; }
.git-sync-row { display: flex; align-items: center; gap: 6px; min-width: 0;
  min-height: var(--code-toolbar-height); box-sizing: border-box;
  padding: 4px var(--code-gutter); border-top: 1px solid var(--line); }
.git-remote-actions { display: inline-flex; flex: none; align-items: center; gap: 3px; }
.git-notice {
  flex: 1; min-width: 0; margin: 0; overflow-wrap: anywhere;
}
.git-tracking-note { overflow: hidden; padding: 0; color: var(--ink-mid); text-overflow: ellipsis;
  font-size: var(--font-xs); line-height: 1.35; white-space: nowrap; }
.git-tracking-note.err { color: var(--bad); }
.git-panel { order: 10; display: flex; flex: 1; flex-direction: column; min-width: 0;
  min-height: 0; }
.git-navigator-loading { flex: 1; }
.navigator-placeholder { height: 100%; }
.navigator-placeholder .git-group > .subhead { justify-content: space-between; }
.git-panel-toolbar {
  display: flex; flex: none; align-items: center; gap: 6px;
  min-height: var(--code-toolbar-height); box-sizing: border-box; padding: 4px var(--code-gutter);
  border-bottom: 1px solid var(--line); background: var(--sidebar);
}
.git-panel-label {
  color: var(--ink-mid); font-size: var(--font-md); font-weight: 500;
}
.git-clean {
  display: flex; align-items: center; gap: 7px; padding: 8px 6px;
  color: var(--good); font-size: var(--font-sm);
}
.git-clean svg { width: 15px; height: 15px; flex: none; }
.scroll { flex: 1; min-width: 0; overflow: auto; padding: 6px 8px; }
/* Лесенка дерева: шаг задан ОДИН раз здесь, скрипт присылает строке только --depth.
   Держать шаг числом в JS нельзя — он должен сходиться с положением направляющей. */
.tree {
  --tree-step: 14px;
  --tree-lead: 8px;
  --tree-guide: color-mix(in srgb, var(--line) 58%, transparent);
}

/* Вид строки (высота, радиус, фон, состояния) живёт в общем скине
   `.ui-pressable[data-context='code-tree-row']`: локальной копии этих свойств
   у плагина быть не должно. Здесь — только раскладка и направляющие дерева. */
.trow { display: flex; align-items: center; gap: 7px; width: 100%; text-align: left; }
.git-file-line { position: relative; display: flex; align-items: center; gap: 2px; min-width: 0; }
.git-file-line .trow { flex: 1; width: auto; min-width: 0; }
.git-file-action { flex: none; }
/* Обойма действий строки: одна на строку, кнопки в ней в ряд. На тач-устройстве — в потоке. */
.git-row-actions { display: flex; align-items: center; gap: 2px; flex: none; }
.git-file-line:has(.git-row-actions > :nth-child(2)) { --row-actions: 2; }
.git-file-line:has(.git-row-actions > :nth-child(3)) { --row-actions: 3; }
.git-file-line:has(.git-row-actions > :nth-child(4)) { --row-actions: 4; }
/* Заголовок группы — кнопка сворачивания (скин в actions.css, code-group-toggle); здесь
   только текст заголовка, который при нехватке места обрезается многоточием. */
.group-toggle .subtitle { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* На указателе обойма всплывает справа поверх уже зарезервированной колонки. */
@media (hover: hover) and (pointer: fine) {
  .git-row-actions { position: absolute; top: 50%; right: 2px; transform: translateY(-50%);
    opacity: 0; pointer-events: none; }
  .git-file-line:hover .git-row-actions, .git-file-line:focus-within .git-row-actions {
    opacity: 1; pointer-events: auto; }
}
/* Направляющие линии предков — по одной на уровень, ровно под шевроном родителя. */
.tree .trow {
  padding-left: calc(var(--tree-lead) + var(--depth, 0) * var(--tree-step));
  background-image: repeating-linear-gradient(to right, var(--tree-guide) 0 1px, transparent 1px var(--tree-step));
  background-repeat: no-repeat;
  /* 5.5px = половина шеврона минус половина линии: направляющая идёт ровно по его центру. */
  background-position: calc(var(--tree-lead) + 5.5px) 0;
  background-size: calc(var(--depth, 0) * var(--tree-step)) 100%;
}
.chev { flex: none; width: 12px; font-size: var(--font-xs); color: var(--ink-mid); }
.dname { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.git-dir-dot { flex: none; color: var(--warn); font-size: var(--font-xl); line-height: 1; }
.file-tree .nm.A { color: var(--good); }
.file-tree .nm.M { color: var(--warn); }
.file-tree .nm.D { color: var(--bad); }
.file-tree .nm.R { color: var(--accent); }
.file-tree .nm.U { color: var(--bad); }
/* Плоский список: имя целиком, каталог сжимается первым и обрезается СЛЕВА —
   у пути важен хвост рядом с файлом, а не общий для десятка строк корень.
   Своим классом, а не общим `.nm`: у строки дерева внутри голый текст, и flex-контейнер
   отменил бы ему многоточие. */
.nm.split { display: flex; align-items: baseline; gap: 6px; overflow: hidden; }
.nm-base { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; font-weight: 400; }
/* Вес сжатия 999 против 1 у имени: сначала уступает каталог и только когда его уже
   не осталось — само имя. Иначе оба обрезались поровну и не читалось ни одно. */
.nm-dir { flex: 0 999 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  direction: rtl; text-align: left; color: var(--ink-mid); font-size: var(--font-sm); font-style: normal; }
.st {
  flex: none; width: 18px; height: 18px; text-align: center; font-family: var(--mono);
  font-size: var(--font-xs); font-weight: 700; line-height: 18px; border-radius: var(--radius-sm);
}
.st.A { color: var(--good); background: color-mix(in srgb, var(--good) 12%, transparent); }
.st.M { color: var(--warn); background: color-mix(in srgb, var(--warn) 12%, transparent); }
.st.D, .st.U { color: var(--bad); background: color-mix(in srgb, var(--bad) 12%, transparent); }
.st.R { color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, transparent); }
.cnt { flex: none; font-size: var(--font-sm); display: flex; gap: 5px; transition: opacity .1s; }
.cnt .a { color: var(--good); } .cnt .d { color: var(--bad); }
/* Итог группы: числа в тех же цветах, что у строк файлов, полоска — пять квадратиков
   GitHub. Заголовок группы задаёт вес шрифта, итог его наследует. */
.diffstat { flex: none; display: flex; align-items: center; gap: 5px; font-size: var(--font-sm); }
.diffstat .a { color: var(--good); } .diffstat .d { color: var(--bad); }
.diffstat .bar { display: inline-flex; gap: 1px; }
.diffstat .bar i { width: 7px; height: 7px; border-radius: 1px; background: var(--line); }
.diffstat .bar .add { background: var(--good); } .diffstat .bar .del { background: var(--bad); }
/* В панели уже 360 px итог с пятизначными числами не умещается в строке заголовка рядом
   с кнопками: замер при 300 px показал заголовок, ужатый до «В…». Поэтому там итог
   целиком уходит на свою строку под заголовком — числа и полоска остаются читаемыми. */
@container code-panel (max-width: 359px) {
  .git-group > .subhead:not(.commit-range-summary) .bar { display: none; }
}
/* В узкой панели имени файла уступают и счётчик строк, и хвост каталога: имя — то,
   ради чего список открывают, числа видны в самом дифе, а целый путь остаётся в
   подсказке строки. Меряем панель, а не окно: ширину ей задаёт разделитель дерева,
   а не размер экрана. */
@container code-panel (max-width: 299px) {
  .git-file .cnt, .git-file .nm-dir { display: none; }
  .git-group > .subhead:not(.commit-range-summary) .diffstat { display: none; }
}

/* Заголовок группы: капс с разрядкой был вдвое шире строчных букв и в узком доке
   переносил «В рабочем дереве» на вторую строку вместе с кнопками. */
.subhead { font-size: var(--font-sm); font-weight: 650; letter-spacing: .01em;
  color: var(--ink-mid); padding: 6px 4px 4px; display: flex; align-items: center; gap: 5px;
  min-width: 0; border-bottom: 1px solid color-mix(in srgb, var(--line) 72%, transparent); }
.git-tree .subhead {
  position: sticky; top: 0; z-index: 3;
  background: color-mix(in srgb, var(--sidebar) 94%, var(--surface));
}
.git-tree { padding-top: 0; }
.git-group > .subhead:not(.commit-range-summary) {
  min-height: var(--code-toolbar-height);
  box-sizing: border-box;
  padding-block: 4px;
  flex-wrap: nowrap;
}
.git-group > .subhead:not(.commit-range-summary) .group-toggle { flex: 1; }
.git-group > .subhead:not(.commit-range-summary) > .grow { display: none; }
.commit-tree { display: flex; flex-direction: column; overflow: hidden; padding: 0; }
/* Секция журнала — flex-колонка: список получает остаток высоты и прокручивается сам.
   Блочная секция с overflow: hidden просто отрезала хвост истории без прокрутки. */
.commit-log-section { display: flex; flex: none; flex-direction: column; max-height: 240px;
  min-height: 0; overflow: hidden; border-bottom: 1px solid var(--line); }
.commit-log-section:only-child { flex: 1; max-height: none; border-bottom: 0; }
.commit-log-section .commits-head { flex: none; padding: 6px 8px 5px; }
.navigator-placeholder .commit-search { display: flex; align-items: center; min-height: 30px; }
.commit-log-section .commits-state { flex: none; }
.commit-log { flex: 1; min-height: 0; overflow: auto; padding: 5px 8px; }
.commit-tree .git-group { flex: 1; min-height: 0; overflow: auto; padding: 6px 8px; }
/* Сводка отрезка — сетка: первая строка — отрезок и две кнопки, вторая — итог во всю
   ширину. Текстовое «Сбросить» рядом с заголовком не оставляло ему места уже при 320 px. */
.commit-range-summary { display: grid; grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center; column-gap: 4px; row-gap: 3px; padding: 5px 4px 6px; }
.commit-range-summary .subtitle { color: var(--ink); font-size: var(--font-sm); }
.commit-range-meta { display: flex; grid-column: 1 / -1; align-items: center; gap: 0 6px;
  min-width: 0; overflow: hidden; color: var(--ink-mid); font-size: var(--font-xs); font-weight: 400;
  white-space: nowrap; }
.commit-range-meta .cnt, .commit-range-meta .diffstat { flex: none; font-size: var(--font-xs); }
.commit-range-meta .group-note { flex: 0 1 auto; min-width: 0; overflow: hidden;
  text-overflow: ellipsis; color: var(--ink-low); }
.commit-range-meta .group-note::before { content: '·'; margin-right: 6px; }
.subtitle { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.git-view-toggle { display: inline-flex; gap: 1px; }
.git-view-toggle svg { width: 15px; height: 15px; fill: currentColor; }
.git-group-action { flex: none; }
.commit { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.hash { flex: none; color: var(--accent); font-size: var(--font-sm); }
.subj { color: var(--ink-mid); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.history-path { padding: 5px 7px 8px; color: var(--ink-mid); overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; border-bottom: 1px solid var(--line); }
.file-history-entry { flex-wrap: wrap; }
.file-history-entry .subj { flex: 1; min-width: 0; }
.history-old-path { flex-basis: 100%; padding-left: 64px; color: var(--ink-mid);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--font-xs); }
.code-search { display: flex; align-items: center; min-height: var(--code-toolbar-height);
  box-sizing: border-box; padding: 3px var(--code-gutter); border-bottom: 1px solid var(--line); }
.code-search :deep(.ui-search-input) { width: 100%; }
.code-search :deep(.ui-input) { min-width: 0; width: 100%; }
.search-result-head { padding-top: 8px; }
.search-result { min-height: 30px; height: auto; align-items: flex-start; flex-direction: column;
  gap: 2px; padding-block: 5px; }
.search-file, .search-location, .search-text { max-width: 100%; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; }
.search-location { color: var(--accent); font-size: var(--font-xs); }
.search-text { color: var(--ink-mid); font-size: var(--font-sm); }
.search-truncated { border-top: 1px solid var(--line); }

/* Просмотр */
.editorwrap { display: flex; flex-direction: column; min-width: 0; min-height: 0;
  container: code-editor / inline-size; }
.editor-header { flex: none; min-width: 0;
  background: var(--topbar); }
.ehead {
  display: flex; align-items: center; gap: 8px;
  min-height: var(--code-toolbar-height); box-sizing: border-box; padding: 4px var(--code-gutter);
  border-bottom: 1px solid var(--line);
}
.ehead [data-action='back-to-navigator'] { flex: none; }
.editor-identity { display: flex; flex: 0 1 auto; align-items: center; gap: 8px;
  min-width: 0; overflow: hidden; }
.ehead .st { width: auto; min-width: 18px; padding: 0 5px; }
.epath { flex: 0 1 auto; min-width: 0; display: inline-flex; align-items: baseline;
  font-size: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.epath-dir { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;
  font-size: var(--font-md); font-style: normal; color: var(--ink-mid); }
.epath-name { flex: none; font-size: var(--font-md); font-weight: 500; }
.epath.review-title { font-size: var(--font-md); }
.file-view-state { flex: none; color: var(--ink-low); font-size: var(--font-md); }
.file-head-actions { display: flex; flex: none; align-items: center; gap: 2px; min-width: 0; }
.diffhead {
  display: flex; align-items: center; gap: 8px; min-width: 0;
  min-height: var(--code-toolbar-height); box-sizing: border-box;
  padding: 4px var(--code-gutter); border-bottom: 1px solid var(--line);
}
.diff-primary, .diff-secondary { display: flex; align-items: center; gap: 8px; min-width: 0; }
.diff-primary { flex: 1; }
.diff-secondary { flex: none; gap: 4px; border-left: 1px solid var(--line); padding-left: 8px; }
.comparison-identity { display: flex; flex: 1; align-items: center; gap: 8px;
  min-width: 0; }
.comparison-sides {
  min-width: 0; color: var(--ink-mid); font-size: var(--font-md); line-height: 16px;
  white-space: normal;
}
.file-navigation { display: inline-flex; flex: none; align-items: center; gap: 1px; }
.file-position { min-width: 54px; color: var(--ink-mid); font-size: var(--font-sm);
  font-variant-numeric: tabular-nums; text-align: center; white-space: nowrap; }
.file-head-actions > *, .diff-secondary > * { flex-shrink: 0; }
.diff-secondary > :deep(.ui-select-wrap) { flex: 1; min-width: 0; max-width: 220px; }
.ehead .glyph { display: inline-flex; align-items: center; justify-content: center;
  width: 14px; height: 14px; flex: none; }
.ehead svg.glyph { fill: currentColor; }
.ehead .glyph.ok { color: var(--good); }
.ehead .glyph + .label { margin-left: 5px; }
.range-summary { flex: none; color: var(--ink-mid); }
.diff-view-trigger { flex: none; white-space: nowrap; }
.diff-view-trigger .chevron { margin-left: 5px; }
.diff-view-mode { color: var(--ink-low); }
.code-popover-panel { display: grid; gap: 7px; min-width: 0; }
.code-popover-title { color: var(--ink); font-size: var(--font-md); font-weight: 650; }
.code-popover-label { color: var(--ink-mid); font-size: var(--font-sm); }
.code-popover-note { margin: 0; color: var(--ink-mid); font-size: var(--font-sm); line-height: 1.4; }
.diff-layout-options { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 4px; }
.diff-view-panel { gap: 9px; }

@container code-editor (max-width: 980px) {
  .range-summary { display: none; }
}
@container code-editor (max-width: 760px) {
  .file-view-state { display: none; }
  .review-actions .review-action-label, .review-action-chevron { display: none; }
  .review-actions .review-glyph { margin: 0; }
}
@container code-editor (max-width: 520px) {
  .ehead, .diffhead { gap: 4px; }
  .diffhead { flex-wrap: wrap; }
  .diff-primary, .diff-secondary { flex: 1 1 100%; }
  .diff-secondary { border-left: 0; padding-left: 0; justify-content: flex-end; }
  .diff-secondary .diff-layout-switch { display: none; }
  .file-position { min-width: 38px; }
  .file-position-label, .diff-view-mode { display: none; }
  .epath-dir { max-width: 34%; }
  .review-toolbar { gap: 4px; }
}
@container code-editor (max-width: 390px) {
  .epath-dir { display: none; }
  .review-status, .review-actions { gap: 0; }
}
.note { font-size: var(--font-sm); color: var(--warn); flex: none; }
.note.diff-error { color: var(--bad); }
.grow { flex: 1; }
.ebody { flex: 1; min-height: 0; position: relative; }
.editor { position: absolute; inset: 0; }
:global(.code-blame-after) {
  color: var(--ink-mid); font-family: var(--mono); font-size: var(--font-sm); opacity: .72;
  cursor: pointer;
}
.overlay { position: absolute; inset: 0; display: grid; place-items: center; color: var(--ink-mid);
  font-size: var(--font-base); background: #0a0c10; }
.editor-empty { display: flex; align-items: center; flex-direction: column; gap: 7px;
  max-width: 360px; padding: 24px; text-align: center; }
.editor-empty svg { width: 28px; height: 28px; margin-bottom: 2px; color: var(--ink-low); }
.editor-empty strong { color: var(--ink); font-size: var(--font-base); font-weight: 600; }
.editor-empty span { color: var(--ink-mid); font-size: var(--font-sm); }
.editor-empty.positive svg { color: var(--good); }

/* Предпросмотр картинки: вписываем целиком, «шахматка» показывает прозрачность. */
.imgwrap {
  position: absolute; inset: 0; display: grid; place-items: center; overflow: auto; padding: 16px;
  background: #0a0c10;
  background-image:
    linear-gradient(45deg, #14181f 25%, transparent 25%, transparent 75%, #14181f 75%),
    linear-gradient(45deg, #14181f 25%, transparent 25%, transparent 75%, #14181f 75%);
  background-size: 18px 18px; background-position: 0 0, 9px 9px;
}
.imgwrap img { max-width: 100%; max-height: 100%; object-fit: contain;
  border-radius: var(--radius-md); box-shadow: 0 2px 18px rgba(0, 0, 0, .45); }
.imgerr { color: var(--bad); font-size: var(--font-base); text-align: center; line-height: 1.6; }
.imgerr .muted { color: var(--ink-mid); font-size: var(--font-md); }
.note.img-note { color: var(--ink-mid); }

.diff-layout { flex: none; }
/* Подписи стоят рядом со значениями, чтобы контекст не занимал четыре строки формы.
   Оба выбора сохраняют отдельный ряд и читаемую ширину без изменения состояния редактора. */
@media (max-width: 600px) {
  .code-panel .code-head .head-ctx {
    flex: 1 0 100%;
    order: 2;
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 4px;
    overflow: visible;
  }

  .code-panel .code-head .head-pick {
    flex: none;
    display: grid;
    grid-template-columns: 92px minmax(0, 1fr);
    align-items: center;
    gap: 8px;
    width: 100%;
    overflow: visible;
    padding-left: 0;
    border-left: 0;
  }

  .code-panel .code-head .head-pick label {
    display: block;
    font-size: var(--font-base);
    text-transform: none;
    letter-spacing: normal;
  }

  .code-panel .code-head .head-pick :deep(.ui-select-wrap),
  .code-panel .code-head .head-pick :deep(.ui-select) {
    width: 100%;
    max-width: none;
  }
}
</style>
