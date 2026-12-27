import QtQuick
import "../theme"

Item {
    id: grip
    required property bool rightSide
    property bool horizontal: false
    property int startWidth: 0
    property int startHeight: 0
    required property string label
    signal resizeTo(int value)
    signal finished()
    signal restore()
    implicitWidth: Skin.sizes.border
    implicitHeight: Skin.sizes.border
    z: 2

    Rectangle {
        anchors.centerIn: parent
        readonly property bool highlighted: drag.containsMouse || drag.pressed
        readonly property int thickness: highlighted ? Skin.sizes.mark : Skin.sizes.border
        width: grip.horizontal ? parent.width : thickness
        height: grip.horizontal ? thickness : parent.height
        color: highlighted ? Skin.colors.accent : Skin.colors.line
    }
    MouseArea {
        id: drag
        property int initial: 0
        property real origin: 0
        anchors.centerIn: parent
        width: grip.horizontal ? parent.width : Skin.sizes.grab
        height: grip.horizontal ? Skin.sizes.grab : parent.height
        hoverEnabled: true
        preventStealing: true
        cursorShape: grip.horizontal ? Qt.SplitVCursor : Qt.SplitHCursor
        Accessible.role: Accessible.Grip
        Accessible.name: grip.label
        function position(mouse) {
            const point = mapToGlobal(mouse.x, mouse.y)
            return grip.horizontal ? point.y : point.x
        }
        onPressed: mouse => {
            initial = grip.horizontal ? grip.startHeight : grip.startWidth
            origin = position(mouse)
        }
        onPositionChanged: mouse => {
            if (pressed) {
                const delta = (position(mouse) - origin) / Skin.zoom
                grip.resizeTo(initial + Math.round(grip.rightSide ? -delta : delta))
            }
        }
        onReleased: grip.finished()
        onDoubleClicked: grip.restore()
    }
}
