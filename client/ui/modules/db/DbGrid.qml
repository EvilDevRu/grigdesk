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
    property string needle: ""
    property int sortBy: -1
    property bool ascending: true
    readonly property var names: result?.fields || []
    readonly property int cellWidth: {
        const fit = Math.floor(width / Math.max(1, names.length))
        return fit >= Skin.sizes.field * 2.5 ? fit : Skin.sizes.narrowField
    }
    readonly property int rowHeight: Math.max(Skin.sizes.button, Skin.sizes.field)
    readonly property var visibleRows: rowsOf(result?.rows || [], needle, sortBy, ascending)
    signal picked(var record)
    spacing: Skin.space.xs

    onResultChanged: {
        sortBy = -1
        ascending = true
        viewport.contentX = 0
    }

    /**
     * Поиск и сортировка относятся только к показанным строкам.
     * Порядок настоящего ответа и набора для проверки остаётся неизменным.
     */
    function rowsOf(source, query, column, asc) {
        const part = query.trim().toLowerCase()
        let rows = part ? source.filter(row => row.join(" ").toLowerCase().includes(part))
            : Array.from(source)
        if (column < 0 || review) {
            return rows
        }
        return rows.sort((a, b) => {
            const x = String(a[column] ?? "")
            const y = String(b[column] ?? "")
            const sign = asc ? 1 : -1
            if (Number.isSafeInteger(Number(x)) && Number.isSafeInteger(Number(y))) {
                return sign * (Number(x) - Number(y))
            }
            return sign * x.localeCompare(y)
        })
    }

    /**
     * В режиме проверки отмечаются только поля верхнего уровня. Массив или
     * вложенный объект передаются целиком, поэтому доступны для раскрытия.
     */
    function toggle(index, name) {
        if (review) {
            fields = fields.includes(name) ? fields.filter(key => key !== name) : fields.concat([name])
        } else {
            ascending = sortBy !== index || !ascending
            sortBy = index
        }
    }

    Flickable {
        id: viewport
        clip: true
        Layout.fillWidth: true
        Layout.fillHeight: true
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.HorizontalFlick
        contentWidth: Math.max(width, grid.names.length * grid.cellWidth)
        contentHeight: height
        ScrollBar.horizontal: ScrollBar {
            policy: viewport.contentWidth > viewport.width ? ScrollBar.AlwaysOn : ScrollBar.AlwaysOff
        }

        Row {
            id: header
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
                onClicked: grid.picked({
                    number: index + 1,
                    cells: modelData
                })
                background: ActionSurface {
                    control: row
                    radius: 0
                    idle: row.index % 2 ? Skin.colors.panel : Skin.colors.base
                }
                contentItem: Row {
                    Repeater {
                        model: grid.names
                        delegate: Caption {
                            required property int index
                            required property string modelData
                            readonly property var value: row.modelData[index]
                            width: grid.cellWidth
                            height: grid.rowHeight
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
            text: grid.labels.dbSelected + "  " + grid.fields.map(name => JSON.stringify(name)).join(", ")
            anchors.verticalCenter: parent.verticalCenter
        }
    }
    DbText {
        font.pixelSize: Skin.text.caption
        text: grid.labels.dbCount.replace("{shown}", grid.visibleRows.length)
            .replace("{total}", grid.result?.totalRows ?? "?")
            + (grid.result?.truncated ? "  ·  " + grid.labels.dbTruncated : "")
    }
}
