pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../../theme"

Flickable {
    id: diagram

    required property var panel
    required property var pane
    readonly property var feed: panel.feed
    readonly property var card: feed.card
    readonly property var nodes: arrange()
    readonly property var drawing: layout.drawing
    readonly property int diameter: compact ? Skin.sizes.pipelineDot : Skin.sizes.pipelineNode
    readonly property real insetY: Math.max(0, Math.round((height - drawing.height) / 2))
    readonly property string focusID: feed.node?.id || ""
    property bool compact: false
    property bool expanded: false
    signal picked()

    contentWidth: drawing.width
    contentHeight: Math.max(height, drawing.height)
    clip: true
    boundsBehavior: Flickable.StopAtBounds
    flickableDirection: compact ? Flickable.HorizontalFlick : Flickable.AutoFlickDirection
    ScrollBar.horizontal: StripBar {}
    ScrollBar.vertical: ScrollBar {}

    RouteLayout {
        id: layout
        viewport: diagram.expanded ? diagram.width : diagram.pane.width
        compact: diagram.compact
        expanded: diagram.expanded
        stages: diagram.nodes
        edges: diagram.connections()
    }

    // В проекции служебный ромб добавлен в конец словаря, а место
    // подготовки стенда определяет переход к первому пишущему узлу.
    function arrange() {
        const list = Array.from(card?.nodes || [])
        const link = card?.edges.find(item => item.from === "sandbox")
        const at = list.findIndex(item => item.id === "sandbox")
        if (link && at >= 0 && list.some(item => item.id === link.to)) {
            const item = list.splice(at, 1)[0]
            list.splice(list.findIndex(node => node.id === link.to), 0, item)
        }
        return list
    }

    // Пунктирная рекомендация существует только до выбора решения.
    // В полной схеме доступны и те переходы, которые ещё не случались.
    function connections() {
        const edges = Array.from(card?.edges || []).filter(edge => !edge.back || expanded || pane?.returns)
        if (pane?.preview && !compact) {
            edges.unshift({
                from: pane.discussion.node,
                to: pane.destination.node,
                back: true,
                proposal: true
            })
        }
        return edges
    }

    // После выбора показываем узел вместе с подписью. Повторный ответ
    // той же версии оставляет ручную прокрутку на выбранном месте.
    function reveal() {
        const point = drawing.points.get(focusID)
        if (!point) {
            return
        }

        const half = layout.minimum / 2
        if (point.x < contentX + half || point.x > contentX + width - half) {
            contentX = Math.max(0, Math.min(point.x - width / 2, contentWidth - width))
        }
        const y = insetY + point.y
        if (!compact && (y - diameter < contentY || y + Skin.sizes.taskRow > contentY + height)) {
            contentY = Math.max(0, Math.min(y - height / 2, contentHeight - height))
        }
    }

    onFocusIDChanged: Qt.callLater(reveal)
    onWidthChanged: Qt.callLater(reveal)
    onContentHeightChanged: Qt.callLater(reveal)
    Component.onCompleted: Qt.callLater(reveal)

    // Программная отрисовка Shape может выйти за clip родителя.
    // Ограничиваем слой видимой областью даже для очень длинного маршрута.
    Rectangle {
        color: diagram.expanded ? Skin.colors.side : Skin.colors.base
        x: diagram.contentX
        y: diagram.contentY
        width: diagram.width
        height: diagram.height
        layer.enabled: diagram.contentWidth > width || diagram.contentHeight > height

        Repeater {
            model: diagram.drawing.links
            RouteEdge {
                required property var modelData
                x: -diagram.contentX
                y: diagram.insetY - diagram.contentY
                graph: diagram
                link: modelData
            }
        }
    }
    Item {
        y: diagram.insetY
        width: diagram.contentWidth
        height: diagram.drawing.height
        Repeater {
            model: diagram.nodes
            StageButton {
                required property var modelData
                graph: diagram
                stage: modelData
                onClicked: {
                    diagram.feed.choose(stage.id)
                    diagram.picked()
                }
            }
        }
    }
}
