pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: runView
    objectName: "pipeline-detail"

    required property var panel
    readonly property var labels: panel.labels
    readonly property var feed: panel.feed
    readonly property var fmt: panel.style
    readonly property var row: feed.owner
    readonly property var card: feed.card
    readonly property var node: feed.node
    // Вкладки пересоздаются при переключении. Свёрнутые папки, как и
    // выбранный файл, принадлежат всей карточке одной попытки.
    readonly property GitFileGroup fileGroup: GitFileGroup {
        files: runView.feed.diff?.files || []
        tree: runView.feed.desk.profile.pipelineTree
        byRepo: true
    }
    readonly property var bodyView: body.item
    readonly property var dialog: heading.dialog.visible ? heading.dialog : bodyView?.dialog || null
    readonly property alias route: diagram
    readonly property alias actions: footer
    readonly property bool small: width < Skin.limits.phone
    readonly property bool shortView: height < Skin.limits.pipelineShort
    readonly property bool tiny: height < Skin.limits.pipelineTiny
    readonly property bool condensed: small || shortView
    readonly property int inset: small ? Skin.space.xl : Skin.space.section
    readonly property int headingInset: Math.max(inset,
        Math.min(Skin.sizes.pipelineInset, (width - Skin.sizes.pipelineReading) / 2))
    readonly property int readingInset: Math.max(inset, (width - Skin.sizes.pipelineReading) / 2)
    readonly property string title: row?.title || "#" + (row?.id || "")
    readonly property string status: card?.readOnly ? labels.pipeReadOnly : fmt.stateText(row)
    readonly property color tone: card?.readOnly ? Skin.colors.muted : fmt.tone(row?.group)
    readonly property double started: card?.timing?.runningSinceMs || 0
    readonly property int seconds: clock.running ? Math.max(0, Math.floor((clock.now - started) / 1000)) : -1
    readonly property string elapsed: seconds < 0 ? ""
        : (card?.timing?.approximate ? "≈ " : "") + Format.mediaTime(seconds)
    readonly property var discussion: feed.discussion
    readonly property var proposals: discussion?.result?.proposals || []
    readonly property var proposal: proposals.find(option => option.id === feed.proposalId)
        || proposals.find(option => option.recommended) || proposals[0] || null
    readonly property var targets: discussion?.capabilities?.targets || []
    readonly property var destination: targets.find(item => item.node === proposal?.action?.targetNode)
    readonly property bool busy: feed.reviewActive
    readonly property string reviewStatus: !feed.history && (busy || (feed.arbiter && row?.arbitrating))
        ? discussion?.state === "applying" ? labels.pipeApplying : labels.pipeAnalyzing : ""
    readonly property bool reviewScheduled: !!discussion?.nextAutoReview && discuss && !row?.manual
        && feed.following && feed.tab === "arbiter"
    readonly property var retry: feed.gate ? card?.gateRetry : card?.stall?.arbiterRetry
    readonly property bool delayVisible: feed.gate ? feed.tab === "result"
        : feed.arbiter && feed.tab === "arbiter" && !feed.conversation.error
            && (reviewScheduled || discussion?.state === "idle" && !discussion.id && !discussion.readOnly)
    readonly property bool reviewDelayed: retry?.until > fmt.now && !row?.manual && feed.following
        && !feed.history && feed.writable && delayVisible
    readonly property bool retryAuto: reviewDelayed && !!retry.canRetryNow
    readonly property bool rebind: retryAuto && retry.reason === "runtime"
    readonly property bool reviewPending: reviewScheduled && !reviewDelayed
    readonly property bool retryRead: !!discussion?.canRetryRead && discussion.state === "interrupted"
        && !reviewPending && discuss && feed.following && feed.tab === "arbiter"
    readonly property bool discuss: !!discussion?.id && !discussion.readOnly
        && ["awaiting_user", "interrupted"].includes(discussion.state)
        && !feed.conversation.error && !feed.history && feed.writable
    readonly property bool apply: discuss && discussion.capabilities.status === "supported"
    readonly property bool preview: feed.tab === "arbiter" && apply && !!destination
        && proposal?.kind === "apply" && destination.node !== discussion.node
    readonly property bool canJump: !!node?.rewind && !!card?.command
        && !card.live && !busy && !feed.history && feed.writable
    property bool returns: true
    spacing: 0

    // Секунды считаем только для работающего узла с известным началом.
    // Общие часы очереди при этом не заставляют перерисовывать все строки.
    Timer {
        id: clock
        property double now: Date.now()
        interval: 1000
        repeat: true
        triggeredOnStart: true
        running: runView.visible && runView.started > 0 && diagram.live
            && runView.feed.current?.status === "run" && !runView.feed.removing
        onTriggered: now = Date.now()
    }

    // Сначала возвращаемся из файла к списку, затем к текущему этапу.
    // Если граф отозван, кнопкой «Назад» распоряжается сама страница.
    function goBack() {
        if (bodyView?.goBack && bodyView.goBack()) {
            return true
        }
        if (card && !feed.following) {
            feed.choose(card.current)
            return true
        }
        return false
    }

    function file(entry) {
        panel.selectedFile = fileGroup.pathFor(entry)
        feed.show("changes")
    }

    function openStand() {
        if (card?.stand && !panel.host.reader.openWebLink(card.stand)) {
            panel.notify(labels.pipeStandFailed, true)
        }
    }

    RunTitle {
        id: heading
        pane: runView
        Layout.fillWidth: true
        Layout.minimumWidth: 0
    }
    RowLayout {
        visible: !runView.tiny
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.leftMargin: runView.headingInset
        Layout.rightMargin: runView.headingInset - Skin.space.sm
        Layout.topMargin: runView.condensed ? Skin.space.xs : Skin.space.lg
        Layout.bottomMargin: runView.condensed ? Skin.space.xs : Skin.space.md
        spacing: Skin.space.md

        RunDiagram {
            id: diagram
            objectName: "pipeline-diagram"
            pane: runView
            panel: runView.panel
            compact: runView.condensed
            Layout.fillWidth: true
            Layout.minimumWidth: 0
        }
        DeskButton {
            objectName: runView.condensed ? "pipeline-stages" : "pipeline-expand"
            symbol: "maximize"
            flatStyle: true
            description: runView.labels.pipeExpand
            onClicked: runView.panel.expand()
        }
    }
    Separator {
        Layout.fillWidth: true
    }
    RunTabs {
        pane: runView
        Layout.fillWidth: true
        Layout.minimumWidth: 0
    }
    Separator {
        Layout.fillWidth: true
    }
    Loader {
        id: body
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: 0
        Layout.minimumWidth: 0
        clip: true
        sourceComponent: runView.feed.tab === "changes" ? changes
            : runView.feed.tab === "journal" ? journal
            : runView.feed.tab === "arbiter" ? arbitration
            : runView.feed.tab === "runners" ? runners : result
    }
    Component {
        id: result
        StageResult { pane: runView }
    }
    Component {
        id: changes
        RunChanges { pane: runView }
    }
    Component {
        id: journal
        RunJournal { pane: runView }
    }
    Component {
        id: arbitration
        RunArbiter { pane: runView }
    }
    Component {
        id: runners
        RunRunners { pane: runView }
    }
    RunFooter {
        id: footer
        pane: runView
        Layout.fillWidth: true
        Layout.minimumWidth: 0
    }
}
