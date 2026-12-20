import QtQuick
import "../../components"

PanelList {
    objectName: "boardPage"
    query: ({module: "board", kind: "list"})
    rows: feed.map(task => ({
        title: task.title,
        detail: task.statusLabel
    }))
}
