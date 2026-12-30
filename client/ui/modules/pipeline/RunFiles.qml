pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    objectName: "pipeline-files"

    required property var pane
    required property string selectedPath
    readonly property var labels: pane.labels
    readonly property var group: pane.fileGroup
    readonly property var diff: pane.feed.diff
    signal picked(string path)

    spacing: 0

    function reveal() {
        if (visible && selectedPath) {
            paths.revealFile(row => group.pathFor(row.file) === selectedPath)
        }
    }

    function changeView(tree) {
        if (tree !== group.tree) {
            pane.feed.desk.profile.pipelineTree = tree
            reveal()
        }
    }

    onVisibleChanged: Qt.callLater(reveal)
    Component.onCompleted: Qt.callLater(reveal)

    Connections {
        target: view.group
        function onFilesChanged() {
            Qt.callLater(view.reveal)
        }
    }

    component ModeButton: DeskButton {
        required property bool tree
        Layout.minimumWidth: implicitHeight
        objectName: tree ? "pipeline-file-tree" : "pipeline-file-list"
        flatStyle: true
        symbol: tree ? "tree" : "changes"
        text: tree ? view.labels.pipeFileTree : view.labels.pipeFileList
        description: tree ? view.labels.editorShowTree : view.labels.editorShowList
        selected: view.group.tree === tree
        Accessible.checkable: true
        Accessible.checked: selected
        onClicked: view.changeView(tree)
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.margins: Skin.space.md
        spacing: Skin.space.xs

        ModeButton {
            tree: false
        }
        ModeButton {
            tree: true
        }
        Item {
            id: space
            Layout.fillWidth: true
            Layout.minimumWidth: Math.max(added.implicitWidth, removed.implicitWidth)
            Layout.rightMargin: Skin.space.md
            implicitHeight: totals.implicitHeight
            Grid {
                id: totals
                objectName: "pipeline-file-totals"
                anchors.right: parent.right
                columnSpacing: Skin.space.md
                horizontalItemAlignment: Grid.AlignRight
                columns: added.implicitWidth + removed.implicitWidth + columnSpacing <= space.width ? 2 : 1
                Caption {
                    id: added
                    text: "+" + (view.diff?.add || 0)
                    font.pixelSize: Skin.text.caption
                    color: view.diff?.add ? Skin.colors.ok : Skin.colors.muted
                }
                Caption {
                    id: removed
                    text: "−" + (view.diff?.del || 0)
                    font.pixelSize: Skin.text.caption
                    color: view.diff?.del ? Skin.colors.warn : Skin.colors.muted
                }
            }
        }
    }
    Separator {
        Layout.fillWidth: true
    }
    GitFileList {
        id: paths
        objectName: "pipeline-file-rows"
        Layout.fillHeight: true
        Layout.fillWidth: true
        Layout.minimumHeight: 0
        Layout.leftMargin: Skin.space.lg
        Layout.rightMargin: Skin.space.lg
        Layout.topMargin: Skin.space.xs
        Layout.bottomMargin: Skin.space.md
        model: view.group.rows
        activeFocusOnTab: true
        Accessible.name: view.labels.editorFiles
        Accessible.role: view.group.tree ? Accessible.Tree : Accessible.List

        // Раскрытие меняет только строки ниже папки. Оставляем на ней
        // курсор клавиатуры, не меняя выбранный для сравнения файл.
        function activate(index) {
            const row = model[index]
            if (!row) {
                return
            }

            if (row.dir) {
                toggle(row)
                currentIndex = index
            } else {
                currentIndex = index
                view.picked(view.group.pathFor(row.file))
            }
        }

        // Влево закрывает ветвь или переводит фокус к родителю.
        // Вправо раскрывает папку либо переходит к её первой строке.
        function navigate(right) {
            const row = model[currentIndex]
            if (!view.group.tree || !row) {
                return
            }

            if (row.dir && row.open !== right) {
                activate(currentIndex)
            } else if (right && row.dir) {
                incrementCurrentIndex()
            } else if (!right && row.depth) {
                let index = currentIndex - 1
                while (index > 0 && model[index].depth >= row.depth) {
                    index--
                }
                currentIndex = index
            }
        }

        Keys.onLeftPressed: navigate(false)
        Keys.onRightPressed: navigate(true)
        Keys.onReturnPressed: activate(currentIndex)
        Keys.onEnterPressed: activate(currentIndex)

        delegate: Loader {
            id: row
            required property var modelData
            required property int index
            readonly property real indent: Math.min(modelData.depth * Skin.space.xl, width / 4)
            width: paths.width
            sourceComponent: modelData.dir ? folder : change

            Component {
                id: folder
                FileTreeRow {
                    entry: row.modelData
                    objectName: "pipeline-folder-" + entry.path
                    indent: row.indent
                    mark: String(entry.count)
                    repository: entry.depth === 0
                    focus: true
                    Accessible.role: Accessible.TreeItem
                    Accessible.name: repository ? view.labels.repo + " " + entry.name : entry.path
                    Accessible.checkable: true
                    Accessible.checked: entry.open
                    Accessible.description: view.labels.editorFiles + " " + mark
                    onClicked: paths.activate(row.index)
                }
            }
            Component {
                id: change
                FileDelta {
                    entry: row.modelData.file
                    readonly property string key: view.group.pathFor(entry)
                    objectName: "pipeline-file-" + (tree ? key : row.index)
                    showRepo: true
                    selected: key === view.selectedPath
                    tree: view.group.tree
                    indent: row.indent
                    focus: true
                    Accessible.role: tree ? Accessible.TreeItem : Accessible.ListItem
                    Accessible.selectable: true
                    Accessible.selected: selected
                    Accessible.description: view.labels.editorLineTotals
                        .replace("{added}", entry.add).replace("{removed}", entry.del)
                    onClicked: paths.activate(row.index)
                }
            }
        }
    }
}
