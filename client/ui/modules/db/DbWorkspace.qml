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
    readonly property var tabs: db.tabs
    readonly property string browse: pane.engine?.capabilities.browse || ""
    readonly property bool keys: browse === "keys"
    readonly property string commandLabel: browse === "tables" ? labels.dbSql : labels.dbCommand
    readonly property bool schema: db.mode === "schema" && !db.result
    readonly property bool split: width >= Skin.limits.dbSplit && db.objects.length > 0
    readonly property bool canReload: !editCell && !confirming && !tabs.inspecting
        && (split || db.mode === "schema")
    readonly property bool editing: split || !schema || !!confirming
    readonly property bool running: !!db.queryId || ["query", "browse"].includes(db.action)
    readonly property bool metadata: ["columns", "indexes", "ddl", "relations", "diagram"].includes(db.mode)
    readonly property bool special: db.mode === "ddl" || db.mode === "diagram"
    readonly property bool showingRows: !!db.result && !confirming
    readonly property real treeWidth: Math.min(Skin.sizes.dbDirectory, Math.round(width / 3))
    readonly property real workWidth: split
        ? width - treeWidth - Skin.sizes.border - Skin.space.md * 2 : width
    readonly property bool sideValue: workWidth >= Skin.limits.dbInspectorSide
    readonly property bool single: showingRows && !special && !sideValue && tabs.inspecting
    readonly property bool shortPanel: pane.height < Skin.limits.shortSheet
    readonly property bool compact: shortPanel && showingRows
    readonly property bool folding: compact && (results.filtering || results.hasWhere)
    readonly property bool expanded: !showingRows || !tabs.collapsed
    readonly property int maxEditorHeight: Math.floor(height * 0.36)
    readonly property int panelMinHeight: Skin.sizes.shortRow + Skin.sizes.field
        * (single ? 5 : showingRows ? shortPanel ? 9 : 12 : confirming ? 6 : 5) + Skin.space.md
    property bool editCell: false
    property string confirming: ""
    property var pagePlan: null

    spacing: shortPanel ? Skin.space.tiny : Skin.space.sm

    onSchemaChanged: pane.scrollToTop()
    onSingleChanged: pane.scrollToTop()
    onConfirmingChanged: pane.scrollToTop()

    /**
     * Клавиши и кнопка запрашивают один запуск. В режиме записи и на PROD
     * повторное нажатие клавиш не заменяет подтверждение точного текста.
     */
    function run() {
        if (!session || tabs.locked || confirming || !statement.text.trim()) {
            return
        }
        if (session.prod || session.role === "write") {
            confirming = statement.text
        } else {
            execute(statement.text, null)
        }
    }

    /**
     * Консоль сохраняет собственную вкладку. Произвольный SQL из поля
     * таблицы не меняет ни исходный результат, ни условия её просмотра.
     */
    function execute(value, plan) {
        if (!session || tabs.locked) {
            return
        }
        if (plan) {
            if (plan.id === db.selected && plan.text === db.table) {
                db.run("data", plan.text, plan)
            }
        } else {
            if (!tabs.sql) {
                tabs.openSql(false, value)
            }
            db.run("console", value)
        }
        confirming = ""
        pagePlan = null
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
        if (editCell) {
            editCell = false
            return true
        }
        if (confirming) {
            confirming = ""
            pagePlan = null
            return true
        }
        if (tabBar.closing >= 0) {
            tabBar.closing = -1
            return true
        }
        if (results.visible && results.back()) {
            return true
        }
        if (!split && db.mode !== "schema" && pane.engine?.capabilities.schema) {
            pane.showSchema(false)
            return true
        }
        return false
    }

    Connections {
        target: view.tabs
        function onFocusEditor() {
            view.tabs.collapsed = false
            statement.forceActiveFocus()
        }
        function onRestored() {
            tabBar.closing = -1
        }
    }

    Connections {
        target: view.db
        // Подтверждение относится к запросу именно этой таблицы.
        // Квитанция прежнего подключения уже не может запустить её просмотр.
        function onCompleted(kind, page) {
            if (kind !== "prepareBrowse") {
                return
            }
            const plan = view.db.pageRequest
            view.db.pageRequest = null
            if (!plan || plan.id !== view.db.selected || plan.text !== view.db.table || !page.previewText) {
                return
            }
            if (view.session.prod || view.session.role === "write") {
                view.pagePlan = plan
                view.confirming = page.previewText
            } else {
                view.execute(page.previewText, plan)
            }
        }
    }

    RowLayout {
        visible: !!view.session
        spacing: Skin.space.xs
        DbCard {
            objectName: "db-active"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            entry: view.session
            compact: true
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
    Loader {
        active: view.editCell
        visible: active
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumWidth: 0
        sourceComponent: DbCellEditor {
            pane: view.pane
            onClose: view.editCell = false
        }
    }
    RowLayout {
        visible: !view.editCell
        spacing: Skin.space.md
        Layout.fillHeight: true
        Layout.fillWidth: true
        Layout.minimumWidth: 0

        DbSchema {
            visible: view.split || !view.editing
            enabled: !view.tabs.locked && !view.confirming
            Layout.fillWidth: !view.split
            Layout.preferredWidth: view.treeWidth
            Layout.minimumWidth: 0
            Layout.fillHeight: true
            pane: view.pane
            split: view.split
            keys: view.keys
            commandLabel: view.commandLabel
            onEdit: view.tabs.resume()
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
            spacing: view.shortPanel ? Skin.space.tiny : Skin.space.sm

            DbTabs {
                id: tabBar
                visible: !view.confirming && !view.single && !view.folding
                    && (!view.compact || view.split || view.tabs.items.length > 1)
                db: view.db
            }
            DbProperties {
                visible: !!view.db.table && !view.confirming && !view.single && !view.folding
                db: view.db
            }
            RowLayout {
                visible: !view.confirming && !view.metadata && !view.single && !view.folding
                Layout.fillWidth: true
                spacing: Skin.space.xs
                DeskButton {
                    objectName: "db-toggle-editor"
                    visible: view.showingRows
                    symbol: view.expanded ? "up" : "down"
                    text: view.commandLabel
                    flatStyle: true
                    description: view.expanded ? view.labels.dbCollapseSql : view.labels.dbExpandSql
                    onClicked: view.tabs.collapsed = !view.tabs.collapsed
                }
                Caption {
                    visible: !view.showingRows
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
                        view.tabs.focusEditor()
                    }
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: view.expanded ? "" : view.db.statement.replace(/\s+/g, " ")
                    color: Skin.colors.muted
                    font.family: Skin.text.mono
                    font.pixelSize: Skin.text.caption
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
                visible: !!view.confirming
                    || (!view.metadata && !view.single && !view.folding && view.expanded)
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.fillHeight: !view.showingRows && !view.running
                Layout.preferredHeight: view.shortPanel ? Skin.sizes.field * 1.4
                    : Math.min(view.tabs.editorHeight || Skin.sizes.composer, view.maxEditorHeight)
                Layout.minimumHeight: view.shortPanel ? Skin.sizes.field : Skin.sizes.field * 2
                clip: true
                ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
                DbSource {
                    id: statement
                    objectName: "db-statement"
                    extension: view.browse === "tables" ? "sql" : "txt"
                    readOnly: view.running || !!view.confirming
                    placeholderText: view.keys ? view.labels.dbCommand : view.labels.dbQuery
                    Accessible.name: view.commandLabel
                    text: view.confirming || view.db.statement
                    onTextChanged: {
                        if (!view.confirming && !view.tabs.switching && text !== view.db.statement) {
                            if (!view.tabs.active && text) {
                                view.tabs.openSql(false, text)
                            }
                            view.db.statement = text
                        }
                    }
                    Keys.onReturnPressed: event => view.submitKey(event)
                    Keys.onEnterPressed: event => view.submitKey(event)
                }
            }
            RowLayout {
                visible: !!view.confirming
                DeskButton {
                    objectName: "db-cancel-run"
                    text: view.labels.cancel
                    onClicked: view.back()
                }
                DeskButton {
                    objectName: "db-confirm-run"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: view.labels.dbExecuteOnce
                    primary: true
                    onClicked: view.execute(view.confirming, view.pagePlan)
                }
            }
            Divider {
                objectName: "db-editor-divider"
                visible: view.showingRows && editor.visible && !view.shortPanel
                Layout.fillWidth: true
                horizontal: true
                rightSide: false
                label: view.labels.dbEditorSize
                startHeight: editor.height
                onResizeTo: value => view.tabs.editorHeight = Math.max(Skin.sizes.field * 2,
                    Math.min(value, view.maxEditorHeight))
                onRestore: view.tabs.editorHeight = 0
            }
            DbText {
                visible: view.db.cancelled
                text: view.labels.dbStopped
            }
            DbResult {
                id: results
                visible: view.showingRows && !view.special
                pane: view.pane
                shortPanel: view.shortPanel
                separate: view.sideValue
                onEdit: view.editCell = true
            }
            DbDiagram {
                visible: view.db.mode === "diagram" && view.showingRows
                db: view.db
            }
            ScrollView {
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumWidth: 0
                visible: view.db.mode === "ddl" && view.showingRows
                clip: true
                ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
                DbSource {
                    objectName: "db-ddl"
                    readonly property var first: view.db.mode === "ddl" ? view.db.result?.rows?.[0] : null
                    text: first?.[0] || view.labels.dbNoDdl
                    Accessible.name: view.labels.dbDdl
                }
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
        visible: view.db.demo && !view.compact
        text: view.labels.dbDemo
        font.pixelSize: Skin.text.caption
    }
}
