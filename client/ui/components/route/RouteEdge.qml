pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Shapes
import "../../components"
import "../../theme"

Item {
    id: wire

    required property var graph
    required property var link
    readonly property var edge: link.edge
    readonly property var a: link.start
    readonly property var b: link.end
    readonly property bool compact: graph.compact
    readonly property bool proposed: edge.proposal === true
    readonly property bool arc: link.track !== undefined
    readonly property color tone: edge.back ? Skin.colors.accent
        : b.status === "run" ? graph.style.live : a.status === "done"
        ? Skin.colors.ok : Skin.colors.muted
    readonly property real gap: graph.diameter / 2 + (compact ? Skin.space.micro : Skin.space.sm)
    readonly property real underLabel: graph.diameter + Skin.sizes.shortRow
    readonly property string caption: proposed ? graph.labels.pipeArbiter
        : edge.count ? graph.labels.pipeRework + " · " + edge.count
        : edge.back && ["reject", "✗ reject"].includes(edge.label) ? graph.labels.pipeRework
        : edge.label || ""
    readonly property var pathData: arc ? detour() : direct()
    width: graph.contentWidth
    height: graph.contentHeight

    // Вертикальная стрелка начинается под исполнителем. Подпись
    // прямого ребра должна помещаться между контурами двух этапов.
    function direct() {
        const dx = Math.sign(b.x - a.x)
        const dy = Math.sign(b.y - a.y)
        const x1 = a.x + dx * gap
        const x2 = b.x - dx * gap
        const y1 = a.y + dy * (dy > 0 ? underLabel : gap)
        const y2 = b.y - dy * (dy < 0 ? underLabel : gap)
        return {
            svg: ["M", x1, y1, "L", x2, y2].join(" "),
            x: x2,
            y: y2,
            angle: Math.atan2(dy, dx) * 180 / Math.PI,
            cx: (x1 + x2) / 2,
            cy: (y1 + y2) / 2,
            span: dx ? Math.abs(x2 - x1) - Skin.space.lg : graph.drawing.cell
        }
    }

    // Дуга может огибать ряд или идти между рядами. При обходе через
    // боковой отступ для подписи выбираем более длинный участок.
    function detour() {
        const radius = Skin.space.md
        const first = link.track
        const last = link.toTrack ?? first
        const from = Math.sign(first - a.y)
        const to = Math.sign(b.y - last)
        const shift = a.x === b.x && link.side === undefined ? Skin.space.xl : 0
        const x1 = a.x - shift
        const x2 = b.x + shift
        const y1 = a.y + from * (from > 0 ? underLabel : gap)
        const y2 = b.y - to * (to < 0 ? underLabel : gap)
        const mid = link.side
        const left = radius * Math.sign((mid ?? x2) - x1)
        const right = radius * Math.sign(x2 - (mid ?? x1))
        const path = ["M", x1, y1, "V", first - from * radius, "Q", x1, first, x1 + left, first]
        if (mid !== undefined) {
            const step = radius * Math.sign(last - first)
            path.push("H", mid - left, "Q", mid, first, mid, first + step,
                "V", last - step, "Q", mid, last, mid + right, last)
        }
        path.push("H", x2 - right, "Q", x2, last, x2, last + to * radius, "V", y2)

        const tail = mid !== undefined && Math.abs(mid - x1) < Math.abs(x2 - mid)
        const start = tail ? mid : x1
        const end = tail ? x2 : mid ?? x2
        return {
            svg: path.join(" "),
            x: x2,
            y: y2,
            angle: to * 90,
            cx: (start + end) / 2,
            cy: tail ? last : first,
            span: Math.max(graph.drawing.cell - Skin.space.md, Math.abs(end - start) - Skin.space.lg)
        }
    }

    Shape {
        anchors.fill: parent
        ShapePath {
            strokeColor: Qt.alpha(wire.tone, wire.proposed || wire.edge.count ? 0.9 : 0.62)
            strokeWidth: wire.compact ? Skin.sizes.border : Skin.sizes.stroke
            fillColor: "transparent"
            capStyle: ShapePath.RoundCap
            strokeStyle: wire.edge.back && !wire.edge.count ? ShapePath.DashLine : ShapePath.SolidLine
            dashPattern: [3, 3]
            PathSvg { path: wire.pathData.svg }
        }
    }
    Glyph {
        visible: !wire.compact
        size: Skin.sizes.iconSmall
        name: "right"
        x: wire.pathData.x - size / 2
        y: wire.pathData.y - size / 2
        rotation: wire.pathData.angle
        ink: wire.tone
        opacity: 0.85
    }
    Rectangle {
        visible: !wire.compact && !!wire.caption && (wire.arc || wire.graph.expanded)
            && wire.pathData.span >= Skin.sizes.icon
        x: Math.round(wire.pathData.cx - width / 2)
        y: Math.round(wire.pathData.cy - height / 2)
        width: Math.min(text.implicitWidth + Skin.space.xl, Math.max(0, wire.pathData.span))
        height: Skin.sizes.usageLine
        color: wire.graph.expanded ? Skin.colors.side : Skin.colors.base
        Caption {
            id: text
            anchors.centerIn: parent
            width: Math.max(0, parent.width - Skin.space.md)
            text: wire.caption
            horizontalAlignment: Text.AlignHCenter
            color: wire.tone
            font.pixelSize: Skin.text.caption
        }
    }
}
