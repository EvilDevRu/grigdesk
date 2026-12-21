import QtQuick
import QtQuick.Layouts
import QtQuick.Controls.Basic
import "../../components"
import "../../theme"

AbstractButton {
    id: tab
    required property string label
    required property string symbol
    required property bool selected
    property int count: -1
    property bool compact: false
    readonly property color ink: selected ? Skin.colors.accent : hovered ? Skin.colors.ink : Skin.colors.soft

    Layout.fillHeight: true
    Layout.minimumWidth: 0
    implicitWidth: row.implicitWidth
    implicitHeight: Skin.sizes.button
    Accessible.name: label
    Accessible.role: Accessible.PageTab
    Accessible.selected: selected
    background: ActionSurface {
        control: tab
        highlighted: false
    }
    contentItem: RowLayout {
        id: row
        spacing: Skin.space.compact
        Glyph {
            name: tab.symbol
            ink: tab.ink
            size: Skin.sizes.iconButton
            visible: !tab.compact
        }
        Caption {
            Layout.minimumWidth: 0
            Layout.fillWidth: true
            text: tab.label
            font.pixelSize: tab.compact ? Skin.text.body : Skin.text.label
            font.weight: tab.selected ? Skin.text.strong : Skin.text.regular
            color: tab.ink
        }
        Rectangle {
            visible: tab.count >= 0
            implicitWidth: number.implicitWidth + Skin.space.lg
            implicitHeight: Skin.sizes.taskBadge
            color: tab.selected ? Skin.colors.active : Skin.colors.hover
            radius: Skin.radius.sm
            Caption {
                id: number
                anchors.centerIn: parent
                text: String(tab.count)
                font.pixelSize: Skin.text.caption
                font.weight: Skin.text.strong
                color: tab.selected ? Skin.colors.accent : Skin.colors.muted
            }
        }
    }
    Rectangle {
        visible: tab.selected
        anchors.bottom: parent.bottom
        width: parent.width
        height: Skin.sizes.emphasis
        radius: Skin.radius.underline
        color: Skin.colors.accent
    }
}
