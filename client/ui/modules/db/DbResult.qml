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
    required property bool shortPanel
    readonly property var db: pane.db
    readonly property var labels: pane.labels
    readonly property var tabs: db.tabs
    readonly property bool wide: width >= Skin.limits.dbFilters
    required property bool separate
    readonly property bool onlyValue: !separate && tabs.inspecting
    readonly property bool inlineWhere: wide && !shortPanel
    readonly property bool hasWhere: tabs.canPage && (inlineWhere || showWhere)
    readonly property bool changed: tabs.whereText.trim() !== tabs.condition
    readonly property bool filtering: !wide && searching
    readonly property bool gridVisible: !onlyValue && !!db.result
    property bool searching: !!tabs.needle
    property bool showWhere: !!tabs.whereText
    property bool copied: false
    signal edit()

    Layout.fillWidth: true
    Layout.fillHeight: true
    Layout.minimumWidth: 0
    Layout.minimumHeight: Skin.sizes.field * (onlyValue ? 4 : 5)
    spacing: shortPanel ? Skin.space.tiny : Skin.space.sm

    // Локальный поиск меняет только видимые строки. Закрытие строки поиска
    // не меняет ни WHERE на сервере, ни сохранённый результат.
    function toggleSearch() {
        searching = !searching
        if (searching) {
            showWhere = false
            filter.forceActiveFocus()
        } else {
            filter.clear()
        }
    }

    // На маленьком экране вначале освобождаем место под результат.
    // Дерево и родительская панель обрабатывают следующий шаг возврата.
    function back() {
        if (tabs.inspecting) {
            tabs.inspecting = false
            return true
        }
        if (filtering) {
            toggleSearch()
            return true
        }
        if (!inlineWhere && showWhere) {
            showWhere = false
            return true
        }
        return false
    }

    function apply() {
        db.preparePage(tabs.whereText, tabs.limit, 0)
    }

    Connections {
        target: view.tabs
        function onRestored() {
            view.searching = !!view.tabs.needle
            view.showWhere = !!view.tabs.whereText && !view.searching
            view.copied = false
        }
    }
    Connections {
        target: view.db
        function onResultChanged() {
            if (!view.tabs.switching) {
                view.searching = false
                view.copied = false
            }
        }
    }

    Shortcut {
        sequence: Commands.dbValue
        enabled: view.visible && !!view.db.result && !view.tabs.locked
        autoRepeat: false
        onActivated: view.tabs.inspecting = !view.tabs.inspecting
    }

    RowLayout {
        visible: view.gridVisible && view.hasWhere
        Layout.fillWidth: true
        spacing: Skin.space.xs
        Caption {
            visible: view.wide
            text: "WHERE"
            font.family: Skin.text.mono
            font.pixelSize: Skin.text.caption
            color: view.changed ? Skin.colors.pending : Skin.colors.accent
        }
        Search {
            id: where
            objectName: "db-where"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            maximumLength: 4000
            font.family: Skin.text.mono
            searchIcon: false
            clearLabel: view.labels.clear
            placeholderText: view.labels.dbConditionHint
            Accessible.name: view.labels.dbSqlField
            text: view.tabs.whereText
            onTextChanged: {
                if (!view.tabs.switching) {
                    view.tabs.whereText = text
                }
            }
            onAccepted: view.apply()
        }
        DeskButton {
            objectName: "db-apply-where"
            symbol: "play"
            selected: view.changed
            description: view.labels.dbApplyWhere + (view.changed ? " · " + view.labels.dbFilterChanged : "")
            onClicked: view.apply()
        }
    }
    RowLayout {
        visible: view.gridVisible
        Layout.fillWidth: true
        spacing: Skin.space.tiny
        Repeater {
            model: [false, true]
            delegate: DeskButton {
                required property bool modelData
                objectName: modelData ? "db-as-text" : "db-as-grid"
                visible: !view.filtering
                flatStyle: true
                tabStyle: true
                selected: view.tabs.asText === modelData
                text: view.wide ? description : ""
                symbol: modelData ? "logs" : "tableGrid"
                description: modelData ? view.labels.dbText : view.labels.dbGrid
                onClicked: {
                    dataGrid.rememberScroll()
                    view.tabs.asText = modelData
                }
            }
        }
        Item {
            visible: !filter.visible
            Layout.fillWidth: true
            Layout.minimumWidth: 0
        }
        Search {
            id: filter
            objectName: "db-search-data"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            visible: view.wide || view.searching
            clearLabel: view.labels.clear
            placeholderText: view.labels.dbFilterRows
            text: view.tabs.needle
            onTextChanged: {
                if (!view.tabs.switching && text !== view.tabs.needle) {
                    view.tabs.cell = null
                    view.tabs.needle = text
                    view.tabs.scrollY = 0
                    view.tabs.textY = 0
                    if (text) {
                        view.searching = true
                    }
                }
            }
        }
        DeskButton {
            objectName: "db-toggle-filter"
            visible: !view.wide
            symbol: view.searching ? "close" : "search"
            description: view.labels.dbFilterRows
            flatStyle: true
            selected: view.searching
            onClicked: view.toggleSearch()
        }
        DeskButton {
            objectName: "db-toggle-where"
            visible: !view.inlineWhere && view.tabs.canPage && !view.filtering
            symbol: "filter"
            description: view.labels.dbShowWhere
            flatStyle: true
            selected: view.showWhere || !!view.tabs.condition
            onClicked: {
                view.showWhere = !view.showWhere
                if (view.showWhere) {
                    where.forceActiveFocus()
                }
            }
        }
        DeskButton {
            objectName: "db-copy-csv"
            visible: !view.filtering
            symbol: view.copied ? "check" : "copy"
            text: view.wide ? "CSV" : ""
            description: view.copied ? view.labels.dbCopied : view.labels.dbCopyCsv
            enabled: !!dataGrid.names.length
            flatStyle: true
            onClicked: {
                view.pane.host.reader.copy(dataGrid.csv())
                view.copied = true
                copyTimeout.restart()
            }
            Timer {
                id: copyTimeout
                interval: 1800
                onTriggered: view.copied = false
            }
        }
        DeskButton {
            objectName: "db-toggle-inspector"
            visible: !view.filtering
            text: view.separate ? view.labels.dbValue : ""
            selected: view.tabs.inspecting
            description: view.labels.dbValue + " · " + Commands.dbValue
            flatStyle: true
            symbol: "inspect"
            onClicked: view.tabs.inspecting = !view.tabs.inspecting
        }
    }
    RowLayout {
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumWidth: 0
        spacing: Skin.space.sm

        DbGrid {
            id: dataGrid
            visible: view.gridVisible
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumWidth: 0
            Layout.minimumHeight: Skin.sizes.field * 2 + Skin.space.lg
            result: view.db.result
            labels: view.labels
            needle: view.tabs.needle
            tabs: view.tabs
            onPicked: row => {
                view.tabs.cell = row
                view.tabs.inspecting = true
            }
        }
        Separator {
            visible: view.separate && view.tabs.inspecting
            vertical: true
            Layout.fillHeight: true
        }
        DbInspector {
            visible: view.tabs.inspecting
            Layout.preferredWidth: Skin.sizes.dbInspector
            Layout.alignment: Qt.AlignTop
            Layout.fillWidth: !view.separate
            Layout.minimumWidth: 0
            Layout.fillHeight: true
            pane: view.pane
            names: dataGrid.names
            onEdit: view.edit()
        }
    }
    DbPagination {
        visible: view.gridVisible
        db: view.db
        shown: dataGrid.visibleRows.length
    }
}
