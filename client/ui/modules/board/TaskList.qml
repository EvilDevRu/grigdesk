pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: table
    required property var board
    readonly property bool compact: width < Skin.limits.boardTable
    readonly property bool showColumns: !compact
        && height >= Skin.sizes.panelGroup + Skin.sizes.border + Skin.sizes.taskRow
    readonly property alias list: tasks
    readonly property int inset: compact ? Skin.space.md : Skin.space.lg
    spacing: 0

    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: table.inset + Skin.sizes.button + Skin.space.md
        Layout.rightMargin: table.inset + Skin.space.xs
        Layout.preferredHeight: Skin.sizes.panelGroup
        visible: table.showColumns
        spacing: 0
        Caption {
            Layout.fillWidth: true
            text: table.board.labels.task
            font.pixelSize: Skin.text.caption
            color: Skin.colors.muted
        }
        Caption {
            Layout.preferredWidth: Skin.sizes.taskStatus
            text: table.board.labels.boardStatus
            font.pixelSize: Skin.text.caption
            color: Skin.colors.muted
        }
        Caption {
            Layout.preferredWidth: table.board.view.timersOnly ? Skin.sizes.taskSession : Skin.sizes.taskDue
            text: table.board.view.timersOnly ? table.board.labels.boardSession
                : table.board.labels.boardDeadline
            font.pixelSize: Skin.text.caption
            color: Skin.colors.muted
        }
        Caption {
            visible: !table.board.view.timersOnly
            Layout.preferredWidth: Skin.sizes.taskPerson
            text: table.board.labels.boardShortPerson
            font.pixelSize: Skin.text.caption
            horizontalAlignment: Text.AlignHCenter
            color: Skin.colors.muted
        }
    }
    Separator {
        visible: table.showColumns
        Layout.fillWidth: true
        Layout.leftMargin: table.inset
        Layout.rightMargin: table.inset
    }
    SnapshotList {
        id: tasks
        objectName: "section-list"
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.leftMargin: table.inset
        Layout.rightMargin: table.inset
        rows: table.board.view.rows
        keyFor: task => task.uid
        partial: table.board.feed.busy
        filterKey: table.board.view.filterKey
        cacheBuffer: 0
        ScrollBar.vertical: ScrollBar {}
        delegate: TaskRow {
            required property var rowData
            required property int index
            objectName: "section-row-" + index
            width: tasks.width
            board: table.board
            compact: table.compact
            task: rowData
        }
    }
}
