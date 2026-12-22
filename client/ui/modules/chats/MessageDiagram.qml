pragma ComponentBehavior: Bound
import QtQuick
import "../../components"
import "../../theme"

Item {
    id: diagram
    required property var nodes
    required property bool vertical
    readonly property int gap: Skin.space.section
    readonly property bool stacked: vertical || width < nodes.length * (Skin.sizes.chatNode + gap)
    readonly property real nodeWidth: stacked ? width - 2 * Skin.space.xl
        : (width - 2 * Skin.space.xl - gap * (nodes.length - 1)) / Math.max(1, nodes.length)

    objectName: "messageDiagram"
    implicitHeight: graph.implicitHeight + 2 * Skin.space.xl

    Grid {
        id: graph
        x: Skin.space.xl
        y: Skin.space.xl
        columns: diagram.stacked ? 1 : Math.max(1, diagram.nodes.length)
        verticalItemAlignment: Grid.AlignVCenter
        Repeater {
            model: diagram.nodes
            delegate: Item {
                id: step
                required property int index
                required property string modelData
                readonly property bool next: index + 1 < diagram.nodes.length
                width: box.width + (!diagram.stacked && next ? diagram.gap : 0)
                height: box.height + (diagram.stacked && next ? diagram.gap : 0)
                Rectangle {
                    id: box
                    width: Math.max(0, diagram.nodeWidth)
                    height: title.implicitHeight + 2 * Skin.space.row
                    radius: Skin.radius.md
                    color: Skin.colors.active
                    border.color: Skin.colors.editorLine
                    Caption {
                        id: title
                        anchors.centerIn: parent
                        width: Math.max(0, parent.width - 2 * Skin.space.md)
                        font.weight: Skin.text.medium
                        text: step.modelData
                        wrapMode: Text.Wrap
                        elide: Text.ElideNone
                        horizontalAlignment: Text.AlignHCenter
                    }
                }
                Glyph {
                    visible: step.next
                    x: diagram.stacked ? (box.width - width) / 2 : box.width + (diagram.gap - width) / 2
                    y: diagram.stacked ? box.height + (diagram.gap - height) / 2 : (box.height - height) / 2
                    name: diagram.stacked ? "down" : "right"
                    size: Skin.sizes.iconSmall
                    ink: Skin.colors.muted
                }
            }
        }
    }
}
