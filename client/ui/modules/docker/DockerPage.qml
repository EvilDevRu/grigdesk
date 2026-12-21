pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: root
    required property var host
    required property var memory
    required property string page
    readonly property var desk: host.nav.desk
    readonly property var labels: host.nav.labels
    readonly property var readers: desk.readers
    readonly property var writer: desk.dockerWriter
    readonly property alias fmt: format
    readonly property alias stats: statistics
    readonly property alias actions: actions
    readonly property alias confirm: confirm
    readonly property var dialog: confirm.visible ? confirm : actions.visible ? actions
        : (detail.item as DockerDetail)?.dialog || tabs.dialog || catalog.dialog || null

    property bool entered: false
    property bool busy: false
    property string failure: ""
    property var inventory: null
    property var settings: ({})
    property double updated: 0
    property string category: memory.category || "containers"
    property string selectedId: ""
    property string search: memory.search || ""
    property string filter: memory.filter || "all"
    property var folded: memory.folded || []
    property string tab: "logs"
    property int revision: 0

    readonly property bool active: entered && visible && desk.connected && !desk.focusMode
        && Window.window?.visibility !== Window.Minimized
    readonly property bool containers: category === "containers"
    readonly property var entries: inventory?.containers || []
    readonly property var selected: containers && selectedId ? entries.find(c => c.id === selectedId) : null
    readonly property bool split: width >= Skin.limits.dockerSplit && !!selected
    readonly property bool single: !split && !!selected
    readonly property bool ready: !!inventory && !failure
    readonly property bool writable: ready && desk.connected && !busy && !writer.running
    readonly property int inset: width < Skin.limits.dockerSlim ? Skin.space.panel : Skin.space.sheet

    objectName: "docker-panel"
    color: Skin.colors.base
    clip: true

    DockerFormat {
        id: format
        labels: root.labels
        language: root.desk.language
    }
    DockerStats {
        id: statistics
        reader: root.readers.dockerStats
        interval: root.settings.statsIntervalSeconds || 3
        watching: root.active && root.ready && root.containers
        ids: catalog.watchIds
    }

    // Окно могли вновь открыть во время записи. Её завершение отзывает
    // незаконченный обзор с прежним состоянием. Повторяем только чтение.
    function refresh() {
        if (!entered) {
            return
        }
        if (busy) {
            host.reader.reset()
        }

        busy = true
        host.reader.fetch({
            module: "docker",
            kind: "list"
        })
    }

    // Выбор привязан к полному идентификатору, имя контейнера может
    // переиспользоваться. Отказ чтения отзывает старую карточку и потоки.
    function loaded(reply) {
        busy = false
        failure = reply.error || ""
        settings = reply.settings || {}
        inventory = reply.inventory || null
        if (!selected) {
            select("")
        }
        if (inventory) {
            updated = Date.now()
            revision++
            if (stats.failure) {
                stats.subscribe()
            }
        }
    }

    function choose(next) {
        if (next !== category) {
            select("")
            category = next
            memory.category = next
        }
    }

    function select(id) {
        if (id !== selectedId) {
            selectedId = id
            tab = "logs"
        }
    }

    // Системный возврат сначала закрывает подробности. Список остаётся
    // смонтированным, поэтому сохраняет поиск, свёрнутые группы и позицию.
    function navigateBack() {
        if (dialog) {
            dialog.close()
            return true
        }
        if (selected) {
            select("")
            return true
        }
        if ((resourceLoader.item as DockerResources)?.back()) {
            return true
        }
        return false
    }

    // Переход на loopback возможен только для опубликованного TCP-порта
    // на локальной машине. Для отдельного IP и UDP доступно копирование.
    function canOpen(c, port) {
        return desk.port > 0 && desk.connected && c?.state === "running" && port?.protocol === "tcp"
            && port.published > 0 && port.published <= 65535
            && (!port.hosts?.length || port.hosts.some(h => ["0.0.0.0", "127.0.0.1"].includes(h)))
    }

    // Внешний адрес собираем здесь из проверенного номера порта.
    // Удалённая привязка и автономный пример дают только копирование.
    function visit(c, port) {
        if (canOpen(c, port)) {
            host.reader.openWebLink("http://127.0.0.1:" + port.published)
        } else if (port?.published) {
            host.reader.copy(String(port.published))
        }
    }

    Component.onCompleted: {
        entered = true
        refresh()
    }
    Connections {
        target: root.host
        function onLeaving() {
            root.entered = false
            root.dialog?.close()
            root.readers.dockerInspect.reset()
            root.readers.dockerUsage.reset()
            root.readers.dockerLogs.reset()
            root.readers.dockerStats.reset()
        }
    }
    Connections {
        target: root.desk.machines
        // После восстановления связи перечитываем снимок сервера.
        // Незавершённая команда сама обновит панель по получении ответа.
        function onRestored() {
            if (!root.writer.running) {
                root.refresh()
            }
        }
    }
    Connections {
        target: root.host.reader
        function onReceived(reply) {
            if (root.entered) {
                root.loaded(reply)
            }
        }
    }
    Connections {
        target: root.writer
        function onFinished(reply) {
            if (root.entered) {
                root.refresh()
                if (reply.results || reply.report) {
                    confirm.report()
                }
            }
        }
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        DockerTabs {
            id: tabs
            Layout.fillWidth: true
            pane: root
        }
        DockerNotice {
            Layout.fillWidth: true
            pane: root
        }
        StateMessage {
            visible: !root.ready
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.margins: root.inset
            labels: root.labels
            busy: root.busy
            failure: root.failure
        }
        RowLayout {
            visible: root.ready && root.containers
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 0

            DockerCatalog {
                id: catalog
                visible: !root.single
                Layout.fillWidth: !root.split
                Layout.preferredWidth: root.split ? Math.round(root.width * 0.525) : root.width
                Layout.minimumWidth: 0
                Layout.fillHeight: true
                pane: root
            }
            Separator {
                visible: root.split
                Layout.fillHeight: true
                vertical: true
            }
            Loader {
                id: detail
                active: root.ready && !!root.selected
                visible: active
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.fillHeight: true
                sourceComponent: DockerDetail {
                    pane: root
                }
            }
        }
        Loader {
            id: resourceLoader
            active: root.ready && !root.containers && root.category !== "cleanup"
            visible: active
            Layout.fillWidth: true
            Layout.fillHeight: true
            sourceComponent: DockerResources {
                pane: root
            }
        }
        Loader {
            active: root.ready && root.category === "cleanup"
            visible: active
            Layout.fillWidth: true
            Layout.fillHeight: true
            sourceComponent: DockerUsage {
                pane: root
            }
        }
    }

    DockerActions {
        id: actions
        pane: root
    }
    DockerConfirm {
        id: confirm
        pane: root
    }
}
