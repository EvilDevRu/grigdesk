import QtQuick

// Окно получает общие счётчики вместе со снимком открытой очереди
// или отметками доски. В остальных разделах достаточно одних чисел.
QtObject {
    id: runs
    required property var reader
    required property var watcher
    required property int port
    required property bool active
    required property bool bySource
    required property var pipeline

    property bool mounted: false
    property bool reading: false
    property bool deferred: false
    property var counts: null
    property var byTask: ({})
    property string snapshotId: ""
    readonly property string kind: !mounted || !active || pipeline ? "" : bySource ? "activity" : "counts"

    // PageReader отбрасывает ответ, если ему уже передали новый запрос.
    // На медленном соединении сначала показываем снимок, затем догоняем события.
    function refresh() {
        if (!kind) {
            return
        }
        if (reading) {
            deferred = true
            return
        }

        deferred = false
        reading = true
        reader.fetch({
            module: "pipeline",
            kind,
            previousSnapshot: snapshotId
        })
    }

    // При смене раздела прежние числа годятся до следующего ответа.
    // Адреса задач действительны только при открытой доске.
    function restart() {
        reader.reset()
        reading = false
        deferred = false
        snapshotId = ""
        byTask = {}
        refresh()
    }

    onKindChanged: restart()
    onActiveChanged: {
        if (!active) {
            counts = null
        }
    }
    onPortChanged: {
        if (mounted) {
            counts = null
            restart()
            events.restart()
        }
    }
    Component.onCompleted: mounted = true

    property PipelineWatch events: PipelineWatch {
        reader: runs.watcher
        active: runs.mounted && runs.active && runs.port !== 0
        onInvalidated: {
            if (runs.pipeline) {
                runs.pipeline.refresh()
                if (Qt.platform.os === "android") {
                    runs.pipeline.desk.updateWidget()
                }
            } else {
                runs.refresh()
            }
        }
    }
    property Connections queue: Connections {
        target: runs.pipeline
        function onListed() {
            const channel = runs.pipeline.queue
            runs.counts = runs.active && !channel.error ? channel.reply?.counts || null : null
        }
    }
    property Connections listener: Connections {
        target: runs.reader

        // Счётчики и отметки доски относятся к одному снимку. При ошибке
        // снимаем и те и другие, повторное чтение может сразу их вернуть.
        function onReceived(reply) {
            if (!runs.reading) {
                return
            }

            runs.reading = false
            if (!reply.unchanged) {
                runs.snapshotId = reply.snapshotId || ""
                runs.counts = !reply.error && reply.counts || null
                runs.byTask = runs.bySource && !reply.error && reply.activity || {}
            }
            if (runs.deferred) {
                runs.refresh()
            }
        }
    }
}
