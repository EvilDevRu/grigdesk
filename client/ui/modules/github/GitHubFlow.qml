pragma ComponentBehavior: Bound
import QtQuick
import "../../components"
import "../../theme"

// Схема показывает путь от репозитория к очереди. У выключенного
// приёма соединение с очередью пунктирное, обе подписи остаются в шапке.
Item {
    id: art

    required property bool receiving
    readonly property color accent: Skin.colors.accent
    readonly property color destination: receiving ? Skin.colors.ok : Skin.colors.muted
    readonly property color surface: Skin.colors.panel

    objectName: "github-flow"
    Accessible.ignored: true

    Canvas {
        id: graph
        anchors.fill: parent

        // Нормализованные координаты сохраняют общие точки всех трёх
        // веток при смене ширины страницы и масштаба интерфейса.
        function path(ctx, level, ink) {
            ctx.beginPath()
            ctx.moveTo(98, 90)
            ctx.bezierCurveTo(134, 90, 126, level, 162, level)
            ctx.lineTo(198, level)
            ctx.bezierCurveTo(232, level, 223, 90, 256, 90)
            ctx.strokeStyle = ink
            ctx.stroke()
        }

        // Для узлов внутри ветки закрашиваем центр цветом поверхности.
        // В этом месте линия не должна просвечивать через полый круг.
        function node(ctx, x, y, ink) {
            ctx.beginPath()
            ctx.arc(x, y, 4.5, 0, Math.PI * 2)
            ctx.fillStyle = art.surface
            ctx.fill()
            ctx.strokeStyle = ink
            ctx.stroke()
        }

        onPaint: {
            const ctx = getContext("2d")

            ctx.reset()
            ctx.scale(width / 360, height / 180)
            ctx.lineWidth = 2
            ctx.lineCap = "round"

            const glow = ctx.createRadialGradient(174, 90, 4, 174, 90, 158)

            glow.addColorStop(0, Qt.alpha(art.accent, 0.1))
            glow.addColorStop(1, Qt.alpha(art.accent, 0))
            ctx.fillStyle = glow
            ctx.fillRect(0, 0, 360, 180)

            for (let x = 10; x < 355; x += 16) {
                for (let y = 10; y < 180; y += 16) {
                    const edge = Math.min(x, 360 - x, y, 180 - y, 48) / 48

                    ctx.fillStyle = Qt.alpha(art.accent, 0.24 * edge)
                    ctx.fillRect(x, y, 1.5, 1.5)
                }
            }

            const color = ctx.createLinearGradient(98, 90, 258, 90)

            color.addColorStop(0, art.accent)
            color.addColorStop(1, art.destination)
            path(ctx, 48, Qt.alpha(art.accent, 0.65))
            path(ctx, 132, Qt.alpha(art.destination, 0.65))

            if (!art.receiving) {
                ctx.setLineDash([5, 6])
            }
            ctx.beginPath()
            ctx.moveTo(80, 90)
            ctx.lineTo(280, 90)
            ctx.strokeStyle = color
            ctx.stroke()
            ctx.setLineDash([])

            node(ctx, 164, 48, art.accent)
            node(ctx, 208, 90, art.destination)
            node(ctx, 188, 132, art.destination)
        }
        onVisibleChanged: requestPaint()
        onWidthChanged: requestPaint()
        onHeightChanged: requestPaint()
    }

    component Endpoint: Rectangle {
        id: tile

        required property string symbol
        required property color ink
        required property real position

        width: Math.round(art.width / 5.6)
        height: width
        x: Math.round(art.width * position - width / 2)
        anchors.verticalCenter: parent.verticalCenter
        radius: Skin.radius.xl
        color: Qt.tint(art.surface, Qt.alpha(ink, 0.08))
        border.color: Qt.alpha(ink, 0.5)
        border.width: Skin.sizes.border

        Glyph {
            anchors.centerIn: parent
            name: tile.symbol
            ink: tile.ink
            size: Math.round(tile.width * 0.58)
        }
    }

    Endpoint {
        symbol: "github"
        position: 0.19
        ink: art.accent
    }

    Endpoint {
        symbol: "inbox"
        position: 0.79
        ink: art.destination
        Rectangle {
            visible: art.receiving
            anchors.right: parent.right
            anchors.bottom: parent.bottom
            anchors.margins: -Skin.space.sm
            width: Skin.sizes.iconAction
            height: width
            radius: width / 2
            color: art.destination
            border.width: Skin.sizes.emphasis
            border.color: art.surface
            Glyph {
                anchors.centerIn: parent
                name: "check"
                size: Skin.sizes.iconDetail
                strokeWidth: Skin.sizes.strongStroke
                ink: art.surface
            }
        }
    }

    onAccentChanged: graph.requestPaint()
    onDestinationChanged: graph.requestPaint()
    onSurfaceChanged: graph.requestPaint()
}
