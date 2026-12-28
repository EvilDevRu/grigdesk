pragma ComponentBehavior: Bound
import QtQuick
import "../../components"

PanelList {
    id: workspace
    readonly property bool remote: page === "shelf"
    readonly property bool fromChat: page === "terminal"
    readonly property bool card: !remote && !fromChat

    property var unavailable: []

    Connections {
        target: workspace.page === "shelf" ? workspace.reader : null
        function onReceived(reply) {
            workspace.unavailable = Array.from(reply.unavailable || [])
        }
    }
    Connections {
        target: workspace.host.events
        function onShelfChanged() {
            if (workspace.page === "shelf") {
                workspace.reloadPage()
            }
        }
    }

    query: remote ? {module: "board", kind: "shelfList"} : null
    busy: fetching
    problem: failure
    hint: page === "shelf" && unavailable.length ? labels.boardUnavailable + " · " + unavailable.join(", ")
        : page === "terminal" ? labels.commandsHint
        : card ? labels.fullApp : ""
    emptyLabel: page === "terminal" ? labels.noCommands : labels.noRows
    searchable: !card
    reloadable: !fromChat
    rows: collect()

    onReload: {
        if (card) {
            nav.refresh(false)
        }
    }

    /**
     * Терминал показывает команды из разговора, заглушки инструментов
     * берут описание из каталога, остальные строки приходят от сервера.
     */
    function collect() {
        if (fromChat) {
            return host.context.excerpts(page)
        }
        if (card) {
            return [{title:page, detail:[entry?.version, entry?.about].filter(Boolean).join(" · ")}]
        }
        return remote ? feed : []
    }
}
