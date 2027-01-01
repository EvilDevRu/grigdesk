import QtQuick
import QtQuick.Layouts
import "../theme"

DeskButton {
    id: entry

    property bool destructive: false
    property bool accentIcon: false
    property string badge: ""
    property string shortcutText: ""
    property string detail: ""

    Layout.fillWidth: true
    Layout.minimumWidth: 0
    implicitHeight: Math.max(Skin.sizes.contextMenuRow, contentItem.implicitHeight + 2 * Skin.space.tiny)
    leftPadding: Skin.space.md
    rightPadding: leftPadding
    topPadding: 0
    bottomPadding: 0
    hoverEnabled: !Skin.touch
    highlighted: hovered || down || visualFocus
    ink: destructive ? Skin.colors.warn : highlighted ? Skin.colors.accent : Skin.colors.ink
    description: subtitle.truncated ? detail : text
    Accessible.role: Accessible.MenuItem
    Accessible.name: text
    Accessible.description: detail || (hint.visible ? hintText.text : "")
    Keys.onReturnPressed: click()
    Keys.onEnterPressed: click()

    background: ActionSurface {
        control: entry
        highlighted: entry.highlighted
        hoverColor: entry.destructive ? Qt.alpha(Skin.colors.warn, 0.12) : Skin.colors.active
    }
    contentItem: RowLayout {
        id: line
        spacing: Skin.space.md
        Glyph {
            id: icon
            name: entry.symbol
            size: Skin.sizes.iconButton
            ink: entry.destructive || entry.highlighted ? entry.ink
                : entry.accentIcon ? Skin.colors.accent : Skin.colors.soft
        }
        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: 0
            Caption {
                id: title
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: entry.text
                color: entry.ink
                wrapMode: Text.Wrap
            }
            Caption {
                id: subtitle
                visible: !!entry.detail
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: entry.detail
                color: Skin.colors.muted
                font.pixelSize: Skin.text.meta
                elide: Text.ElideRight
            }
        }
        Rectangle {
            id: hint
            visible: !!entry.badge || (!!entry.shortcutText && !Skin.touch && entry.availableWidth >=
                title.implicitWidth + icon.size + 2 * line.spacing + implicitWidth)
            implicitWidth: Math.max(implicitHeight, hintText.implicitWidth + 2 * Skin.space.sm)
            implicitHeight: hintText.implicitHeight + Skin.space.xs
            radius: entry.badge ? implicitHeight / 2 : Skin.radius.badge
            color: entry.badge ? Skin.colors.active : Qt.alpha(Skin.colors.muted, 0.08)
            border.width: entry.badge ? 0 : Skin.sizes.border
            border.color: Qt.alpha(Skin.colors.muted, 0.2)
            Caption {
                id: hintText
                objectName: entry.objectName + "-hint"
                anchors.centerIn: parent
                color: entry.badge ? Skin.colors.accent : Skin.colors.muted
                font.pixelSize: Skin.text.meta
                font.weight: entry.badge ? Skin.text.strong : Skin.text.medium
                text: entry.badge || entry.shortcutText
            }
        }
    }
}
