pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Rectangle {
    id: timer
    required property var pane
    readonly property var labels: pane.labels
    readonly property var board: pane.board
    readonly property var item: pane.item
    readonly property var task: pane.task
    readonly property double now: item.running && item.started ? board.now : 0
    readonly property int rowHeight: Math.max(Skin.sizes.heading, Skin.sizes.button + 2 * Skin.space.sm)

    visible: !!pane.caps.timer && (!pane.done || !!item.running)
    implicitHeight: Math.max(timerGrid.implicitHeight + 2 * Skin.space.sm, rowHeight
        + (timerGrid.columns === 1 ? Skin.sizes.button + timerGrid.rowSpacing : 0))
    color: Skin.colors.base
    border.color: Skin.colors.line
    radius: Skin.radius.card

    // Сравниваем обе группы команд и длительность до четырёх цифр часов.
    // Решение о переносе не зависит от ответа трекера и тика секунд.
    TextMetrics {
        id: duration
        font.family: Skin.text.family
        font.pixelSize: Skin.text.compactTitle
        font.weight: Skin.text.strong
        font.features: ({ "tnum": 1 })
        text: "8888:88:88"
    }
    TextMetrics {
        id: startSize
        font: toggle.labelFont
        text: timer.labels.boardStart
    }
    TextMetrics {
        id: pauseSize
        font: toggle.labelFont
        text: timer.labels.boardPause
    }
    GridLayout {
        id: timerGrid
        anchors.fill: parent
        anchors.leftMargin: Skin.space.lg
        anchors.rightMargin: Skin.space.sm
        readonly property real clockWidth: Skin.sizes.iconSmall + clock.spacing
            + Math.ceil(duration.advanceWidth)
        readonly property real actionWidth: toggle.leftPadding + toggle.rightPadding
            + toggle.iconSize + Skin.space.sm + Math.ceil(Math.max(startSize.advanceWidth,
                pauseSize.advanceWidth + actions.spacing + stop.implicitWidth))
        columns: clockWidth + actionWidth + columnSpacing <= width ? 2 : 1
        columnSpacing: Skin.space.sm
        rowSpacing: Skin.space.xs
        RowLayout {
            id: clock
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.sm
            Glyph {
                name: "clock"
                size: Skin.sizes.iconSmall
                ink: timer.item.running ? Skin.colors.ok : Skin.colors.muted
            }
            ColumnLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: Skin.space.micro
                Caption {
                    objectName: "board-time-label"
                    visible: !!timer.item.timerKnown
                    text: !timer.item.running ? timer.labels.boardTracked
                        : timer.item.started ? timer.labels.boardSession : timer.labels.boardTimer
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
                Caption {
                    objectName: "board-time-value"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: timer.item.timerKnown ? Format.elapsed(timer.item, timer.now)
                        : timer.labels.boardTimerUnknown
                    font.pixelSize: timer.item.timerKnown ? Skin.text.compactTitle : Skin.text.caption
                    font.weight: Skin.text.strong
                    font.features: ({ "tnum": 1 })
                    color: timer.item.running ? Skin.colors.ok : Skin.colors.soft
                    wrapMode: Text.WordWrap
                }
            }
        }
        RowLayout {
            id: actions
            visible: !!timer.item.timerKnown && !timer.pane.readonlyMode
            Layout.alignment: Qt.AlignRight
            spacing: Skin.space.sm
            DeskButton {
                id: toggle
                objectName: "board-timer"
                enabled: timer.pane.writable
                refreshing: timer.pane.refreshing
                symbol: timer.item.running ? "pause" : "play"
                text: timer.item.running ? timer.labels.boardPause : timer.labels.boardStart
                onClicked: timer.board.act(timer.task, timer.item.running ? "pause" : "start")
            }
            DeskButton {
                id: stop
                objectName: "board-stop"
                visible: !!timer.item.running
                enabled: timer.pane.writable
                refreshing: timer.pane.refreshing
                symbol: "stop"
                flatStyle: true
                description: timer.labels.boardStop
                onClicked: timer.board.act(timer.task, "stop")
            }
        }
    }
}
