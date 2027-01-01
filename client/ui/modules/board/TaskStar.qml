pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

AbstractButton {
    id: star
    required property var board
    required property var task
    readonly property bool marked: !!task?.favorite

    visible: !!task?.driver.hasFavorites
    enabled: board.writable(task)
    implicitWidth: Skin.sizes.button
    implicitHeight: Skin.sizes.button
    Accessible.role: Accessible.CheckBox
    Accessible.checked: marked
    Accessible.name: marked ? board.labels.boardUnfavorite : board.labels.boardFavorite
    ToolTip.visible: hovered
    ToolTip.text: Accessible.name
    ToolTip.delay: Skin.motion.hint
    background: ActionSurface {
        control: star
        refreshing: star.focus && !!star.task && star.board.feed.checking(star.task.driver.id)
    }
    contentItem: Item {
        Glyph {
            anchors.centerIn: parent
            name: "star"
            filled: star.marked
            ink: star.marked ? Skin.colors.pending : star.hovered ? Skin.colors.ink : Skin.colors.muted
            size: Skin.sizes.iconSmall
        }
    }
    onClicked: board.act(task, "favorite", {value: !marked})
}
