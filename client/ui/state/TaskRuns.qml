import QtQuick

// Один снимок на все трекеры. Изменение этапа не перестраивает список
// задач, не перечитывает карточку и не влияет на доступность записи.
QtObject {
    id: runs
    required property var reader
    required property var watcher
    required property bool active

    property var byTask: ({})

    function refresh() {
        if (active) {
            reader.fetch({
                module: "pipeline",
                kind: "activity"
            })
        }
    }

    onActiveChanged: {
        if (active) {
            refresh()
        } else {
            reader.reset()
            byTask = {}
        }
    }

    property PipelineWatch events: PipelineWatch {
        reader: runs.watcher
        active: runs.active
        onInvalidated: runs.refresh()
    }
    property Connections listener: Connections {
        target: runs.reader

        function onReceived(reply) {
            if (runs.active) {
                runs.byTask = !reply.error && reply.activity || {}
            }
        }
    }
}
