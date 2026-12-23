pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Shapes
import "../theme"

Item {
    id: mark
    implicitWidth: Skin.sizes.machineIcon
    implicitHeight: implicitWidth

    component Layer: Shape {
        property alias ink: fill.fillColor
        property alias contour: vector.path

        preferredRendererType: Shape.CurveRenderer
        transformOrigin: Item.TopLeft
        ShapePath {
            id: fill
            strokeWidth: -1
            PathSvg {
                id: vector
            }
        }
    }

    // Сохраняем поля и пропорции мастера даже в прямоугольном слоте шапки.
    // Передняя плашка закрывает часть смещённой копии и оставляет видимым торец.
    Item {
        anchors.centerIn: parent
        anchors.alignWhenCentered: false
        width: MarkGeometry.size
        height: width
        scale: Math.min(mark.width, mark.height) / width

        Layer {
            x: MarkGeometry.offset.x
            y: MarkGeometry.offset.y
            contour: MarkGeometry.plate
            ink: Skin.colors.accent
        }
        Layer {
            contour: MarkGeometry.plate
            ink: MarkGeometry.faceColor
        }
        Layer {
            x: MarkGeometry.letterOrigin.x
            y: MarkGeometry.letterOrigin.y
            scale: MarkGeometry.letterScale
            contour: MarkGeometry.letter
            ink: MarkGeometry.letterColor
        }
    }
}
