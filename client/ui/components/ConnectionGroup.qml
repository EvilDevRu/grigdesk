pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../services"
import "../theme"

AbstractButton {
    id: group

    required property string projectId
    required property string title
    required property string projectIcon
    required property string currentLabel
    required property int count
    required property bool collapsed
    property int titleWidth: -1

    readonly property bool live: !projectId
    readonly property bool current: !!currentLabel

    implicitHeight: live ? Skin.sizes.panelGroup : Math.max(Skin.sizes.shortRow, Skin.sizes.button)
    leftPadding: Skin.space.md
    rightPadding: Skin.space.lg
    Accessible.role: enabled ? Accessible.Button : Accessible.Heading
    Accessible.name: title + " · " + count + (currentLabel ? " · " + currentLabel : "")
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
            icon: group.projectIcon
            size: Skin.sizes.avatarSmall
        }
        Caption {
            id: heading
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredWidth: group.titleWidth
            Layout.maximumWidth: group.titleWidth >= 0 ? group.titleWidth
                : Math.ceil(implicitWidth) + Skin.space.hairline
            text: group.title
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
            objectName: "connection-count"
            labelText: String(group.count)
            tone: group.live ? Skin.colors.ok : Skin.colors.muted
            subtle: !group.live
        }
        Item {
            visible: !group.current || group.titleWidth < 0
            Layout.fillWidth: true
        }
        Caption {
            visible: group.current
            Layout.fillWidth: group.titleWidth >= 0
            Layout.preferredWidth: group.titleWidth >= 0 ? 0 : -1
            Layout.minimumWidth: 0
            horizontalAlignment: Text.AlignRight
            text: group.currentLabel
            font.pixelSize: Skin.text.caption
            fontSizeMode: Text.HorizontalFit
            minimumPixelSize: Skin.text.meta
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
