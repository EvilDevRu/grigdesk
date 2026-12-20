pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: kanban
    required property var board
    readonly property var view: board.view
    readonly property bool phone: width < Skin.limits.phone
    readonly property int gap: Skin.space.row
    readonly property int inset: phone ? Skin.space.md : Skin.space.panel
    readonly property var lanes: view.columns
    readonly property real cardWidth: Math.max(Skin.sizes.taskColumn,
        (width - inset * 2 - gap * (lanes.length - 1)) / lanes.length)
    spacing: 0

    // На телефоне после фильтра переносим экран к первой колонке с задачами.
    // На компьютере сохраняем выбранную колонку и видимые соседние.
    function moveTo(name) {
        let index = Math.max(0, lanes.findIndex(lane => lane.id === name))
        if (phone && !view.rows.some(row => row.lane === index)) {
            index = lanes.findIndex((lane, i) => view.rows.some(row => row.lane === i))
        }
        index = Math.max(0, index)
        view.column = lanes[index].id
        columns.forceLayout()
        columns.positionViewAtIndex(index, ListView.Beginning)
    }

    // Возвращаем положение ленты после раскладки. В суженной панели
    // прокручиваем до открытой задачи, если её колонка вышла за край.
    function restoreColumn() {
        moveTo(view.column)
        const selected = view.selected
        if (!phone && selected) {
            columns.positionViewAtIndex(selected.lane, ListView.Contain)
        }
    }

    // У края привязываемся к последней колонке, даже когда рядом видны
    // другие. Между краями запоминаем первую видимую колонку.
    function rememberColumn() {
        if (columns.atXEnd && !columns.atXBeginning) {
            view.column = lanes[lanes.length - 1].id
            return
        }
        const x = columns.contentX + (phone ? columns.width / 2 : gap)
        const index = columns.indexAt(x, Skin.space.md)
        if (index >= 0) {
            view.column = lanes[index].id
        }
    }

    // Быстрая смена фильтра или переход к списку уничтожает канбан до
    // следующего кадра. Отложенная раскладка живёт ровно столько же, сколько он.
    Timer {
        id: positioning
        interval: 0
        onTriggered: kanban.restoreColumn()
    }

    Connections {
        target: kanban.view
        function onRowsChanged() {
            if (kanban.phone) {
                positioning.restart()
            }
        }
    }

    RowLayout {
        visible: kanban.phone
        Layout.fillWidth: true
        Layout.margins: Skin.space.sm
        spacing: Skin.space.micro
        Repeater {
            model: kanban.lanes
            delegate: DeskButton {
                required property var modelData
                objectName: "board-lane-" + modelData.id
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                flatStyle: true
                leftPadding: Skin.space.xs
                symbol: kanban.width < Skin.limits.boardCompact ? "" : modelData.symbol
                iconSize: Skin.sizes.iconDetail
                text: modelData.id === "todo" ? kanban.board.labels.boardShortTodo : modelData.label
                font.pixelSize: Skin.text.meta
                selected: kanban.view.column === modelData.id
                onClicked: kanban.moveTo(modelData.id)
            }
        }
    }
    ListView {
        id: columns
        objectName: "board-columns"
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.margins: kanban.inset
        Layout.topMargin: kanban.phone ? 0 : kanban.inset
        orientation: ListView.Horizontal
        clip: true
        model: kanban.lanes
        cacheBuffer: 0
        spacing: kanban.gap
        boundsBehavior: Flickable.StopAtBounds
        snapMode: kanban.phone ? ListView.SnapOneItem : ListView.NoSnap
        ScrollBar.horizontal: ScrollBar {
            policy: kanban.phone ? ScrollBar.AlwaysOff : ScrollBar.AsNeeded
            onPressedChanged: {
                if (!pressed) {
                    kanban.rememberColumn()
                }
            }
        }
        onModelChanged: positioning.restart()
        onMovementEnded: kanban.rememberColumn()
        onWidthChanged: positioning.restart()
        delegate: Rectangle {
            id: lane
            required property int index
            required property var modelData
            readonly property var items: kanban.view.rows.filter(row => row.lane === index)
            width: kanban.phone ? columns.width : kanban.cardWidth
            height: columns.height
            color: kanban.phone ? "transparent" : Skin.colors.side
            border.width: kanban.phone ? 0 : Skin.sizes.border
            border.color: Skin.colors.line
            radius: Skin.radius.lg

            ColumnLayout {
                anchors.fill: parent
                anchors.leftMargin: kanban.phone ? 0 : kanban.gap
                anchors.rightMargin: anchors.leftMargin
                spacing: 0
                RowLayout {
                    visible: !kanban.phone
                    Layout.fillWidth: true
                    Layout.leftMargin: Skin.space.sm
                    Layout.preferredHeight: Skin.sizes.taskColumnHead
                    spacing: Skin.space.md
                    Glyph {
                        size: Skin.sizes.iconSmall
                        name: lane.modelData.symbol
                        ink: lane.modelData.color
                    }
                    Caption {
                        text: lane.modelData.label
                        font.weight: Skin.text.strong
                        font.pixelSize: Skin.text.label
                    }
                    TaskCount { count: lane.items.length }
                    Item { Layout.fillWidth: true }
                }
                ListView {
                    id: cards
                    objectName: "board-cards-" + lane.modelData.id
                    property real savedY: -1
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    clip: true
                    cacheBuffer: 0
                    spacing: kanban.gap
                    bottomMargin: kanban.gap
                    boundsBehavior: Flickable.StopAtBounds
                    ScrollBar.vertical: ScrollBar {}

                    // Снимаем смещение до сброса модели. Если за один проход
                    // пришло несколько ответов, восстанавливаем после последнего.
                    function replaceRows() {
                        if (savedY < 0) {
                            savedY = Math.max(0, contentY - originY)
                        }
                        model = lane.items
                        Qt.callLater(restoreRows)
                    }

                    function restoreRows() {
                        forceLayout()
                        const limit = Math.max(0, contentHeight + bottomMargin - height)
                        contentY = originY + Math.min(savedY, limit)
                        savedY = -1
                    }

                    Component.onCompleted: model = lane.items
                    Connections {
                        target: lane
                        function onItemsChanged() {
                            cards.replaceRows()
                        }
                    }
                    delegate: TaskRow {
                        required property var modelData
                        objectName: "board-card-" + modelData.driver.id + "-" + modelData.id
                        width: cards.width
                        task: modelData
                        board: kanban.board
                        compact: false
                        card: true
                    }
                    Caption {
                        visible: !cards.count
                        anchors.centerIn: parent
                        width: parent.width - Skin.space.section
                        text: kanban.board.labels.noRows
                        horizontalAlignment: Text.AlignHCenter
                        color: Skin.colors.muted
                    }
                }
            }
        }
    }
}
