pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../theme"

AbstractButton {
    id: tab
    required property string title
    required property bool chosen
    property int number: -1
    property int numberWidth: 0
    property string symbol: ""
    property bool compact: false
    property bool filled: false
    property color hoverColor: Skin.colors.hover
    property int inset: Skin.space.md
    implicitHeight: Skin.sizes.listTabs
    implicitWidth: row.implicitWidth + inset * 2
    Accessible.role: Accessible.PageTab
    Accessible.name: number >= 0 ? title + " · " + number : title
    Accessible.selected: chosen
    background: Item {
        ActionSurface {
            control: tab
            selected: tab.filled && tab.chosen
            hoverColor: tab.hoverColor
            anchors.fill: parent
            anchors.topMargin: tab.filled ? 0 : Skin.space.xs
            anchors.bottomMargin: anchors.topMargin
            radius: tab.filled ? 0 : Skin.radius.button
        }
        Rectangle {
            visible: tab.chosen
            anchors.horizontalCenter: parent.horizontalCenter
            width: tab.filled ? parent.width : Math.max(0, parent.width - 2 * tab.inset)
            height: tab.filled ? Skin.space.tiny : Skin.sizes.emphasis
            anchors.bottom: parent.bottom
            color: Skin.colors.accent
            radius: Skin.radius.underline
        }
    }
    contentItem: Item {
        RowLayout {
            id: row
            anchors.centerIn: parent
            width: Math.min(implicitWidth, parent.width)
            spacing: tab.compact ? Skin.space.tool : Skin.space.md
            Glyph {
                visible: tab.symbol !== ""
                name: tab.symbol
                size: Skin.sizes.iconSmall
                ink: tab.chosen ? Skin.colors.accent : Skin.colors.muted
            }
            Caption {
                visible: !!tab.title
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: tab.title
                color: tab.chosen ? Skin.colors.accent
                    : tab.filled && tab.hovered ? Skin.colors.ink : Skin.colors.muted
                font.pixelSize: tab.compact ? Skin.text.body : tab.filled ? Skin.text.brand : Skin.text.label
                font.weight: Skin.text.tab
            }
            Item {
                visible: tab.number >= 0 || tab.numberWidth > 0
                implicitWidth: Math.max(tab.numberWidth, badge.implicitWidth)
                implicitHeight: badge.implicitHeight
                Badge {
                    id: badge
                    visible: tab.number >= 0
                    labelText: String(tab.number)
                    tone: tab.chosen ? Skin.colors.accent : Skin.colors.muted
                    subtle: !tab.chosen
                }
            }
        }
    }
}
