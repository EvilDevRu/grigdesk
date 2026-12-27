pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: panel
    objectName: "editor-git-panel"
    required property var session
    readonly property var labels: session.labels
    readonly property var git: session.git
    readonly property bool log: git.tab === "log"
    readonly property bool turn: git.tab === "turn"
    readonly property bool tree: session.desk.profile.gitTree
    readonly property bool remote: session.desk.localMode && !session.writing && !!git.snapshot
    readonly property var historyRows: git.historyPath || git.query.trim() ? git.entries : git.log
    // Над формой оставляем место для заголовка группы и файла, в дереве ещё для двух папок.
    // При меньшей высоте та же форма прокручивается вместе со списком изменений.
    readonly property int fixedHeight: Skin.sizes.bar + Skin.sizes.panelGroup + Skin.sizes.shortRow
        + (tree && git.count ? 2 * Skin.sizes.fileRow : 0)
        + formSlot.implicitHeight + 3 * Skin.sizes.border
        + (session.desk.localMode ? syncRow.implicitHeight + 2 * Skin.space.sm : 0)
    readonly property bool inlineForm: git.tab === "changes" && height < fixedHeight

    spacing: 0

    /**
     * Все изменившиеся строки лежат ниже нажатой папки. При замене
     * модели сохраняем видимое место и ограничиваем его новой высотой.
     */
    function toggle(row) {
        const offset = list.contentY - list.originY

        row.section.toggle(row.path)
        list.forceLayout()
        list.contentY = list.originY + Math.min(offset, Math.max(0, list.contentHeight - list.height))
    }

    /**
     * После смены модели ищем открытое сравнение по группе и полному пути.
     * Свёрнутые вручную папки остаются закрытыми даже для выбранного файла.
     */
    function revealReview() {
        const review = git.review

        if (!review) {
            return
        }

        const index = list.model.findIndex(row =>
            row.group === review.group && row.file?.path === review.path)

        if (index < 0) {
            return
        }

        list.forceLayout()
        // Пока дальняя строка не создана, ListView оценивает её положение
        // по средней высоте. Уточняем границы после создания самой строки.
        if (!list.itemAtIndex(index)) {
            list.positionViewAtIndex(index, ListView.Center)
        }

        list.positionViewAtIndex(index, ListView.Contain)
    }

    GitFileGroup {
        id: working
        group: "work"
        files: panel.git.work
        tree: panel.tree
    }
    GitFileGroup {
        id: staged
        group: "staged"
        files: panel.git.staged
        tree: panel.tree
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
            working.folded = new Set()
            staged.folded = new Set()
        }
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
            text: panel.labels.editorHistory
            selected: panel.log
            flatStyle: true
            onClicked: panel.git.logView()
        }
        DeskButton {
            objectName: "editor-git-view"
            visible: !panel.turn && (!panel.log || !!panel.git.detail)
            symbol: panel.tree ? "changes" : "tree"
            description: panel.tree ? panel.labels.editorShowList : panel.labels.editorShowTree
            flatStyle: true
            onClicked: {
                panel.session.desk.profile.gitTree = !panel.tree
                panel.revealReview()
            }
        }
        DeskButton {
            symbol: "refresh"
            flatStyle: true
            description: panel.labels.reload
            enabled: !panel.session.writing
            onClicked: panel.git.reload()
        }
    }
    Separator { Layout.fillWidth: true }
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
    ListView {
        id: list
        visible: !panel.turn
        objectName: "editor-git-files"
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.leftMargin: Skin.space.sm
        Layout.rightMargin: Skin.space.sm
        clip: true
        model: {
            if (panel.log) {
                if (panel.git.detail) {
                    return commits.rows
                }
                return panel.historyRows.map(commit => ({commit}))
            }
            if (!panel.git.count) {
                return []
            }
            return working.rows.concat(staged.rows)
        }
        ScrollBar.vertical: ScrollBar {}
        header: StateMessage {
            width: list.width
            height: list.count ? 0 : panel.inlineForm ? Skin.sizes.shortRow : list.height
            verticalAlignment: Text.AlignVCenter
            visible: !list.count
            labels: panel.labels
            failure: panel.git.failure
            busy: panel.session.status.busy || panel.session.history.busy || panel.git.pause.running
            emptyText: !panel.log ? labels.editorClean : panel.git.query.trim().length === 1
                ? labels.editorMinimum : panel.git.query ? labels.noMatch : labels.editorNoHistory
        }
        footer: Item {
            width: list.width
            height: panel.inlineForm ? formSlot.implicitHeight : 0
        }
        delegate: Loader {
            id: row
            required property var modelData
            readonly property real indent: Math.min((modelData.depth || 0) * Skin.space.xl, width / 4)
            width: list.width
            sourceComponent: modelData.commit ? logEntry : modelData.file ? change
                : modelData.dir ? folder : heading
            Component {
                id: heading
                DeskButton {
                    id: groupHeader
                    readonly property bool work: row.modelData.section.group === "work"
                    readonly property var totals: row.modelData.section.totals

                    objectName: "editor-group-" + row.modelData.section.group
                    height: Skin.sizes.panelGroup
                    rightPadding: stats.implicitWidth + Skin.space.lg
                    text: (work ? panel.labels.editorWork : panel.labels.editorStaged)
                        + "  " + row.modelData.count
                    description: text + "\n" + panel.labels.editorLineTotals
                        .replace("{added}", totals.added).replace("{removed}", totals.removed)
                    symbol: row.modelData.open ? "arrow" : "right"
                    iconSize: Skin.sizes.iconArrow
                    flatStyle: true
                    alignLeft: true
                    ink: Skin.colors.ink
                    onClicked: panel.toggle(row.modelData)

                    Row {
                        id: stats
                        anchors.right: parent.right
                        anchors.rightMargin: Skin.space.md
                        anchors.verticalCenter: parent.verticalCenter
                        spacing: Skin.space.md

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
                    implicitWidth: list.width
                    entry: row.modelData
                    indent: row.indent
                    objectName: "editor-folder-" + entry.section.group + "-" + entry.path
                    mark: String(entry.count)
                    onClicked: panel.toggle(entry)
                }
            }
            Component {
                id: change
                ChangeRow {
                    implicitWidth: list.width
                    session: panel.session
                    file: row.modelData.file
                    group: row.modelData.group
                    tree: panel.tree
                    indent: row.indent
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
