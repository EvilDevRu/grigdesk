import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../theme"

Flickable {
    id: state

    required property var labels
    property alias busy: message.busy
    property alias failure: message.failure
    property alias filtered: message.filtered
    property alias emptyText: message.emptyText
    property alias actionName: action.objectName
    property string symbol: ""
    property string actionText: ""
    property string shortAction: actionText
    signal triggered()

    // Высоту выбирает список. Когда под фильтрами осталась одна строка,
    // кнопка встаёт рядом с текстом. Длинное объяснение можно прокрутить.
    readonly property bool singleRow: height < Skin.sizes.button + Skin.sizes.shortRow

    contentWidth: width
    contentHeight: group.implicitHeight
    interactive: contentHeight > height
    boundsBehavior: Flickable.StopAtBounds
    clip: true
    ScrollBar.vertical: ScrollBar {}

    GridLayout {
        id: group
        width: Math.min(state.width, Skin.sizes.taskDetail)
        anchors.horizontalCenter: parent.horizontalCenter
        y: Math.max(0, Math.round((state.height - height) / 2))
        columns: state.singleRow ? 2 : 1
        rowSpacing: Skin.space.lg
        columnSpacing: Skin.space.md

        Glyph {
            Layout.alignment: Qt.AlignHCenter
            visible: !!name && !state.singleRow && state.height >= size + message.implicitHeight
                + group.rowSpacing + (action.visible ? action.implicitHeight + group.rowSpacing : 0)
            name: state.symbol
            size: Skin.sizes.avatar
            ink: Skin.colors.muted
        }
        StateMessage {
            id: message
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            labels: state.labels
        }
        DeskButton {
            id: action
            Layout.alignment: Qt.AlignHCenter
            visible: !!state.actionText
            text: state.singleRow ? state.shortAction : state.actionText
            description: state.actionText
            onClicked: state.triggered()
        }
    }
}
