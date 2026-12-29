pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Rectangle {
    id: root
    objectName: "boardPage"
    required property var host
    required property var memory
    required property string page
    readonly property var labels: host.nav.labels
    readonly property alias feed: dataFeed
    readonly property alias view: projection
    readonly property var writer: feed.writer
    readonly property bool phone: width < Skin.limits.phone
    readonly property bool detailOnly: !!view.selected && width < Skin.limits.boardDetails
    readonly property var dialog: [header.dialog, creator, confirm, sortPopup].find(p => p?.visible) || null
    readonly property string lastTime: {
        const updated = Math.max(0, ...feed.sources.map(item => item.updated))
        return updated ? Format.time(updated) : "—"
    }
    property double now: Date.now()
    property double today: Date.now()
    property string failure: ""
    property string notice: ""
    property real savedY: memory.offset || 0
    property var drafts: memory.drafts || new Map()
    property var pendingTask: null
    property var beforeTimers: null
    color: Skin.colors.base

    BoardModel {
        id: projection
        feed: dataFeed
        labels: root.labels
        memory: root.memory
    }
    BoardFeed {
        id: dataFeed
        host: root.host
        onLoaded: id => {
            if (root.pendingTask?.driver === id) {
                const query = root.pendingTask
                const row = projection.allTasks.find(item => item.id === query.id
                    && dataFeed.matches(item.driver, query))
                root.pendingTask = null
                if (row) {
                    root.openTask(row)
                } else if (query.fromTimer) {
                    root.failure = root.labels.boardExpired
                }
            } else if (projection.selected?.driver.id === id) {
                detail.item?.reload()
            }
        }
        onInvalidated: id => {
            if (projection.selected?.driver.id === id) {
                root.goBack()
            }
            if (root.beforeTimers?.selectedKey.startsWith(id + "@")) {
                root.beforeTimers.selectedKey = ""
            }
            creator.invalidate(id)
            confirm.invalidate(id)
            for (const key of root.drafts.keys()) {
                if (key.startsWith(id + "@")) {
                    root.drafts.delete(key)
                }
            }
        }
        onSettled: {
            if (root.pendingTask?.fromTimer) {
                root.pendingTask = null
                root.failure = root.labels.boardExpired
            }
            if (!projection.selected && !dataFeed.error) {
                projection.selectedKey = ""
            }
            if (projection.project && !dataFeed.error && !dataFeed.errors.length
                    && !projection.choices.some(item => item.id === projection.project)) {
                projection.project = ""
            }
            Qt.callLater(root.restore)
        }
    }

    // Запоминаем положение до замены делегатов. Укороченная выдача
    // ограничивает его после раскладки последней загруженной ветки.
    function restore() {
        if (!feed.active || feed.busy) {
            return
        }
        const list = table.list
        list.forceLayout()
        list.contentY = list.originY + Math.min(savedY, Math.max(0, list.contentHeight - list.height))
    }

    function position() {
        return Math.max(0, table.list.contentY - table.list.originY)
    }

    /**
     * У стенда есть номер задачи без адреса подключения. Показываем совпадения
     * на всей доске, чтобы человек мог выбрать трекер при совпадающих номерах.
     */
    function findStand(number) {
        closeTimers()
        closeTask()
        view.resetFilters()
        view.kanban = false
        view.search = "#" + number
        savedY = 0
        Qt.callLater(restore)
    }

    // Номер открывает только задачу исходного подключения, даже если
    // её скрывает поиск. Во время загрузки ждём ответ адресной ветки.
    function showTimers(address) {
        if (address) {
            const row = view.allTasks.find(item => item.id === address.id
                && feed.matches(item.driver, address))
            if (row) {
                openTask(row)
            } else if (feed.busy || feed.deferred) {
                closeTask()
                pendingTask = Object.assign({}, address, {fromTimer: true})
            } else {
                failure = labels.boardExpired
            }
            return
        }

        if (!view.timersOnly) {
            beforeTimers = {
                selectedKey: view.selectedKey,
                offset: feed.busy || feed.deferred ? savedY : position(),
                kanban: view.kanban,
                column: view.column
            }
            view.kanban = false
            view.timersOnly = true
        }
        closeTask()
        savedY = 0
        if (view.timersIncomplete && !feed.busy) {
            feed.refresh()
        }
        Qt.callLater(restore)
    }

    // Временная выборка не пишет свои настройки в память раздела.
    // Фильтры оставались на месте, восстанавливаем только вид и позицию.
    function closeTimers() {
        if (!view.timersOnly) {
            return
        }

        closeTask()
        view.timersOnly = false
        view.selectedKey = beforeTimers.selectedKey
        if (!view.selected && !feed.busy && !feed.deferred) {
            view.selectedKey = ""
        }
        view.column = beforeTimers.column
        view.kanban = beforeTimers.kanban
        savedY = beforeTimers.offset
        beforeTimers = null
        Qt.callLater(restore)
    }

    // Уход из карточки прерывает чтения, сохраняя отправленное изменение.
    // Это касается и переключения временного фильтра из шапки окна.
    function closeTask() {
        feed.readers.boardDetail.reset()
        feed.readers.boardExtra.reset()
        pendingTask = null
        view.selectedKey = ""
    }

    // Сначала возвращаемся из карточки в отфильтрованный список.
    // Второе нажатие восстанавливает прежнее представление доски.
    function goBack() {
        if (view.timersOnly && !view.selectedKey) {
            closeTimers()
            return true
        }
        if (!view.selectedKey) {
            return false
        }
        closeTask()
        return true
    }

    function openTask(task) {
        pendingTask = null
        if (view.selectedKey === task.uid) {
            return
        }
        view.selectedKey = task.uid
    }

    // Делегат ListView получает копию полей. Сверяем владельца и поколение
    // с живым каталогом, доступность записи берём из текущей ветки.
    function writable(task) {
        if (!task || writer.running) {
            return false
        }

        const owner = task.driver
        const current = feed.source(owner.id)

        return feed.writable(current) && current.source === owner.source
            && current.generation === owner.generation && current.dataRevision === owner.dataRevision
    }

    // Все действия строки и карточки направляем в одну очередь.
    // Для обсуждения запоминаем хранилище текста до подтверждения записи.
    function act(task, kind, fields = {}) {
        if (!writable(task)) {
            return false
        }
        const query = feed.address(task.driver, kind, task.id)
        return writer.submit(Object.assign(query, fields), kind === "comment" ? drafts : null)
    }

    function ask(task, kind, label) {
        if (writable(task)) {
            confirm.show(task, kind, label)
        }
    }

    function createTask() {
        creator.show()
    }

    function message(reason) {
        return labels[writer.reason(reason)] || labels.invalid
    }

    function notify(text) {
        notice = text
        hide.restart()
    }

    // Результат записи относится к сочетанию владельца и номера.
    // Переключение карточки не должно пометить соседнюю задачу изменённой.
    function finished(query, result) {
        if (!feed.active) {
            return
        }
        if (query.kind === "create") {
            creator.finished(query, result)
            if (result.id) {
                pendingTask = Object.assign({}, query, {id: result.id})
                notify(labels.boardAdded + " · #" + result.id)
            }
        }
        if (result.error && !(query.kind === "create" && creator.visible)) {
            failure = message(result.error)
        }
        if (view.selected?.id === query.id && feed.matches(view.selected.driver, query)) {
            detail.item?.finished(query, result)
        }
        savedY = position()
        feed.written(query, result)
        if (result.personal) {
            Qt.callLater(root.restore)
        }
    }

    Component.onCompleted: feed.start()
    Connections {
        target: root.host
        function onLeaving() {
            if (!root.feed.busy) {
                root.savedY = root.position()
            }
            root.view.remember()
            root.memory.offset = root.savedY
            if (root.beforeTimers) {
                Object.assign(root.memory, root.beforeTimers)
            }
            root.memory.drafts = root.drafts
            creator.save()
            root.feed.stop()
        }
    }
    Connections {
        target: root.writer
        function onFinished(query, result) {
            root.finished(query, result)
        }
    }
    Connections {
        target: root.feed
        function onReadingChanged() {
            if (root.feed.reading && table.list.count) {
                root.savedY = root.position()
            }
        }
    }
    Shortcut {
        sequences: Commands.find
        enabled: root.visible && !root.host.nav.desk.dialogOpen
        onActivated: {
            root.closeTimers()
            if (root.detailOnly) {
                root.goBack()
            }
            header.focusSearch()
        }
    }
    Timer {
        interval: 1000
        repeat: true
        running: root.visible
        onTriggered: {
            root.now = Date.now()
            if (!Format.sameDate(root.today, root.now)) {
                root.today = root.now
            }
        }
    }
    Timer {
        id: hide
        interval: Skin.motion.copied * 2
        onTriggered: root.notice = ""
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0
        BoardHeader {
            id: header
            board: root
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            visible: !root.detailOnly
        }
        Separator {
            Layout.fillWidth: true
            visible: !root.detailOnly
        }
        Notice {
            visible: !!root.failure || !!root.notice
            Layout.fillWidth: true
            Layout.margins: Skin.space.md
            message: root.failure || root.notice
            tone: root.failure ? Skin.colors.warn : Skin.colors.ok
            closeLabel: root.labels.close
            onDismiss: {
                root.failure = ""
                root.notice = ""
            }
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            spacing: 0
            Item {
                visible: !root.detailOnly
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumWidth: 0
                TaskList {
                    id: table
                    anchors.fill: parent
                    visible: !projection.kanban
                    board: root
                }
                Loader {
                    anchors.fill: parent
                    active: projection.kanban && !!projection.rows.length
                    sourceComponent: Kanban { board: root }
                }
                EmptyList {
                    anchors.fill: parent
                    anchors.topMargin: table.visible ? table.list.y : 0
                    anchors.leftMargin: Skin.space.pageInset
                    anchors.rightMargin: Skin.space.pageInset
                    visible: !projection.rows.length
                    readonly property bool reset: !projection.timersOnly && projection.filtered
                        && !root.feed.error
                    labels: root.labels
                    symbol: root.feed.error || root.feed.errors.length ? "info" : "board"
                    busy: root.feed.busy
                    failure: root.writer.reason(root.feed.error || (!projection.tasks.length
                        ? root.feed.errors[0]?.error : "") || "")
                    emptyText: projection.timersOnly ? (projection.timersIncomplete
                        ? root.labels.boardTimerPartial : root.labels.boardNoTimers)
                        : !root.feed.sources.length ? root.labels.boardNoSources
                        : !projection.chosen.length ? root.labels.boardChooseSource
                        : projection.filtered ? root.labels.noMatch : root.labels.boardEmpty
                    actionName: "board-empty-action"
                    actionText: busy ? "" : reset ? root.labels.boardReset : root.labels.reload
                    shortAction: reset ? root.labels.reset : actionText
                    onTriggered: reset ? projection.resetFilters() : root.feed.refresh()
                }
            }
            Separator {
                visible: detail.active && !root.detailOnly
                Layout.fillHeight: true
                vertical: true
            }
            Loader {
                id: detail
                active: !!projection.selected
                visible: active
                Layout.fillHeight: true
                Layout.minimumWidth: 0
                Layout.fillWidth: root.detailOnly
                Layout.preferredWidth: root.detailOnly ? root.width
                    : Math.min(Skin.sizes.taskDetail, root.width * 0.33)
                sourceComponent: TaskDetail {
                    board: root
                    task: projection.selected
                }
            }
        }
        Separator {
            visible: !root.detailOnly && !root.phone && !projection.timersOnly
            Layout.fillWidth: true
        }
        RowLayout {
            visible: !root.detailOnly && !root.phone && !projection.timersOnly
            Layout.fillWidth: true
            Layout.preferredHeight: Skin.sizes.taskFooter
            Layout.leftMargin: Skin.space.xl
            Layout.rightMargin: Skin.space.md
            spacing: Skin.space.lg
            Caption {
                Layout.fillWidth: true
                font.pixelSize: Skin.text.caption
                color: Skin.colors.muted
                text: root.labels.boardCount + " " + projection.rows.length + " " + root.labels.boardOf
                    + " " + projection.tasks.length + "   ·   " + root.labels.boardSourceCount + " "
                    + projection.chosen.length
            }
            DeskButton {
                id: sort
                objectName: "board-sort"
                flatStyle: true
                dropdown: true
                symbol: "sort"
                text: projection.sorts.find(item => item.id === projection.sort).label
                font.pixelSize: Skin.text.caption
                onClicked: sortPopup.show(sort)
            }
        }
    }
    BoardPopup {
        id: sortPopup
        targetWidth: Skin.sizes.taskColumn
        contentItem: ColumnLayout {
            spacing: Skin.space.xs
            Repeater {
                model: projection.sorts
                delegate: DeskButton {
                    required property var modelData
                    Layout.fillWidth: true
                    text: modelData.label
                    flatStyle: true
                    alignLeft: true
                    selected: projection.sort === modelData.id
                    onClicked: {
                        projection.sort = modelData.id
                        sortPopup.close()
                    }
                }
            }
        }
    }
    TaskCreator {
        id: creator
        board: root
    }
    TaskConfirm {
        id: confirm
        board: root
    }
}
