pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Shapes
import "../../theme"

Shape {
    id: ring
    required property var session
    property real thickness: Skin.sizes.emphasis
    readonly property color tone: session.compacting ? Skin.colors.accent
        : session.nearLimit ? Skin.colors.warn : Skin.colors.ok

    preferredRendererType: Shape.CurveRenderer
    implicitWidth: Skin.sizes.icon
    implicitHeight: implicitWidth

    // Даже при полном или неизвестном окне короткая дуга показывает работу.
    // После остановки всегда начинаем отсчёт заполненности с верхней точки.
    RotationAnimation on rotation {
        running: ring.visible && ring.session.compacting && Skin.motion.spin > 0
        duration: Skin.motion.spin
        from: 0
        to: 360
        loops: Animation.Infinite
        onStopped: ring.rotation = 0
    }

    component Arc: ShapePath {
        id: arc
        property real fraction: 1
        fillColor: "transparent"
        strokeWidth: ring.thickness
        capStyle: ShapePath.RoundCap
        PathAngleArc {
            centerX: ring.width / 2
            centerY: ring.height / 2
            radiusX: (ring.width - ring.thickness) / 2
            radiusY: radiusX
            startAngle: -90
            sweepAngle: 360 * arc.fraction
        }
    }

    Arc {
        strokeColor: Skin.colors.line
    }
    Arc {
        fraction: ring.session.compacting ? 0.3 : ring.session.usage
        strokeColor: fraction > 0 ? ring.tone : "transparent"
    }
}
