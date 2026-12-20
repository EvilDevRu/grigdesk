pragma ComponentBehavior: Bound
import QtQuick
import "../state"
import "../theme"

Canvas {
    id: graph

    required property ResourceMonitor monitor
    required property string field
    required property color ink
    readonly property var points: monitor.history

    implicitHeight: Skin.sizes.avatarRow
    Accessible.ignored: true
    onVisibleChanged: requestPaint()
    onPointsChanged: requestPaint()
    onInkChanged: requestPaint()
    onWidthChanged: requestPaint()
    onHeightChanged: requestPaint()

    // Шкала всегда от нуля до ста процентов. Первая точка появляется справа,
    // до заполнения минуты пустая часть остаётся слева без вымышленных значений.
    onPaint: {
        const ctx = getContext("2d")
        ctx.reset()
        const pad = Skin.space.tiny
        const start = monitor.lastTime - monitor.minute
        const gradient = ctx.createLinearGradient(0, 0, 0, height)
        gradient.addColorStop(0, Qt.alpha(ink, 0.26))
        gradient.addColorStop(1, Qt.alpha(ink, 0.02))
        ctx.lineWidth = Skin.sizes.stroke
        ctx.strokeStyle = ink
        ctx.lineJoin = "round"
        ctx.lineCap = "round"

        let left = null
        for (let i = 0; i < points.length; ++i) {
            const point = points[i]
            const value = point[field]
            if (!Number.isFinite(value)) {
                continue
            }

            const x = pad + (point.at - start) / monitor.minute * (width - 2 * pad)
            const y = pad + (1 - value / 100) * (height - 2 * pad)
            if (left === null) {
                left = x
                ctx.beginPath()
                ctx.moveTo(x, y)
            } else {
                ctx.lineTo(x, y)
            }

            if (!Number.isFinite(points[i + 1]?.[field])) {
                ctx.stroke()
                ctx.lineTo(x, height)
                ctx.lineTo(left, height)
                ctx.closePath()
                ctx.fillStyle = gradient
                ctx.fill()
                left = null
            }
            if (i === points.length - 1) {
                ctx.beginPath()
                ctx.arc(x, y, pad - 0.5, 0, 2 * Math.PI)
                ctx.fillStyle = ink
                ctx.fill()
            }
        }
    }
}
