import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../theme"

Button {
    id: control
    property bool selected: false
    property bool primary: false
    property bool flatStyle: false
    property bool dropdown: false
    property bool tabStyle: false
    property bool alignLeft: false
    property string symbol: ""
    property int iconSize: 17
    property string description: text
    property color ink: primary ? Skin.onAccent : selected ? Skin.accent
        : hovered ? Skin.ink : flatStyle ? Skin.muted : Skin.soft

    implicitHeight: Skin.button
    implicitWidth: text ? contentItem.implicitWidth + leftPadding + rightPadding : implicitHeight
    leftPadding: text ? (flatStyle ? 7 : 12) : 0
    rightPadding: leftPadding
    opacity: enabled ? 1 : primary ? 0.58 : 0.48
    Accessible.name: description
    ToolTip.visible: hovered && description !== text && !!description
    ToolTip.text: description.replace(/&/g, "&amp;").replace(/</g, "&lt;")
    ToolTip.delay: 450

    background: Rectangle {
        color: control.primary ? Skin.accent : control.selected && !control.tabStyle ? Skin.active
            : control.down || control.hovered ? Skin.hover : control.flatStyle ? "transparent" : Skin.panel
        border.width: control.visualFocus ? 1 : 0
        border.color: Skin.accent
        radius: 9
        Rectangle {
            visible: control.tabStyle && control.selected
            anchors.bottom: parent.bottom
            x: 5
            width: parent.width - 10
            height: 2
            color: Skin.accent
            radius: 1
        }
    }
    contentItem: Item {
        implicitWidth: content.implicitWidth
        implicitHeight: content.implicitHeight
        RowLayout {
            id: content
            anchors.verticalCenter: parent.verticalCenter
            x: control.alignLeft ? 0 : (parent.width - width) / 2
            width: Math.min(implicitWidth, parent.width)
            spacing: 6
            Glyph {
                visible: !!control.symbol
                name: control.symbol
                size: control.iconSize
                ink: control.ink
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                visible: !!control.text
                text: control.text
                font.pixelSize: control.font.pixelSize
                font.weight: control.tabStyle && control.selected ? Font.DemiBold : Font.Normal
                color: control.ink
            }
            Glyph {
                visible: control.dropdown
                name: "arrow"
                size: 12
                ink: control.ink
            }
        }
    }
}
