import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Item {
    id: graph
    required property var detail
    required property bool memory
    readonly property var stats: detail.pane.stats
    readonly property var fmt: detail.fmt
    readonly property string containerId: detail.entry.id
    readonly property var current: stats.latest[containerId]
    readonly property color ink: memory ? Skin.colors.ok : Skin.colors.accent
    readonly property color highlight: Skin.colors.pending
    readonly property bool slim: detail.slim
    readonly property double end: stats.samples[stats.samples.length - 1]?.at || 0
    readonly property double start: end - stats.windowMs
    readonly property double markTime: detail.marker?.at || 0
    readonly property real fraction: markTime ? (markTime - start) / stats.windowMs : 0
    readonly property var points: stats.samples.map(record => ({
        at: record.at,
        value: memory ? record.items[containerId]?.memoryUsed : record.items[containerId]?.cpuPercent
    }))

    objectName: memory ? "docker-memory" : "docker-cpu"

    function value(point) {
        if (!point) {
            return "—"
        }
        return memory ? fmt.bytes(point.memoryUsed) : fmt.number(point.cpuPercent) + " %"
    }

    RowLayout {
        id: headline
        anchors.left: parent.left
        anchors.top: parent.top
        spacing: Skin.space.sm
        Glyph {
            visible: !graph.slim
            name: graph.memory ? "memory" : "cpu"
            size: Skin.sizes.iconButton
            ink: graph.ink
        }
        Caption {
            text: graph.memory ? graph.detail.labels.resourceMemory : graph.detail.labels.resourceCPU
            color: Skin.colors.soft
            font.pixelSize: graph.slim ? Skin.text.caption : Skin.text.body
            font.weight: Skin.text.medium
        }
    }
    Caption {
        anchors.top: graph.slim ? headline.bottom : parent.top
        anchors.topMargin: graph.slim ? 0 : -Skin.space.xs
        anchors.left: graph.slim ? parent.left : undefined
        anchors.right: graph.slim ? undefined : parent.right
        text: graph.value(graph.current)
        font.pixelSize: graph.slim ? Skin.text.title : Skin.text.dialogTitle
        font.weight: Skin.text.strong
        font.features: ({"tnum": 1})
    }

    onPointsChanged: plot.requestPaint()
    onMarkTimeChanged: plot.requestPaint()
    onInkChanged: plot.requestPaint()
    onHighlightChanged: plot.requestPaint()
    onVisibleChanged: plot.requestPaint()

    Canvas {
        id: plot
        anchors.fill: parent
        anchors.topMargin: graph.slim ? Skin.sizes.dockerChartSmallTop : Skin.sizes.dockerChartTop
        anchors.bottomMargin: graph.slim ? Skin.space.micro : Skin.space.xxl
        antialiasing: true

        onWidthChanged: requestPaint()
        onHeightChanged: requestPaint()

        // Каждая непрерывная серия имеет своё заполнение. Отсутствие среза
        // или пауза дольше двух периодов не создаёт соединяющего отрезка.
        function segment(ctx, line, gradient) {
            if (!line.length) {
                return
            }
            const first = line[0]
            const last = line[line.length - 1]
            ctx.strokeStyle = graph.ink
            ctx.lineWidth = Skin.sizes.emphasis
            ctx.lineCap = "round"
            ctx.lineJoin = "round"
            ctx.beginPath()
            ctx.moveTo(first.x, first.y)
            for (let i = 1; i < line.length; i++) {
                const prev = line[i - 1]
                const next = line[i]
                const half = (next.x - prev.x) * 0.32
                ctx.bezierCurveTo(prev.x + half, prev.y, next.x - half, next.y, next.x, next.y)
            }
            ctx.stroke()
            ctx.lineTo(last.x, height)
            ctx.lineTo(first.x, height)
            ctx.closePath()
            ctx.fillStyle = gradient
            ctx.fill()
            ctx.beginPath()
            ctx.arc(last.x, last.y, graph.slim ? 2.4 : 3.2, 0, Math.PI * 2)
            ctx.fillStyle = graph.ink
            ctx.fill()
        }

        // Координаты обеих кривых и маркера используют общее окно времени.
        // В начале наблюдения незаписанная часть графика остаётся пустой.
        onPaint: {
            const ctx = getContext("2d")
            ctx.reset()
            const pad = Skin.space.xs
            const w = width - 2 * pad
            const h = height - 2 * pad
            if (w < 1 || h < 1) {
                return
            }
            ctx.strokeStyle = Qt.alpha(Skin.colors.muted, 0.16)
            ctx.lineWidth = Skin.sizes.border
            for (let k = 0; k < 3; k++) {
                const py = Math.floor(pad + (k / 2) * h) + 0.5
                ctx.beginPath()
                ctx.moveTo(0, py)
                ctx.lineTo(width, py)
                ctx.stroke()
            }
            const values = graph.points.map(p => p.value).filter(Number.isFinite)
            if (!values.length) {
                return
            }
            const high = Math.max(1, Math.max(...values) * 1.16)
            const low = graph.memory ? Math.min(...values) * 0.78 : 0
            const gradient = ctx.createLinearGradient(0, 0, 0, height)
            gradient.addColorStop(0, Qt.alpha(graph.ink, 0.32))
            gradient.addColorStop(0.65, Qt.alpha(graph.ink, 0.11))
            gradient.addColorStop(1, Qt.alpha(graph.ink, 0.015))
            let line = []
            let mark = null
            let last = 0
            for (const point of graph.points) {
                if (!Number.isFinite(point.value) || point.at - last > graph.stats.intervalMs * 2) {
                    segment(ctx, line, gradient)
                    line = []
                }
                if (Number.isFinite(point.value)) {
                    const xy = {
                        x: pad + w * (point.at - graph.start) / graph.stats.windowMs,
                        y: pad + h * (high - point.value) / (high - low)
                    }
                    line.push(xy)
                    if (point.at === graph.markTime) {
                        mark = xy
                    }
                }
                last = point.at
            }
            segment(ctx, line, gradient)
            if (mark) {
                ctx.beginPath()
                ctx.lineWidth = Skin.sizes.border
                ctx.strokeStyle = Qt.alpha(graph.highlight, 0.85)
                for (let y = pad; y < height; y += 5) {
                    ctx.moveTo(mark.x, y)
                    ctx.lineTo(mark.x, y + 2.5)
                }
                ctx.stroke()
                ctx.beginPath()
                ctx.arc(mark.x, mark.y, graph.slim ? 3 : 4, 0, 2 * Math.PI)
                ctx.fillStyle = graph.highlight
                ctx.fill()
                ctx.strokeStyle = Skin.colors.base
                ctx.stroke()
            }
        }
    }
    Rectangle {
        visible: !graph.slim && !!graph.detail.marked
        x: Math.min(graph.width - width, Math.round(graph.width * graph.fraction + Skin.space.md))
        y: plot.y - Skin.space.tiny
        height: Skin.sizes.taskBadge
        width: label.implicitWidth + Skin.space.md
        color: Skin.colors.panel
        radius: Skin.radius.sm
        Caption {
            id: label
            anchors.centerIn: parent
            text: graph.value(graph.detail.marked)
            font.pixelSize: Skin.text.meta
            color: graph.highlight
            font.weight: Skin.text.strong
        }
    }
    Caption {
        visible: !graph.slim && !!graph.end && (!graph.detail.marker || graph.fraction > 0.25)
        anchors.bottom: parent.bottom
        text: graph.fmt.clock(graph.start)
        font.pixelSize: Skin.text.meta
        color: Skin.colors.muted
    }
    Caption {
        visible: !graph.slim && !!graph.detail.marker
        x: Math.max(0, Math.min(graph.width - width, Math.round(graph.width * graph.fraction - width / 2)))
        anchors.bottom: parent.bottom
        text: graph.fmt.clock(graph.detail.marker?.at)
        font.pixelSize: Skin.text.meta
        font.weight: Skin.text.strong
        color: graph.highlight
    }
    Caption {
        visible: !graph.slim && !!graph.end && (!graph.detail.marker || graph.fraction < 0.75)
        anchors.right: parent.right
        anchors.bottom: parent.bottom
        text: graph.fmt.clock(graph.end)
        font.pixelSize: Skin.text.meta
        color: Skin.colors.muted
    }
}
