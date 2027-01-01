pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

// Время не сокращаем до минут. При нехватке места у конвейера
// остаётся значок и короткая подпись, полное состояние есть в обзоре.
RowLayout {
    id: activity
    required property var task
    required property var board
    required property var run
    required property bool showTimer
    property bool narrow: false
    readonly property string description: [
        showTimer ? board.labels.boardTimer + " " + elapsed.text : "",
        run ? board.labels.pipeline + " · " + run.detail : ""
    ].filter(Boolean).join(" · ")
    spacing: narrow ? Skin.space.sm : Skin.space.lg

    HoverHandler { id: hover }
    ToolTip.visible: hover.hovered && hover.point.position.x <= implicitWidth
    ToolTip.delay: Skin.motion.hint
    ToolTip.text: Format.tooltip(description)

    RowLayout {
        visible: activity.showTimer
        spacing: Skin.space.xs
        Glyph {
            name: "clock"
            ink: Skin.colors.ok
            size: Skin.sizes.iconDetail
        }
        TimerValue {
            id: elapsed
            objectName: "board-elapsed-" + activity.task.driver.id + "-" + activity.task.id
            task: activity.showTimer ? activity.task : null
            now: task ? activity.board.now : 0
            font.pixelSize: Skin.text.caption
        }
    }
    RowLayout {
        visible: !!activity.run
        Layout.fillWidth: true
        spacing: Skin.space.xs
        Glyph {
            name: "pipeline"
            ink: note.color
            size: Skin.sizes.iconDetail
        }
        Caption {
            id: note
            objectName: "board-run-" + activity.task.driver.id + "-" + activity.task.id
            Layout.fillWidth: true
            Layout.minimumWidth: font.pixelSize
            color: activity.run?.ink || Skin.colors.muted
            font.pixelSize: Skin.text.caption
            // Разделитель вариантов длины даёт самому Text выбрать подпись
            // до усечения. Раскладка не зависит от собственного результата.
            text: activity.run ? activity.board.labels.pipeline + " · " + activity.run.shortText
                + "\u009c" + activity.run.shortText : ""
            Accessible.name: activity.run?.detail || ""
        }
    }
    Item {
        visible: !activity.run
        Layout.fillWidth: true
    }
}
