import QtQuick
import QtQuick.Shapes
import "../../theme"

// Контур наследует поворот рамки. Один штрих проходит по её границе,
// сохраняя на месте углы ромба, значок и подпись этапа.
Shape {
    id: outline

    required property color ink
    required property real radius
    required property real inset
    required property real stroke

    readonly property real side: width - 2 * inset
    readonly property real corner: Math.max(0, radius - inset)
    // В dashPattern длины заданы в толщинах линии. Четверть периметра
    // состоит из прямого участка и четверти окружности скругления.
    readonly property real quarter: (side - 2 * corner + Math.PI * corner / 2) / stroke
    property real phase: 0

    preferredRendererType: Shape.CurveRenderer

    NumberAnimation on phase {
        running: outline.visible && Skin.motion.spin > 0
        loops: Animation.Infinite
        from: 0
        to: 1
        duration: Skin.motion.spin
    }

    ShapePath {
        fillColor: "transparent"
        strokeColor: outline.ink
        strokeWidth: outline.stroke
        capStyle: ShapePath.RoundCap
        joinStyle: ShapePath.RoundJoin
        strokeStyle: ShapePath.DashLine
        dashPattern: [outline.quarter, 3 * outline.quarter]
        dashOffset: -4 * outline.quarter * outline.phase

        PathRectangle {
            x: outline.inset
            y: outline.inset
            width: outline.side
            height: outline.side
            radius: outline.corner
        }
    }
}
