pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: panel
    required property var session
    readonly property var labels: session.labels
    readonly property var git: session.git
    readonly property var groups: git.turn?.groups || []
    readonly property var rows: sections(groups)
    readonly property var working: new Map(groups.length ? git.work.map(file => [file.path, file]) : [])
    readonly property var indexed: new Map(groups.length ? git.staged.map(file => [file.path, file]) : [])
    spacing: Skin.space.sm

    /**
     * Путь входит в список один раз независимо от состояния индекса.
     * Порядок копий и файлов задаёт ответ, статус Git относится только к активной копии.
     */
    function sections(groups) {
        const result = []

        for (const tree of groups) {
            for (const path of tree.paths) {
                result.push({
                    tree,
                    path,
                    first: path === tree.paths[0]
                })
            }
        }

        return result
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.lg
        Layout.rightMargin: Skin.space.sm
        spacing: Skin.space.sm
        Caption {
            Layout.fillWidth: true
            text: panel.labels.editorTurnCount.replace("{count}", panel.rows.length)
            font.weight: Skin.text.strong
        }
        DeskButton {
            symbol: "close"
            description: panel.labels.editorTurnClear
            flatStyle: true
            onClicked: {
                panel.git.tab = "changes"
                panel.git.turn = null
            }
        }
    }
    Caption {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.lg
        Layout.rightMargin: Skin.space.lg
        text: panel.labels.editorTurnHint + (panel.git.turn?.unmapped
            ? " " + panel.labels.editorTurnMissing : "")
        font.pixelSize: Skin.text.caption
        color: Skin.colors.muted
        wrapMode: Text.Wrap
    }
    ListView {
        id: list
        objectName: "editor-turn-files"
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.margins: Skin.space.sm
        clip: true
        model: panel.rows
        readonly property string selectedPath: panel.git.review?.path
            || panel.session.files.current?.path || ""
        currentIndex: panel.rows.findIndex(row => row.tree.root === panel.session.root
            && row.path === selectedPath)
        highlightMoveDuration: 0
        ScrollBar.vertical: ScrollBar {}
        delegate: ColumnLayout {
            id: row
            required property var modelData
            readonly property var tree: modelData.tree
            readonly property string path: modelData.path
            readonly property bool active: tree.root === panel.session.root
            readonly property var changes: active ? [
                {
                    group: "work",
                    file: panel.working.get(path),
                    label: panel.labels.editorWork
                },
                {
                    group: "staged",
                    file: panel.indexed.get(path),
                    label: panel.labels.editorStaged
                }
            ].filter(entry => entry.file) : []
            width: list.width
            spacing: Skin.space.micro

            Caption {
                Layout.fillWidth: true
                Layout.leftMargin: Skin.space.compact
                Layout.topMargin: Skin.space.sm
                visible: row.modelData.first
                text: row.tree.repo + " · " + (row.tree.branch || row.tree.root)
                    + " · " + row.tree.paths.length
                font.weight: Skin.text.strong
                elide: Text.ElideMiddle
                color: row.active ? Skin.colors.accent : Skin.colors.soft
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.xs
                DeskButton {
                    objectName: "editor-open-turn-" + row.path
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    symbol: "file"
                    text: row.path
                    description: row.tree.root + "/" + row.path
                    flatStyle: true
                    alignLeft: true
                    selected: row.active && list.selectedPath === row.path
                    onClicked: {
                        if (row.active) {
                            panel.session.files.open(row.path)
                        } else {
                            panel.session.useGroup(panel.git.turn, row.tree, row.path, false)
                        }
                    }
                }
                DeskButton {
                    objectName: "editor-turn-preview-" + row.path
                    visible: !row.active
                    symbol: "split"
                    flatStyle: true
                    description: panel.labels.editorTurnPreview
                    onClicked: panel.session.useGroup(panel.git.turn, row.tree, row.path, true)
                }
            }
            Repeater {
                model: row.changes
                delegate: DeskButton {
                    required property var modelData
                    objectName: "editor-turn-diff-" + row.path
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    symbol: "split"
                    text: modelData.label + "    +" + modelData.file.add + "   −" + modelData.file.del
                    flatStyle: true
                    ink: Skin.colors.accent
                    alignLeft: true
                    onClicked: panel.git.viewer.show({
                        path: row.path,
                        group: modelData.group
                    })
                }
            }
            Separator { Layout.fillWidth: true }
        }
    }
    DeskButton {
        objectName: "editor-turn-all"
        Layout.fillWidth: true
        Layout.margins: Skin.space.sm
        text: panel.labels.editorTurnAll
        onClicked: panel.git.tab = "changes"
    }
}
