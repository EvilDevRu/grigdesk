pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

AbstractButton {
    id: task

    required property var panel
    required property var row
    readonly property var fmt: panel.style
    readonly property bool selected: panel.showing && panel.view.key(row) === panel.wanted
    readonly property var card: selected && panel.matched ? panel.feed.card : null
    readonly property var node: card ? panel.feed.current : null
    readonly property var steps: card ? card.nodes.map(n => n.status) : row.steps || []
    readonly property string project: panel.view.projectName(row.profile)
    readonly property color tone: fmt.tone(row.group)
    readonly property string hint: row.readOnly || row.silent || row.terminal || row.held
        || row.preparing || row.arbitrating || row.manual ? fmt.stateText(row)
        : node?.label || fmt.stageText(row) || fmt.stateText(row)

    implicitHeight: Math.max(Skin.sizes.pipelineRow, contentItem.implicitHeight + topPadding + bottomPadding)
    leftPadding: Skin.space.panel
    rightPadding: Skin.space.lg
    topPadding: Skin.space.md
    bottomPadding: topPadding
    Accessible.checked: selected
    Accessible.name: project + " #" + row.id + " " + row.title + " · " + hint
    ToolTip.visible: hovered && (title.truncated || note.truncated || number.truncated || name.truncated)
    ToolTip.delay: Skin.motion.hint
    ToolTip.text: Format.tooltip(Accessible.name)

    background: ActionSurface {
        control: task
        selected: task.selected
        Rectangle {
            visible: task.selected
            anchors.verticalCenter: parent.verticalCenter
            width: Skin.sizes.mark
            height: parent.height * 0.55
            radius: Skin.radius.mark
            color: Skin.colors.accent
        }
        Separator {
            visible: !task.selected
            anchors.bottom: parent.bottom
            x: task.leftPadding
            width: parent.width - x * 2
        }
    }
    contentItem: ColumnLayout {
        spacing: Skin.space.micro
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.sm
            Avatar {
                project: task.row.profile
                title: task.project
                icon: task.panel.host.context.catalog.project(project)?.icon || ""
                size: Skin.sizes.avatarGroup
            }
            Caption {
                id: name
                Layout.minimumWidth: 0
                Layout.fillWidth: true
                Layout.maximumWidth: Math.min(Math.ceil(implicitWidth) + 1, task.availableWidth * 0.46)
                text: task.project
                font.pixelSize: Skin.text.caption
                color: Skin.colors.soft
            }
            Caption {
                id: number
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: "#" + task.row.id
                elide: Text.ElideMiddle
                font.pixelSize: Skin.text.caption
                color: task.selected ? Skin.colors.accent : Skin.colors.muted
            }
            Caption {
                text: task.fmt.since(task.row)
                font.pixelSize: Skin.text.caption
                color: Skin.colors.muted
            }
        }
        Caption {
            id: title
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: task.row.title || "#" + task.row.id
            wrapMode: Text.Wrap
            maximumLineCount: 2
            font.weight: task.selected ? Skin.text.strong : Skin.text.regular
            font.pixelSize: Skin.text.label
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.sm
            Glyph {
                name: task.row.readOnly ? "lock" : task.fmt.icon(task.row.group)
                size: Skin.sizes.iconDetail
                ink: task.tone
            }
            Caption {
                id: note
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: task.hint
                color: task.tone
                font.pixelSize: Skin.text.caption
            }
            Row {
                id: meter
                readonly property int count: Math.min(task.steps.length, 20)
                spacing: Skin.space.micro
                Repeater {
                    model: meter.count
                    Rectangle {
                        required property int index
                        readonly property string status: task.steps[Math.floor(index * task.steps.length
                            / meter.count)] || "pending"
                        width: Math.max(Skin.space.micro, Math.floor(84 / meter.count) - meter.spacing)
                        height: Skin.space.xs
                        radius: Skin.radius.underline
                        color: ["pending", "idle", "skip", "skipped"].includes(status)
                            ? Qt.alpha(Skin.colors.muted, 0.25) : task.fmt.stepTone(status)
                        opacity: status === "done" ? 0.8 : 1
                    }
                }
            }
        }
    }
}
