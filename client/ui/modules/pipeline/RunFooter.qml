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
    readonly property bool gate: action === "gate"
    readonly property bool arbitrate: action === "arbiter"
    readonly property bool standalone: feed.following && !feed.history
    readonly property bool hasBasis: !feed.current?.document || feed.docName === feed.current.document
        && !feed.document.error && !!feed.doc?.basis
    readonly property bool custom: pane.apply && pane.targets.some(item => item.acceptsInstruction)
    readonly property string action: feed.history ? "history" : !feed.following ? "return"
        : card?.command || ""
    readonly property string main: primaryAction()
    readonly property string secondary: main === "approve" ? "reject"
        : main === "retryAuto" && (pane.retryRead || !doc?.id) ? "start"
        : pane.canJump && (main === "current" || main === "arbiter" && feed.tab === "result") ? "goto"
        : arbitrate && custom && (["apply", "diagnose"].includes(main)
            || main === "start" && pane.retryRead) ? "custom" : ""
    readonly property string title: heading()
    readonly property string detail: description()
    // Для разбора показываем действие рядом с тем предложением, к которому
    // оно относится. Срок авторазбора, ошибки и возврат остаются внизу.
    readonly property bool inlineReview: standalone && arbitrate && feed.tab === "arbiter"
        && !busy && !feed.rechecking && !feed.conversation.error && main !== "reload"
        && !pane.reviewDelayed && !pane.reviewPending
        && (pane.busy || !compact && ["apply", "diagnose", "custom", "discuss"].includes(main))
    readonly property bool stacked: compact && !pane.tiny
    readonly property var verbs: ({
        approve: labels.pipeApprove,
        reject: labels.pipeReject,
        resume: card?.held ? labels.pipeStart : labels.pipeResume,
        stop: labels.stop,
        answer: labels.pipeAnswer,
        start: pane.reviewDelayed ? labels.pipeManualReview
            : pane.retryRead ? labels.pipeRepeatAnalysis : labels.pipeAnalyze,
        retryAuto: labels.pipeAutoRetryNow,
        custom: labels.pipeCustom,
        discuss: labels.pipeDiscuss,
        apply: compact ? labels.pipeApplyShort : labels.pipeApply,
        diagnose: labels.pipeDiagnose,
        goto: labels.pipeJump,
        current: labels.pipeCurrent,
        result: labels.pipeEndHistory,
        arbiter: labels.pipeArbiter,
        reload: labels.reload
    })

    visible: !inlineReview && (!!main || !!secondary || !!title)
    color: Skin.colors.side
    implicitHeight: pane.tiny || busy ? Skin.sizes.button + Skin.space.md * 2
        : Math.max(Skin.sizes.pipelineDecision, layout.implicitHeight + Skin.space.xl * 2)

    // Действие всегда относится к показанной остановке. Если человек
    // ушёл на другой узел, сначала возвращаем его к текущему результату.
    function primaryAction() {
        if (busy) {
            return ""
        }
        if (feed.history) {
            return "result"
        }
        if (!feed.following) {
            return "current"
        }
        if (card?.blocked || feed.queue.error || feed.graph.error) {
            return "reload"
        }
        if (feed.rechecking || feed.owner?.manual === "stopping") {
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

    function enabledFor(kind) {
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

    Separator {
        width: parent.width
    }
    ProgressTrack {
        objectName: "pipeline-write-progress"
        width: parent.width
        visible: bar.busy
        value: 0
        indeterminate: visible
        description: bar.title
    }
    GridLayout {
        id: layout
        anchors.centerIn: parent
        width: parent.width - 2 * bar.pane.inset
        columns: bar.stacked ? 1 : 2
        rowSpacing: Skin.space.md
        columnSpacing: Skin.space.lg

        RowLayout {
            visible: !bar.compact || bar.stacked && (!!bar.title || !!bar.detail)
                || !bar.main && !bar.secondary
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.lg
            Rectangle {
                visible: !bar.compact && !bar.busy
                implicitWidth: Skin.sizes.panelGroup
                implicitHeight: width
                radius: width / 2
                color: Qt.alpha(bar.pane.tone, 0.11)
                Glyph {
                    anchors.centerIn: parent
                    name: bar.gate ? "person" : bar.arbitrate ? "scales"
                        : bar.pane.fmt.icon(bar.pane.row?.group)
                    ink: bar.pane.tone
                }
            }
            ColumnLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: Skin.space.xs
                Caption {
                    visible: !bar.stacked || !bar.detail
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: bar.title
                    color: bar.busy ? Skin.colors.accent : Skin.colors.ink
                    font.weight: Skin.text.strong
                    font.pixelSize: Skin.text.label
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    visible: !!text
                    text: bar.detail
                    color: Skin.colors.muted
                    font.pixelSize: bar.compact ? Skin.text.caption : Skin.text.body
                    maximumLineCount: 2
                    wrapMode: Text.Wrap
                }
            }
        }
        RowLayout {
            visible: !!bar.main || !!bar.secondary
            Layout.fillWidth: bar.compact
            Layout.minimumWidth: 0
            Layout.maximumWidth: bar.compact ? layout.width : layout.width * 0.61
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
                    Layout.preferredHeight: bar.compact ? Skin.sizes.menuItem : Skin.sizes.taskFooter
                    text: bar.verbs[modelData] || ""
                    primary: index === 1 && modelData !== "stop"
                    symbol: bar.compact ? "" : modelData === "approve" ? "check"
                        : modelData === "reject" ? "close" : modelData === "custom" ? "edit"
                        : modelData === "stop" ? "stop" : modelData === "resume" ? "play"
                        : modelData === "apply" ? "history" : ""
                    font.pixelSize: Skin.text.label
                    onClicked: bar.invoke(modelData)
                }
            }
        }
    }
}
