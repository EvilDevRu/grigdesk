pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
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
    readonly property var bodyView: body.item
    readonly property var dialog: bodyView?.dialog || null
    readonly property bool small: width < Skin.limits.phone
    // Под полным графом на невысоком экране видна только модель.
    // Для настроек раньше переходим на ленту с выбором этапа.
    readonly property bool shortView: height < (feed.tab === "runners"
        ? Skin.sizes.pipelineMap : Skin.limits.pipelineShort)
    readonly property bool tiny: height < Skin.limits.pipelineTiny
    readonly property bool condensed: small || shortView
    readonly property int inset: small ? Skin.space.xl : Skin.space.section
    readonly property string title: row?.title || "#" + (row?.id || "")
    readonly property string status: card?.readOnly ? labels.pipeReadOnly : fmt.stateText(row)
    readonly property color tone: card?.readOnly ? Skin.colors.muted : fmt.tone(row?.group)
    readonly property var discussion: feed.discussion
    readonly property var proposals: discussion?.result?.proposals || []
    readonly property var proposal: proposals.find(option => option.id === feed.proposalId)
        || proposals.find(option => option.recommended) || proposals[0] || null
    readonly property var targets: discussion?.capabilities?.targets || []
    readonly property var destination: targets.find(item => item.node === proposal?.action?.targetNode)
    readonly property bool busy: ["analyzing", "applying"].includes(discussion?.state)
    readonly property bool discuss: !!discussion?.id && !discussion.readOnly
        && ["awaiting_user", "interrupted"].includes(discussion.state)
        && !feed.conversation.error && !feed.history && feed.writable
    readonly property bool apply: discuss && discussion.capabilities.status === "supported"
    readonly property bool preview: feed.tab === "arbiter" && apply && !!destination
        && proposal?.kind === "apply" && destination.node !== discussion.node
    readonly property bool canJump: !!node?.rewind && !!card?.command
        && !card.live && !busy && !feed.history && feed.writable
    property bool returns: !!card?.edges.some(edge => edge.back && edge.count)
    spacing: 0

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

    function file(name) {
        panel.selectedFile = name
        feed.show("changes")
    }

    function openStand() {
        if (card?.stand && !panel.host.reader.openWebLink(card.stand)) {
            panel.notify(labels.pipeStandFailed, true)
        }
    }

    RunTitle {
        pane: runView
        Layout.fillWidth: true
        Layout.minimumWidth: 0
    }
    RunDiagram {
        id: diagram
        objectName: "pipeline-diagram"
        pane: runView
        panel: runView.panel
        compact: runView.condensed
        visible: !runView.tiny
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.preferredHeight: runView.condensed ? Skin.sizes.shortRow
            : Math.min(diagram.drawing.height, (diagram.tight ? 2 * Skin.sizes.pipelineFold
                : Skin.sizes.pipelineStrip) + 2 * Skin.sizes.usageLine)
    }
    RowLayout {
        visible: runView.condensed && !(runView.tiny && runView.small)
        Layout.fillWidth: true
        Layout.leftMargin: runView.inset
        Layout.rightMargin: runView.inset
        spacing: Skin.space.sm
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: [runView.node?.label, runView.fmt.duration(runView.node?.dur)].filter(Boolean).join(" · ")
            font.weight: Skin.text.strong
            color: runView.fmt.stepTone(runView.node?.status)
        }
        DeskButton {
            objectName: "pipeline-stages"
            text: runView.labels.pipeStages
            dropdown: true
            flatStyle: true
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
        pane: runView
        Layout.fillWidth: true
        Layout.minimumWidth: 0
    }
}
