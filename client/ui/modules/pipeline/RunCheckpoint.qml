pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../components/route"
import "../../services"
import "../../theme"

AbstractButton {
    id: step

    required property var graph
    required property var stage
    required property int position
    required property int folded
    readonly property var fmt: graph.panel.style
    readonly property bool active: graph.card?.current === stage.id
    readonly property bool selected: graph.focusID === stage.id
    readonly property bool group: folded > 0 && !active
    readonly property bool working: graph.live && stage.status === "run" && !group
    readonly property bool done: stage.status === "done"
    readonly property bool failed: fmt.failed(stage.status)
    readonly property string outcome: fmt.outcomeIcon(stage.status)
    readonly property bool skipped: ["skip", "skipped"].includes(stage.status)
    readonly property bool waiting: ["wait", "waiting", "premature"].includes(stage.status)
    readonly property bool future: !working && !outcome && !waiting && !active
    readonly property color tone: fmt.stepTone(stage.status)
    readonly property bool target: !folded && graph.preview?.to === stage.id
    readonly property string title: group ? graph.labels.pipeMoreStages.replace("{count}", folded)
        : !folded ? stage.label : failed ? graph.labels.pipeFailed
        : stage.status === "paused" ? graph.labels.pipePaused : graph.labels.pipeCurrentShort
    readonly property string symbol: group ? "more" : outcome || (waiting ? "person"
        : skipped ? "minus" : working ? "play" : "")
    readonly property int paddingY: graph.compact ? Skin.space.sm : Skin.space.lg

    objectName: folded ? "pipeline-fold-" + position : "pipeline-step-" + stage.id
    implicitHeight: labels.implicitHeight + labels.y + paddingY
    Accessible.checked: selected
    Accessible.name: group ? title + " · " + graph.labels.pipeStages
        : [folded && graph.labels.pipeCurrent, stage.label, fmt.statuses[stage.status] || stage.status,
        executor.description, fmt.duration(stage.dur), target && graph.labels.pipeDestination]
        .filter(Boolean).join(" · ")
    ToolTip.visible: hovered || visualFocus
    ToolTip.text: Format.tooltip(Accessible.name)
    ToolTip.delay: Skin.motion.hint

    background: ActionSurface {
        control: step
        selected: step.selected && !step.active
    }
    contentItem: Item {}

    // Лента передаёт порядок. Петли и точные связи остаются на полной карте.
    // Две половины стыкуются на границе кнопки независимо от длины названия.
    Rectangle {
        visible: step.position > 0
        width: Math.max(0, mark.x - step.graph.gap)
        height: Skin.sizes.border
        y: Math.floor(mark.y + mark.height / 2)
        color: step.graph.nodes[step.position - 1]?.status === "done"
            ? Qt.alpha(Skin.colors.ok, 0.52) : Qt.alpha(Skin.colors.muted, 0.26)
    }
    Rectangle {
        visible: step.position + 1 < step.graph.nodes.length
        x: mark.x + mark.width + step.graph.gap
        width: Math.max(0, parent.width - x)
        height: Skin.sizes.border
        y: Math.floor(mark.y + mark.height / 2)
        color: step.done ? Qt.alpha(Skin.colors.ok, 0.52) : Qt.alpha(Skin.colors.muted, 0.26)
    }
    Item {
        id: mark
        anchors.horizontalCenter: parent.horizontalCenter
        y: step.paddingY
        width: Skin.sizes.pipelineCheckpoint
        height: width

        Rectangle {
            visible: step.active || step.target
            anchors.centerIn: parent
            width: parent.width + Skin.space.md
            height: width
            radius: width / 2
            color: Qt.alpha(step.target ? Skin.colors.accent : step.tone, 0.18)
            border.color: step.target ? Skin.colors.accent : "transparent"
        }
        Rectangle {
            id: frame
            visible: !step.group
            anchors.centerIn: parent
            width: step.future && !step.skipped ? Skin.sizes.iconArrow : parent.width
            height: width
            radius: width / 2
            color: step.failed ? step.tone
                : step.done || step.active ? Qt.alpha(step.tone, 0.1) : "transparent"
            border.width: step.working ? Skin.sizes.emphasis : Skin.sizes.border
            border.color: Qt.alpha(step.tone, step.working ? 0.32 : step.future ? 0.58 : 0.82)

            Loader {
                active: step.working
                anchors.fill: parent
                sourceComponent: StageOutline {
                    ink: step.tone
                    radius: frame.radius
                    inset: frame.border.width / 2
                    stroke: frame.border.width
                }
            }
        }
        Glyph {
            visible: !!step.symbol
            anchors.centerIn: parent
            name: step.symbol
            size: step.failed ? Skin.sizes.iconDetail : Skin.sizes.iconArrow
            strokeWidth: step.failed || step.done ? Skin.sizes.emphasis : Skin.sizes.stroke
            ink: step.group ? Skin.colors.muted : step.failed ? Skin.colors.base : step.tone
        }
    }
    ColumnLayout {
        id: labels
        x: step.graph.gap
        y: mark.y + mark.height + (step.graph.compact ? Skin.space.xs : Skin.space.md)
        width: Math.max(0, step.width - 2 * x)
        spacing: Skin.space.tiny
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: step.title
            font.pixelSize: step.graph.compact ? Skin.text.body : Skin.text.label
            horizontalAlignment: Text.AlignHCenter
            color: step.group ? Skin.colors.muted
                : step.target || step.selected && !step.active ? Skin.colors.accent
                : step.active || step.failed ? step.tone : step.future ? Skin.colors.muted : Skin.colors.soft
            font.weight: step.active || step.selected ? Skin.text.strong : Skin.text.regular
        }
        StageRunner {
            id: executor
            visible: step.graph.models && !step.folded
            Layout.alignment: Qt.AlignHCenter
            Layout.maximumWidth: labels.width
            Layout.fillWidth: false
            prefix: step.objectName
            stage: step.stage
            fmt: step.fmt
        }
    }
}
