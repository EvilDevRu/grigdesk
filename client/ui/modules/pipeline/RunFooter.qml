pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: bar
    objectName: "pipeline-footer"

    required property var pane
    readonly property var panel: pane.panel
    readonly property var feed: pane.feed
    readonly property var card: pane.card
    readonly property var labels: pane.labels
    readonly property var doc: pane.discussion
    readonly property var proposal: pane.proposal
    readonly property bool compact: pane.small
    readonly property bool busy: feed.writer.running
    readonly property bool stopping: feed.stopping
    readonly property bool running: main === "stop" && feed.canStop
    readonly property bool resumeControls: card?.command === "resume" && !stopping
        && (main === "resume" || main === "current")
    readonly property bool paused: resumeControls && feed.owner?.manual === "stopped"
    readonly property bool unconfirmed: (running || resumeControls) && feed.owner?.manual === "unconfirmed"
    readonly property bool gate: action === "gate"
    readonly property bool arbitrate: action === "arbiter"
    readonly property bool standalone: feed.following && !feed.history
    readonly property bool hasBasis: !feed.current?.document || feed.docName === feed.current.document
        && !feed.document.error && !!feed.doc?.basis
    readonly property bool custom: pane.apply && pane.targets.some(item => item.acceptsInstruction)
    readonly property string action: feed.history ? "history"
        : !feed.following && card?.command !== "stop" ? "return" : card?.command || ""
    readonly property string main: primaryAction()
    readonly property string secondary: main === "approve" ? "reject"
        : main === "stop" && !feed.following ? "current"
        : main === "retryAuto" && (pane.retryRead || !doc?.id) ? "start"
        : pane.canJump && (main === "current" || main === "arbiter" && feed.tab === "result") ? "goto"
        : arbitrate && custom && (["apply", "diagnose"].includes(main)
            || main === "start" && pane.retryRead) ? "custom" : ""
    readonly property string title: heading()
    readonly property string detail: description()
    readonly property color tone: unconfirmed ? Skin.colors.warn : stopping || paused ? Skin.colors.muted
        : running ? pane.fmt.live : gate ? Skin.colors.pending : pane.tone
    readonly property bool emphasis: stopping || paused || unconfirmed || running || gate
    readonly property bool shortButtons: width < Skin.limits.pipelineResult && !!secondary
    // Для разбора показываем действие рядом с тем предложением, к которому
    // оно относится. Срок авторазбора, ошибки и возврат остаются внизу.
    readonly property bool inlineReview: standalone && arbitrate && feed.tab === "arbiter"
        && !busy && !feed.rechecking && !feed.conversation.error && main !== "reload"
        && !pane.reviewDelayed && !pane.reviewPending
        && (pane.busy || !compact && ["apply", "diagnose", "custom", "discuss"].includes(main))
    readonly property bool stacked: compact && (!pane.tiny || unconfirmed)
    readonly property var verbs: ({
        approve: !shortButtons && feed.current?.id === "gate_accept"
            ? labels.pipeApproveResult : labels.pipeApprove,
        reject: labels.pipeReject,
        resume: card?.held ? labels.pipeStart : labels.pipeResume,
        stop: shortButtons ? labels.stop : labels.pipeStopRun,
        answer: labels.pipeAnswer,
        start: pane.reviewDelayed ? labels.pipeManualReview
            : pane.retryRead ? labels.pipeRepeatAnalysis : labels.pipeAnalyze,
        retryAuto: labels.pipeAutoRetryNow,
        custom: labels.pipeCustom,
        discuss: labels.pipeDiscuss,
        apply: compact ? labels.pipeApplyShort : labels.pipeApply,
        diagnose: labels.pipeDiagnose,
        goto: labels.pipeJump,
        current: shortButtons ? labels.pipeCurrentShort : labels.pipeCurrent,
        result: labels.pipeEndHistory,
        arbiter: labels.pipeArbiter,
        reload: labels.reload
    })

    visible: !inlineReview && (!!main || !!secondary || !!title)
    color: emphasis ? Qt.tint(Skin.colors.side, Qt.alpha(tone, 0.12)) : Skin.colors.side
    implicitHeight: Math.max(compact || pane.shortView ? 0 : Skin.sizes.pipelineDecision,
        layout.implicitHeight + (compact || pane.shortView ? Skin.space.md : Skin.space.xl) * 2)

    // Остановка относится к работающей попытке с любого этапа.
    // Для решения по документу сначала возвращаемся к текущему результату.
    function primaryAction() {
        if (busy) {
            return ""
        }
        if (feed.history) {
            return "result"
        }
        if (!feed.following && action !== "stop") {
            return "current"
        }
        if (card?.blocked || feed.queue.error || feed.graph.error) {
            return "reload"
        }
        if (feed.rechecking || stopping) {
            return ""
        }
        if (feed.gate) {
            return !hasBasis && feed.tab !== "result" ? "result" : "approve"
        }
        if (!feed.arbiter) {
            return action
        }
        if (feed.tab !== "arbiter") {
            return "arbiter"
        }
        if (feed.conversation.error) {
            return "reload"
        }
        if (!doc || pane.busy || doc.readOnly || !feed.writable) {
            return ""
        }
        if (pane.retryAuto) {
            return "retryAuto"
        }
        if (!doc.id) {
            return doc.state === "idle" ? "start" : ""
        }
        if (!pane.discuss || pane.reviewPending) {
            return ""
        }
        if (pane.retryRead) {
            return "start"
        }
        if (proposal?.kind === "diagnose") {
            return "diagnose"
        }
        if (pane.apply && proposal?.kind === "apply" && pane.destination) {
            return "apply"
        }
        return custom ? "custom" : "discuss"
    }

    function gateQuestion() {
        return feed.current?.id === "gate_plan" ? labels.pipeApprovePlan
            : feed.current?.id === "gate_cause" ? labels.pipeApproveCause : labels.pipeGate
    }

    // Короткое пояснение не заменяет проверку возможности команды.
    // Для неподдерживаемой попытки выводим только причину ограничения.
    function heading() {
        if (stopping) {
            return labels.pipeStoppingRun
        }
        if (busy) {
            const pending = feed.writer.pending
            if (pending?.kind === "runnerSave") {
                return labels.replySaving + " · " + pending.stageLabel
            }

            if (pending?.kind === "down" || pending?.kind === "close") {
                const action = pending.kind === "down" ? labels.pipeRemoving : labels.pipeClosing

                return action + " · #" + pending.task
            }

            return labels.pipeBusy
        }
        if (unconfirmed) {
            return labels.pipeStopUnconfirmed
        }
        if (running) {
            return pane.row?.silent ? pane.status : labels.pipeRunning
        }
        if (paused) {
            return labels.pipeStoppedManually
        }
        if (!standalone) {
            return feed.history ? labels.pipePrevious : feed.current?.label || ""
        }
        if (feed.rechecking) {
            return labels.loading
        }
        if (card?.blocked) {
            return labels[panel.writer.reason(card.blocked)] || labels.invalid
        }
        if (gate) {
            return gateQuestion()
        }
        if (arbitrate && pane.reviewDelayed) {
            return labels.pipeAutoScheduled
        }
        if (arbitrate && main === "apply") {
            return labels.pipeApplyQuestion.replace("{stage}", pane.destination.label)
        }
        if (pane.busy) {
            return doc?.state === "applying" ? labels.pipeApplying : labels.pipeAnalysis
        }
        if (arbitrate && pane.reviewPending) {
            return labels.pipeAutoDecision
        }
        if (arbitrate && feed.tab === "arbiter" && doc?.state === "interrupted") {
            return labels.pipeInterrupted
        }
        if (card?.readOnly) {
            return labels.pipeReadOnly
        }
        if (card?.preparing) {
            return labels.pipePreparing
        }
        return card?.terminal ? "" : pane.status
    }

    // Пояснение относится к текущему действию. Кнопки истории и
    // возврата к активному узлу не должны обещать продолжение маршрута.
    function description() {
        if (stopping) {
            return feed.current?.label || ""
        }
        if (running || paused || unconfirmed) {
            return [pane.fmt.position(card), feed.current?.label].filter(Boolean).join(" · ")
        }
        if (busy || feed.rechecking || !standalone || card?.blocked) {
            return ""
        }
        if (gate) {
            return labels.pipeApproveHint
        }
        if (arbitrate) {
            if (pane.reviewDelayed) {
                return pane.rebind ? labels.pipeRebindFirst : pane.fmt.retryNotice(pane.retry)
            }
            if (pane.reviewPending) {
                return doc.nextAutoReview === "diagnosis" ? labels.pipeAutoDiagnosis
                    : doc.nextAutoReview === "repair" ? labels.pipeAutoRepair : labels.pipeAutoReview
            }
            if (doc?.state === "interrupted") {
                return pane.retryRead && feed.tab === "arbiter" ? labels.pipeRepeatAnalysisHint : ""
            }
            return pane.busy || !doc?.id || feed.tab !== "arbiter" ? "" : labels.pipeNoAction
        }
        return action === "stop" ? feed.current?.label || "" : action === "resume"
            ? card?.held ? labels.pipeStartHint : labels.pipeResumeHint : ""
    }

    // Возврат и повтор чтения доступны без права записи. Для остановки
    // проверяем всю попытку, для решения человека ещё и основу документа.
    function enabledFor(kind) {
        if (kind === "stop") {
            return feed.canStop
        }
        if (["reload", "current", "result", "arbiter"].includes(kind)) {
            return true
        }
        return !busy && feed.writable && (!gate || hasBasis)
    }

    // Навигация безопасна сразу. Команды показывают отдельное окно с
    // адресом попытки, исходным вариантом и последствиями перехода.
    function invoke(kind) {
        if (kind === "current") {
            feed.choose(card.current, false)
        } else if (kind === "result" || kind === "arbiter") {
            feed.show(kind)
        } else if (kind === "reload") {
            feed.refresh(true)
        } else {
            panel.ask(kind)
        }
    }

    Rectangle {
        width: parent.width
        height: bar.emphasis ? Skin.sizes.emphasis : Skin.sizes.border
        color: bar.emphasis ? Qt.alpha(bar.tone, 0.65) : Skin.colors.line
    }
    ProgressTrack {
        objectName: "pipeline-write-progress"
        width: parent.width
        visible: bar.busy || bar.stopping
        value: 0
        indeterminate: visible
        description: bar.title
    }
    GridLayout {
        id: layout
        anchors.centerIn: parent
        width: Math.max(0, parent.width - 2 * bar.pane.headingInset)
        columns: bar.stacked ? 1 : 2
        rowSpacing: Skin.space.md
        columnSpacing: Skin.space.lg

        RowLayout {
            visible: !bar.compact || bar.stacked || !bar.main && !bar.secondary
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.xl
            Rectangle {
                visible: !bar.compact && (!bar.busy || bar.stopping)
                implicitWidth: bar.pane.shortView ? Skin.sizes.button : Skin.sizes.shortRow
                implicitHeight: width
                radius: width / 2
                color: Qt.alpha(bar.tone, 0.15)
                Glyph {
                    id: emblem
                    anchors.centerIn: parent
                    name: bar.stopping ? "loader" : bar.unconfirmed ? "alert"
                        : bar.paused ? "pause" : bar.running ? "pipeline"
                        : bar.gate ? "person" : bar.arbitrate ? "scales"
                        : bar.pane.fmt.icon(bar.pane.row?.group)
                    ink: bar.tone
                    size: Skin.sizes.pipelineDot
                    RotationAnimation on rotation {
                        running: bar.visible && bar.stopping && Skin.motion.spin > 0
                        loops: Animation.Infinite
                        from: 0
                        to: 360
                        duration: Skin.motion.spin
                        onStopped: emblem.rotation = 0
                    }
                }
            }
            ColumnLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: Skin.space.xs
                Caption {
                    objectName: "pipeline-action-heading"
                    visible: !!text
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: bar.title
                    color: bar.busy && !bar.stopping ? Skin.colors.accent : Skin.colors.ink
                    font.weight: Skin.text.strong
                    font.pixelSize: bar.compact ? Skin.text.label : Skin.text.panelTitle
                }
                RowLayout {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    spacing: Skin.space.sm
                    visible: !!bar.detail && (!bar.pane.shortView || !bar.compact)
                    Caption {
                        Layout.fillWidth: true
                        Layout.maximumWidth: elapsed.visible ? Math.ceil(implicitWidth) + 1 : Infinity
                        Layout.minimumWidth: 0
                        text: bar.detail
                        color: Skin.colors.soft
                        font.pixelSize: bar.compact ? Skin.text.body : Skin.text.label
                        maximumLineCount: bar.compact ? 1 : 2
                        wrapMode: Text.Wrap
                    }
                    Glyph {
                        visible: elapsed.visible
                        name: "clock"
                        size: Skin.sizes.iconDetail
                        ink: Skin.colors.soft
                        Layout.leftMargin: Skin.space.xs
                    }
                    Caption {
                        id: elapsed
                        objectName: "pipeline-action-time"
                        visible: bar.running && !!text
                        text: bar.pane.elapsed
                        font.pixelSize: bar.compact ? Skin.text.body : Skin.text.label
                        color: Skin.colors.soft
                    }
                    Item {
                        visible: elapsed.visible
                        Layout.fillWidth: true
                        Layout.preferredWidth: 0
                    }
                }
            }
        }
        RowLayout {
            visible: !!bar.main || !!bar.secondary
            Layout.fillWidth: bar.compact
            Layout.minimumWidth: 0
            Layout.maximumWidth: bar.compact ? layout.width : layout.width * 0.66
            spacing: Skin.space.lg
            Repeater {
                model: bar.inlineReview ? [] : [bar.secondary, bar.main]
                DeskButton {
                    required property string modelData
                    required property int index
                    objectName: "pipeline-action-" + modelData
                    visible: !!modelData
                    enabled: bar.enabledFor(modelData)
                    Layout.minimumWidth: 0
                    Layout.fillWidth: bar.compact
                    Layout.preferredWidth: Math.max(Skin.sizes.taskDue, implicitWidth)
                    Layout.preferredHeight: bar.pane.tiny ? Skin.sizes.button : Skin.sizes.shortRow
                    leftPadding: bar.compact ? Skin.space.md : Skin.space.xxl
                    text: bar.verbs[modelData] || ""
                    description: modelData === "stop" ? bar.labels.pipeStopRun : text
                    primary: index === 1
                    primaryColor: modelData === "stop" ? Skin.colors.warn : Skin.colors.accent
                    outline: primary ? "transparent" : Qt.alpha(bar.tone, 0.48)
                    flatStyle: !primary
                    ink: primary ? Skin.colors.accentInk : Skin.colors.ink
                    symbol: modelData === "stop" ? "stop" : bar.shortButtons ? ""
                        : modelData === "approve" ? "check"
                        : modelData === "reject" ? "close" : modelData === "custom" ? "edit"
                        : modelData === "resume" ? "play" : modelData === "apply" ? "history" : ""
                    filledSymbol: modelData === "stop"
                    iconSize: Skin.sizes.icon
                    font.pixelSize: bar.compact ? Skin.text.label : Skin.text.brand
                    labelWeight: primary ? Skin.text.strong : Skin.text.medium
                    onClicked: bar.invoke(modelData)
                }
            }
        }
    }
}
