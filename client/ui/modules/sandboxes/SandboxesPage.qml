import QtQuick
import "../../components"

PanelList {
    objectName: "sandboxesPage"
    query: ({module: "sandboxes", kind: "list"})
    rows: feed.map(stand => ({
        title: "#" + stand.task,
        detail: stand.profile
    }))
}
