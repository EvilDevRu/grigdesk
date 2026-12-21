pragma ComponentBehavior: Bound
import QtQuick
import "../../components"

Item {
    id: info
    required property var detail
    readonly property var pane: detail.pane
    readonly property var labels: pane.labels
    readonly property var reader: pane.readers.dockerInspect
    readonly property string containerId: detail.entry.id
    property bool entered: false
    property var record: null
    property string failure: ""

    // Отзываем предыдущее чтение до смены адресата. Ответ должен
    // совпасть и с запросом Go, и с открытым в данный момент контейнером.
    function load() {
        reader.reset()
        record = null
        failure = ""
        if (entered && containerId) {
            reader.fetch({
                module: "docker",
                kind: "inspect",
                id: containerId
            })
        }
    }

    // Часть сведений есть в обзоре. Остальные доступны только после
    // отдельного запроса и никогда не подменяют состояние списка.
    function facts() {
        if (!record) {
            return []
        }
        const c = detail.entry
        const rows = []
        const add = (title, value, port = null) => {
            if (value !== null && value !== undefined && value !== "" && value !== "—") {
                rows.push({
                    label: title,
                    value: String(value),
                    port: port
                })
            }
        }
        add(labels.dockerId, containerId)
        add(labels.dockerProject, c.compose?.project)
        add(labels.dockerService, c.compose?.service)
        add(labels.dockerUser, record.user)
        add(labels.dockerCreated, pane.fmt.date(record.createdAt))
        add(labels.dockerStarted, pane.fmt.date(record.startedAt))
        if (!detail.running && c.state !== "paused") {
            add(labels.dockerFinished, pane.fmt.date(record.finishedAt))
            add(labels.dockerExitCode, record.exitCode)
        }
        add(labels.dockerHealth, c.health)
        const policy = [String(record.restartCount), record.restartPolicy].filter(Boolean)
        add(labels.dockerRestarts, policy.join(" · "))
        for (const p of c.ports || []) {
            const origin = p.published ? p.published + " → " : ""
            add(labels.dockerPorts, origin + p.target + "/" + p.protocol, p.published ? p : null)
        }
        for (const n of record.networks) {
            add(labels.dockerNetworks, [n.name, n.ip, n.gateway].filter(Boolean).join(" · "))
        }
        for (const m of record.mounts) {
            const mode = m.rw ? "rw" : "ro"
            add(labels.dockerMounts, (m.name || m.type) + " → " + m.destination + " · " + mode)
        }
        return rows
    }

    Component.onCompleted: {
        entered = true
        load()
    }
    Component.onDestruction: {
        if (reader) {
            reader.reset()
        }
    }
    onContainerIdChanged: {
        if (entered) {
            load()
        }
    }
    Connections {
        target: info.pane
        function onRevisionChanged() {
            info.load()
        }
    }
    Connections {
        target: info.reader
        function onReceived(reply) {
            info.failure = reply.error || ""
            if (reply.inspect?.id === info.containerId) {
                info.record = reply.inspect
            }
        }
    }

    DockerFacts {
        anchors.fill: parent
        pane: info.pane
        rows: info.facts()
    }
    StateMessage {
        anchors.fill: parent
        anchors.margins: info.detail.inset
        visible: !info.record
        busy: !info.failure
        failure: info.failure
        labels: info.labels
    }
}
