pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Rectangle {
    id: root
    objectName: "pipelinePage"

    required property var host
    required property var memory
    required property string page
    readonly property var labels: host.nav.labels
    readonly property alias feed: dataFeed
    readonly property var detail: pane.item
    readonly property alias view: projection
    readonly property alias style: presentation
    readonly property alias writer: dataFeed.writer
    readonly property bool split: width >= Skin.limits.pipelineSplit
    // До первого ответа сохраняем раскладку, в которой откроется попытка.
    // Поиск не растягивается на всё окно и не сжимается при приходе графа.
    readonly property bool opening: !feed.queue.reply && !feed.queue.error && !view.fromStand
    readonly property bool showing: split ? !!view.selected || opening
        : view.opened && (!!view.preferred || opening)
    readonly property bool detailOnly: showing && !split
    readonly property string wanted: showing ? view.key(view.selected) : ""
    readonly property bool matched: !!wanted && wanted === view.key(feed.owner)
    readonly property bool queueHidden: split && showing && view.hideQueue
        && (!feed.graph.error || !!feed.card)
    readonly property var dialog: [confirm, map, queue.dialog, detail?.dialog]
        .find(item => item?.visible) || null
    property string notice: ""
    property string queuedReview: ""
    property bool warning: false
    property string selectedFile: ""
    property bool mounted: false
    color: Skin.colors.base

    RunStyle {
        id: presentation
        labels: root.labels
        catalog: root.host.context.catalog
    }
    PipelineModel {
        id: projection
        rows: dataFeed.rows
        catalog: root.host.context.catalog
        memory: root.memory
        labels: root.labels
    }
    PipelineFeed {
        id: dataFeed
        host: root.host
        onListed: root.sync(true)
        // Подтверждение постановки в очередь нужно до первого живого ответа.
        // Остальные уведомления и сообщения для другой попытки не снимаем.
        onAnalyzingChanged: {
            if (analyzing && root.queuedReview && root.queuedReview === root.wanted) {
                root.notice = ""
                root.queuedReview = ""
            }
        }
        onWritten: (query, result) => {
            const code = writer.reason(result.error || result.notice)
            // Панель показывает ход остановки до обновления попытки.
            // Дубликат над карточкой оставался бы и после её завершения.
            if (code === "pipeStopping" && owns(query)) {
                return
            }

            const message = root.labels[code] || root.labels.invalid
            const title = ["#" + query.task, query.stageLabel, message].filter(Boolean).join(" · ")
            root.notify(title, !!result.error || code === "pipeSavedPaused")
            if (code === "pipeQueued" && owns(query)) {
                root.queuedReview = root.wanted
            }
        }
    }

    // Разные профили и разные попытки одного номера не разделяют карточку.
    // На телефоне при первом входе загружается только очередь.
    function sync(refresh = false) {
        if (!mounted || !feed.active) {
            return
        }
        if (refresh && !feed.queue.error) {
            view.reconcile(split)
        }

        const item = showing ? view.selected : null
        if (view.key(feed.owner) !== wanted) {
            selectedFile = ""
            feed.select(item)
        } else if (refresh && !feed.queue.error) {
            feed.loadCard(item)
        }
        if (item && !view.preferred) {
            view.choice = wanted
        }
        if (refresh && queue.savedPosition) {
            Qt.callLater(queue.restore)
        }
    }

    // Явный выбор снимает ограничение перехода из песочницы.
    // Карточку привязываем к полному ключу новой попытки.
    function select(row) {
        view.choice = view.key(row)
        view.fromStand = false
        view.opened = true
        sync()
    }

    // Счётчик окна охватывает все проекты. Снимаем прежние ограничения
    // и на узком экране возвращаемся из карточки к выбранной группе.
    function showGroup(group) {
        view.hideQueue = false
        view.opened = false
        view.choice = ""
        view.reset(group)
        queue.first()
        sync()
    }

    function notify(text, problem = false) {
        queuedReview = ""
        notice = text
        warning = problem
        hide.restart()
    }

    // У остановок разные адресаты. До открытия подтверждения ещё раз
    // проверяем, что нужный этап или разбор по-прежнему доступен.
    function ask(action, fields = {}) {
        const allowed = action === "stopArbiter" ? feed.canStopArbiter
            : action === "stop" ? feed.canStop : feed.writable

        if (matched && allowed) {
            confirm.show(action, fields)
        }
    }

    // Активный прогон требует отдельной остановки. Подтверждение этой
    // операции никогда не ставит в очередь последующее закрытие или снос.
    function askClosure() {
        if (matched && (feed.canClose || feed.canStopFirst)) {
            confirm.show(feed.canStopFirst ? "stop" : feed.closure.kind, {closure: feed.closure})
        }
    }

    function expand() {
        map.open()
    }

    // Чат получает номер и проект только из выбранной строки.
    // Для удалённого профиля оставляем человеку выбор проекта в форме.
    function chat() {
        const row = view.selected
        if (!row || host.context.writing) {
            return
        }
        host.events.compose({
            task: row.id,
            project: host.context.catalog.project(row.profile)?.id || ""
        })
    }

    // История и карточка на телефоне закрываются поочерёдно.
    // Следующее нажатие «Назад» обрабатывает оболочка приложения.
    function goBack() {
        if (feed.history) {
            feed.show("result")
            return true
        }
        if (detail?.goBack()) {
            return true
        }
        if (detailOnly) {
            view.opened = false
            Qt.callLater(queue.restore)
            return true
        }
        return false
    }

    onWantedChanged: Qt.callLater(root.sync)
    Component.onCompleted: {
        mounted = true
        queue.savedPosition = memory.anchor || null
        feed.start()
    }
    Connections {
        target: root.host

        // Оставляем в памяти раздела только фильтры, выбор и прокрутку.
        // Сами документы при следующем входе запрашиваются заново.
        function onLeaving() {
            root.mounted = false
            root.view.remember()
            root.memory.anchor = queue.position()
            root.feed.stop()
        }
    }
    Connections {
        target: root.host.events

        // Подтверждение и материалы одного компьютера не должны
        // оставаться на экране после выбора другого подключения.
        function onConnectionChanged() {
            if (root.mounted) {
                confirm.close()
                map.close()
                root.feed.stop()
                root.notice = ""
                queue.savedPosition = null
                queue.collapsed = []
                root.view.choice = ""
                root.view.opened = false
                root.view.reset()
                root.feed.start()
            }
        }
    }
    Shortcut {
        sequences: Commands.find
        enabled: root.visible && !root.host.nav.desk.dialogOpen
        onActivated: {
            projection.hideQueue = false
            projection.opened = false
            Qt.callLater(queue.focusSearch)
        }
    }
    Timer {
        id: hide
        interval: Skin.motion.copied * 3
        onTriggered: {
            if (!root.warning) {
                root.notice = ""
            }
        }
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        Notice {
            Layout.fillWidth: true
            Layout.margins: Skin.space.md
            visible: !!message
            readonly property string error: dataFeed.queue.error || dataFeed.graph.error
            message: root.notice || (error && dataFeed.rows.length
                ? root.labels[root.writer.reason(error)] || root.labels.invalid : "")
            tone: root.warning || error ? Skin.colors.warn : Skin.colors.ok
            closeLabel: root.labels.close
            onDismiss: {
                root.notice = ""
                if (error) {
                    dataFeed.refresh(true)
                }
            }
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            spacing: 0

            PipelineQueue {
                id: queue
                panel: root
                visible: !root.detailOnly && !root.queueHidden
                Layout.fillHeight: true
                Layout.fillWidth: !root.split || !root.showing
                Layout.minimumWidth: 0
                Layout.preferredWidth: Math.min(Skin.sizes.pipelineQueue, root.width * 0.32)
            }
            Separator {
                visible: queue.visible && root.split && root.showing
                vertical: true
                Layout.fillHeight: true
            }
            Item {
                visible: root.showing
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumWidth: 0
                Loader {
                    id: pane
                    anchors.fill: parent
                    active: root.matched && !!dataFeed.card
                    sourceComponent: RunPane { panel: root }
                }
                ColumnLayout {
                    anchors.centerIn: parent
                    width: Math.min(parent.width - Skin.space.section, Skin.sizes.taskDetail)
                    visible: !pane.active && (!root.opening || !queue.visible)
                    spacing: Skin.space.lg
                    StateMessage {
                        Layout.fillWidth: true
                        labels: root.labels
                        busy: dataFeed.graph.busy || !root.matched
                        failure: root.writer.reason(dataFeed.graph.error)
                    }
                    RowLayout {
                        Layout.alignment: Qt.AlignHCenter
                        visible: !root.opening && (!dataFeed.graph.busy || root.detailOnly)
                        DeskButton {
                            text: root.labels.pipeBack
                            visible: root.detailOnly
                            onClicked: projection.opened = false
                        }
                        DeskButton {
                            text: root.labels.reload
                            visible: !dataFeed.graph.busy
                            onClicked: dataFeed.refresh(true)
                        }
                        DeskButton {
                            symbol: "chat"
                            description: root.labels.pipeChat
                            enabled: !root.host.context.writing
                            onClicked: root.chat()
                        }
                    }
                }
            }
        }
    }
    DecisionSheet {
        id: confirm
        panel: root
    }
    RouteSheet {
        id: map
        panel: root
        pane: root.detail
    }
}
