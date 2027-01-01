pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: queue

    required property var panel
    readonly property var view: panel.view
    readonly property var feed: panel.feed
    readonly property var labels: panel.labels
    readonly property alias dialog: header.dialog
    property alias savedPosition: list.savedPosition
    color: Skin.colors.side

    function focusSearch() {
        header.focusSearch()
    }

    // Смещение из памяти нужно только при повторном входе в раздел.
    // Обновление живой очереди обрабатывает сам список на текущей позиции.
    function restore() {
        if (visible && feed.active) {
            list.restorePosition()
        }
    }

    function position() {
        return list.rememberPosition()
    }

    function first() {
        list.resetPosition()
    }

    onVisibleChanged: {
        if (visible && savedPosition && feed.queue.reply) {
            Qt.callLater(restore)
        }
    }
    ColumnLayout {
        anchors.fill: parent
        spacing: 0
        PipelineHeader {
            id: header
            panel: queue.panel
            Layout.fillWidth: true
            Layout.minimumWidth: 0
        }
        SnapshotList {
            id: list
            objectName: "section-list"
            Layout.fillHeight: true
            Layout.fillWidth: true
            Layout.minimumHeight: 0
            rows: queue.view.visible
            keyFor: row => queue.view.key(row)
            filterKey: JSON.stringify([queue.view.search, queue.view.project,
                queue.view.group, queue.view.recent])
            reuseItems: true
            ScrollBar.vertical: ScrollBar {}
            section.property: "group"
            section.delegate: Caption {
                required property string section
                x: Skin.space.xxl
                height: Skin.sizes.group
                text: queue.panel.style.names[section] + "  " + queue.view.count(section)
                font.pixelSize: Skin.text.body
                color: Skin.colors.muted
            }
            delegate: Item {
                id: entry
                required property var rowData
                required property int index
                readonly property Item anchorLayout: task.contentItem
                width: list.width
                height: task.height
                PipelineRow {
                    id: task
                    objectName: "section-row-" + entry.index
                    panel: queue.panel
                    row: entry.rowData
                    x: Skin.space.row
                    width: entry.width - x * 2
                    onClicked: queue.panel.select(row)
                }
            }
        }
    }
    ColumnLayout {
        x: (parent.width - width) / 2
        y: list.y + Math.max(0, (list.height - height) / 2)
        width: Math.min(parent.width - Skin.space.gutter, Skin.sizes.taskDetail)
        visible: !list.count
        spacing: Skin.space.lg
        StateMessage {
            id: message
            Layout.fillWidth: true
            labels: queue.labels
            busy: queue.feed.queue.busy && !queue.feed.queue.reply
            failure: queue.panel.writer.reason(queue.feed.queue.error)
            filtered: queue.view.filtered
            emptyText: queue.labels.pipeEmpty
        }
        DeskButton {
            objectName: "pipeline-empty-action"
            Layout.alignment: Qt.AlignHCenter
            readonly property bool clear: queue.view.filtered && !queue.feed.queue.error
            visible: !message.busy
            text: clear ? queue.labels.boardReset : queue.labels.reload
            onClicked: clear ? queue.view.reset() : queue.feed.refresh(true)
        }
    }
}
