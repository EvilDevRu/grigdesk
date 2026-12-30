pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: grid
    required property var result
    required property var labels
    property bool review: false
    property var fields: []
    property var tabs: null
    readonly property bool asText: !!tabs?.asText
    readonly property real indexWidth: review ? 0 : Skin.sizes.shortRow
    readonly property int firstRow: tabs?.canPage ? tabs.offset : 0
    property string needle: ""
    readonly property int sortBy: tabs?.sortBy ?? -1
    readonly property bool ascending: tabs?.ascending ?? true
    readonly property var names: result?.fields || []
    readonly property int cellWidth: {
        const fit = Math.floor((width - indexWidth) / Math.max(1, names.length))
        return fit >= Skin.sizes.field * 2.5 ? fit : Skin.sizes.narrowField
    }
    readonly property int rowHeight: review ? Skin.sizes.field : Skin.sizes.button
    readonly property var source: result?.rows || []
    readonly property var indices: rowsOf(source, needle, sortBy, ascending)
    readonly property var visibleRows: indices.map(i => source[i])
    readonly property var formatted: asText ? textTable() : null
    signal picked(var record)
    spacing: Skin.space.xs

    onResultChanged: {
        fields = []
        viewport.contentX = 0
        rows.contentY = 0
    }

    Connections {
        target: grid.tabs
        function onCapturePosition() {
            grid.rememberScroll()
        }
        function onRestored() {
            Qt.callLater(grid.restoreScroll)
        }
    }
    Component.onCompleted: Qt.callLater(restoreScroll)

    // Сохраняем и перетаскивание полосы, при котором Flickable.moving
    // не меняется. Сетка и текст используют разные размеры шрифта и строк.
    function rememberScroll() {
        if (!tabs || !visible || !result || tabs.switching) {
            return
        }
        if (asText) {
            tabs.textX = textView.contentItem.contentX
            tabs.textY = textView.contentItem.contentY
        } else {
            tabs.scrollX = viewport.contentX
            tabs.scrollY = rows.contentY
        }
    }

    onAsTextChanged: Qt.callLater(restoreScroll)

    // Модель ListView раскладывается после смены данных. Позиция зависит
    // от размеров уже восстановленной таблицы и её текущей выборки.
    function restoreScroll() {
        if (tabs && result && asText) {
            const area = textView.contentItem
            area.contentX = Math.max(0, Math.min(tabs.textX, area.contentWidth - area.width))
            area.contentY = Math.max(0, Math.min(tabs.textY, area.contentHeight - area.height))
        } else if (tabs && result) {
            rows.forceLayout()
            rows.contentY = Math.max(0, Math.min(tabs.scrollY, rows.contentHeight - rows.height))
            viewport.contentX = Math.max(0, Math.min(tabs.scrollX, viewport.contentWidth - viewport.width))
        }
    }

    // Кавычки и переносы строк сохраняются в CSV. Даже строка с формулой
    // из недоверенной БД при вставке не становится формулой таблицы.
    function csv() {
        const escape = value => {
            const source = String(value ?? "")
            const safe = /^\s*[=+@-]/.test(source) && !/^-?\d+(\.\d+)?$/.test(source)
                ? "'" + source : source
            return '"' + safe.replace(/"/g, '""') + '"'
        }
        const lines = visibleRows.map(row => names.map((_, n) => escape(row[n])).join(","))
        return [names.map(escape).join(",")].concat(lines).join("\r\n")
    }

    /**
     * В текстовом режиме ширина зависит от данных, а длинные значения
     * сохраняются целиком. Ограничиваем объём пробелов в широких выборках.
     */
    function textTable() {
        const clean = value => String(value ?? "NULL").replace(/\r/g, "\\r").replace(/\n/g, "\\n")
        const cap = Math.max(1, Math.min(60, Math.floor(2000 / Math.max(1, names.length))))
        const widths = names.map(name => Math.min(name.length, cap))
        for (const row of visibleRows) {
            for (let n = 0; n < row.length; ++n) {
                widths[n] = Math.max(widths[n], Math.min(clean(row[n]).length, cap))
            }
        }
        const split = row => names.map((_, n) => clean(row[n]).padEnd(widths[n]))
        const rule = widths.map(size => "-".repeat(size)).join("-+-")
        const lines = [split(names).join(" | "), rule]
        const starts = []
        let offset = lines[0].length + rule.length + 2
        for (const row of visibleRows) {
            const cells = split(row)
            starts.push(cells.map(cell => {
                const start = offset
                offset += cell.length + 3
                return start
            }))
            offset -= 2
            lines.push(cells.join(" | "))
        }
        return {
            text: lines.join("\n"),
            starts: starts
        }
    }

    /**
     * Внутри самих значений тоже встречается вертикальная черта.
     * Выбираем ячейку по позиции исходной колонки без разбора строки.
     */
    function chooseText(position) {
        const starts = formatted?.starts || []
        for (let i = starts.length - 1; i >= 0; --i) {
            if (starts[i][0] <= position) {
                let col = starts[i].length - 1
                while (col > 0 && starts[i][col] > position) {
                    --col
                }
                choose(i, col)
                break
            }
        }
    }

    function choose(row, column) {
        const cells = visibleRows[row]
        if (cells && names.length) {
            picked({
                index: indices[row],
                number: firstRow + row + 1,
                column: Math.min(names.length - 1, Math.max(0, column)),
                cells: cells
            })
        }
    }

    /**
     * Сравниваем десятичные значения по знаку и разрядам. При приведении
     * bigint и decimal к Number соседние значения могли стать одинаковыми.
     */
    function decimal(value) {
        const match = /^([+-]?)([0-9]+)(?:\.([0-9]+))?$/.exec(value)
        if (!match) {
            return null
        }
        const whole = match[2].replace(/^0+/, "") || "0"
        const fraction = (match[3] || "").replace(/0+$/, "")
        return {
            negative: match[1] === "-" && (whole !== "0" || !!fraction),
            whole: whole,
            fraction: fraction
        }
    }

    // Числа и строки идут отдельными группами, иначе для смешанного
    // столбца возможен разный порядок одних и тех же пар после сортировки.
    function compareCells(a, b) {
        if (a.text == null || b.text == null) {
            return Number(b.text == null) - Number(a.text == null)
        }
        const x = a.number
        const y = b.number
        if (!x || !y) {
            return x ? -1 : y ? 1 : a.text.localeCompare(b.text)
        }
        if (x.negative !== y.negative) {
            return x.negative ? -1 : 1
        }
        const cmp = (l, r) => l === r ? 0 : l < r ? -1 : 1
        const order = x.whole.length - y.whole.length
            || cmp(x.whole, y.whole) || cmp(x.fraction, y.fraction)
        return x.negative ? -order : order
    }

    /**
     * Поиск и сортировка относятся только к показанным строкам.
     * Порядок настоящего ответа и набора для проверки остаётся неизменным.
     */
    function rowsOf(source, query, column, asc) {
        const part = query.trim().toLowerCase()
        const rows = []
        for (let n = 0; n < source.length; ++n) {
            if (!part || source[n].join(" ").toLowerCase().includes(part)) {
                rows.push(n)
            }
        }
        if (column < 0 || review) {
            return rows
        }
        const sign = asc ? 1 : -1
        const keys = rows.map(index => {
            const value = source[index][column]
            const text = value == null ? null : String(value)
            return {
                index: index,
                text: text,
                number: text == null ? null : decimal(text)
            }
        })
        keys.sort((a, b) => sign * compareCells(a, b) || a.index - b.index)
        return keys.map(key => key.index)
    }

    /**
     * В режиме проверки отмечаются только поля верхнего уровня. Массив или
     * вложенный объект передаются целиком, поэтому доступны для раскрытия.
     */
    function toggle(index, name) {
        if (review) {
            fields = fields.includes(name) ? fields.filter(key => key !== name) : fields.concat([name])
        } else if (tabs) {
            tabs.cell = null
            tabs.scrollY = 0
            tabs.textY = 0
            tabs.ascending = sortBy !== index || !ascending
            tabs.sortBy = index
        }
    }

    ScrollView {
        id: textView
        objectName: "db-text-scroll"
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumWidth: 0
        visible: grid.asText
        clip: true
        TextArea {
            id: plain
            objectName: "db-text-result"
            readOnly: true
            selectByMouse: true
            font.family: Skin.text.mono
            font.pixelSize: Skin.text.body
            textFormat: TextEdit.PlainText
            color: Skin.colors.soft
            text: grid.formatted?.text || ""
            TapHandler {
                onTapped: point => {
                    const pos = plain.positionAt(point.position.x, point.position.y)
                    grid.chooseText(pos)
                }
            }
            background: FieldSurface {}
        }
    }
    Flickable {
        id: viewport
        visible: !grid.asText
        onContentXChanged: {
            if (grid.tabs && !grid.tabs.switching && moving) {
                grid.tabs.scrollX = contentX
            }
        }
        clip: true
        Layout.fillWidth: true
        Layout.fillHeight: true
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.HorizontalFlick
        contentWidth: Math.max(width, grid.indexWidth + grid.names.length * grid.cellWidth)
        contentHeight: height
        ScrollBar.horizontal: ScrollBar {
            policy: viewport.contentWidth > viewport.width ? ScrollBar.AlwaysOn : ScrollBar.AlwaysOff
        }

        Row {
            id: header
            Caption {
                visible: !grid.review
                width: grid.indexWidth
                height: grid.rowHeight
                horizontalAlignment: Text.AlignHCenter
                text: "#"
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
            }
            Repeater {
                model: grid.names
                delegate: DeskButton {
                    id: column
                    required property string modelData
                    required property int index
                    objectName: "db-column-" + index
                    width: grid.cellWidth
                    height: grid.rowHeight
                    iconSize: Skin.sizes.iconDetail
                    leftPadding: Skin.space.sm
                    rightPadding: Skin.space.xs
                    selected: grid.review ? grid.fields.includes(modelData) : grid.sortBy === index
                    symbol: selected ? grid.review ? "check" : grid.ascending ? "up" : "down" : ""
                    text: modelData || "∅"
                    description: modelData + (grid.review ? " · " + grid.labels.dbFieldHint : " · ↕")
                    alignLeft: true
                    font.pixelSize: Skin.text.caption
                    cornerRadius: 0
                    onClicked: grid.toggle(index, modelData)
                }
            }
        }
        ListView {
            id: rows
            objectName: "db-rows"
            anchors.top: header.bottom
            anchors.bottom: parent.bottom
            anchors.bottomMargin: Skin.space.lg
            width: viewport.contentWidth
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            model: grid.visibleRows
            onContentYChanged: {
                if (grid.tabs && !grid.tabs.switching && moving) {
                    grid.tabs.scrollY = contentY
                }
            }
            ScrollBar.vertical: ScrollBar {
                parent: viewport
                x: viewport.width - width
                y: header.height
                height: rows.height
            }
            delegate: AbstractButton {
                id: row
                required property var modelData
                required property int index
                objectName: "db-row-" + index
                width: rows.width
                height: grid.rowHeight
                readonly property int number: grid.firstRow + index + 1
                readonly property bool selected: grid.tabs?.cell?.number === number
                onClicked: grid.choose(index, Math.floor((pressX - grid.indexWidth) / grid.cellWidth))
                background: ActionSurface {
                    control: row
                    radius: 0
                    idle: row.selected ? Qt.alpha(Skin.colors.accent, 0.13)
                        : row.index % 2 ? Skin.colors.panel : Skin.colors.base
                }
                contentItem: Row {
                    Caption {
                        visible: !grid.review
                        width: grid.indexWidth
                        height: grid.rowHeight
                        text: row.number
                        font.pixelSize: Skin.text.caption
                        horizontalAlignment: Text.AlignHCenter
                        color: row.selected ? Skin.colors.accent : Skin.colors.muted
                    }
                    Repeater {
                        model: grid.names
                        delegate: Caption {
                            required property int index
                            required property string modelData
                            readonly property var value: row.modelData[index]
                            width: grid.cellWidth
                            height: grid.rowHeight
                            font.family: Skin.text.mono
                            Rectangle {
                                anchors.fill: parent
                                color: "transparent"
                                visible: row.selected && grid.tabs?.cell?.column === parent.index
                                border.color: Skin.colors.accent
                            }
                            leftPadding: Skin.space.lg
                            rightPadding: Skin.space.md
                            color: value == null ? Skin.colors.muted
                                : grid.review && grid.fields.includes(modelData)
                                    ? Skin.colors.ok : Skin.colors.ink
                            font.pixelSize: Skin.text.caption
                            maximumLineCount: 1
                            text: value == null ? "NULL" : value
                        }
                    }
                }
            }
        }
        StateMessage {
            objectName: "db-empty-rows"
            parent: viewport
            anchors.centerIn: parent
            anchors.verticalCenterOffset: (header.height - Skin.space.lg) / 2
            width: viewport.width
            visible: !rows.count && !!grid.result
            labels: grid.labels
            filtered: !!grid.needle.trim()
        }
    }
    Flickable {
        visible: grid.review && grid.fields.length > 0
        Layout.fillWidth: true
        Layout.preferredHeight: Skin.sizes.field
        contentWidth: chosen.implicitWidth + Skin.space.md
        contentHeight: height
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.HorizontalFlick
        clip: true
        ScrollBar.horizontal: ScrollBar {}
        Caption {
            id: chosen
            objectName: "db-chosen"
            font.pixelSize: Skin.text.caption
            color: Skin.colors.ok
            text: grid.labels.dbRowsShared.replace("{rows}", grid.visibleRows.length)
                .replace("{fields}", grid.fields.map(name => JSON.stringify(name)).join(", "))
            anchors.verticalCenter: parent.verticalCenter
        }
    }
    Caption {
        readonly property var excluded: grid.names.filter(name => !grid.fields.includes(name))
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        visible: grid.review && !!grid.fields.length && !!excluded.length
        font.pixelSize: Skin.text.caption
        color: Skin.colors.muted
        text: grid.labels.dbNotShared.replace("{fields}",
            excluded.map(name => JSON.stringify(name)).join(", "))
    }
    DbText {
        visible: grid.review || !!grid.result?.truncated
        font.pixelSize: Skin.text.caption
        text: grid.labels.dbCount.replace("{shown}", grid.visibleRows.length)
            .replace("{total}", grid.result?.totalRows ?? "?")
            + (grid.result?.truncated ? "  ·  " + grid.labels.dbTruncated : "")
    }
}
