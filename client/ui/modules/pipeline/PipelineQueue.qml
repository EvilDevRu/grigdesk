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
    property var collapsed: []
    readonly property bool folding: !view.filtered
    color: Skin.colors.side

    // У свёрнутой группы оставляем одну строку нулевой высоты для заголовка.
    // Выбор попытки и счётчики принадлежат полной выдаче, поиск раскрывает её.
    function listedRows() {
        if (!folding || !collapsed.length) {
            return view.visible
        }

        return view.visible.filter((row, i, rows) =>
            !collapsed.includes(row.group) || !i || row.group !== rows[i - 1].group)
    }

    function toggle(group) {
        collapsed = collapsed.includes(group)
            ? collapsed.filter(name => name !== group) : collapsed.concat(group)
    }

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
            rows: queue.listedRows()
            keyFor: row => queue.view.key(row)
            filterKey: JSON.stringify([queue.view.search, queue.view.project,
                queue.view.group, queue.view.recent])
            // Поиск и сворачивание могут убрать ещё не созданную строку.
            // За краем окна не запускаем асинхронную сборку новых делегатов.
            cacheBuffer: 0
            reuseItems: true
            ScrollBar.vertical: ScrollBar {}
            section.property: "group"
            section.delegate: ConnectionGroup {
                required property string section
                objectName: "pipeline-group-" + section
                x: Skin.space.lg
                width: list.width - 2 * x
                title: queue.panel.style.names[section]
                count: queue.view.count(section)
                statusTone: queue.panel.style.tone(section)
                enabled: queue.folding
                collapsed: enabled && queue.collapsed.includes(section)
                onClicked: queue.toggle(section)
            }
            delegate: Item {
                id: entry
                required property var rowData
                required property int index
                readonly property Item anchorLayout: task.contentItem
                readonly property bool collapsed: queue.folding && queue.collapsed.includes(rowData.group)
                readonly property var previous: index > 0 ? list.rows[index - 1] : null
                width: list.width
                height: collapsed ? 0 : task.height
                Separator {
                    visible: !task.selected && entry.previous?.group === entry.rowData.group
                        && queue.view.key(entry.previous) !== queue.panel.wanted
                    x: task.x + task.leftPadding
                    width: task.availableWidth
                }
                PipelineRow {
                    id: task
                    objectName: "section-row-" + entry.index
                    panel: queue.panel
                    row: entry.rowData
                    visible: !entry.collapsed
                    x: Skin.space.lg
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
