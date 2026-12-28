import QtQuick
import "../../components/route"

// Список и схема получают одну модель. Линии объединяют совпадающие
// переходы, а карточка показывает все исходы, включая остановки и события.
RouteStyle {
    id: view
    required property var book
    required property var environment
    property string choice: ""
    property string focus: ""
    property string search: ""
    property bool returns: false
    property bool lines: false
    readonly property var rows: book?.rows || []
    readonly property var found: rows.filter(item => (item.title + " " + item.id)
        .toLowerCase().includes(search.trim().toLowerCase()))
    readonly property var row: rows.find(item => item.id === choice) || rows[0] || null
    readonly property string route: row?.id || ""
    readonly property var changes: book?.changes || []
    readonly property var issues: book?.issues || []
    readonly property var nodes: (row?.nodes || []).map((item, index) => Object.assign({}, item, {
        label: title(item),
        order: index + 1,
        status: "planned"
    }))
    readonly property var named: new Map(nodes.map(node => [node.id, node]))
    readonly property var node: named.get(focus) || named.get(row?.entry) || nodes[0] || null
    readonly property var gates: nodes.filter(item => item.kind === "human")
    readonly property var outcomes: (row?.transitions || []).filter(edge => edge.source === node?.id)
        .sort((a, b) => priority(a) - priority(b))
    readonly property var connections: (row?.edges || []).map(edge => ({
        from: edge[0],
        to: edge[1],
        label: edge[2].replace(/^✗\s*/, "").split(" · ").map(value => result(value)).join(" · "),
        back: edge[3] === "fail",
        layout: edge[4]
    }))
    readonly property bool hasReturns: connections.some(edge => edge.back)
    readonly property var graph: ({
        nodes: nodes,
        edges: connections.filter(edge => !edge.back || returns || edge.from === node?.id)
    })
    readonly property var commands: (book?.commands || []).filter(item =>
        nodes.some(step => step.kind === "code" && step.command === item.id))
    readonly property bool browser: nodes.some(item => item.browser)
    readonly property bool external: environment?.workspace === "shared"
    readonly property var fields: [
        ["branch", labels.routeWorkspace, !environment ? labels.routeWorkspaceUnknown
            : external ? labels.routeWorkspaceShared : labels.routeWorkspaceOwn],
        ["laptop", labels.routeStand, standLabel()],
        ["terminal", labels.routeChecks, checks()]
    ]
    readonly property string intro: !environment ? labels.routeEnvUnknown
        : external ? labels.routeEnvShared : environment.stand === "none" ? labels.routeEnvNone
        : environment.stand === "services" ? labels.routeEnvProject : labels.routeEnvTask
    readonly property string overview: describeRoute()
    readonly property var failures: ({
        build: labels.routeFailureBuild,
        tests: labels.routeFailureTests,
        environment: labels.routeFailureEnv,
        plan: labels.routeFailurePlan,
        human: labels.routeFailureHuman
    })
    readonly property var outcomesByKey: ({
        done: labels.routeSuccess,
        exhausted: labels.routeExhausted,
        ok: labels.routeSuccess,
        success: labels.routeSuccess,
        approved: labels.routeApproved,
        approve: labels.routeApproved,
        fail: labels.routeFailed,
        failed: labels.routeFailed,
        passed: labels.routePassed,
        skipped: labels.pipeSkipped,
        rejected: labels.routeRejected,
        reject: labels.routeRejected
    })

    // Сводка использует точный вход машины. Ветвления могут пропустить
    // часть согласований, поэтому они не объявляются обязательными.
    function describeRoute() {
        if (!row?.entry) {
            return labels.routeNoEntry
        }
        const start = labels.routeStartAt.replace("{stage}", target(row.entry))
        if (gates.length === 0) {
            return start
        }
        if (gates.length === 1) {
            return start + " " + labels.routeDecisionAt.replace("{stage}", gates[0].label)
        }
        const names = gates.map(item => labels.routeStageQuote.replace("{stage}", item.label))
        return start + " " + labels.routeDecisionsAt.replace("{stages}", names.join(", "))
    }

    // В краткой карточке сначала показываем ход вперёд и возврат.
    // Подробности сохраняют все исходы, включая ошибки и события.
    function priority(edge) {
        if (edge.channel === "emits") {
            return 6
        }
        if (edge.channel === "onFailure") {
            return 5
        }
        if (["done", "approved"].includes(edge.outcome)) {
            return 0
        }
        if (edge.action === "rewind" || edge.outcome === "rejected") {
            return 1
        }
        return edge.outcome === "skipped" ? 2 : 3
    }

    function result(value) {
        if (value.startsWith("failed:")) {
            const key = value.slice(7)
            return Object.prototype.hasOwnProperty.call(failures, key) ? failures[key] : value
        }
        return Object.prototype.hasOwnProperty.call(outcomesByKey, value) ? outcomesByKey[value] : value
    }

    function title(item) {
        const standard = Object.prototype.hasOwnProperty.call(steps, item.key) ? steps[item.key] : ""
        return item.label || standard || item.origin || item.id
    }

    function target(id) {
        return named.get(id)?.label || id || ""
    }

    function namedStep(origin) {
        return nodes.find(item => item.origin === origin && item.scope === "route")?.label || origin
    }

    function choose(id) {
        if (named.has(id)) {
            focus = id
        }
    }

    function count(item) {
        if (!item?.nodes) {
            return item?.id || ""
        }
        const decisions = item.nodes.filter(n => n.kind === "human").length
        return labels.routeSteps + " · " + item.nodes.length + "     " + labels.routeGates + " · " + decisions
    }

    // Не выводим технический адрес терминальной вершины вместо названия
    // действия. Переход на соседний видимый узел остаётся доступен по клику.
    function destination(edge) {
        if (edge.channel === "emits") {
            return labels.routeEvent
        }
        if (edge.action === "stop") {
            const reason = edge.target.split(":").pop()
            return reason === "human" ? labels.routeWaitForYou
                : reason === "failed" ? labels.routeFinishFailed : labels.routeEnd
        }
        if (edge.action === "escalate" && edge.target.startsWith("catalog:route:")) {
            const routeId = edge.target.slice("catalog:route:".length)
            const name = rows.find(item => item.id === routeId)?.title || routeId
            return labels.routeSwitchRoute.replace("{name}", name)
        }
        return target(edge.target) || labels.routeNoExit
    }

    function condition(edge) {
        if (edge.channel === "emits") {
            return edge.outcome
        }
        return result(edge.channel === "onFailure" ? "failed:" + edge.outcome : edge.outcome)
    }

    function command(item) {
        return commands.find(cmd => cmd.id === item?.command)?.label || item?.command || ""
    }

    function checks() {
        const items = commands.map(cmd => cmd.label || cmd.id)
        if (browser) {
            items.push(labels.routeBrowserAllowed)
        }
        return items.join(" · ") || labels.routeAgentOnly
    }

    function standLabel() {
        if (!environment) {
            return labels.routeStandUnknown
        }
        return external ? labels.routeStandExternal : environment.stand === "none" ? labels.routeStandNone
            : environment.stand === "task" ? labels.routeStandTask : labels.routeStandProject
    }

    // Браузер у агента — разрешение, а не требование поднять веб-сайт.
    // Команда остаётся той, что объявил проект, даже при отсутствии стенда.
    function description(item) {
        if (!item) {
            return ""
        }
        if (item.description) {
            return item.description
        }
        if (item.kind === "code") {
            return command(item) ? labels.routeCommand + " · " + command(item) : labels.routeScript
        }
        if (item.kind === "human") {
            return labels.routeYourDecision
        }
        return access(item) || labels.routeAgentWork
    }

    function access(item) {
        const parts = []
        if (item?.browser) {
            parts.push(labels.routeAccessBrowser)
        }
        const fs = item?.filesystem
        if (fs === "workspace-write" || fs === "state-only" || fs === "read-only") {
            parts.push(fs === "workspace-write" ? labels.routeAccessWrite
                : fs === "state-only" ? labels.routeAccessState : labels.routeAccessRead)
        }
        return parts.join(" · ")
    }
}
