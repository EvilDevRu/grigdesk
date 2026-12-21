pragma ComponentBehavior: Bound
import QtQuick
import "../../components"

PanelList {
    id: screen
    readonly property var dialog: confirm.visible ? confirm : details.visible ? details : null
    readonly property var detailReader: nav.desk.readers.inboxDetail
    readonly property var writer: nav.desk.channelWriter
    query: ({
        module: "panel",
        kind: "list",
        filter: page
    })
    onInvoke: row => details.show({ref: row.ref})
    Component.onCompleted: {
        if (memory.target) {
            const target = memory.target
            memory.target = null
            details.show(target)
        }
    }

    Connections {
        target: screen.host
        function onLeaving() {
            screen.detailReader.reset()
            details.close()
        }
    }
    Connections {
        target: screen.writer
        function onFinished(query, result) {
            if (query.module !== "inbox" || !screen.mounted) {
                return
            }
            if (details.visible && details.target?.ref === query.ref) {
                details.complete(result)
            } else if (result.error || result.notice) {
                screen.host.events.problem(result.error || result.notice, false)
            }
            screen.reloadPage()
        }
    }

    InboxDetail {
        id: details
        labels: screen.labels
        reader: screen.detailReader
        writer: screen.writer
        onConfirm: (title, hint, callback) => confirm.ask(title, hint, title, callback)
    }
    Confirmation {
        id: confirm
        labels: screen.labels
    }
}
