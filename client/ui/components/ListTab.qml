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
    property string symbol: ""
    property bool compact: false
    property int inset: Skin.space.md
    implicitHeight: Skin.sizes.listTabs
    implicitWidth: row.implicitWidth + inset * 2
    Accessible.role: Accessible.PageTab
    Accessible.name: number >= 0 ? title + " · " + number : title
    Accessible.selected: chosen
    background: Item {
        ActionSurface {
            control: tab
            anchors.fill: parent
            anchors.topMargin: Skin.space.xs
            anchors.bottomMargin: Skin.space.xs
        }
        Rectangle {
            visible: tab.chosen
            anchors.horizontalCenter: parent.horizontalCenter
            width: Math.max(0, parent.width - 2 * tab.inset)
            height: Skin.sizes.emphasis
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
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: tab.title
                color: tab.chosen ? Skin.colors.accent : Skin.colors.muted
                font.pixelSize: tab.compact ? Skin.text.body : Skin.text.label
                font.weight: Skin.text.tab
            }
            Badge {
                visible: tab.number >= 0
                labelText: String(tab.number)
                tone: tab.chosen ? Skin.colors.accent : Skin.colors.muted
                subtle: !tab.chosen
            }
        }
    }
}
