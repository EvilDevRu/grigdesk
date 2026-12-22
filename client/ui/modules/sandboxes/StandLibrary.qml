pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: library
    required property var pane
    readonly property var view: pane.view
    readonly property var session: pane.session
    readonly property var labels: pane.labels
    readonly property bool shortView: height < Skin.limits.shortList
    property var anchor: pane.memory.anchor || null
    readonly property bool empty: !view.visible.length
    color: Skin.colors.side
    clip: true

    function focusSearch() {
        search.forceActiveFocus()
        search.selectAll()
    }

    /**
     * Заголовки групп меняют высоту делегатов, поэтому оценка originY плавает.
     * Запоминаем верхнюю видимую строку и точное смещение внутри неё.
     */
    function position() {
        if (list.atYBeginning) {
            return null
        }
        const index = list.indexAt(Skin.space.md, list.contentY)
        const item = index >= 0 ? list.itemAtIndex(index) : null
        if (!item || !view.visible[index]) {
            return anchor
        }

        return {
            key: view.visible[index].key,
            offset: list.contentY - item.y
        }
    }

    /**
     * При возврате из шапки список может быть прокручен к другому проекту.
     * Запоминаем новую точку после показа строки выбранного задания.
     */
    function scrollToSelection() {
        const index = view.visible.findIndex(row => row.key === view.selected)
        if (index >= 0) {
            list.positionViewAtIndex(index, ListView.Contain)
            anchor = position()
        }
    }

    /**
     * Сначала просим ListView создать нужный делегат, затем уточняем координату.
     * У конца списка сам ListView ограничивает прокрутку высотой видимой области.
     */
    function restore() {
        if (!pane.mounted || !list.count || list.moving) {
            return
        }
        list.forceLayout()
        const index = anchor ? view.visible.findIndex(row => row.key === anchor.key) : -1
        if (index < 0) {
            list.positionViewAtBeginning()
            return
        }
        list.positionViewAtIndex(index, ListView.Beginning)
        const item = list.itemAtIndex(index)
        if (item && !list.atYEnd) {
            list.contentY = item.y + Math.min(anchor.offset, item.height - 1)
            list.returnToBounds()
        }
    }

    Connections {
        target: library.view
        function onVisibleChanged() {
            Qt.callLater(library.restore)
        }
        function onSearchChanged() {
            library.anchor = null
            search.text = library.view.search
        }
        function onProjectChanged() {
            library.anchor = null
        }
        function onFilterChanged() {
            library.anchor = null
        }
        function onRecentChanged() {
            library.anchor = null
        }
    }

    ColumnLayout {
        id: column
        anchors.fill: parent
        spacing: 0

        ColumnLayout {
            Layout.fillWidth: true
            Layout.margins: Skin.space.pageInset
            Layout.topMargin: Skin.space.headerGap
            Layout.bottomMargin: Skin.space.md
            spacing: Skin.space.md
            RowLayout {
                id: searchLine
                Layout.fillWidth: true
                spacing: Skin.space.md

                Search {
                    id: search
                    objectName: "section-search"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    clearLabel: library.labels.clear
                    fullHint: library.labels.sandboxSearch
                    shortHint: library.labels.searchRows
                    text: library.view.search
                    onTextChanged: library.view.search = text
                    onAccepted: {
                        if (library.view.current) {
                            library.pane.select(library.view.current)
                        }
                    }
                }
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: library.width < Skin.limits.narrowBar ? Skin.space.xs : Skin.space.md
                Choice {
                    objectName: "sandbox-project"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    items: library.view.projects
                    label: library.labels.project
                    value: library.view.project
                    onPicked: id => library.view.project = id
                }
                Choice {
                    objectName: "sandbox-status"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    items: library.view.filters
                    label: library.labels.sandboxAll
                    value: library.view.filter
                    onPicked: id => library.view.filter = id
                }
            }
            Caption {
                Layout.fillWidth: true
                visible: library.view.recent && !library.shortView
                text: library.labels.sandboxHistory
                font.pixelSize: Skin.text.label
                font.weight: Skin.text.strong
            }
            Caption {
                Layout.fillWidth: true
                visible: !!library.session.data && !library.view.allowed.length
                text: library.labels.sandboxNoProfiles
                wrapMode: Text.Wrap
                elide: Text.ElideNone
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
            }
        }

        ListView {
            id: list
            objectName: "section-list"
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            clip: true
            model: library.view.visible
            currentIndex: -1
            cacheBuffer: 0
            boundsBehavior: Flickable.StopAtBounds
            onMovementEnded: library.anchor = library.position()
            ScrollBar.vertical: ScrollBar {}
            delegate: Column {
                id: group
                required property int index
                required property var modelData
                readonly property var row: modelData
                readonly property bool first: !library.view.recent && (!index
                    || library.view.visible[index - 1]?.profile !== row.profile)
                width: ListView.view.width
                RowLayout {
                    visible: group.first
                    x: Skin.space.md
                    width: parent.width - x * 2
                    height: Skin.sizes.panelGroup
                    spacing: Skin.space.md
                    Avatar {
                        project: group.row.profile
                        title: group.row.project
                        icon: library.view.catalog.project(project)?.icon || ""
                        size: Skin.sizes.avatarGroup
                    }
                    Caption {
                        Layout.fillWidth: true
                        text: group.row.project
                        color: Skin.colors.soft
                        font.pixelSize: Skin.text.label
                        font.weight: Skin.text.strong
                    }
                    Caption {
                        readonly property int slots: new Set(library.view.stands.filter(r =>
                            r.profile === group.row.profile && r.entry?.slot != null)
                            .map(r => r.entry.slot)).size
                        visible: slots > 0
                        text: library.labels.sandboxSlots.replace("{n}", slots)
                        color: Skin.colors.muted
                        font.pixelSize: Skin.text.caption
                    }
                }
                StandRow {
                    objectName: "sandbox-row-" + group.row.task
                    width: parent.width
                    row: group.row
                    view: library.view
                    selected: library.pane.split && library.view.current?.key === group.row.key
                    onClicked: library.pane.select(row)
                }
            }
            EmptyList {
                anchors.fill: parent
                anchors.leftMargin: Skin.space.md
                anchors.rightMargin: Skin.space.md
                visible: library.empty
                labels: library.labels
                emptyText: library.view.recent ? library.labels.sandboxNoHistory : library.labels.sandboxEmpty
                filtered: library.view.filtered
                busy: !library.session.data && library.session.fetching
                failure: library.session.failure
                actionName: "sandbox-empty-action"
                actionText: failure ? library.labels.retry : filtered ? library.labels.reset : ""
                onTriggered: {
                    if (failure) {
                        library.session.refresh(true)
                    } else {
                        library.view.reset()
                    }
                }
            }
        }

        Separator {
            visible: !library.shortView
            Layout.fillWidth: true
        }
        DeskButton {
            objectName: "sandbox-history"
            parent: library.shortView ? searchLine : column
            Layout.fillWidth: !library.shortView
            Layout.margins: library.shortView ? 0 : Skin.space.md
            flatStyle: true
            alignLeft: !library.shortView
            symbol: library.view.recent ? "back" : "history"
            description: library.view.recent ? library.labels.sandboxes
                : library.labels.sandboxHistory + "  ·  " + library.view.history.length
            text: library.shortView ? "" : description
            visible: library.view.recent || library.view.history.length > 0
            ink: Skin.colors.soft
            onClicked: library.pane.switchList()
        }
    }
}
