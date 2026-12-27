pragma ComponentBehavior: Bound
import QtQuick
import "../../components"

PanelList {
    id: workspace
    readonly property var catalog: host.context.catalog
    readonly property bool remote: ["shelf", "routes"].includes(page)
    readonly property bool fromChat: page === "terminal"
    readonly property bool card: !remote && !fromChat

    readonly property string routeProject: {
        if (page !== "routes") {
            return ""
        }
        const wanted = profile || host.context.project
        return catalog.project(wanted)?.id || catalog.projects[0]?.id || ""
    }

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

    query: {
        if (page === "shelf") {
            return {module: "board", kind: "shelfList"}
        }
        if (!remote || (page === "routes" && !routeProject)) {
            return null
        }
        return {module: "panel", kind: "list", filter: page, project: routeProject}
    }
    busy: fetching
    problem: failure
    hint: page === "shelf" && unavailable.length ? labels.boardUnavailable + " · " + unavailable.join(", ")
        : page === "terminal" ? labels.commandsHint
        : card ? labels.fullApp : ""
    emptyLabel: page === "terminal" ? labels.noCommands : labels.noRows
    searchable: !card
    reloadable: !fromChat
    choice: routeProject
    choices: catalog.projects.map(p => ({id:p.id, label:p.title || p.id}))
    rows: collect()

    onReload: {
        if (card) {
            nav.refresh(false)
        } else if (page === "routes" && !routeProject) {
            catalog.refreshWorkspace()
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
