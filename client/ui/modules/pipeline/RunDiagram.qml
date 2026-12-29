import QtQuick
import "../../components/route"
import "../../theme"

RouteDiagram {
    id: view

    required property var panel
    required property var pane
    property bool fullMap: false
    readonly property var feed: panel.feed
    readonly property bool folded: !compact && !fullMap && roomForRows()

    style: panel.style
    card: orderedCard(feed.card)
    // При потере связи на экране остаётся последний снимок. Состояние
    // выполнения должны подтверждать и сводка, и граф той же попытки.
    live: feed.removing || feed.online && !feed.queue.error && !feed.graph.error && !feed.rechecking
        && !!feed.owner?.live && !feed.owner.terminal
        && !!card?.live && !card.stall && !card.terminal && !card.readOnly
    focusID: feed.node?.id || ""
    prefix: fullMap ? "pipeline-map-" : "pipeline-step-"
    expanded: fullMap || folded
    tight: folded
    returns: fullMap || !!pane?.returns
    preview: pane?.preview ? {
        from: pane.discussion.node,
        to: pane.destination.node,
        back: true,
        proposal: true
    } : null
    onPicked: nodeId => feed.choose(nodeId)

    // Сохраняем место для результата и панели принятия решения. В коротком
    // окне и у длинного графа остаются лента и отдельное раскрытие всей схемы.
    function roomForRows() {
        const reserve = feed.tab === "runners" ? Skin.sizes.pipelineDecision : 0
        if (!pane || pane.height < Skin.sizes.pipelineMap - Skin.space.xl + reserve || !nodes.length) {
            return false
        }
        const xs = new Set(nodes.map(item => item.point[0]))
        const ys = new Set(nodes.map(item => item.point[1]))
        return ys.size === 2 && xs.size * Skin.sizes.pipelineStep <= pane.width
    }

    // В проекции служебный ромб добавлен в конец словаря, а место
    // подготовки стенда определяет переход к первому пишущему узлу.
    function orderedCard(value) {
        // Снос может идти уже после завершения прогона. Подпись готовности
        // исходящей связи скрываем вместе с галочкой до ответа фабрики.
        if (feed.removing && value) {
            const removing = {
                status: "run",
                label: labels.pipeRemoving
            }
            value = Object.assign({}, value, {
                nodes: value.nodes.map(node => node.id === "sandbox"
                    ? Object.assign({}, node, removing) : node),
                edges: value.edges.map(edge => edge.from === "sandbox"
                    ? Object.assign({}, edge, {label: ""}) : edge)
            })
        }
        const link = value?.edges.find(item => item.from === "sandbox")
        if (!link || link.to === "sandbox") {
            return value
        }

        const list = Array.from(value.nodes)
        const at = list.findIndex(item => item.id === "sandbox")
        if (at < 0 || !list.some(item => item.id === link.to)) {
            return value
        }
        const item = list.splice(at, 1)[0]
        list.splice(list.findIndex(node => node.id === link.to), 0, item)
        return Object.assign({}, value, {nodes: list})
    }
}
