import QtQuick
import "../theme"

Item {
    id: grip
    required property bool rightSide
    required property int startWidth
    required property string label
    signal resizeTo(int value)
    signal finished()
    signal restore()
    implicitWidth: Skin.sizes.border
    z: 2

    Rectangle {
        anchors.centerIn: parent
        width: drag.containsMouse || drag.pressed ? Skin.sizes.mark : Skin.sizes.border
        height: parent.height
        color: width > Skin.sizes.border ? Skin.colors.accent : Skin.colors.line
    }
    MouseArea {
        id: drag
        property int initial: 0
        property real origin: 0
        anchors.centerIn: parent
        width: Skin.sizes.grab
        height: parent.height
        hoverEnabled: true
        preventStealing: true
        cursorShape: Qt.SplitHCursor
        Accessible.role: Accessible.Grip
        Accessible.name: grip.label
        onPressed: mouse => {
            initial = grip.startWidth
            origin = mapToGlobal(mouse.x, 0).x
        }
        onPositionChanged: mouse => {
            if (pressed) {
                const delta = (mapToGlobal(mouse.x, 0).x - origin) / Skin.zoom
                grip.resizeTo(initial + Math.round(grip.rightSide ? -delta : delta))
            }
        }
        onReleased: grip.finished()
        onDoubleClicked: grip.restore()
    }
}
