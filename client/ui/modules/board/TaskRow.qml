pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

AbstractButton {
    id: tile
    required property var board
    required property var task
    required property bool compact
    readonly property Item anchorLayout: body
    property bool card: false
    readonly property bool narrow: compact || card
    readonly property bool timing: board.view.timersOnly
    readonly property bool showTimer: !timing && board.view.tracking(task)
    readonly property var run: board.view.runFor(task)
    readonly property bool footerFree: card && !timing && !due.text
    readonly property bool hasActivity: showTimer || !!run
    readonly property bool current: board.view.selectedKey === task.uid
    readonly property var lane: board.view.lanes[task.lane]
    readonly property var due: board.view.due(task, board.today)
    readonly property int inset: card ? Skin.space.lg : compact ? Skin.space.sm : Skin.space.xs
    readonly property int statusWidth: Skin.sizes.taskStatus
    readonly property int dueWidth: Skin.sizes.taskDue
    readonly property int personWidth: Skin.sizes.taskPerson
    readonly property int trailing: statusWidth + (timing ? Skin.sizes.taskSession : dueWidth + personWidth)
    readonly property int starWidth: Skin.sizes.button + Skin.space.xs
    implicitHeight: card ? Math.max(Skin.sizes.taskCard, body.implicitHeight + 2 * inset)
        : compact ? Math.max(Skin.sizes.taskPhone, body.implicitHeight + Skin.space.xl) : Skin.sizes.taskRow
    padding: 0
    Accessible.name: [task.driver.name, task.ref, task.title, task.status, due.text,
        activity.indicators?.description || footer.indicators?.description].filter(Boolean).join(" ")
    onClicked: board.openTask(task)

    component Indicators: Loader {
        readonly property TaskActivity indicators: item as TaskActivity
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: indicators?.Layout.minimumWidth || 0
        Layout.preferredWidth: tile.narrow ? Layout.minimumWidth : implicitWidth
        sourceComponent: TaskActivity {
            board: tile.board
            task: tile.task
            showTimer: tile.showTimer
            run: tile.run
            narrow: tile.narrow
        }
    }

    background: ActionSurface {
        control: tile
        selected: tile.current
        idle: tile.card ? Skin.colors.panel : "transparent"
        radius: tile.card ? Skin.radius.card : Skin.radius.md
        border.width: tile.card || tile.visualFocus ? Skin.sizes.border : 0
        border.color: tile.visualFocus || tile.current ? Skin.colors.accent : Skin.colors.line
        Rectangle {
            visible: tile.current && !tile.card
            width: Skin.sizes.mark
            height: parent.height / 2
            anchors.verticalCenter: parent.verticalCenter
            color: Skin.colors.accent
            radius: Skin.radius.mark
        }
        Separator {
            visible: !tile.current && !tile.card
            anchors.bottom: parent.bottom
            x: Skin.space.lg
            width: parent.width - x * 2
        }
    }
    contentItem: Item {
        ColumnLayout {
            id: body
            anchors.verticalCenter: parent.verticalCenter
            x: tile.inset
            width: parent.width - 2 * x
            spacing: tile.card ? Skin.space.md : tile.compact ? Skin.space.sm : Skin.space.xs

            TaskIdentity {
                feed: tile.board.feed
                visible: tile.narrow
                Layout.fillWidth: true
                Layout.rightMargin: tile.starWidth
                task: tile.task
                size: Skin.text.meta
                project: !tile.card
            }
            RowLayout {
                Layout.fillWidth: true
                Layout.leftMargin: tile.narrow ? 0 : tile.starWidth
                Layout.rightMargin: tile.narrow ? 0 : tile.trailing
                spacing: Skin.space.sm
                Rectangle {
                    visible: !!tile.task.fresh
                    implicitHeight: Skin.sizes.dot
                    implicitWidth: implicitHeight
                    radius: height / 2
                    color: Skin.colors.accent
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: tile.task.title
                    font.pixelSize: Skin.text.label
                    font.weight: tile.current || tile.card || tile.task.fresh
                        ? Skin.text.strong : Skin.text.regular
                    wrapMode: tile.narrow ? Text.Wrap : Text.NoWrap
                    maximumLineCount: tile.card ? 3 : tile.compact ? 2 : 1
                }
            }
            TaskLine {
                visible: tile.card && !!tile.task.project
                Layout.fillWidth: true
                symbol: "folder"
                label: tile.task.project || ""
            }
            // Сводка конвейера может прийти уже после задач. На карточке без
            // срока используем место возле аватара, иначе делим строку со статусом.
            RowLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.leftMargin: tile.narrow ? 0 : tile.starWidth
                Layout.rightMargin: tile.narrow ? 0 : tile.trailing
                spacing: tile.narrow ? Skin.space.md : Skin.space.lg
                TaskIdentity {
                    visible: !tile.narrow
                    Layout.fillWidth: true
                    Layout.maximumWidth: activity.active ? implicitWidth : Infinity
                    feed: tile.board.feed
                    task: tile.task
                    project: true
                }
                TaskLine {
                    visible: tile.narrow
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    Layout.maximumWidth: activity.active ? implicitWidth : Infinity
                    symbol: tile.lane.symbol
                    label: tile.task.status || tile.lane.label
                    ink: tile.lane.color
                }
                Indicators {
                    id: activity
                    active: tile.hasActivity && !tile.footerFree
                }
                TaskLine {
                    visible: tile.compact && !tile.timing && !!tile.due.text
                    Layout.minimumWidth: 0
                    symbol: "calendar"
                    label: tile.due.text
                    ink: tile.due.color
                }
            }
            RowLayout {
                visible: tile.card && !tile.timing
                Layout.fillWidth: true
                spacing: Skin.space.md
                TaskLine {
                    visible: !!tile.due.text
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    symbol: "calendar"
                    label: tile.due.text
                    ink: tile.due.color
                }
                Indicators {
                    id: footer
                    active: tile.hasActivity && tile.footerFree
                }
                Item {
                    visible: !tile.due.text && !footer.active
                    Layout.fillWidth: true
                }
                TaskPerson {
                    task: tile.task
                    labels: tile.board.labels
                }
            }
            Loader {
                Layout.fillWidth: true
                active: tile.narrow && tile.timing
                visible: active
                sourceComponent: timerActions
            }
        }
        RowLayout {
            visible: !tile.narrow
            anchors.verticalCenter: parent.verticalCenter
            anchors.right: parent.right
            anchors.rightMargin: tile.inset
            spacing: 0
            TaskLine {
                objectName: "board-row-status"
                lines: 2
                Layout.preferredWidth: tile.statusWidth - Skin.space.md
                Layout.rightMargin: Skin.space.md
                symbol: tile.lane.symbol
                label: tile.task.status || tile.lane.label
                ink: tile.lane.color
            }
            TaskLine {
                visible: !tile.timing
                Layout.preferredWidth: tile.dueWidth
                symbol: tile.due.text ? "calendar" : ""
                label: tile.due.text || "—"
                ink: tile.due.color
            }
            Item {
                visible: !tile.timing
                Layout.preferredWidth: tile.personWidth
                TaskPerson {
                    anchors.centerIn: parent
                    task: tile.task
                    labels: tile.board.labels
                }
            }
            Loader {
                Layout.preferredWidth: Skin.sizes.taskSession
                active: !tile.narrow && tile.timing
                visible: active
                sourceComponent: timerActions
            }
        }
        TaskStar {
            objectName: "board-star-" + tile.task.driver.id + "-" + tile.task.id
            x: tile.narrow ? parent.width - width - Skin.space.xs : tile.inset
            y: tile.narrow ? body.y + (Skin.sizes.taskSource - height) / 2 : (parent.height - height) / 2
            board: tile.board
            task: tile.task
        }
    }
    Component {
        id: timerActions
        RowLayout {
            spacing: Skin.space.sm
            Glyph {
                name: "clock"
                ink: Skin.colors.ok
                size: Skin.sizes.iconDetail
            }
            TimerValue {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                task: tile.task
                now: tile.board.now
            }
            DeskButton {
                objectName: "board-pause-" + tile.task.driver.id + "-" + tile.task.id
                symbol: "pause"
                text: tile.board.labels.boardPause
                description: [text, tile.task.driver.name, tile.task.ref, tile.task.title].join(" · ")
                enabled: tile.board.writable(tile.task)
                refreshing: tile.board.feed.checking(tile.task.driver.id)
                onClicked: tile.board.act(tile.task, "pause")
            }
        }
    }
}
