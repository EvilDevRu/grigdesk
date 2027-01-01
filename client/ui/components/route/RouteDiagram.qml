pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import ".."
import "../../theme"

Flickable {
    id: diagram

    required property var card
    required property var style
    required property string focusID
    required property string prefix
    readonly property var labels: style.labels
    readonly property var nodes: card?.nodes || []
    property bool plan: false
    property bool live: false
    property bool tight: false
    property bool returns: true
    property var preview: null
    readonly property var drawing: layout.drawing
    readonly property int diameter: compact ? Skin.sizes.pipelineDot : Skin.sizes.pipelineNode
    readonly property real insetY: Math.max(0, Math.round((height - drawing.height) / 2))
    property bool compact: false
    property bool expanded: false
    signal picked(string nodeId)

    contentWidth: drawing.width
    contentHeight: Math.max(height, drawing.height)
    clip: true
    boundsBehavior: Flickable.StopAtBounds
    flickableDirection: compact ? Flickable.HorizontalFlick : Flickable.AutoFlickDirection
    ScrollBar.horizontal: StripBar {}
    ScrollBar.vertical: ScrollBar {}

    RouteLayout {
        id: layout
        viewport: diagram.width
        tight: diagram.tight
        compact: diagram.compact
        expanded: diagram.expanded
        stages: diagram.nodes
        edges: diagram.connections()
    }

    // Исходы берём только из документа. Арбитр добавляет временную дугу
    // при выборе предложения, она не меняет список связей модели.
    function connections() {
        const edges = Array.from(card?.edges || []).filter(edge => !edge.back || returns)
        if (preview && !compact) {
            edges.unshift(preview)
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
    onHeightChanged: Qt.callLater(reveal)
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
            model: SnapshotModel {
                rows: diagram.nodes
                keyFor: node => node.id
            }
            StageButton {
                required property var rowData
                graph: diagram
                stage: rowData
                onClicked: diagram.picked(stage.id)
            }
        }
    }
}
