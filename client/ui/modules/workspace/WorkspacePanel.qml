pragma ComponentBehavior: Bound
import QtQuick
import "../../components"

PanelList {
    id: workspace
    readonly property var catalog: host.context.catalog
    readonly property bool remote: ["inbox", "ssh", "db", "docker", "shelf", "routes"].includes(page)
    readonly property bool fromCatalog: ["code", "pipeline", "projects"].includes(page)
    readonly property bool fromChat: page === "terminal" || page === "browser"
    readonly property bool card: !remote && !fromCatalog && !fromChat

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
    busy: fromCatalog ? catalog.fetching : fetching
    problem: fromCatalog ? catalog.error : failure
    hint: page === "shelf" && unavailable.length ? labels.boardUnavailable + " · " + unavailable.join(", ")
        : page === "browser" ? labels.linksHint
        : page === "terminal" ? labels.commandsHint : page === "code" ? labels.codeHint
        : card ? labels.fullApp : ""
    emptyLabel: page === "terminal" ? labels.noCommands : page === "browser" ? labels.noLinks : labels.noRows
    searchLabel: page === "code" ? labels.repoSearch : labels.searchRows
    searchable: !card
    reloadable: !fromChat
    grouped: page === "code"
    avatars: page === "projects"
    choice: routeProject
    choices: catalog.projects.map(p => ({id:p.id, label:p.title || p.id}))
    rows: collect()

    onReload: {
        if (card) {
            nav.refresh(false)
        } else if (fromCatalog || (page === "routes" && !routeProject)) {
            catalog.refresh()
        }
    }
    onInvoke: row => {
        if (row.command === "projectChats") {
            host.events.projectChats(row.project)
        } else if (row.command === "quickChat") {
            host.events.compose(row)
        }
    }

    /**
     * У списков разные действия. Создание всегда открывает форму для проверки
     * рабочей папки или номера задачи и не отправляет сообщение автоматически.
     */
    function collect() {
        if (page === "projects") {
            return catalog.projects.map(p => ({
                title: p.title || p.id,
                detail: p.id,
                project: p.id,
                projectIcon: p.icon,
                symbol: "chat",
                command: "projectChats"
            }))
        }
        if (page === "code") {
            const repos = []
            for (const p of catalog.projects) {
                for (const repo of (p.repos || [])) {
                    repos.push({
                        title: repo.key,
                        detail: p.title || p.id,
                        project: p.id,
                        projectIcon: p.icon,
                        repo: repo.key,
                        disabled: host.context.writing,
                        symbol: "plus",
                        current: host.context.project === p.id
                            && host.context.repo === repo.key,
                        command: "quickChat"
                    })
                }
            }
            return repos
        }
        if (page === "pipeline") {
            return catalog.tasks.map(t => ({
                title: t.title || "#" + t.id,
                task: t.id,
                detail:["#" + t.id, t.profile, t.route, t.running ? labels.working : ""]
                    .filter(Boolean).join(" · "),
                project:catalog.project(t.profile)?.id || "",
                disabled: host.context.writing,
                symbol: "plus",
                command: "quickChat"
            }))
        }
        if (fromChat) {
            return host.context.excerpts(page)
        }
        if (card) {
            return [{title:page, detail:[entry?.version, entry?.about].filter(Boolean).join(" · ")}]
        }
        return remote ? feed : []
    }
}
