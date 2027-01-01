pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: grid
    required property var desk
    required property string messageSource
    property string searchTerm: ""
    required property var part
    readonly property int size: desk.appearance.size
    readonly property int columns: part.widths.length
    readonly property int pad: width < Skin.limits.conversation ? Skin.space.row : Skin.space.xl
    readonly property int inset: Skin.sizes.border
    readonly property bool compact: width < Skin.limits.conversation && columns > 1
        && columns <= 6 && part.rows.length > 1 && width < columns * size * 10
    readonly property var widths: allocate()
    readonly property int pageSize: compact ? 8 : 24
    property int shown: pageSize
    signal interacted()
    signal resultRequested(string path)

    objectName: "messageTable"
    implicitHeight: viewport.implicitHeight + (more.visible ? more.implicitHeight : 0) + inset * 2
    radius: Skin.radius.card
    border.color: Skin.colors.line
    color: Skin.colors.side

    /**
     * Коротким колонкам отдаём ширину их содержимого. Длинные делят остаток,
     * а при нехватке места прокручивается только таблица внутри сообщения.
     */
    function allocate() {
        const natural = Array.from(part.widths, raw => Math.min(size * 22, Math.max(raw, size * 3)))
        const minimum = natural.map(value => Math.min(value, size * 7) + pad * 2)
        const sum = values => values.reduce((total, current) => total + current, 0)
        const free = Math.max(0, width - inset * 2 - sum(minimum))
        const full = sum(natural)
        let used = 0

        return minimum.map((value, i) => {
            const extra = i === columns - 1 ? free - used : Math.floor(free * natural[i] / full)
            used += extra
            return value + extra
        })
    }

    /**
     * Высота таблицы нужна ленте уже при создании строки.
     * Сначала измеряем ячейки показанных рядов, затем саму колонку.
     */
    function prepareLayout() {
        for (let i = 0; i < rows.count; ++i) {
            rows.itemAt(i)?.prepareLayout()
        }

        dataRows.forceLayout()
    }

    Flickable {
        id: viewport
        objectName: "messageTableViewport"
        anchors.top: parent.top
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.margins: grid.inset
        readonly property bool overflow: contentWidth > width
        implicitHeight: dataRows.implicitHeight + (overflow ? Skin.space.lg : 0)
        height: implicitHeight
        contentWidth: grid.compact ? width : grid.widths.reduce((sum, value) => sum + value, 0)
        contentHeight: height
        clip: true
        flickableDirection: Flickable.HorizontalFlick
        boundsBehavior: Flickable.StopAtBounds
        interactive: overflow
        ScrollBar.horizontal: ScrollBar {
            policy: viewport.overflow ? ScrollBar.AlwaysOn : ScrollBar.AlwaysOff
        }

        Column {
            id: dataRows
            width: viewport.contentWidth
            Repeater {
                id: rows
                model: Math.min(grid.part.rows.length, grid.shown + 1)
                delegate: Rectangle {
                    id: row
                    required property int index
                    readonly property bool header: index === 0
                    visible: !header || !grid.compact
                    width: dataRows.width
                    height: content.implicitHeight + Skin.space.lg * 2
                    color: header ? Skin.colors.panel : "transparent"
                    topLeftRadius: header ? grid.radius : 0
                    topRightRadius: topLeftRadius

                    function prepareLayout() {
                        content.forceLayout()
                    }

                    Separator {
                        visible: row.index > (grid.compact ? 1 : 0)
                        width: parent.width
                    }
                    Grid {
                        id: content
                        anchors.verticalCenter: parent.verticalCenter
                        columns: grid.compact ? 1 : grid.columns
                        rowSpacing: Skin.space.md
                        Repeater {
                            model: grid.columns
                            delegate: Item {
                                id: cell
                                required property int index
                                readonly property var value: grid.part.rows[row.index][index]
                                readonly property real labelWidth: grid.compact ? width * 0.39 : 0
                                width: grid.compact ? row.width : grid.widths[index]
                                height: Math.max(valueText.implicitHeight,
                                    grid.compact ? label.implicitHeight : 0)
                                MessageText {
                                    id: label
                                    desk: grid.desk
                                    messageSource: grid.messageSource
                                    blockLabel: grid.desk.labels.chatCopyCell
                                    selectByMouse: false
                                    searchTerm: grid.searchTerm
                                    width: Math.max(0, cell.labelWidth - grid.pad)
                                    x: grid.pad
                                    visible: grid.compact
                                    anchors.verticalCenter: parent.verticalCenter
                                    textFormat: TextEdit.RichText
                                    text: visible ? grid.part.rows[0][cell.index].html : ""
                                    font.pixelSize: Skin.text.caption
                                    color: Skin.colors.muted
                                }
                                MessageText {
                                    id: valueText
                                    objectName: "messageTableCell"
                                    messageSource: grid.messageSource
                                    blockLabel: grid.desk.labels.chatCopyCell
                                    x: grid.pad + cell.labelWidth
                                    width: Math.max(0, parent.width - x - grid.pad)
                                    anchors.verticalCenter: parent.verticalCenter
                                    desk: grid.desk
                                    selectByMouse: false
                                    searchTerm: grid.searchTerm
                                    textFormat: TextEdit.RichText
                                    text: cell.value.html
                                    font.pixelSize: row.header ? grid.size - 1 : grid.size
                                    font.weight: row.header ? Skin.text.medium : Skin.text.regular
                                    color: row.header ? Skin.colors.soft : Skin.colors.ink
                                    horizontalAlignment: grid.compact ? TextEdit.AlignLeft
                                        : (row.header ? grid.part.rows[1]?.[cell.index]?.alignment : 0)
                                            || cell.value.alignment || TextEdit.AlignLeft
                                    onResultRequested: path => grid.resultRequested(path)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    DeskButton {
        id: more
        anchors.bottom: parent.bottom
        anchors.horizontalCenter: parent.horizontalCenter
        visible: grid.part.rows.length > grid.pageSize + 1
        readonly property bool complete: grid.shown >= grid.part.rows.length - 1
        text: complete ? grid.desk.labels.chatTableLess : grid.desk.labels.chatTableMore
        symbol: complete ? "up" : "down"
        flatStyle: true
        onClicked: {
            grid.interacted()
            grid.shown = complete ? grid.pageSize : grid.shown + grid.pageSize
        }
    }
}
