pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

AbstractButton {
    id: group

    required property var pane
    required property string projectId
    required property int count
    required property bool collapsed

    readonly property bool live: !projectId
    readonly property bool current: !live && projectId === pane.host.context.project

    objectName: live ? "ssh-sessions" : "ssh-group-" + projectId
    implicitHeight: live ? Skin.sizes.panelGroup : Math.max(Skin.sizes.shortRow, Skin.sizes.button)
    leftPadding: Skin.space.md
    rightPadding: Skin.space.lg
    Accessible.role: enabled ? Accessible.Button : Accessible.Heading
    Accessible.name: heading.text + " · " + count + (current ? " · " + pane.labels.sshCurrent : "")
    Accessible.checkable: enabled
    Accessible.checked: enabled && !collapsed

    background: ActionSurface {
        control: group
        radius: Skin.radius.card
        idle: group.live ? "transparent" : Qt.alpha(Skin.colors.muted, 0.09)
    }
    contentItem: RowLayout {
        spacing: Skin.space.inlineGap

        Avatar {
            visible: !group.live
            project: group.projectId
            title: heading.text
            icon: group.pane.catalog.project(project)?.icon || ""
            size: Skin.sizes.avatarSmall
        }
        Caption {
            id: heading
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.maximumWidth: Math.ceil(implicitWidth) + Skin.space.hairline
            text: group.live ? group.pane.labels.sshSessions : group.pane.project(group.projectId)
            font.weight: Skin.text.strong
            font.pixelSize: group.live ? Skin.text.label : Skin.text.brand
            color: group.live ? Skin.colors.ok : Skin.colors.ink
            ToolTip.visible: hover.hovered && truncated
            ToolTip.text: Format.tooltip(text)
            ToolTip.delay: Skin.motion.hint
            HoverHandler {
                id: hover
            }
        }
        Badge {
            labelText: String(group.count)
            tone: group.live ? Skin.colors.ok : Skin.colors.muted
            subtle: !group.live
        }
        Item {
            Layout.fillWidth: true
        }
        Caption {
            visible: group.current
            text: group.pane.labels.sshCurrent
            font.pixelSize: Skin.text.caption
            color: Skin.colors.accent
        }
        Glyph {
            visible: group.enabled
            name: "arrow"
            rotation: group.collapsed ? -90 : 0
            size: Skin.sizes.iconSmall
            ink: group.hovered ? Skin.colors.ink : Skin.colors.muted
        }
    }
}
