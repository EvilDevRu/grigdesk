pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../theme"

Rectangle {
    id: pane
    required property var host
    required property var memory
    required property string page
    readonly property var nav: host.nav
    readonly property var labels: nav.labels
    readonly property var reader: host.reader
    readonly property var entry: host.entry
    readonly property bool dock: host.dock
    readonly property string prefix: dock ? "dock-" : "section-"

    property var query: null
    property var rows: feed
    property var feed: []
    property string profile: memory.profile || ""
    property bool fetching: false
    property string failure: ""
    property bool busy: fetching
    property string problem: failure
    property string hint: ""
    property string emptyLabel: labels.noRows
    property string searchLabel: labels.searchRows
    property bool showHeader: true
    property bool searchable: true
    property bool reloadable: true
    property string choice: ""
    property var choices: []
    property bool mounted: false
    readonly property var matches: rows.filter(row =>
        (row.title + " " + row.detail).toLowerCase().includes(search.text.trim().toLowerCase()))
    signal invoke(var row)
    signal reload()

    color: dock && !nav.cover ? Skin.colors.side : Skin.colors.base

    /**
     * Обновление читает только данные текущего экрана. Отложенная смена фильтра
     * не может отозвать запрос уже открытого в том же месте раздела.
     */
    function refresh() {
        if (!mounted || page !== host.page) {
            return
        }
        reader.reset()
        feed = []
        failure = ""
        fetching = !!query
        if (query) {
            reader.fetch(query)
        }
    }

    /**
     * Позицию восстанавливаем после раскладки и только в границах новых данных.
     * Даже при исчезновении части строк поиск остаётся доступен.
     */
    function restoreScroll() {
        if (!mounted || !list.count || !memory.offset) {
            return
        }
        list.forceLayout()
        const limit = Math.max(0, list.contentHeight - list.height)
        list.contentY = list.originY + Math.min(limit, memory.offset)
    }

    function reloadPage() {
        if (query) {
            memory.offset = Math.max(0, list.contentY - list.originY)
            refresh()
        } else {
            reload()
        }
    }
    onQueryChanged: {
        if (mounted) {
            Qt.callLater(refresh)
        }
    }
    Component.onCompleted: {
        search.text = memory.search || ""
        mounted = true
        refresh()
        Qt.callLater(restoreScroll)
    }
    Connections {
        target: pane.host
        function onLeaving() {
            pane.mounted = false
            pane.memory.search = search.text
            pane.memory.profile = pane.profile
            if (!pane.fetching) {
                pane.memory.offset = list.count ? Math.max(0, list.contentY - list.originY) : 0
            }
        }
    }
    Connections {
        target: pane.reader
        function onReceived(result) {
            if (!pane.mounted || !pane.fetching) {
                return
            }
            pane.fetching = false
            pane.failure = result.error || ""
            pane.feed = Array.from(result.rows || [])
            Qt.callLater(pane.restoreScroll)
        }
    }

    PanelHeader {
        id: header
        visible: pane.showHeader
        host: pane.host
        reloadable: pane.reloadable
        busy: pane.busy
        onReloadPage: pane.reloadPage()
    }
    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Skin.space.pageInset
        anchors.topMargin: (pane.showHeader ? header.height : 0) + Skin.space.headerGap
        anchors.bottomMargin: Skin.space.sm
        spacing: Skin.space.md

        GridLayout {
            id: filters
            visible: pane.searchable || !!pane.choice
            Layout.fillWidth: true
            columns: pane.width < Skin.limits.conversation ? 1 : 2
            rowSpacing: Skin.space.md
            columnSpacing: Skin.space.md

            Search {
                id: search
                objectName: pane.prefix + "search"
                visible: pane.searchable
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                placeholderText: pane.searchLabel
                clearLabel: pane.labels.clear
            }
            Choice {
                Layout.fillWidth: filters.columns === 1
                Layout.minimumWidth: 0
                visible: !!pane.choice
                label: pane.labels.project
                value: pane.choice
                items: pane.choices
                onPicked: id => pane.profile = id
            }
        }
        Caption {
            visible: !!pane.hint
            Layout.fillWidth: true
            text: pane.hint
            font.pixelSize: Skin.text.caption
            color: Skin.colors.muted
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        ListView {
            id: list
            objectName: pane.prefix + "list"
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            spacing: Skin.space.xs
            model: pane.matches
            ScrollBar.vertical: ScrollBar {}
            StateMessage {
                visible: !list.count
                anchors.centerIn: parent
                width: parent.width - Skin.space.xl
                labels: pane.labels
                busy: pane.busy
                failure: pane.problem
                filtered: !!search.text
                emptyText: pane.emptyLabel
            }
            delegate: AbstractButton {
                id: row
                required property int index
                required property var modelData
                objectName: pane.prefix + "row-" + index
                width: list.width - Skin.space.xs
                readonly property string command: modelData.command || "copy"
                property bool copied: false
                implicitHeight: Math.max(Skin.sizes.row,
                    contentItem.implicitHeight + verticalPadding * 2)
                horizontalPadding: Skin.space.lg
                verticalPadding: Skin.space.inlineGap
                enabled: !modelData.disabled
                Accessible.name: modelData.title + " · " + pane.labels[command]
                ToolTip.visible: hovered && !!ToolTip.text
                ToolTip.text: copied ? pane.labels.copied : pane.labels[command]
                ToolTip.delay: copied ? 0 : Skin.motion.action
                onClicked: {
                    if (command !== "copy") {
                        pane.invoke(modelData)
                    } else {
                        pane.reader.copy(modelData.title)
                        copied = true
                        resetCopy.restart()
                    }
                }
                Timer {
                    id: resetCopy
                    interval: Skin.motion.copied
                    onTriggered: row.copied = false
                }
                background: ActionSurface {
                    control: row
                    radius: Skin.radius.card
                    Separator {
                        visible: row.index < list.count - 1
                        x: row.horizontalPadding
                        width: parent.width - 2 * x
                        anchors.bottom: parent.bottom
                        anchors.bottomMargin: -Skin.space.micro
                    }
                }
                contentItem: RowLayout {
                    spacing: Skin.space.itemInset
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: Skin.space.xs
                        Caption {
                            Layout.fillWidth: true
                            text: row.modelData.title || pane.labels.unnamed
                            font.pixelSize: Skin.text.label
                            color: Skin.colors.ink
                            font.weight: Skin.text.medium
                            wrapMode: Text.Wrap
                            elide: Text.ElideNone
                        }
                        Caption {
                            Layout.fillWidth: true
                            visible: !!text
                            text: row.modelData.detail
                            color: Skin.colors.muted
                            wrapMode: Text.Wrap
                            elide: Text.ElideNone
                        }
                    }
                    Glyph {
                        name: row.command === "copy" ? row.copied ? "check" : "copy"
                            : row.modelData.symbol || "spark"
                        ink: row.copied ? Skin.colors.ok
                            : row.hovered ? Skin.colors.accent : Skin.colors.muted
                        size: Skin.sizes.iconSmall
                    }
                }
            }
        }
    }
}
