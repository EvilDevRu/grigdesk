pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

AbstractButton {
    id: button

    required property var graph
    required property var stage
    readonly property var fmt: graph.style
    readonly property var point: graph.drawing.points.get(stage.id)
    readonly property bool compact: graph.compact
    readonly property bool active: graph.card?.current === stage.id
    readonly property bool selected: graph.focusID === stage.id
    readonly property bool working: graph.live && stage.status === "run"
    readonly property bool done: stage.status === "done"
    readonly property bool failed: fmt.failed(stage.status)
    readonly property bool diamond: stage.kind === "code"
    readonly property bool gate: stage.kind === "human"
    readonly property color tone: graph.plan ? fmt.roleTone(stage) : fmt.stepTone(stage.status)
    readonly property color rim: working ? Qt.alpha(tone, 0.32) : done ? Qt.alpha(tone, 0.74)
        : stage.status === "pending" ? Qt.alpha(tone, 0.46) : tone
    readonly property int center: compact ? height / 2 : graph.diameter / 2 + Skin.space.md
    readonly property real diameter: diamond ? graph.diameter * 0.81 : graph.diameter
    readonly property string runner: fmt.runner(stage)
    readonly property var agent: graph.plan ? null : fmt.stageModel(stage)

    objectName: graph.prefix + stage.id
    Accessible.checked: selected
    Accessible.name: [stage.label,
        graph.plan ? fmt.executor(stage) : fmt.statuses[stage.status] || stage.status,
        agent && fmt.executor(stage), agent?.name, agent?.boost].filter(Boolean).join(" · ")
    ToolTip.visible: hovered && (compact || name.truncated || !!agent || !active)
    ToolTip.text: Format.tooltip(Accessible.name)
    ToolTip.delay: Skin.motion.hint

    x: Math.round((point?.x || 0) - width / 2)
    y: Math.round((point?.y || 0) - center)
    width: Math.floor(graph.drawing.cell) - Skin.space.xs
    height: compact ? graph.height : graph.diameter + Skin.sizes.taskRow
    background: ActionSurface {
        control: button
        selected: button.selected && !button.active
        hoverColor: Skin.colors.active
    }
    contentItem: Item {}

    Rectangle {
        visible: button.active && !button.done
        anchors.horizontalCenter: parent.horizontalCenter
        y: button.center - height / 2
        width: button.diameter + (button.compact ? Skin.space.md : Skin.space.xl)
        height: width
        radius: button.diamond ? Skin.radius.lg : width / 2
        rotation: button.diamond ? 45 : 0
        color: Qt.alpha(button.tone, 0.12)
    }
    Rectangle {
        id: frame
        anchors.horizontalCenter: parent.horizontalCenter
        y: button.center - height / 2
        width: button.diameter
        height: width
        radius: button.diamond ? Skin.radius.sm : width / 2
        rotation: button.diamond ? 45 : 0
        color: Qt.tint(Skin.colors.base, Qt.alpha(button.tone, button.active ? 0.12 : 0.06))
        border.color: button.rim
        border.width: button.active || !button.compact ? Skin.sizes.emphasis : Skin.sizes.border

        Loader {
            anchors.fill: parent
            active: button.working
            sourceComponent: StageOutline {
                ink: button.tone
                radius: frame.radius
                inset: frame.border.width / 2
                stroke: button.compact ? Skin.sizes.emphasis : Skin.sizes.strongStroke
            }
        }
        Rectangle {
            visible: button.gate
            anchors.fill: parent
            anchors.margins: button.compact ? Skin.space.tiny : Skin.space.tool
            radius: width / 2
            color: "transparent"
            border.width: Skin.sizes.border
            border.color: button.rim
        }
    }
    Glyph {
        anchors.horizontalCenter: parent.horizontalCenter
        y: button.center - size / 2
        name: button.compact && button.done ? "check" : button.fmt.symbol(button.stage)
        size: button.compact ? Skin.sizes.iconDetail : Skin.sizes.iconAction
        ink: button.tone
    }
    Rectangle {
        visible: !button.compact && (button.done || button.failed)
        x: parent.width / 2 + button.graph.diameter * 0.14
        y: button.center + button.graph.diameter * 0.15
        width: Skin.sizes.icon
        height: width
        radius: width / 2
        color: button.tone
        border.width: Skin.sizes.emphasis
        border.color: Skin.colors.base
        Glyph {
            anchors.centerIn: parent
            name: button.done ? "check" : "close"
            size: Skin.sizes.iconArrow
            ink: Skin.colors.base
        }
    }
    ColumnLayout {
        visible: !button.compact
        anchors.horizontalCenter: parent.horizontalCenter
        y: button.center + button.graph.diameter / 2 + Skin.space.lg
        width: parent.width - Skin.space.sm
        spacing: Skin.space.sm
        Caption {
            id: name
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            horizontalAlignment: Text.AlignHCenter
            text: button.stage.label
            font.pixelSize: Skin.text.label
            font.weight: button.active || button.selected ? Skin.text.strong : Skin.text.regular
            color: button.active ? button.tone : button.stage.status === "pending"
                ? Skin.colors.muted : Skin.colors.ink
        }
        RowLayout {
            Layout.alignment: Qt.AlignHCenter
            Layout.fillWidth: false
            Layout.maximumWidth: button.width - Skin.space.sm
            spacing: Skin.space.xs
            ProviderIcon {
                objectName: button.objectName + "-provider"
                visible: !!button.runner
                provider: button.runner
                size: Skin.sizes.iconDetail
            }
            Caption {
                objectName: button.objectName + "-caption"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                font.pixelSize: Skin.text.caption
                text: button.agent?.name || (button.graph.plan ? button.stage.order + "  ·  " : "")
                    + button.fmt.executor(button.stage)
                color: Skin.colors.muted
            }
            Glyph {
                objectName: button.objectName + "-boost"
                visible: !!button.agent?.boost
                name: "bolt"
                filled: true
                size: Skin.sizes.iconDetail
                ink: Skin.colors.pending
            }
        }
    }
}
