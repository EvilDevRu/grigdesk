import QtQuick
import "../../theme"

QtObject {
    id: layout

    required property var stages
    required property var edges
    required property bool expanded
    required property bool compact
    required property real viewport
    property bool tight: false

    readonly property real margin: compact ? Skin.space.md : Skin.space.sidebar
    readonly property real minimum: compact ? Skin.sizes.switchArea : Skin.sizes.pipelineStep
    readonly property real pitch: Skin.sizes.usageLine
    readonly property var drawing: arrange()

    // Две дуги делят полосу только при непересекающихся проекциях.
    // Общий начальный или конечный узел тоже занимает место на полосе.
    function reserve(band, x1, x2) {
        const lo = Math.min(x1, x2)
        const hi = Math.max(x1, x2)
        let lane = band.findIndex(items => items.every(item => item.hi < lo || item.lo > hi))
        if (lane < 0) {
            lane = band.length
            band.push([])
        }

        band[lane].push({
            lo,
            hi
        })
        return lane
    }

    // В пределах ряда дуга огибает этапы снаружи, между рядами
    // соединяем свободный низ верхней подписи с верхом нижнего узла.
    function route(link, bands, points, width) {
        const a = link.start
        const b = link.end
        const last = Math.max(a.row, b.row)
        const first = Math.min(a.row, b.row)
        if (first === last) {
            if (!link.edge.back && Math.abs(a.column - b.column) === 1) {
                return
            }
            const below = expanded && link.edge.layout === "arc_down"
            link.band = first + (below ? 1 : 0)
            link.lane = reserve(bands[link.band], a.x, b.x)
            return
        }

        // Свободная вертикаль остаётся прямой и через служебный ряд стенда.
        const blocked = points.some(p => p.x === a.x && p.row > first && p.row < last)
        if (!link.edge.back && a.x === b.x && !blocked) {
            return
        }
        link.band = a.row === first ? first + 1 : last
        if (last === first + 1) {
            link.lane = reserve(bands[link.band], a.x, b.x)
            return
        }

        // При пропуске целого ряда обходим промежуточные этапы по краю.
        link.side = a.x + b.x < width ? Skin.space.md : width - Skin.space.md
        link.exit = b.row === first ? first + 1 : last
        link.lane = reserve(bands[link.band], a.x, link.side)
        link.exitLane = reserve(bands[link.exit], b.x, link.side)
    }

    // У каждой горизонтальной полосы есть запас для подписи. Добавляем
    // высоту только там, где пересеклись несколько обратных переходов.
    function place(bands, all, links) {
        const rows = []
        const tracks = []
        let height = 0
        for (let i = 0; i < bands.length; i++) {
            const extra = Math.max(0, bands[i].length - 1) * pitch
            height += extra
            if (i === 0) {
                tracks.push(height + (tight ? Skin.space.xl : Skin.space.section))
            } else {
                tracks.push(rows[i - 1] + Skin.sizes.taskPhone + Skin.space.md)
            }
            if (i + 1 < bands.length) {
                rows.push(height + Skin.sizes.pipelineNode + (tight ? Skin.space.xl : Skin.space.gutter))
                height += tight ? Skin.sizes.pipelineFold : Skin.sizes.pipelineStrip
            } else if (bands[i].length) {
                const bottom = tracks[i] + extra + pitch / 2 + Skin.space.md
                height = Math.max(height + Skin.space.section, bottom)
            }
        }

        for (const point of all) {
            point.y = compact ? Skin.sizes.shortRow / 2 : rows[point.row]
        }
        for (const link of links) {
            if (link.band !== undefined) {
                link.track = tracks[link.band] + (link.band === 0 ? -1 : 1) * link.lane * pitch
            }
            if (link.exit !== undefined) {
                link.toTrack = tracks[link.exit] + link.exitLane * pitch
            }
        }
        return compact ? Skin.sizes.shortRow : height
    }

    // Одномерная лента сохраняет порядок этапов. При раскрытии сжимаем
    // пустые промежутки между координатами опубликованного маршрута.
    function arrange() {
        const xs = [...new Set(stages.map(item => item.point[0]))].sort((a, b) => a - b)
        const ys = [...new Set(stages.map(item => item.point[1]))].sort((a, b) => a - b)
        const columns = expanded ? xs.length : stages.length
        const pad = expanded ? 0 : margin
        const room = viewport - 2 * pad
        const fits = Math.max(1, Math.min(columns, Math.floor(room / minimum)))
        const cell = Math.max(minimum, room / fits)
        const width = Math.round(2 * pad + cell * columns)
        const all = stages.map((item, index) => {
            const column = expanded ? xs.indexOf(item.point[0]) : index
            return {
                id: item.id,
                column,
                row: expanded ? ys.indexOf(item.point[1]) : 0,
                x: Math.round(pad + (column + 0.5) * cell),
                status: item.status
            }
        })
        const points = new Map(all.map(item => [item.id, item]))
        const links = []
        const bands = Array.from({length: expanded ? ys.length + 1 : 2}, () => [])
        for (const edge of edges) {
            const start = points.get(edge.from)
            const end = points.get(edge.to)
            if (!start || !end || compact && (edge.back || Math.abs(start.column - end.column) !== 1)) {
                continue
            }

            const link = {
                start,
                end,
                edge
            }
            route(link, bands, all, width)
            links.push(link)
        }

        const height = place(bands, all, links)
        return {
            points,
            links,
            width,
            height,
            cell
        }
    }
}
