pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../../components"
import "../../theme"

Rectangle {
    id: box
    required property var pane
    required property var viewport
    readonly property var actions: pane.actions
    readonly property rect cursor: pane.input.cursorRectangle
    readonly property real anchorY: viewport.y + viewport.parent.y + cursor.y - viewport.contentY
    x: Math.max(0, Math.min(viewport.x + cursor.x - viewport.contentX, pane.width - width))
    y: anchorY + cursor.height + height < pane.height
        ? anchorY + cursor.height : Math.max(0, anchorY - height)
    width: Math.min(Skin.sizes.navigatorWidth, pane.width)
    height: Math.min(7, list.count) * Skin.sizes.fileRow + Skin.space.md
    visible: list.count > 0 && pane.input.activeFocus
    color: Skin.colors.panel
    border.color: Skin.colors.line
    radius: Skin.radius.menu
    z: 3
    ListView {
        id: list
        anchors.fill: parent
        anchors.margins: Skin.space.xs
        clip: true
        model: box.actions.items
        currentIndex: box.actions.index
        highlightMoveDuration: 0
        ScrollBar.vertical: ScrollBar {}
        delegate: DeskButton {
            required property string modelData
            required property int index
            text: modelData
            width: list.width
            height: Skin.sizes.fileRow
            selected: ListView.isCurrentItem
            flatStyle: true
            alignLeft: true
            focusPolicy: Qt.NoFocus
            onClicked: box.actions.insertSuggestion(index)
        }
    }
}
