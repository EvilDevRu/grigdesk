pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: journal
    required property var detail
    readonly property var pane: detail.pane
    readonly property var labels: pane.labels
    readonly property var reader: pane.readers.dockerLogs
    readonly property string requested: pane.active && detail.entry.id
        ? detail.entry.id + ":" + detail.entry.state : ""
    readonly property bool slim: detail.slim
    readonly property string status: failure ? labels[failure] || labels.invalid
        : paused ? labels.dockerPaused : ended ? labels.dockerStreamEnd
        : waiting ? labels.loading : labels.dockerStreamLive

    property bool entered: false
    property bool rebuilding: false
    property bool paused: false
    property bool following: true
    property bool ended: false
    property bool waiting: false
    property string failure: ""
    property var buffer: []
    property var frozen: []
    property int serial: 0
    property int size: 0
    property int selectedKey: 0
    property double selectedAt: 0
    readonly property string query: search.text.toLowerCase().trim()

    objectName: "docker-logs"
    spacing: 0

    // Смена контейнера убирает даже замороженный вывод и отметку времени.
    // После ошибки повторное подключение возможно по кнопке человека.
    function start() {
        reader.reset()
        paused = false
        following = true
        selectedKey = 0
        selectedAt = 0
        ended = false
        failure = ""
        waiting = !!requested
        buffer = []
        frozen = []
        size = 0
        rebuilding = true
        visibleLines.clear()
        rebuilding = false
        if (requested) {
            reader.fetch({
                module: "docker",
                kind: "logs",
                id: detail.entry.id
            })
        }
    }

    function match(row) {
        return !query || [row.clock, row.level, row.payload, row.stream]
            .join(" ").toLowerCase().includes(query)
    }

    // В модели только показанные строки. При паузе не сдвигаем читаемый
    // фрагмент, новые строки храним в ограниченном буфере до возобновления.
    function receive(packet) {
        waiting = false
        ended = !!packet.end
        failure = packet.error || ""
        const incoming = packet.lines || []
        if (!incoming.length) {
            return
        }
        const previous = serial
        for (const raw of incoming) {
            const row = {
                uid: ++serial,
                clock: pane.fmt.clock(raw.at),
                stamp: raw.at,
                level: raw.level,
                stream: raw.stream,
                payload: raw.text
            }
            size += row.payload.length
            buffer.push(row)
        }
        let removed = 0
        while (buffer.length - removed > 2000 || size > 1024 * 1024) {
            size -= buffer[removed].payload.length
            removed++
        }
        if (removed) {
            buffer.splice(0, removed)
        }
        if (paused) {
            return
        }
        const first = buffer[0].uid
        let discarded = 0
        while (discarded < visibleLines.count && visibleLines.get(discarded).uid < first) {
            discarded++
        }
        if (discarded) {
            visibleLines.remove(0, discarded)
        }
        if (selectedKey < first) {
            mark(0, 0)
        }
        const start = Math.max(0, buffer.length - (serial - previous))
        for (let i = start; i < buffer.length; ++i) {
            if (match(buffer[i])) {
                visibleLines.append(buffer[i])
            }
        }
        Qt.callLater(toEnd)
    }

    // Фильтр работает по зафиксированному хвосту при паузе. Сетевой поток
    // при этом продолжает читать, не создавая очереди сигналов на стороне Qt.
    function rebuild() {
        rebuilding = true
        visibleLines.clear()
        for (const row of paused ? frozen : buffer) {
            if (match(row)) {
                visibleLines.append(row)
            }
        }
        rebuilding = false
        mark(0, 0)
        Qt.callLater(toEnd)
    }

    function togglePause() {
        frozen = paused ? [] : buffer.slice()
        paused = !paused
        if (!paused) {
            rebuild()
        }
    }

    function mark(key, at) {
        selectedKey = key
        selectedAt = key ? at : 0
    }

    function toEnd() {
        if (following && !paused && !list.moving) {
            list.positionViewAtEnd()
        }
    }

    // Буфер обмена меняем исключительно по нажатию. Не копируем строки,
    // скрытые поиском, или события, пришедшие после паузы.
    function copy() {
        const rows = []
        for (let i = 0; i < visibleLines.count; ++i) {
            const row = visibleLines.get(i)
            rows.push([row.stamp ? row.clock : "", row.level, row.payload].filter(Boolean).join(" "))
        }
        pane.host.reader.copy(rows.join("\n"))
    }

    onQueryChanged: {
        if (entered) {
            rebuild()
        }
    }
    onRequestedChanged: {
        if (entered) {
            start()
        }
    }
    Component.onCompleted: {
        entered = true
        start()
    }
    Component.onDestruction: {
        if (reader) {
            reader.reset()
        }
    }

    Connections {
        target: journal.reader
        function onReceived(packet) {
            if (journal.requested) {
                journal.receive(packet)
            }
        }
    }

    ListModel {
        id: visibleLines
    }
    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: journal.detail.inset
        Layout.rightMargin: journal.detail.inset
        Layout.topMargin: Skin.space.lg
        Layout.bottomMargin: Skin.space.lg
        spacing: Skin.space.xs
        Search {
            id: search
            objectName: "docker-log-search"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.rightMargin: Skin.space.sm
            placeholderText: journal.labels.dockerLogSearch
            clearLabel: journal.labels.clear
        }
        DeskButton {
            objectName: "docker-log-pause"
            symbol: journal.paused ? "play" : "pause"
            description: journal.paused ? journal.labels.dockerStreamPlay : journal.labels.dockerStreamPause
            flatStyle: true
            selected: journal.paused
            onClicked: journal.togglePause()
        }
        DeskButton {
            objectName: "docker-log-copy"
            symbol: "copy"
            flatStyle: true
            description: journal.labels.dockerCopyLogs
            enabled: !!visibleLines.count
            onClicked: journal.copy()
        }
        DeskButton {
            objectName: "docker-log-follow"
            symbol: "follow"
            description: journal.labels.dockerFollow
            selected: journal.following
            flatStyle: true
            onClicked: {
                journal.following = !journal.following
                journal.toEnd()
            }
        }
    }
    RowLayout {
        visible: !!journal.failure || journal.ended || journal.paused && journal.width < Skin.limits.header
        Layout.fillWidth: true
        Layout.leftMargin: journal.detail.inset
        Layout.rightMargin: journal.detail.inset
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            color: journal.failure ? Skin.colors.warn : Skin.colors.muted
            text: journal.status
            wrapMode: Text.Wrap
        }
        DeskButton {
            visible: !!journal.failure || journal.ended
            symbol: "refresh"
            flatStyle: true
            description: journal.labels.dockerReconnect
            onClicked: journal.start()
        }
    }
    Separator {
        Layout.fillWidth: true
    }
    Rectangle {
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: 0
        color: Skin.colors.rail
        ListView {
            id: list
            objectName: "docker-log-list"
            anchors.fill: parent
            clip: true
            model: journal.rebuilding ? null : visibleLines
            topMargin: Skin.space.sm
            bottomMargin: Skin.space.sm
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar {}
            onMovementStarted: journal.following = false
            onMovementEnded: journal.following = atYEnd
            onHeightChanged: Qt.callLater(journal.toEnd)
            delegate: DockerLine {
                width: list.width
                log: journal
            }
        }
        StateMessage {
            anchors.fill: parent
            anchors.margins: journal.detail.inset
            visible: !list.count && !journal.failure
            busy: journal.waiting
            emptyText: journal.labels.dockerLogEmpty
            filtered: !!journal.query
            labels: journal.labels
        }
    }
}
