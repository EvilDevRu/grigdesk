import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: dialog
    required property var session
    readonly property var labels: session.labels
    targetWidth: Skin.sizes.editorMin
    targetHeight: content.implicitHeight + padding * 2

    /**
     * ComboBox меняет индекс до подтверждения. Источником выбора остаётся
     * сессия, поэтому отмена диалога восстанавливает и подпись, и индекс.
     */
    function select(box, id, callback) {
        box.currentIndex = Qt.binding(() => box.items.findIndex(entry => entry.id === box.value))
        if (id !== box.value) {
            session.change(callback)
        }
    }

    contentItem: ColumnLayout {
        id: content
        spacing: Skin.space.md
        RowLayout {
            spacing: Skin.space.sm
            Caption {
                Layout.fillWidth: true
                text: dialog.labels.editorProject
                font.pixelSize: Skin.text.title
                font.weight: Skin.text.strong
            }
            DeskButton {
                objectName: "editor-trees-refresh"
                symbol: "refresh"
                enabled: !dialog.session.writing && !dialog.session.registry.busy
                description: dialog.labels.editorTreesRefresh
                flatStyle: true
                onClicked: dialog.session.reloadTrees()
            }
            DeskButton {
                symbol: "close"
                description: dialog.labels.close
                flatStyle: true
                onClicked: dialog.close()
            }
        }
        Caption { text: dialog.labels.project }
        Choice {
            id: project
            objectName: "editor-project"
            Layout.fillWidth: true
            label: dialog.labels.project
            enabled: !dialog.session.writing
            items: dialog.session.projects.map(p => ({id: p.id, label: p.title || p.id}))
            value: dialog.session.project
            onPicked: id => dialog.select(project, id, () => dialog.session.selectProject(id))
        }
        Caption { text: dialog.labels.repo }
        Choice {
            id: repository
            objectName: "editor-repo"
            Layout.fillWidth: true
            label: dialog.labels.repo
            enabled: !dialog.session.writing && items.length > 0
            items: dialog.session.repos.map(r => ({id: r.key, label: r.key}))
            value: dialog.session.repo
            onPicked: id => dialog.select(repository, id, () => dialog.session.selectRepo(id))
        }
        Caption { text: dialog.labels.editorWorkspace }
        Choice {
            id: tree
            objectName: "editor-root"
            Layout.fillWidth: true
            label: dialog.labels.editorWorkspace
            enabled: !dialog.session.writing && items.length > 0
            items: dialog.session.trees.map(t => ({
                id: t.path, label: [t.name, t.branch].filter(Boolean).join("  ·  ") || t.path
            }))
            value: dialog.session.root
            onPicked: path => dialog.select(tree, path, () =>
                dialog.session.selectRepo(dialog.session.repo, path))
        }
        Caption {
            Layout.fillWidth: true
            color: Skin.colors.muted
            text: tree.value || (dialog.session.registry.busy ? dialog.labels.loading
                : dialog.labels[dialog.session.failure] || dialog.labels.editorNoRepo)
            wrapMode: Text.Wrap
            maximumLineCount: 3
            elide: Text.ElideMiddle
        }
        Item { Layout.fillHeight: true }
        DeskButton {
            objectName: "editor-scope-done"
            Layout.alignment: Qt.AlignRight
            text: dialog.labels.prefDone
            primary: true
            onClicked: dialog.close()
        }
    }
}
