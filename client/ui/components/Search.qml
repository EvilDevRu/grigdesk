import QtQuick
import QtQuick.Controls.Basic
import "../theme"

TextField {
    id: field
    required property string clearLabel
    property bool searchIcon: true

    implicitHeight: Skin.field
    leftPadding: searchIcon ? 36 : 12
    rightPadding: clearButton.visible ? clearButton.width + 3 : 12
    maximumLength: 256
    selectByMouse: true
    color: Skin.ink
    placeholderTextColor: Skin.muted
    selectionColor: Skin.accent
    selectedTextColor: Skin.onAccent
    Accessible.name: placeholderText
    background: Rectangle {
        color: Skin.base
        border.color: field.activeFocus ? Skin.accent : Skin.line
        radius: 9
    }
    Glyph {
        visible: field.searchIcon
        anchors.verticalCenter: parent.verticalCenter
        x: 11
        name: "search"
        size: 16
        ink: Skin.muted
    }
    DeskButton {
        id: clearButton
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        width: height
        symbol: "close"
        description: field.clearLabel
        visible: field.text.length > 0
        flatStyle: true
        onClicked: field.clear()
    }
    Keys.onEscapePressed: event => {
        if (!searchIcon) {
            event.accepted = false
        } else if (text) {
            clear()
        } else {
            focus = false
        }
    }
}
