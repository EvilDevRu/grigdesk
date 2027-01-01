pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../../components"
import "../../theme"

Flickable {
    id: view

    required property var panel
    required property var pane
    property bool compact: false
    property RunCheckpoint keyboardStep: null
    readonly property var feed: panel.feed
    readonly property var labels: panel.style.labels
    readonly property var card: orderedCard(feed.card)
    readonly property var nodes: card?.nodes || []
    readonly property string focusID: feed.removing ? "sandbox" : feed.node?.id || ""
    readonly property int focusIndex: nodes.findIndex(node => node.id === focusID)
    readonly property int currentIndex: nodes.findIndex(node => node.id === card.current)
    readonly property bool models: panel.view?.showModels ?? true
    readonly property real gap: Skin.space.sm
    readonly property var widths: nodes.map(stage => stageWidth(stage))
    readonly property real minimum: widths.reduce((total, cell) => total + cell, 0)
    readonly property int foldWidth: Skin.sizes.pipelineMore
    readonly property var range: visibleRange()

    // При потере связи на экране остаётся последний снимок. Состояние
    // выполнения должны подтверждать и сводка, и граф той же попытки.
    readonly property bool live: feed.removing || feed.online && !feed.queue.error
        && !feed.graph.error && !feed.rechecking
        && !!feed.owner?.live && !feed.owner.terminal
        && !!card?.live && !card.stall && !card.terminal && !card.readOnly
    readonly property var preview: pane?.preview ? {
        from: pane.discussion.node,
        to: pane.destination.node,
        back: true,
        proposal: true
    } : null
    implicitHeight: strip.implicitHeight
    contentHeight: height
    contentWidth: strip.implicitWidth
    boundsBehavior: Flickable.StopAtBounds
    flickableDirection: Flickable.HorizontalFlick
    clip: true
    ScrollBar.horizontal: StripBar {}

    FontMetrics {
        id: measure
        font.family: Skin.text.family
        font.pixelSize: view.compact ? Skin.text.body : Skin.text.label
        font.weight: Skin.text.strong
    }

    FontMetrics {
        id: caption
        font.family: Skin.text.family
        font.pixelSize: Skin.text.caption
        font.weight: Skin.text.regular
    }

    // Длинному имени отдаём чуть больше места. Ширина не зависит от того,
    // показаны ли модели, поэтому при переключении этапы не смещаются.
    function stageWidth(stage) {
        const name = Math.ceil(measure.advanceWidth(stage.label)) + 2 * Skin.space.md
        const agent = panel.style.stageModel(stage)
        const icons = (agent?.boost ? 2 : 1) * (Skin.sizes.iconDetail + Skin.space.xs)
        const model = agent ? Math.ceil(caption.advanceWidth(agent.name)) + 2 * gap + icons : 0
        return Math.min(Skin.sizes.pipelineCell, Math.max(name, model, Skin.sizes.pipelinePitch))
    }

    // На телефоне ленту можно сдвигать пальцем. На широком экране оставляем
    // полностью видимые кнопки по обе стороны от текущего или выбранного шага.
    function visibleRange() {
        if (minimum <= width || width < Skin.limits.form || !nodes.length) {
            return {
                first: 0,
                end: nodes.length,
                extra: Math.max(0, width - minimum) / Math.max(1, nodes.length)
            }
        }

        const range = around(Math.max(0, currentIndex))
        return focusIndex >= 0 && (focusIndex < range.first || focusIndex >= range.end)
            ? around(focusIndex) : range
    }

    // Примеряем только столько этапов, сколько помещается даже при коротких
    // подписях. На каждом краю резервируем одну кнопку для всей скрытой группы.
    function around(center) {
        const limit = Math.min(nodes.length, Math.floor(width / Skin.sizes.pipelinePitch))
        for (let count = limit; count > 0; count--) {
            const first = Math.min(nodes.length - count, Math.max(0, center - Math.floor(count / 2)))
            const end = first + count
            const folds = Number(first > 0) + Number(end < nodes.length)
            const span = widths.slice(first, end).reduce((sum, cell) => sum + cell, folds * foldWidth)
            if (span <= width) {
                return {
                    first,
                    end,
                    extra: (width - span) / (count + folds)
                }
            }
        }

        return {
            first: 0,
            end: nodes.length,
            extra: 0
        }
    }

    // Отложенная раскладка может завершиться уже после перехода по Tab.
    // Сохраняем видимость кнопки под фокусом до ухода с ленты.
    function reveal() {
        const index = keyboardStep?.visualFocus ? keyboardStep.position : focusIndex
        if (range.first || range.end < nodes.length || contentWidth <= width) {
            contentX = 0
            return
        }
        if (index < 0 || index >= nodes.length || !width) {
            return
        }

        const x = widths.slice(0, index).reduce((sum, cell) => sum + cell, 0)
        const cell = widths[index]
        if (x < contentX || x + cell > contentX + width) {
            contentX = Math.max(0, Math.min(x - (width - cell) / 2, contentWidth - width))
        }
    }

    onFocusIDChanged: Qt.callLater(reveal)
    onWidthChanged: Qt.callLater(reveal)
    onContentWidthChanged: Qt.callLater(reveal)
    onMinimumChanged: Qt.callLater(reveal)
    Component.onCompleted: Qt.callLater(reveal)

    Row {
        id: strip
        anchors.verticalCenter: parent.verticalCenter

        Repeater {
            // Пока состав ленты тот же, меняем данные кнопок на месте.
            // Иначе каждое событие сбрасывает фокус и обводку активного этапа.
            model: SnapshotModel {
                rows: view.nodes
                keyFor: node => node.id
            }
            RunCheckpoint {
                id: checkpoint
                required property int index
                required property var rowData
                graph: view
                readonly property bool leftFold: index === 0 && view.range.first > 0
                readonly property bool rightFold: index === view.nodes.length - 1
                    && view.range.end < view.nodes.length
                readonly property bool currentHidden: view.currentIndex >= 0
                    && (leftFold && view.currentIndex < view.range.first
                        || rightFold && view.currentIndex >= view.range.end)

                visible: leftFold || rightFold || index >= view.range.first && index < view.range.end
                folded: leftFold ? view.range.first : rightFold ? view.nodes.length - view.range.end : 0
                stage: currentHidden ? view.nodes[view.currentIndex] : rowData
                position: index
                width: (folded ? view.foldWidth : view.widths[index] || 0) + view.range.extra
                onVisualFocusChanged: {
                    if (visualFocus) {
                        view.keyboardStep = checkpoint
                        view.reveal()
                    }
                }
                onClicked: {
                    if (folded && !active) {
                        view.panel.expand()
                    } else {
                        view.feed.choose(stage.id)
                    }
                }
            }
        }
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
