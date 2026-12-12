<template>
  <div class="pipeline ui-workspace-page"
    :data-perf-pending="performanceLoading && (!loaded || error) ? '' : undefined"
    :data-perf-error="error && !performanceLoading ? '' : undefined">
    <PipelinePhoneToolbar
      :projects="projectOptions"
      :statuses="statusOptions"
      :project="activeProject"
      :status="activeStatus"
      :compact="compact"
      :loops-on="loopsOn"
      :disabled="!loaded || !!error"
      :bulk-busy="bulkBusy"
      :bulk-actions="bulkActions"
      :bulk-counts="bulkCounts"
      @project="setProject"
      @status="setStatus"
      @compact="toggleCompact"
      @loops="toggleLoops"
      @bulk="runBulkAction"
    />
    <UiPaneHeader class="pipeline-toolbar" :aria-label="translate('core.pipeline')">
    <div class="toolbar">
      <div class="pipeline-run-controls" role="group" :aria-label="translate('core.pipelineRunControls')">
        <UiPopover
          v-for="action in bulkActions"
          :key="action.id"
          has-popup="menu"
          placement="bottom-start"
          :aria-label="translate(action.label)"
          :style="{ width: 'min(300px, calc(100vw - 20px))' }"
        >
          <template #trigger>
            <UiIconButton
              :data-option="action.id"
              data-context="pipeline-view"
              variant="ghost"
              :label="translate(action.label)"
              v-tooltip="translate(action.label)"
              :loading="bulkBusy === action.id"
              :loading-label="translate(action.loading)"
              :disabled="!loaded || !!error || bulkBusy !== null"
            >
              <svg class="toolbar-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path v-if="action.id === 'resume'" d="m8 5 11 7-11 7Z" />
                <rect v-else x="6" y="6" width="12" height="12" rx="1" />
              </svg>
            </UiIconButton>
          </template>

          <template #default="{ close }">
            <div class="pipeline-run-menu">
              <UiButton
                v-for="scope in bulkScopes"
                :key="scope"
                :data-bulk-action="action.id"
                :data-bulk-scope="scope"
                role="menuitem"
                block
                variant="ghost"
                :disabled="bulkBusy !== null || !bulkCandidates(action.id, scope).length"
                @click="close('action'); runBulkAction(action.id, scope)"
              >
                <span class="pipeline-run-option">
                  <span>{{ translate(action[scope]) }}</span>
                  <b class="mono">{{ bulkCandidates(action.id, scope).length }}</b>
                </span>
              </UiButton>
            </div>
          </template>
        </UiPopover>
        <span class="pipeline-run-separator" aria-hidden="true"></span>
      </div>

      <!-- Проекты — главный уровень панели. Натуральные ширины кнопок измеряются в
           невидимом ряду; непоместившийся хвост уезжает в список справа. -->
      <div
        ref="projectStrip"
        class="project-strip"
        role="group"
        :aria-label="translate('core.projects')"
      >
        <span
          v-for="option in visibleProjectOptions"
          :key="option.id"
          class="project-button-frame"
        >
          <UiButton
            class="project-option"
            data-role="pipeline-project"
            data-context="pipeline-project"
            :data-project="option.id"
            tone="accent"
            variant="ghost"
            :pressed="activeProject === option.id"
            :aria-label="translate('core.boardPageLabel', { label: option.label, count: option.count })"
            v-tooltip="translate('core.pipelineLabelCount', { label: option.label, count: option.count })"
            @click="setProject(option.id)"
          >
            <span class="project-option-copy">
              <span class="project-option-label">{{ option.label }}</span>
              <b class="project-count mono">{{ option.count }}</b>
            </span>
          </UiButton>
        </span>

        <UiPopover
          v-if="hiddenProjectOptions.length"
          class="project-overflow-popover"
          has-popup="menu"
          placement="bottom-end"
          :aria-label="translate('core.pipelineOstalnyeProekty')"
          :style="{ width: 'min(320px, calc(100vw - 20px))' }"
        >
          <template #trigger>
            <UiButton
              class="project-more"
              data-role="pipeline-project-overflow"
              data-context="pipeline-toolbar-more"
              variant="ghost"
              :aria-label="translate('core.pipelineEscheProektovLength', { length: hiddenProjectOptions.length })"
              v-tooltip="translate('core.pipelineEscheProektovLength', { length: hiddenProjectOptions.length })"
            >
              <span class="mono">+{{ hiddenProjectOptions.length }}</span>
              <svg class="project-more-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="m4 6 4 4 4-4" />
              </svg>
            </UiButton>
          </template>

          <template #default="{ close }">
            <div class="project-menu">
              <UiButton
                v-for="option in hiddenProjectOptions"
                :key="option.id"
                class="project-menu-option"
                data-role="pipeline-project-overflow-option"
                :data-project="option.id"
                role="menuitem"
                block
                variant="ghost"
                v-tooltip="option.label"
                @click="setProject(option.id); close('action')"
              >
                <span class="project-menu-copy">
                  <span>{{ option.label }}</span>
                  <b class="project-count mono">{{ option.count }}</b>
                </span>
              </UiButton>
            </div>
          </template>
        </UiPopover>

        <!-- Геометрия полностью повторяет реальные project-кнопки. Absolute + hidden
             не влияют на раскладку, overflow контейнера не даёт ряду распереть страницу. -->
        <div ref="projectMeasure" class="project-measure" aria-hidden="true">
          <span
            v-for="option in projectOptions"
            :key="`measure-${option.id}`"
            class="project-button-frame"
            :data-project-measure="option.id"
          >
            <UiButton
              class="project-option"
              data-context="pipeline-project"
              tone="accent"
              variant="ghost"
              tabindex="-1"
            >
              <span class="project-option-copy">
                <span class="project-option-label">{{ option.label }}</span>
                <b class="project-count mono">{{ option.count }}</b>
              </span>
            </UiButton>
          </span>
          <UiButton
            data-project-more-measure
            class="project-more"
            data-context="pipeline-toolbar-more"
            variant="ghost"
            tabindex="-1"
          >
            <span class="mono">+{{ projectOptions.length }}</span>
            <svg class="project-more-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="m4 6 4 4 4-4" />
            </svg>
          </UiButton>
        </div>
      </div>

      <!-- Правый кластер: вторичные состояния вплотную к двум кнопкам вида. -->
      <div class="toolbar-secondary">
        <div class="status-scroll">
          <div class="secondary-status-filters" role="group" :aria-label="translate('core.pipelineSostoyanie')">
            <UiButton
              v-for="option in statusOptions"
              :key="option.id"
              class="status-filter"
              data-role="pipeline-status-filter"
              data-context="pipeline-status"
              :data-status="option.id"
              :data-empty="option.count === 0 || undefined"
              :tone="option.tone"
              variant="text"
              :pressed="activeStatus === option.id"
              :aria-label="translate('core.boardPageLabel', { label: option.label, count: option.count })"
              v-tooltip="option.hint"
              @click="setStatus(option.id)"
            >
              <span class="status-filter-copy">
                <span
                  v-if="option.id !== 'all'"
                  class="status-dot"
                  :data-tone="option.tone"
                  aria-hidden="true"
                ></span>
                <span class="status-filter-label" :class="{ 'is-all': option.id === 'all' }">
                  {{ option.label }}
                </span>
                <b class="status-count mono">{{ option.count }}</b>
              </span>
            </UiButton>
          </div>
        </div>

        <div class="status-menu">
          <UiPopover
            has-popup="menu"
            placement="bottom-end"
            :aria-label="translate('core.pipelineSostoyanie')"
            :style="{ width: 'min(280px, calc(100vw - 20px))' }"
          >
            <template #trigger>
              <UiButton
                class="status-menu-trigger"
                data-role="pipeline-status-overflow"
                data-context="pipeline-status-trigger"
                :tone="currentStatusOption.tone"
                variant="text"
                :aria-label="translate('core.pipelineSostoyanieLabelCount', { label: currentStatusOption.label, count: currentStatusOption.count })"
                v-tooltip="currentStatusOption.label"
              >
                <span class="status-menu-trigger-copy">
                  <span class="status-menu-label">{{ translate('core.pipelineSostoyanie2') }}</span>
                  <span
                    v-if="activeStatus !== 'all'"
                    class="status-dot"
                    :data-tone="currentStatusOption.tone"
                    aria-hidden="true"
                  ></span>
                  <span class="status-menu-current">{{ currentStatusOption.label }}</span>
                  <b class="status-count mono">{{ currentStatusOption.count }}</b>
                  <svg class="project-more-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="m4 6 4 4 4-4" />
                  </svg>
                </span>
              </UiButton>
            </template>

            <template #default="{ close }">
              <div class="status-menu-options">
                <UiButton
                  v-for="option in statusOptions"
                  :key="option.id"
                  data-role="pipeline-status-menu-option"
                  data-context="pipeline-status-menu-option"
                  :data-status="option.id"
                  :data-empty="option.count === 0 || undefined"
                  role="menuitemradio"
                  block
                  :tone="option.tone"
                  variant="ghost"
                  :aria-checked="activeStatus === option.id"
                  @click="setStatus(option.id); close('action')"
                >
                  <span class="status-menu-option-copy">
                    <span class="status-dot" :data-tone="option.tone" aria-hidden="true"></span>
                    <span>{{ option.label }}</span>
                    <b class="status-count mono">{{ option.count }}</b>
                  </span>
                </UiButton>
              </div>
            </template>
          </UiPopover>
        </div>

        <div class="compact-view-controls" role="group" :aria-label="translate('core.pipelineCardView')">
          <UiIconButton
            data-option="loops"
            data-context="pipeline-view"
            role="peer"
            tone="accent"
            variant="ghost"
            :pressed="loopsOn"
            :disabled="compact"
            :label="translate('core.pipelinePokazyvatVseVozvraty')"
            v-tooltip="compact
              ? translate('core.pipelineVozvratyDostupnyVPodrobnom')
              : translate('core.pipelinePokazyvatVseVozmozhnyeVozvratnye')"
            @click="toggleLoops(!loopsOn)"
          >
            <svg class="toolbar-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M7 7h10l-2.5-2.5M17 17H7l2.5 2.5M17 7a5 5 0 0 1 0 10M7 17a5 5 0 0 1 0-10" />
            </svg>
          </UiIconButton>
          <UiIconButton
            data-option="compact"
            data-context="pipeline-view"
            role="peer"
            tone="accent"
            variant="ghost"
            :pressed="compact"
            :label="translate('core.pipelineCompactView')"
            v-tooltip="translate('core.pipelineSvorachivatVseKartochkiDo')"
            @click="toggleCompact(!compact)"
          >
            <svg class="toolbar-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M5 7h14M5 12h14M5 17h14" />
            </svg>
          </UiIconButton>
        </div>
      </div>
    </div>

    </UiPaneHeader>
    <div class="pipeline-content ui-workspace-page__body">
    <PipelineLoading v-if="!loaded && !error" :label="translate('core.browserLoading')" :compact="compact" :loops-on="loopsOn" />
    <p v-else-if="error" class="err">{{ translate('core.pipelineOshibka') }} {{ error }}</p>
    <p v-else-if="!tasks.length" class="muted">{{ translate('core.pipelineZadachVSostoyaniiFabriki') }}</p>
    <div v-else-if="!filteredTasks.length" class="filter-empty">
      <span>{{ translate('core.pipelinePoVybrannymFiltramZadach') }}</span>
      <UiButton tone="accent" variant="text" @click="resetStatusFilter"> {{ translate('core.pipelinePokazatVseSostoyaniya') }} </UiButton>
    </div>

    <article v-for="t in filteredTasks" :key="t.task" class="card" :class="[t.readOnly ? 'readonly' : cardState(t.graph), { collapsed: isCollapsed(t.task) }]">
      <header class="head">
        <UiIconButton
          v-if="!compact"
          class="chev"
          role="rail"
          :label="isCollapsed(t.task) ? translate('core.pipelineRazvernut') : translate('core.pipelineSvernut')"
          v-tooltip="isCollapsed(t.task) ? translate('core.pipelineRazvernut') : translate('core.pipelineSvernut')"
          @click="toggleCard(t.task)"
        >
          {{ collapsedSet.has(t.task) ? '▸' : '▾' }}
        </UiIconButton>
        <UiButton
          class="task mono"
          data-role="pipeline-task-id"
          v-tooltip="translate('core.pipelineSvernutRazvernut')"
          variant="text"
          @click="toggleCard(t.task)"
        >
          #{{ t.task }}
        </UiButton>
        <span class="route">{{ ROUTE_ICON[t.route || ''] || '•' }} {{ t.route }}</span>
        <UiButton
          v-if="trackerTitle(t.task)"
          class="ctitle"
          data-role="pipeline-title"
          v-tooltip="title(t)"
          variant="text"
          @click="ui.openTask(t.task, t.source)"
        >
          {{ title(t) }}
        </UiButton>
        <span
          v-else-if="title(t)"
          class="ctitle pipeline-title-static ticket"
          v-tooltip="title(t)"
        >
          {{ title(t) }}
        </span>
        <span v-else class="ctitle pipeline-title-static muted">
          <template v-if="canLoadTrackerTitle">
            <UiSpinner decorative /> {{ translate('core.pipelineZagruzkaNazvaniya') }}
          </template>
        </span>
        <span class="daemon" data-role="pipeline-daemon-status" :class="pipelineStatusClass(t)">
          {{ pipelineStatusLabel(t) }}
        </span>
        <span
          v-if="trackerTimerState(t)"
          class="tracker-timer mono"
          :class="trackerTimerState(t)"
          data-role="pipeline-tracker-timer"
          :data-state="trackerTimerState(t)"
          v-tooltip="translate('core.pipelineTaymerBitriks24PoEtoy')"
        >
          {{ trackerTimerLabel(t) }}
        </span>
        <!-- Чистая работа узлов: все петли входят, ожидание человека на воротах — нет. -->
        <span v-if="t.graph.timing" class="elapsed mono" v-tooltip="elapsedTitle(t)">⏱ {{ elapsedLabel(t) }}</span>
      </header>

      <div class="progress">
        <div class="pbar-wrap">
          <div class="pbar" :class="progressClass(t.graph)"
               :style="{ width: (t.graph.progress.done / t.graph.progress.total * 100) + '%' }"></div>
        </div>
        <span class="pnum mono">{{ t.graph.progress.done }}/{{ t.graph.progress.total }}</span>
        <span class="pw">{{ currentLabel(t.graph) }}</span>
      </div>

      <LoopStatus v-if="!t.stall || !isCollapsed(t.task)" :graph="t.graph" />

      <!-- Ждёт тебя (видно и в свёрнутом виде) -->
      <div v-if="!t.readOnly && waitingReason(t.graph)" class="waitme" :class="{ premature: waitingReason(t.graph)!.premature }"> {{ translate('core.pipelineZhdetTebya') }} {{ waitingReason(t.graph)!.text }}
        <span v-if="waitingReason(t.graph)!.premature" class="pm">{{ translate('core.pipelinePrezhdevremennoHvostNeDodelan') }}</span>
      </div>

      <PipelineStopPanel
        v-if="!t.readOnly && t.stall"
        :view="graphStallView(t.graph, t.stall)"
        :identity="`${t.task}:${t.attempt}:${t.stall.since || ''}`"
        :collapsed="isCollapsed(t.task)"
        :arbitrating="t.arbitrating"
        :arbiter-note="t.stall.arbiter ? arbiterCardLabel(t.stall.arbiter) : ''"
        :arbiter-model="t.stall.arbiter?.model"
        :arbiter-verdict="t.stall.arbiter?.verdict"
        :conversation="t.stall.conversation"
      >
        <PipelineCardActions :actions="cardActions(t)" @action="(id) => runCardAction(t, id)" />
      </PipelineStopPanel>

      <div v-if="!isCollapsed(t.task)" class="gwrap">
        <FactoryGraph
          :graph="t.graph"
          :show-stop-banner="t.readOnly || !t.stall"
          :loops-on="loopsOn"
          :arbitrating="t.arbitrating"
          :arbitrated="arbitratedNodes(t.graph)"
          @node="(n) => openStage(t, n)"
        />
      </div>

      <footer v-if="!isCollapsed(t.task) || !t.stall" class="strip">
        <div v-if="!isCollapsed(t.task)" class="strip__context">
          <div v-if="t.graph.fePort" class="strip__stand">
            <span class="chunk">
              <span class="sdot" :class="t.daemonAlive ? 'on' : 'off'" aria-hidden="true"></span> {{ translate('core.pipelineStend') }} </span>
            <div class="strip__links">
              <StandLink size="compact" data-context="pipeline-stand-link"
                         :href="sandboxUrl(t.graph.fePort, t.graph.serviceHost) || ''"> {{ translate('core.pipelineFront') }}{{ t.graph.fePort }}
              </StandLink>
              <StandLink v-if="t.graph.apiPort" size="compact" data-context="pipeline-stand-link"
                         :href="sandboxUrl(t.graph.apiPort, t.graph.serviceHost) || ''"> {{ translate('core.pipelineApi') }}{{ t.graph.apiPort }}
              </StandLink>
            </div>
          </div>
          <!-- Стенд ещё строится: живой прогресс сборки песочницы из t*.stage -->
          <span v-else-if="t.graph.sandbox" class="chunk building">
            <UiSpinner decorative /> {{ translate('core.pipelineStendStroitsya') }} {{ t.graph.sandbox.step }}/{{ t.graph.sandbox.total }} · {{ t.graph.sandbox.label }}
          </span>
          <span v-if="loopList(t.graph).length" class="chunk warn"> {{ translate('core.pipelineVozvraty') }} {{ loopList(t.graph).join(', ') }}
          </span>
          <span v-if="t.graph.halted && !t.stall" class="chunk halted"> {{ translate('core.pipelineZastryalaNa') }} {{ stripEmoji(t.graph.nodes[t.graph.halted]?.[1]) || t.graph.halted }}
          </span>
        </div>
        <PipelineCardActions
          v-if="!t.stall"
          class="strip__actions"
          :actions="cardActions(t)"
          @action="(id) => runCardAction(t, id)"
        />
      </footer>
    </article>

    <!-- Таймеры вне фабрики: активные задачи B24, которых нет на конвейере -->
    <section v-if="outsideTimers.length" class="outside">
      <h3 class="ttl">{{ translate('core.pipelineTaymerIdetVneFabriki') }}</h3>
      <div v-for="t in outsideTimers" :key="t.id" class="orow">
        <span class="oid mono">#{{ t.id }}</span>
        <UiButton
          class="otitle"
          data-role="pipeline-title"
          variant="text"
          @click="ui.openTask(t.id)"
        >
          {{ t.title }}
        </UiButton>
        <span class="otimer mono">⏱ {{ secToHMS(outsideElapsed(t)) }}</span>
      </div>
    </section>

    <!-- Модалка этапа (клик по узлу графа): инфо + управление -->
    <UiDialog
      :open="Boolean(stage)"
      class="smodal ui-workspace"
      data-role="pipeline-stage"
      data-ui-workspace
      size="workspace"
      :label="stage?.label || translate('core.pipelineEtapKonveyera')"
      initial-focus="#stage-modal-title"
      :body-inset="false"
      fade-only
      @update:open="onStageDialogOpenChange"
    >
      <div class="stage-detail">
        <div class="sh">
          <UiPaneHeader inset="content" data-ui-detail-header>
            <template #title>{{ translate('core.stageWorkspace') }}</template>
            <template #meta><span class="stage-key mono">{{ stage!.key }}</span></template>
            <template #actions>
              <UiIconButton
                data-context="pipeline-stage-close"
                :label="translate('core.pipelineZakrytEtap')"
                v-tooltip="translate('core.pipelineZakrytEsc')"
                @click="closeStage()"
              >
                ✕
              </UiIconButton>
            </template>
          </UiPaneHeader>
          <div class="sheading">
            <h3 id="stage-modal-title" tabindex="-1">{{ stage!.label }}</h3>
          </div>
        </div>

        <!-- Контекст этапа повторяет сведения задачи: состояние и исполнитель под
             названием. Шапка с закрытием не растёт вместе с этими метаданными. -->
        <div id="stage-task-context" class="stage-context">
          <div class="shead-state">
            <span class="sbadge" :class="stageArbitrating ? 'arb' : stage!.status">{{
              stageGlmDecision ? translate('core.chatZhdetOtveta')
                : stageArbitrating ? translate('core.pipelineArbitrRazbiraet') : stageStatusHint(stage!)
            }}</span>
            <span v-if="stageActivity" class="smchip jf" :class="{ on: stageActivity.journalFresh }">{{
              agentActivityLabel(stageActivity)
            }}</span>
            <span v-if="stage!.meta.runner" class="shead-executor">
              {{ runnerNodeLabel(stage!.meta.runner) }}
              <span class="shead-model mono">{{ runnerModelEffortLabel(stage!.meta.runner) }}</span>
            </span>
          </div>
          <div class="stage-task-context">
            <span class="stage-context-label">{{ translate('core.chatOptionTask') }} <b class="mono">#{{ stage!.task }}</b></span>
            <span v-if="stageTaskTitle" class="stage-task-title" v-tooltip="stageTaskTitle">{{ stageTaskTitle }}</span>
            <span v-else-if="canLoadTrackerTitle" class="stage-task-title muted">
              {{ translate('core.pipelineNazvanieZagruzhaetsya') }}
            </span>
          </div>
          <div class="stage-stand-context">
            <span class="stage-context-label">{{ translate('core.pipelineStend2') }}</span>
            <template v-if="stageGraph?.fePort">
              <StandLink class="stage-stand-link" :href="sandboxUrl(stageGraph.fePort, stageGraph.serviceHost) || ''"> {{ translate('core.pipelineFront2') }} <b class="mono">:{{ stageGraph.fePort }}</b> <span aria-hidden="true">↗</span>
              </StandLink>
              <StandLink v-if="stageGraph.apiPort" class="stage-stand-link" :href="sandboxUrl(stageGraph.apiPort, stageGraph.serviceHost) || ''">
                API <b class="mono">:{{ stageGraph.apiPort }}</b> <span aria-hidden="true">↗</span>
              </StandLink>
            </template>
            <span v-else-if="stageGraph?.sandbox" class="stage-stand-state building">
              <UiSpinner decorative /> {{ translate('core.pipelineStroitsya') }} {{ stageGraph.sandbox.step }}/{{ stageGraph.sandbox.total }} · {{ stageGraph.sandbox.label }}
            </span>
            <span v-else class="stage-stand-state">{{ translate('core.pipelineNePodnyat') }}</span>
          </div>
        </div>

        <div v-if="stageGlmDecision" :inert="stageGlmAnswering">
          <ChatQuestion v-if="stageGlmDecision.kind === 'question'" :req="stageGlmDecision.request"
            @answer="(answers) => answerStageGlmDecision({ answers })"
            @skip="answerStageGlmDecision({ answers: [] })" />
          <ChatPermission v-else :req="stageGlmDecision.request" :accepts-comment="false"
            @answer="(allow) => answerStageGlmDecision({ allow })" />
          <p v-if="stageGlmError" role="alert">{{ stageGlmError }}</p>
        </div>

        <!-- Идущий разбор виден плашкой на каждой вкладке, кроме самой вкладки арбитра:
             там статус уже принадлежит его шапке, и вторая копия над вкладками не нужна. -->
        <div v-if="stageArbitrating && stageTab !== 'arbiter'"
             class="sarbrun sarbnode">
          <span class="sarbspin" aria-hidden="true"></span>
          <span class="sarbtxt">{{ translate('core.pipelineArbitrRazbiraetEtuOstanovku') }}</span>
          <span class="sarbmeta mono">{{ arbiterRunLabel(stageArbitrating) }}</span>
        </div>

        <div class="stage-navigation">
          <UiTabs v-model="stageTab" :label="translate('core.stageSections')">
            <!-- Содержимое этапа остаётся главной вкладкой при любой остановке: причина,
                 находки и возврат на этот же этап видны сразу. Арбитр — дополнение рядом. -->
            <UiTab data-context="pipeline-stage-tab" id="stage-result-tab"
                   value="result" controls="stage-result-panel">
              {{ translate('core.stageResult') }}
            </UiTab>
            <UiTab data-context="pipeline-stage-tab" v-if="stageUsesConversation" id="stage-arbiter-tab"
                   value="arbiter" controls="stage-arbiter-panel">
              {{ translate('core.stageArbiterTab') }}
            </UiTab>
            <UiTab data-context="pipeline-stage-tab" v-if="stage!.meta.runner" id="stage-executors-tab"
                   value="executors" controls="stage-executors-panel">
              {{ translate('core.stageExecutors') }}
              <span class="stage-tab-count">{{ stageRunnerOptions.length }}</span>
            </UiTab>
            <UiTab data-context="pipeline-stage-tab" id="stage-activity-tab"
                   value="activity" controls="stage-activity-panel">
              {{ translate('core.stageActivity') }}
            </UiTab>
          </UiTabs>
          <span v-if="stage!.readOnly" class="stage-readonly">{{ translate('core.stageReadOnly') }}</span>
        </div>

        <!-- Разбор арбитра — своя вкладка рядом с содержимым этапа, а не замена результата:
             раньше она занимала первую вкладку целиком, и человек вставшего узла не видел
             ни причины остановки, ни кнопки возврата на этот же этап. -->
        <div v-if="stageUsesConversation && stageTab === 'arbiter'" id="stage-arbiter-panel"
             class="sconversation" role="tabpanel" aria-labelledby="stage-arbiter-tab">
          <ArbiterConversation :task="String(stage!.task)" :node="stage!.id"
                               :conversation-id="stageConversationId" :legacy-card="stageArbiterCard"
                               :arbitrating="stageArbitrating"
                               :history="stageGraph?.arbiterConversations"
                               @current-stop="openStallStage(stageTask!)" />
        </div>
        <div v-else class="sworkspace"
             :class="{ 'main-only': !stageHasRail || stageTab !== 'result',
                       'rail-only': stageHasRail && !stageHasMain && stageTab === 'result' }">
          <!-- Управление стоит первым в DOM: в мобильной колонке решение человека не
               прячется под длинной телеметрией. На широком экране CSS ставит его справа. -->
          <aside v-if="stageHasRail" v-show="stageTab === 'result'" class="srail">
            <div class="stage-rail-heading">{{ translate('core.stageDecision') }}</div>
            <!-- Ситуация: чем закончился заход и что от человека нужно. Стоит В ОДНОЙ
                 колонке с решением и прямо над ним — это его условие, а не справка.
                 Раньше причина занимала три полосы шапки, у каждой был свой потолок высоты
                 и свой скролл: замер модалки 1230x898 показал 409 px преамбулы против 430 px
                 рабочей области, причём «почему этап остановился» обрезалось посреди фразы. -->
            <div v-if="stageHasSituation" class="sect situation-sect">
              <div class="secth">{{ translate('core.stageSummary') }}</div>
              <!-- Разбор арбитра здесь — ПРИЗНАК со входом, а не текст: узел отвечает на
                   вопрос «чем занят исполнитель и чем кончился заход», разбор — на «что мне
                   решить». Признак стоит у всякой остановки с арбитром: без карточки он
                   называет честное «ещё не разбирал», чужой разбор не выдаётся за этот узел. -->
              <div v-if="stageUsesConversation" class="sarbnote sarbopen" :class="stageArbiterCard?.verdict">
                <span class="sarbicon" aria-hidden="true">⚖</span>
                <span class="sarbnote-text">{{ stageArbiterNote }}</span>
                <UiButton
                  class="sarbmore"
                  data-role="pipeline-stage-arbiter-open"
                  variant="text"
                  tone="warning"
                  @click="openArbiterFromStage()"
                > {{ translate('core.pipelineRazborIReshenie') }} </UiButton>
              </div>
              <div v-if="stage!.meta.stall" class="scomment failed">
                <span class="sclbl">{{ translate('core.pipelinePochemuEtapOstanovilsya') }}</span>
                <b>{{ stage!.meta.stall.title }}</b>
                <div>{{ stage!.meta.stall.hint }}</div>
              </div>
              <!-- Что узел СКАЗАЛ, закрывая заход: типизированные находки с якорями на файлы.
                   Блокирующие уезжают отсюда, когда ниже стоит форма возврата: там у каждой
                   своё поле ответа, и вторая копия того же текста показывала человеку один
                   вопрос дважды на одном экране. Текст пишет агент, поэтому только
                   интерполяция: `v-html` здесь запрещён. -->
              <div
                v-if="verdictFindings.length && !stage!.meta.bootstrapStop"
                class="sverdict"
                :class="{ human: stage!.meta.verdict!.stop === 'human' && !verdictDeferredOnly }"
              >
                <div class="svhead">
                  <span class="sclbl">{{ verdictLabel(stage!.meta.verdict!, verdictDeferredOnly) }}</span>
                </div>
                <ul class="svlist">
                  <li
                    v-for="(f, i) in verdictFindings"
                    :key="f.id || i"
                    :class="f.severity"
                  >
                    <span v-if="f.anchor" class="svanchor mono" v-tooltip="f.anchor">{{ shortAnchor(f.anchor) }}</span>
                    <span class="svsum">{{ f.summary }}</span>
                  </li>
                </ul>
                <div v-if="stage!.meta.verdict!.omitted" class="svmore"> {{ translate('core.pipelineIEsche') }} {{ stage!.meta.verdict!.omitted }} {{ translate('core.pipelineOstalnyeVZhurnalePopytki') }} </div>
              </div>
              <div v-if="stage!.meta.comment" class="snotices">
                <div
                  class="scomment"
                  :class="{ failed: ['skipbad', 'stall'].includes(stage!.status) }"
                >
                  <span class="sclbl">{{ stageCommentLabel(stage!) }}</span>
                  {{ stage!.meta.comment }}
                </div>
              </div>
            </div>

            <BootstrapDecision
              v-if="stage!.meta.bootstrapStop && !stageTask?.readOnly"
              :task="stageTask!.task"
              :profile="stageTask!.profile"
              :attempt="stageTask!.attempt == null ? undefined : String(stageTask!.attempt)"
              :stop="stage!.meta.bootstrapStop"
              :running="stageTask!.daemonAlive"
              @changed="load"
            />
            <DeferredFindings
              v-if="stage!.id === 'gate_accept' && !stage!.readOnly"
              :task="stage!.task"
              :profile="stageTask?.profile"
              :attempt="stageTask?.attempt == null ? undefined : String(stageTask.attempt)"
              @ready="stageFindingsReady = $event"
            />

            <!-- Ворота: принять/отклонить. Поле пояснения принадлежит ОТКЛОНЕНИЮ и
                 раскрывается по кнопке: при принятии текст никуда не уходит. -->
            <div v-if="gateDecidable" class="sect gate-sect">
              <div class="secth">{{ translate('core.pipelineVorotaTvoeReshenie') }}</div>
              <!-- Что арбитр решил за человека по дороге. Ворота — единственная точка его
                   контроля, а карточка разбора живёт в плашке ОСТАНОВКИ, которой здесь нет.
                   Без этой сводки он принимал бы план и результат, не зная, какие развилки
                   закрыли без него. Первым идёт решение о границе задачи: оно требует
                   проверки сильнее, чем снятый технический тупик. -->
              <div v-if="gateArbiterLog.length" class="gwal">
                <div class="gwalh">{{ translate('core.pipelineReshenoArbitromPokaTebya') }}</div>
                <div v-for="(row, i) in gateArbiterLog" :key="i" class="gwrow" :class="row.verdict">
                  <span class="gwtag">{{ row.verdict === 'deferred' ? translate('core.pipelineZaTebya') : translate('core.pipelineTupik') }}</span>
                  <span class="gwwhat">{{ row.card!.what }}</span>
                </div>
                <p class="gate-hint">{{ translate('core.pipelineNeSoglasenOtkloniVorota') }}</p>
              </div>
              <template v-if="gateRejecting">
                <label class="gate-lbl" for="gate-note">{{ translate('core.pipelineChtoDorabotat') }}</label>
                <UiTextarea
                  id="gate-note"
                  ref="gateNoteEl"
                  v-model="gateComment"
                  data-role="pipeline-stage-note"
                  rows="6"
                  :placeholder="translate('core.pipelineChtoNeTakI')"
                />
                <p class="gate-hint">{{ translate('core.pipelineTekstStanetZadaniemAgentu') }}</p>
                <div class="gbtns">
                  <UiButton
                    class="btn bad"
                    tone="danger"
                    variant="solid"
                    :loading="stageBusy === 'gate'"
                    :disabled="Boolean(stageBusy)"
                    :loading-label="translate('core.pipelineOtpravlyayuNaDorabotku')"
                    @click="gateDecide('reject')"
                  > {{ translate('core.pipelineOtpravitNaDorabotku') }} </UiButton>
                  <UiButton
                    class="btn"
                    :disabled="Boolean(stageBusy)"
                    @click="cancelGateReject()"
                  > {{ translate('core.cancel') }} </UiButton>
                </div>
              </template>
              <template v-else>
                <p class="gate-hint">{{ translate('core.pipelinePrinyatMarshrutPoydetDalshe') }}</p>
                <div class="gbtns">
                  <UiButton
                    class="btn good"
                    tone="success"
                    variant="solid"
                    :loading="stageBusy === 'gate'"
                    :disabled="Boolean(stageBusy) || (stage!.id === 'gate_accept' && !stageFindingsReady)"
                    :loading-label="translate('core.pipelinePrinimayuReshenie')"
                    @click="gateDecide('approve')"
                  > {{ translate('core.pipelinePrinyat') }} </UiButton>
                  <UiButton
                    class="btn bad"
                    tone="danger"
                    variant="solid"
                    :disabled="Boolean(stageBusy)"
                    @click="startGateReject()"
                  > {{ translate('core.pipelineOtklonit') }} </UiButton>
                </div>
              </template>
            </div>

            <!-- Возврат на узел. Своя секция рядом с отправляющей его кнопкой. -->
            <div v-if="stageHasRewind" class="sect rewind-sect">
              <div class="rewind-heading">
                <span class="rewind-symbol" aria-hidden="true">↶</span>
                <div>
                  <div class="secth">{{ translate('core.stageRestartTitle') }}</div>
                  <span class="rewind-caption">{{ translate('core.stageRestartCaption') }}</span>
                </div>
              </div>
              <p class="gate-hint">{{ translate('core.stageRestartHint') }}</p>
              <!-- Вопросы узла — своими полями. Агент вернул их СТРУКТУРНО (у каждого свой
                   id и формулировка), а ответить можно было только сплошным текстом: человек
                   руками восстанавливал нумерацию, а агент получал сплошняк вместо ответа,
                   привязанного к его же вопросу. Поля появляются только у блокирующих
                   находок: отложенные вопросом к человеку не являются. -->
              <div v-if="rewindQuestions.length" class="rwq">
                <div class="rwqhead">{{ translate('core.pipelineOtvetyNaVoprosyUzla') }}</div>
                <div v-for="(q, i) in rewindQuestions" :key="q.id" class="rwqitem">
                  <label class="rwqlbl" :for="`rwq-${i}`">
                    <span class="rwqnum">{{ i + 1 }}</span>
                    <span class="rwqsum">
                      {{ q.summary }}
                      <!-- Якорь ушёл сюда вместе с самой находкой: без него человек знает,
                           ЧТО не так, но не знает где, а второго списка находок больше нет. -->
                      <span v-if="q.anchor" class="svanchor mono" v-tooltip="q.anchor">{{ shortAnchor(q.anchor) }}</span>
                    </span>
                  </label>
                  <UiTextarea
                    :id="`rwq-${i}`"
                    v-model="rewindAnswers[q.id]"
                    data-role="pipeline-stage-note"
                    rows="2"
                    :placeholder="translate('core.pipelineOtvetNaEtotVopros')"
                  />
                </div>
              </div>
              <label v-if="rewindQuestions.length" class="rwqlbl rwqfree" for="rewind-free"> {{ translate('core.pipelineChtoEscheSkazatAgentu') }} </label>
              <UiTextarea
                id="rewind-free"
                v-model="rewindComment"
                data-role="pipeline-stage-note"
                :rows="rewindQuestions.length ? 4 : 5"
                :placeholder="rewindQuestions.length
                  ? translate('core.pipelineNeobyazatelnoOstalnoePoZadache')
                  : translate('core.pipelineUkazanieAgentuChtoSdelat')"
              />
              <UiButton
                class="btn play"
                tone="warning"
                variant="solid"
                block
                :loading="stageBusy === 'force'"
                :disabled="Boolean(stageBusy)"
                :loading-label="translate('core.pipelineVozvraschayuKonveyer')"
                @click="forceStatus('running')"
              >
                {{ translate('core.stageRestartAction') }}
              </UiButton>
              <!-- Перепривязка рантайма: этап отразил отказ среды из-за устаревшего
                   инструмента закреплённой поставки. Снятие закрепления включает
                   свежий инструмент на следующем запуске этой же попытки. -->
              <UiButton
                class="btn rebind"
                variant="outline"
                block
                :loading="rebindBusy"
                :disabled="Boolean(stageBusy)"
                :loading-label="translate('core.pipelineSnimayuZakreplenie')"
                @click="rebindRuntime"
              > {{ translate('core.pipelinePereprivyazatRantaym') }} </UiButton>
              <p class="gate-hint"> {{ translate('core.pipelinePopytkaZakreplenaZaPostavkoy') }} </p>
            </div>
          </aside>

          <main v-if="stageHasMain || stageTab !== 'result' || !stageHasRail" class="smain">
            <div v-show="stageTab === 'result'" id="stage-result-panel" class="stage-tab-panel"
                 role="tabpanel" aria-labelledby="stage-result-tab">
              <div v-if="!stageDoc" class="stage-section-heading">
                <h4>{{ stage!.status === 'done' ? translate('core.stageCompleted') : stage!.label }}</h4>
              </div>
              <!-- Телеметрия захода: время, длительность, расход. Живёт рядом с исполнителем,
                   которому принадлежит, а не полосой в шапке — вопрос «что от меня хотят»
                   она не решает, а место занимала всегда, даже когда сообщать было нечего. -->
              <div v-if="stageHasMeta" class="smeta" :aria-label="translate('core.pipelinePokazateliEtapa')">
                <span v-if="stage!.meta.at" class="smchip mono">{{ stage!.meta.at.slice(11, 16) || stage!.meta.at }}</span>
                <span v-if="stage!.meta.dur != null" class="smchip">{{ stage!.meta.dur }} {{ translate('settings.min') }}</span>
                <!-- Ноль субагентов не сообщает ничего: заход без них — обычное дело, а чип
                     ради нуля занимал всю полосу метаданных. То же правило, что у отказов прав. -->
                <span v-if="stage!.meta.fanout" class="smchip">{{ stage!.meta.fanout }} {{ translate('core.pipelineSubag') }}</span>
                <!-- Отказ политики прав показываем ТОЛЬКО когда он был: ноль и «не знаем»
                     одинаково означают «беспокоиться не о чем», а нулевой чип в каждой строке
                     обесценил бы ненулевой. Он предупреждает о подмене проверки: агент, которому
                     запретили нужный запуск, склонен подобрать похожий и выдать его результат за
                     доказательство. -->
                <span v-if="stage!.meta.denials" class="smchip failed"
                  v-tooltip="translate('core.pipelineOtkazovPolitikiPravVnutri')">
                  {{ stage!.meta.denials }} {{ translate('core.pipelineOtkazPrav') }}</span>
                <span v-if="stage!.meta.tokens" class="smchip mono">{{ stage!.meta.tokens.toLocaleString(uiLocale) }} {{ translate('core.pipelineTok') }}</span>
                <span v-if="stage!.meta.fails" class="smchip failed">{{ stage!.meta.fails }} {{ translate('core.pipelineVozvr') }}</span>
                <span v-if="stage!.sub" class="smchip">{{ stage!.sub }}</span>
                <span v-if="stage!.meta.verdict?.reviewed?.length" class="smchip"
                  v-tooltip="stage!.meta.verdict!.reviewed.join('\n')"> {{ translate('core.pipelineProsmFaylov') }} {{ stage!.meta.verdict!.reviewed.length }}</span>
              </div>

              <!-- Документ этапа: план у ворот плана, диагноз у ворот причины, отчёт на приёмке -->
              <div v-if="stageDocLoading" class="sect content-sect">
                <div class="secth">{{ translate('core.stageDocument') }}</div>
                <UiLoadingState :label="translate('core.stageDocument')" variant="document">
                  <UiSkeletonLayout layout="text" :header="false" />
                </UiLoadingState>
              </div>
              <div v-else-if="stageDoc" class="sect content-sect document-sect">
                <StageDocument
                  v-model:open="stageDocOpen"
                  :text="stageDoc"
                  :title="translate(NODE_DOC[stage!.id] === 'plan'
                    ? 'core.stagePlanDocument' : 'core.stageDocument')"
                />
              </div>
              <div v-if="!stageDoc && !stageDocLoading" class="stage-empty">
                <span class="stage-empty-symbol" aria-hidden="true">≡</span>
                <h4>{{ translate('core.stageNoDocument') }}</h4>
                <p>{{ translate('core.stageNoDocumentHint') }}</p>
              </div>
            </div>

            <div v-show="stageTab === 'executors'" id="stage-executors-panel" class="stage-tab-panel"
                 role="tabpanel" aria-labelledby="stage-executors-tab">
              <!-- Выбор исполнителя этапа + та runner-chain, по которой движок принимает решение. -->
              <div v-if="stage!.meta.runner" class="sect runner-sect">
                <!-- Главное действие узла: выбрать исполнителя одним кликом, не закрывая модалку. -->
                <div v-if="!stage!.readOnly && stageRunnerOptions.length" class="runner-override">
                  <div class="runner-picks" role="group" :aria-label="translate('core.stageExecutors')">
                    <UiSelectableRow
                      v-for="id in stageRunnerOptions"
                      :key="id"
                      data-context="pipeline-executor"
                      data-role="pipeline-runner"
                      :selected="id === stageRunnerActive"
                      :pressed="id === stageRunnerActive"
                      :aria-busy="runnerPending === id"
                      :disabled="Boolean(stageBusy && stageBusy !== 'runner-options')"
                      @select="pickStageRunner(id)"
                    >
                      <span class="executor-tile-label">
                        <span class="executor-tile-icon" aria-hidden="true">
                          <ProviderIcon :provider="{ id, name: providerLabel(id) }" :size="17" equal-height />
                        </span>
                        <span>{{ providerLabel(id) }}</span>
                      </span>
                      <UiSpinner v-if="runnerPending === id" decorative />
                      <span v-else-if="id === stageRunnerActive" class="executor-check" aria-hidden="true">✓</span>
                    </UiSelectableRow>
                  </div>
                  <span id="stage-executor-preview" class="ui-visually-hidden">
                    {{ translate('core.stageSettingsScope') }}
                  </span>
                  <p v-if="runnerSettingsLoading" class="runner-hint" role="status">
                    {{ translate('core.stageSettingsLoading') }}
                  </p>
                  <UiInlineMessage v-if="runnerSettingsError" tone="danger">
                    {{ runnerSettingsError }}
                  </UiInlineMessage>
                  <UiButton v-if="runnerSettingsError && !runnerSettings" variant="text"
                            @click="retryRunnerSettings">
                    {{ translate('core.stageSettingsRetry') }}
                  </UiButton>
                  <p v-if="runnerSettings && !runnerSettings.models.length" class="runner-hint">
                    {{ translate('core.stageSettingsEmpty') }}
                  </p>
                  <p v-if="runnerSettingsInvalid" class="runner-hint" role="alert">
                    {{ runnerSettingsHint(runnerSettingsInvalid) || translate('core.stageSettingsInvalid') }}
                  </p>
                  <StageExecutorFields
                    v-if="stageRunnerOptions.includes(stageRunnerActive)"
                    :key="stageRunnerActive"
                    :runner="stage!.meta.runner"
                    :provider="stageRunnerActive"
                    :options="runnerSettings"
                    :draft="runnerDraft"
                    :editable="!runnerSettingsLoading && !stageBusy && Boolean(runnerSettings?.models.length)"
                    description-id="stage-executor-preview"
                    @model="setRunnerParameter('model', $event)"
                    @effort="setRunnerParameter('effort', $event)"
                    @speed="setRunnerParameter('speed', $event)"
                  />
                  <div v-if="runnerDraft?.primary || stage!.meta.runner.source === 'task-stage'"
                       class="runner-override-row">
                    <UiButton
                      class="btn runner-reset"
                      data-role="pipeline-compact-action"
                      variant="text"
                      tone="warning"
                      :disabled="Boolean(stageBusy)"
                      @click="setStageRunner('')"
                    > {{ translate('settings.reset') }} </UiButton>
                  </div>
                  <p v-if="stageRunnerLive && runnerConfirmed" class="runner-hint">
                    {{ translate('core.stageSettingsFuture', {
                      model: runnerConfirmedModel,
                      effort: runnerConfirmed.effective.effort || ''
                    }) }}
                  </p>
                  <p v-if="stageRunnerLive && runnerConfirmedActual?.speed" class="runner-hint">
                    {{ translate('core.stageSpeedRequested') }} · {{ chatSpeedLabels[runnerConfirmedActual.speed] }}
                  </p>
                  <p v-if="stageRunnerLive && runnerConfirmedActual?.speedWarning" class="runner-hint" role="alert">
                    {{ translate('core.stageSpeedProfileFallback') }}
                  </p>
                  <p v-if="stageRunnerLive && runnerNextSpeed" class="runner-hint">
                    {{ translate('core.stageSpeedNext', runnerNextSpeed) }}
                  </p>
                  <p v-if="runnerSpeedForecast" class="runner-hint">
                    {{ translate('core.stageSpeedProfileForecast', { value: chatSpeedLabels[runnerSpeedForecast] }) }}
                  </p>
                  <div v-if="stageRunnerLive || runnerSettingsError && runnerSettingsDirty"
                       class="runner-settings-actions">
                    <UiButton v-if="runnerSettingsError && runnerSettingsDirty"
                              :disabled="runnerSettingsDisabled" @click="applyRunnerSettings('next')">
                      {{ translate('core.stageSettingsRetrySave') }}
                    </UiButton>
                    <UiButton v-if="stageRunnerLive" tone="warning" :disabled="runnerSettingsDisabled"
                              @click="applyRunnerSettings('restart')">
                      {{ translate('core.stageSettingsRestart') }}
                    </UiButton>
                  </div>
                  <p v-if="runnerConfirmed?.receipt?.reason" role="alert">
                    {{ translate('core.stageSettingsSaved') }}: {{ runnerConfirmed.receipt.reason }}
                  </p>
                  <p v-if="stage!.status === 'run' && !stage!.daemonAlive" class="runner-hint"> {{ translate('core.pipelineProgonOstanovlenVybrannyyIspolnitel') }} </p>
                </div>
                <!-- Цепочка остаётся одной справочной строкой под выбором исполнителя. -->
                <div class="runner-chain">
                  <span class="runner-chain-lbl">{{ translate('core.stageSettingsPolicyChain') }}</span>
                  <template v-for="(id, i) in stage!.meta.runner.chain" :key="id">
                    <span v-if="i" class="runner-arrow">→</span>
                    <span class="runner-hop"
                          :class="{ actual: id === stage!.meta.runner.actual, reserve: i > 0 }"
                          v-tooltip="i
                            ? translate('core.pipelineRezervPodhvatitEtapEsli')
                            : translate('core.pipelineOsnovnoyIspolnitel')">
                      {{ providerLabel(id) }}
                      <small v-if="runnerModelEffortLabel(stage!.meta.runner, id)">{{ runnerModelEffortLabel(stage!.meta.runner, id) }}</small>
                    </span>
                  </template>
                </div>
                <div v-if="stage!.meta.runner.actual" class="runner-current"
                     :class="{ switched: stage!.meta.runner.switched }"> {{ translate('core.pipelineSeychas') }} <b>{{ runnerNodeLabel(stage!.meta.runner) }}</b>
                  <span v-if="stage!.meta.runner.reason"> · {{ runnerReasonLabel(stage!.meta.runner.reason) }}</span>
                </div>
                <div v-if="!stage!.readOnly && stageRunnerLive && !runnerSettings && !runnerSettingsLoading"
                     class="runner-switches">
                  <UiButton
                    v-for="id in stage!.meta.runner.chain.filter((x) => x !== stage!.meta.runner!.actual)"
                    :key="id"
                    class="btn runner-switch"
                    tone="warning"
                    variant="outline"
                    :loading="stageBusy === 'runner-switch'"
                    :disabled="Boolean(stageBusy)"
                    :loading-label="translate('core.pipelinePereklyuchayuNaProviderlabelid', { providerLabelid: providerLabel(id) })"
                    @click="switchRunner(id)"
                  > {{ translate('core.pipelinePereklyuchitSeychasNa') }} {{ providerLabel(id) }}
                  </UiButton>
                </div>
              </div>

            </div>

            <div v-show="stageTab === 'activity'" id="stage-activity-panel" class="stage-tab-panel"
                 role="tabpanel" aria-labelledby="stage-activity-tab">
              <div class="stage-section-heading">
                <h4>{{ translate('core.stageActivityTitle') }}</h4>
              </div>
              <div v-if="!stageActivity?.live && !stageActivity?.tail?.length
                         && !stage!.meta.runner?.attempts?.length" class="stage-empty">
                <span class="stage-empty-symbol" aria-hidden="true">⋯</span>
                <h4>{{ translate('core.stageNoActivity') }}</h4>
                <p>{{ translate('core.stageNoActivityHint') }}</p>
              </div>
              <div v-if="stage!.meta.runner?.attempts?.length" class="runner-attempts">
                <div class="runner-attempt-title">{{ translate('core.pipelinePopytkiZapuska') }}</div>
                <div v-for="a in stage!.meta.runner!.attempts" :key="a.id" class="runner-attempt">
                  <span class="mono">#{{ a.epoch ?? '—' }}</span>
                  <b>{{ providerLabel(a.runner) }}</b>
                  <span v-if="runnerAttemptModelLabel(a)" class="runner-attempt-model mono">{{ runnerAttemptModelLabel(a) }}</span>
                  <span v-if="attemptCostLabel(a)" class="runner-attempt-cost mono"
                        v-tooltip="attemptCostTitle(a)">{{ attemptCostLabel(a) }}</span>
                  <span class="runner-result" :class="{
                    success: a.result === 'ok',
                    switched: a.result === 'manual_switch',
                    failed: a.result && !['ok', 'manual_switch'].includes(a.result),
                    'runner-result-detail': Boolean(a.failureDetail) || a.result === 'unknown',
                  }">
                    {{ a.failureDetail || attemptResultLabel(a.result, a.rc) }}
                  </span>
                </div>
              </div>
              <!-- Живая лента действий агента (для идущего этапа) -->
              <div v-if="stage!.status === 'run' && stageActivity?.live" class="sect content-sect">
                <div class="secth"><span class="live-dot"></span> {{ translate('core.pipelineAgentSeychas') }}</div>
                <div v-if="stageActivity.live.actions.length" class="live-feed" ref="liveFeed">
                  <div v-for="(a, i) in stageActivity.live.actions" :key="i" class="lf-row" :class="a.status">
                    <span class="lf-icon">{{ liveIcon(a) }}</span>
                    <span class="lf-body">
                      <template v-if="a.type === 'tool' || a.type === 'subagent'">
                        <span class="lf-name">{{ a.name }}</span>
                        <span v-if="a.desc" class="lf-desc">{{ a.desc }}</span>
                        <span v-if="a.type === 'subagent' && a.tokens" class="lf-sub mono">{{ (a.tokens / 1000).toFixed(1) }}{{ translate('core.pipelineKTok') }} {{ a.tools }} {{ translate('core.pipelineInstr') }}{{ a.lastTool ? translate('core.pipelineLasttool', { lastTool: a.lastTool }) : '' }}</span>
                      </template>
                      <template v-else>
                        <span class="lf-text">{{ a.text }}</span>
                      </template>
                    </span>
                    <span class="lf-st" :class="a.status">{{ a.status === 'run' ? '●' : a.status === 'error' ? '✗' : '✓' }}</span>
                  </div>
                </div>
                <p v-else class="muted small">{{ translate('core.pipelineOzhidanieDeystviyAgenta') }}</p>
                <div v-if="stageActivity.live.model" class="lf-model mono">{{ stageActivity.live.model }}</div>
              </div>

              <!-- Журнал этапов (stages.log) — сворачиваемый -->
              <div v-if="stage!.status === 'run' && stageActivity?.tail?.length" class="sect content-sect">
                <UiDisclosureButton
                  class="stage-disclosure"
                  data-role="pipeline-section-disclosure"
                  controls="pipeline-stage-log"
                  density="compact"
                  :open="stageLogOpen"
                  @update:open="stageLogOpen = $event"
                > {{ translate('core.pipelineZhurnalEtapov') }} <span class="muted small" style="margin-left:auto">{{ stageActivity.tail.length }}</span>
                </UiDisclosureButton>
                <div v-if="stageLogOpen" id="pipeline-stage-log" class="log">
                  <div v-for="(l, i) in stageActivity.tail" :key="i" class="logline"><span class="mono muted">{{ l.ts.slice(11) }}</span> {{ l.event }}</div>
                </div>
              </div>

            </div>
          </main>
        </div>

      </div>
      <template #footer-status>
        <span class="sactions-context">
          <span class="stage-footer-dot" :class="stageArbitrating ? 'arb' : stage!.status"
                aria-hidden="true"></span>
          {{ stageArbitrating ? translate('core.arbiterAnalyzing') : stageStatusHint(stage!) }}
        </span>
      </template>
      <template #footer>
        <!-- Задачу открываем поверх этапа: она нужна как справка, а не вместо узла.
             Нижняя модалка не закрывается, и человек возвращается к тому же этапу. -->
        <UiButton
          class="sactions-task"
          data-role="pipeline-stage-task-open"
          @click="ui.openTask(stage!.task)"
        > {{ translate('core.openTask') }} </UiButton>
        <OpenDiffButton :task-id="stage!.task" />
      </template>
    </UiDialog>

  </div>
    </div>
</template>

<script setup lang="ts">
import { chatSpeedLabels } from '../shared/chatSpeedLabels.ts';

import { boardSupportsTimer } from '../shared/trackerCapabilities.ts';
import ProviderIcon from '../shared/ProviderIcon.vue';
import StandLink from '../shared/browser/StandLink.vue';
import PipelineLoading from './PipelineLoading.vue';
import PipelinePhoneToolbar from './pipeline/PipelinePhoneToolbar.vue';

import DeferredFindings from './pipeline/DeferredFindings.vue';
import StageExecutorFields from './pipeline/StageExecutorFields.vue';
import {
  decodeStageRunnerOptions, stageRunnerSelectionError,
} from '../../../shared/pipeline/stageRunnerSettings.ts';
import type {
  StageRunnerOptions, StageRunnerSelection, StageRunnerApply,
} from '../../../shared/pipeline/stageRunnerSettings.ts';
import BootstrapDecision from './pipeline/BootstrapDecision.vue';
import ChatQuestion from './chat/ChatQuestion.vue';
import ChatPermission from './chat/ChatPermission.vue';
import type { ChatQuestion as GlmQuestion, ChatPermission as GlmApproval } from '../shared/chatContracts.ts';
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue';
import { api, ApiError } from '../shared/apiClient.ts';
import { isChatSpeed } from '../../../shared/chat/chatSpeed.ts';
import { isRecord } from '../../../shared/lib/objects.ts';
import { errorMessage } from '../../../shared/lib/errors.ts';
import {
  decodePipelineTasks, decodePipelineViewGraph, decodeFactoryRunners,
  decodePipelineActivity, decodePipelineReply,
} from '../shared/pipelineContracts.ts';
import type {
  PipelineViewTask, PipelineViewGraph, PipelineNotice, TaskObservation,
  NodeMetadata, NodeVerdict, ArbiterCard, PipelineActivity, PipelineReply,
} from '../shared/pipelineContracts.ts';
import type { BoardTask } from '../shared/boardContracts.ts';
import { boardAllRoleTasks } from '../shared/boardTimerTasks.ts';

type TaskId = string | number;
type BulkAction = 'resume' | 'stop';
type BulkScope = 'all' | 'project';

interface Stage {
  task: TaskId;
  profile?: string;
  attempt?: string | number | null;
  id: string;
  key: string;
  runnerKey: string;
  isGate: boolean;
  label: string;
  sub?: string;
  readOnly: boolean;
  daemonAlive: boolean;
  status: string;
  meta: NodeMetadata;
}
interface StageNode {
  id: string;
  label: string;
  subtitle?: string;
  status: string;
}

type StageAction = 'gate' | 'force' | 'runner-switch' | 'runner-options' | 'runner-override';

interface PendingStageAction {
  action: StageAction;
  runner?: string;
  selection?: StageRunnerSelection;
  options?: StageRunnerOptions;
  confirmed?: StageRunnerOptions | null;
  request?: StageRunnerApply;
  token?: symbol;
}

import { useSse } from '../composables/useSse.ts';
import { useUiContextSource } from '../composables/useUiContextSource.ts';
import { useUiStore } from '../stores/ui.ts';
import { useTasksStore } from '../stores/tasks.ts';
import { useBoardStore } from '../stores/board.ts';
import { useTrackersStore } from '../stores/trackers.ts';
import { liveTimerSec, pipelineWorkSec, secToHMS } from '../shared/format.ts';
import {
  alertDialog,
  confirmDialog,
  UiButton,
  UiInlineMessage,
  UiDialog,
  UiDisclosureButton,
  UiIconButton,
  UiPaneHeader,
  UiPopover,
  UiSpinner,
  UiSelectableRow,
  UiTextarea,
  UiTab,
  UiTabs,
  vTooltip,
  UiLoadingState,
  UiSkeletonLayout,
  t as translate,
  messageRef,
  uiLocale,
} from '../ui';
import { sandboxUrl } from '../shared/sandbox.ts';
import { agentActivityLabel, MANUAL_STOP_LABELS, silenceReason } from '../../../shared/pipeline/agentActivity.ts';
import { arbiterRunLabel, nodeIsArbitrated } from '../shared/arbiterRun.ts';
import { arbiterConversationApi } from '../shared/arbiterConversationApi.ts';
import { buildRewindNote, rewindQuestionsOf } from '../shared/rewindNote.ts';
// «Ждёт тебя» и подписи узлов — общие с чипом в навигации и оповещениями:
// цифра на чипе обязана сходиться с тем, что нарисовано на этой странице.
import { waitingReason, stripEmoji } from '../../../shared/pipeline/pipelineWait.ts';
import {
  pipelineBadgeSummary,
  pipelineTopbarItems,
} from '../shared/pipelineNavBadge.ts';
import {
  attemptCostLabel,
  attemptCostTitle,
  attemptResultLabel,
  providerLabel,
  runnerAttemptModelLabel,
  runnerModelEffortLabel,
  runnerNodeLabel,
  runnerReasonLabel,
} from '../shared/runnerDisplay.ts';
import ArbiterConversation from './pipeline/ArbiterConversation.vue';
import FactoryGraph from './pipeline/FactoryGraph.vue';
import PipelineStopPanel from './pipeline/PipelineStopPanel.vue';
import PipelineCardActions from './pipeline/PipelineCardActions.vue';
import StageDocument from './pipeline/StageDocument.vue';
import { graphStallView } from '../shared/graphStall.ts';
import type { PipelineCardAction, PipelineCardActionId } from '../shared/pipelineCardActions.ts';
import LoopStatus from './pipeline/LoopStatus.vue';
import OpenDiffButton from './OpenDiffButton.vue';

const ui = useUiStore();
const taskStore = useTasksStore();
const board = useBoardStore();
const trackers = useTrackersStore();
const canLoadTrackerTitle = computed(() => trackers.catalog?.externalId !== null);

const tasks = ref<PipelineViewTask[]>([]);
const error = ref<string | null>(null);
const loaded = ref(false);
const performanceLoading = ref(false);
const now = ref(Date.now());
const silenceWindow = ref(0);

// Тикет — обязательный вход route-прогона, поэтому его заголовок доступен и задачам
// без трекера. Живое название B24 оставляем приоритетным и только его делаем
// кликабельным: ручной тикет не должен открывать модалку несуществующей B24-задачи.
/**
 * Сохранённый список карточек проверяет контейнер до создания локального Set.
 * Ошибка JSON сохраняет прежний отказ, автоматического восстановления здесь нет.
 */
function collapsedCards(value: unknown): TaskId[] {
  if (!Array.isArray(value) || !value.every((id) => typeof id === 'string' || typeof id === 'number')) {
    throw new TypeError(translate('core.coreNevernyySpisokSvernutyhKartochek'));
  }

  return value;
}

function trackerTitle(taskNum: TaskId) {
  return canLoadTrackerTitle.value ? taskStore.title(taskNum) : null;
}


/**
 * Показывает живой заголовок B24 с запасным названием ручного тикета.
 * Числовой вход сначала связывается с текущим списком конвейера.
 */
function title(taskOrNum: PipelineViewTask | TaskId) {
  const taskNum = typeof taskOrNum === 'object' ? taskOrNum.task : taskOrNum;
  const task = typeof taskOrNum === 'object'
    ? taskOrNum
    : tasks.value.find((item) => Number(item.task) === Number(taskNum));

  return trackerTitle(taskNum) || task?.title || null;
}

const boardTasksById = computed(() => {
  const map = new Map<number, BoardTask>();

  for (const task of boardAllRoleTasks(board.data)) {
    const id = Number(task.id);

    if (!map.has(id)) {
      map.set(id, task);
    }
  }

  return map;
});

function boardTask(t: PipelineViewTask) {
  return boardTasksById.value.get(Number(t.task));
}

/**
 * Не превращаем отсутствие портальной задачи в ложное состояние «таймер стоит».
 * Статус существует только для явного булева значения из снимка доски.
 */
function trackerTimerState(t: PipelineViewTask) {
  if (!board.data?.multiSource && !boardSupportsTimer(board.data)) {
    return null;
  }

  const timerRunning = boardTask(t)?.timerRunning;

  if (timerRunning === true) {
    return 'running';
  }
  if (timerRunning === false) {
    return 'stopped';
  }

  return null;
}


/**
 * Подписывает только явно известное состояние портального таймера.
 * Отсутствие задачи остаётся пустой подписью, а не остановленным таймером.
 */
function trackerTimerLabel(t: PipelineViewTask) {
  const task = boardTask(t);

  if ((!board.data?.multiSource && !boardSupportsTimer(board.data))
    || !task || typeof task.timerRunning !== 'boolean') {
    return '';
  }

  return task.timerRunning
    ? translate('core.coreB24TaymerIdetValue', { value: secToHMS(liveTimerSec(task, now.value)) })
    : translate('core.coreB24TaymerStoit');
}

// Таймеры, идущие ВНЕ фабрики: активные задачи доски, которых нет на конвейере.
const factoryIds = computed(() => new Set(tasks.value.map((t) => Number(t.task))));
const outsideTimers = computed(() => {

  const d = board.data;

  if (!d || (!d.multiSource && !boardSupportsTimer(d))) {
    return [];
  }

  return boardAllRoleTasks(d).filter((t) => (
    t.timerRunning && !factoryIds.value.has(Number(t.id))
  ));
});

function outsideElapsed(t: BoardTask) {
  return liveTimerSec(t, now.value);
}

// Чистая работа узлов конвейера (не путать с таймером B24). Для закреплённого маршрута
// сервер складывает фактические runner-запуски текущей попытки: паузы между ними и
// ожидание человека на воротах сюда не попадают.
function elapsedSec(t: PipelineViewTask) {
  return pipelineWorkSec(t.graph?.timing, now.value);
}


/**
 * Показывает длительность работы с признаком приблизительного расчёта.
 * Отсутствующая длительность не превращается в ноль.
 */
function elapsedLabel(t: PipelineViewTask) {
  const sec = elapsedSec(t);

  if (sec == null) {
    return '';
  }

  return `${t.graph?.timing?.approximate ? '≈' : ''}${secToHMS(sec)}`;
}


/**
 * Объясняет источник показанной длительности работы узлов.
 * Ожидание человека исключено при обоих поддерживаемых источниках.
 */
function elapsedTitle(t: PipelineViewTask) {
  if (t.graph?.timing?.source === 'runner-telemetry') {
    return translate('core.coreFakticheskoeVremyaZapuschennyhAgentov');
  }

  return t.graph?.timing
    ? translate('core.coreOtsenkaPoZhurnaluMarshruta')
    : '';
}

let ticker: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
  ticker = setInterval(() => {
    now.value = Date.now();
  }, 1000);
});
onUnmounted(() => {
  if (ticker) {
    clearInterval(ticker ?? undefined);
  }

  clearInterval(actPoll ?? undefined);
  clearTimeout(stateReloadTimer ?? undefined);
});

// Тумблеры (переживают перезагрузку — как в старом дашборде).
const compact = ref(localStorage.getItem('grigdesk-compact') === '1');
const loopsOn = ref(localStorage.getItem('grigdesk-loops') === '1');

function toggleCompact(value: boolean) {
  compact.value = value;
  localStorage.setItem('grigdesk-compact', value ? '1' : '0');
}

function toggleLoops(value: boolean) {
  loopsOn.value = value;
  localStorage.setItem('grigdesk-loops', value ? '1' : '0');
}

// Две независимые оси фильтра: проект отвечает «где», состояние — «что требует внимания».
// Обе настройки локальны устройству, как компактный режим страницы.
const savedProject = localStorage.getItem('grigdesk-pipeline-project')
  || localStorage.getItem('grigdesk-project')
  || 'all';
const activeProject = ref(savedProject);

function setProject(project: string) {
  activeProject.value = project;
  localStorage.setItem('grigdesk-pipeline-project', project);
}

const projects = computed(() => [...new Set(
  tasks.value.map((t) => t.profile).filter((profile): profile is string => !!profile),
)]);
const projectCounts = computed(() => {
  const counts = new Map();

  for (const task of tasks.value) {
    if (task.profile) {
      counts.set(task.profile, (counts.get(task.profile) || 0) + 1);
    }
  }

  return counts;
});
const projectOptions = computed(() => [
  {
    id: 'all',
    label: translate('core.selectAllGroups'),
    count: tasks.value.length,
  },
  ...projects.value.map((project) => ({
    id: project,
    label: project,
    count: projectCounts.value.get(project) || 0,
  })),
]);

// Тот же приём, что у адаптивных легенд графиков: скрытый ряд даёт натуральную
// ширину каждой кнопки, а ResizeObserver пересчитывает хвост без breakpoint-магии.
const projectStrip = ref<HTMLElement | null>(null);
const projectMeasure = ref<HTMLElement | null>(null);
const visibleProjectIds = ref<string[]>([]);
let projectResizeObserver: ResizeObserver | null = null;

const visibleProjectOptions = computed(() => {
  if (!visibleProjectIds.value.length) {
    return projectOptions.value;
  }

  const visible = new Set(visibleProjectIds.value);

  return projectOptions.value.filter((option) => visible.has(option.id));
});
const hiddenProjectOptions = computed(() => {
  const visible = new Set(visibleProjectOptions.value.map((option) => option.id));

  return projectOptions.value.filter((option) => !visible.has(option.id));
});


/**
 * Суммирует измеренные ширины выбранных кнопок в исходном порядке.
 * Промежуток добавляется только между присутствующими элементами.
 */
function projectWidth(ids: Set<string>, widths: Map<string, number>, gap: number) {
  let width = 0;
  let count = 0;

  for (const option of projectOptions.value) {
    if (!ids.has(option.id)) {
      continue;
    }
    if (count) {
      width += gap;
    }

    width += widths.get(option.id) || 0;
    count += 1;
  }

  return width;
}


/**
 * Оставляет в видимом ряду выбранный проект и доступные соседние кнопки.
 * Остальные проекты уходят в меню после измерения настоящей ширины DOM.
 */
function measureProjectStrip() {
  const strip = projectStrip.value;
  const measure = projectMeasure.value;

  // Без DOM сохраняем полный ряд кнопок. Реальная геометрия применяется,
  // когда браузер сообщает положительную ширину контейнера.
  if (!strip || !measure || strip.clientWidth <= 0) {
    visibleProjectIds.value = [];

    return;
  }

  const widths = new Map<string, number>();

  for (const element of measure.querySelectorAll<HTMLElement>('[data-project-measure]')) {
    widths.set(
      element.dataset.projectMeasure!,
      element.getBoundingClientRect().width || element.offsetWidth,
    );
  }

  const options = projectOptions.value;

  if (!options.length || widths.size !== options.length) {
    return;
  }

  const style = getComputedStyle(measure);
  const gap = Number.parseFloat(style.columnGap || style.gap) || 6;
  const available = strip.clientWidth;
  const everyId = new Set(options.map((option) => option.id));

  if (projectWidth(everyId, widths, gap) <= available) {
    visibleProjectIds.value = options.map((option) => option.id);

    return;
  }

  const more = measure.querySelector<HTMLElement>('[data-project-more-measure]');
  const moreWidth = more
    ? (more.getBoundingClientRect().width || more.offsetWidth)
    : 0;
  const budget = Math.max(0, available - moreWidth - gap);
  const selected = everyId.has(activeProject.value) ? activeProject.value : 'all';
  const chosen = new Set([selected]);

  // «Все» остаётся быстрым возвратом, пока вместе с выбранным проектом помещается.
  if (selected !== 'all') {
    const withAll = new Set(chosen).add('all');

    if (projectWidth(withAll, widths, gap) <= budget) {
      chosen.add('all');
    }
  }

  // Остаток заполняется в исходном порядке, но место выбранного уже зарезервировано:
  // проект, взятый из +N, не исчезает сразу после клика.
  for (const option of options) {
    if (chosen.has(option.id)) {
      continue;
    }

    const candidate = new Set(chosen).add(option.id);

    if (projectWidth(candidate, widths, gap) <= budget) {
      chosen.add(option.id);
    }
  }

  visibleProjectIds.value = options
    .filter((option) => chosen.has(option.id))
    .map((option) => option.id);
}

watch([projectOptions, activeProject], async () => {
  await nextTick();
  measureProjectStrip();
}, { flush: 'post' });

onMounted(async () => {
  await nextTick();
  measureProjectStrip();

  if (typeof ResizeObserver === 'function' && projectStrip.value) {
    projectResizeObserver = new ResizeObserver(measureProjectStrip);
    projectResizeObserver.observe(projectStrip.value);
  }
});
onUnmounted(() => {
  projectResizeObserver?.disconnect();
});

const projectTasks = computed(() => (activeProject.value === 'all'
  ? tasks.value
  : tasks.value.filter((task) => task.profile === activeProject.value)));

// Причины отказа запуска, у которых есть человеческая формулировка.
// Неизвестный код из реестра показывается как есть: машинная причина честнее догадки.
const START_REFUSED_LABELS: Record<string, string> = {
  stale_execution: 'core.pipelineStaleExecution',
};

/**
 * Переводит известную причину отказа запуска и оставляет неизвестный код как есть.
 */
function startRefusedLabel(reason: string): string {
  return START_REFUSED_LABELS[reason] ? translate(START_REFUSED_LABELS[reason]) : reason;
}

/**
 * Шапка показывает ручную остановку отдельно от аварии. Причина сбоя
 * при неподтверждённой остановке остаётся видна в панели этапа.
 */
function pipelineStatusLabel(task: PipelineViewTask): string {
  if (task.readOnly) {
    return translate('core.pipelineTolkoChtenie');
  }
  if (task.manualStop) {
    return translate(MANUAL_STOP_LABELS[task.manualStop]);
  }
  if (task.holdPending) {
    return translate('core.coreSozdayotsya');
  }
  if (task.held) {
    return translate('core.coreOzhidaetStarta');
  }
  if (task.startRefused) {
    return translate('core.pipelineZapuskOtklonen', { reason: startRefusedLabel(task.startRefused) });
  }
  if (task.stall) {
    return task.stall.kind === 'crashed' ? translate('core.pipelineOborvalas') : translate('core.pipelineVstala');
  }

  return task.daemonAlive ? translate('core.pipelineIdet') : translate('core.pipelineStoit');
}

/**
 * Сохраняет цвет активности в шапке и отмечает неподтверждённую остановку,
 * даже когда движок ещё не записал отдельную причину сбоя.
 */
function pipelineStatusClass(task: PipelineViewTask): string {
  if (task.readOnly || task.manualStop === 'stopped') {
    return 'idle';
  }
  if (task.stall || task.manualStop === 'unconfirmed' || task.startRefused) {
    return 'stall';
  }

  return task.daemonAlive ? 'alive' : 'idle';
}

const STATUS_IDS = new Set(['all', 'running', 'waiting', 'error', 'inactive']);
const savedStatus = localStorage.getItem('grigdesk-pipeline-status') || 'all';
const activeStatus = ref(STATUS_IDS.has(savedStatus) ? savedStatus : 'all');

function setStatus(status: string) {
  activeStatus.value = STATUS_IDS.has(status) ? status : 'all';
  localStorage.setItem('grigdesk-pipeline-status', activeStatus.value);
}

// Строим ту же взаимоисключающую сводку, что чип навигации и popover топбара:
// проблема сильнее штатного ожидания, ожидание сильнее обычной работы.
const pipelineState = computed(() => {
  const state = {
    stalled: [] as PipelineNotice[],
    silent: [] as PipelineNotice[],
    waiting: [] as PipelineNotice[],
    running: [] as PipelineNotice[],
    observedByTask: {} as Record<string, Pick<TaskObservation, 'stage' | 'progress'>>,
  };

  for (const task of projectTasks.value) {
    const taskId = String(task.task);
    const taskTitle = title(task) || '';
    const wait = waitingReason(task.graph);
    const silence = silenceReason(task, silenceWindow.value);
    const currentStage = task.graph?.progress?.current || null;
    const progressDone = Number(task.graph?.progress?.done);
    const progressTotal = Number(task.graph?.progress?.total);

    state.observedByTask[taskId] = {
      progress: Number.isSafeInteger(progressDone) && progressDone >= 0
        && Number.isSafeInteger(progressTotal) && progressTotal >= 0
        ? { done: progressDone, total: progressTotal }
        : null,
      stage: currentStage
        ? {
          id: currentStage,
          label: stripEmoji(task.graph?.nodes?.[currentStage]?.[1]) || currentStage,
          state: task.graph?.statuses?.[currentStage] || null,
        }
        : null,
    };

    if (!task.readOnly && task.stall) {
      state.stalled.push({
        task: taskId,
        taskTitle,
        title: task.stall.title || task.stall.hint || translate('core.pipelineKonveyerVstal'),
      });
    }
    if (!task.readOnly && silence) {
      state.silent.push({
        task: taskId,
        taskTitle,
        text: silence.text,
      });
    }
    if (!task.readOnly && wait) {
      state.waiting.push({
        task: taskId,
        taskTitle,
        text: wait.text,
      });
    }
    if (!task.readOnly && task.daemonAlive) {
      state.running.push({
        task: taskId,
        taskTitle,
      });
    }
  }

  return state;
});
const statusSummary = computed(() => pipelineBadgeSummary(pipelineState.value));
const statusItems = computed(() => pipelineTopbarItems(pipelineState.value));
const statusKindByTask = computed(() => {
  const kinds = new Map(statusItems.value.map((item) => [item.task, item.kind]));

  for (const task of projectTasks.value) {
    const taskId = String(task.task);

    if (!kinds.has(taskId)) {
      kinds.set(taskId, 'inactive');
    }
  }

  return kinds;
});

/**
 * Подсказка раскрывает не только цифру, но и конкретные задачи с причиной.
 * Для пустой категории честно говорит, что таких задач в выбранном проекте нет.
 */
function statusHint(kind: string, emptyText: string) {
  const items = kind === 'inactive'
    ? projectTasks.value
      .filter((task) => statusKindByTask.value.get(String(task.task)) === 'inactive')
      .map((task) => ({
        task: String(task.task),
        title: title(task) || '',
        detail: task.result ? translate('core.coreRezultatResult', { result: task.result }) : '',
      }))
    : statusItems.value.filter((item) => item.kind === kind);

  if (!items.length) {
    return emptyText;
  }

  return items.map((item) => {
    const detail = item.detail || ('stage' in item ? item.stage : '') || item.title;

    return detail ? `#${item.task}: ${detail}` : `#${item.task}`;
  }).join('\n');
}

const statusOptions = computed(() => [
  {
    id: 'all',
    label: translate('core.selectAllGroups'),
    count: projectTasks.value.length,
    tone: 'neutral' as const,
    hint: translate('core.pipelineVseZadachiVybrannogoProekta'),
  },
  {
    id: 'running',
    label: translate('core.running'),
    count: statusSummary.value.runningCount,
    tone: 'accent' as const,
    hint: statusHint('running', translate('core.coreSeychasNetZadachV')),
  },
  {
    id: 'waiting',
    label: translate('core.awaitingDecision'),
    count: statusSummary.value.waitingCount,
    tone: 'warning' as const,
    hint: statusHint('waiting', translate('core.coreSeychasNiktoNeZhdet')),
  },
  {
    id: 'error',
    label: translate('core.issues2'),
    count: statusSummary.value.errorCount,
    tone: 'danger' as const,
    hint: statusHint('error', translate('core.coreSeychasNetVstavshihIli')),
  },
  {
    id: 'inactive',
    label: translate('core.pipelineNeaktivnye'),
    count: projectTasks.value.length - statusSummary.value.totalCount,
    tone: 'neutral' as const,
    hint: statusHint(
      'inactive',
      translate('core.coreNetZavershennyhOstanovlennyhIli'),
    ),
  },
]);
const currentStatusOption = computed(() => (
  statusOptions.value.find((option) => option.id === activeStatus.value)
  || statusOptions.value[0]!
));

const filteredTasks = computed(() => {
  if (activeStatus.value === 'all') {
    return projectTasks.value;
  }

  return projectTasks.value.filter((task) => (
    statusKindByTask.value.get(String(task.task)) === activeStatus.value
  ));
});

function resetStatusFilter() {
  setStatus('all');
}

// Исчезнувший профиль не оставляет страницу в невидимом пустом состоянии.
watch(tasks, (list) => {
  if (activeProject.value === 'all') {
    return;
  }

  if (!list.some((task) => task.profile === activeProject.value)) {
    setProject('all');
  }
});

// По-карточное сворачивание (запоминается). Свёрнута, если глобальный compact ИЛИ отмечена.
const collapsedSet = ref(new Set<TaskId>(collapsedCards(
  JSON.parse(localStorage.getItem('grigdesk-cards-collapsed') || '[]'),
)));


/**
 * Меняет свёрнутость одной карточки через новый Set для реактивности.
 * Порядок записи локальной настройки остаётся прежним.
 */
function toggleCard(task: TaskId) {
  const s = new Set(collapsedSet.value);

  s.has(task) ? s.delete(task) : s.add(task);
  collapsedSet.value = s;
  localStorage.setItem('grigdesk-cards-collapsed', JSON.stringify([...s]));
}

function isCollapsed(task: TaskId) {
  return compact.value || collapsedSet.value.has(task);
}

// Модалка этапа (клик по узлу графа): инфо + управление (ворота/форс/указание/активность).
const stage = ref<Stage | null>(null);
const pendingStageActions = ref(new Map<string, PendingStageAction>());
const stagePending = computed(() => (
  stage.value ? pendingStageActions.value.get(stageActionKey(stage.value)) : undefined
));
const stageBusy = computed(() => stagePending.value?.action ?? null);

function stageActionKey(opened: Stage) {
  return JSON.stringify([String(opened.task), opened.profile, opened.attempt, opened.id]);
}

/**
 * Занимает только исходный узел конкретной попытки, независимо от открытого окна.
 * Повторный запрос к занятому узлу не может подменить выполняемое действие.
 */
function beginStageAction(opened: Stage, action: StageAction, runner?: string) {
  const key = stageActionKey(opened);

  if (pendingStageActions.value.has(key)) {
    return false;
  }

  pendingStageActions.value.set(key, { action, runner });

  return true;
}

function finishStageAction(opened: Stage) {
  pendingStageActions.value.delete(stageActionKey(opened));
}

function closeCompletedStage(opened: Stage) {
  if (stage.value === opened) {
    closeStage();
  }
}

// Два РАЗНЫХ текста, а не один на обе кнопки: у ворот пояснение доезжает до агента только
// при отклонении, у возврата — всегда. Общий ref переносил бы набранное из одного смысла
// в другой и подсказывал, что при «Принять» текст тоже куда-то уйдёт (он не уходит).
const gateComment = ref('');
const stageFindingsReady = ref(false);
const gateRejecting = ref(false);
const gateNoteEl = ref<InstanceType<typeof UiTextarea> | null>(null);
const rewindComment = ref('');
// Перепривязка рантайма остановленной попытки: отдельное busy, чтобы действие
// не смешивалось с возвратом курсора и не блокировалось им в обратную сторону.
const rebindBusy = ref(false);
// Ответы на вопросы узла: id находки → текст. Отдельно от свободного поля, потому что
// каждый ответ обязан приехать агенту привязанным к ЕГО вопросу, а не сплошняком.
const rewindAnswers = ref<Record<string, string>>({});
const stageActivity = ref<PipelineActivity | null>(null);
const stageGlmDecision = ref<{ kind: 'question'; request: GlmQuestion }
  | { kind: 'approval'; request: GlmApproval } | null>(null);
const stageGlmAnswering = ref(false);
const stageGlmError = ref('');
const stageDoc = ref('');       // документ этапа (план/разведнота/диагноз…) — рендерится в модалке
const stageDocOpen = ref(true);
const stageLogOpen = ref(false);
const pipelineContext = useUiContextSource('pipeline', { layer: 'overlay', active: false });
const liveFeed = ref<HTMLElement | null>(null);
const stageDocLoading = ref(false);
const stageTab = ref('result');
let actPoll: ReturnType<typeof setInterval> | null = null;
// Какой документ показывать на каком узле: у ворот плана — сам план, у приёмки — отчёт.
const NODE_DOC: Record<string, string> = {
  gate_plan: 'plan',
  plan: 'plan',
  skeptic: 'plan',
  validate: 'plan',
  translator: 'plan',
  scout: 'recon',
  diagnose: 'diag',
  hyposkeptic: 'diag',
  proof: 'diag',
  gate_cause: 'diag',
  hunt_access: 'diag',
  hunt_data: 'diag',
  hunt_errors: 'diag',
  hunt_race: 'diag',
  verify: 'diag',
  baseline: 'diag',
  perfplan: 'plan',
  perfskeptic: 'plan',
  ship: 'ship',
  gate_accept: 'report',
  browser: 'report',
  triage: 'report',
  measure: 'report',
  measurecheck: 'report',
  // У аудита свой документ — досье приёмки. Ворота рядом продолжают показывать
  // отчёт: сводку аудита узел дописывает и туда, поэтому человеку на воротах
  // видно главное, а полное досье — в клике по узлу.
  audit: 'audit',
  // Ревью пишет собственный t<TASK>.review.md с первого дня, но в карте его не
  // было: документ существовал и не открывался нигде.
  review: 'review',
};


/**
 * Описывает открытый узел и выбранную поверхность для общего контекста UI.
 * Закрытая модалка не публикует сведения о прежнем узле.
 */
function pipelineContextDetails() {
  if (!stage.value) {
    return null;
  }

  const document = stageTab.value === 'result' && stageDocOpen.value
    ? NODE_DOC[stage.value!.id] || null : null;
  const tab = stageTab.value === 'result'
    ? document ? 'document' : 'overview'
    : stageTab.value;
  const details = {
    taskId: String(stage.value!.task),
    stageId: String(stage.value!.id),
    tab,
  };

  return { ...details, ...(document ? { document } : {}) };
}

const pipelineContextIdentity = computed(() => (
  stage.value ? translate('core.pipelineTaskId', { task: stage.value!.task, id: stage.value!.id }) : ''
));

watch(pipelineContextIdentity, (identity, previous) => {

  if (!identity) {
    pipelineContext.blur();

    return;
  }

  const next = { details: pipelineContextDetails() };

  if (identity !== previous) {
    pipelineContext.focus(next);
  } else {
    pipelineContext.update(next);
  }
}, { immediate: true });
watch(
  () => [pipelineContextIdentity.value, stageTab.value, stageDocOpen.value, stageLogOpen.value],
  () => {
    if (stage.value) {
      pipelineContext.update({ details: pipelineContextDetails() });
    }
  },
  { immediate: true },
);

const STAGE_HINT: Record<string, string> = {
  get done() {
    return translate('core.pipelineProyden');
  },
  get run() {
    return translate('core.pipelineVypolnyaetsyaSeychas');
  },
  get wait() {
    return translate('core.pipelineZhdetTvoegoResheniya');
  },
  get pending() {
    return translate('core.pipelineEscheNeNachinalsya');
  },
  get skip() {
    return translate('core.pipelinePropuschenOsoznanno');
  },
  get idle() {
    return translate('core.pipelineNetDannyhProgonPo');
  },
  get stall() {
    return translate('core.pipelineZavisAgentMolchit');
  },
  get skipbad() {
    return translate('core.pipelinePropuschenBezPrichinyAnomaliya');
  },
  get premature() {
    return translate('core.pipelinePrezhdevremennoHvostNeDodelan2');
  },
  get fail() {
    return translate('core.pipelineProvalilsyaStendNePodnyalsya');
  },
};
// Подпись статуса узла. Обычно берётся из карты, но у остановки есть два случая, когда карта
// врёт: узел со `stall` подписан «завис — агент молчит», а он не молчал — он отработал и
// САМ вернул решение человеку, объявив это классом провала. Разница для читателя
// принципиальная: молчание зовут чинить, вынесенное решение — принимать.
// Второй случай — исчерпанный бюджет повторов: агент не молчал, он работал и был убит по
// лимиту (или лежал провайдер), а результата не получил раннер. Источник признака тот же,
// что и у причины остановки в карточке (`meta.stall`), чтобы бейдж и причина рассказывали
// одну историю: на t7989 бейдж говорил «молчит», причина — «вернул решение», замечание —
// «исчерпан бюджет повторов».
function stageStatusHint(s: Stage) {
  if (s.status === 'stall' && s.meta?.stall?.outcome === 'exhausted') {
    return translate('core.coreRannerNePoluchilRezultat');
  }
  if (s.status === 'stall' && s.meta?.verdict?.stop === 'human') {
    return translate('core.coreVernulReshenieCheloveku');
  }

  return STAGE_HINT[s.status] || s.status;
}

const FORCE_STATUSES = ['running', 'done', 'skipped', 'pending'];
const LIVE_ICONS: Record<string, string> = {
  tool: '⚙',
  subagent: '🤖',
  text: '💬',
  think: '🧠',
};

function liveIcon(a: { type: string }) {
  return LIVE_ICONS[a.type] || '·';
}

/**
 * FactoryGraph эмитит нормализованный `id`, а API-граф хранит метаданные по этому же ключу.
 * Один canonical id нужен всему снимку модалки, иначе ошибка возникает ещё до её открытия.
 */
function openStage(t: PipelineViewTask, node: StageNode) {
  const origin = t.graph.nodeOrigins?.[node.id];

  if (origin && !origin.executable) {
    return;
  }

  const nodeId = origin?.originId || node.id;
  const currentStop = t.stall?.arbitrable && stallNodeId(t) === nodeId;

  stageConversationId.value = currentStop ? t.stall?.conversation?.conversationId
    : t.graph.arbiterConversations?.find((row) => row.identity.node === nodeId)?.conversationId;

  stage.value = {
    task: t.task,
    profile: t.profile,
    attempt: t.attempt,
    id: nodeId,
    key: t.graph.keys?.[nodeId] || nodeId.toUpperCase(),
    runnerKey: t.graph.runnerKeys?.[nodeId]
      || t.graph.keys?.[nodeId]
      || nodeId.toUpperCase(),
    isGate: nodeId.startsWith('gate_'),
    label: stripEmoji(node.label),
    sub: node.subtitle,
    readOnly: Boolean(t.readOnly || t.graph.readOnly),
    daemonAlive: Boolean(t.graph.daemonAlive),
    status: node.status,
    meta: t.graph.nodeMeta?.[nodeId] || {},
  };
  stageTab.value = 'result';
  loadFactoryRunners();
  gateComment.value = '';
  gateRejecting.value = false;
  rewindComment.value = '';
  rewindAnswers.value = {};
  stageActivity.value = null;
  stageGlmDecision.value = null;
  stageGlmAnswering.value = false;
  stageGlmError.value = '';
  stageDoc.value = '';
  stageDocOpen.value = true;
  stageDocLoading.value = false;
  stageLogOpen.value = false;

  const opened = stage.value;
  const doc = NODE_DOC[nodeId];

  if (doc) {
    stageDocLoading.value = true;
    api.get(`/api/tasks/${t.task}/doc/${doc}`)
      .then((r) => {
        if (stage.value === opened) {
          stageDoc.value = decodePipelineReply(r).text || '';
        }
      })
      .catch(() => { /* документа нет — секция не показывается */ })
      .finally(() => {
        if (stage.value === opened) {
          stageDocLoading.value = false;
        }
      });
  }

  clearInterval(actPoll ?? undefined);

  if (node.status === 'run' && t.graph.daemonAlive) {
    pollActivity();
    actPoll = setInterval(pollActivity, 3000);
  }
}

function closeStage() {
  stage.value = null;
  clearInterval(actPoll ?? undefined);
}

function onStageDialogOpenChange(open: boolean) {
  if (!open) {
    closeStage();
  }
}

/**
 * Обновляет ожидающее решение GLM только для открытого этапа.
 * Пока отправляется ответ, опрос не должен подменять запрос в окне.
 */
async function pollStageGlmDecision(opened: Stage) {
  if (opened.readOnly || stageGlmAnswering.value) {
    return;
  }

  const query = new URLSearchParams({ stage: opened.runnerKey });
  const response = await api.get(
    `/api/tasks/${opened.task}/runner/glm-question?${query}`,
  ).catch(() => null);

  if (isRecord(response) && stage.value === opened && !stageGlmAnswering.value) {
    const { question, approval } = response;

    if (isRecord(question) && typeof question.pid === 'string' && Array.isArray(question.questions)) {
      stageGlmDecision.value = {
        kind: 'question',
        request: {
          ...question,
          pid: question.pid,
          questions: question.questions,
        },
      };
    } else if (isRecord(approval) && typeof approval.pid === 'string' && typeof approval.tool === 'string') {
      stageGlmDecision.value = {
        kind: 'approval',
        request: {
          ...approval,
          pid: approval.pid,
          tool: approval.tool,
        },
      };
    } else {
      stageGlmDecision.value = null;
    }
  }
}

/**
 * Отправляет ответ на показанный запрос GLM с его идентификатором.
 * После смены этапа результат старого запроса не меняет новое окно.
 */
async function answerStageGlmDecision(answer: { answers: unknown } | { allow: boolean }) {
  const opened = stage.value;
  const decision = stageGlmDecision.value;

  if (!opened || !decision || stageGlmAnswering.value) {
    return;
  }

  stageGlmAnswering.value = true;
  stageGlmError.value = '';

  try {
    await api.post(`/api/tasks/${opened.task}/runner/glm-question`, {
      stage: opened.runnerKey,
      requestId: decision.request.pid,
      ...answer,
    });

    if (stage.value === opened) {
      stageGlmDecision.value = null;
    }
  } catch (error) {
    if (stage.value === opened) {
      stageGlmError.value = errorMessage(error, translate('core.apiRequestFailed'));
    }
  } finally {
    if (stage.value === opened) {
      stageGlmAnswering.value = false;
    }
  }
}

/**
 * Обновляет активность только открытого узла существующим опросом.
 * Отказ не закрывает модалку и не стирает последний успешный снимок.
 */
async function pollActivity() {
  const opened = stage.value;

  if (!opened) {
    return;
  }

  void pollStageGlmDecision(opened);

  try {
    const activity = decodePipelineActivity(await api.get(`/api/tasks/${opened.task}/activity`));

    if (stage.value === opened && opened.status === 'run' && opened.daemonAlive) {
      stageActivity.value = activity;
    }
  } catch { /* игнор */ }
}
// Модалка живёт дольше этапа: её открывают на бегущем узле и не закрывают. Статус в ней
// обязан идти за графом, иначе она навсегда остаётся «выполняется сейчас» и продолжает
// опрашивать активность уже закончившегося этапа, пока конвейер стоит у ворот.
const stageLive = computed(() => {
  if (!stage.value) {
    return null;
  }

  const g = tasks.value.find((x) => Number(x.task) === Number(stage.value!.task))?.graph;

  if (!g?.statuses?.[stage.value!.id]) {
    return null;
  }

  return {
    status: g.statuses[stage.value!.id]!,
    meta: g.nodeMeta?.[stage.value!.id] || {},
    daemonAlive: Boolean(g.daemonAlive),
  };
});

watch(stageLive, (live) => {
  if (!stage.value || !live) {
    return;
  }
  // Мета (время, длительность, токены, попытки runner-а) обновляется всегда: этап
  // дописывает её и после того, как перестал быть активным.
  stage.value!.meta = live.meta;

  if (live.status === stage.value!.status && live.daemonAlive === stage.value!.daemonAlive) {
    return;
  }

  stage.value!.status = live.status;
  stage.value!.daemonAlive = live.daemonAlive;
  clearInterval(actPoll ?? undefined);

  if (live.status === 'run' && live.daemonAlive) {
    pollActivity();
    actPoll = setInterval(pollActivity, 3000);
  }
  else {
    stageActivity.value = null;
    stageGlmDecision.value = null;
  }
});

// Автопрокрутка ленты действий агента вниз при обновлении.
watch(() => stageActivity.value?.live?.actions?.length, () => {
  nextTick(() => {
    if (liveFeed.value) {
      liveFeed.value.scrollTop = liveFeed.value.scrollHeight;
    }
  });
});
// Решение и возврат курсора уходят в журнал попытки СРАЗУ, а продолжение прогона —
// отдельным resume, который может не подняться (например, профиль правили при живой
// попытке). Сервер отвечает 200 с resumed:false, и молчать об этом нельзя: карточка
// выглядит принятой, а конвейер стоит — так несколько попыток продолжить
// прошли «успешно» и ничего не поехало.
async function warnIfNotResumed(res: PipelineReply | null) {
  if (!res || res.resumed !== false) {
    return;
  }

  await alertDialog(
    messageRef('core.pipelineZapisanoNoProgonNe', { resumeError: res.resumeError
                  || translate('core.corePrichinaVZhurnaleEtapov') }),
  );
}
// Ворота — состояние, в котором решение вообще принимают. Отдельным computed, потому что
// на него смотрят и секция решения, и подпись комментария под шапкой.
const gateDecidable = computed(() => Boolean(
  stage.value && !stage.value!.readOnly && stage.value!.isGate
  && ['wait', 'premature'].includes(stage.value!.status),
));
// Только компоновка модалки: на широком экране информационная колонка и управление
// живут рядом, но пустую колонку не держим ради одной рамки. Условия действий остаются
// теми же, что и у самих секций ниже.
// Сводка решений арбитра для ворот. `deferred` — решение о границе задачи, принятое за
// человека: оно требует проверки сильнее, чем снятый технический тупик, поэтому идёт
// первым. Отказы арбитра (`human`) сюда не входят: они конвейер останавливали, человек
// их уже видел в плашке остановки.
const gateArbiterLog = computed(() => {
  const graph = tasks.value.find((x) => Number(x.task) === Number(stage.value?.task))?.graph;
  const log = graph?.arbiterLog;

  if (!Array.isArray(log)) {
    return [];
  }

  const rows = log.filter((row) => row?.card?.what && row.verdict !== 'human');

  return [...rows].sort((a, b) => Number(b.verdict === 'deferred') - Number(a.verdict === 'deferred'));
});

// Возврат на этот же этап доступен и при остановке, отданной арбитру: разбор —
// дополнение, а не единственный выход. Без кнопки человек, не желающий разбора,
// не мог просто перезапустить узел со своим указанием.
const stageHasRewind = computed(() => Boolean(
  stage.value && !stage.value!.readOnly && !stage.value!.isGate
  && stageTask.value?.graph?.nodeOrigins?.[stage.value!.id]?.scope !== 'bootstrap',
));
// Вопросом к человеку является только БЛОКИРУЮЩАЯ находка: правило общее с отдельной
// модалкой разбора, поэтому живёт в `shared/rewindNote.ts`.
const rewindQuestions = computed(() => rewindQuestionsOf(stage.value?.meta?.verdict));

/**
 * Находки для блока «что сказал узел».
 *
 * Блокирующие уезжают отсюда, когда рядом стоит форма возврата: там у каждой из них
 * своё поле ответа с тем же текстом, и список выше показывал человеку один и тот же
 * вопрос дважды на одном экране. Отложенные остаются: полей под них нет по замыслу —
 * это замечание на будущее, а не вопрос к человеку.
 */
const verdictFindings = computed(() => {
  const findings = stage.value?.meta?.verdict?.findings;

  if (!Array.isArray(findings)) {
    return [];
  }
  if (!stageHasRewind.value || !rewindQuestions.value.length) {
    return findings;
  }

  return findings.filter((f) => f.severity !== 'blocking');
});

const stageArbiterCard = computed(() => (
  stage.value ? arbiterCardFor(stageTask.value, stage.value!.id) : null
));

// Подпись признака разбора в «Итоге этапа». Сохранённый разбор объясняет свой исход;
// без него признак честно говорит, что арбитр эту остановку ещё не разбирал, — иначе
// кнопка «разбор и решение» выглядела бы обещанием чужого или выдуманного вердикта.
const stageArbiterNote = computed(() => (
  stageArbiterCard.value ? arbiterCardLabel(stageArbiterCard.value) : translate('core.stageArbiterNoteIdle')
));

// Блокирующие вопросы ушли в форму ответа — значит список стал списком отложенного.
const verdictDeferredOnly = computed(() => (
  verdictFindings.value.length > 0 && verdictFindings.value.every((f) => f.severity === 'deferred')
));

// Чем закончился заход: разбор арбитра, причина остановки, находки узла и дайджест.
// Остановка с арбитром — самостоятельное основание: у свежей остановки ещё нет ни
// сохранённого разбора, ни находок, а вход в разбор и причина нужны человеку сразу.
const stageHasSituation = computed(() => Boolean(
  stage.value && (stage.value!.meta.stall || stage.value!.meta.comment
    || verdictFindings.value.length || stageArbiterCard.value
    || stageUsesConversation.value),
));
// Телеметрия захода. Нулевой fanout сюда не входит: чип ради нуля держал целую полосу.
const stageHasMeta = computed(() => Boolean(
  stage.value && (stage.value!.meta.at || stage.value!.meta.dur != null || stage.value!.meta.fanout
    || stage.value!.meta.denials || stage.value!.meta.tokens || stage.value!.meta.fails || stage.value!.sub
    || stage.value!.meta.verdict?.reviewed?.length),
));

const stageHasMain = computed(() => Boolean(
  stage.value?.meta?.runner
  || stageHasMeta.value
  || stageDocLoading.value
  || stageDoc.value
  || (stage.value?.status === 'run' && (stageActivity.value?.live || stageActivity.value?.tail?.length)),
));
// Колонка решения показывается и без кнопок: у read-only узла причина остановки — всё,
// что человеку нужно, и прятать её в телеметрию слева значило бы прятать сам ответ.
const stageHasRail = computed(() => (
  gateDecidable.value || stageHasRewind.value || stageHasSituation.value || stage.value?.id === 'gate_accept'
  || Boolean(stage.value?.meta?.bootstrapStop)
));
// Контекст открытого этапа остаётся живым: название задачи может догрузиться из B24 уже
// после открытия модалки, а стенд — появиться после очередного SSE-обновления графа.
// Снимок в openStage здесь дал бы устаревшие название и порты до повторного открытия.
const stageTask = computed(() => {
  if (!stage.value) {
    return null;
  }

  return tasks.value.find((item) => Number(item.task) === Number(stage.value!.task)) || null;
});
const stageTaskTitle = computed(() => (
  stage.value ? title(stageTask.value || stage.value!.task) : null
));
const stageGraph = computed(() => stageTask.value?.graph || null);
const stageConversationId = ref<string | undefined>();
const stageUsesConversation = computed(() => {
  const opened = stage.value;
  const task = stageTask.value;

  if (!opened || !task || opened.isGate || task.stall?.phase === 'bootstrap') {
    return false;
  }

  return Boolean(stageConversationId.value || stageArbiterCard.value
    || task.stall?.arbitrable && stallNodeId(task) === opened.id);
});
// Пояснение — часть ОТКЛОНЕНИЯ, а не ворот вообще: при «Принять» движок его выбрасывает
// (`route_v2_gate_decide`: reject_feedback обнуляется на любом исходе кроме rejected).
// Пока поле висело всегда, интерфейс обещал доставку текста, которой при принятии нет.
function startGateReject() {
  gateRejecting.value = true;
  nextTick(() => {
    gateNoteEl.value?.focus();
  });
}

function cancelGateReject() {
  gateRejecting.value = false;
  gateComment.value = '';
}
// Движок отказывает, когда rejected-пояснение некому доставить: возврат ведёт в узел,
// который исполняет не агент. Голое «Ошибка: …» тут ничего не подсказывает, а выход есть.
function gateErrorText(e: unknown) {
  const base = translate('core.coreReshenieNePrinyatoErrormessagee', { errorMessagee: errorMessage(e, '') });

  return /нельзя доставить/.test(errorMessage(e, '') || '')
    ? translate('core.coreBaseOtkloniBezTeksta', {
                base: base,
                stageRestartAction: translate('core.stageRestartAction'),
              })
    : base;
}


/**
 * Отправляет решение по текущим воротам и обновляет снимок конвейера.
 * Комментарий передаётся только при отклонении, как требует маршрут.
 */
async function gateDecide(decision: string) {
  const opened = stage.value;

  if (!opened || !beginStageAction(opened, 'gate')) {
    return;
  }
  // При принятии комментарий не отправляем вовсе: пустое поле честнее, чем текст,
  // который движок молча выбросит, а проекция реестра потом покажет как «Замечание».
  const comment = decision === 'reject' ? gateComment.value : '';

  try {
    const res = decodePipelineReply(await api.post(
      `/api/tasks/${opened.task}/gate/${opened.key}/${decision}`, {
      comment,
      profile: opened.profile,
      attempt: opened.attempt,
    }));

    await load();
    closeCompletedStage(opened);
    await warnIfNotResumed(res);
  }
  catch (e) {
    await alertDialog(gateErrorText(e));
  } finally {
    finishStageAction(opened);
  }
}


/**
 * Переводит курсор после подтверждения сброса последующих результатов.
 * Указание человека уходит вместе с прежним запросом смены статуса.
 */
async function forceStatus(status: string) {
  const opened = stage.value;

  if (!opened || stageBusy.value) {
    return;
  }

  const comment = buildRewindNote(rewindQuestions.value, rewindAnswers.value, rewindComment.value);
  // Возврат курсора сбрасывает НЕ ТОЛЬКО этот узел, но и весь хвост маршрута за ним.
  // Возврат с приёмки на план сносит результаты всего, что между.
  const question = translate('core.pipelineVernutKonveyerNaLabel', { label: opened.label });

  if (!await confirmDialog(question, { okText: translate('core.taskDisapprove') })) {
    return;
  }

  if (stage.value !== opened || !beginStageAction(opened, 'force')) {
    return;
  }

  // Указание уезжает тем же запросом, что и сам возврат: сервер кладёт его в журнал
  // попытки причиной human-rewind, движок оттуда подмешивает его в промпт захода.
  try {
    const res = decodePipelineReply(await api.post(
      `/api/tasks/${opened.task}/stage/${opened.key}/${status}`,
      { comment }));

    await load();
    closeCompletedStage(opened);
    await warnIfNotResumed(res);
  }
  catch (e) {
    alertDialog(messageRef('core.pipelineOshibkaErrormessagee', { errorMessagee: errorMessage(e, '') }));
  } finally {
    finishStageAction(opened);
  }
}
/**
 * Снимает закрепление рантайма у остановленной попытки. Следующий запуск попытки
 * закрепит текущую поставку сервера — так доезжают обновления инструмента этапа
 * (например, новые действия браузера) без перезапуска задачи с нуля.
 */
async function rebindRuntime() {
  const opened = stage.value;

  if (!opened || stageBusy.value || rebindBusy.value) {
    return;
  }

  if (!await confirmDialog(
    messageRef('core.pipelineSnyatZakreplenieRantaymaEtoy'),
    { okText: translate('core.pipelinePereprivyazat') },
  )) {
    return;
  }

  rebindBusy.value = true;

  try {
    const res = decodePipelineReply(await api.post(
      `/api/tasks/${opened.task}/runtime-rebind`,
      {},
    ));

    alertDialog(res.note || messageRef('core.pipelineGotovo'));
    await load();
  }
  catch (e) {
    alertDialog(messageRef('core.pipelineOshibkaErrormessagee', { errorMessagee: errorMessage(e, '') }));
  }
  finally {
    rebindBusy.value = false;
  }
}

// Выбор исполнителя модалку НЕ закрывает: человек сравнивает варианты и перебирает их,
// а закрытие после каждого клика заставляло открывать узел заново. Новое состояние узла
// приезжает обычным путём — load() → watch(stageLive) → stage.meta.
async function switchRunner(target: string) {
  const opened = stage.value;

  if (!opened || stageBusy.value) {
    return;
  }

  if (!await confirmDialog(
    messageRef('core.pipelineOstanovitTekuschiyZapuskActual', {
      actual: providerLabel(opened.meta.runner!.actual),
      providerLabeltarget: providerLabel(target),
    }),
    { okText: translate('core.pipelinePereklyuchit') },
  )) {
    return;
  }

  if (stage.value !== opened || !beginStageAction(opened, 'runner-switch')) {
    return;
  }

  try {
    await api.post(`/api/tasks/${opened.task}/runner/switch`, {
      stage: opened.runnerKey,
      target,
    });
    await load();
  } catch (e) {
    alertDialog(messageRef('core.pipelineNeUdalosPereklyuchitIspolnitelya', {
      errorMessagee: errorMessage(e, ''),
    }));
  } finally {
    finishStageAction(opened);
  }
}
// Исполнители, установленные на фабрике — для override этапа. Тянем один раз,
// при первом открытии узла; сервер не отдал — блок выбора просто не показываем.
const factoryRunners = ref<string[]>([]);
let factoryRunnersRequested = false;

function loadFactoryRunners() {
  if (factoryRunnersRequested) {
    return;
  }

  factoryRunnersRequested = true;
  api.get('/api/factory/runners')
    .then((r) => {
      factoryRunners.value = decodeFactoryRunners(r);
    })
    .catch(() => { /* без списка блок выбора скрыт */ });
}
// Текущий primary могли снять с фабрики — тогда добавляем его в список сами,
// иначе селект соврал бы про действующее значение этапа.
const stageRunnerOptions = computed(() => {
  const list = [...factoryRunners.value];
  const primary = stage.value?.meta?.runner?.primary;
  const saved = runnerConfirmed.value?.selection.parametersFor;

  if (primary && !list.includes(primary)) {
    list.unshift(primary);
  }

  if (saved && !list.includes(saved)) {
    list.push(saved);
  }

  return list;
});
// status=run и runner.actual остаются в проекции после ручного stop. Live-switch
// безопасен только при живом оркестраторе; остановленному прогону показываем override,
// который будет применён следующим «Продолжить прогон».
const stageRunnerLive = computed(() => Boolean(
  stage.value?.daemonAlive
  && stage.value?.status === 'run'
  && stage.value?.meta?.runner?.actual,
));
// Черновик не зависит от обновляемой telemetry графа и живёт только в открытом окне.
// Sequence и ссылка opening защищают ответы каталога от смены узла и исполнителя.
const runnerSettings = ref<StageRunnerOptions | null>(null);
const runnerConfirmed = ref<StageRunnerOptions | null>(null);
const runnerConfirmedModel = computed(() => {
  const options = runnerConfirmed.value;
  const model = options?.effective.model || '';

  return options?.models.find((item) => item.id === model || item.aliases?.includes(model))?.label || model;
});
const runnerDraft = ref<StageRunnerSelection | null>(null);
const runnerSettingsLoading = ref(false);
const runnerSettingsError = ref('');
let runnerSettingsSequence = 0;
let runnerApplyRequest: StageRunnerApply | null = null;
let pendingRunnerRefresh = false;
const runnerObservedRun = computed(() => {
  const attempts = stageLive.value?.meta.runner?.attempts;

  return attempts?.findLast((attempt) => typeof attempt.epoch === 'number') ?? attempts?.at(-1);
});
const matchesObservedRunnerRun = (
  actual: StageRunnerOptions['actual'], run: typeof runnerObservedRun.value,
) => typeof run?.epoch !== 'number' || (actual?.run.id === run.id && actual?.run.epoch === run.epoch);
const runnerConfirmedActual = computed(() => {
  const actual = runnerConfirmed.value?.actual ?? null;

  return matchesObservedRunnerRun(actual, runnerObservedRun.value) ? actual : null;
});
const runnerRunObservation = computed(() => {
  const live = stageLive.value;
  const run = runnerObservedRun.value;

  return JSON.stringify([live?.status, live?.daemonAlive, live?.meta.runner?.actual, run?.id, run?.epoch]);
});
const runnerPending = computed(() => stagePending.value?.runner || null);
const stageRunnerActive = computed(() => (
  runnerDraft.value?.parametersFor || stage.value?.meta.runner?.primary || ''
));
const runnerNextSpeed = computed(() => {
  const options = runnerConfirmed.value;

  if (!options || (options.sources.speed === undefined && options.selection.speed == null
    && !options.models.some((model) => model.speedModes?.length))) {
    return null;
  }

  const speed = options.effective.speed ?? options.selection.speed ?? options.inherited?.speed;
  const source = options.sources.speed === 'node' ? translate('core.stageSpeedSourceNode')
    : options.inherited?.speed ? translate('core.stageSpeedSourceProfile')
      : translate('core.stageSpeedSourceNative');

  return { speed: speed ? chatSpeedLabels[speed] : translate('core.stageSpeedNative'), source };
});
const runnerSpeedForecast = computed(() => {
  const options = runnerSettings.value;
  const draft = runnerDraft.value;
  const inherited = options?.inherited;
  const speed = inherited?.speed;

  if (!draft || draft.speed != null || (speed !== 'fast' && speed !== 'ultrafast')) {
    return null;
  }

  const model = options?.models.find((item) => item.id === (draft.model ?? inherited?.model));

  return model?.speedModes?.includes(speed) ? null : speed;
});
const comparableRunnerSelection = (value: StageRunnerSelection) =>
  JSON.stringify({ ...value, speed: value.speed ?? null });
const runnerSettingsDirty = computed(() => {
  const draft = runnerDraft.value;
  const confirmed = runnerConfirmed.value?.selection;

  return Boolean(draft && confirmed
    && comparableRunnerSelection(draft) !== comparableRunnerSelection(confirmed));
});
const runnerSettingsInvalid = computed(() => {
  const draft = runnerDraft.value;
  const options = runnerSettings.value;

  if (!draft || !options) {
    return null;
  }

  return stageRunnerSelectionError(draft, options);
});
const runnerSettingsDisabled = computed(() => Boolean(stageBusy.value || runnerSettingsLoading.value
  || !runnerSettings.value?.models.length || !runnerDraft.value || runnerSettingsInvalid.value));

/**
 * Отказ о скорости можно исправить в текущем окне или в профиле.
 * При гонке профиль может измениться до ответа на POST.
 */
function runnerSettingsHint(message: string) {
  if (!message.startsWith('speed_unavailable:')) {
    return '';
  }

  const invalidProfile = runnerDraft.value?.speed == null
    && (runnerSettings.value?.inherited?.speedIssue === 'invalid_profile'
      || message.includes('неизвестный режим в профиле'));

  return invalidProfile
    ? translate('core.stageSpeedInvalidProfile')
    : translate('core.stageSpeedUnavailable');
}

/**
 * Запрос захватывает точную identity до ожидания и не зависит от жизни модального окна.
 * Каталог можно использовать для сохранения даже после закрытия исходного открытия.
 */
async function readRunnerSettings(opened: Stage, provider?: string) {
  return decodeStageRunnerOptions(await taskStore.getStageRunnerOptions(opened.task, {
    profile: opened.profile || '',
    attempt: String(opened.attempt),
    node: opened.id,
    stage: opened.runnerKey,
    ...(provider === undefined ? {} : { provider }),
  }));
}

/**
 * Discovery читает future отдельно от actual и не стирает набранный черновик.
 * Запоздалые ответы не могут попасть в другое открытие даже с тем же node id.
 */
async function loadRunnerSettings(keepDraft = false) {
  const opened = stage.value;
  const sequence = ++runnerSettingsSequence;
  const provider = runnerDraft.value?.parametersFor;
  const observation = runnerRunObservation.value;
  const run = runnerObservedRun.value;

  if (!opened || opened.readOnly || !opened.meta.runner || !opened.attempt || opened.isGate) {
    return;
  }

  pendingRunnerRefresh = false;
  runnerSettingsLoading.value = true;
  runnerSettingsError.value = '';
  runnerSettings.value = null;

  try {
    console.log('AGENT-DBG[1] Запрос настроек этапа', {
      sequence,
      provider,
      keepDraft,
    });

    const result = await readRunnerSettings(opened, provider);

    console.log('AGENT-DBG[2] Ответ настроек этапа', {
      sequence,
      provider,
      models: result.models.length,
      selection: result.selection,
    });

    if (stage.value !== opened || sequence !== runnerSettingsSequence
      || observation !== runnerRunObservation.value) {
      return;
    }

    runnerSettings.value = result;

    if (runnerApplyRequest && result.receipt?.requestId === runnerApplyRequest.requestId) {
      runnerDraft.value = { ...result.selection };
      runnerConfirmed.value = result;
      runnerApplyRequest = null;
    }

    if (!keepDraft || !runnerDraft.value) {
      runnerDraft.value = { ...result.selection };
      runnerConfirmed.value = result;

      if (provider === undefined || result.selection.parametersFor !== provider) {
        void loadRunnerSettings(true);
      }
    } else if (result.selection.parametersFor === provider) {
      runnerConfirmed.value = result;
    }
  } catch (error) {
    if (stage.value === opened && sequence === runnerSettingsSequence) {
      console.log('AGENT-DBG[3] Ошибка настроек этапа', errorMessage(error, ''));
      runnerSettingsError.value = errorMessage(error, '');

      if (provider !== undefined && error instanceof ApiError && error.status === 503) {
        try {
          const result = await readRunnerSettings(opened);
          const confirmed = runnerConfirmed.value;
          const actual = result.actual;

          if (stage.value === opened && sequence === runnerSettingsSequence
            && observation === runnerRunObservation.value
            && confirmed && matchesObservedRunnerRun(actual, run)) {
            runnerConfirmed.value = {
              ...confirmed,
              actual,
              receipt: result.receipt,
            };
          }
        } catch {
          // Причину строгого discovery оставляем рядом с кнопкой повтора.
        }
      }
    }
  } finally {
    if (stage.value === opened && sequence === runnerSettingsSequence) {
      runnerSettingsLoading.value = false;

      if (observation !== runnerRunObservation.value) {
        void loadRunnerSettings(true);
      }
    }
  }
}

watch(() => stage.value, () => {
  runnerSettingsSequence += 1;
  runnerSettings.value = null;
  runnerConfirmed.value = null;
  runnerDraft.value = null;
  runnerSettingsError.value = '';
  runnerSettingsLoading.value = false;
  runnerApplyRequest = null;
  pendingRunnerRefresh = false;

  const pending = stagePending.value;

  if (pending?.selection) {
    runnerDraft.value = { ...pending.selection };
    runnerSettings.value = pending.options ?? null;
    runnerConfirmed.value = pending.confirmed ?? null;
    runnerApplyRequest = pending.request ?? null;
    runnerSettingsLoading.value = pending.action === 'runner-options';

    return;
  }

  void loadRunnerSettings();
});

// Смена запуска перечитывает trusted actual через options, сохраняя набранную пару.
// Токены и прочая telemetry не меняют ключ наблюдения и не вызывают discovery.
watch([stage, runnerRunObservation, stageBusy], ([opened, observation, busy], previousState) => {
  const [previous, lastObservation] = previousState;

  if (opened === previous && observation !== lastObservation) {
    if (runnerConfirmed.value?.actual) {
      runnerConfirmed.value = { ...runnerConfirmed.value, actual: null };
    }
    if (runnerSettings.value?.actual) {
      runnerSettings.value = { ...runnerSettings.value, actual: null };
    }

    pendingRunnerRefresh = true;
  }

  if (pendingRunnerRefresh && runnerDraft.value && !busy) {
    pendingRunnerRefresh = false;
    void loadRunnerSettings(true);
  }
});

/**
 * Поле сразу сохраняет совместимую пару; несовместимая остаётся видимой для исправления.
 * Второй параметр никогда не сбрасывается ради автоматического сохранения.
 */
function setRunnerParameter(field: 'model' | 'effort' | 'speed', value: string | null) {
  const draft = runnerDraft.value;

  if (!draft || stageBusy.value || (field === 'speed' && (value === undefined || !isChatSpeed(value)))) {
    return;
  }

  runnerDraft.value = { ...draft, [field]: value };
  runnerApplyRequest = null;
  void applyRunnerSettings('next');
}

/**
 * Повтор загрузки завершает выбор исполнителя, пока запись ещё не отправлена.
 * При неизвестном исходе POST загрузка сначала ищет квитанцию того же запроса.
 */
async function retryRunnerSettings() {
  const opened = stage.value;
  const draft = runnerDraft.value;

  if (!runnerApplyRequest && opened && draft && runnerSettingsDirty.value) {
    await saveRunnerSelection(opened, { ...draft });
  } else {
    await loadRunnerSettings(true);
  }
}

/**
 * Ошибка сохраняет черновик своего узла; закрытое окно не скрывает отказ от человека.
 * Новое окно другого узла получает только сообщение с исходной задачей и этапом.
 */
function reportRunnerSaveError(opened: Stage, message: string) {
  if (runnerSaveVisible(opened)) {
    runnerSettingsError.value = message;
    runnerSettingsLoading.value = false;
  } else {
    void alertDialog(translate('core.stageSettingsSaveFailed', {
      task: String(opened.task),
      stage: opened.label,
      message,
    }));
  }
}

function runnerSaveVisible(opened: Stage) {
  return Boolean(stage.value && stageActionKey(stage.value) === stageActionKey(opened));
}

/**
 * Metadata и запись принадлежат узлу до первого await, а не открытому диалогу.
 * Новый выбор до POST заменяет старый; закрытие и повторное открытие его не отменяют.
 */
async function saveRunnerSelection(opened: Stage, selection: StageRunnerSelection) {
  const key = stageActionKey(opened);
  const previous = pendingStageActions.value.get(key);

  if (previous && previous.action !== 'runner-options') {
    return;
  }

  const token = Symbol();

  pendingStageActions.value.set(key, {
    action: 'runner-options',
    runner: selection.parametersFor,
    selection: { ...selection },
    confirmed: runnerConfirmed.value,
    token,
  });
  runnerSettingsSequence += 1;
  runnerDraft.value = { ...selection };
  runnerSettings.value = null;
  runnerSettingsLoading.value = true;
  runnerSettingsError.value = '';
  runnerApplyRequest = null;

  try {
    const options = await readRunnerSettings(opened, selection.parametersFor);

    if (pendingStageActions.value.get(key)?.token !== token) {
      return;
    }

    if (runnerSaveVisible(opened)) {
      runnerSettings.value = options;
      runnerSettingsLoading.value = false;

      if (options.selection.parametersFor === selection.parametersFor) {
        runnerConfirmed.value = options;
      }
    }

    const invalid = stageRunnerSelectionError(selection, options);

    if (invalid) {
      throw new Error(invalid);
    }

    await persistRunnerSettings(opened, options, selection, 'next', token);
  } catch (error) {
    if (pendingStageActions.value.get(key)?.token === token) {
      const message = errorMessage(error, '');

      reportRunnerSaveError(opened, runnerSettingsHint(message) || message);
    }
  } finally {
    if (pendingStageActions.value.get(key)?.token === token) {
      finishStageAction(opened);
    }
  }
}

/**
 * Клик по исполнителю создаёт отдельное сохранение с точной identity узла.
 * Пока читается каталог, следующий клик может заменить ещё не отправленный выбор.
 */
async function pickStageRunner(primary: string) {
  const opened = stage.value;

  if (!opened || primary === stageRunnerActive.value
    || stageBusy.value && stageBusy.value !== 'runner-options') {
    return;
  }

  await saveRunnerSelection(opened, {
    primary,
    parametersFor: primary,
    model: null,
    effort: null,
  });
}

/**
 * Сброс немедленно возвращает наследование исполнителя из действующей политики.
 * При смене provider сначала загружаются его собственные параметры и каталог.
 */
async function setStageRunner(primary: string) {
  const opened = stage.value;

  if (primary) {
    await pickStageRunner(primary);
  } else if (opened && runnerDraft.value) {
    const inheritedProvider = runnerSettings.value?.inherited?.primary || runnerDraft.value.parametersFor;

    if (inheritedProvider !== runnerDraft.value.parametersFor) {
      await saveRunnerSelection(opened, {
        primary: null,
        parametersFor: inheritedProvider,
        model: null,
        effort: null,
      });

      return;
    } else {
      runnerDraft.value = { ...runnerDraft.value, primary: null };
    }

    runnerApplyRequest = null;
    await applyRunnerSettings('next');
  }
}

/**
 * Изменение поля сохраняет целую selection, не закрывая окно и не меняя историю.
 * Только restart подтверждается общим диалогом и останавливает текущий процесс.
 */
async function applyRunnerSettings(mode: 'next' | 'restart') {
  const opened = stage.value;
  const options = runnerSettings.value;
  const draft = runnerDraft.value;

  if (!opened || !options || !draft || runnerSettingsDisabled.value) {
    return;
  }

  if (mode === 'restart' && !await confirmDialog(translate('core.stageSettingsRestartWarning'), {
    okText: translate('core.stageSettingsRestart'),
  })) {
    return;
  }

  if (stage.value === opened) {
    await persistRunnerSettings(opened, options, { ...draft }, mode);
  }
}

/**
 * Сохранение использует собственные options и selection независимо от открытого окна.
 * Повторное открытие того же узла подхватывает результат; чужое окно не меняется.
 */
async function persistRunnerSettings(
  opened: Stage, options: StageRunnerOptions, selection: StageRunnerSelection,
  mode: 'next' | 'restart', token = Symbol(),
) {
  const key = stageActionKey(opened);
  let pending = pendingStageActions.value.get(key);

  if (pending?.token === token) {
    pending.action = 'runner-override';
  } else if (beginStageAction(opened, 'runner-override', selection.parametersFor)) {
    pending = pendingStageActions.value.get(key)!;
    pending.token = token;
    pending.confirmed = runnerConfirmed.value;
  } else {
    return;
  }

  pending.selection = { ...selection };
  pending.options = options;

  const retry = runnerSaveVisible(opened) ? runnerApplyRequest : null;
  const payload: StageRunnerApply = retry?.mode === mode ? retry : {
    identity: options.identity,
    expectedRevision: options.revision,
    expectedRun: options.actual?.run ?? null,
    catalogRevision: options.catalogRevision,
    requestId: crypto.randomUUID(),
    mode,
    selection: { ...selection },
  };

  pending.request = payload;

  if (runnerSaveVisible(opened)) {
    runnerApplyRequest = payload;
  }

  try {
    const result = decodeStageRunnerOptions(await taskStore.applyStageRunnerSettings(opened.task, payload));

    pending.selection = { ...result.selection };
    pending.options = result;
    pending.confirmed = result;
    delete pending.request;

    if (runnerSaveVisible(opened)) {
      runnerSettingsSequence += 1;
      runnerSettings.value = result;
      runnerConfirmed.value = result;
      runnerDraft.value = { ...result.selection };
      runnerSettingsError.value = '';
      runnerSettingsLoading.value = false;
      runnerApplyRequest = null;
    }

    await load();

    if (runnerSaveVisible(opened) && !result.models.length) {
      await loadRunnerSettings(true);
    }
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      delete pending.request;

      if (runnerSaveVisible(opened)) {
        runnerApplyRequest = null;
        await loadRunnerSettings(true);
      }
    }

    const message = errorMessage(error, '');

    reportRunnerSaveError(opened, runnerSettingsHint(message) || message);
  } finally {
    if (pendingStageActions.value.get(key)?.token === token) {
      finishStageAction(opened);
    }
  }
}
// Подпись у `meta.comment`: один и тот же ключ реестра (`<КЛЮЧ>_COMMENT`) значит разное.
// У ворот это текст ЧЕЛОВЕКА, и его судьба зависит от решения: отклонение уезжает агенту
// заданием, а комментарий при принятии движок выбрасывает — назвать его «Замечанием»
// значит соврать про доставку (старые прогоны такие записи ещё содержат).
function stageCommentLabel(s: Stage) {
  if (['skip', 'skipbad'].includes(s.status)) {
    return translate('core.corePochemuPropuschen');
  }
  if (!s.isGate) {
    return translate('core.coreZamechanie');
  }

  return s.status === 'done'
    ? translate('core.coreKommentariyPriPrinyatiiAgentu')
    : translate('core.coreOtpravlenoAgentuNaDorabotku');
}

// Заголовок блока находок. Он обязан отвечать на «что мне с этим делать», а не
// называть структуру данных: остановка на человеке и рядовое замечание перед возвратом
// требуют от читателя разного. Класс владельца (`owner`) в заголовок не выносим — он
// служебный и для человека ничего не добавляет к самому факту остановки.
//
// Когда блокирующие уехали в форму ответа, в списке остаются только отложенные — и
// «узел вернул решение человеку» над строчкой «подпись оси не выровнена» приписывало бы
// остановку косметике: решение вернули из-за вопроса, который теперь стоит ниже полем.
function verdictLabel(v: NodeVerdict, deferredOnly = false) {
  if (deferredOnly) {
    return translate('core.pipelineZamechaniyaNaBuduschee');
  }
  if (v.stop === 'human') {
    return translate('core.coreUzelVernulReshenieCheloveku');
  }
  if (v.rewind) {
    return translate('core.coreZamechaniyaMarshrutVernulsyaNa', { rewind: v.rewind });
  }

  return translate('core.coreZamechaniyaUzla');
}

// Якорь находки — путь внутри репозитория. Целиком он съедает строку и обрезается
// с конца, то есть теряет как раз имя файла; полный путь остаётся в подсказке.
function shortAnchor(anchor: unknown) {
  const parts = String(anchor).split('/').filter(Boolean);

  return parts.length ? parts[parts.length - 1] : anchor;
}

// На задачу выполняется одно действие: все её кнопки заблокированы,
// а индикатор загрузки показывает только кнопку этого действия.
const pendingCardActions = ref(new Map<TaskId, PipelineCardActionId>());


/**
 * Сносит стенд после подтверждения и блокирует повторный клик по задаче.
 * После ответа перечитывает список, а индикатор снимает и при отказе.
 */
async function sandboxDown(task: TaskId) {
  if (pendingCardActions.value.has(task)) {
    return;
  }
  if (!await confirmDialog(
    messageRef('core.pipelineSnestiStendZadachiTask', { task }),
    { danger: true, okText: translate('core.pipelineSnesti') },
  )) {
    return;
  }

  pendingCardActions.value = new Map(pendingCardActions.value).set(task, 'down');

  try {
    await api.post(`/api/tasks/${task}/sandbox/down`);
    await load();
  }
  catch (e) {
    alertDialog(isRecord(e) && e.status === 501
      ? messageRef('core.pipelineSnosStendaNeNastroen')
      : messageRef('core.pipelineOshibkaErrormessagee', { errorMessagee: errorMessage(e, '') }));
  }

  finally {
    const s = new Map(pendingCardActions.value);

    s.delete(task);
    pendingCardActions.value = s;
  }
}

// Ручная архивация нужна задаче, стенд которой GrigDesk не сносит: его либо уже нет
// (подъём оборвался до выдачи порта), либо он не наш (shared checkout). Там, где стенд
// наш, прогон архивирует сам «снести стенд».
async function closeTask(t: PipelineViewTask) {
  const task = t.task;

  if (pendingCardActions.value.has(task)) {
    return;
  }

  // Идущий прогон закрытие ПРЕРЫВАЕТ: сервер закрывает попытку как оборванную и гасит
  // её юнит. Молчать об этом нельзя. Кнопка стоит прямо под работающим конвейером, а у
  // shared-профиля она там вообще единственная («снести стенд» не показывается по
  // определению) — то есть прежний текст про «ветки не затрагиваются» успокаивал ровно
  // там, где терялась работа. Живой случай: закрытая по ошибке задача на планировании.
  // Узел называем поимённо: «прогон будет прерван» без места читается абстракцией.
  const runNote = t.daemonAlive
    ? translate('core.coreProgonIdetUzelGraph', { graph: currentLabel(t.graph) })
    : '';

  // Про ветки говорим только там, где GrigDesk их правда трогает: в shared-режиме
  // основное рабочее дерево не наше, и никакой branch lifecycle к нему не применяется.
  const branchNote = canDestroySandbox(t)
    ? translate('core.pipelineEmptyBranchRemoved')
    : translate('core.pipelineSharedCheckoutUntouched');

  if (!await confirmDialog(
    messageRef('core.pipelineRunnoteZakrytZadachuTask', {
      runNote,
      task,
      branchNote,
    }),
    {
      danger: true,
      okText: t.daemonAlive ? translate('core.pipelinePrervatIZakryt') : translate('core.codeBranchClose'),
    },
  )) {
    return;
  }

  pendingCardActions.value = new Map(pendingCardActions.value).set(task, 'close');

  try {
    const r = decodePipelineReply(await api.post(`/api/tasks/${task}/close`));
    const branches = (r.branches || []).map((b) => `${b.repo}: ${b.state}`).join('; ');

    await alertDialog(messageRef('core.pipelineZadachaTaskZakrytaValue', {
      task,
      value: branches ? translate('core.coreVetkiBranches', { branches: branches }) : '',
    }));
    await load();
  } catch (e) {
    alertDialog(messageRef('core.pipelineOshibkaErrormessagee', { errorMessagee: errorMessage(e, '') }));
  }

  finally {
    const s = new Map(pendingCardActions.value);

    s.delete(task);
    pendingCardActions.value = s;
  }
}

// Стенд не поднялся — вернуть задачу в работу одной кнопкой. Двумя действиями это было
// невозможно: «снести стенд» показывается только у живого стенда, а его-то и нет.
// Пересборки стенда отдельно от прогона в движке не существует, поэтому здесь именно
// перезапуск конвейера (resume) — со сносом остатков упавшей песочницы перед ним.
async function sandboxRetry(task: TaskId) {
  if (pendingCardActions.value.has(task)) {
    return;
  }
  if (!await confirmDialog(
    messageRef('core.pipelinePerezapustitStendZadachiTask', { task }),
    { okText: translate('settings.restart') },
  )) {
    return;
  }

  pendingCardActions.value = new Map(pendingCardActions.value).set(task, 'retry');

  try {
    const r = decodePipelineReply(await api.post(`/api/tasks/${task}/sandbox/retry`));

    await load();
    // Снос мог оставить за собой worktree с незакоммиченными изменениями — тогда новый
    // подъём упрётся в тот же гард. Сказать об этом надо сразу, а не через двадцать минут
    // провижининга: в плашке это будет выглядеть как «стенд опять не поднялся» без причины.
    const warn = (r.downOutput || '').split('\n').filter((s) => s.includes('ВНИМАНИЕ')).join('\n');

    if (warn) {
      alertDialog(messageRef('core.pipelineKonveyerPerezapuschenNoSnos', { warn }));
    }
    else if (r.note) {
      alertDialog(r.note);
    }
  } catch (e) {
    alertDialog(isRecord(e) && e.status === 501
      ? messageRef('core.pipelineSnosStendaNeNastroen')
      : messageRef('core.pipelineNeUdalosPerezapustitErrormessagee', { errorMessagee: errorMessage(e, '') }));

  } finally {
    const s = new Map(pendingCardActions.value);

    s.delete(task);
    pendingCardActions.value = s;
  }
}

// Арбитр типизированной остановки. Гейт по МАШИННОМУ виду остановки (`stall.stop`), а не
// по разбору заголовка: текст пишется человеку и меняется, а решение «можно ли отдать это
// арбитру» обязано быть точным. `no-progress` — единственный вид, где решение выводится из
// вердиктов дуги; `human` (упал стенд, не хватило прав) выводить не из чего.
// --- Решение человека по остановке ----------------------------------------------------
//
// Ответ пишется в модалке узла: там разбор арбитра целиком, причина остановки, вопросы
// узла своими полями и ручка `stage/<КЛЮЧ>/running` (движок пишет указание причиной
// human-rewind и сам делает resume). Плашка ленты отвечает на другой вопрос — «где стоит
// и на ком», — поэтому в ней остаются признак и вход, а не форма и четыре абзаца разбора.

/**
 * Относится ли сохранённый разбор арбитра к ТОЙ остановке, что видна сейчас.
 *
 * Карточка привязана к попытке, но не к узлу: после ответа человека маршрут может встать
 * дальше, и прежний разбор той же попытки остался бы на экране как свежий.
 */
function arbiterAsksHuman(t: PipelineViewTask) {
  const card = t.stall?.arbiter;

  if (!card || card.verdict !== 'human') {
    return false;
  }
  if (!card.node) {
    return true;
  }

  return t.graph?.keys?.[card.node] === t.stall!.stage;
}
// Подпись разбора одна на ленту и модалку: две копии разошлись бы на первой же правке.

/**
 * Объясняет человеку исход сохранённого разбора арбитра.
 * Решение на человеке и отложенное решение получают разные подписи.
 */
function arbiterCardLabel(card: ArbiterCard | null | undefined) {
  if (card?.verdict === 'human') {
    return translate('core.coreArbitrRazobralReshatTebe');
  }
  if (card?.verdict === 'deferred') {
    return translate('core.coreArbitrReshilZaTebya');
  }

  return translate('core.coreArbitrSnyalTupik');
}
/**
 * След арбитра по узлам попытки для схемы: узел → вердикт последнего разбора.
 *
 * Идущий разбор виден статусом `arb` и гаснет вместе с ним; без этого следа человек,
 * открыв схему, не знает, что курсор на узле двигал не он. История принадлежит попытке
 * и приезжает тем же ответом графа (`arbiterLog`).
 */
function arbitratedNodes(graph: PipelineViewGraph | null) {
  const log = graph?.arbiterLog;

  if (!Array.isArray(log) || !log.length) {
    return null;
  }

  const nodes: Record<string, string> = {};

  for (const row of log) {
    if (row?.node && row.verdict && !nodes[row.node]) {
      nodes[row.node] = row.verdict;
    }
  }

  return Object.keys(nodes).length ? nodes : null;
}

function canAnswerStall(t: PipelineViewTask) {
  if (t.readOnly || t.daemonAlive || t.arbitrating || !t.stall) {
    return false;
  }

  return Boolean(stallNodeId(t)) && t.stall.stage !== 'SANDBOX' && t.stall.kind !== 'crashed';
}

/**
 * Вопрос bootstrap открывает узел своей фазы при совпадении имён scout.
 * Карта registry keys сама по себе не различает отдельную разведку и основной маршрут.
 */
function stallNodeId(t: PipelineViewTask) {
  if (t.stall?.phase === 'bootstrap') {
    return Object.entries(t.graph?.nodeOrigins || {}).find(([, origin]) => (
      origin.scope === 'bootstrap' && origin.originId === 'scout'
    ))?.[0] || '';
  }

  const keys = t.graph?.keys || {};

  return Object.keys(keys).find((id) => keys[id] === t.stall?.stage) || '';
}
/**
 * Разбор арбитра, относящийся к УЗЛУ.
 *
 * Источник — история арбитражей попытки (`graph.arbiterLog`), поэтому разбор виден и на
 * пройденном узле: «кто двигал курсор» остаётся вопросом и после того, как маршрут поехал
 * дальше. Последняя карточка остановки берётся запасным путём — для записей, сохранённых
 * до появления истории, — и только если она про этот же узел: карточка привязана к
 * попытке, и чужой разбор выглядел бы ответом на сегодняшний вопрос.
 */
function arbiterCardFor(task: PipelineViewTask | null, nodeId: string) {
  const log = task?.graph?.arbiterLog;
  const fromLog = Array.isArray(log)
    ? log.find((row) => row?.node === nodeId && row?.card?.what)
    : null;

  if (fromLog) {
    return fromLog;
  }

  const card = task?.stall?.arbiter;

  if (!card?.card?.what) {
    return null;
  }

  return !card.node || card.node === nodeId ? card : null;
}

/**
 * Вход из признака открывает вкладку арбитра и ставит фокус в поле сообщения.
 * Содержимое этапа остаётся на своей вкладке и не теряется при возвращении.
 */
async function openArbiterFromStage() {
  stageTab.value = 'arbiter';
  await nextTick();
  document.querySelector<HTMLElement>('[data-role="arbiter-conversation"] textarea')?.focus();
}

/**
 * Все входы остановки открывают один и тот же узел и его диалог.
 * У ворот и разведки сохраняется существующий порядок ответа.
 */
function openStallAnswer(task: PipelineViewTask) {
  openStallStage(task);
}

/** Открывает узел, на котором стоит остановка: решение принимают там. */

/**
 * Открывает узел текущей остановки по ключам того же графа.
 * При отсутствии узла не создаёт пустую модалку.
 */
function openStallStage(t: PipelineViewTask) {
  const nodeId = stallNodeId(t);

  if (!nodeId) {
    return;
  }

  const definition = t.graph?.nodes?.[nodeId] || [];

  openStage(t, {
    id: nodeId,
    label: definition[1] || nodeId,
    subtitle: definition[2] || '',
    status: t.graph?.statuses?.[nodeId] || 'stall',
  });
}

// Отдельный разбор арбитра: узел, его карточка и вопросы. Живёт рядом с модалкой узла,
// а не внутри неё — вопрос у него один, и ширина нужна вся.

function canArbitrate(t: PipelineViewTask) {
  // Признак считает СЕРВЕР одним правилом (`stopIsArbitrable`), общим с гейтом самого
  // арбитра: раньше здесь стояла своя копия сравнения с `no-progress`, и после
  // расширения арбитра на вызов человека узлом она бы молча разошлась с ним.
  return !t.readOnly && !t.daemonAlive && t.stall?.arbitrable === true && !t.arbitrating;
}

// Идёт ли разбор ПРЯМО СЕЙЧАС — знает сервер, а не окно. Прежний признак жил только в
// нажавшем окне, поэтому автоматический обход вотчера не показывался нигде: задача
// выглядела вставшей, и человек шёл делать руками работу, которую в этот момент делал
// арбитр. Ровно то ложное чувство «конвейер встал, надо быть курьером».
//
// Подпись — общая (`shared/arbiterRun.ts`): её показывают три поверхности (свёрнутая
// карточка, узел схемы и модалка узла), и своя копия в каждой разъехалась бы.

/**
 * Разбирается ли ОТКРЫТЫЙ узел. Плашка на соседнем узле обещала бы работу там, где её
 * нет: арбитр занимается остановкой, а она принадлежит одному узлу.
 */
const stageArbitrating = computed(() => {
  if (!stage.value) {
    return null;
  }

  const task = tasks.value.find((x) => Number(x.task) === Number(stage.value!.task));

  if (!task?.arbitrating) {
    return null;
  }

  return nodeIsArbitrated(stage.value!.status, task.arbitrating) ? task.arbitrating : null;
});


/**
 * Передаёт остановку читающему арбитру по нажатию человека.
 * Открывает диалог узла после сохранения операции разбора.
 */
async function arbitrate(task: TaskId) {
  if (pendingCardActions.value.has(task)) {
    return;
  }

  pendingCardActions.value = new Map(pendingCardActions.value).set(task, 'arbitrate');

  try {
    await api.post(`/api/tasks/${task}/arbitrate`);
    await load();

    const current = tasks.value.find((row) => Number(row.task) === Number(task));

    if (current) {
      openStallStage(current);
    }
  } catch (error) {
    await alertDialog(messageRef('core.pipelineRazborNeUdalosNachat', {
      errorMessageerror: errorMessage(error, ''),
    }));
  } finally {
    const remaining = new Map(pendingCardActions.value);

    remaining.delete(task);
    pendingCardActions.value = remaining;
  }
}

/**
 * Карточка прерывает только показанный ход арбитра и обновляет живую отметку.
 * Общая блокировка действий задачи защищает от повторного нажатия до ответа.
 */
async function stopArbiter(task: PipelineViewTask) {
  const operationId = task.arbitrating?.runId;

  if (!operationId || pendingCardActions.value.has(task.task)) {
    return;
  }

  pendingCardActions.value = new Map(pendingCardActions.value).set(task.task, 'stopArbiter');

  try {
    await arbiterConversationApi.stop(String(task.task), operationId);
    await load();
  } catch (error) {
    await alertDialog(errorMessage(error, translate('core.arbiterStopFailed')));
  } finally {
    const remaining = new Map(pendingCardActions.value);

    remaining.delete(task.task);
    pendingCardActions.value = remaining;
  }
}

// Оборвавшийся прогон продолжает человек кнопкой: новый start движок отклонит,
// пока у задачи есть открытая попытка. Исторические записи остаются только чтением.
// Созданный без старта конвейер ждёт той же кнопки, но пока стенд поднимается
// (holdPending), старт недоступен: resume упёрся бы в частичную песочницу.
function canResume(t: PipelineViewTask) {
  return !t.readOnly && !t.daemonAlive && !t.holdPending && !!t.attempt
    && t.manualStop !== 'stopping'
    && t.cleanupAction?.mode !== 'stop'
    && !['completed', 'abandoned'].includes(t.result || '');
}

function canRetrySandbox(t: PipelineViewTask) {
  return !t.readOnly && t.workspaceMode !== 'shared' && t.stall?.stage === 'SANDBOX';
}

function canDestroySandbox(t: PipelineViewTask) {
  return !t.readOnly && t.workspaceMode !== 'shared';
}
// «Закрыть задачу» = убрать прогон с экрана в архив. Разрешено, когда GrigDesk нечего
// сносить: стенда нет ЛИБО стенд не его. Прежнее условие смотрело только на порт фронта
// и молча означало «есть порт = есть НАША песочница, закрывать через снос стенда». В
// shared-режиме порт есть всегда (стенд общий, живёт вне задачи и переживает её), а
// кнопки «снести стенд» там нет по определению — доведённый до конца прогон оставался
// на экране НАВСЕГДА: убрать его было нечем ни одной кнопкой. Ровно так залипла
// выполненная задача тестового профиля. Сервер в shared-режиме при закрытии не
// трогает ни стенд, ни ветки — только переносит проекцию реестра в архив.
function canCloseTask(t: PipelineViewTask) {
  return !t.readOnly && !t.graph.sandbox && (!t.graph.fePort || !canDestroySandbox(t));
}


/**
 * Один список сохраняет независимые гейты и действия во всех видах карточки.
 * Главное действие выбирается после отбора: retry не вытесняет доступный resume.
 */
function cardActions(t: PipelineViewTask): PipelineCardAction[] {
  const actions: PipelineCardAction[] = [];
  const pendingAction = pendingCardActions.value.get(t.task);

  /**
   * Общие атрибуты действия задаются один раз после проверки права в родителе.
   * Локальный список не меняет загрузку, подтверждения и эффекты обработчиков.
   */
  const add = (
    id: PipelineCardActionId,
    label: string,
    hint: string,
    loadingLabel: string,
    className: string,
  ) => {
    actions.push({
      id,
      label,
      hint,
      loadingLabel,
      className,
      role: id === 'answer' ? 'pipeline-stall-answer-open' : 'pipeline-compact-action',
      tone: ['stop', 'stopArbiter', 'down', 'close'].includes(id) ? 'danger' : 'accent',
      disabled: pendingAction !== undefined || t.manualStop === 'stopping',
      loading: pendingAction === id,
      primary: false,
    });
  };

  if (canAnswerStall(t)) {
    const dialogEntry = t.stall?.phase !== 'bootstrap'
      && Boolean(t.stall?.arbitrable || t.stall?.conversation || arbiterAsksHuman(t));

    add(
      'answer', dialogEntry ? translate('core.arbiterDialogTitle') : translate('core.coreOtvetitIProdolzhit'),
      dialogEntry ? translate('core.arbiterEntryHint')
        : t.stall?.phase === 'bootstrap' ? translate('core.coreOtkroetVoprosRazvedkiI')
          : translate('core.coreOtkroetUzelTamUkazanie'),
      translate('core.coreOtkryvayuReshenie'), 'sbretry',
    );
  }

  if (canArbitrate(t)) {
    add(
      'arbitrate', `⚖ ${translate('core.arbiterAnalyzeStop')}`,
      arbiterAsksHuman(t) ? translate('core.coreArbitrUzheOtdalReshenie')
        : translate('core.coreArbitrIzuchitOstanovkuI'),
      translate('core.coreArbitrRazbiraet'), 'sbretry',
    );
  }

  if (!t.readOnly && t.arbitrating?.runId) {
    add('stopArbiter', translate('core.arbiterStop'), translate('core.arbiterStopHint'),
      translate('core.arbiterStopping'), 'sbstop');
  }

  if (canRetrySandbox(t)) {
    add(
      'retry', translate('core.corePerezapustitStend'),
      translate('core.coreSnesetOstatkiPesochnitsyI'),
      translate('core.corePerezapuskayuStend'), 'sbretry',
    );
  }

  if (canResume(t)) {
    // Созданный без старта конвейер человек запускает явно: действие то же (resume),
    // но подпись и подсказка говорят о старте, а не о продолжении оборванного.
    if (t.held) {
      add(
        'resume', translate('core.coreZapustitProgon'), translate('core.coreKonveyerSozdanBezZapuska'),
        translate('core.coreZapuskayuProgon'), 'sbresume',
      );
    } else {
      add(
        'resume', translate('core.coreProdolzhitProgon'), translate('core.coreTaZhePopytkaPoedet'),
        translate('core.coreProdolzhayuProgon'), 'sbresume',
      );
    }
  }

  if (canStop(t) || !t.readOnly && !t.daemonAlive && t.cleanupAction) {
    add('stop', translate('core.coreOstanovit'), translate('core.coreOstanovitProgonPopytkuMozhno'),
      translate('core.coreOstanavlivayuProgon'), 'sbstop');
  }

  if (t.graph.fePort && canDestroySandbox(t)) {
    add(
      'down',
      translate('core.coreSnestiStend'),
      translate('core.coreSnesetStendZadachiPosle'),
      translate('core.taskSnoshuStend'),
      'sbdown',
    );
  }

  if (canCloseTask(t)) {
    add('close', translate('core.coreZakrytZadachu'), translate('core.coreUberetProgonSEkrana'),
      translate('core.coreZakryvayuZadachu'), 'sbdown sbclose');
  }

  const human = t.stall?.stop === 'human' || (!t.stall?.stop && t.stall?.kind === 'human');
  const question = t.stall?.phase === 'bootstrap' || arbiterAsksHuman(t)
    || (human && t.stall?.outcome !== 'exhausted');
  const priority: PipelineCardActionId[] = question
    ? ['stopArbiter', 'answer', 'retry', 'arbitrate', 'resume', 'stop', 'down', 'close']
    : ['stopArbiter', 'retry', 'arbitrate', 'resume', 'answer', 'stop', 'down', 'close'];
  const primary = priority.find((id) => actions.some((action) => action.id === id));

  return actions.map((action) => ({ ...action, primary: action.id === primary }));
}

/**
 * Компонент действий только сообщает выбор, а эффекты остаются в родителе.
 * Прежние обработчики сохраняют подтверждения, HTTP и блокировку повторного запроса.
 */
function runCardAction(t: PipelineViewTask, id: PipelineCardActionId) {
  const handlers = {
    answer: () => openStallAnswer(t),
    arbitrate: () => arbitrate(t.task),
    stopArbiter: () => stopArbiter(t),
    retry: () => sandboxRetry(t.task),
    resume: () => resumeRun(t.task, t.held === true),
    stop: () => stopRun(t.task, t.daemonAlive ? undefined : t.cleanupAction?.identity),
    down: () => sandboxDown(t.task),
    close: () => closeTask(t),
  };

  return handlers[id]();
}

/**
 * Продолжает оборвавшийся прогон после подтверждения человека.
 * Повторная команда блокируется до завершения запроса и обновления списка.
 * Созданный без старта конвейер тем же действием стартует впервые: подтверждение
 * говорит о запуске и назначенных исполнителях, а не о продолжении обрыва.
 */
async function resumeRun(task: TaskId, held = false) {
  if (pendingCardActions.value.has(task)) {
    return;
  }
  if (!await confirmDialog(
    held
      ? messageRef('core.pipelineZapustitSozdannyyKonveyerTask', { task })
      : messageRef('core.pipelineProdolzhitProgonZadachiTask', { task }),
    { okText: held ? translate('core.coreZapustit') : translate('core.browserResume') },
  )) {
    return;
  }

  pendingCardActions.value = new Map(pendingCardActions.value).set(task, 'resume');

  try {
    await api.post(`/api/tasks/${task}/resume`);
    await load();
  }
  catch (e) {
    alertDialog(messageRef('core.pipelineNeUdalosProdolzhitErrormessagee', {
      errorMessagee: errorMessage(e, ''),
    }));
  }

  finally {
    const s = new Map(pendingCardActions.value);

    s.delete(task);
    pendingCardActions.value = s;
  }
}

// Работающий конвейер останавливает человек кнопкой: движок получает TERM и
// убирает за собой сам, попытка остаётся открытой для «продолжить прогон».
function canStop(t: PipelineViewTask) {
  return !t.readOnly && t.daemonAlive;
}

const bulkScopes = ['all', 'project'] as const;
const bulkActions = [
  {
    id: 'resume',
    label: 'core.startPipelines',
    loading: 'core.startingPipelines',
    all: 'core.startAllPipelines',
    project: 'core.startTabPipelines',
  },
  {
    id: 'stop',
    label: 'core.stopPipelines',
    loading: 'core.stoppingPipelines',
    all: 'core.stopAllPipelines',
    project: 'core.stopTabPipelines',
  },
] as const;
const bulkBusy = ref<BulkAction | null>(null);
const bulkCounts = computed(() => ({
  resume: {
    project: bulkCandidates('resume', 'project').length,
    all: bulkCandidates('resume', 'all').length,
  },
  stop: {
    project: bulkCandidates('stop', 'project').length,
    all: bulkCandidates('stop', 'all').length,
  },
}));

/**
 * Область команды берётся из вкладки проекта, независимо от фильтра состояния.
 * Общие гейты карточек исключают историю, завершённые и уже занятые прогоны.
 */
function bulkCandidates(action: BulkAction, scope: BulkScope) {
  const source = scope === 'all' ? tasks.value : projectTasks.value;
  const eligible = action === 'resume' ? canResume : canStop;

  return source.filter((task) => eligible(task) && task.manualStop !== 'stopping'
    && !pendingCardActions.value.has(task.task));
}

/**
 * Фиксирует выбранные задачи до первого запроса и блокирует повторные команды.
 * Отказ одной задачи не мешает остальным; итоговый снимок перечитывается один раз.
 */
async function runBulkAction(action: BulkAction, scope: BulkScope) {
  if (bulkBusy.value !== null || !loaded.value || error.value) {
    return;
  }

  const selected = bulkCandidates(action, scope);

  if (!selected.length) {
    return;
  }

  const failures: string[] = [];
  const eligible = action === 'resume' ? canResume : canStop;

  bulkBusy.value = action;
  pendingCardActions.value = new Map([
    ...pendingCardActions.value,
    ...selected.map((task) => [task.task, action] as const),
  ]);

  try {
    for (const selectedTask of selected) {
      const task = tasks.value.find((item) => item.task === selectedTask.task);

      if (!task || task.attempt !== selectedTask.attempt || !eligible(task)) {
        continue;
      }

      try {
        const body = action === 'resume' ? { attempt: task.attempt, profile: task.profile } : undefined;

        await api.post(`/api/tasks/${task.task}/${action}`, body);
      } catch (e) {
        failures.push(`#${task.task}: ${errorMessage(e, '')}`);
      }
    }

    await load();
  } finally {
    const busy = new Map(pendingCardActions.value);

    for (const task of selected) {
      busy.delete(task.task);
    }

    pendingCardActions.value = busy;
    bulkBusy.value = null;
  }

  if (failures.length) {
    await alertDialog(translate('core.pipelineBulkFailures', { failures: failures.join('\n') }));
  }
}


/**
 * Останавливает работающий прогон после подтверждения человека.
 * Состояние перечитывается перед снятием блокировки повторной команды.
 */
async function stopRun(task: TaskId, expectedCleanup?: string) {
  if (pendingCardActions.value.has(task)) {
    return;
  }
  if (!await confirmDialog(
    messageRef('core.pipelineOstanovitKonveyerZadachiTask', { task }),
    { danger: true, okText: translate('core.pipelineOstanovit') },
  )) {
    return;
  }

  pendingCardActions.value = new Map(pendingCardActions.value).set(task, 'stop');

  try {
    if (expectedCleanup) {
      await api.post(`/api/tasks/${task}/stop`, { expectedCleanup });
    } else {
      await api.post(`/api/tasks/${task}/stop`);
    }

    await load();
  }
  catch (e) {
    alertDialog(messageRef('core.pipelineNeUdalosOstanovitErrormessagee', {
      errorMessagee: errorMessage(e, ''),
    }));
  }

  finally {
    const s = new Map(pendingCardActions.value);

    s.delete(task);
    pendingCardActions.value = s;
  }
}

const ROUTE_ICON: Record<string, string> = {
  feature: '✨',
  debug: '🔍',
  trivial: '⚡',
  hunt: '🕵',
  perf: '⏱',
  dev: '🛠',
  quick: '⚡',
};

let loadPromise: Promise<void> | null = null;
let loadQueued = false;
let stateReloadTimer: ReturnType<typeof setTimeout> | null = null;
const STATE_RELOAD_DELAY_MS = 800;

/**
 * Один снимок страницы читает дешёвые state-файлы и их графы, затем обновляет уже
 * существующие B24-кеши. Вызов сериализован обёрткой `load`, чтобы старый ответ
 * никогда не перезаписал более свежий.
 */
async function loadSnapshot() {
  performanceLoading.value = true;

  try {
    const { tasks: list = [], silenceWindow: nextSilenceWindow }
      = decodePipelineTasks(await api.get('/api/tasks?sources=1'));
    const graphs = await Promise.all(
      list.map((t) => api.get(`/api/tasks/${t.task}/graph`).catch(() => null)
        .then((graph) => graph == null ? null : decodePipelineViewGraph(graph))),
    );

    silenceWindow.value = Number.isFinite(nextSilenceWindow) ? nextSilenceWindow! : 0;
    tasks.value = list.flatMap((task, index) => {
      const graph = graphs[index];

      return graph ? [{ ...task, graph }] : [];
    });
    // Каталог проверяется отдельно от графа. Старый сервер сохраняет прежний запрос названия.
    if (tasks.value.length) {
      void trackers.load().then(() => {
        if (canLoadTrackerTitle.value) {
          for (const task of tasks.value) {
            void taskStore.load(task.task).catch(() => {});
          }
        }
      });
    }

    void board.load();
    error.value = null;
  } catch (e) {
    error.value = errorMessage(e, '');
  } finally {
    performanceLoading.value = false;
    loaded.value = true;
  }
}

/**
 * Single-flight с одним trailing-проходом: частые SSE не создают параллельный веер
 * `/graph`, но изменение, пришедшее во время чтения, обязательно будет перечитано.
 */
function load(): Promise<void> {
  if (loadPromise) {
    loadQueued = true;

    return loadPromise;
  }

  loadPromise = (async () => {
    do {
      loadQueued = false;
      await loadSnapshot();
    } while (loadQueued);
  })().finally(() => {
    loadPromise = null;
  });

  return loadPromise;
}

// `state-change` может приходить каждые 300 мс. Небольшой throttle сохраняет живость
// страницы, но не превращает каждый fs.watch-event в полный перечит всех графов.
function scheduleStateReload() {
  if (stateReloadTimer) {
    return;
  }

  stateReloadTimer = setTimeout(() => {
    stateReloadTimer = null;
    load();
  }, STATE_RELOAD_DELAY_MS);
}

useSse((name) => {
  // Разбор арбитра не меняет файлы состояния, поэтому `state-change` его не приносит:
  // у начала и конца хода своё событие. Без него окно узнавало бы о работающем арбитре
  // только на следующем перечитывании — то есть тогда, когда всё уже кончилось.
  if (name === 'state-change' || name === 'arbiter-live') {
    scheduleStateReload();
  }
});
load();

// Класс полосы прогресса по текущему статусу.

/**
 * Выбирает цвет полосы по текущему статусу узла конвейера.
 * Ожидание и аварийная остановка сохраняют свои отдельные состояния.
 */
function progressClass(g: PipelineViewGraph) {
  const cur = g.progress.current;
  const s = cur ? g.statuses[cur] : 'done';

  if (s === 'run') {
    return 'pk-run';
  }
  if (s === 'wait' || s === 'premature') {
    return 'pk-wait';
  }
  if (['stall', 'fail', 'skipbad'].includes(s || '')) {
    return 'pk-stall';
  }

  return 'pk-done';
}

function currentLabel(g: PipelineViewGraph) {
  const cur = g.progress.current;

  return cur ? stripEmoji(g.nodes[cur]?.[1]) : translate('settings.done2');
}

function loopList(g: PipelineViewGraph) {
  return Object.entries(g.loops || {}).map(([k, n]) => `${stripEmoji(g.nodes[k]?.[1]) || k} ×${n}`);
}


/**
 * Определяет состояние карточки по всем статусам графа.
 * Остановка имеет приоритет над ожиданием и выполняющимися узлами.
 */
function cardState(g: PipelineViewGraph) {
  const vals = Object.values(g.statuses);

  if (vals.some((s) => ['stall', 'fail', 'skipbad'].includes(s || ''))) {
    return 'stall';
  }
  if (vals.includes('wait') || vals.includes('premature')) {
    return 'attn';
  }
  if (vals.includes('run')) {
    return 'act';
  }

  return '';
}
</script>

<style scoped>
.pipeline {
  container-name: pipeline-view;
  container-type: inline-size;
}

.pipeline-content {
  gap: 14px;
}

/* Общая шапка владеет высотой и полями, сетка раскладывает только controls.
   Проекты получают свободное место, состояния и вид собраны справа. */
.toolbar {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
}

.pipeline-run-controls {
  display: flex;
  align-items: center;
  gap: 4px;
}

.pipeline-run-separator {
  flex: none;
  width: 1px;
  height: 12px;
  margin-left: 8px;
  background: var(--line-2);
}

.pipeline-run-menu {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.pipeline-run-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  width: 100%;
}

.status-filter-copy {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.status-dot {
  flex: none;
  width: 5px;
  height: 5px;
  border-radius: var(--radius-round);
  background: var(--ink-mid);
}

/* Цвет точки задаётся её собственным тоном, а не классом кнопки. Селектор вида
   `.status-filter … .status-dot` означал бы, что раздел перекрашивает общий control,
   и упирался бы в границу UI-библиотеки; заодно исчезает вторая карта «статус → цвет»
   рядом с той, что уже уехала в `tone` самой кнопки. */
.status-dot[data-tone='accent'] {
  background: var(--accent);
}

.status-dot[data-tone='warning'] {
  background: var(--warn);
}

.status-dot[data-tone='danger'] {
  background: var(--bad);
}

.status-count {
  min-width: 1ch;
  color: currentColor;
  font-size: var(--font-sm);
  line-height: 1;
  text-align: center;
}

.toolbar-icon {
  width: 16px;
  height: 16px;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.filter-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 92px;
  border: 1px dashed var(--line-2);
  border-radius: var(--radius);
  color: var(--ink-mid);
  font-size: var(--font-md);
}

.ttl {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0;
  color: var(--ink-mid);
  font-size: var(--font-md);
  letter-spacing: .14em;
  text-transform: uppercase;
}

@container pipeline-view (max-width: 620px) {
  .filter-empty {
    align-items: flex-start;
    flex-direction: column;
    padding: 14px;
  }
}

/* Главный ряд измеряет только реально доступный ему левый участок. */
.project-strip {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  min-width: 0;
  overflow: clip visible;
}

.project-button-frame {
  display: inline-flex;
  flex: none;
  min-width: 0;
  max-width: 220px;
}

.project-option-copy,
.project-menu-copy {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.project-option-label,
.project-menu-copy > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.project-count {
  flex: none;
  color: currentColor;
  font-size: var(--font-sm);
  font-weight: 500;
}

.project-more-icon {
  width: 14px;
  height: 14px;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.project-menu {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.project-menu-copy {
  max-width: 260px;
}

.project-menu-copy > span {
  max-width: 220px;
}

.project-measure {
  position: absolute;
  top: 0;
  left: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  overflow: hidden;
  visibility: hidden;
  pointer-events: none;
  white-space: nowrap;
  contain: layout style;
}

.toolbar-secondary {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}

.status-scroll {
  flex: none;
}

.secondary-status-filters {
  display: flex;
  align-items: center;
  gap: 3px;
  width: max-content;
}

.secondary-status-filters > .ui-button {
  flex: none;
}

.status-menu {
  display: none;
  flex: none;
}

.status-menu-options {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.status-menu-option-copy {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.status-menu-trigger-copy {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.status-menu-current {
  min-width: 0;
  max-width: 110px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.compact-view-controls {
  display: flex;
  align-items: center;
  gap: 2px;
  padding-left: 8px;
  border-left: 1px solid var(--line);
}

/* Состояния вторичны: сначала у них исчезает текст, но точки, числа и доступные
   названия остаются. Проекты получают освободившуюся ширину автоматически. */
@container pipeline-view (max-width: 1160px) {
  .secondary-status-filters .status-filter-label:not(.is-all) {
    display: none;
  }
}

/* На узком экране пять состояний становятся одним меню справа, а не выталкивают
   проекты на вторую строку. */
@container pipeline-view (max-width: 760px) {
  .status-scroll {
    display: none;
  }

  .status-menu {
    display: block;
  }
}

@container pipeline-view (max-width: 620px) {
  .project-button-frame {
    max-width: 130px;
  }

  .status-menu-label {
    display: none;
  }
}

@container pipeline-view (max-width: 420px) {
  .project-button-frame {
    max-width: 90px;
  }

  .project-more .project-more-icon {
    display: none;
  }

  .status-menu-current {
    display: none;
  }

  .toolbar,
  .toolbar-secondary {
    gap: 4px;
  }

  .compact-view-controls {
    padding-left: 4px;
  }
}

/* Очередь и слоты не входят в графы: у каждого блока собственные loading/error и
   последний удачный снимок. Поэтому визуально это одна операционная полоса, но не
   одна карточка с общим условием отображения. */
.waitme { margin: 6px 0 0; font-size: var(--font-md); color: var(--warn);
  background: color-mix(in srgb, var(--warn) 12%, transparent); border: 1px solid color-mix(in srgb, var(--warn) 30%, transparent);
  border-radius: var(--radius-lg); padding: 6px 10px; }
.waitme.premature { color: var(--bad); background: color-mix(in srgb, var(--bad) 12%, transparent); border-color: color-mix(in srgb, var(--bad) 30%, transparent); }
.waitme .pm { color: var(--bad); }

/* Признак разбора в ленте: одна строка вместо четырёх абзацев. Полный текст живёт в
   модалке узла — лента отвечает на «где стоит и на ком», а не заменяет собой карточку. */
.sarbnote { display: flex; align-items: baseline; gap: 8px; margin-top: 8px; padding: 6px 10px;
  border-left: 3px solid var(--ink-mid); border-radius: var(--radius-lg); background: var(--surface-2);
  color: var(--ink-mid); font-size: var(--font-md); }
.sarbnote.human { border-left-color: var(--warn); color: var(--ink);
  background: color-mix(in srgb, var(--warn) 8%, transparent); }
.sarbicon { flex: none; }
.sarbnote-text { min-width: 0; font-weight: 600; }
.sarbnote .samodel { margin-left: auto; }
.sarbopen { margin-top: 0; align-items: center; }
.sarbmore { margin-left: auto; flex: none; }
.err { color: var(--bad); }

.card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius);
  padding: 14px 16px; box-shadow: var(--shadow); border-left: 3px solid var(--line); }
.card.attn { border-left-color: var(--warn); }
.card.act { border-left-color: var(--accent); }
.card.stall { border-left-color: var(--bad); }

.head { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
.route { font-size: var(--font-sm); text-transform: uppercase; letter-spacing: .06em; color: var(--accent);
  background: color-mix(in srgb, var(--accent) 14%, transparent); padding: 2px 8px; border-radius: var(--radius-pill); }
.spacer { flex: 1; }
.daemon { font-size: var(--font-md); white-space: nowrap; }
.daemon.alive { color: var(--good); }
.daemon.idle { color: var(--ink-mid); }
.daemon.stall { color: var(--bad); font-weight: 600; }
.tracker-timer { flex: none; font-size: var(--font-md); white-space: nowrap; }
.tracker-timer.running { color: var(--good); }
.tracker-timer.stopped { color: var(--ink-mid); }
.elapsed { font-size: var(--font-md); color: var(--ink-mid); white-space: nowrap; }

.progress { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
.pbar-wrap { flex: 1; height: 6px; background: var(--surface-2); border-radius: var(--radius-pill); overflow: hidden; }
.pbar { height: 100%; border-radius: var(--radius-pill); transition: width .3s; }
.pbar.pk-run { background: var(--accent); }
.pbar.pk-wait { background: var(--warn); }
.pbar.pk-stall { background: var(--bad); }
.pbar.pk-done { background: var(--good); }
.pnum { font-size: var(--font-md); color: var(--ink-mid); flex: none; }
.pw { font-size: var(--font-md); color: var(--ink); flex: none; }

.gwrap { min-width: 0; margin: 8px 0; }

.strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
  border-top: 1px solid var(--line);
  padding-top: 10px;
  color: var(--ink-mid);
  font-size: var(--font-md);
}

.strip__context,
.strip__stand,
.strip__links {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  min-width: 0;
}

.strip__context {
  flex: 1 1 auto;
  gap: 8px 16px;
}

.strip__stand {
  gap: 8px;
}

.strip__links {
  gap: 6px;
}

.strip__actions {
  margin-inline-start: auto;
}

.chunk { display: inline-flex; align-items: center; gap: 6px; }
.chunk.warn { color: var(--warn); }
.chunk.halted { color: var(--bad); }
.chunk.building { color: var(--accent); }
.sdot { width: 8px; height: 8px; border-radius: var(--radius-round); }
.sdot.on { background: var(--good); }
.sdot.off { background: var(--ink-mid); }

.pipeline-title-static { flex: 1; min-width: 0; overflow: hidden; color: var(--ink);
  font-size: var(--font-lg); font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }

.outside { margin-top: 4px; }
.outside .ttl { font-size: var(--font-md); text-transform: uppercase; letter-spacing: .14em; color: var(--ink-mid); margin: 0 0 8px; }
.orow { display: flex; align-items: center; gap: 12px; background: var(--surface); border: 1px solid var(--line);
  border-radius: var(--radius-xl); padding: 10px 14px; margin-bottom: 8px; }
.oid { color: var(--ink-mid); font-size: var(--font-base); flex: none; }
.otimer { color: var(--good); font-size: var(--font-xl); flex: none; }

/* Окно узла разделяет чтение результата, настройку и решение человека.
   Шапка и вкладки постоянны; документ получает собственную спокойную поверхность. */
.stage-detail {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  container: pipeline-stage / inline-size;
  background: var(--surface);
}
.sh {
  flex: none;
  min-width: 0;
}
.sheading {
  min-width: 0;
  padding: 18px 20px 10px;
}
.stage-key {
  color: var(--accent);
  font-size: var(--font-md);
  font-weight: 600;
}
.sheading h3 {
  max-height: 84px;
  margin: 0;
  overflow-y: auto;
  color: var(--ink);
  font-size: 20px;
  font-weight: 650;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.shead-executor {
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 4px 9px;
  color: var(--ink-mid);
  font-size: var(--font-md);
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.shead-model {
  font-size: var(--font-sm);
}
.shead-state {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px 18px;
  flex-wrap: wrap;
}
.shead-state .jf {
  margin-left: 0;
}
.stage-context {
  flex: none;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 18px;
  padding: 0 20px 8px;
}
.stage-context .shead-state {
  flex: 1 0 100%;
}
.stage-task-context {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 12px;
}
.stage-context-label {
  flex: none;
  color: var(--ink-mid);
  font-size: var(--font-xs);
  white-space: nowrap;
}
.stage-context-label b {
  color: var(--ink);
  font-size: var(--font-sm);
}
.stage-task-title {
  min-width: 0;
  overflow: hidden;
  color: var(--ink-mid);
  font-size: var(--font-md);
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.stage-stand-context {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 12px;
}
.stage-stand-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--accent);
  font-size: var(--font-sm);
  text-decoration: none;
  white-space: nowrap;
}
.stage-stand-link:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}
.stage-stand-link b {
  color: inherit;
  font-weight: 500;
}
.stage-stand-state {
  max-width: 260px;
  color: var(--ink-mid);
  font-size: var(--font-sm);
  overflow-wrap: anywhere;
}
.stage-stand-state.building {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--accent);
}
.stage-navigation {
  flex: none;
  min-width: 0;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 0 20px;
  border-bottom: 1px solid var(--line);
  background: var(--surface);
}
.stage-tab-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 17px;
  height: 17px;
  padding: 0 3px;
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  color: var(--ink-mid);
  font: 10px var(--mono);
}
.stage-readonly {
  color: var(--ink-mid);
  font-size: var(--font-sm);
}
.stage-tab-panel {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.stage-section-heading {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.stage-section-heading h4 {
  margin: 0;
  color: var(--ink);
  font-size: var(--font-2xl);
  font-weight: 600;
  letter-spacing: -.025em;
}
.stage-section-heading p {
  margin: 0;
  color: var(--ink-mid);
  font-size: var(--font-md);
  line-height: 1.6;
}
.stage-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  min-height: 160px;
  padding: 20px 14px;
  text-align: center;
}
.stage-empty-symbol {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  color: var(--ink-mid);
  font-size: 26px;
}
.stage-empty h4 {
  margin: 0;
  color: var(--ink);
  font-size: var(--font-xl);
  font-weight: 550;
}
.stage-empty p {
  max-width: 36ch;
  margin: 0;
  color: var(--ink-mid);
  font-size: var(--font-md);
  line-height: 1.65;
}

/* Компактная строка метаданных */
.smeta { min-width: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.sbadge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 3px 8px;
  border-radius: var(--radius-sm);
  font-size: var(--font-sm);
  line-height: 1.4;
  overflow-wrap: anywhere;
}
/* Точка статуса: цвет и слово читаются одним знаком, как у узлов на графе. */
.sbadge::before { content: ''; flex: none; width: 5px; height: 5px; border-radius: var(--radius-round);
  background: currentColor; }
.sbadge.run { background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--accent); }
.sbadge.done { background: color-mix(in srgb, var(--good) 18%, transparent); color: var(--good); }
/* Разбор идёт: цвет тот же, что у узла на схеме, но со своим словом — «done» и
   «арбитр разбирает» не должны выглядеть одинаково. */
.sbadge.arb { background: color-mix(in srgb, var(--good) 18%, transparent); color: var(--good);
  animation: sarbfade 1.8s ease-in-out infinite; }
@keyframes sarbfade { 50% { opacity: .62; } }
@media (prefers-reduced-motion: reduce) { .sbadge.arb { animation: none; } }
.sbadge.wait, .sbadge.premature { background: color-mix(in srgb, var(--warn) 18%, transparent); color: var(--warn); }
.sbadge.pending, .sbadge.idle { background: var(--surface-2); color: var(--ink-mid); }
.sbadge.stall, .sbadge.skipbad, .sbadge.fail { background: color-mix(in srgb, var(--bad) 18%, transparent); color: var(--bad); }
.sbadge.skip { background: var(--surface-2); color: var(--ink-mid); }
.smchip { flex: none; padding: 3px 8px; border-radius: var(--radius-md); background: var(--surface-2); color: var(--ink-mid);
  font-size: var(--font-sm); line-height: 1.35; white-space: nowrap; }
.smchip.failed { color: var(--bad); background: color-mix(in srgb, var(--bad) 12%, transparent); }
/* Разбор арбитра в плашке остановки. Человеческая формулировка стоит выше сырых находок
   по значимости, поэтому у неё акцентная рамка, а не приглушённый вид справки. */
/* Идущий разбор. Акцентная, но НЕ тревожная плашка: работа не стоит, а движется —
   красный и жёлтый здесь означали бы обратное. Вертится только точка: полоса прогресса
   обещала бы известную длительность, а ход арбитра длится сколько потребуется. */
.sarbrun { display: flex; align-items: center; gap: 8px; margin-top: 8px;
  padding: 8px 11px; border-radius: var(--radius-lg);
  border-left: 3px solid var(--good);
  background: color-mix(in srgb, var(--good) 8%, transparent);
  color: var(--ink); font-size: var(--font-md); }
/* В модалке плашка стоит первой строкой тела, поэтому верхнего отступа ей не нужно. */
.sarbrun.sarbnode { margin: 0 0 10px; }
.sarbspin { width: 9px; height: 9px; flex: none; border-radius: var(--radius-round);
  background: var(--good); animation: sarbpulse 1.1s ease-in-out infinite; }
.sarbtxt { font-weight: 600; }
.sarbmeta { margin-left: auto; color: var(--ink-mid); font-size: var(--font-xs); opacity: .8; }
@keyframes sarbpulse { 0%, 100% { opacity: .35; transform: scale(.82); }
  50% { opacity: 1; transform: scale(1); } }
@media (prefers-reduced-motion: reduce) { .sarbspin { animation: none; opacity: .9; } }
.samodel { margin-left: auto; color: var(--ink-mid); font-size: var(--font-xs); opacity: .8; }

/* Находки узла. Свой блок и свой скролл, а не строка внутри `.snotices`: пять
   замечаний по три строки каждое не помещаются в 130px дайджеста, а обрезать здесь
   нечего — это и есть то, ради чего человека позвали. */
.sverdict { min-width: 0; }
.svhead { display: flex; align-items: baseline; gap: 8px; }
.svhead .sclbl { margin-bottom: 6px; }
.svfiles { margin-left: auto; color: var(--ink-mid); font-size: var(--font-xs); opacity: .75; }
.svlist { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 7px; }
.svlist li { padding: 8px 11px; border-left: 3px solid var(--warn); border-radius: var(--radius-lg);
  background: var(--surface-2); color: var(--ink); font-size: var(--font-md); line-height: 1.45;
  overflow-wrap: anywhere; }
/* Отложенная находка не требует действия сейчас — она обязана визуально уступать
   блокирующей, иначе список из пяти пунктов читается как пять срочных дел. */
.svlist li.deferred { border-left-color: var(--line); color: var(--ink-mid); }
.svanchor { display: block; margin-bottom: 3px; color: var(--ink-mid); font-size: var(--font-sm); opacity: .85; }
.svmore { margin-top: 7px; color: var(--ink-mid); font-size: var(--font-sm); }
/* Остановка на человеке — единственный случай, где блок сам является вызовом. */
.sverdict.human .sclbl { color: var(--warn); opacity: 1; }
.snotices { min-width: 0; display: flex; flex-direction: column; gap: 7px; }
.scomment { margin: 0; padding: 8px 11px; border-left: 3px solid var(--line); border-radius: var(--radius-lg);
  background: var(--surface-2); color: var(--ink-mid); font-size: var(--font-md); line-height: 1.45;
  white-space: pre-wrap; overflow-wrap: anywhere; }
.scomment.failed { color: var(--ink); border-left-color: var(--bad);
  background: color-mix(in srgb, var(--bad) 9%, transparent); }
.sclbl { display: block; margin-bottom: 2px; color: var(--ink-mid); font-size: var(--font-xs); text-transform: uppercase;
  letter-spacing: .055em; opacity: .8; }
.jf { font-size: var(--font-sm); color: var(--ink-mid); padding: 2px 8px; border-radius: var(--radius-md);
  background: var(--surface-2); text-transform: none; letter-spacing: 0; margin-left: auto; }
.jf.on { color: var(--good); background: color-mix(in srgb, var(--good) 12%, transparent); }

/* Две смысловые области вместо стопки карточек: содержимое и управление.
   Прокрутка каждой области сохраняет вкладки и нижние действия на месте. */
.sconversation {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
.sworkspace {
  min-width: 0;
  min-height: 0;
  flex: 1;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  grid-template-areas: "main rail";
  overflow: hidden;
  background: var(--surface);
}
.sworkspace.main-only {
  grid-template-columns: minmax(0, 1fr);
  grid-template-areas: "main";
}
.sworkspace.rail-only {
  grid-template-columns: minmax(0, 1fr);
  grid-template-areas: "rail";
}
.smain, .srail {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}
.smain {
  --stage-main-padding: 18px;
  grid-area: main;
  padding: 0 var(--stage-main-padding) var(--stage-main-padding);
}
/* Верхний отступ прокручивается с панелью, чтобы липкая шапка документа
   доходила до края колонки и не оставляла полосу с текстом над собой. */
.smain > .stage-tab-panel {
  padding-top: var(--stage-main-padding);
}
.srail {
  grid-area: rail;
  padding: 18px 16px;
  border-left: 1px solid var(--line);
  background: color-mix(in srgb, var(--ground) 46%, var(--surface));
}
.stage-rail-heading {
  color: var(--ink-mid);
  font-size: var(--font-xs);
  text-transform: uppercase;
  letter-spacing: .1em;
}
.sworkspace.rail-only .srail {
  border-left: 0;
}
.sect {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.secth {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--ink);
  font-size: var(--font-base);
  font-weight: 600;
  line-height: 1.4;
}
.content-sect {
  padding: 0;
}

/* Фактическая multi-AI цепочка этапа и история аварийных переключений. */
.runner-sect {
  gap: 16px;
}
/* Цепочка — справка, а не выбор: одна мелкая строка чипов, без заливки и веса. */
.runner-chain { display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
  font-size: var(--font-sm); color: var(--ink-mid); }
.runner-chain-lbl { text-transform: uppercase; letter-spacing: .06em; font-size: var(--font-xs); opacity: .8; }
.runner-arrow { flex: none; opacity: .7; }
.runner-hop { min-width: 0; display: inline-flex; align-items: baseline; gap: 5px; padding: 2px 8px;
  border: 1px solid color-mix(in srgb, var(--line) 75%, transparent); border-radius: var(--radius-pill); }
.runner-hop small { color: var(--ink-mid); font: 10px/1.4 var(--mono); opacity: .75; overflow-wrap: anywhere; }
.runner-hop.reserve { border-style: dashed; }
.runner-hop.actual { color: var(--ink); border-color: color-mix(in srgb, var(--accent) 45%, var(--line)); }
.runner-current { padding: 7px 9px; border-radius: var(--radius-lg); background: var(--surface-2); color: var(--ink-mid);
  font-size: var(--font-md); line-height: 1.4; overflow-wrap: anywhere; }
.runner-current.switched { color: var(--warn); }
.runner-attempts {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}
.runner-attempt-title { position: sticky; top: 0; z-index: 1; padding: 0 4px 5px; background: var(--ground);
  color: var(--ink-mid); font-size: var(--font-xs); text-transform: uppercase; letter-spacing: .065em; }
.runner-attempt { min-height: 27px; display: grid;
  grid-template-columns: 34px 72px minmax(110px, 1fr) auto auto;
  align-items: center; gap: 8px; padding: 3px 6px; border-radius: var(--radius-md); color: var(--ink-mid); font-size: var(--font-sm); }
.runner-attempt:nth-child(odd) { background: color-mix(in srgb, var(--surface-2) 55%, transparent); }
.runner-attempt-model { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.runner-attempt-cost { justify-self: end; white-space: nowrap; color: var(--ink-low); }
.runner-result { justify-self: end; white-space: nowrap; }
.runner-result.runner-result-detail {
  grid-column: 1 / -1;
  grid-row: auto;
  justify-self: stretch;
  white-space: normal;
  overflow-wrap: anywhere;
}
.runner-result.success { color: var(--good); }
.runner-result.switched { color: var(--accent); }
.runner-result.failed { color: var(--warn); }
.runner-switches { display: flex; flex-wrap: wrap; gap: 7px; }
/* Выбор исполнителя до запуска этапа (override) — главное действие блока, отсюда карточки. */
.runner-override { display: flex; flex-direction: column; gap: 8px; }
.runner-override-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.runner-picks {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 136px), 1fr));
  gap: 8px;
  margin-bottom: 4px;
}
.executor-tile-label {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.executor-tile-icon {
  display: grid;
  place-items: center;
  flex: 0 0 24px;
  color: var(--ink-mid);
}
.executor-check {
  flex: none;
  color: var(--accent);
  font-size: var(--font-md);
}
.stage-soon {
  flex: none;
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  color: var(--accent);
  font-size: var(--font-xs);
}
.runner-reset { align-self: center; margin-left: auto; }
.runner-hint { margin: 0; font-size: var(--font-sm); color: var(--ink-mid); line-height: 1.4; }

/* Живая лента действий */
.live-dot { width: 8px; height: 8px; border-radius: var(--radius-round); background: var(--bad);
  animation: live-pulse 1.2s ease-in-out infinite; display: inline-block; }
@keyframes live-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .3; } }
.live-feed { max-height: 280px; overflow-y: auto; background: color-mix(in srgb, var(--ground) 88%, #000);
  border: 1px solid var(--line); border-radius: var(--control-radius); padding: 4px 0; }
.lf-row { display: flex; align-items: flex-start; gap: 8px; padding: 5px 12px; font-size: var(--font-md);
  border-bottom: 1px solid color-mix(in srgb, var(--line) 40%, transparent); }
.lf-row:last-child { border-bottom: none; }
.lf-row.run { background: color-mix(in srgb, var(--accent) 6%, transparent); }
.lf-icon { flex: none; width: 18px; text-align: center; font-size: var(--font-base); line-height: 1.4; }
.lf-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.lf-name { font-weight: 600; color: var(--ink); }
.lf-desc { color: var(--ink-mid); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lf-text { color: var(--ink-mid); font-style: italic; overflow-wrap: anywhere; }
.lf-sub { font-size: var(--font-sm); color: var(--ink-mid); }
.lf-st { flex: none; width: 16px; text-align: center; font-size: var(--font-sm); }
.lf-st.done { color: var(--good); }
.lf-st.run { color: var(--accent); animation: live-pulse 1s ease-in-out infinite; }
.lf-st.error { color: var(--bad); }
.lf-model { font-size: var(--font-xs); color: var(--ink-mid); margin-top: 6px; text-align: right; }

.log { max-height: 180px; overflow: auto; padding: 8px 10px; border: 1px solid var(--line);
  border-radius: var(--radius-lg); background: color-mix(in srgb, var(--ground) 88%, #000); }
.logline { padding: 2px 0; font-size: var(--font-md); overflow-wrap: anywhere; }
.small { font-size: var(--font-md); }
/* Название, навигация и текст документа используют одну ось и меру чтения.
   Колонка занимает свободное место целиком, пока не достигнет комфортной ширины строки. */
.document-sect {
  width: 100%;
  max-width: 880px;
  margin-inline: auto;
  gap: 0;
  padding: 0;
}
/* Вопросы узла. Номер и формулировка стоят НАД полем, а не сбоку: вопрос агента бывает
   в две строки, и боковая колонка сжимала бы поле ответа до нечитаемого. */
.rwq { display: flex; flex-direction: column; gap: 10px; margin-bottom: 10px; }
.rwqhead { color: var(--warn); font-size: var(--font-xs); text-transform: uppercase;
  letter-spacing: .055em; }
.rwqitem { display: flex; flex-direction: column; gap: 4px; }
.rwqlbl { display: flex; align-items: baseline; gap: 6px;
  color: var(--ink); font-size: var(--font-md); line-height: 1.4; }
.rwqnum { flex: none; min-width: 15px; color: var(--warn); font-weight: 600; }
.rwqsum { flex: 1; min-width: 0; }
.rwqfree { margin-bottom: 4px; color: var(--ink-mid); font-size: var(--font-sm); }
/* Сводка решений арбитра в воротах. Приглушённая: это справка перед решением человека,
   а не само решение — акцент здесь принадлежит кнопкам «Принять»/«Отклонить». */
.gwal { margin-bottom: 12px; padding-bottom: 10px;
  border-bottom: 1px solid color-mix(in srgb, var(--line) 70%, transparent); }
.gwalh { margin-bottom: 6px; color: var(--ink-mid); font-size: var(--font-xs);
  text-transform: uppercase; letter-spacing: .055em; }
.gwrow { display: flex; align-items: baseline; gap: 7px; margin-bottom: 4px;
  font-size: var(--font-md); line-height: 1.4; }
.gwtag { flex: none; padding: 1px 6px; border-radius: var(--radius-sm); font-size: var(--font-xs);
  background: color-mix(in srgb, var(--ink-mid) 18%, transparent); color: var(--ink-mid); }
/* Решение о границе задачи проверяют пристальнее снятого технического тупика. */
.gwrow.deferred .gwtag { background: color-mix(in srgb, var(--warn) 20%, transparent);
  color: var(--warn); }
.gwwhat { flex: 1; min-width: 0; color: var(--ink); }
/* Итог читается перед действием, а возврат обозначен самостоятельным шагом.
   Цвет предупреждения принадлежит кнопке и последствиям, без рамки вокруг всей формы. */
.situation-sect {
  padding-bottom: 16px;
  border-bottom: 1px solid var(--line);
}
.gate-sect, .rewind-sect {
  gap: 16px;
}
.rewind-heading {
  display: flex;
  align-items: center;
  gap: 11px;
}
.rewind-symbol {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  flex: none;
  border-radius: var(--radius-lg);
  background: color-mix(in srgb, var(--warn) 10%, transparent);
  color: var(--warn);
  font-size: 24px;
}
.rewind-caption {
  display: block;
  margin-top: 4px;
  color: var(--ink-mid);
  font-size: var(--font-xs);
}

.gate-lbl { font-size: var(--font-md); color: var(--ink); }
.gate-hint { margin: 0; color: var(--ink-mid); font-size: var(--font-md); line-height: 1.5; overflow-wrap: anywhere; }
.gbtns { display: flex; flex-wrap: wrap; gap: 8px; }

.sactions-context {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--ink-mid);
  font-size: var(--font-sm);
}
.stage-footer-dot {
  width: 5px;
  height: 5px;
  border-radius: var(--radius-round);
  background: var(--ink-mid);
}
.stage-footer-dot.done {
  background: var(--good);
}
.stage-footer-dot.run, .stage-footer-dot.arb {
  background: var(--accent);
}
.stage-footer-dot.stall {
  background: var(--warn);
}


@media (max-width: 980px) {
  .sworkspace {
    grid-template-columns: minmax(0, 1fr) 300px;
  }
  .smain {
    --stage-main-padding: 16px;
  }
  .srail {
    padding: 16px;
  }
}

@media (max-width: 700px) {
  .sworkspace, .sworkspace.main-only, .sworkspace.rail-only {
    display: flex;
    flex-direction: column;
    overflow-y: auto;
  }
  .smain, .srail {
    flex: none;
    overflow: visible;
    scrollbar-gutter: auto;
  }
  .srail {
    border-left: 0;
    border-bottom: 1px solid var(--line);
  }
}

@media (max-width: 600px) {
  .stage-task-context {
    flex-basis: 100%;
  }
  .stage-task-context {
    align-items: baseline;
    gap: 8px;
  }
  .stage-task-title {
    display: -webkit-box;
    white-space: normal;
    overflow-wrap: anywhere;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
  }
  .stage-stand-context {
    flex-wrap: wrap;
  }
  .stage-stand-link {
    min-height: 28px;
  }
  .stage-readonly {
    display: none;
  }
  .smain, .srail {
    padding: 14px 12px;
    gap: 20px;
  }
  .smain {
    --stage-main-padding: 14px;
    padding-top: 0;
  }
  .stage-tab-panel {
    gap: 16px;
  }
  .stage-section-heading h4 {
    font-size: var(--font-2xl);
  }
  .runner-attempt {
    grid-template-columns: 28px minmax(0, 1fr) auto;
    gap: 4px 6px;
  }
  .runner-attempt-model {
    grid-column: 2;
    grid-row: 2;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .runner-attempt-cost {
    grid-column: 3;
    grid-row: 2;
  }
  .runner-result {
    grid-column: 3;
    grid-row: 1;
  }
  .gbtns .btn {
    flex: 1 1 120px;
  }

}

@container pipeline-stage (max-width: 480px) {
  .sheading {
    padding: 10px 12px 8px;
  }
  .sheading h3 {
    max-height: 70px;
    font-size: var(--font-2xl);
  }
  .stage-context {
    max-height: 72px;
    padding: 0 12px 10px;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .shead-state {
    gap: 6px 14px;
  }
  .shead-executor {
    font-size: var(--font-sm);
    gap: 4px 6px;
  }
  .stage-navigation {
    gap: 0;
    padding: 0 12px;
  }
}

@media (max-height: 540px) {
  .sheading {
    padding-block: 6px;
  }
  .sheading h3 {
    max-height: 48px;
    font-size: var(--font-2xl);
  }
  .stage-context {
    max-height: 46px;
    padding-bottom: 6px;
    overflow-y: auto;
  }
}

@media (max-height: 700px) and (min-width: 601px) {
  .live-feed { max-height: 190px; }
  .runner-attempts { max-height: 200px; }
}
@media (max-width: 600px) {
  .pipeline-toolbar {
    display: none;
  }

  .card {
    min-width: 0;
    padding: 10px 12px 12px;
  }

  .head {
    flex-wrap: wrap;
    gap: 4px 8px;
    margin-bottom: 8px;
  }

  .head .ctitle {
    order: 10;
    flex: 1 0 100%;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .head .daemon {
    margin-inline-start: auto;
  }

  .progress {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 6px 10px;
  }

  .pw {
    grid-column: 1 / -1;
    grid-row: 1;
    overflow-wrap: anywhere;
  }

  .pbar-wrap,
  .pnum {
    grid-row: 2;
  }

  .strip {
    align-items: stretch;
    flex-direction: column;
    gap: 12px;
    padding-top: 12px;
  }

  .strip__context {
    flex: none;
    overflow-wrap: anywhere;
  }

  .strip__stand {
    display: grid;
    gap: 8px;
    width: 100%;
  }

  .strip__links {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }

  .strip__links > * {
    min-width: 0;
  }

  .strip__actions {
    margin-inline-start: 0;
  }
}
</style>
