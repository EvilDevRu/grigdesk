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
    readonly property bool reviewing: row.arbitrating || row.state === "analysis"
    readonly property bool decision: card?.command === "arbiter" && !panel.feed.history
        && !special && !card.readOnly && !panel.feed.discussion?.readOnly
        && panel.feed.discussion?.state === "awaiting_user"
    readonly property string project: panel.view.projectName(row.profile)
    readonly property color tone: reviewing ? Skin.colors.accent : decision ? Skin.colors.pending
        : fmt.tone(row.group)
    readonly property bool special: !!(row.readOnly || row.silent || row.terminal
        || row.held || row.preparing || row.manual)
    readonly property string hint: reviewing ? panel.labels.pipeReviewing
        : special ? fmt.stateText(row) : decision ? panel.labels.pipeNeedsDecision
        : node?.label || fmt.stageText(row) || fmt.stateText(row)

    implicitHeight: Math.max(Skin.sizes.pipelineRow, contentItem.implicitHeight + topPadding + bottomPadding)
    leftPadding: Skin.space.panel
    rightPadding: Skin.space.lg
    topPadding: selected ? Skin.space.lg : Skin.space.md
    bottomPadding: topPadding
    Accessible.checked: selected
    Accessible.name: project + " #" + row.id + " " + row.title + " · " + hint
    ToolTip.visible: hovered && (title.truncated || note.truncated || number.truncated || name.truncated)
    ToolTip.delay: Skin.motion.hint
    ToolTip.text: Format.tooltip(Accessible.name)

    background: ActionSurface {
        control: task
        selected: task.selected
        radius: Skin.radius.card
    }
    contentItem: ColumnLayout {
        spacing: Skin.space.sm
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
            maximumLineCount: task.selected ? 3 : 2
            lineHeight: Skin.text.reading
            font.pixelSize: Skin.text.label
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.sm
            Glyph {
                name: task.row.readOnly ? "lock" : task.reviewing ? "scales"
                    : task.decision ? "person" : task.fmt.icon(task.row.group)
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
        }
    }
}
