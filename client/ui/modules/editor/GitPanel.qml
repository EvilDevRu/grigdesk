pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: panel
    objectName: "editor-git-panel"
    required property var session
    readonly property var labels: session.labels
    readonly property var git: session.git
    readonly property bool log: git.tab === "log"
    readonly property bool turn: git.tab === "turn"
    readonly property bool changes: git.tab === "changes"
    readonly property alias menu: menu
    readonly property alias patch: patch
    property alias filtering: controls.filtering
    readonly property bool tree: session.desk.profile.gitTree
    readonly property bool remote: session.desk.localMode && !session.writing && !!git.snapshot
    readonly property var historyRows: git.historyPath || git.query.trim() ? git.entries : git.log
    // Над формой оставляем место для заголовка группы и файла, в дереве ещё для двух папок.
    // При меньшей высоте та же форма прокручивается вместе со списком изменений.
    readonly property int fixedHeight: Skin.sizes.bar + Skin.sizes.panelGroup + Skin.sizes.shortRow
        + (tree && git.count ? 2 * Skin.sizes.fileRow : 0)
        + (controls.visible ? controls.implicitHeight : 0)
        + formSlot.implicitHeight + 3 * Skin.sizes.border
        + (session.desk.localMode ? syncRow.implicitHeight + 2 * Skin.space.sm : 0)
    readonly property bool inlineForm: git.tab === "changes" && height < fixedHeight

    spacing: 0

    GitSelection {
        id: selection
        git: panel.git
        tree: panel.tree
    }
    GitActions {
        id: operations
        session: panel.session
    }
    GitMenu {
        id: menu
        selection: selection
        actions: operations
        patch: patch
    }
    GitPatch {
        id: patch
        session: panel.session
    }
    GitFileGroup {
        id: commits
        group: "commits"
        files: panel.git.detail?.files || []
        tree: panel.tree
        onFilesChanged: folded = new Set()
    }
    Connections {
        target: panel.session
        function onReset() {
            menu.close()
            patch.close()
            panel.filtering = false
            selection.reset()
        }
    }
    Connections {
        target: panel.git
        function onBeforeReload() {
            if (panel.changes && !list.atYBeginning) {
                list.remember()
            }
        }
        function onSnapshotChanged() {
            menu.close()
            selection.clear()
        }
        function onTabChanged() {
            selection.clear()
        }
    }

    /**
     * Esc действует внутри Git до выхода из боковой панели.
     * Поиск и выбор никогда не перехватывают ввод в сообщении коммита.
     */
    function back() {
        if (!changes) {
            return false
        }
        if (selection.count) {
            selection.clear()
            return true
        }
        if (filtering) {
            filtering = false
            return true
        }
        return false
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.md
        Layout.rightMargin: Skin.space.md
        Layout.preferredHeight: Skin.sizes.bar
        spacing: Skin.space.xs
        DeskButton {
            objectName: "editor-changes"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            leftPadding: Skin.space.xs
            font.pixelSize: Skin.text.caption
            text: panel.labels.editorDiff
            selected: panel.git.tab === "changes"
            flatStyle: true
            onClicked: panel.git.tab = "changes"
        }
        DeskButton {
            objectName: "editor-turn-filter"
            visible: !!panel.git.turn
            symbol: "spark"
            description: panel.labels.editorTurn
            selected: panel.turn
            flatStyle: true
            onClicked: panel.git.tab = "turn"
        }
        DeskButton {
            objectName: "editor-log"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            leftPadding: Skin.space.xs
            font.pixelSize: Skin.text.caption
            text: panel.labels.editorHistory
            selected: panel.log
            flatStyle: true
            onClicked: panel.git.logView()
        }
        DeskButton {
            objectName: "editor-filter-changes"
            Layout.preferredWidth: Skin.sizes.fileRow
            visible: panel.changes
            symbol: "filter"
            description: panel.labels.editorFilter
            selected: panel.filtering
            flatStyle: true
            onClicked: panel.filtering = !panel.filtering
        }
        DeskButton {
            objectName: "editor-git-view"
            Layout.preferredWidth: Skin.sizes.fileRow
            visible: !panel.turn && (!panel.log || !!panel.git.detail)
            symbol: panel.tree ? "changes" : "tree"
            description: panel.tree ? panel.labels.editorShowList : panel.labels.editorShowTree
            flatStyle: true
            onClicked: {
                panel.session.desk.profile.gitTree = !panel.tree
                const review = panel.git.review
                if (review) {
                    list.revealFile(row => row.group === review.group && row.file.path === review.path)
                }
            }
        }
        DeskButton {
            Layout.preferredWidth: Skin.sizes.fileRow
            symbol: "refresh"
            flatStyle: true
            description: panel.labels.reload
            enabled: !panel.session.writing
            onClicked: panel.git.reload()
        }
    }
    Separator { Layout.fillWidth: true }
    GitChangeBar {
        id: controls
        menu: menu
        list: list
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.sm
        Layout.rightMargin: Skin.space.sm
    }
    TurnPanel {
        Layout.fillWidth: true
        Layout.fillHeight: true
        visible: panel.turn
        session: panel.session
    }
    RowLayout {
        visible: panel.log && !panel.git.historyPath && !panel.git.detail
        Layout.fillWidth: true
        Layout.margins: Skin.space.sm
        spacing: Skin.space.sm
        Search {
            objectName: "editor-filter-log"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            maximumLength: 200
            clearLabel: panel.labels.clear
            placeholderText: panel.labels.editorCommitSearch
            text: panel.git.query
            onTextChanged: {
                if (text !== panel.git.query) {
                    panel.git.searchLog(text)
                }
            }
        }
        DeskButton {
            objectName: "editor-log-branches"
            symbol: "branch"
            description: panel.labels.editorBranches
            flatStyle: true
            enabled: !panel.session.writing
            onClicked: panel.session.surface.branches.show()
        }
    }
    RowLayout {
        visible: panel.log && (!!panel.git.historyPath || !!panel.git.detail)
        Layout.fillWidth: true
        Layout.margins: Skin.space.sm
        spacing: Skin.space.sm
        DeskButton {
            symbol: "back"
            flatStyle: true
            description: panel.labels.back
            onClicked: panel.git.logView()
        }
        Caption {
            Layout.fillWidth: true
            elide: Text.ElideMiddle
            text: panel.git.historyPath || panel.git.commit?.subject || ""
            font.weight: Skin.text.strong
        }
    }
    GitFileList {
        id: list
        readonly property ListAnchor anchor: ListAnchor { view: list }

        /**
         * При смене снимка возвращаем первую уцелевшую строку к тому же
         * краю окна. Сохраняем строки как ключи сразу, поскольку после
         * обновления модель ListView уже обращается к новому снимку.
         */
        function remember() {
            const position = anchor.capture()
            if (!position) {
                return
            }

            const key = row => row.section.kind + "/" + selection.key(row)
            const previous = model.slice(position.index).map(key)
            const root = panel.session.root
            Qt.callLater(() => {
                if (!panel.changes || panel.session.root !== root || !count) {
                    return
                }

                const indices = new Map(model.map((row, i) => [key(row), i]))
                for (const name of previous) {
                    const index = indices.get(name)
                    if (index !== undefined) {
                        forceLayout()
                        anchor.restore(index, position)
                        return
                    }
                }
                positionViewAtEnd()
            })
        }

        Keys.onPressed: event => {
            if (panel.changes && event.matches(StandardKey.SelectAll)) {
                selection.all(currentItem?.modelData.section)
                event.accepted = true
            } else if (panel.changes && Commands.contextMenu(event) && currentItem) {
                currentItem.openMenu()
                event.accepted = true
            }
        }
        visible: !panel.turn
        objectName: "editor-git-files"
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.leftMargin: Skin.space.sm
        Layout.rightMargin: Skin.space.sm
        model: {
            if (panel.log) {
                if (panel.git.detail) {
                    return commits.rows
                }
                return panel.historyRows.map(commit => ({commit}))
            }
            return selection.rows
        }
        header: StateMessage {
            width: list.width
            height: list.count ? 0 : panel.inlineForm ? Skin.sizes.shortRow : list.height
            verticalAlignment: Text.AlignVCenter
            visible: !list.count
            labels: panel.labels
            failure: panel.git.failure
            busy: panel.session.status.busy || panel.session.history.busy || panel.git.pause.running
            filtered: panel.changes && !!selection.term
            emptyText: !panel.log ? labels.editorClean : panel.git.query.trim().length === 1
                ? labels.editorMinimum : panel.git.query ? labels.noMatch : labels.editorNoHistory
        }
        footer: Item {
            width: list.width
            height: panel.inlineForm ? formSlot.implicitHeight : 0
        }
        delegate: Loader {
            id: row
            required property int index
            required property var modelData
            readonly property real indent: Math.min((modelData.depth || 0) * Skin.space.xl, width / 4)
            width: list.width
            sourceComponent: modelData.commit ? logEntry : modelData.file ? change
                : modelData.dir ? folder : heading

            function openMenu() {
                tools.show(Qt.point(width / 2, height / 2), true)
            }

            GitRowActions {
                id: tools
                z: 1
                anchors.fill: parent
                row: row.modelData
                position: row.index
                button: row.item
                menu: menu
                list: list
            }
            Component {
                id: heading
                DeskButton {
                    id: groupHeader
                    readonly property var totals: row.modelData.section.totals

                    objectName: "editor-group-" + row.modelData.section.kind
                    height: Math.max(Skin.sizes.panelGroup, Skin.sizes.button)
                    rightPadding: stats.implicitWidth + tools.reserve + Skin.space.sm
                    text: row.modelData.section.title
                    description: text + "  " + row.modelData.count + "\n" + panel.labels.editorLineTotals
                        .replace("{added}", totals.added).replace("{removed}", totals.removed)
                    symbol: row.modelData.open ? "arrow" : "right"
                    iconSize: Skin.sizes.iconArrow
                    flatStyle: true
                    alignLeft: true
                    ink: Skin.colors.ink
                    selected: tools.marked
                    onClicked: tools.activate()

                    Row {
                        id: stats
                        anchors.right: parent.right
                        anchors.rightMargin: tools.reserve
                        anchors.verticalCenter: parent.verticalCenter
                        spacing: Skin.space.sm

                        Caption {
                            text: row.modelData.count
                            color: Skin.colors.soft
                            rightPadding: Skin.space.sm
                            font.pixelSize: Skin.text.caption
                            font.weight: Skin.text.strong
                        }
                        Caption {
                            objectName: groupHeader.objectName + "-add"
                            text: "+" + groupHeader.totals.added
                            color: groupHeader.totals.added ? Skin.colors.ok : Skin.colors.muted
                            font.pixelSize: Skin.text.caption
                            font.weight: Skin.text.strong
                        }
                        Caption {
                            objectName: groupHeader.objectName + "-del"
                            text: "−" + groupHeader.totals.removed
                            color: groupHeader.totals.removed ? Skin.colors.warn : Skin.colors.muted
                            font.pixelSize: Skin.text.caption
                            font.weight: Skin.text.strong
                        }
                    }
                }
            }
            Component {
                id: folder
                FileTreeRow {
                    readonly property int selectedFiles: selection.selectedCount(entry)
                    implicitWidth: list.width
                    entry: row.modelData
                    indent: row.indent
                    objectName: "editor-folder-" + entry.section.kind + "-" + entry.path
                    rightPadding: tools.reserve
                    chosen: tools.marked
                    mark: selectedFiles && !chosen ? selectedFiles + "/" + entry.count : String(entry.count)
                    onClicked: tools.activate()
                }
            }
            Component {
                id: change
                ChangeRow {
                    implicitWidth: list.width
                    session: panel.session
                    file: row.modelData.file
                    group: row.modelData.group
                    kind: row.modelData.section.kind
                    tree: panel.tree
                    indent: row.indent
                    rightPadding: tools.reserve
                    marked: tools.marked
                    onClicked: tools.activate()
                }
            }
            Component {
                id: logEntry
                ItemDelegate {
                    id: entry
                    readonly property var commit: row.modelData.commit
                    objectName: "editor-commit-" + commit.hash
                    height: Skin.sizes.row
                    padding: Skin.space.md
                    onClicked: panel.git.showCommit(commit)
                    background: ActionSurface { control: entry }
                    contentItem: ColumnLayout {
                        spacing: Skin.space.xs
                        Caption {
                            Layout.fillWidth: true
                            text: entry.commit.subject
                            font.weight: Skin.text.medium
                        }
                        RowLayout {
                            spacing: Skin.space.md
                            Glyph {
                                size: Skin.sizes.iconDetail
                                name: "commit"
                                ink: Skin.colors.accent
                            }
                            Caption {
                                text: entry.commit.hash.slice(0, 9)
                                color: Skin.colors.accent
                                font.pixelSize: Skin.text.caption
                            }
                            Caption {
                                Layout.fillWidth: true
                                text: entry.commit.when || ""
                                color: Skin.colors.muted
                                font.pixelSize: Skin.text.caption
                            }
                        }
                    }
                }
            }
        }
    }
    Separator { Layout.fillWidth: true }
    Item {
        id: formSlot
        Layout.fillWidth: true
        implicitHeight: form.implicitHeight + 2 * Skin.space.md
        visible: panel.git.tab === "changes" && form.parent === formSlot
        CommitBox {
            id: form
            readonly property Item slot: panel.inlineForm && list.footerItem ? list.footerItem : formSlot
            onSlotChanged: {
                if (moveTo(slot) && panel.inlineForm) {
                    Qt.callLater(list.positionViewAtEnd)
                }
            }
            anchors.fill: parent
            anchors.margins: Skin.space.md
            session: panel.session
        }
    }
    Separator {
        visible: formSlot.visible
        Layout.fillWidth: true
    }
    RowLayout {
        id: syncRow
        visible: panel.session.desk.localMode
        Layout.fillWidth: true
        Layout.margins: Skin.space.sm
        spacing: 0
        Repeater {
            model: [
                ["fetch", "editorFetch", "refresh"],
                ["pull", "editorPull", "down"],
                ["push", "editorPush", "up"]
            ]
            DeskButton {
                required property var modelData
                objectName: "editor-" + modelData[0]
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                symbol: modelData[2]
                text: modelData[0]
                description: panel.labels[modelData[1]]
                enabled: panel.remote && (modelData[0] !== "pull" || !panel.session.files.dirty)
                flatStyle: true
                onClicked: panel.git.confirm(modelData[0], modelData[1])
            }
        }
    }
}
