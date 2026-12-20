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
    property bool searchable: true
    property bool reloadable: true
    property bool grouped: false
    property bool avatars: false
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

    Separator {
        visible: pane.dock
        width: parent.width
        y: Skin.sizes.heading - Skin.sizes.border
    }
    ColumnLayout {
        anchors.centerIn: parent
        width: Math.min(840, parent.width - (parent.width > Skin.limits.panel ? 64 : 28))
        height: parent.height - 12
        spacing: Skin.space.lg
        RowLayout {
            Layout.preferredHeight: Skin.sizes.heading - 6
            Layout.rightMargin: Math.max(0, pane.host.frameInset
                - (pane.width - parent.width) / 2 + Skin.space.md)
            spacing: Skin.space.hairline
            Glyph {
                visible: !pane.dock
                name: pane.entry?.symbol || ""
                ink: Skin.colors.accent
                Layout.rightMargin: Skin.space.xs
                size: Skin.sizes.iconTitle
            }
            Caption {
                Layout.fillWidth: true
                text: pane.entry?.title || ""
                font.pixelSize: Skin.text.panelTitle
                font.weight: Skin.text.strong
                wrapMode: Text.Wrap
                maximumLineCount: 2
            }
            DeskButton {
                objectName: pane.prefix + "refresh"
                flatStyle: true
                visible: pane.reloadable
                symbol: "refresh"
                description: pane.labels.reload
                enabled: !pane.busy && !pane.nav.loading
                onClicked: pane.reloadPage()
            }
            DeskButton {
                objectName: pane.prefix + "detach"
                visible: pane.dock && !Skin.touch && (!pane.nav.phone || pane.nav.detached)
                symbol: pane.nav.detached ? "panel" : "detach"
                description: pane.nav.detached ? pane.labels.attachDock : pane.labels.detach
                flatStyle: true
                onClicked: {
                    pane.nav.expanded = false
                    pane.nav.detached = !pane.nav.detached
                }
            }
            DeskButton {
                objectName: pane.prefix + "expand"
                visible: pane.dock && !pane.nav.detached && pane.nav.desk.logicalWidth >= Skin.limits.dock
                symbol: pane.nav.expanded ? "restore" : "maximize"
                description: pane.nav.expanded ? pane.labels.restoreDock : pane.labels.expandDock
                flatStyle: true
                onClicked: pane.nav.expanded = !pane.nav.expanded
            }
            DeskButton {
                objectName: pane.prefix + "close"
                visible: !pane.host.frameInset
                symbol: "close"
                description: pane.labels.close
                flatStyle: true
                onClicked: {
                    if (pane.dock) {
                        pane.nav.closeTool()
                    } else {
                        pane.nav.section = "chats"
                    }
                }
            }
        }
        Choice {
            Layout.fillWidth: true
            visible: !!pane.choice
            label: pane.labels.project
            value: pane.choice
            items: pane.choices
            onPicked: id => pane.profile = id
        }
        Search {
            id: search
            objectName: pane.prefix + "search"
            visible: pane.searchable
            Layout.fillWidth: true
            Layout.topMargin: Skin.space.tool
            placeholderText: pane.searchLabel
            clearLabel: pane.labels.clear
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
            delegate: Column {
                id: group
                required property int index
                required property var modelData
                readonly property bool repo: pane.grouped
                width: list.width - 4
                RowLayout {
                    visible: group.repo && (!group.index
                        || pane.matches[group.index - 1]?.project !== group.modelData.project)
                    height: Skin.sizes.panelGroup
                    width: parent.width
                    spacing: Skin.space.md
                    Avatar {
                        objectName: pane.prefix + "groupAvatar-" + group.index
                        project: group.modelData.project || ""
                        title: group.modelData.detail || ""
                        icon: visible ? group.modelData.projectIcon || "" : ""
                        size: Skin.sizes.avatarGroup
                    }
                    Caption {
                        Layout.fillWidth: true
                        text: group.modelData.detail || ""
                        font.weight: Skin.text.strong
                    }
                }
                AbstractButton {
                    id: row
                    readonly property var modelData: group.modelData
                    readonly property bool current: !!modelData.current
                    objectName: pane.prefix + "row-" + group.index
                    readonly property string command: modelData.command || "copy"
                    property bool copied: false
                    width: group.width
                    implicitHeight: Math.max(group.repo ? Skin.sizes.field : Skin.sizes.row,
                        contentItem.implicitHeight + verticalPadding * 2)
                    horizontalPadding: Skin.space.lg
                    verticalPadding: group.repo ? Skin.space.sm : Skin.space.inlineGap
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
                        selected: row.current
                    }
                    contentItem: RowLayout {
                        spacing: Skin.space.itemInset
                        Glyph {
                            visible: group.repo
                            name: "folder"
                            ink: row.current ? Skin.colors.accent : Skin.colors.muted
                            size: Skin.sizes.iconSmall
                        }
                        Avatar {
                            objectName: pane.prefix + "rowAvatar-" + group.index
                            visible: pane.avatars
                            project: row.modelData.project || ""
                            title: row.modelData.title || ""
                            icon: visible ? row.modelData.projectIcon || "" : ""
                            size: Skin.sizes.avatarRow
                        }
                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: Skin.space.xs
                            Caption {
                                Layout.fillWidth: true
                                text: row.modelData.title || pane.labels.unnamed
                                font.pixelSize: group.repo ? Skin.text.body : Skin.text.label
                                color: row.current ? Skin.colors.accent : Skin.colors.ink
                                font.weight: group.repo ? Skin.text.regular : Skin.text.medium
                                wrapMode: Text.Wrap
                                elide: Text.ElideNone
                            }
                            Caption {
                                Layout.fillWidth: true
                                visible: !group.repo && !!text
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
}
