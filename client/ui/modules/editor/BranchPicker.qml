pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: dialog
    required property var session
    readonly property var labels: session.labels
    readonly property var git: session.git
    readonly property string query: field.text.trim().toLowerCase()
    readonly property var copies: session.trees.filter(tree => tree.path !== session.root)
    readonly property var rows: choices(copies, branches, query)
    property var branches: []
    property string failure: ""
    targetHeight: Skin.limits.shortSheet
    targetWidth: Skin.limits.sheet

    /**
     * Копия с открытой веткой получает собственную строку. В других ветках
     * можно посмотреть последний коммит без перевода checkout и запуска команд стенда.
     */
    function choices(trees, refs, needle) {
        const paths = new Set(trees.map(t => t.path))
        const copies = trees.map(t => ({name: t.branch || t.name, path: t.path}))
        const tips = refs.filter(r => !r.current && !paths.has(r.occupied))
        return copies.concat(tips).filter(row => !needle
            || [row.name, row.path, row.commit].join(" ").toLowerCase().includes(needle))
    }

    /**
     * Каталог веток доступен в основной папке. Для дополнительного дерева
     * сервер отдаёт остальные рабочие копии и общую точку с основной веткой.
     */
    function show() {
        branches = []
        failure = ""
        field.clear()
        open()
        session.reloadTrees()
        if (session.tree?.main) {
            session.request(session.palette, "branches", {}, result => branches = result,
                reason => failure = reason)
        }
        field.forceActiveFocus()
    }

    /**
     * У копии есть точный путь и собственный набор вкладок. Запись без пути
     * даёт право только на чтение выбранного коммита.
     */
    function choose(row) {
        if (!row) {
            return
        }
        close()
        if (row.path) {
            session.change(() => session.selectRepo(session.repo, row.path))
        } else {
            git.showCommit({hash: row.commit, subject: row.name})
        }
    }

    onClosed: session.palette.reset()

    contentItem: ColumnLayout {
        spacing: Skin.space.md
        RowLayout {
            Glyph {
                name: "branch"
                ink: Skin.colors.ok
            }
            Caption {
                Layout.fillWidth: true
                text: dialog.git.branch
                font.pixelSize: Skin.text.title
                font.weight: Skin.text.strong
            }
            DeskButton {
                flatStyle: true
                symbol: "close"
                description: dialog.labels.close
                onClicked: dialog.close()
            }
        }
        Caption {
            Layout.fillWidth: true
            text: dialog.session.root
            wrapMode: Text.Wrap
            maximumLineCount: 2
            elide: Text.ElideMiddle
            font.pixelSize: Skin.text.caption
            color: Skin.colors.muted
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.sm
            DeskButton {
                objectName: "editor-branch-diff"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                symbol: "split"
                text: dialog.labels.editorBranchDiff
                description: dialog.labels.editorBranchHint
                onClicked: {
                    dialog.close()
                    dialog.git.wholeBranch()
                }
            }
            DeskButton {
                symbol: "folder"
                description: dialog.labels.editorOptions
                onClicked: {
                    dialog.close()
                    dialog.session.surface.scope.open()
                }
            }
        }
        Search {
            id: field
            objectName: "editor-branch-filter"
            clearOnEscape: false
            Layout.fillWidth: true
            placeholderText: dialog.labels.editorBranches
            clearLabel: dialog.labels.clear
            onTextChanged: list.currentIndex = 0
            onAccepted: dialog.choose(dialog.rows[list.currentIndex])
            Keys.onDownPressed: list.incrementCurrentIndex()
            Keys.onUpPressed: list.decrementCurrentIndex()
        }
        ListView {
            id: list
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            model: dialog.rows
            ScrollBar.vertical: ScrollBar {}
            StateMessage {
                visible: !list.count
                anchors.centerIn: parent
                width: parent.width
                labels: dialog.labels
                failure: dialog.failure
                busy: dialog.session.palette.busy || dialog.session.registry.busy
                emptyText: field.text ? dialog.labels.noMatch : dialog.labels.editorNoBranches
            }
            delegate: ItemDelegate {
                id: row
                required property int index
                required property var modelData
                objectName: "editor-branch-row-" + index
                width: list.width
                height: Skin.sizes.row
                padding: Skin.space.md
                onClicked: dialog.choose(modelData)
                background: ActionSurface {
                    control: row
                    selected: row.ListView.isCurrentItem
                }
                contentItem: RowLayout {
                    spacing: Skin.space.md
                    Glyph {
                        name: row.modelData.path ? "folder" : "commit"
                        ink: row.modelData.path ? Skin.colors.accent : Skin.colors.muted
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: Skin.space.micro
                        Caption {
                            Layout.fillWidth: true
                            text: row.modelData.name
                            font.weight: Skin.text.strong
                        }
                        Caption {
                            Layout.fillWidth: true
                            color: Skin.colors.muted
                            font.pixelSize: Skin.text.caption
                            text: row.modelData.path || dialog.labels.editorBranchCommit
                                + "  " + (row.modelData.commit || "").slice(0, 10)
                            elide: Text.ElideMiddle
                        }
                    }
                    Glyph {
                        name: "right"
                        ink: Skin.colors.muted
                    }
                }
            }
        }
    }
}
