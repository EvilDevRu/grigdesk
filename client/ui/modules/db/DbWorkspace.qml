pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    required property var pane
    readonly property var db: pane.db
    readonly property var labels: pane.labels
    readonly property var session: db.session
    readonly property string browse: pane.engine?.capabilities.browse || ""
    readonly property bool keys: browse === "keys"
    readonly property bool schema: db.mode === "schema"
    readonly property bool editor: db.mode === "console"
    readonly property bool running: !!db.queryId || ["query", "browse"].includes(db.action)
    readonly property string pinKey: "profile:" + (session?.profileId || "")
    readonly property var pinned: pane.pins[pinKey] || []
    readonly property var objects: db.objects.filter(name =>
        name.toLowerCase().includes(pane.filter.trim().toLowerCase()))
    readonly property var sorted: objects.filter(name => pinned.includes(name))
        .concat(objects.filter(name => !pinned.includes(name)))
    readonly property int panelMinHeight: {
        const base = Skin.sizes.row + Skin.sizes.shortRow * 2 + Skin.space.lg * 3
        if (record) {
            return base
        }
        if (schema) {
            return base + Skin.sizes.field * 2
        }
        return base + Skin.sizes.field * (db.result ? 6 : 3)
    }
    property var record: null
    property string confirming: ""
    spacing: Skin.space.md

    onSchemaChanged: resetScroll()
    onEditorChanged: resetScroll()
    onRecordChanged: resetScroll()

    function resetScroll() {
        pane.scrollToTop()
    }

    // Закрепление хранит только имена объектов, отдельно для каждого профиля.
    // Снимка строк или SQL в постоянных настройках нет.
    function pin(name) {
        const next = Object.assign({}, pane.pins)
        next[pinKey] = pinned.includes(name) ? pinned.filter(item => item !== name)
            : pinned.concat([name])
        pane.pins = next
    }

    /**
     * Переключение редактора не запускает запрос. На проде и в профиле
     * записи человек подтверждает точный текст до передачи на сервер.
     */
    function run() {
        if (session?.prod || session?.role === "write") {
            confirming = statement.text
        } else {
            db.run("console", statement.text)
        }
    }

    // Сначала возвращаемся из подробностей строки или из подтверждения.
    // Схема и введённая команда остаются в текущей рабочей сессии.
    function back() {
        if (record) {
            record = null
            return true
        }
        if (confirming) {
            confirming = ""
            return true
        }
        return false
    }

    RowLayout {
        visible: !!view.session
        spacing: Skin.space.xs
        DbCard {
            objectName: "db-active"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            entry: view.session
            db: view.db
            onClicked: view.pane.go("list")
        }
        DeskButton {
            objectName: "db-disconnect"
            flatStyle: true
            symbol: "stop"
            ink: Skin.colors.warn
            description: view.labels.dbDisconnect
            onClicked: view.pane.go("disconnect")
        }
    }

    DbRecord {
        Layout.fillHeight: true
        Layout.fillWidth: true
        visible: !!view.record
        pane: view.pane
        names: dataGrid.names
        record: view.record
        onClose: view.record = null
    }
    ColumnLayout {
        visible: !view.record
        spacing: Skin.space.md
        Layout.fillHeight: true
        Layout.fillWidth: true
        RowLayout {
            visible: !view.editor && !view.confirming
            spacing: Skin.space.sm
            Search {
                objectName: "db-filter"
                visible: view.schema && !view.db.result
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                placeholderText: view.keys ? view.labels.dbFindKey : view.labels.dbFindTable
                text: view.pane.filter
                clearLabel: view.labels.clear
                onTextChanged: view.pane.filter = text
            }
            Caption {
                visible: !view.schema || !!view.db.result
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                font.weight: Skin.text.strong
                text: view.schema ? view.labels.dbSchema : view.db.table
            }
            DeskButton {
                objectName: "db-console"
                symbol: "code"
                selected: true
                text: view.browse === "tables" ? "SQL" : view.labels.dbCommand
                enabled: !view.running
                onClicked: {
                    view.db.result = null
                    view.db.mode = "console"
                    view.db.cancelled = false
                    statement.forceActiveFocus()
                }
            }
        }
        DbLabel {
            visible: view.schema && !view.db.result
            text: (view.keys ? view.labels.dbKeys : view.labels.dbTables) + "  ·  " + view.sorted.length
        }
        ListView {
            id: tables
            objectName: "db-tables"
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: view.schema && !view.db.result
            clip: true
            model: view.sorted
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar {}
            delegate: RowLayout {
                id: row
                required property string modelData
                required property int index
                readonly property bool pinned: view.pinned.includes(modelData)
                spacing: Skin.space.tiny
                width: tables.width - Skin.space.tiny
                height: Skin.sizes.shortRow
                DeskButton {
                    objectName: "db-table-" + row.index
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    alignLeft: true
                    flatStyle: true
                    symbol: view.keys ? "key" : "tableGrid"
                    text: row.modelData
                    ink: row.pinned ? Skin.colors.accent : Skin.colors.ink
                    onClicked: {
                        filter.clear()
                        view.db.run("data", row.modelData)
                    }
                }
                DeskButton {
                    flatStyle: true
                    symbol: "pin"
                    selected: row.pinned
                    description: row.pinned ? view.labels.unpin : view.labels.pin
                    onClicked: view.pin(row.modelData)
                }
            }
            StateMessage {
                anchors.centerIn: parent
                width: parent.width
                visible: !tables.count
                labels: view.labels
                busy: view.db.busy
                filtered: !!view.pane.filter
            }
        }
        DbText {
            visible: view.schema && !view.db.result && view.db.partial
            text: view.labels.dbTruncated
        }
        RowLayout {
            visible: !view.schema && !view.editor
            enabled: !view.running
            Repeater {
                model: ["data", "structure"]
                delegate: DeskButton {
                    required property string modelData
                    objectName: "db-mode-" + modelData
                    Layout.fillWidth: true
                    Layout.preferredWidth: 1
                    text: modelData === "data" ? view.labels.dbRows : view.labels.dbStructure
                    tabStyle: true
                    flatStyle: true
                    selected: view.db.mode === modelData
                    onClicked: {
                        filter.clear()
                        view.db.run(modelData, view.db.table)
                    }
                }
            }
        }
        DbText {
            visible: !!view.confirming
            color: Skin.colors.pending
            text: view.labels.dbManualConfirm
        }
        ScrollView {
            visible: view.editor
            Layout.fillWidth: true
            Layout.fillHeight: !view.db.result || !!view.confirming
            Layout.preferredHeight: Skin.sizes.composer
            Layout.minimumHeight: Skin.sizes.shortRow
            clip: true
            TextArea {
                id: statement
                objectName: "db-statement"
                padding: Skin.space.lg
                readOnly: view.running || !!view.confirming
                textFormat: TextEdit.PlainText
                wrapMode: TextEdit.Wrap
                selectByMouse: true
                color: Skin.colors.ink
                font.family: Skin.text.family
                font.pixelSize: Skin.text.body
                placeholderTextColor: Skin.colors.muted
                placeholderText: view.keys ? view.labels.dbCommand : view.labels.dbQuery
                text: view.db.statement
                onTextChanged: view.db.statement = text
                background: FieldSurface {
                    focused: statement.activeFocus
                }
            }
        }
        RowLayout {
            visible: view.editor && !view.running
            DeskButton {
                text: view.labels.cancel
                visible: !!view.confirming
                onClicked: view.confirming = ""
            }
            DeskButton {
                objectName: "db-run"
                Layout.fillWidth: true
                text: view.confirming ? view.labels.dbExecuteOnce : view.labels.dbRun
                symbol: "play"
                primary: true
                enabled: !!statement.text.trim()
                onClicked: {
                    if (view.confirming) {
                        view.db.run("console", view.confirming)
                        view.confirming = ""
                    } else {
                        view.run()
                    }
                }
            }
        }
        DeskButton {
            objectName: "db-cancel-query"
            visible: view.running
            Layout.fillWidth: true
            symbol: "stop"
            text: view.labels.dbCancelQuery
            enabled: !!view.db.queryId
            onClicked: view.db.send("cancel", {id: view.db.queryId})
        }
        DbText {
            visible: view.db.cancelled
            text: view.labels.dbStopped
        }
        Search {
            id: filter
            objectName: "db-search-data"
            Layout.fillWidth: true
            visible: !!view.db.result && !view.confirming
            clearLabel: view.labels.clear
            placeholderText: view.labels.dbFilterRows
        }
        DbGrid {
            id: dataGrid
            visible: !!view.db.result && !view.confirming
            Layout.fillHeight: true
            Layout.fillWidth: true
            result: view.db.result
            needle: filter.text
            labels: view.labels
            onPicked: row => view.record = row
        }
        Item {
            visible: !view.schema && !view.editor && !view.db.result
            Layout.fillHeight: true
        }
        DbText {
            visible: view.db.demo
            text: view.labels.dbDemo
            font.pixelSize: Skin.text.caption
        }
    }
}
