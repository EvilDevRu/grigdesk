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
    color: Skin.colors.side

    function focusSearch() {
        search.forceActiveFocus()
        search.selectAll()
    }

    // После замены выдачи возвращаем прежнее положение очереди.
    // Длину сверяем после раскладки, включая заголовки непустых групп.
    function restore() {
        if (!visible || !feed.active) {
            return
        }
        list.forceLayout()
        const last = Math.max(0, list.contentHeight - list.height)
        list.contentY = list.originY + Math.min(panel.savedY, last)
    }

    function first() {
        panel.savedY = 0
        list.positionViewAtBeginning()
    }

    Connections {
        target: queue.view
        function onSearchChanged() {
            queue.first()
        }
        function onProjectChanged() {
            queue.first()
        }
        function onGroupChanged() {
            queue.first()
        }
        function onRecentChanged() {
            queue.first()
        }
    }
    ColumnLayout {
        anchors.fill: parent
        spacing: 0
        RowLayout {
            Layout.fillWidth: true
            Layout.margins: Skin.space.sidebar
            Layout.leftMargin: Skin.space.pageInset
            Layout.topMargin: Skin.space.headerGap - Skin.sizes.border
            Layout.rightMargin: Skin.space.md
            spacing: Skin.space.md
            Search {
                id: search
                objectName: "pipeline-search"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                placeholderText: queue.labels.pipeSearch
                clearLabel: queue.labels.clear
                text: queue.view.search
                onTextChanged: queue.view.search = text
                onAccepted: {
                    if (list.count) {
                        queue.panel.select(queue.view.visible[0])
                    }
                }
            }
            DeskButton {
                objectName: "pipeline-sort"
                symbol: "sort"
                selected: !queue.view.recent
                flatStyle: true
                description: queue.view.recent ? queue.labels.pipeOlder : queue.labels.pipeNewer
                onClicked: queue.view.recent = !queue.view.recent
            }
        }
        ListView {
            id: list
            objectName: "section-list"
            Layout.fillHeight: true
            Layout.fillWidth: true
            Layout.minimumHeight: 0
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            model: queue.view.visible
            reuseItems: true
            ScrollBar.vertical: ScrollBar {}
            onMovementEnded: queue.panel.savedY = Math.max(0, contentY - originY)
            delegate: Column {
                id: entry
                required property var modelData
                required property int index
                readonly property string group: modelData.group
                width: list.width

                Caption {
                    visible: entry.index === 0 || queue.view.visible[entry.index - 1]?.group !== entry.group
                    x: Skin.space.xxl
                    height: Skin.sizes.group
                    text: queue.panel.style.names[entry.group].toUpperCase()
                        + "  " + queue.view.count(entry.group)
                    font.pixelSize: Skin.text.meta
                    font.weight: Skin.text.strong
                    font.letterSpacing: Skin.text.tracking
                    color: Skin.colors.muted
                }
                PipelineRow {
                    objectName: "section-row-" + entry.index
                    panel: queue.panel
                    row: entry.modelData
                    x: Skin.space.compact
                    width: entry.width - x * 2
                    onClicked: queue.panel.select(row)
                }
            }
        }
    }
    ColumnLayout {
        anchors.centerIn: parent
        width: Math.min(parent.width - Skin.space.gutter, Skin.sizes.taskDetail)
        visible: !list.count
        spacing: Skin.space.lg
        StateMessage {
            Layout.fillWidth: true
            labels: queue.labels
            busy: queue.feed.queue.busy
            failure: queue.panel.writer.reason(queue.feed.queue.error)
            filtered: queue.view.filtered
            emptyText: queue.labels.pipeEmpty
        }
        DeskButton {
            objectName: "pipeline-empty-action"
            Layout.alignment: Qt.AlignHCenter
            readonly property bool clear: queue.view.filtered && !queue.feed.queue.error
            visible: !queue.feed.queue.busy
            text: clear ? queue.labels.boardReset : queue.labels.reload
            onClicked: clear ? queue.view.reset() : queue.feed.refresh(true)
        }
    }
}
