pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: inspector
    required property var pane
    required property var names
    readonly property var labels: pane.labels
    readonly property var db: pane.db
    readonly property var tabs: db.tabs
    readonly property var cell: tabs.cell
    readonly property var value: cell?.cells[cell.column]
    readonly property string raw: value == null ? "NULL" : String(value)
    readonly property string formatted: visible && !!cell ? indentJson(raw) : ""
    // Сервер строит UPDATE только по исходной странице вида SELECT * FROM … LIMIT
    // без WHERE и только для базовой таблицы. В остальных случаях кнопка остаётся
    // на месте отключённой, а причина видна сразу, а не угадывается по её исчезновению.
    readonly property bool editCandidate: !!cell && db.session?.role === "write"
        && !!pane.engine?.capabilities.editCell && tabs.canPage && !!db.result?.queryId
    readonly property bool editable: editCandidate && !db.views.includes(db.table) && !tabs.condition
    readonly property string editBlocked: !editCandidate || editable ? ""
        : tabs.condition ? labels.dbEditNeedsPlainPage : labels.dbEditNeedsTable
    signal edit()
    property bool pretty: true
    property bool whole: false

    objectName: "db-inspector"
    spacing: Skin.space.sm
    onCellChanged: {
        pretty = true
        whole = false
    }

    /**
     * Проверяем синтаксис, но вставляем отступы в исходные лексемы.
     * Так идентификаторы шире 53 бит и повторяющиеся ключи не изменятся.
     * Большие и глубоко вложенные значения остаются доступны как текст.
     */
    function indentJson(source) {
        if (source.length > 65536 || !/^\s*[{[]/.test(source)) {
            return ""
        }
        try {
            JSON.parse(source)
        } catch (error) {
            return ""
        }
        const tokens = source.match(/"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:]+/g) || []
        let depth = 0
        let result = ""
        for (let i = 0; i < tokens.length; ++i) {
            const token = tokens[i]
            if (token === "{" || token === "[") {
                if (tokens[i + 1] === "}" || tokens[i + 1] === "]") {
                    result += token + tokens[++i]
                    continue
                }
                if (++depth > 32) {
                    return ""
                }
                result += token + "\n" + "  ".repeat(depth)
            } else if (token === "}" || token === "]") {
                result += "\n" + "  ".repeat(--depth) + token
            } else if (token === ",") {
                result += ",\n" + "  ".repeat(depth)
            } else {
                result += token === ":" ? ": " : token
            }
        }
        return result
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.xs
        DeskButton {
            objectName: "db-field-back"
            flatStyle: true
            symbol: "close"
            description: inspector.labels.close + " · " + Commands.dbValue
            onClicked: inspector.tabs.inspecting = false
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: inspector.cell ? inspector.labels.dbRow.replace("{number}", inspector.cell.number)
                : inspector.labels.dbValue
            font.weight: Skin.text.strong
        }
        DeskButton {
            objectName: "db-whole-row"
            visible: !!inspector.cell
            selected: inspector.whole
            text: inspector.labels.dbWholeRow
            flatStyle: true
            font.pixelSize: Skin.text.caption
            onClicked: inspector.whole = !inspector.whole
        }
    }
    DbRecord {
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumWidth: 0
        visible: inspector.whole && !!inspector.cell
        pane: inspector.pane
        names: inspector.names
        header: false
        record: visible ? inspector.cell : null
    }
    RowLayout {
        visible: !!inspector.cell && !inspector.whole
        Layout.fillWidth: true
        spacing: Skin.space.xs
        Choice {
            objectName: "db-inspect-column"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            label: inspector.labels.dbValue
            items: inspector.names.map((name, i) => ({
                id: String(i),
                label: name
            }))
            value: String(inspector.cell?.column ?? "")
            onPicked: id => {
                inspector.tabs.cell = Object.assign({}, inspector.cell, {column: Number(id)})
            }
        }
        DeskButton {
            objectName: "db-edit-cell"
            visible: inspector.editCandidate
            enabled: inspector.editable
            symbol: "edit"
            ink: Skin.colors.accent
            description: inspector.editable ? inspector.labels.dbEditCell : inspector.editBlocked
            onClicked: inspector.edit()
        }
        DeskButton {
            objectName: "db-copy-value"
            symbol: "copy"
            flatStyle: true
            enabled: inspector.value != null
            description: inspector.labels.copy + " · " + inspector.labels.dbRaw
            onClicked: inspector.pane.host.reader.copy(inspector.raw)
        }
    }
    DbText {
        objectName: "db-edit-blocked"
        visible: !!inspector.cell && !!inspector.editBlocked
        text: inspector.editBlocked
    }
    RowLayout {
        visible: !!inspector.formatted && !inspector.whole
        spacing: Skin.space.xs
        DeskButton {
            objectName: "db-json"
            selected: inspector.pretty
            flatStyle: true
            text: "JSON"
            onClicked: inspector.pretty = true
        }
        DeskButton {
            objectName: "db-raw"
            selected: !inspector.pretty
            flatStyle: true
            text: inspector.labels.dbRaw
            onClicked: inspector.pretty = false
        }
    }
    ScrollView {
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumWidth: 0
        visible: !!inspector.cell && !inspector.whole
        clip: true
        ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
        DbSource {
            objectName: "db-value"
            extension: inspector.formatted && inspector.pretty ? "json" : "txt"
            text: extension === "json" ? inspector.formatted : inspector.raw
            Accessible.name: inspector.labels.dbValue
        }
    }
    DbText {
        visible: !inspector.cell
        text: inspector.labels.dbInspectHint
    }
    Item {
        visible: !inspector.cell
        Layout.fillHeight: true
    }
}
