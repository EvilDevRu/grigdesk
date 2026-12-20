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
    readonly property var rows: sections(git.turnPaths, git.work, git.staged)
    spacing: Skin.space.sm

    /**
     * Возможны две правки одного пути, одна уже в индексе. Остальные
     * указанные инструментом файлы остаются доступны через обычное открытие.
     */
    function sections(paths, work, staged) {
        const working = new Map(work.map(file => [file.path, file]))
        const indexed = new Map(staged.map(file => [file.path, file]))
        const result = []
        for (const path of paths) {
            if (working.has(path)) {
                result.push({path, group: "work", file: working.get(path)})
            }
            if (indexed.has(path)) {
                result.push({path, group: "staged", file: indexed.get(path)})
            }
            if (!working.has(path) && !indexed.has(path)) {
                result.push({path, group: ""})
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
            text: panel.labels.editorTurnCount.replace("{count}", panel.git.turnPaths.length)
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
    Choice {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.md
        Layout.rightMargin: Skin.space.md
        visible: panel.groups.length > 1
        label: panel.labels.editorWorkspace
        items: panel.groups.map(group => ({id: group.root, label: group.repo + " · " + group.branch}))
        value: panel.session.root
        onPicked: id => {
            currentIndex = Qt.binding(() => items.findIndex(entry => entry.id === value))
            panel.session.useGroup(panel.git.turn, panel.groups.find(group => group.root === id))
        }
    }
    Caption {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.lg
        Layout.rightMargin: Skin.space.lg
        text: panel.labels.editorTurnHint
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
        ScrollBar.vertical: ScrollBar {}
        delegate: ColumnLayout {
            id: row
            required property var modelData
            width: list.width
            spacing: Skin.space.micro
            DeskButton {
                objectName: "editor-open-turn-" + row.modelData.path
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                symbol: "file"
                text: row.modelData.path
                description: panel.labels.editorOpen
                flatStyle: true
                alignLeft: true
                onClicked: panel.session.files.open(row.modelData.path)
            }
            DeskButton {
                objectName: "editor-turn-diff-" + row.modelData.path
                Layout.fillWidth: true
                visible: !!row.modelData.group
                symbol: "split"
                text: (row.modelData.group === "staged" ? panel.labels.editorStaged : panel.labels.editorWork)
                    + "    +" + (row.modelData.file?.add || 0) + "   −" + (row.modelData.file?.del || 0)
                flatStyle: true
                ink: Skin.colors.accent
                alignLeft: true
                onClicked: panel.git.viewer.show({
                    path: row.modelData.path,
                    group: row.modelData.group
                })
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
