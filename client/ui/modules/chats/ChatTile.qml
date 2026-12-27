pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Shapes
import "../../components"
import "../../theme"

/**
 * Знак строки списка чатов: аватар проекта, бейдж исполнителя в правом нижнем
 * углу и кольцо работы вокруг бейджа. Плитка занимает место одного аватара при любом
 * состоянии: кольцо и бейдж выходят за край в отступ строки, поэтому появление кольца
 * не меняет высоту строки и положение соседних подписей.
 */
Item {
    id: tile
    required property int index
    required property string project
    required property string title
    property string icon: ""
    required property string provider
    property string providerColor: ""
    property bool running: false
    property bool waiting: false
    // Непрозрачный цвет строки под плиткой: выбор, наведение или фон боковой панели.
    property color backdrop: Skin.colors.side
    // Цвет знака исполнителя остаётся под рукой для подписи модели в той же строке.
    readonly property alias ink: mark.ink

    readonly property int side: Skin.sizes.avatarRow
    readonly property int badge: Skin.sizes.agentBadge
    readonly property int ring: Skin.sizes.agentBadgeRing
    // Кольцо выступает за край аватара как индикатор статуса, бейдж — на половину меньше.
    readonly property int overhang: Skin.space.sm

    implicitWidth: side
    implicitHeight: side

    Avatar {
        objectName: "chatAvatar-" + tile.index
        size: tile.side
        project: tile.project
        title: tile.title
        icon: tile.icon
    }

    Rectangle {
        id: badge
        objectName: "chatBadge-" + tile.index
        x: tile.side + tile.overhang - tile.ring + (tile.ring - tile.badge) / 2
        y: x
        width: tile.badge
        height: width
        radius: width / 2
        color: tile.backdrop

        ProviderIcon {
            id: mark
            objectName: "chatProvider-" + tile.index
            anchors.centerIn: parent
            size: Skin.sizes.agentBadgeIcon
            provider: tile.provider
            providerColor: tile.providerColor
        }
    }

    Shape {
        id: ring
        objectName: "chatRing-" + tile.index
        // Запрос может прийти до обновления списка работающих чатов.
        visible: tile.running || tile.waiting
        x: tile.side + tile.overhang - width
        y: x
        width: tile.ring
        height: width
        preferredRendererType: Shape.CurveRenderer

        // Вращается только дуга: аватар и бейдж остаются на месте.
        RotationAnimation on rotation {
            running: ring.visible && Skin.motion.spin > 0
            loops: Animation.Infinite
            from: 0
            to: 360
            duration: Skin.motion.spin
        }

        // Пульс меняет только яркость дуги. У скрытой строки и при отключении
        // движения сбрасываем яркость, чтобы следующий показ начинался с полной.
        SequentialAnimation on opacity {
            running: ring.visible && Skin.motion.speed > 0
            loops: Animation.Infinite
            onStopped: ring.opacity = 1
            NumberAnimation {
                from: 1
                to: Skin.colors.light ? 0.62 : 0.45
                duration: Skin.motion.pulse
                easing.type: Easing.InOutSine
            }
            NumberAnimation {
                to: 1
                duration: Skin.motion.pulse
                easing.type: Easing.InOutSine
            }
        }

        ShapePath {
            id: arc
            strokeWidth: Skin.sizes.stroke
            strokeColor: tile.waiting ? Skin.colors.pending : Skin.colors.accent
            fillColor: "transparent"
            capStyle: ShapePath.RoundCap

            PathAngleArc {
                centerX: ring.width / 2
                centerY: ring.height / 2
                radiusX: (ring.width - arc.strokeWidth) / 2
                radiusY: radiusX
                startAngle: -90
                sweepAngle: 270
                moveToStart: true
            }
        }
    }
}
