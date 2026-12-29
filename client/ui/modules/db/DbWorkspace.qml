pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: view
    required property var pane
    readonly property var db: pane.db
    readonly property var labels: pane.labels
    readonly property var session: db.session
    readonly property string browse: pane.engine?.capabilities.browse || ""
    readonly property bool keys: browse === "keys"
    readonly property string commandLabel: browse === "tables" ? labels.dbSql : labels.dbCommand
    readonly property bool schema: db.mode === "schema" && !db.result
    readonly property bool split: width >= Skin.limits.dbSplit && db.objects.length > 0
    readonly property bool canReload: !record && !confirming && (split || db.mode === "schema")
    readonly property bool editing: split || !schema || !!confirming
    readonly property bool running: !!db.queryId || ["query", "browse"].includes(db.action)
    readonly property bool showingRows: !!db.result && !confirming
    readonly property bool shortPanel: pane.height < Skin.limits.shortSheet
    readonly property bool canFilter: showingRows && !!db.result?.rows?.length
    readonly property int maxEditorHeight: Math.floor(height * 0.36)
    readonly property int resultRows: shortPanel ? (searching ? 8 : 7) : 10
    readonly property int panelMinHeight: Skin.sizes.row + Skin.sizes.field
        * (record ? 4 : showingRows ? resultRows : confirming ? 6 : 5) + Skin.space.section
    property int editorHeight: 0
    property bool searching: false
    property var record: null
    property string confirming: ""

    spacing: shortPanel ? Skin.space.xs : Skin.space.md

    onSchemaChanged: pane.scrollToTop()
    onRecordChanged: pane.scrollToTop()
    onConfirmingChanged: pane.scrollToTop()

    /**
     * Клавиши и кнопка запрашивают один запуск. В режиме записи и на PROD
     * повторное нажатие клавиш не заменяет подтверждение точного текста.
     */
    function run() {
        if (!session || running || db.busy || confirming || !statement.text.trim()) {
            return
        }
        if (session.prod || session.role === "write") {
            confirming = statement.text
        } else {
            db.run("console", statement.text)
        }
    }

    // Обычный Enter и набор текста через экранную клавиатуру остаются в поле.
    // Удержание Ctrl+Enter не должно повторно отправить команду.
    function submitKey(event) {
        event.accepted = Commands.submits(event.modifiers, statement.inputMethodComposing, true)
        if (event.accepted && !event.isAutoRepeat) {
            run()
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
        if (shortPanel && searching) {
            filter.clear()
            searching = false
            return true
        }
        if (!split && db.mode !== "schema" && pane.engine?.capabilities.schema) {
            pane.showSchema(false)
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
            compact: view.shortPanel && view.showingRows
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
    RowLayout {
        visible: !view.record
        spacing: Skin.space.lg
        Layout.fillHeight: true
        Layout.fillWidth: true
        Layout.minimumWidth: 0

        DbSchema {
            visible: view.split || !view.editing
            enabled: !view.running && !view.confirming
            Layout.fillWidth: !view.split
            Layout.preferredWidth: Math.min(Skin.sizes.dbDirectory, Math.round(view.width / 3))
            Layout.minimumWidth: 0
            Layout.fillHeight: true
            pane: view.pane
            split: view.split
            keys: view.keys
            commandLabel: view.commandLabel
            onEdit: {
                view.db.mode = "console"
                view.db.cancelled = false
                statement.forceActiveFocus()
            }
        }
        Separator {
            visible: view.split
            vertical: true
            Layout.fillHeight: true
        }
        ColumnLayout {
            id: work
            visible: view.editing
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.fillHeight: true
            spacing: view.shortPanel ? Skin.space.xs : Skin.space.md

            RowLayout {
                visible: !view.confirming
                spacing: Skin.space.sm
                Glyph {
                    name: "code"
                    ink: Skin.colors.accent
                }
                Caption {
                    text: view.commandLabel
                    font.weight: Skin.text.strong
                    Layout.minimumWidth: 0
                }
                DeskButton {
                    objectName: "db-use-preview"
                    visible: !!view.db.table && !!view.db.preview && view.db.preview !== statement.text
                    enabled: !view.running
                    flatStyle: true
                    symbol: "undo"
                    description: view.labels.dbUsePreview
                    onClicked: {
                        view.db.statement = view.db.preview
                        statement.forceActiveFocus()
                    }
                }
                Item {
                    Layout.fillWidth: true
                }
                DeskButton {
                    objectName: "db-toggle-filter"
                    visible: view.shortPanel && view.canFilter
                    symbol: "search"
                    description: view.labels.dbFilterRows
                    flatStyle: true
                    selected: view.searching
                    onClicked: {
                        view.searching = !view.searching
                        if (view.searching) {
                            filter.forceActiveFocus()
                        } else {
                            filter.clear()
                        }
                    }
                }
                Caption {
                    visible: !Skin.touch && !view.running && work.width >= Skin.limits.form
                    text: Commands.send(true)
                    font.pixelSize: Skin.text.caption
                    color: Skin.colors.muted
                }
                DeskButton {
                    objectName: "db-run"
                    visible: !view.running
                    text: view.labels.dbRun
                    description: text + " · " + Commands.send(true)
                    symbol: "play"
                    primary: true
                    enabled: !!statement.text.trim()
                    onClicked: view.run()
                }
                DeskButton {
                    objectName: "db-cancel-query"
                    visible: view.running
                    symbol: "stop"
                    text: view.labels.dbCancelQuery
                    enabled: !!view.db.queryId
                    onClicked: view.db.send("cancel", {id: view.db.queryId})
                }
            }
            DbText {
                visible: !!view.confirming
                color: Skin.colors.pending
                text: view.labels.dbManualConfirm
            }
            ScrollView {
                id: editor
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.fillHeight: !view.showingRows && !view.running
                Layout.preferredHeight: view.shortPanel ? Skin.sizes.field * 2
                    : Math.min(view.editorHeight || Skin.sizes.composer, view.maxEditorHeight)
                Layout.minimumHeight: Skin.sizes.field * 2
                clip: true
                ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
                background: FieldSurface {
                    focused: statement.activeFocus
                }
                TextArea {
                    id: statement
                    objectName: "db-statement"
                    padding: view.shortPanel ? Skin.space.md : Skin.space.lg
                    readOnly: view.running || !!view.confirming
                    textFormat: TextEdit.PlainText
                    wrapMode: TextEdit.Wrap
                    selectByMouse: true
                    color: Skin.colors.ink
                    selectionColor: Skin.colors.accent
                    selectedTextColor: Skin.colors.accentInk
                    font.family: Skin.text.mono
                    font.pixelSize: Skin.text.body
                    placeholderTextColor: Skin.colors.muted
                    placeholderText: view.keys ? view.labels.dbCommand : view.labels.dbQuery
                    Accessible.name: view.commandLabel
                    text: view.db.statement
                    onTextChanged: {
                        if (text !== view.db.statement) {
                            view.db.statement = text
                            if (view.split && view.schema) {
                                view.db.mode = "console"
                            }
                        }
                    }
                    Keys.onReturnPressed: event => view.submitKey(event)
                    Keys.onEnterPressed: event => view.submitKey(event)
                    background: Item {}
                }
            }
            RowLayout {
                visible: !!view.confirming
                DeskButton {
                    text: view.labels.cancel
                    onClicked: view.confirming = ""
                }
                DeskButton {
                    objectName: "db-confirm-run"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: view.labels.dbExecuteOnce
                    primary: true
                    onClicked: {
                        view.db.run("console", view.confirming)
                        view.confirming = ""
                    }
                }
            }
            Divider {
                objectName: "db-editor-divider"
                visible: view.showingRows && !view.shortPanel
                Layout.fillWidth: true
                horizontal: true
                rightSide: false
                label: view.labels.dbEditorSize
                startHeight: editor.height
                onResizeTo: value => view.editorHeight = Math.max(Skin.sizes.field * 2,
                    Math.min(value, view.maxEditorHeight))
                onRestore: view.editorHeight = 0
            }
            DbText {
                visible: view.db.cancelled
                text: view.labels.dbStopped
            }
            RowLayout {
                visible: !!view.db.table && !view.confirming
                enabled: !view.running
                spacing: Skin.space.xs
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    font.weight: Skin.text.strong
                    text: view.db.table
                    ToolTip.visible: tableHover.hovered && truncated
                    ToolTip.text: Format.tooltip(text)
                    ToolTip.delay: Skin.motion.hint
                    HoverHandler {
                        id: tableHover
                    }
                }
                Repeater {
                    model: ["data", "structure"]
                    delegate: DeskButton {
                        required property string modelData
                        objectName: "db-mode-" + modelData
                        text: modelData === "data" ? view.labels.dbRows : view.labels.dbStructure
                        tabStyle: true
                        flatStyle: true
                        selected: view.db.mode === modelData
                        onClicked: view.db.run(modelData, view.db.table)
                    }
                }
            }
            Search {
                id: filter
                objectName: "db-search-data"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                visible: view.canFilter && (!view.shortPanel || view.searching)
                clearLabel: view.labels.clear
                placeholderText: view.labels.dbFilterRows
                onTextChanged: {
                    if (text) {
                        view.searching = true
                    }
                }
            }
            DbGrid {
                id: dataGrid
                visible: view.showingRows
                Layout.fillHeight: true
                Layout.minimumHeight: Skin.sizes.field * 3
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                result: view.db.result
                needle: filter.text
                labels: view.labels
                onResultChanged: {
                    filter.clear()
                    view.searching = false
                }
                onPicked: row => view.record = row
            }
            Item {
                Layout.fillHeight: true
                Layout.fillWidth: true
                visible: view.running
                StateMessage {
                    anchors.centerIn: parent
                    width: parent.width
                    busy: true
                    labels: view.labels
                }
            }
        }
    }
    DbText {
        visible: view.db.demo && !view.record
        text: view.labels.dbDemo
        font.pixelSize: Skin.text.caption
    }
}
