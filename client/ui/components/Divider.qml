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
    implicitWidth: 1
    z: 2

    Rectangle {
        anchors.centerIn: parent
        width: drag.containsMouse || drag.pressed ? 3 : 1
        height: parent.height
        color: width > 1 ? Skin.accent : Skin.line
    }
    MouseArea {
        id: drag
        property int initial: 0
        property real origin: 0
        anchors.centerIn: parent
        width: Skin.touch ? 14 : 8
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
