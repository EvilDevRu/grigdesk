pragma ComponentBehavior: Bound
import QtQuick
import "../theme"

Canvas {
    id: waveform
    required property var levels
    required property real progress
    required property color ink
    required property bool active
    readonly property color rest: Qt.alpha(ink, active ? 0.41 : 0.65)
    signal seek(real fraction)

    onLevelsChanged: requestPaint()
    onProgressChanged: requestPaint()
    onRestChanged: requestPaint()
    onInkChanged: requestPaint()
    onWidthChanged: requestPaint()
    onHeightChanged: requestPaint()

    // На узкой поверхности группируем соседние отсчёты, сохраняя пики.
    // Высота соответствует данным WAV, цвет отделяет прослушанную часть.
    onPaint: {
        const ctx = getContext("2d")
        ctx.clearRect(0, 0, width, height)
        const count = Math.min(levels.length, Math.floor(width / 3))
        if (!count) {
            return
        }
        const step = width / count
        const middle = Math.floor(height / 2)
        const bar = Math.max(1, Math.floor(step * 0.62))
        for (let i = 0; i < count; ++i) {
            const start = Math.floor(i * levels.length / count)
            const end = Math.floor((i + 1) * levels.length / count)
            let peak = 0
            for (let j = start; j < end; ++j) {
                peak = Math.max(peak, levels[j])
            }
            const half = Math.max(1, Math.round(peak * middle / 100))
            ctx.fillStyle = i / count < progress || (active && !progress) ? ink : rest
            ctx.fillRect(Math.floor(i * step), middle - half, bar, half * 2)
        }
        if (progress > 0 && progress < 1) {
            ctx.fillStyle = ink
            ctx.fillRect(Math.floor(progress * width), 0, Skin.sizes.emphasis, height)
        }
    }

    TapHandler {
        onTapped: point => waveform.seek(Math.max(0, Math.min(1, point.position.x / waveform.width)))
    }
    HoverHandler { cursorShape: Qt.PointingHandCursor }
}
